// Manual release test. Only the disposable Windows runner may run installers.
// The previous and next apps are unmodified binaries from the public release feed.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { existsSync, appendFileSync } = require('node:fs');
const { execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const net = require('node:net');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { ReleaseUpdater, RELEASE_FEED, REPOSITORY, newer } = require('../desktop/release-updater.cjs');
function previousVersion(value = '0.5.0') {
  assert.ok(['0.5.0', '0.3.8'].includes(value), 'Select a supported published baseline');
  return value;
}

function checkMode(version, status) {
  assert.ok(status.configured, 'The installed updater must be configured');
  if (previousVersion(version) === '0.3.8') {
    assert.equal(status.state, 'idle');
    return 'manual';
  }
  // On 0.5.0 the ten-second startup check may finish during the SRT import.
  assert.equal(status.autoCheck, true);
  assert.ok(['idle', 'checking', 'available', 'not-available'].includes(status.state), JSON.stringify(status));
  return 'automatic';
}
const from = previousVersion(process.env.UPGRADE_FROM);
const to = require('../package.json').version;
const baseline = process.env.BASELINE_ONLY === 'true';
const sample = '업데이트 후에도 남아 있는 자막';
const appURL = 'voicesubsep://app/';
const log = message => {
  console.log(new Date().toISOString(), message);
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, '- ' + message + '\n');
};

async function until(label, check, seconds = 120, interval = 750) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    const result = await check();
    if (result) return result;
    await delay(interval);
  }
  throw Error('Timed out waiting for ' + label);
}

function windows(script) {
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { windowsHide: true, timeout: 30000, encoding: 'utf8' }).trim();
}
function processId() {
  return Number(windows("Get-CimInstance Win32_Process -Filter \"Name='VOICESUBSEP.exe'\" | Where-Object { $_.CommandLine -notmatch '--type=' } | Select-Object -First 1 -ExpandProperty ProcessId"));
}

async function installBaseline(destination) {
  const cacheDir = await fs.mkdtemp(path.join(process.env.RUNNER_TEMP, 'signed-baseline-'));
  const updater = new ReleaseUpdater({
    version: '0.0.0', cacheDir, bytesPerSecond: 80_000_000,
    publicKey: await fs.readFile(path.join(__dirname, '../desktop/update-public-key.pem')),
    // Select just the signed baseline. The installed client's own check uses the live feed.
    fetcher: async (url, options) => {
      if (url !== RELEASE_FEED) return fetch(url, options);
      const response = await fetch(RELEASE_FEED + '/tags/v' + from, options);
      if (!response.ok) throw Error('Baseline metadata HTTP ' + response.status);
      return Response.json([await response.json()]);
    },
    launch: async file => {
      const child = spawn(file, ['/S', '/currentuser', '/D=' + destination], { windowsHide: true, stdio: 'ignore' });
      const [code] = await once(child, 'exit');
      assert.equal(code, 0, 'Baseline installer failed');
    },
    quit() {},
  });
  await updater.checkForUpdates();
  const manifest = updater.release?.manifest;
  assert.equal(manifest?.version, from);
  await updater.downloadUpdate();
  log('Verified the signature, installer, parts and assembled ' + from + ' payload.');
  await updater.quitAndInstall();
  for (const file of [manifest.installer, ...manifest.payload.parts, manifest.payload]) {
    await fs.unlink(path.join(cacheDir, from, file.name)).catch(e => { if (e.code !== 'ENOENT') throw e; });
  }
}

async function getJSON(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(5000) });
    return r.ok ? await r.json() : undefined;
  } catch { return undefined; }
}

