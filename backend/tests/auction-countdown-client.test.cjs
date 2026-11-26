const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('../../frontend/node_modules/vue');

test('countdown follows server time, survives local clock changes and resets per snapshot', async t => {
  const filename = path.resolve(__dirname, '../../frontend/src/composables/useAuctionCountdown.ts');
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  let cleanup, tick, now = 0, cleared = false;
  const previousWindow = global.window;
  global.window = { setInterval: callback => { tick = callback; return 1; }, clearInterval: id => { cleared = id === 1; } };
  t.mock.method(performance, 'now', () => now);
  const mod = new Module(filename);
  mod.filename = filename;
  mod.require = () => ({ ...vue, onBeforeUnmount: callback => { cleanup = callback; } });
  mod._compile(source, filename);
  const scope = vue.effectScope();
  t.after(() => { cleanup?.(); scope.stop(); if (previousWindow === undefined) delete global.window; else global.window = previousWindow; });
  const start = Date.parse('2026-11-24T10:00:00Z');
  const state = vue.ref({ serverTime: new Date(start).toISOString(), countdown: { endsAt: new Date(start + 300000).toISOString(), expired: false } });
  const timer = scope.run(() => mod.exports.useAuctionCountdown(() => state.value));
  assert.equal(timer.label.value, '05:00');
  now = 1500; tick();
  assert.equal(timer.label.value, '04:59');
  t.mock.method(Date, 'now', () => start + 86400000);
  now = 2000; tick();
  assert.equal(timer.label.value, '04:58');
  now = 300100; tick();
  assert.equal(timer.expired.value, true);
  assert.equal(timer.label.value, '00:00');
  state.value = { serverTime: new Date(start + 300100).toISOString(), countdown: { endsAt: new Date(start + 360100).toISOString(), expired: false } };
  await vue.nextTick();
  assert.equal(timer.label.value, '01:00');
  assert.equal(timer.expired.value, false);
  state.value.countdown.expired = true;
  assert.equal(timer.label.value, '00:00');
  state.value.countdown = null;
  assert.equal(timer.label.value, '');
  assert.equal(timer.expired.value, false);
  cleanup();
  assert.equal(cleared, true);
});
