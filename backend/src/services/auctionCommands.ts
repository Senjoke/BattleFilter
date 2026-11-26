import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { PoolClient } from 'pg';
import pool from '../config/db';
import { expireLockedCountdown, expiredCountdownTenantsQuery } from './auctionCountdown';
import { getRegistrationPlayer, getInitialBudget, shuffle, generateCaptainCode, rankTiers } from './auctionState';

export interface AuctionActor {
  tenantId: string;
  role: 'admin' | 'captain';
  actorId: string;
  sessionId?: number;
  teamId?: number;
  expiresAt: number;
}

export interface AuctionCommand {
  requestId: string;
  action: string;
  sessionId: number | null;
  roundId: string | null;
  expectedVersion: string;
  payload: Record<string, any>;
}

export class AuctionError extends Error {
  constructor(public code: number, message: string) { super(message); }
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const actions = new Set(['draw-captains', 'draw-player', 'bid', 'lock', 'start-countdown', 'restart', 'undo-to', 'finish-current', 'pass-current', 'manual-assign', 'anonymous-mode', 'reset']);
const fail = (code: number, message: string): never => { throw new AuctionError(code, message); };
const positiveInt = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 2147483647;

export function parseAuctionCommand(value: any): AuctionCommand {
  if (!value || typeof value !== 'object' || !uuid.test(value.requestId) || !actions.has(value.action)
    || typeof value.expectedVersion !== 'string' || !/^\d{1,19}$/.test(value.expectedVersion)
    || !(value.sessionId === null || positiveInt(value.sessionId))
    || !(value.roundId === null || (typeof value.roundId === 'string' && uuid.test(value.roundId)))
    || !value.payload || typeof value.payload !== 'object' || Array.isArray(value.payload)) {
    return fail(400, '拍卖请求缺少有效的轮次或版本，请刷新页面');
  }
  return { requestId: value.requestId.toLowerCase(), action: value.action, sessionId: value.sessionId,
    roundId: value.roundId, expectedVersion: value.expectedVersion, payload: value.payload };
}

export async function validateActor(actor: AuctionActor, db: Pick<PoolClient, 'query'> = pool) {
  if (actor.expiresAt <= Date.now()) fail(401, '登录已过期，请重新登录');
  if (actor.role === 'captain') {
    const team = await db.query('SELECT id FROM auction_teams WHERE tenant_id=$1 AND session_id=$2 AND id=$3',
      [actor.tenantId, actor.sessionId, actor.teamId]);
    if (!team.rowCount) fail(401, '拍卖队长身份已失效');
  }
}

async function lockTenant(client: PoolClient, tenantId: string) {
  // Covers creation/reset too, where there may be no session row to lock yet.
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('battlefilter-auction:' || $1, 0))", [tenantId]);
  await client.query('INSERT INTO auction_control(tenant_id) VALUES($1) ON CONFLICT DO NOTHING', [tenantId]);
  return (await client.query('SELECT state_version FROM auction_control WHERE tenant_id=$1 FOR UPDATE', [tenantId])).rows[0];
}

async function clearLocks(client: PoolClient, tenantId: string, sessionId: number, teamId: number | null = null, amount = 0) {
  await client.query(`UPDATE auction_teams SET locked_bid_amount=CASE WHEN id=$3 THEN $4 ELSE 0 END, updated_at=NOW()
    WHERE tenant_id=$1 AND session_id=$2`, [tenantId, sessionId, teamId, amount]);
}

async function startRound(client: PoolClient, tenantId: string, sessionId: number, registrationId: number, locked: boolean) {
  const player = (await client.query('SELECT battle_tag FROM registrations WHERE tenant_id=$1 AND id=$2', [tenantId, registrationId])).rows[0];
  if (!player) fail(409, '该选手报名已不存在');
  const roundId = randomUUID();
  await client.query(`INSERT INTO auction_rounds(id,tenant_id,session_id,registration_id,player_name)
    VALUES($1,$2,$3,$4,$5)`, [roundId, tenantId, sessionId, registrationId, player.battle_tag]);
  await clearLocks(client, tenantId, sessionId);
  await client.query(`UPDATE auction_sessions SET current_round_id=$1,current_player_registration_id=$2,
    current_highest_team_id=NULL,current_highest_bid_id=NULL,current_highest_bid=0,bidding_locked=$3 WHERE id=$4 AND tenant_id=$5`,
    [roundId, registrationId, locked, sessionId, tenantId]);
  return roundId;
}