// Bind an ephemeral loopback port for this isolated app only.
async function openApp(executable, version) {
  const server = net.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  const child = spawn(executable, ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=' + port, '--disable-gpu'],
    { windowsHide: true, stdio: 'ignore' });
  child.unref();
  const page = await until('editor page', async () => {
    if (child.exitCode !== null) throw Error('App exited during startup: ' + child.exitCode);
    const pages = await getJSON('http://127.0.0.1:' + port + '/json/list');
    return pages?.find(p => p.type === 'page' && p.url === appURL);
  });
  const endpoint = new URL(page.webSocketDebuggerUrl);
  assert.equal(endpoint.origin, 'ws://127.0.0.1:' + port);
  const socket = new WebSocket(endpoint);
  await once(socket, 'open');
  let serial = 0;
  function js(expression) {
    const id = ++serial;
    return new Promise((resolve, reject) => {
      function done(error, value) {
        clearTimeout(timeout);
        socket.removeEventListener('message', receive);
        if (error) reject(error);
        else resolve(value);
      }
      function receive({ data }) {
        const message = JSON.parse(data);
        if (message.id !== id) return;
        const error = message.error || message.result.exceptionDetails;
        done(error && Error(JSON.stringify(error)), message.result?.result?.value);
      }
      const timeout = setTimeout(() => done(Error('Editor command timed out')), 20000);
      socket.addEventListener('message', receive);
      socket.send(JSON.stringify({ id, method:'Runtime.evaluate',
        params:{ expression, awaitPromise:true, returnByValue:true, userGesture:true } }));
    });
  }
  await until('editor toolbar', () => js("!!document.querySelector('.app-header')"));
  const identity = await js("Promise.all([window.voicesubsepDesktop.appVersion(),fetch('/api/ready').then(r=>r.json()).then(v=>v.status),fetch('/openapi.json').then(r=>r.json()).then(v=>v.info.version)])");
  assert.deepEqual(identity, [version, 'ok', version]);
  log('Opened the installed ' + version + ' editor and verified its API version and readiness.');
  return { child, js, socket };
}

