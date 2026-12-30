const test = require('node:test');
const assert = require('node:assert/strict');
const { checkMode, previousVersion } = require('../scripts/windows-upgrade-smoke.cjs');

test('upgrade runner defaults to the published 0.5.0 and permits the previous manual client', () => {
  assert.equal(previousVersion(), '0.5.0');
  assert.equal(previousVersion('0.3.8'), '0.3.8');
  assert.throws(() => previousVersion('0.5.1'));
  assert.throws(() => previousVersion('../unknown'));
});

test('allow the 0.5.0 startup check to arrive before or after importing the test SRT', () => {
  for (const state of ['idle', 'checking', 'available', 'not-available']) {
    assert.equal(checkMode('0.5.0', { configured:true, state, autoCheck:true }), 'automatic');
  }
  assert.throws(() => checkMode('0.5.0', { configured:true, state:'idle', autoCheck:false }));
  assert.throws(() => checkMode('0.5.0', { configured:true, state:'error', autoCheck:true }));
});

test('the legacy client needs a manual check on an idle, configured updater', () => {
  assert.equal(checkMode('0.3.8', { configured:true, state:'idle' }), 'manual');
  assert.throws(() => checkMode('0.3.8', { configured:false, state:'idle' }));
  assert.throws(() => checkMode('0.3.8', { configured:true, state:'installing' }));
});