async function closeRound(client: PoolClient, tenantId: string, session: any, status: string) {
  await client.query('UPDATE auction_rounds SET status=$1,closed_at=clock_timestamp() WHERE tenant_id=$2 AND id=$3 AND status=\'open\'',
    [status, tenantId, session.current_round_id]);
  await clearLocks(client, tenantId, session.id);
  await client.query(`UPDATE auction_sessions SET current_round_id=NULL,current_player_registration_id=NULL,
    current_highest_team_id=NULL,current_highest_bid_id=NULL,current_highest_bid=0,bidding_locked=FALSE WHERE tenant_id=$1 AND id=$2`,
    [tenantId, session.id]);
}

async function mutate(client: PoolClient, actor: AuctionActor, command: AuctionCommand, session: any) {
  const tenantId = actor.tenantId;
  const p = command.payload;
  if (command.action === 'draw-captains') {
    if (session) fail(409, '已有拍卖分队，请先重置');
    if (!rankTiers.includes(p.rankTier)) fail(400, '请选择有效的队长段位');
    const rows = await client.query('SELECT * FROM registrations WHERE tenant_id=$1 ORDER BY created_at', [tenantId]);
    const registrations = rows.rows.map(getRegistrationPlayer);
    if (!positiveInt(p.teamCount) || p.teamCount < 2 || p.teamCount > registrations.length) fail(400, '队伍数必须为至少 2 的整数，且不能超过报名人数');
    const candidates = registrations.filter(player => player.captainTier === p.rankTier);
    if (candidates.length < p.teamCount) fail(400, '所选段位人数不足');
    const budget = getInitialBudget(p.teamCount);
    const created = (await client.query(`INSERT INTO auction_sessions(tenant_id,status,team_count,initial_budget,last_action)
      VALUES($1,'active',$2,$3,'draw-captains') RETURNING id`, [tenantId, p.teamCount, budget])).rows[0];
    for (const player of registrations) {
      await client.query('INSERT INTO auction_players(tenant_id,session_id,registration_id) VALUES($1,$2,$3)', [tenantId, created.id, player.id]);
    }
    const captains = shuffle(candidates).slice(0, p.teamCount);
    for (const [index, captain] of captains.entries()) {
      let code = generateCaptainCode();
      while ((await client.query('SELECT 1 FROM auction_teams WHERE tenant_id=$1 AND captain_code=$2', [tenantId, code])).rowCount) code = generateCaptainCode();
      await client.query(`INSERT INTO auction_teams(tenant_id,session_id,name,captain_registration_id,captain_code,budget_total,budget_remaining)
        VALUES($1,$2,$3,$4,$5,$6,$6)`, [tenantId, created.id, `队伍 ${index + 1}`, captain.id, code, budget]);
      await client.query("UPDATE auction_players SET status='captain' WHERE tenant_id=$1 AND session_id=$2 AND registration_id=$3", [tenantId, created.id, captain.id]);
    }
    return { message: '队长抽取成功', sessionId: created.id };
  }
  if (!session || session.status !== 'active') fail(409, '拍卖场次已结束或不存在');

  if (command.action === 'reset') {
    if (session.current_round_id) await closeRound(client, tenantId, session, 'reset');
    await client.query('DELETE FROM auction_sessions WHERE tenant_id=$1 AND id=$2', [tenantId, session.id]);
    return { message: '拍卖已重置' };
  }
  if (command.action === 'anonymous-mode') {
    if (typeof p.anonymousMode !== 'boolean') fail(400, '匿名开关参数无效');
    await client.query('UPDATE auction_sessions SET anonymous_mode=$1 WHERE tenant_id=$2 AND id=$3', [p.anonymousMode, tenantId, session.id]);
    return { message: p.anonymousMode ? '匿名拍卖已开启' : '匿名拍卖已关闭' };
  }
  if (command.action === 'manual-assign') {
    if (!positiveInt(p.registrationId) || !positiveInt(p.teamId)) fail(400, '选手或队伍参数无效');
    const team = await client.query('SELECT id FROM auction_teams WHERE tenant_id=$1 AND session_id=$2 AND id=$3', [tenantId, session.id, p.teamId]);
    if (!team.rowCount) fail(400, '目标队伍无效');
    const assigned = await client.query(`UPDATE auction_players SET status='manual_assigned',team_id=$1,sold_price=0,assigned_type='manual',updated_at=NOW()
      WHERE tenant_id=$2 AND session_id=$3 AND registration_id=$4 AND status='pool'`, [p.teamId, tenantId, session.id, p.registrationId]);
    if (!assigned.rowCount) fail(409, '只能分配未分配选手池或流拍池中的选手');
    return { message: '手动分队成功' };
  }
  if (command.action === 'draw-player') {
    if (session.current_round_id || session.current_player_registration_id) fail(409, '当前选手尚未成交或流拍');
    const player = (await client.query(`SELECT registration_id FROM auction_players WHERE tenant_id=$1 AND session_id=$2 AND status='pool'
      ORDER BY CASE WHEN pass_count=0 THEN 0 ELSE 1 END, RANDOM() LIMIT 1 FOR UPDATE`, [tenantId, session.id])).rows[0];
    if (!player) fail(400, '未分配选手池为空');
    await client.query("UPDATE auction_players SET status='current',updated_at=NOW() WHERE tenant_id=$1 AND session_id=$2 AND registration_id=$3", [tenantId, session.id, player.registration_id]);
    const roundId = await startRound(client, tenantId, session.id, player.registration_id, false);
    return { message: '已抽取下一位', roundId };
  }

  if (!session.current_round_id || !session.current_player_registration_id) fail(409, '当前没有正在竞拍的选手');
  const current = await client.query("SELECT id FROM auction_players WHERE tenant_id=$1 AND session_id=$2 AND registration_id=$3 AND status='current' FOR UPDATE",
    [tenantId, session.id, session.current_player_registration_id]);
  if (!current.rowCount) fail(409, '选手状态已变化，请刷新核对');

  if (command.action === 'start-countdown') {
    if (!positiveInt(p.durationSeconds) || p.durationSeconds > 7200) fail(400, '倒计时必须为 1 至 7200 秒的整数');
    const clock = (await client.query('SELECT clock_timestamp() AS now')).rows[0].now as Date;
    const countdown = { id: command.requestId, durationSeconds: p.durationSeconds,
      startedAt: clock.toISOString(), endsAt: new Date(clock.getTime() + p.durationSeconds * 1000).toISOString(), expired: false };
    await client.query('UPDATE auction_sessions SET bidding_locked=FALSE WHERE tenant_id=$1 AND id=$2', [tenantId, session.id]);
    return { message: '倒计时已开启，竞价已开放', countdown };
  }
  if (command.action === 'bid') {
    if (session.bidding_locked) fail(409, '管理员已锁定竞价');
    if (!positiveInt(p.bidAmount)) fail(400, '出价必须是有效的正整数');
    if (p.bidAmount <= Number(session.current_highest_bid)) fail(409, '出价必须大于当前最高价');
    const team = (await client.query('SELECT * FROM auction_teams WHERE tenant_id=$1 AND session_id=$2 AND id=$3 FOR UPDATE', [tenantId, session.id, actor.teamId])).rows[0];
    if (!team || p.bidAmount > team.budget_remaining) fail(400, '出价不能超过本队剩余资金');
    const bid = (await client.query(`INSERT INTO auction_bids(tenant_id,session_id,team_id,team_name,player_registration_id,bid_amount,round_id,request_id,created_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,clock_timestamp()) RETURNING id`,
      [tenantId, session.id, team.id, team.name, session.current_player_registration_id, p.bidAmount, session.current_round_id, command.requestId])).rows[0];
    await clearLocks(client, tenantId, session.id, team.id, p.bidAmount);
    await client.query('UPDATE auction_sessions SET current_highest_bid_id=$1,current_highest_team_id=$2,current_highest_bid=$3 WHERE tenant_id=$4 AND id=$5',
      [bid.id, team.id, p.bidAmount, tenantId, session.id]);
    return { message: '出价成功', bidId: bid.id, teamId: team.id, amount: p.bidAmount };
  }
  if (command.action === 'lock') {
    if (typeof p.locked !== 'boolean') fail(400, '锁定状态无效');
    await client.query('UPDATE auction_sessions SET bidding_locked=$1 WHERE tenant_id=$2 AND id=$3', [p.locked, tenantId, session.id]);
    return { message: p.locked ? '竞价已锁定' : '竞价已恢复' };
  }
  if (!session.bidding_locked) fail(409, '请先锁定当前竞价');

  if (command.action === 'restart') {
    await client.query(`UPDATE auction_bids SET voided_at=clock_timestamp(),voided_by=$1,void_reason='restart'
      WHERE tenant_id=$2 AND round_id=$3 AND voided_at IS NULL`, [actor.actorId, tenantId, session.current_round_id]);
    await closeRound(client, tenantId, session, 'restarted');
    const roundId = await startRound(client, tenantId, session.id, session.current_player_registration_id, true);
    return { message: '已重新竞价，请核对后恢复竞价', roundId };
  }
  if (command.action === 'undo-to') {
    if (!positiveInt(p.bidId)) fail(400, '请选择有效报价');
    const target = (await client.query('SELECT * FROM auction_bids WHERE tenant_id=$1 AND round_id=$2 AND id=$3 AND voided_at IS NULL',
      [tenantId, session.current_round_id, p.bidId])).rows[0];
    if (!target || target.id >= session.current_highest_bid_id) fail(409, '只能撤销到当前轮次内更早的有效报价');
    const team = (await client.query('SELECT budget_remaining FROM auction_teams WHERE tenant_id=$1 AND session_id=$2 AND id=$3 FOR UPDATE',
      [tenantId, session.id, target.team_id])).rows[0];
    if (!team || team.budget_remaining < target.bid_amount) fail(409, '目标报价队伍不存在或资金不足');
    await client.query(`UPDATE auction_bids SET voided_at=clock_timestamp(),voided_by=$1,void_reason='undo'
      WHERE tenant_id=$2 AND round_id=$3 AND id>$4 AND voided_at IS NULL`, [actor.actorId, tenantId, session.current_round_id, target.id]);
    await clearLocks(client, tenantId, session.id, target.team_id, target.bid_amount);
    await client.query('UPDATE auction_sessions SET current_highest_bid_id=$1,current_highest_team_id=$2,current_highest_bid=$3 WHERE tenant_id=$4 AND id=$5',
      [target.id, target.team_id, target.bid_amount, tenantId, session.id]);
    return { message: '已撤销后续报价，当前仍为锁定状态', bidId: target.id, teamId: target.team_id, amount: target.bid_amount };
  }
  if (command.action === 'pass-current') {
    if (session.current_highest_bid_id || Number(session.current_highest_bid) !== 0) fail(409, '已有报价，不能流拍');
    await client.query(`UPDATE auction_players SET status='pool',pass_count=pass_count+1,last_passed_at=clock_timestamp(),updated_at=NOW()
      WHERE tenant_id=$1 AND session_id=$2 AND registration_id=$3`, [tenantId, session.id, session.current_player_registration_id]);
    await closeRound(client, tenantId, session, 'passed');
    return { message: '已标记流拍' };
  }
  if (command.action === 'finish-current') {
    if (!session.current_highest_bid_id || p.bidId !== session.current_highest_bid_id
      || p.teamId !== session.current_highest_team_id || p.amount !== Number(session.current_highest_bid)) fail(409, '报价已变化，请重新核对成交队伍和价格');
    const deducted = await client.query(`UPDATE auction_teams SET budget_remaining=budget_remaining-$1,updated_at=NOW()
      WHERE tenant_id=$2 AND session_id=$3 AND id=$4 AND budget_remaining >= $1`, [p.amount, tenantId, session.id, p.teamId]);
    if (!deducted.rowCount) fail(409, '成交队伍不存在或资金不足');
    await client.query(`UPDATE auction_players SET status='sold',team_id=$1,sold_price=$2,assigned_type='auction',updated_at=NOW()
      WHERE tenant_id=$3 AND session_id=$4 AND registration_id=$5`, [p.teamId, p.amount, tenantId, session.id, session.current_player_registration_id]);
    await closeRound(client, tenantId, session, 'sold');
    return { message: '拍卖成交成功', teamId: p.teamId, amount: p.amount, registrationId: session.current_player_registration_id };
  }
  return fail(400, '不支持的拍卖操作');
}

