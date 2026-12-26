const fs = require('node:fs');
const { randomUUID } = require('node:crypto');

const STARTUP_DELAY = 10_000;
const DAILY = 24 * 60 * 60_000;
const RETRY_DELAY = 30 * 60_000;

// Keep the device's network preference outside project autosaves and imports.
// An unreadable preference must not start a network request.
function loadPreference(file) {
  try {
    const { enabled } = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof enabled === 'boolean') return { autoCheck: enabled };
  } catch (error) {
    if (error.code === 'ENOENT') return { autoCheck: true };
  }
  return { autoCheck: false, preferenceError: true };
}

function savePreference(file, enabled) {
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, JSON.stringify({ enabled }), { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, file);
  } finally {
    try { fs.unlinkSync(temp); } catch { /* Already renamed. */ }
  }
}

function scheduleUpdateChecks(controller, file, timers = globalThis) {
  let timer;
  let disposed = false;
  const cancel = () => {
    if (timer !== undefined) timers.clearTimeout(timer);
    timer = undefined;
  };
  function schedule(delay) {
    cancel();
    if (disposed || !controller.snapshot().autoCheck) return;
    timer = timers.setTimeout(() => {
      timer = undefined;
      const { state, autoCheck, retry } = controller.snapshot();
      // Never interfere with an installer, a pending download or its retry.
      if (disposed || !autoCheck || !(['idle', 'not-available'].includes(state) ||
          (state === 'error' && retry === 'check'))) return;
      void controller.check();
    }, delay);
    timer.unref?.();
  }
  let lastState = controller.snapshot().state;
  function onStatus({ state, retry }) {
    if (state === lastState) return;
    lastState = state;
    cancel();
    if (state === 'not-available') schedule(DAILY);
    if (state === 'error' && retry === 'check') schedule(RETRY_DELAY);
  }

  if (controller.snapshot().configured) {
    controller.set(loadPreference(file));
    controller.on('status', onStatus);
    schedule(STARTUP_DELAY);
  }
  return {
    setEnabled(enabled) {
      if (typeof enabled !== 'boolean') throw new TypeError('Invalid update preference');
      if (disposed || !controller.snapshot().configured) return controller.snapshot();
      try { savePreference(file, enabled); }
      catch {
        cancel();
        return controller.set({ autoCheck: false, preferenceError: true });
      }
      const status = controller.set({ autoCheck: enabled, preferenceError: false });
      if (enabled) schedule(STARTUP_DELAY);
      else cancel();
      return status;
    },
    dispose() {
      disposed = true;
      cancel();
      controller.off('status', onStatus);
    },
  };
}

module.exports = { scheduleUpdateChecks, STARTUP_DELAY, DAILY, RETRY_DELAY };
