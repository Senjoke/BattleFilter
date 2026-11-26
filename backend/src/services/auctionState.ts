import { randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import pool from '../config/db';
import { readAuctionCountdown } from './auctionCountdown';

type RankTier = '青铜' | '白银' | '黄金' | '白金' | '翡翠' | '钻石' | '大师' | '宗师' | '英杰' | '未定级';
type AuctionViewer = 'admin' | 'captain';


interface RegistrationPlayer {
  id: number;
  battleTag: string;
  nickname: string;
  wechatGroup: string;
  primaryRoles: string[];
  secondaryRoles: string[];
  selfRanks: Record<string, string>;
  primaryRole: string;
  primaryRoleLabel: string;
  primaryRank: string;
  captainTier: RankTier;
}

const rankTiers: RankTier[] = ['青铜', '白银', '黄金', '白金', '翡翠', '钻石', '大师', '宗师', '英杰'];
const rankOrder = new Map<RankTier, number>(rankTiers.map((tier, index) => [tier, index]));
const roleLabels: Record<string, string> = {
  tank: '重装',
  damage: '输出',
  support: '支援'
};

const parseJson = <T>(value: any, fallback: T): T => {
  if (value === null || value === undefined) return fallback;
  if (typeof value !== 'string') return value as T;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
};

const toArray = (value: any): string[] => {
  const parsed = parseJson<any[]>(value, []);
  return Array.isArray(parsed) ? parsed.filter(Boolean).map(String) : [];
};

const toRanks = (value: any): Record<string, string> => {
  const parsed = parseJson<Record<string, string>>(value, {});
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
};

const normalizeTeamCount = (value: any, fallback: number, totalPlayers: number): number => {
  const raw = Array.isArray(value) ? value[0] : value;
  const parsed = Number.parseInt(String(raw ?? ''), 10);
  const count = Number.isFinite(parsed) ? parsed : fallback;
  const max = Math.max(2, totalPlayers);
  return Math.min(Math.max(count, 2), max);
};

const getSuggestedTeamCount = (totalPlayers: number): number => {
  return Math.max(2, Math.ceil(totalPlayers / 5));
};

const getInitialBudget = (teamCount: number): number => {
  return Math.max(1, Math.round(360 / Math.max(teamCount, 1)));
};

const extractTier = (rank: string | undefined): RankTier => {
  if (!rank || rank === '未定级') return '未定级';
  const match = rank.match(/^(青铜|白银|黄金|白金|翡翠|钻石|大师|宗师|英杰)/);
  return (match?.[1] as RankTier | undefined) || '未定级';
};

const getBestTier = (selfRanks: Record<string, string>): RankTier => {
  let best: RankTier = '未定级';
  Object.values(selfRanks).forEach(rank => {
    const tier = extractTier(rank);
    if (tier === '未定级') return;
    const currentScore = rankOrder.get(best) ?? -1;
    const nextScore = rankOrder.get(tier) ?? -1;
    if (nextScore > currentScore) best = tier;
  });
  return best;
};

const getRegistrationPlayer = (row: any): RegistrationPlayer => {
  const primaryRoles = toArray(row.primary_roles ?? row.primaryRoles);
  const secondaryRoles = toArray(row.secondary_roles ?? row.secondaryRoles);
  const selfRanks = toRanks(row.self_ranks ?? row.selfRanks);
  const primaryRole = primaryRoles[0] || secondaryRoles[0] || '';
  const battleTag = String(row.battle_tag ?? row.battleTag ?? '');
  return {
    id: Number(row.id),
    battleTag,
    nickname: battleTag.split('#')[0] || battleTag || '未知玩家',
    wechatGroup: String(row.wechat_group ?? row.wechatGroup ?? ''),
    primaryRoles,
    secondaryRoles,
    selfRanks,
    primaryRole,
    primaryRoleLabel: roleLabels[primaryRole] || primaryRole || '未填写',
    primaryRank: primaryRole ? (selfRanks[primaryRole] || '未定级') : '未定级',
    captainTier: getBestTier(selfRanks)
  };
};

const getRegistrations = async (tenantId: string, db: Pick<PoolClient, 'query'> = pool): Promise<RegistrationPlayer[]> => {
  const result = await db.query(
    'SELECT id, battle_tag, wechat_group, primary_roles, secondary_roles, self_ranks FROM registrations WHERE tenant_id = $1 ORDER BY created_at ASC',
    [tenantId]
  );
  return result.rows.map(getRegistrationPlayer);
};

const buildRankOptions = (registrations: RegistrationPlayer[], teamCount: number) => {
  const counts = new Map<RankTier, number>();
  rankTiers.forEach(tier => counts.set(tier, 0));
  registrations.forEach(player => {
    if (player.captainTier !== '未定级') {
      counts.set(player.captainTier, (counts.get(player.captainTier) || 0) + 1);
    }
  });
  return [...rankTiers].reverse().map(tier => {
    const count = counts.get(tier) || 0;
    return {
      tier,
      count,
      eligible: count >= teamCount
    };
  });
};

const shuffle = <T>(items: T[]): T[] => {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const current = result[i];
    const next = result[j];
    if (current !== undefined && next !== undefined) {
      result[i] = next;
      result[j] = current;
    }
  }
  return result;
};