async function run() {
  assert.equal(process.platform, 'win32');
  assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
  assert.equal(process.env.GITHUB_REPOSITORY, REPOSITORY);
  assert.equal(process.env.GITHUB_EVENT_NAME, 'workflow_dispatch');
  assert.ok(baseline || newer(to, from));
  const destination = path.join(process.env.LOCALAPPDATA, 'Programs', 'VOICESUBSEP');
  const executable = path.join(destination, 'VOICESUBSEP.exe');
  const profile = path.join(process.env.APPDATA, 'VOICESUBSEP');
  const serverLog = path.join(profile, 'logs', 'backend.log');
  assert.ok(!existsSync(destination) && !existsSync(profile) && !processId(), 'Expected a fresh hosted runner');
  await installBaseline(destination);
  assert.ok(existsSync(executable));
  const { child, js, socket } = await openApp(executable, from);
  const status = () => js('window.voicesubsepDesktop.updateStatus()');
  const project = "JSON.parse(localStorage.getItem('voicesubsep.project.v1'))?.captions?.[0]?.text";
  const srt = '1\n00:00:00,200 --> 00:00:02,000\n' + sample + '\n';
  await js("(()=>{const el=document.querySelector('input[accept=\".srt\"]');const data=new DataTransfer();data.items.add(new File([" + JSON.stringify(srt) + "],'test.srt',{type:'application/x-subrip'}));el.files=data.files;el.dispatchEvent(new Event('change',{bubbles:true}));})()");
  await until('SRT autosave', async () => await js(project) === sample);
  const initial = await status();
  const mode = checkMode(from, initial);
  await js("document.querySelector('button[aria-label=\"앱 업데이트\"]').click()");
  const primary = "document.querySelector('[role=dialog] .dialog-actions .primary:enabled')";
  async function waitAction(label) {
    await until('enabled action ' + label, () => js(primary + '?.textContent.trim() === ' + JSON.stringify(label)));
  }
  async function click(label) {
    await waitAction(label);
    await js(primary + '.click()');
  }
  async function state(expected) {
    let last = -1;
    return until(expected, async () => {
      const s = await status();
      if (s.state === 'error') throw Error('Updater: ' + s.error);
      if (expected === 'available' && s.state === 'not-available') {
        throw Error('The published update feed does not offer ' + to + ' for ' + from);
      }
      if (s.state === 'downloading' && Math.floor(s.progress / 10) > last) {
        last = Math.floor(s.progress / 10);
        console.log('Download progress', Math.floor(s.progress) + '%');
      }
      return s.state === expected && s;
    }, expected === 'available' ? 120 : 1200, 1500);
  }
  log('Imported and autosaved a Korean SRT on ' + from + '. Update checks are ' + mode + '.');
  if (baseline) {
    await js('setTimeout(()=>window.close(),100); true');
    socket.close();
    await until('baseline shutdown', () => child.exitCode !== null);
    return;
  }
  if (mode === 'manual') await click('업데이트 확인');
  const offer = await state('available');
  assert.equal(offer.availableVersion, to);
  log('The public ' + from + ' app offered ' + to + '.');
  await click('다운로드');
  assert.equal((await state('downloaded')).availableVersion, to);
  log('The installed updater downloaded, assembled and verified ' + to + '.');
  await waitAction('설치하고 재시작');
  const oldLog = await fs.readFile(serverLog, 'utf8');
  // Do not launch the target ourselves until an automatic restart has been proven.
  await js('setTimeout(() => ' + primary + '.click(), 100); true');
  socket.close();
  await until('previous process exit', () => child.exitCode !== null);
  assert.equal(child.exitCode, 0);
  const pid = await until('automatic restart with the new backend', async () => {
    const tail = (await fs.readFile(serverLog, 'utf8')).slice(oldLog.length);
    const port = tail.match(/Starting backend on http:\/\/127\.0\.0\.1:(\d+)/)?.[1];
    if (!port) return false;
    const url = 'http://127.0.0.1:' + port;
    const ready = await getJSON(url + '/api/ready');
    if (ready?.app !== 'voicesubsep' || ready.status !== 'ok') return false;
    assert.equal((await getJSON(url + '/openapi.json'))?.info?.version, to);
    return processId();
  }, 420, 2000);
  assert.ok(pid > 0 && pid !== child.pid);
  const installedVersion = windows("(Get-Item -LiteralPath (Join-Path $env:LOCALAPPDATA 'Programs/VOICESUBSEP/VOICESUBSEP.exe')).VersionInfo.ProductVersion");
  assert.ok(installedVersion === to || installedVersion === to + '.0', installedVersion);
  log('Previous process exited cleanly. NSIS automatically restarted a new process with EXE and API ' + to + '.');
  await until('new window', () => windows('(Get-Process -Id ' + pid + ').CloseMainWindow()') === 'True', 60, 2000);
  await until('clean close', () => !processId());
  const reopened = await openApp(executable, to);
  await until('restored caption', async () => await reopened.js(project) === sample &&
    await reopened.js("Array.from(document.querySelectorAll('.caption-row textarea')).some(el=>el.value===" + JSON.stringify(sample) + ")"));
  const finalStatus = await reopened.js('window.voicesubsepDesktop.updateStatus()');
  assert.equal(finalStatus.autoCheck, true);
  assert.equal(finalStatus.currentVersion, to);
  log('Reopened the new editor. The original Korean caption survived and automatic checks default to on.');
  await until('automatic check for the current release', async () => {
    const current = await reopened.js('window.voicesubsepDesktop.updateStatus()');
    if (current.state === 'error') throw Error('New app check: ' + current.error);
    return current.state === 'not-available' && !!current.checkedAt && current.autoCheck === true;
  }, 90);
  log('The new app checked the public feed automatically and recognized its installed version as current.');
  await reopened.js('setTimeout(()=>window.close(),100); true');
  reopened.socket.close();
  await until('final shutdown', () => reopened.child.exitCode !== null);
}
module.exports = { previousVersion, checkMode };
if (require.main === module) run().catch(error => { console.error(error); process.exit(1); });
