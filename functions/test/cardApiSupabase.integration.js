'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const Module = require('node:module');
const { test } = require('node:test');
const { Pool } = require('pg');
const { FieldValue } = require('firebase-admin/firestore');
const { open } = require('../../integration/user-migration/connection.cjs');
const { createUserInventoryWriterBinding } = require('../services/userInventoryWriterRepository');
const { createCardInfoHandler } = require('../services/cardInfoApi');
const { withCardApiRequest } = require('../services/cardApiAccessRepository');
const { newKey } = require('../services/cardApiAccess');
const { createSupabaseCardApiAccess } = require('../services/supabaseCardApiAccess');

function loadWithEnv(name, env, dependencies) {
  const filename = require.resolve(name);
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.environment = env;
  loaded.require = dependency => {
    assert.ok(Object.hasOwn(dependencies, dependency), '예상한 테스트 의존성만 허용');
    return dependencies[dependency];
  };
  loaded._compile('const process = { env: module.environment };\n' + readFileSync(filename, 'utf8'), filename);
  return loaded.exports;
}

function supabaseHandler(db, env, pool, clock) {
  const repository = loadWithEnv('../services/cardApiAccessRepository', env, {
    './cardApiAccess': require('../services/cardApiAccess'),
    '../config/cardApiStorage': require('../config/cardApiStorage'),
    './supabaseCardApiAccess': { createSupabaseCardApiAccess: config => createSupabaseCardApiAccess({ ...config, pool, clock }) },
  });
  return loadWithEnv('../services/card-service/routes/cardInfo', env, {
    'firebase-functions/v2/https': { onRequest: (options, handler) => {
      assert.deepEqual(options.secrets, ['CARD_API_SUPABASE_URL']);
      return handler;
    } },
    'firebase-functions/params': { defineSecret: name => name },
    '../config/firebase': { db },
    '../services/cardApiAccessRepository': repository,
    '../services/cardInfoApi': { createCardInfoHandler },
    '../services/illustrationDelivery': { createLimiter: () => () => true },
  }).getCardInfo;
}

