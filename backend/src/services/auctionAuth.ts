import jwt from 'jsonwebtoken';
import { AuctionError, validateActor, type AuctionActor } from './auctionCommands';

export async function authenticateAuction(token: unknown, tenantId: unknown): Promise<AuctionActor> {
  if (typeof token !== 'string' || token.length > 8192 || typeof tenantId !== 'string' || !tenantId || tenantId.length > 50) {
    throw new AuctionError(401, '请先登录拍卖系统');
  }
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new AuctionError(500, '服务端 JWT_SECRET 未配置');
  let decoded: any;
  try { decoded = jwt.verify(token, secret); }
  catch { throw new AuctionError(401, '登录已过期或无效'); }
  if (decoded.tenantId !== tenantId) throw new AuctionError(403, '无权访问该社区拍卖');
  if (!Number.isFinite(decoded.exp)) throw new AuctionError(401, '登录信息无效');
  let actor: AuctionActor;
  if (decoded.role === 'admin' && !decoded.type && typeof decoded.username === 'string') {
    actor = { tenantId, role: 'admin', actorId: `admin:${decoded.username}`, expiresAt: decoded.exp * 1000 };
  } else if (decoded.type === 'auction_captain' && Number.isSafeInteger(decoded.sessionId) && Number.isSafeInteger(decoded.teamId)) {
    actor = { tenantId, role: 'captain', actorId: `captain:${decoded.sessionId}:${decoded.teamId}`,
      sessionId: decoded.sessionId, teamId: decoded.teamId, expiresAt: decoded.exp * 1000 };
  } else throw new AuctionError(403, '无效的拍卖身份');
  await validateActor(actor);
  return actor;
}
