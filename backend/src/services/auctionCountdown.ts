import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';

// Successful lifecycle events are already durable in auction_actions. Bids do not reset the clock.
const latestCountdownEvent = `SELECT action,result FROM auction_actions
  WHERE tenant_id=$1 AND session_id=$2 AND round_id=$3
    AND action IN ('start-countdown','lock','countdown-expired') AND result->>'success'='true'
  ORDER BY (result->>'stateVersion')::bigint DESC LIMIT 1`;

export async function readAuctionCountdown(db: Pick<PoolClient, 'query'>, tenantId: string, session: any) {
  if (!session?.current_round_id) return null;
  const event = (await db.query(latestCountdownEvent, [tenantId, session.id, session.current_round_id])).rows[0];
  if (event?.action === 'start-countdown' || event?.action === 'countdown-expired') return event.result.data.countdown;
  return null;
}

// Caller must hold the tenant advisory lock and session/control row locks.
// This runs before the command savepoint so rejecting a late bid cannot undo automatic locking.
export async function expireLockedCountdown(client: PoolClient, tenantId: string, session: any, control: any) {
  if (!session?.current_round_id || session.bidding_locked) return false;
  const countdown = await readAuctionCountdown(client, tenantId, session);
  if (!countdown || countdown.expired) return false;
  const due = await client.query('SELECT $1::timestamptz <= clock_timestamp() AS expired', [countdown.endsAt]);
  if (!due.rows[0].expired) return false;
  await client.query(`UPDATE auction_sessions SET bidding_locked=TRUE,last_action='countdown-expired',updated_at=clock_timestamp()
    WHERE tenant_id=$1 AND id=$2`, [tenantId, session.id]);
  const version = (await client.query('UPDATE auction_control SET state_version=state_version+1 WHERE tenant_id=$1 RETURNING state_version', [tenantId])).rows[0].state_version;
  const requestId = randomUUID();
  const result = { success: true, code: 200, requestId, message: '倒计时结束，竞价已锁定',
    data: { countdown: { ...countdown, expired: true } }, stateVersion: String(version) };
  await client.query(`INSERT INTO auction_actions(tenant_id,actor_id,request_id,session_id,round_id,action,command,result)
    VALUES($1,'system:countdown',$2,$3,$4,'countdown-expired',$5,$6)`,
  [tenantId, requestId, session.id, session.current_round_id, { timerId: countdown.id }, result]);
  await client.query("SELECT pg_notify('battlefilter_auction', $1)", [tenantId]);
  session.bidding_locked = true;
  control.state_version = version;
  return true;
}

export const expiredCountdownTenantsQuery = `SELECT s.tenant_id FROM auction_sessions s
  CROSS JOIN LATERAL (
    SELECT action,result FROM auction_actions a WHERE a.tenant_id=s.tenant_id AND a.session_id=s.id
      AND a.round_id=s.current_round_id AND a.action IN ('start-countdown','lock','countdown-expired')
      AND a.result->>'success'='true'
    ORDER BY (a.result->>'stateVersion')::bigint DESC LIMIT 1
  ) e WHERE s.status='active' AND s.current_round_id IS NOT NULL AND NOT s.bidding_locked
    AND e.action='start-countdown' AND (e.result->'data'->'countdown'->>'endsAt')::timestamptz <= clock_timestamp()`;