const generateCaptainCode = () => randomBytes(6).toString('hex').toUpperCase();

const serializePlayer = (player: any, viewer: AuctionViewer, anonymousMode: boolean, area: 'current' | 'pool' | 'team') => {
  const shouldMaskForDisplay = anonymousMode && (area === 'current' || area === 'pool');
  const shouldHideIdentity = viewer === 'captain' && shouldMaskForDisplay;
  const shouldHideDetails = viewer === 'captain' && anonymousMode && area === 'pool';
  return {
    id: player.id,
    registrationId: player.registrationId ?? player.id,
    battleTag: shouldHideIdentity ? null : player.battleTag,
    nickname: shouldHideIdentity ? '匿名选手' : player.nickname,
    primaryRole: shouldHideDetails ? null : player.primaryRole,
    primaryRoleLabel: shouldHideDetails ? null : player.primaryRoleLabel,
    primaryRank: shouldHideDetails ? null : player.primaryRank,
    wechatGroup: shouldHideDetails ? null : player.wechatGroup,
    passCount: Number(player.passCount || 0),
    soldPrice: player.soldPrice ?? null,
    assignedType: player.assignedType ?? null,
    masked: shouldMaskForDisplay,
    detailsMasked: shouldHideDetails
  };
};

const getSession = async (tenantId: string, db: Pick<PoolClient, 'query'>) => {
  const result = await db.query(
    'SELECT * FROM auction_sessions WHERE tenant_id = $1 LIMIT 1',
    [tenantId]
  );
  return result.rows[0] || null;
};

