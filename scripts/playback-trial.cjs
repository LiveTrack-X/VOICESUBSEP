// Owned Electron process for scripts/measure_playback.py. Use a fresh profile
// and do not allow its renderer to contact any service outside the local test.
const { app, BrowserWindow, session } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const config = JSON.parse(fs.readFileSync("config.json", "utf8"));
const url = process.env.PLAYBACK_TEST_URL;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(url)) throw new Error("Expected a loopback test server");
app.setPath("userData", process.env.PLAYBACK_TEST_PROFILE);
app.commandLine.appendSwitch("mute-audio");
app.commandLine.appendSwitch("force-device-scale-factor", "1");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function generatedProject(initial, duration) {
  const captions = Array.from({ length: Math.floor(duration / 2) }, (_, i) => ({
    id: "c" + i, text: "가 나 다 라 마 바 사", start: i * 2, end: i * 2 + 1.6,
    speakerId: initial.speakers[i % 2].id, reasons: [], reviewed: false,
    words: ["가", " 나", " 다", " 라", " 마", " 바", " 사"].map((text, j) => ({
      start: (i * 200 + j * 22) / 100, end: (i * 200 + j * 22 + 20) / 100, text,
    })),
  }));
  return { ...initial, duration, id: "timeline-study", name: "긴 영상 검수 시험", captions };
}

// These functions execute in the test renderer and use only its visible editor controls.
function loadProject(state) {
  const input = document.querySelector('input[accept=".json"]');
  const data = new DataTransfer();
  data.items.add(new File([JSON.stringify(state)], "fixture.json", { type: "application/json" }));
  input.files = data.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
}
function position(zoom) {
  const video = document.querySelector("video");
  video.muted = true;
  video.pause();
  video.currentTime = Math.round(video.duration / 2);
  const control = document.querySelector(".timeline-zoom-controls select");
  control.value = zoom;
  if (control.value !== zoom) throw new Error("Unknown timeline scale");
  control.dispatchEvent(new Event("change", { bubbles: true }));
}
async function observe(move, frames) {
  const video = document.querySelector("video");
  const panel = document.querySelector(".timeline-scroll");
  const initial = video.getVideoPlaybackQuality();
  const from = video.currentTime, x = panel.scrollLeft, intervals = [];
  let last;
  for (let i = 0; i < frames; i++) {
    if (move === "shift") {
      panel.dispatchEvent(new WheelEvent("wheel", { cancelable: true, bubbles: true, shiftKey: true, deltaY: 8 }));
    }
    await new Promise(resolve => requestAnimationFrame(resolve));
    const now = performance.now();
    if (last !== undefined) intervals.push(now - last);
    last = now;
  }
  const final = video.getVideoPlaybackQuality();
  intervals.sort((a, b) => a - b);
  return {
    played: video.currentTime - from, frames: final.totalVideoFrames - initial.totalVideoFrames,
    dropped: final.droppedVideoFrames - initial.droppedVideoFrames, dx: panel.scrollLeft - x,
    p95Ms: +intervals[Math.floor(intervals.length * .95)].toFixed(2),
    maxMs: +intervals.at(-1).toFixed(2), over33ms: intervals.filter(d => d > 33.4).length,
    wordButtons: panel.querySelectorAll(".timeline-word").length,
  };
}

async function main() {
  session.defaultSession.webRequest.onBeforeRequest((d, reply) => reply({
    cancel: !d.url.startsWith(url + "/") && !/^(blob|data):/.test(d.url),
  }));
  const win = new BrowserWindow({ show: false, paintWhenInitiallyHidden: true,
    useContentSize: true, width: 1280, height: 720,
    webPreferences: { offscreen: true, sandbox: true, backgroundThrottling: false } });
  const contents = win.webContents;
  contents.setFrameRate(60);
  contents.on("paint", () => {});
  const run = code => contents.executeJavaScript(code, true);
  const invoke = (fn, ...args) => run("(" + fn.toString() + ")(..." + JSON.stringify(args) + ")");
  const wait = async (label, expr) => {
    const deadline = Date.now() + 180000;
    while (!await run(expr)) {
      if (Date.now() > deadline) throw new Error("Timeout waiting for " + label);
      await sleep(100);
    }
  };
  await win.loadURL(url);
  const project = "JSON.parse(localStorage.getItem('voicesubsep.project.v1'))";
  await wait("initial project", "!!document.querySelector('.timeline-scroll') && !!" + project);
  const data = generatedProject(await run(project), config.duration);
  await invoke(loadProject, data);
  await wait("project import", project + "?.captions.length===" + data.captions.length);
  const debug = contents.debugger;
  debug.attach("1.3");
  const { root } = await debug.sendCommand("DOM.getDocument");
  const { nodeId } = await debug.sendCommand("DOM.querySelector", { nodeId: root.nodeId, selector: 'input[accept^="video"]' });
  await debug.sendCommand("DOM.setFileInputFiles", { files: [config.source], nodeId });
  debug.detach();
  const link = "Array.from(document.querySelectorAll('button')).find(b=>b.textContent.includes('원본으로 확인하고 연결'))";
  await wait("relink", "!!document.querySelector('video') || !!" + link);
  await run(link + "?.click()");
  await wait("video metadata", "document.querySelector('video')?.readyState>=2");
  await sleep(900);
  const report = { captions: data.captions.length, words: data.captions.length * 7,
    mediaSeconds: await run("document.querySelector('video').duration"), trialFrames: config.frames,
    waveform: config.wave, videoDecode: app.getGPUFeatureStatus().video_decode, trials: [] };
  if (Math.abs(report.mediaSeconds - config.duration) > 1) throw new Error("Unexpected media duration");
  debug.attach("1.3");
  await debug.sendCommand("Performance.enable");
  const metrics = async () => Object.fromEntries(
    (await debug.sendCommand("Performance.getMetrics")).metrics.map(x => [x.name, x.value]));
  const cases = config.zooms.flatMap(zoom => [[zoom, "none"], [zoom, "shift"]]);
  if (config.reverse) cases.reverse();
  for (const [zoom, move] of cases) {
    await invoke(position, zoom);
    await sleep(250);
    await run("(() => {const s=document.querySelector('.timeline-scroll');s.scrollLeft=Math.round((s.scrollWidth-s.clientWidth)/2)})()");
    await sleep(330);
    if (config.wave) {
      await run("Array.from(document.querySelectorAll('button')).find(b=>b.textContent.includes('파형 불러오기'))?.click()");
      await wait("waveform", "!!document.querySelector('.waveform-lane [aria-busy=false]')");
    }
    await run("document.querySelector('video').play()");
    await sleep(540);
    const before = await metrics(), startWall = Date.now();
    const trial = await invoke(observe, move, config.frames);
    const endWall = Date.now(), after = await metrics();
    if (trial.frames < 2 || trial.played < 1 || (move === "shift" && trial.dx < 1))
      throw new Error("Expected playback and requested scroll");
    report.trials.push({ zoom, move, startWall, endWall, ...trial,
      layouts: after.LayoutCount - before.LayoutCount,
      layoutMs: 1000 * (after.LayoutDuration - before.LayoutDuration + after.RecalcStyleDuration - before.RecalcStyleDuration),
      mainTaskMs: 1000 * (after.TaskDuration - before.TaskDuration) });
  }
  await run("document.querySelector('video').pause()");
  fs.writeFileSync(path.resolve("result.json"), JSON.stringify(report));
}
app.whenReady().then(main).then(() => app.exit(0)).catch(error => {
  console.error(error.message.slice(0, 320));
  app.exit(1);
});
