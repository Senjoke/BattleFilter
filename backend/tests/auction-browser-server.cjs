// Local browser fixture. Only the auction API is real; unrelated admin reads are empty fixtures.
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createServer } = require('node:http');
const { randomUUID } = require('node:crypto');
const url = new URL(process.env.AUCTION_TEST_DATABASE_URL || 'http://invalid');
if (url.hostname !== '127.0.0.1' || url.pathname !== '/auction_test') throw new Error('Dedicated local auction_test database required');
process.env.DATABASE_URL = url.href;
process.env.JWT_SECRET = 'auction-browser-test-only-key';
require('ts-node').register({ transpileOnly: true, preferTsExts: true, compilerOptions: { rootDir: path.resolve(__dirname, '../..') } });
const pool = require('../src/config/db.ts').default;
const { buildAuctionState } = require('../src/services/auctionState.ts');
const { executeAuctionCommand } = require('../src/services/auctionCommands.ts');
const { attachAuctionSocket } = require('../src/auction/socket.ts');
const tenant = 'browser-test';
const owner = { tenantId: tenant, role: 'admin', actorId: 'admin:browser', expiresAt: Date.now() + 86400000 };
async function run(action, payload = {}) {
  const s = await buildAuctionState(tenant, 'admin');
  const result = await executeAuctionCommand(owner, { requestId: randomUUID(), action, payload, expectedVersion: s.stateVersion,
    sessionId: s.session?.id ?? null, roundId: s.currentRoundId ?? null });
  if (!result.success) throw new Error(result.message);
}
(async () => {
  if ((await buildAuctionState(tenant, 'admin')).session) await run('reset');
  for (let i = 0; i < 10; i++) await pool.query(`INSERT INTO registrations(tenant_id,battle_tag,wechat_id,wechat_group,primary_roles,self_ranks)
    VALUES($1,$2,$3,'test','["support"]','{"support":"钻石3"}') ON CONFLICT DO NOTHING`, [tenant, `测试选手${i}#12345678`, `browser-${i}`]);
  await run('draw-captains', { teamCount: 2, rankTier: '钻石' });
  await run('draw-player');
  const express = require('express');
  const app = express();
  app.use(require('cors')());
  app.use(express.json());
  app.use(require('../src/middlewares/tenant.ts').tenantMiddleware);
  app.use('/api', require('../src/routes/auction.ts').default);
  app.get('/api/registrations/status', (req, res) => res.json({ success: true, data: { isOpen: true } }));
  app.get('/api/footer', (req, res) => res.json({ success: true, data: { donators: [], operators: [], contacts: [] } }));
  app.get('/api/announcements', (req, res) => res.json({ success: true, data: null }));
  app.get('/api/admin/teams', (req, res) => res.json({ success: true, data: { teamGroups: [], playerPool: [] } }));
  app.get(/.*/, (req, res) => res.json({ success: true, data: [] }));
  const server = createServer(app);
  const hub = attachAuctionSocket(server);
  await new Promise(resolve => server.listen(3057, '127.0.0.1', resolve));
  await hub.ready;
  const jwt = require('jsonwebtoken');
  const adminToken = jwt.sign({ role: 'admin', username: 'browser', tenantId: tenant }, process.env.JWT_SECRET, { expiresIn: '12h' });
  const { createServer: createVite } = await import(pathToFileURL(path.resolve(__dirname, '../../frontend/node_modules/vite/dist/node/index.js')));
  const vite = await createVite({ root: path.resolve(__dirname, '../../frontend'), server: { host: '127.0.0.1', port: 5187, strictPort: true },
    plugins: [{ name: 'auction-local-fixture', configureServer(server) {
      server.middlewares.use('/__auction-test-admin', (req, res) => {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.end('<script>localStorage.setItem("token",' + JSON.stringify(adminToken) + ');location.replace("/admin")</script>');
      });
      server.middlewares.use('/app-config.js', (req, res) => {
        res.setHeader('Content-Type', 'application/javascript');
        res.end('window.APP_CONFIG = ' + JSON.stringify({ tenantId: tenant, apiBaseUrl: 'http://127.0.0.1:3057/api' }));
      });
    } }] });
  await vite.listen();
  const s = await buildAuctionState(tenant, 'admin');
  console.log(JSON.stringify({ url: 'http://127.0.0.1:5187/__auction-test-admin',
    captainCodes: s.teams.map(t => t.captainCode) }));
  const stop = async () => { await vite.close(); await hub.close(); server.closeAllConnections(); await new Promise(r => server.close(r)); await pool.end(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
})();
