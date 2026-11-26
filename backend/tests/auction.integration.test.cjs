const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');

// Never fall back to .env: this suite creates/drops tables in a dedicated local test database.
const url = new URL(process.env.AUCTION_TEST_DATABASE_URL || 'http://invalid');
if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || !/^\/auction_test(?:_[a-z0-9]+)?$/.test(url.pathname)) {
  throw new Error('Set AUCTION_TEST_DATABASE_URL to a dedicated LOCAL auction_test database. Production URLs are refused.');
}
process.env.DATABASE_URL = url.href;
process.env.JWT_SECRET = 'auction-integration-test-only-key';
require('ts-node').register({ transpileOnly: true, preferTsExts: true,
  compilerOptions: { rootDir: path.resolve(__dirname, '../..') } });
const pool = require('../src/config/db.ts').default;
const { buildAuctionState } = require('../src/services/auctionState.ts');
const { executeAuctionCommand, parseAuctionCommand, expireAuctionCountdowns } = require('../src/services/auctionCommands.ts');
const { authenticateAuction } = require('../src/services/auctionAuth.ts');
const { attachAuctionSocket } = require('../src/auction/socket.ts');
const { WebSocket } = require('ws');
const jwt = require('jsonwebtoken');
const schema = name => fs.readFileSync(path.resolve(__dirname, '../../database/schema', name), 'utf8');
const admin = tenantId => ({ role: 'admin', actorId: 'admin:test', tenantId, expiresAt: Date.now() + 3600000 });
const captain = (tenantId, sessionId, teamId) => ({ role: 'captain', actorId: `captain:${sessionId}:${teamId}`, tenantId, sessionId, teamId, expiresAt: Date.now() + 3600000 });
const state = tenant => buildAuctionState(tenant, 'admin');
function envelope(snapshot, action, payload = {}) {
  return { requestId: randomUUID(), action, payload, sessionId: snapshot.session?.id ?? null,
    roundId: snapshot.currentRoundId ?? null, expectedVersion: snapshot.stateVersion };
}
async function run(actor, action, payload = {}) {
  const result = await executeAuctionCommand(actor, envelope(await state(actor.tenantId), action, payload));
  assert.equal(result.success, true, result.message);
  return result;
}
async function seed(tenant) {
  for (let i = 0; i < 8; i++) await pool.query(`INSERT INTO registrations(tenant_id,battle_tag,wechat_id,wechat_group,primary_roles,self_ranks)
    VALUES($1,$2,$3,'test','["tank"]','{"tank":"钻石3"}')`, [tenant, `player${i}#12345678`, `contact-${i}`]);
  await run(admin(tenant), 'draw-captains', { rankTier: '钻石', teamCount: 2 });
  const s = await state(tenant);
  return { admin: admin(tenant), a: captain(tenant, s.session.id, s.teams[0].id), b: captain(tenant, s.session.id, s.teams[1].id) };
}
async function locked(tenant) { await run(admin(tenant), 'lock', { locked: true }); }
async function expireTimer(tenant, requestId) {
  await pool.query(`UPDATE auction_actions SET result=jsonb_set(result,'{data,countdown,endsAt}',to_jsonb(clock_timestamp()-interval '1 second'))
    WHERE tenant_id=$1 AND request_id=$2 AND action='start-countdown'`, [tenant, requestId]);
}
function sale(snapshot) { return { bidId: snapshot.currentHighestBidId, teamId: snapshot.currentHighestTeamId, amount: snapshot.currentHighestBid }; }
async function waitUntil(fn, label = 'condition') {
  const end = Date.now() + 6000;
  while (Date.now() < end) { if (await fn()) return; await new Promise(r => setTimeout(r, 20)); }
  throw new Error(`Timed out: ${label}`);
}

