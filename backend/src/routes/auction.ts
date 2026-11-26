import { Router, type Request, type Response, type NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import pool from '../config/db';
import { authenticateAuction } from '../services/auctionAuth';
import { AuctionError, executeAuctionCommand, type AuctionActor } from '../services/auctionCommands';
import { buildAuctionState } from '../services/auctionState';

const router = Router();
const errorResponse = (res: Response, error: unknown) => {
  const code = error instanceof AuctionError ? error.code : 500;
  if (code === 500) console.error('Auction API error:', error);
  return res.status(code).json({ success: false, code, message: error instanceof AuctionError ? error.message : '拍卖服务暂时不可用，请查询操作结果后再试', data: null });
};
const auth = (role: AuctionActor['role']) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    const actor = await authenticateAuction(req.headers.authorization?.replace(/^Bearer /, ''), req.tenantId || 'default');
    if (actor.role !== role) throw new AuctionError(403, '无权执行此拍卖操作');
    res.locals.auctionActor = actor;
    next();
  } catch (error) { errorResponse(res, error); }
};

router.post('/auction/login', async (req, res) => {
  try {
    const tenantId = req.tenantId || 'default';
    const code = String(req.body?.captainCode || '').trim().toUpperCase();
    if (!code || code.length > 20) throw new AuctionError(400, '请输入有效的拍卖码');
    const team = (await pool.query(`SELECT t.id,t.session_id,t.name FROM auction_teams t JOIN auction_sessions s ON s.id=t.session_id
      WHERE t.tenant_id=$1 AND t.captain_code=$2 AND s.status='active'`, [tenantId, code])).rows[0];
    if (!team) throw new AuctionError(401, '拍卖码无效或已过期');
    if (!process.env.JWT_SECRET) throw new AuctionError(500, '服务端 JWT_SECRET 未配置');
    const token = jwt.sign({ type: 'auction_captain', tenantId, sessionId: team.session_id, teamId: team.id }, process.env.JWT_SECRET, { expiresIn: '12h' });
    res.json({ success: true, code: 200, message: '登录成功', data: { token, teamId: team.id, teamName: team.name } });
  } catch (error) { errorResponse(res, error); }
});

for (const role of ['admin', 'captain'] as const) {
  const prefix = role === 'admin' ? '/admin/auction' : '/auction';
  router.get(`${prefix}/state`, auth(role), async (req, res) => {
    try {
      const actor = res.locals.auctionActor as AuctionActor;
      const state = await buildAuctionState(actor.tenantId, role, req.query.teamCount);
      if (role === 'captain' && state.session?.id !== actor.sessionId) throw new AuctionError(401, '拍卖场次已重置');
      res.set('Cache-Control', 'no-store').json({ success: true, code: 200, data: { ...state, ...(role === 'captain' ? { myTeamId: actor.teamId } : {}) } });
    } catch (error) { errorResponse(res, error); }
  });
  // HTTP and WS share exactly one versioned write path.
  router.post(`${prefix}/command`, auth(role), async (req, res) => {
    try {
      const result = await executeAuctionCommand(res.locals.auctionActor, req.body);
      res.status(result.code).json(result);
    } catch (error) { errorResponse(res, error); }
  });
  router.post(`${prefix}/receipt`, auth(role), async (req, res) => {
    try {
      const result = await executeAuctionCommand(res.locals.auctionActor, req.body, true);
      res.status(result.code).json(result);
    } catch (error) { errorResponse(res, error); }
  });
}

router.get('/admin/auction/captain-rank-options', auth('admin'), async (req, res) => {
  try {
    const state = await buildAuctionState(req.tenantId || 'default', 'admin', req.query.teamCount);
    const { totalPlayers, suggestedTeamCount, requestedTeamCount, initialBudgetPreview, rankOptions } = state;
    res.json({ success: true, code: 200, data: { totalPlayers, suggestedTeamCount, requestedTeamCount, initialBudgetPreview, rankOptions } });
  } catch (error) { errorResponse(res, error); }
});

for (const action of ['reset', 'anonymous-mode', 'draw-captains', 'draw-player', 'finish-current', 'pass-current', 'manual-assign', 'lock', 'start-countdown', 'restart', 'undo-to', 'bid']) {
  const role = action === 'bid' ? 'captain' : 'admin';
  const prefix = role === 'admin' ? '/admin/auction' : '/auction';
  router.post(`${prefix}/${action}`, auth(role), async (req, res) => {
    try {
      if (req.body?.action !== action) throw new AuctionError(409, '拍卖已升级，请刷新页面后操作');
      const result = await executeAuctionCommand(res.locals.auctionActor, req.body);
      res.status(result.code).json(result);
    } catch (error) { errorResponse(res, error); }
  });
}
export default router;