async function listen(handler) {
  const server = createServer(async (req, res) => {
    req.query = Object.fromEntries(new URL(req.url, 'http://localhost').searchParams);
    res.status = status => { res.statusCode = status; return res; };
    res.set = (key, value) => { res.setHeader(key, value); return res; };
    res.send = value => res.end(value);
    res.json = value => res.set('Content-Type', 'application/json').end(JSON.stringify(value));
    await handler(req, res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/getCardInfo?cid=123`;
  return {
    get(token, origin) { return fetch(url, { headers: { 'X-API-Key': token, ...(origin ? { Origin: origin } : {}) } }); },
    preflight(origin) {
      return fetch(url, { method: 'OPTIONS', headers: { Origin: origin,
        'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'X-API-Key' } });
    },
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  };
}

test('Firestore와 RTDB의 기존 카드 API 키·한도·CORS를 Supabase HTTP 경로에서 유지한다', async t => {
  const url = new URL(process.env.TEST_ADMIN_DATABASE_URL);
  assert.equal(url.hostname, 'database-test');
  assert.equal(url.pathname, '/demo_synapse_transition_test');
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-user-migration');
  const admin = new Pool({ connectionString: url.href });
  url.username = 'synapse_card_api_read';
  const runtimePool = new Pool({ connectionString: url.href });
  url.username = 'synapse_card_api_manage';
  const managerPool = new Pool({ connectionString: url.href });
  try {
    await admin.query("CREATE ROLE synapse_card_api_read LOGIN PASSWORD 'local_test_only' IN ROLE synapse_card_api_runtime");
    await admin.query("CREATE ROLE synapse_card_api_manage LOGIN PASSWORD 'local_test_only' IN ROLE synapse_card_api_manager");
    await assert.rejects(runtimePool.query("UPDATE app.card_api_keys SET policy = '{}'::jsonb"), { code: '42501' });
    await assert.rejects(runtimePool.query('SELECT * FROM app.card_api_cutover'), { code: '42501' });
    await assert.rejects(createSupabaseCardApiAccess({ pool: managerPool }).allowsPreflight('https://partner.example'), { status: 503 });
    for (const backend of ['legacy', 'rtdb']) await t.test(backend, async () => {
      await admin.query('TRUNCATE app.card_api_keys, app.card_api_cutover');
      const runId = randomBytes(16).toString('hex'), connection = open(runId), servers = [];
      try {
        let now = Date.parse('2026-11-06T12:00:10Z');
        const clock = () => now;
        const binding = createUserInventoryWriterBinding({
          db: connection.db, database: connection.targetDatabase, bucket: connection.bucket,
          runId, config: connection.config, FieldValue, apiClock: clock,
          migration: { prepareInventoryV2: async () => {}, inventoryMigrationStatus: () => ({ status: 'complete' }) },
        });
        await binding.initialize();
        if (backend === 'rtdb') {
          const before = await binding.transition.route();
          await binding.transition.copy(before);
          await binding.transition.drain(before);
          await binding.transition.activate(before);
        }
        const route = await binding.transition.route();
        assert.equal(route.backend, backend);
        const partner = 'https://partner.example', other = 'https://other.example', denied = 'https://blocked.example';
        const key = newKey(), unlimited = newKey();
        await connection.db.collection('cards').doc('123').set({ info: { ko: { name: '합성 카드' } } });
        await binding.apiAccess.register(key, { label: 'synthetic-key', origins: [partner], minuteLimit: 3, dayLimit: 5 });
        await binding.apiAccess.register(unlimited, { label: 'synthetic-unlimited', origins: [other], minuteLimit: 'unlimited', dayLimit: 2 });
        const legacy = await listen(withCardApiRequest(createCardInfoHandler({ db: connection.db, access: binding.apiAccess }), binding.apiAccess));
        servers.push(legacy);
        assert.equal((await legacy.get(key.token)).status, 200);
        now += 60000;
        const before = await legacy.get(key.token, partner);
        assert.equal(before.status, 200);
        const beforeCard = await before.json();
        assert.equal((await legacy.get(key.token, partner)).headers.get('x-ratelimit-remaining-minute'), '1');
        const previous = (await binding.apiAdapters[backend].read('apiKey/' + key.id)).value;
        assert.deepEqual(previous.usage, { minute: Math.floor(now / 60000), day: Math.floor(now / 86400000), minuteCount: 2, dayCount: 3 });

        const manager = createSupabaseCardApiAccess({ pool: managerPool, management: true, clock });
        const inherit = () => manager.inherit(binding, backend, route.epoch, { apply: true, writersDrained: true });
        assert.deepEqual(await manager.inherit(binding, backend, route.epoch), { status: 'preview', eligible: 2 });
        await assert.rejects(inherit(), { code: 'CARD_API_SOURCE_NOT_DRAINED' });
        await binding.transition.drain(route);
        assert.deepEqual(await inherit(), { status: 'applied', imported: 2 });
        assert.deepEqual((await admin.query('SELECT policy, usage, cors_origins AS "corsOrigins" FROM app.card_api_keys WHERE key_id=$1', [key.id])).rows[0], previous);

        const ref = 'a'.repeat(20), env = { CARD_API_ACCESS_BACKEND: 'supabase', SUPABASE_PROJECT_REF: ref,
          K_SERVICE: 'synthetic', K_REVISION: 'synthetic',
          CARD_API_SUPABASE_URL: `postgresql://synapse_card_api_read@db.${ref}.supabase.co/postgres?sslmode=verify-full` };
        const first = await listen(supabaseHandler(connection.db, env, runtimePool, clock));
        const second = await listen(supabaseHandler(connection.db, env, runtimePool, clock));
        servers.push(first, second);
        const options = await first.preflight(partner);
        assert.equal(options.status, 204);
        assert.equal(options.headers.get('access-control-allow-origin'), partner);
        assert.equal((await second.preflight(other)).status, 204);
        for (const response of [await first.preflight(denied), await first.get(key.token, denied), await first.get(key.token, other)]) {
          assert.equal(response.status, 403);
          assert.equal(response.headers.get('access-control-allow-origin'), null);
        }
        assert.equal((await first.get(newKey(key.id).token, partner)).status, 401);
        const burst = await Promise.all([first, second, first, second].map(http => http.get(key.token, partner)));
        assert.deepEqual(burst.map(item => item.status).sort(), [200, 429, 429, 429]);
        const last = burst.find(item => item.status === 200);
        assert.deepEqual(await last.json(), beforeCard);
        assert.equal(last.headers.get('x-ratelimit-remaining-minute'), '0');
        assert.equal(last.headers.get('x-ratelimit-remaining-day'), '1');
        assert.ok(Number(burst.find(item => item.status === 429).headers.get('retry-after')) > 0);
        assert.deepEqual(await inherit(), { status: 'already_applied', imported: 2 });
        assert.equal((await first.get(key.token, partner)).status, 429);

        const rotated = newKey(key.id);
        await manager.rotate(rotated);
        assert.equal((await second.get(key.token)).status, 401);
        now += 60000;
        const newMinute = await first.get(rotated.token);
        assert.equal(newMinute.status, 200);
        assert.equal(newMinute.headers.get('x-ratelimit-remaining-minute'), '2');
        assert.equal(newMinute.headers.get('x-ratelimit-remaining-day'), '0');
        assert.equal((await second.get(rotated.token)).status, 429);
        now = (Math.floor(now / 86400000) + 1) * 86400000;
        assert.equal((await second.get(rotated.token)).headers.get('x-ratelimit-remaining-day'), '4');
        const openLimit = await first.get(unlimited.token, other);
        assert.equal(openLimit.headers.get('x-ratelimit-remaining-minute'), 'unlimited');
        assert.equal(openLimit.headers.get('x-ratelimit-remaining-day'), '1');
        await manager.disable(key.id);
        assert.equal((await second.preflight(partner)).status, 403);
        assert.equal((await second.get(rotated.token, partner)).status, 403);
        assert.deepEqual((await binding.apiAdapters[backend].read('apiKey/' + key.id)).value, previous);

        const issued = newKey();
        await manager.register(issued, { label: 'synthetic-new', origins: [partner] });
        assert.equal((await first.get(issued.token, partner)).status, 200);
        env.CARD_API_ACCESS_BACKEND = 'legacy';
        assert.equal((await first.get(issued.token)).status, 503);
      } finally {
        await Promise.all(servers.map(server => server.close()));
        await connection.close();
      }
    });
  } finally {
    await Promise.all([admin.end(), runtimePool.end(), managerPool.end()]);
  }
});