test('auction migration, transactions, HTTP and real WebSocket integration', async t => {
  t.after(() => pool.end());
  await pool.query('DROP TABLE IF EXISTS auction_actions, auction_control, auction_rounds CASCADE');
  await pool.query(schema('00_ultimate_init_v4.sql'));
  await pool.query("INSERT INTO registrations(tenant_id,battle_tag,wechat_id,wechat_group,primary_roles) VALUES('legacy','legacy#1234','legacy','legacy','[]')");
  await pool.query("INSERT INTO teams(tenant_id,name,version,members) VALUES('legacy','published','auction','[]')");
  await pool.query("INSERT INTO announcements(tenant_id,title) VALUES('legacy','unchanged')");
  await pool.query("INSERT INTO auction_sessions(tenant_id,status) VALUES('legacy','active')");
  await pool.query("INSERT INTO auction_teams(tenant_id,session_id,name,captain_code,budget_remaining) SELECT 'legacy',id,'legacy-team','LEGACY',70 FROM auction_sessions WHERE tenant_id='legacy'");
  await pool.query("INSERT INTO auction_bids(tenant_id,session_id,team_id,player_registration_id,bid_amount) SELECT 'legacy',s.id,t.id,r.id,20 FROM auction_sessions s JOIN auction_teams t ON t.session_id=s.id JOIN registrations r ON r.tenant_id=s.tenant_id WHERE s.tenant_id='legacy'");

  await t.test('migration refuses an active player and rolls back, then preserves existing rows', async () => {
    await pool.query("UPDATE auction_sessions SET current_player_registration_id=(SELECT id FROM registrations WHERE tenant_id='legacy') WHERE tenant_id='legacy'");
    const client = await pool.connect();
    try {
      await assert.rejects(client.query(schema('09_auction_rebuild.sql')), /Finish or pass/);
      await client.query('ROLLBACK');
    } finally { client.release(); }
    assert.equal((await pool.query("SELECT to_regclass('auction_control') AS name")).rows[0].name, null);
    await pool.query("UPDATE auction_sessions SET current_player_registration_id=NULL WHERE tenant_id='legacy'");
    await pool.query(schema('09_auction_rebuild.sql'));
    await pool.query(schema('09_auction_rebuild.sql'));
    assert.equal((await pool.query("SELECT budget_remaining FROM auction_teams WHERE tenant_id='legacy'")).rows[0].budget_remaining, 70);
    assert.equal((await pool.query("SELECT team_name FROM auction_bids WHERE tenant_id='legacy'")).rows[0].team_name, 'legacy-team');
    assert.equal((await pool.query("SELECT name FROM teams WHERE tenant_id='legacy'")).rows[0].name, 'published');
    assert.equal((await pool.query("SELECT title FROM announcements WHERE tenant_id='legacy'")).rows[0].title, 'unchanged');
  });

  await t.test('v5 fresh initialization matches v4 plus migration', async () => {
    const client = await pool.connect();
    try {
      await client.query('DROP SCHEMA IF EXISTS auction_v5_check CASCADE');
      await client.query('CREATE SCHEMA auction_v5_check');
      await client.query('SET search_path TO auction_v5_check');
      await client.query(schema('00_ultimate_init_v5.sql'));
      const columns = await client.query(`SELECT table_schema,table_name,column_name,data_type,is_nullable,
        replace(column_default,'auction_v5_check.','') AS column_default FROM information_schema.columns
        WHERE table_schema IN ('public','auction_v5_check') ORDER BY table_name,ordinal_position`);
      const list = name => columns.rows.filter(r => r.table_schema === name).map(({ table_schema, ...r }) => ({ ...r, column_default: r.column_default?.replaceAll('public.', '') ?? null }));
      assert.deepEqual(list('public'), list('auction_v5_check'));
      const constraints = await client.query(`SELECT n.nspname,c.relname,con.contype,replace(pg_get_constraintdef(con.oid),'auction_v5_check.','') AS definition
        FROM pg_constraint con JOIN pg_class c ON c.oid=con.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname IN ('public','auction_v5_check') ORDER BY c.relname,con.contype,definition`);
      const defs = name => constraints.rows.filter(r => r.nspname === name).map(({ nspname, ...r }) => ({ ...r, definition: r.definition.replaceAll('public.', '') }));
      assert.deepEqual(defs('public'), defs('auction_v5_check'));
    } finally { await client.query('ROLLBACK'); await client.query('SET search_path TO public'); client.release(); }
  });

  const actors = await seed('flow');
  await t.test('role/tenant boundaries, strict numeric validation and side-effect-free reads', async () => {
    await run(actors.admin, 'draw-player');
    for (const value of [0, -1, 1.5, '20', true, null, 181, 2147483648]) {
      const result = await executeAuctionCommand(actors.a, envelope(await state('flow'), 'bid', { bidAmount: value }));
      assert.equal(result.success, false);
    }
    assert.throws(() => parseAuctionCommand({ bidAmount: 10 }), /轮次/);
    await assert.rejects(executeAuctionCommand(actors.a, envelope(await state('flow'), 'reset')), /管理员/);
    const token = jwt.sign({ type: 'auction_captain', tenantId: 'flow', sessionId: actors.a.sessionId, teamId: actors.a.teamId }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await assert.rejects(authenticateAuction(token, 'different'), /社区/);
    const before = await pool.query("SELECT * FROM auction_sessions WHERE tenant_id='flow'");
    await Promise.all(Array.from({ length: 10 }, () => state('flow')));
    assert.deepEqual((await pool.query("SELECT * FROM auction_sessions WHERE tenant_id='flow'")).rows, before.rows);
  });

  let oldRound;
  await t.test('bid history, duplicate delivery, lock and targeted undo', async () => {
    let s = await state('flow');
    const first = envelope(s, 'bid', { bidAmount: 10 });
    const results = await Promise.all([executeAuctionCommand(actors.a, first), executeAuctionCommand(actors.a, first)]);
    assert.deepEqual(results[0], results[1]);
    await assert.rejects(executeAuctionCommand(actors.a, { ...first, payload: { bidAmount: 11 } }), /请求 ID/);
    await run(actors.b, 'bid', { bidAmount: 15 });
    await run(actors.a, 'bid', { bidAmount: 20 });
    s = await state('flow');
    oldRound = s.currentRoundId;
    assert.equal(s.bidHistory.length, 3);
    assert.equal(s.teams.find(t => t.id === actors.a.teamId).budgetRemaining, 180);
    const undo = await executeAuctionCommand(actors.admin, envelope(s, 'undo-to', { bidId: s.bidHistory[1].id }));
    assert.equal(undo.success, false);
    await locked('flow');
    const lockedBid = await executeAuctionCommand(actors.b, envelope(await state('flow'), 'bid', { bidAmount: 21 }));
    assert.equal(lockedBid.success, false);
    const command = envelope(await state('flow'), 'undo-to', { bidId: s.bidHistory[1].id });
    await executeAuctionCommand(actors.admin, command);
    await executeAuctionCommand(actors.admin, command);
    s = await state('flow');
    assert.equal(s.currentHighestBid, 15);
    assert.equal(s.currentHighestTeamId, actors.b.teamId);
    assert.equal(s.bidHistory[2].voided, true);
    assert.equal(s.biddingLocked, true);
    const invalid = await executeAuctionCommand(actors.admin, envelope(s, 'undo-to', { bidId: s.bidHistory[2].id }));
    assert.equal(invalid.success, false);
    await run(actors.admin, 'lock', { locked: false });
    await run(actors.a, 'bid', { bidAmount: 16 });
    assert.equal((await state('flow')).currentHighestBid, 16);
  });

  await t.test('restart same player isolates old requests and retains audit', async () => {
    const previous = await state('flow');
    const delayed = envelope(previous, 'bid', { bidAmount: 30 });
    await locked('flow');
    await run(actors.admin, 'restart');
    let s = await state('flow');
    assert.notEqual(s.currentRoundId, oldRound);
    assert.equal(s.currentPlayer.registrationId, previous.currentPlayer.registrationId);
    assert.equal(s.currentPlayer.passCount, previous.currentPlayer.passCount);
    assert.equal(s.currentHighestBid, 0);
    assert.deepEqual(s.bidHistory, []);
    assert.equal(s.biddingLocked, true);
    await run(actors.admin, 'lock', { locked: false });
    assert.equal((await executeAuctionCommand(actors.b, delayed)).success, false);
    assert.equal((await pool.query('SELECT COUNT(*)::int AS count FROM auction_bids WHERE round_id=$1', [oldRound])).rows[0].count, 4);
  });

  await t.test('sale exactly once; delayed bid and duplicate sale cannot affect next player', async () => {
    await run(actors.a, 'bid', { bidAmount: 20 });
    const beforeLock = await state('flow');
    const lateBid = envelope(beforeLock, 'bid', { bidAmount: 21 });
    await locked('flow');
    let s = await state('flow');
    const wrong = envelope(s, 'finish-current', { ...sale(s), amount: 19 });
    assert.equal((await executeAuctionCommand(actors.admin, wrong)).success, false);
    const command = envelope(s, 'finish-current', sale(s));
    const duplicate = { ...command, requestId: randomUUID() };
    const results = await Promise.all([executeAuctionCommand(actors.admin, command), executeAuctionCommand(actors.admin, duplicate)]);
    assert.equal(results.filter(r => r.success).length, 1);
    s = await state('flow');
    assert.equal(s.currentPlayer, null);
    assert.deepEqual(s.bidHistory, []);
    const team = s.teams.find(t => t.id === actors.a.teamId);
    assert.equal(team.budgetRemaining, 160);
    assert.equal(team.members.length, 1);
    assert.equal(team.members[0].soldPrice, 20);
    await run(actors.admin, 'draw-player');
    assert.equal((await executeAuctionCommand(actors.b, lateBid)).success, false);
    const winningCommand = results[0].success ? command : duplicate;
    assert.equal((await executeAuctionCommand(actors.admin, winningCommand)).success, true);
    s = await state('flow');
    assert.equal(s.currentHighestBid, 0);
    assert.equal(s.teams.find(t => t.id === actors.a.teamId).budgetRemaining, 160);
  });

  await t.test('late conflicting bids, unknown receipt cancellation, flow regressions and reset', async () => {
    let s = await state('flow');
    const sameVersion = [envelope(s, 'bid', { bidAmount: 10 }), envelope(s, 'bid', { bidAmount: 11 })];
    const bids = await Promise.all([executeAuctionCommand(actors.a, sameVersion[0]), executeAuctionCommand(actors.b, sameVersion[1])]);
    assert.equal(bids.filter(r => r.success).length, 1);
    const cancelled = envelope(await state('flow'), 'bid', { bidAmount: 25 });
    assert.equal((await executeAuctionCommand(actors.a, cancelled, true)).success, false);
    assert.equal((await executeAuctionCommand(actors.a, cancelled)).success, false);
    await locked('flow');
    await run(actors.admin, 'restart');
    await run(actors.admin, 'pass-current');
    s = await state('flow');
    assert.ok(s.passedPool.some(p => p.passCount === 1));
    await run(actors.admin, 'manual-assign', { registrationId: s.pool[0].registrationId, teamId: actors.b.teamId });
    await run(actors.admin, 'anonymous-mode', { anonymousMode: true });
    await run(actors.admin, 'draw-player');
    const captainState = await buildAuctionState('flow', 'captain');
    assert.equal(captainState.currentPlayer.battleTag, null);
    assert.deepEqual(captainState.pool, []);
    assert.deepEqual(captainState.passedPool, []);
    assert.ok(captainState.teams.every(t => !('captainCode' in t)));
    const before = await state('flow');
    const oldCmd = envelope(before, 'bid', { bidAmount: 50 });
    await run(actors.admin, 'reset');
    const after = await state('flow');
    assert.equal(after.session, null);
    assert.ok(BigInt(after.stateVersion) > BigInt(before.stateVersion));
    await assert.rejects(executeAuctionCommand(actors.a, oldCmd), /失效/);
    assert.ok((await pool.query("SELECT COUNT(*)::int AS count FROM auction_bids WHERE tenant_id='flow'")).rows[0].count > 0);
    assert.ok((await pool.query("SELECT COUNT(*)::int AS count FROM auction_actions WHERE tenant_id='flow'")).rows[0].count > 0);
  });

  await t.test('controlled lock order: lock freezes latest same-round quote; lock first rejects bid', async () => {
    const { admin: owner, a } = await seed('race');
    await run(owner, 'draw-player');
    let s = await state('race');
    const staleLock = envelope(s, 'lock', { locked: true });
    await executeAuctionCommand(a, envelope(s, 'bid', { bidAmount: 10 }));
    assert.equal((await executeAuctionCommand(owner, staleLock)).success, true);
    assert.equal((await state('race')).currentHighestBid, 10);
    assert.equal((await state('race')).biddingLocked, true);
    await run(owner, 'lock', { locked: false });
    s = await state('race');
    const staleBid = envelope(s, 'bid', { bidAmount: 11 });
    await executeAuctionCommand(owner, envelope(s, 'lock', { locked: true }));
    assert.equal((await executeAuctionCommand(a, staleBid)).success, false);
    assert.equal((await state('race')).currentHighestBid, 10);
  });

  await t.test('countdown validation, durable deadline, duplicate start and manual cancellation', async () => {
    const { admin: owner, a } = await seed('timer');
    assert.equal((await executeAuctionCommand(owner, envelope(await state('timer'), 'start-countdown', { durationSeconds: 300 }))).success, false);
    await run(owner, 'draw-player');
    for (const value of [0, -1, 1.2, '300', true, null, 7201]) {
      assert.equal((await executeAuctionCommand(owner, envelope(await state('timer'), 'start-countdown', { durationSeconds: value }))).success, false);
    }
    await assert.rejects(executeAuctionCommand(a, envelope(await state('timer'), 'start-countdown', { durationSeconds: 300 })), /管理员/);
    const first = envelope(await state('timer'), 'start-countdown', { durationSeconds: 300 });
    const started = await executeAuctionCommand(owner, first);
    assert.equal(started.success, true);
    assert.deepEqual(await executeAuctionCommand(owner, first), started);
    let s = await state('timer');
    assert.equal(Date.parse(s.countdown.endsAt) - Date.parse(s.countdown.startedAt), 300000);
    assert.ok(Math.abs(Date.parse(s.serverTime) - Date.now()) < 3000);
    await run(a, 'bid', { bidAmount: 20 });
    assert.deepEqual((await state('timer')).countdown, s.countdown);
    const renewed = await run(owner, 'start-countdown', { durationSeconds: 600 });
    await expireTimer('timer', first.requestId);
    await expireAuctionCountdowns();
    s = await state('timer');
    assert.equal(s.countdown.id, renewed.requestId);
    assert.equal(s.biddingLocked, false);
    await locked('timer');
    await run(owner, 'lock', { locked: false });
    await expireTimer('timer', renewed.requestId);
    await expireAuctionCountdowns();
    s = await state('timer');
    assert.equal(s.countdown, null);
    assert.equal(s.biddingLocked, false);
    assert.equal(s.currentHighestBid, 20);
  });

  await t.test('late bid enforces deadline without a scheduler; multiple workers lock exactly once', async () => {
    const owner = admin('timer');
    const s0 = await state('timer');
    const a = captain('timer', s0.session.id, s0.teams[0].id);
    const started = await run(owner, 'start-countdown', { durationSeconds: 300 });
    const lateBid = envelope(await state('timer'), 'bid', { bidAmount: 21 });
    await expireTimer('timer', started.requestId);
    const rejected = await executeAuctionCommand(a, lateBid);
    assert.equal(rejected.success, false);
    let s = await state('timer');
    assert.equal(s.biddingLocked, true);
    assert.equal(s.countdown.expired, true);
    assert.equal(s.currentHighestBid, 20);
    assert.equal(s.bidHistory.length, 1);
    assert.equal(s.stateVersion, rejected.stateVersion);
    const renewed = await run(owner, 'start-countdown', { durationSeconds: 300 });
    s = await state('timer');
    assert.equal(s.biddingLocked, false);
    assert.equal(s.currentHighestBid, 20);
    assert.equal(s.countdown.expired, false);
    await expireTimer('timer', renewed.requestId);
    await Promise.all([expireAuctionCountdowns(), expireAuctionCountdowns(), expireAuctionCountdowns()]);
    s = await state('timer');
    assert.equal(s.biddingLocked, true);
    assert.equal(BigInt(s.stateVersion), BigInt(renewed.stateVersion) + 1n);
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM auction_actions WHERE tenant_id='timer' AND action='countdown-expired'")).rows[0].count, 2);
    await run(owner, 'finish-current', sale(s));
    await run(owner, 'draw-player');
    s = await state('timer');
    assert.equal(s.countdown, null);
    assert.equal(s.biddingLocked, false);
    assert.equal(s.currentHighestBid, 0);
  });

  await t.test('restart, pass and reset isolate old countdowns', async () => {
    const owner = admin('timer');
    const started = await run(owner, 'start-countdown', { durationSeconds: 300 });
    await locked('timer');
    await run(owner, 'restart');
    assert.equal((await state('timer')).countdown, null);
    await run(owner, 'lock', { locked: false });
    await expireTimer('timer', started.requestId);
    await expireAuctionCountdowns();
    assert.equal((await state('timer')).biddingLocked, false);
    const passedTimer = await run(owner, 'start-countdown', { durationSeconds: 300 });
    await expireTimer('timer', passedTimer.requestId);
    await expireAuctionCountdowns();
    await run(owner, 'pass-current');
    await run(owner, 'draw-player');
    assert.equal((await state('timer')).countdown, null);
    const resetTimer = await run(owner, 'start-countdown', { durationSeconds: 300 });
    await run(owner, 'reset');
    await run(owner, 'draw-captains', { rankTier: '钻石', teamCount: 2 });
    await run(owner, 'draw-player');
    await expireTimer('timer', resetTimer.requestId);
    await expireAuctionCountdowns();
    assert.equal((await state('timer')).countdown, null);
    assert.equal((await state('timer')).biddingLocked, false);
  });

  await t.test('fresh players precede passed pool; both pools allow manual assignment and remain admin-only', async () => {
    const { admin: owner, a } = await seed('pools');
    const seen = new Set();
    for (let i = 0; i < 6; i++) {
      await run(owner, 'draw-player');
      const s = await state('pools');
      assert.equal(s.currentPlayer.passCount, 0);
      assert.equal(seen.has(s.currentPlayer.registrationId), false);
      seen.add(s.currentPlayer.registrationId);
      await locked('pools');
      await run(owner, 'pass-current');
      const after = await state('pools');
      assert.equal(after.pool.length, 5 - i);
      assert.equal(after.passedPool.length, i + 1);
      assert.equal(after.actions.canDrawPlayer, true);
    }
    await run(owner, 'draw-player');
    let s = await state('pools');
    assert.equal(s.currentPlayer.passCount, 1);
    assert.equal(seen.has(s.currentPlayer.registrationId), true);
    const id = s.currentPlayer.registrationId;
    await locked('pools');
    await run(owner, 'pass-current');
    s = await state('pools');
    assert.equal(s.passedPool.find(p => p.registrationId === id).passCount, 2);
    await run(owner, 'manual-assign', { registrationId: id, teamId: a.teamId });
    s = await state('pools');
    assert.equal(s.passedPool.length, 5);
    assert.equal(s.teams.find(t => t.id === a.teamId).members[0].registrationId, id);
    await run(owner, 'anonymous-mode', { anonymousMode: true });
    assert.ok((await state('pools')).passedPool.every(p => p.masked));
    const captainState = await buildAuctionState('pools', 'captain');
    assert.deepEqual(captainState.pool, []);
    assert.deepEqual(captainState.passedPool, []);
    for (const player of s.passedPool) await run(owner, 'manual-assign', { registrationId: player.registrationId, teamId: a.teamId });
    assert.equal((await state('pools')).actions.canDrawPlayer, false);
    assert.equal((await executeAuctionCommand(owner, envelope(await state('pools'), 'draw-player'))).success, false);
  });

  await t.test('server restart recovers an expired countdown even without connected viewers', async () => {
    const { admin: owner } = await seed('offline-timer');
    await run(owner, 'draw-player');
    const { createServer } = require('node:http');
    const oldHub = attachAuctionSocket(createServer());
    let timer;
    try {
      await oldHub.ready;
      timer = await run(owner, 'start-countdown', { durationSeconds: 300 });
    } finally { await oldHub.close(); }
    await expireTimer('offline-timer', timer.requestId);
    assert.equal((await state('offline-timer')).biddingLocked, false);
    const newHub = attachAuctionSocket(createServer());
    try {
      await newHub.ready;
      await waitUntil(async () => (await state('offline-timer')).biddingLocked, 'countdown recovery without viewers');
      const s = await state('offline-timer');
      assert.equal(s.countdown.expired, true);
      assert.equal(s.countdown.id, timer.requestId);
      assert.equal(s.actions.canPassCurrent, true);
    } finally { await newHub.close(); }
  });

  await t.test('HTTP authorization, WS cross-server notifications, reconnect receipts and reset', async () => {
    const actors = await seed('socket');
    const express = require('express');
    const { createServer } = require('node:http');
    const app = express();
    app.use(express.json());
    app.use(require('../src/middlewares/tenant.ts').tenantMiddleware);
    app.use('/api', require('../src/routes/auction.ts').default);
    const server1 = createServer(app), server2 = createServer(app);
    const hub1 = attachAuctionSocket(server1), hub2 = attachAuctionSocket(server2);
    server1.listen(0, '127.0.0.1'); server2.listen(0, '127.0.0.1');
    await Promise.all([once(server1, 'listening'), once(server2, 'listening'), hub1.ready, hub2.ready]);
    const sockets = [];
    t.after(async () => {
      sockets.forEach(s => s.close());
      await Promise.all([hub1.close(), hub2.close()]);
      server1.closeAllConnections(); server2.closeAllConnections();
      await Promise.all([new Promise(r => server1.close(r)), new Promise(r => server2.close(r))]);
    });
    const adminToken = jwt.sign({ role: 'admin', username: 'test', tenantId: 'socket' }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const capToken = jwt.sign({ type: 'auction_captain', tenantId: 'socket', sessionId: actors.a.sessionId, teamId: actors.a.teamId }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const base = `http://127.0.0.1:${server1.address().port}/api`;
    const forbidden = await fetch(`${base}/admin/auction/state`, { headers: { Authorization: `Bearer ${capToken}`, 'X-Tenant-Id': 'socket' } });
    assert.equal(forbidden.status, 403);
    const legacy = await fetch(`${base}/auction/bid`, { method: 'POST', headers: { Authorization: `Bearer ${capToken}`, 'X-Tenant-Id': 'socket', 'Content-Type': 'application/json' }, body: JSON.stringify({ bidAmount: 100 }) });
    assert.equal(legacy.status, 409);
    const connect = async (server, token) => {
      const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}/api/auction/ws`);
      sockets.push(ws);
      const messages = [];
      ws.on('message', data => messages.push(JSON.parse(data)));
      await once(ws, 'open');
      ws.send(JSON.stringify({ type: 'auth', token, tenantId: 'socket' }));
      await waitUntil(() => messages.some(m => m.type === 'state'), 'initial WS state');
      return { ws, messages, latest: () => messages.filter(m => m.type === 'state').at(-1).data };
    };
    const owner = await connect(server1, adminToken);
    const bidder = await connect(server2, capToken);
    const draw = envelope(owner.latest(), 'draw-player');
    owner.ws.send(JSON.stringify({ type: 'command', command: draw }));
    await waitUntil(() => bidder.latest().currentPlayer, 'cross-server draw notification');
    const bid = envelope(bidder.latest(), 'bid', { bidAmount: 22 });
    bidder.ws.send(JSON.stringify({ type: 'command', command: bid }));
    await waitUntil(() => owner.latest().currentHighestBid === 22, 'admin bid synchronization');
    assert.equal(owner.latest().bidHistory.at(-1).amount, 22);
    assert.equal(bidder.latest().teams.some(t => 'captainCode' in t), false);
    bidder.ws.close();
    const recovered = await connect(server2, capToken);
    recovered.ws.send(JSON.stringify({ type: 'receipt', command: bid }));
    await waitUntil(() => recovered.messages.some(m => m.type === 'ack' && m.requestId === bid.requestId), 'reconnect receipt');
    assert.equal(recovered.messages.find(m => m.type === 'ack').success, true);
    assert.equal((await state('socket')).bidHistory.length, 1);
    await run(actors.admin, 'start-countdown', { durationSeconds: 1 });
    await waitUntil(() => owner.latest().countdown && recovered.latest().countdown, 'countdown synchronization');
    assert.equal(owner.latest().countdown.endsAt, recovered.latest().countdown.endsAt);
    await waitUntil(() => owner.latest().biddingLocked && recovered.latest().biddingLocked, 'automatic lock on both servers');
    assert.equal(owner.latest().countdown.expired, true);
    assert.equal(owner.latest().currentHighestBid, 22);
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM auction_actions WHERE tenant_id='socket' AND action='countdown-expired'")).rows[0].count, 1);
    await run(actors.admin, 'reset');
    await waitUntil(() => owner.latest().session === null, 'reset notification');
    await waitUntil(() => recovered.messages.some(m => m.code === 401), 'captain eviction');
  });
});