// reconcile=true records a cancelled receipt if the original request has not run.
// A late original request then sees that receipt instead of executing unexpectedly.
export async function executeAuctionCommand(actor: AuctionActor, input: unknown, reconcile = false) {
  const command = parseAuctionCommand(input);
  if (actor.role === 'captain' && command.action !== 'bid') fail(403, '仅管理员可执行此操作');
  if (actor.role === 'admin' && command.action === 'bid') fail(403, '请使用队长身份出价');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const control = await lockTenant(client, actor.tenantId);
    await validateActor(actor, client);
    const existing = (await client.query('SELECT command,result FROM auction_actions WHERE tenant_id=$1 AND actor_id=$2 AND request_id=$3',
      [actor.tenantId, actor.actorId, command.requestId])).rows[0];
    if (existing) {
      if (!isDeepStrictEqual(existing.command, command)) fail(409, '请求 ID 已用于其他操作');
      await client.query('COMMIT');
      return existing.result;
    }
    const session = (await client.query('SELECT * FROM auction_sessions WHERE tenant_id=$1 FOR UPDATE', [actor.tenantId])).rows[0];
    await expireLockedCountdown(client, actor.tenantId, session, control);
    let result: any;
    await client.query('SAVEPOINT auction_operation');
    try {
      if (reconcile) fail(409, '原操作未被受理，已取消；请核对最新状态后重新操作');
      const sameRound = (session?.id ?? null) === command.sessionId && (session?.current_round_id ?? null) === command.roundId;
      // Closing bids may freeze a newer quote in the SAME round. Settlement still requires an exact snapshot.
      const canFreezeLatest = command.action === 'lock' && command.payload.locked === true
        && BigInt(command.expectedVersion) <= BigInt(control.state_version);
      if (!sameRound || (String(control.state_version) !== command.expectedVersion && !canFreezeLatest)) fail(409, '拍卖状态已变化，请核对后重新操作');
      if (actor.role === 'captain' && actor.sessionId !== session?.id) fail(401, '拍卖队长身份已失效');
      const data = await mutate(client, actor, command, session);
      await client.query('UPDATE auction_sessions SET last_action=$1,updated_at=NOW() WHERE tenant_id=$2', [command.action, actor.tenantId]);
      const version = (await client.query('UPDATE auction_control SET state_version=state_version+1 WHERE tenant_id=$1 RETURNING state_version', [actor.tenantId])).rows[0].state_version;
      result = { success: true, code: 200, requestId: command.requestId, message: data.message, data, stateVersion: String(version) };
      await client.query("SELECT pg_notify('battlefilter_auction', $1)", [actor.tenantId]);
    } catch (error) {
      if (!(error instanceof AuctionError)) throw error;
      await client.query('ROLLBACK TO SAVEPOINT auction_operation');
      result = { success: false, code: error.code, requestId: command.requestId, message: error.message, stateVersion: String(control.state_version) };
    }
    await client.query(`INSERT INTO auction_actions(tenant_id,actor_id,request_id,session_id,round_id,action,command,result)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [actor.tenantId, actor.actorId, command.requestId, command.sessionId, command.roundId, command.action, command, result]);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

// Runs even with no viewers; each process may call it safely using the same tenant locks as bidding.
export async function expireAuctionCountdowns() {
  const candidates = await pool.query(expiredCountdownTenantsQuery);
  for (const { tenant_id: tenantId } of candidates.rows) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const control = await lockTenant(client, tenantId);
      const session = (await client.query('SELECT * FROM auction_sessions WHERE tenant_id=$1 FOR UPDATE', [tenantId])).rows[0];
      await expireLockedCountdown(client, tenantId, session, control);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }
}
