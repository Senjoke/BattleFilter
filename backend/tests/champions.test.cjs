const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
require('ts-node').register({
  transpileOnly: true,
  preferTsExts: true,
  compilerOptions: { rootDir: require('node:path').resolve(__dirname, '../..') }
});
const { validateHonorEdition, parseHonorId } = require('../src/utils/champions.ts');

function example() {
  return {
    edition: 12,
    mode: ' 6V6 ',
    champion: { name: ' Alpha ', captain: 'A#12345678', members: ['B#1234', 'C#1234', 'D#1234', 'E#1234', 'F#1234'] },
    runnerUp: { name: 'Beta', captain: 'G#1234', members: ['H#1234', 'I#1234', 'J#1234', 'K#1234'] }
  };
}

test('honor input boundaries, independent roster sizes and text normalization', () => {
  const result = validateHonorEdition(example());
  assert.equal(result.data.mode, '6V6');
  assert.equal(result.data.champion.name, 'Alpha');
  assert.equal(result.data.champion.members.length, 5);
  assert.equal(result.data.runnerUp.members.length, 4);
  for (const edition of [0, -1, 1.5, 10000, '12', null, true, Infinity]) {
    assert.ok(validateHonorEdition({ ...example(), edition }).error);
  }
  for (const edition of [1, 9999]) assert.ok(validateHonorEdition({ ...example(), edition }).data);
  for (const body of [null, [], {}, { ...example(), mode: ' ' }, { ...example(), mode: 'x'.repeat(31) }]) {
    assert.ok(validateHonorEdition(body).error);
  }
  for (const count of [0, 3, 6]) {
    const value = example();
    value.champion.members = Array.from({ length: count }, (_, index) => `member-${index}`);
    assert.ok(validateHonorEdition(value).error);
  }
  const duplicate = example();
  duplicate.runnerUp.members[0] = ' a#12345678 ';
  assert.ok(validateHonorEdition(duplicate).error);
  for (const invalid of [null, '', ' ', 'x'.repeat(41), 'bad\u0000id']) {
    const value = example();
    value.champion.members[0] = invalid;
    assert.ok(validateHonorEdition(value).error);
  }
  for (const id of [undefined, ['1'], '0', '-1', '1.1', '1e2', '2147483648']) assert.equal(parseHonorId(id), null);
  assert.equal(parseHonorId('2147483647'), 2147483647);
});

test('honor API enforces admin role and tenant scope without a live database', async t => {
  let queries = [];
  let queryResult = { rows: [], rowCount: 0 };
  let queryError;
  // Replace the database module before loading routes; this test never opens a database connection.
  const dbPath = require.resolve('../src/config/db');
  const originalDbModule = require.cache[dbPath];
  require.cache[dbPath] = {
    id: dbPath, filename: dbPath, loaded: true,
    exports: { __esModule: true, default: { query: async (sql, values) => {
      queries.push({ sql, values });
      if (queryError) throw queryError;
      return queryResult;
    } } }
  };
  const originalSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'honor-test-only-signing-key';
  const express = require('express');
  const jwt = require('jsonwebtoken');
  const { tenantMiddleware } = require('../src/middlewares/tenant.ts');
  const router = require('../src/routes/champions.ts').default;
  const app = express();
  app.use(express.json());
  app.use(tenantMiddleware);
  app.use('/api', router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/api`;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    if (originalSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalSecret;
    if (originalDbModule) require.cache[dbPath] = originalDbModule;
    else delete require.cache[dbPath];
  });

  async function call(path, method = 'GET', payload, identity, tenant = 'community-a') {
    const headers = { 'X-Tenant-Id': tenant, 'Content-Type': 'application/json' };
    if (identity) headers.Authorization = `Bearer ${jwt.sign(identity, process.env.JWT_SECRET)}`;
    return fetch(url + path, { method, headers, ...(payload === undefined ? {} : { body: JSON.stringify(payload) }) });
  }
  const admin = { role: 'admin', tenantId: 'community-a' };
  await t.test('public read is tenant scoped and sorted', async () => {
    const response = await call('/champions');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(queries.at(-1).values, ['community-a']);
    assert.match(queries.at(-1).sql, /WHERE tenant_id = \$1 ORDER BY edition DESC/);
  });
  await t.test('missing login, captain token and mismatched community cannot write', async () => {
    queries = [];
    assert.equal((await call('/admin/champions', 'POST', example())).status, 401);
    assert.equal((await call('/admin/champions', 'POST', example(), { type: 'auction_captain', tenantId: 'community-a' })).status, 403);
    assert.equal((await call('/admin/champions', 'POST', example(), admin, 'community-b')).status, 403);
    assert.equal(queries.length, 0);
  });
  await t.test('invalid input is rejected before writing; successful creation returns saved record', async () => {
    queries = [];
    assert.equal((await call('/admin/champions', 'POST', { ...example(), edition: 0 }, admin)).status, 400);
    assert.equal(queries.length, 0);
    const saved = { id: 9, ...validateHonorEdition(example()).data };
    queryResult = { rows: [saved], rowCount: 1 };
    const response = await call('/admin/champions', 'POST', example(), admin);
    assert.equal(response.status, 201);
    assert.deepEqual((await response.json()).data, saved);
    assert.equal(queries.at(-1).values[0], 'community-a');
    queryError = { code: '23505' };
    assert.equal((await call('/admin/champions', 'POST', example(), admin)).status, 409);
    queryError = undefined;
  });
  await t.test('edits and deletes include both identity and community, and report missing records', async () => {
    queryResult = { rows: [], rowCount: 0 };
    assert.equal((await call('/admin/champions/9', 'PUT', example(), admin)).status, 404);
    assert.match(queries.at(-1).sql, /WHERE id = \$9 AND tenant_id = \$10/);
    assert.deepEqual(queries.at(-1).values.slice(-2), [9, 'community-a']);
    assert.equal((await call('/admin/champions/9', 'DELETE', undefined, admin)).status, 404);
    assert.match(queries.at(-1).sql, /WHERE id = \$1 AND tenant_id = \$2/);
    assert.deepEqual(queries.at(-1).values, [9, 'community-a']);
    queryResult = { rows: [{ id: 9 }], rowCount: 1 };
    assert.equal((await call('/admin/champions/9', 'DELETE', undefined, admin)).status, 200);
    assert.equal((await call('/admin/champions/0', 'DELETE', undefined, admin)).status, 400);
  });
});