const readAuctionState = async (db: PoolClient, tenantId: string, viewer: AuctionViewer, teamCountInput?: any) => {
  const version = await db.query('SELECT state_version FROM auction_control WHERE tenant_id = $1', [tenantId]);
  const stateVersion = String(version.rows[0]?.state_version ?? '0');
  const registrations = await getRegistrations(tenantId, db);
  const suggestedTeamCount = getSuggestedTeamCount(registrations.length);
  const requestedTeamCount = normalizeTeamCount(teamCountInput, suggestedTeamCount, registrations.length);
  const session = await getSession(tenantId, db);
  const serverTime = (await db.query('SELECT clock_timestamp() AS now')).rows[0].now;

  if (!session) {
    return {
      stateVersion,
      currentRoundId: null,
      currentHighestBidId: null,
      biddingLocked: false,
      countdown: null,
      serverTime,
      bidHistory: [],
      session: null,
      totalPlayers: registrations.length,
      suggestedTeamCount,
      requestedTeamCount,
      initialBudgetPreview: getInitialBudget(requestedTeamCount),
      rankOptions: buildRankOptions(registrations, requestedTeamCount),
      anonymousMode: false,
      currentPlayer: null,
      currentHighestBid: 0,
      currentHighestTeamId: null,
      currentHighestTeamName: null,
      teams: [],
      pool: viewer === 'admin' ? registrations.map(player => serializePlayer(player, viewer, false, 'pool')) : [],
      passedPool: [],
      actions: {
        canDrawCaptains: registrations.length >= requestedTeamCount,
        canDrawPlayer: false,
        canFinishCurrent: false,
        canPassCurrent: false,
        canReset: false
      }
    };
  }

  const playersResult = await db.query(
    `SELECT ap.id AS "auctionPlayerId", ap.registration_id AS "registrationId", ap.status, ap.team_id AS "teamId",
            ap.sold_price AS "soldPrice", ap.pass_count AS "passCount", ap.assigned_type AS "assignedType",
            r.id, r.battle_tag, r.wechat_group, r.primary_roles, r.secondary_roles, r.self_ranks
       FROM auction_players ap
       JOIN registrations r ON r.id = ap.registration_id
      WHERE ap.tenant_id = $1 AND ap.session_id = $2
      ORDER BY ap.id ASC`,
    [tenantId, session.id]
  );

  const playerRows = playersResult.rows.map(row => ({
    ...getRegistrationPlayer(row),
    auctionPlayerId: row.auctionPlayerId,
    registrationId: Number(row.registrationId),
    status: row.status,
    teamId: row.teamId === null ? null : Number(row.teamId),
    soldPrice: row.soldPrice === null ? null : Number(row.soldPrice),
    passCount: Number(row.passCount || 0),
    assignedType: row.assignedType
  }));

  const teamsResult = await db.query(
    `SELECT at.*, r.battle_tag, r.wechat_group, r.primary_roles, r.secondary_roles, r.self_ranks
       FROM auction_teams at
       LEFT JOIN registrations r ON r.id = at.captain_registration_id
      WHERE at.tenant_id = $1 AND at.session_id = $2
      ORDER BY at.id ASC`,
    [tenantId, session.id]
  );

  const teamCount = Number(session.team_count || teamsResult.rows.length || requestedTeamCount);
  const currentPlayer = playerRows.find(player => player.status === 'current' && player.registrationId === Number(session.current_player_registration_id)) || null;
  const poolPlayers = playerRows.filter(player => player.status === 'pool');
  const anonymousMode = Boolean(session.anonymous_mode);

  const teams = teamsResult.rows.map(team => {
    const captain = team.captain_registration_id ? getRegistrationPlayer({ ...team, id: team.captain_registration_id }) : null;
    const members = playerRows
      .filter(player => player.teamId === Number(team.id) && (player.status === 'sold' || player.status === 'manual_assigned'))
      .map(player => serializePlayer(player, viewer, anonymousMode, 'team'));

    const data: any = {
      id: Number(team.id),
      name: team.name,
      captain: captain ? serializePlayer(captain, viewer, false, 'team') : null,
      budgetTotal: Number(team.budget_total || 0),
      budgetRemaining: Number(team.budget_remaining || 0),
      lockedBidAmount: Number(team.locked_bid_amount || 0),
      members
    };
    if (viewer === 'admin') {
      data.captainCode = team.captain_code;
    }
    return data;
  });

  const highestTeamId = session.current_highest_team_id === null ? null : Number(session.current_highest_team_id);
  const currentHighestBid = Number(session.current_highest_bid || 0);
  const highestTeam = teams.find(team => team.id === highestTeamId) || null;
  const history = session.current_round_id ? await db.query(
    'SELECT id, team_id, team_name, bid_amount, created_at, voided_at, void_reason FROM auction_bids WHERE tenant_id = $1 AND round_id = $2 ORDER BY id',
    [tenantId, session.current_round_id]
  ) : { rows: [] };
  return {
    stateVersion,
    currentRoundId: session.current_round_id,
    currentHighestBidId: session.current_highest_bid_id,
    biddingLocked: session.bidding_locked,
    countdown: await readAuctionCountdown(db, tenantId, session),
    serverTime,
    bidHistory: history.rows.map(row => ({
      id: row.id, teamId: row.team_id, teamName: row.team_name,
      amount: row.bid_amount, createdAt: row.created_at,
      voided: Boolean(row.voided_at), voidReason: row.void_reason
    })),
    session: {
      id: Number(session.id),
      status: session.status,
      teamCount,
      initialBudget: Number(session.initial_budget || 0),
      lastAction: session.last_action,
      createdAt: session.created_at,
      updatedAt: session.updated_at
    },
    totalPlayers: registrations.length,
    suggestedTeamCount,
    requestedTeamCount: teamCount,
    initialBudgetPreview: getInitialBudget(teamCount),
    rankOptions: buildRankOptions(registrations, teamCount),
    anonymousMode,
    currentPlayer: currentPlayer ? serializePlayer(currentPlayer, viewer, anonymousMode, 'current') : null,
    currentHighestBid,
    currentHighestTeamId: highestTeamId,
    currentHighestTeamName: highestTeam?.name || null,
    teams,
    pool: viewer === 'admin' ? poolPlayers.filter(player => player.passCount === 0).map(player => serializePlayer(player, viewer, anonymousMode, 'pool')) : [],
    passedPool: viewer === 'admin' ? poolPlayers.filter(player => player.passCount > 0).map(player => serializePlayer(player, viewer, anonymousMode, 'pool')) : [],
    actions: {
      canDrawCaptains: false,
      canDrawPlayer: teams.length > 0 && !session.current_round_id && !session.current_player_registration_id && poolPlayers.length > 0,
      canFinishCurrent: Boolean(currentPlayer && session.bidding_locked && highestTeamId && currentHighestBid > 0),
      canPassCurrent: Boolean(currentPlayer && session.bidding_locked && !highestTeamId && currentHighestBid === 0),
      canReset: true
    }
  };
};


export const buildAuctionState = async (tenantId: string, viewer: AuctionViewer, teamCountInput?: any) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const state = await readAuctionState(client, tenantId, viewer, teamCountInput);
    await client.query('COMMIT');
    return state;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};
export { getRegistrationPlayer, getSuggestedTeamCount, normalizeTeamCount, getInitialBudget, shuffle, generateCaptainCode, rankTiers };
