const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const { UpdateController } = require('./updater.cjs');
const { scheduleUpdateChecks, STARTUP_DELAY, DAILY, RETRY_DELAY } = require('./update-schedule.cjs');

// Exercise preference reads and writes without touching the installed user's files.
function setup(t, options = {}) {
  const data = new Map();
  t.mock.method(fs, 'readFileSync', path => {
    if (!data.has(path)) throw Object.assign(new Error('no preference'), {code:'ENOENT'});
    return data.get(path);
  });
  t.mock.method(fs, 'writeFileSync', (path, value) => data.set(path, value));
  t.mock.method(fs, 'renameSync', (src, dst) => {data.set(dst, data.get(src));data.delete(src);});
  t.mock.method(fs, 'unlinkSync', path => data.delete(path));
  const requests = [];
  const updater = Object.assign(new EventEmitter(), {
    setFeedURL() {},
    async checkForUpdates() {
      requests.push('check');
      updater.emit('update-not-available');
    },
    async downloadUpdate() { requests.push('download'); },
    quitAndInstall() { requests.push('install'); },
  });
  const controller = new UpdateController({ updater, version:'0.5.0', packaged:true,
    feed:'https://updates.example.org/', ...options });
  let timer = null;
  const clock = {
    setTimeout(fn, delay) {
      assert.equal(timer, null);
      timer = { fn, delay };
      return timer;
    },
    clearTimeout(active) { assert.equal(active, timer); timer = null; },
  };
  const start = () => scheduleUpdateChecks(controller, 'preference.json', clock);
  const delay = () => timer?.delay;
  const run = async () => {
    const pending = timer;
    assert.ok(pending);
    timer = null; pending.fn();
    await new Promise(resolve => setImmediate(resolve));
  };
  return { start, requests, run, delay, updater, controller, data };
}

test('new installs check after startup, repeat daily, and never download or install automatically', async t=>{
  const f=setup(t);
  const schedule=f.start();
  assert.equal(f.controller.snapshot().autoCheck,true);
  assert.deepEqual(f.requests,[]);
  assert.equal(f.delay(),STARTUP_DELAY);
  await f.run();
  assert.equal(f.delay(),DAILY);
  assert.ok(f.controller.snapshot().checkedAt>0);
  f.updater.checkForUpdates=async()=>{
    f.requests.push('check');
    f.updater.emit('update-available',{version:'0.5.1',downloadBytes:123});
  };
  await f.run();
  assert.deepEqual(f.requests,['check','check']);
  assert.equal(f.controller.snapshot().downloadBytes,123);
  assert.equal(f.delay(),undefined);
  schedule.dispose();
});

test('disabled setting survives restart and manual checks never turn it back on',async t=>{
  const f=setup(t);
  const schedule=f.start();
  assert.equal(schedule.setEnabled(false).autoCheck,false);
  assert.equal(f.delay(),undefined);
  schedule.dispose();
  const next=f.start();
  assert.equal(f.delay(),undefined);
  assert.equal(f.controller.snapshot().autoCheck,false);
  await f.controller.check();
  assert.deepEqual(f.requests,['check']);
  assert.equal(f.delay(),undefined);
  next.setEnabled(true);
  assert.equal(f.delay(),STARTUP_DELAY);
  next.dispose();
  assert.equal(f.delay(),undefined);
  const restarted=f.start();
  assert.equal(f.controller.snapshot().autoCheck,true);
  restarted.dispose();
});

test('manual check replaces the startup request and disabling during a check stops future checks',async t=>{
  const f=setup(t);
  const schedule=f.start();
  let finish;
  f.updater.checkForUpdates=async()=>{
    await new Promise(resolve=>{ finish=resolve; });
    f.updater.emit('update-not-available');
  };
  const request=f.controller.check();
  assert.equal(f.delay(),undefined);
  schedule.setEnabled(false);
  finish();await request;
  assert.equal(f.delay(),undefined);
  schedule.dispose();
});

test('only failed checks get retried in background, failed downloads require explicit action',async t=>{
  const f=setup(t);
  f.updater.checkForUpdates=async()=>{throw Error('offline');};
  const schedule=f.start();
  await f.run();
  assert.equal(f.controller.snapshot().retry,'check');
  assert.equal(f.delay(),RETRY_DELAY);
  f.updater.checkForUpdates=async()=>f.updater.emit('update-available',{version:'0.5.1'});
  await f.run();
  f.updater.downloadUpdate=async()=>{throw Error('interrupted');};
  assert.equal((await f.controller.download()).retry,'download');
  assert.equal(f.delay(),undefined);
  f.updater.checkForUpdates=async()=>{throw Error('offline');};
  const status=await f.controller.check();
  assert.equal(status.availableVersion,undefined);
  assert.equal(status.retry,'check');
  schedule.dispose();
});

for(const options of [{packaged:false},{feed:null}]) {
  test('unconfigured instance never schedules activity '+JSON.stringify(options), t=>{
    const f=setup(t,options);
    const schedule=f.start();
    schedule.setEnabled(true);
    assert.equal(f.delay(),undefined);
    assert.equal(f.data.size,0);
    schedule.dispose();
  });
}

test('malformed or unwritable preferences fail closed and are reported to the user',t=>{
  const f=setup(t);
  f.data.set('preference.json','{"enabled":"false"}');
  const schedule=f.start();
  assert.equal(f.delay(),undefined);
  assert.equal(f.controller.snapshot().preferenceError,true);
  assert.throws(()=>schedule.setEnabled('false'),TypeError);
  assert.equal(schedule.setEnabled(true).preferenceError,false);
  fs.writeFileSync.mock.mockImplementation(()=>{throw Error('disk full')});
  assert.equal(schedule.setEnabled(false).preferenceError,true);
  assert.equal(f.delay(),undefined);
  schedule.dispose();
});
