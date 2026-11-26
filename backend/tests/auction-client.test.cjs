const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

function fixture(t) {
  const filename = path.resolve(__dirname, '../../frontend/src/composables/useAuctionSocket.ts');
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const mod = new Module(filename);
  mod.filename = filename;
  mod.require = id => id === 'vue' ? require('../../frontend/node_modules/vue') : { runtimeConfig: { apiBaseUrl: '/api', tenantId: 'test' } };
  mod._compile(source, filename);
  const previous = Object.fromEntries(['window', 'localStorage', 'sessionStorage', 'WebSocket'].map(key => [key, global[key]]));
  const storage = () => {
    const values = new Map();
    return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key), values };
  };
  const sockets = [];
  class FakeSocket {
    static OPEN = 1;
    readyState = 0;
    sent = [];
    constructor(url) { this.url = String(url); sockets.push(this); }
    send(data) { this.sent.push(JSON.parse(data)); }
    open() { this.readyState = 1; this.onopen?.(); }
    receive(data) { this.onmessage?.({ data: JSON.stringify(data) }); }
    close() { this.readyState = 3; this.onclose?.(); }
  }
  global.window = { location: { origin: 'https://test.invalid' } };
  global.localStorage = storage();
  global.sessionStorage = storage();
  global.WebSocket = FakeSocket;
  global.localStorage.setItem('auctionCaptainToken', 'test-captain-token');
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const states = [];
  let unauthorized = 0;
  const client = mod.exports.useAuctionSocket({ role: 'captain', onState: state => states.push(state), onUnauthorized: () => unauthorized++ });
  t.after(() => {
    client.stop();
    t.mock.timers.reset();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete global[key]; else global[key] = value;
    }
  });
  const snapshot = (version, round = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', session = 1) => ({
    stateVersion: String(version), session: session === null ? null : { id: session }, currentRoundId: round
  });
  const connect = s => { s.open(); s.receive({ type: 'state', data: snapshot(1) }); };
  return { client, sockets, states, snapshot, connect, unauthorized: () => unauthorized };
}

test('auction client rejects old snapshots and waits for the acknowledged version', async t => {
  const { client, sockets, states, snapshot, connect } = fixture(t);
  client.start(); connect(sockets[0]);
  assert.equal(sockets[0].url, 'wss://test.invalid/api/auction/ws');
  assert.equal(client.canOperate.value, true);
  const command = client.prepare('bid', { bidAmount: 10 });
  const result = client.execute(command);
  assert.equal(client.canOperate.value, false);
  await assert.rejects(client.execute(command), /上次操作/);
  sockets[0].receive({ type: 'ack', requestId: command.requestId, success: true, stateVersion: '2', message: 'ok' });
  assert.equal((await result).success, true);
  assert.equal(client.canOperate.value, false);
  sockets[0].receive({ type: 'state', data: snapshot(2) });
  assert.equal(client.canOperate.value, true);
  sockets[0].receive({ type: 'state', data: snapshot(1) });
  assert.equal(states.at(-1).stateVersion, '2');
  sockets[0].receive({ type: 'state', data: snapshot(3, null, null) });
  sockets[0].receive({ type: 'state', data: snapshot(2) });
  assert.equal(states.at(-1).session, null);
});

test('lost acknowledgement reconnects with a receipt, never replays a bid', async t => {
  const { client, sockets, snapshot, connect } = fixture(t);
  client.start(); connect(sockets[0]);
  const command = client.prepare('bid', { bidAmount: 10 });
  const result = client.execute(command);
  const rejection = assert.rejects(result, /结果待确认/);
  sockets[0].close();
  await rejection;
  assert.equal(client.canOperate.value, false);
  assert.equal(global.sessionStorage.values.size, 1);
  t.mock.timers.tick(1000);
  connect(sockets[1]);
  assert.equal(sockets[1].sent.find(m => m.type === 'receipt').command.requestId, command.requestId);
  assert.equal(sockets[1].sent.some(m => m.type === 'command'), false);
  sockets[1].receive({ type: 'ack', requestId: command.requestId, success: true, stateVersion: '2', message: '出价成功' });
  sockets[1].receive({ type: 'state', data: snapshot(2) });
  assert.equal(client.canOperate.value, true);
  assert.equal(global.sessionStorage.values.size, 0);
});

test('timeout and page switch keep pending receipts; expired login stops reconnecting', async t => {
  const { client, sockets, connect, unauthorized } = fixture(t);
  client.start(); connect(sockets[0]);
  const result = client.execute(client.prepare('bid', { bidAmount: 1 }));
  const rejection = assert.rejects(result, /结果待确认/);
  t.mock.timers.tick(10000);
  await rejection;
  client.stop(); client.start(); connect(sockets[1]);
  assert.ok(sockets[1].sent.some(m => m.type === 'receipt'));
  sockets[1].receive({ type: 'error', code: 401, message: '登录已过期' });
  assert.equal(unauthorized(), 1);
  assert.equal(client.canOperate.value, false);
  assert.equal(global.sessionStorage.values.size, 0);
  t.mock.timers.tick(20000);
  assert.equal(sockets.length, 2);
});
