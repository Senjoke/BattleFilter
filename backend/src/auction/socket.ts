import type { Server } from 'node:http';
import { Client } from 'pg';
import { WebSocket, WebSocketServer } from 'ws';
import { authenticateAuction } from '../services/auctionAuth';
import { AuctionError, executeAuctionCommand, expireAuctionCountdowns, type AuctionActor } from '../services/auctionCommands';
import { buildAuctionState } from '../services/auctionState';

interface Peer {
  ws: WebSocket;
  actor?: AuctionActor;
  alive: boolean;
  queued: number;
  count: number;
  window: number;
  teamCount?: number;
}

export function attachAuctionSocket(server: Server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16384, perMessageDeflate: false });
  const peers = new Set<Peer>();
  let stopped = false;
  let listener: Client | null = null;
  let reconnect: ReturnType<typeof setTimeout> | undefined;
  const running = new Set<string>();
  const dirty = new Set<string>();
  let readyResolve: () => void;
  const ready = new Promise<void>(resolve => { readyResolve = resolve; });

  const send = (peer: Peer, message: unknown) => {
    if (peer.ws.readyState !== WebSocket.OPEN) return;
    if (peer.ws.bufferedAmount > 1024 * 1024) { peer.ws.close(1013, 'Slow connection'); return; }
    peer.ws.send(JSON.stringify(message));
  };
  const deliverState = (peer: Peer, state: Awaited<ReturnType<typeof buildAuctionState>>) => {
    const actor = peer.actor;
    if (!actor) return;
    if (actor.expiresAt <= Date.now()) {
      send(peer, { type: 'error', code: 401, message: '登录已过期，请重新登录' });
      peer.ws.close(4001, 'Expired');
      return;
    }
    if (actor.role === 'captain' && (state.session?.id !== actor.sessionId || !state.teams.some(team => team.id === actor.teamId))) {
      send(peer, { type: 'error', code: 401, message: '拍卖场次已重置，请重新登录' });
      peer.ws.close(4001, 'Session reset');
      return;
    }
    send(peer, { type: 'state', data: { ...state, ...(actor.role === 'captain' ? { myTeamId: actor.teamId } : {}) } });
  };
  const sendState = async (peer: Peer) => {
    if (!peer.actor) return;
    deliverState(peer, await buildAuctionState(peer.actor.tenantId, peer.actor.role, peer.teamCount));
  };
  const broadcast = async (tenantId: string) => {
    dirty.add(tenantId);
    if (running.has(tenantId)) return;
    running.add(tenantId);
    try {
      while (dirty.delete(tenantId) && !stopped) {
        const snapshots = new Map<string, Awaited<ReturnType<typeof buildAuctionState>>>();
        for (const peer of peers) {
          if (peer.actor?.tenantId !== tenantId) continue;
          try {
            const key = `${peer.actor.role}:${peer.teamCount ?? ''}`;
            let snapshot = snapshots.get(key);
            if (!snapshot) {
              snapshot = await buildAuctionState(tenantId, peer.actor.role, peer.teamCount);
              snapshots.set(key, snapshot);
            }
            deliverState(peer, snapshot);
          }
          catch { send(peer, { type: 'error', code: 503, message: '状态同步失败，正在重连' }); peer.ws.close(1013, 'State unavailable'); }
        }
      }
    } finally { running.delete(tenantId); }
  };

  // Transactional NOTIFY reaches every backend process; no process-local lock is authoritative.
  const listen = async () => {
    if (stopped) return;
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    listener = client;
    let failed = false;
    const retry = () => {
      if (failed) return;
      failed = true;
      if (listener === client) listener = null;
      void client.end().catch(() => undefined);
      if (!stopped) reconnect = setTimeout(() => { void listen(); }, 2000);
    };
    client.on('error', retry);
    client.on('end', retry);
    client.on('notification', notice => {
      if (notice.channel === 'battlefilter_auction' && notice.payload) void broadcast(notice.payload);
    });
    try {
      await client.connect();
      await client.query('LISTEN battlefilter_auction');
      readyResolve();
      for (const tenant of new Set([...peers].map(peer => peer.actor?.tenantId).filter((id): id is string => Boolean(id)))) void broadcast(tenant);
    } catch { retry(); }
  };
  void listen();

  const upgrade = (request: import('node:http').IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => {
    if (request.url?.split('?')[0] !== '/api/auction/ws') { socket.destroy(); return; }
    if (peers.size >= 256) { socket.destroy(); return; }
    wss.handleUpgrade(request, socket, head, ws => wss.emit('connection', ws));
  };
  server.on('upgrade', upgrade);
  wss.on('connection', ws => {
    const peer: Peer = { ws, alive: true, queued: 0, count: 0, window: Date.now() };
    peers.add(peer);
    const authTimeout = setTimeout(() => { if (!peer.actor) ws.close(4001, 'Authentication required'); }, 5000);
    let chain = Promise.resolve();
    ws.on('pong', () => { peer.alive = true; });
    ws.on('error', () => undefined);
    ws.on('close', () => { clearTimeout(authTimeout); peers.delete(peer); });
    ws.on('message', raw => {
      if (Date.now() - peer.window > 1000) { peer.count = 0; peer.window = Date.now(); }
      if (++peer.count > 20 || peer.queued >= 8) { ws.close(1008, 'Too many requests'); return; }
      peer.queued++;
      chain = chain.then(async () => {
        let message: any;
        try {
          message = JSON.parse(raw.toString());
          if (!peer.actor) {
            if (message.type !== 'auth') throw new AuctionError(401, '请先登录');
            peer.actor = await authenticateAuction(message.token, message.tenantId);
            clearTimeout(authTimeout);
            await sendState(peer);
            return;
          }
          if (peer.actor.expiresAt <= Date.now()) throw new AuctionError(401, '登录已过期');
          if (message.type === 'sync') {
            if (peer.actor.role === 'admin' && Number.isSafeInteger(message.teamCount)) peer.teamCount = message.teamCount;
            await sendState(peer);
          } else if (message.type === 'ping') {
            send(peer, { type: 'pong' });
          } else if (message.type === 'command' || message.type === 'receipt') {
            const result = await executeAuctionCommand(peer.actor, message.command, message.type === 'receipt');
            send(peer, { type: 'ack', ...result });
            // Receipt is independent of the following snapshot. Never turn committed success into failure.
            try { await sendState(peer); }
            catch { ws.close(1013, 'State unavailable'); }
          } else throw new AuctionError(400, '不支持的消息');
        } catch (error) {
          const code = error instanceof AuctionError ? error.code : 503;
          send(peer, { type: 'error', code, requestId: message?.command?.requestId,
            message: error instanceof AuctionError ? error.message : '拍卖服务暂时不可用，正在核对操作结果' });
          if (code === 401 || !peer.actor) ws.close(4001, 'Unauthorized');
          else if (code === 503) ws.close(1013, 'Unavailable');
        } finally { peer.queued--; }
      });
    });
  });

  const heartbeat = setInterval(() => {
    for (const peer of peers) {
      if (!peer.alive) { peer.ws.terminate(); continue; }
      peer.alive = false;
      peer.ws.ping();
    }
  }, 15000);
  // Reconcile snapshots after a missed notification or listener reconnect, without 500ms polling.
  const reconcile = setInterval(() => {
    for (const tenant of new Set([...peers].map(peer => peer.actor?.tenantId).filter((id): id is string => Boolean(id)))) void broadcast(tenant);
  }, 15000);
  let countdownTask: Promise<void> | undefined;
  const checkCountdowns = () => {
    if (stopped || countdownTask) return;
    countdownTask = expireAuctionCountdowns()
      .catch(error => console.error('Auction countdown check failed:', error))
      .finally(() => { countdownTask = undefined; });
  };
  const countdownInterval = setInterval(checkCountdowns, 500);
  checkCountdowns();
  return {
    ready,
    close: async () => {
      stopped = true;
      clearInterval(heartbeat);
      clearInterval(reconcile);
      clearInterval(countdownInterval);
      await countdownTask;
      clearTimeout(reconnect);
      server.off('upgrade', upgrade);
      for (const peer of peers) peer.ws.terminate();
      await new Promise<void>(resolve => wss.close(() => resolve()));
      await listener?.end().catch(() => undefined);
    }
  };
}
