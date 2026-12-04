'use strict';

const { Pool } = require('pg');
const { parseToken, verifyRecord, keyOptions, validOrigin, failure } = require('./cardApiAccess');
const { apiValue, checkApiKey, consumeValue } = require('./cardApiWriterContract');

const unavailable = () => failure(503, 'API_UNAVAILABLE');
const columnList = 'policy, usage, cors_origins AS "corsOrigins"';
function checkId(id) {
  if (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id)) throw failure(400, 'INVALID_KEY_ID');
}
function checkKey(key) {
  checkId(key?.id);
  if (!/^[a-f0-9]{64}$/.test(key.secretHash || '')) throw failure(400, 'INVALID_KEY_ID');
}

function createSupabaseCardApiAccess({ databaseUrl, management = false, pool, clock = Date.now } = {}) {
  const ownPool = !pool;
  pool ||= new Pool({ connectionString: databaseUrl, max: management ? 1 : 6,
    connectionTimeoutMillis: 5000, query_timeout: 10000 });
  if (ownPool) pool.on('error', () => {});
  let ready;
  async function verifyRole() {
    const expected = management ? 'synapse_card_api_manager' : 'synapse_card_api_runtime';
    const other = management ? 'synapse_card_api_runtime' : 'synapse_card_api_manager';
    ready ||= pool.query(`SELECT pg_has_role(current_user, $1, 'USAGE')
        AND NOT pg_has_role(current_user, $2, 'MEMBER') AND NOT rolsuper AND NOT rolbypassrls AS allowed
      FROM pg_roles WHERE rolname = current_user`, [expected, other]).then(({ rows: [row] }) => {
      if (row?.allowed !== true) throw unavailable();
    }).catch(error => { ready = undefined; throw error; });
    await ready;
  }
  async function transaction(work) {
    await verifyRole();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL lock_timeout = '5s'; SET LOCAL statement_timeout = '8s'");
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
  }
  async function read(client, id, lock = false) {
    const { rows: [row] } = await client.query(`SELECT ${columnList} FROM app.card_api_keys WHERE key_id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
    return row && apiValue(row);
  }
  async function writePolicy(id, update) {
    checkId(id);
    return transaction(async client => {
      const row = await read(client, id, true);
      if (!row) throw failure(404, 'KEY_NOT_FOUND');
      const { policy, corsOrigins } = apiValue(update(row));
      await client.query('UPDATE app.card_api_keys SET policy=$2, cors_origins=$3 WHERE key_id=$1', [id, policy, corsOrigins]);
    });
  }
  return {
    async authenticate(token) {
      const parsed = parseToken(token);
      await verifyRole();
      return { id: parsed.id, ...verifyRecord((await read(pool, parsed.id))?.policy, parsed, clock()) };
    },
    async allowsPreflight(origin) {
      if (!validOrigin(origin)) return false;
      await verifyRole();
      const { rows: [row] } = await pool.query(`SELECT EXISTS (SELECT 1 FROM app.card_api_keys
        WHERE cors_origins @> ARRAY[$1]::text[] AND policy->>'scope' = 'getCardInfo'
          AND policy->'enabled' = 'true'::jsonb AND policy->'origins' ? $1) AS allowed`, [origin]);
      return row.allowed;
    },
    async consume(token, origin) {
      const parsed = parseToken(token);
      return transaction(async client => {
        const row = await read(client, parsed.id, true);
        const { value, result } = consumeValue(row, parsed, origin ?? null, clock());
        await client.query('UPDATE app.card_api_keys SET usage=$2 WHERE key_id=$1', [parsed.id, value.usage]);
        return result;
      });
    },
    async register(key, options) {
      checkKey(key);
      const policy = { ...keyOptions(options), secretHash: key.secretHash, createdAt: clock() };
      await verifyRole();
      const { rowCount } = await pool.query(`INSERT INTO app.card_api_keys (key_id, policy, cors_origins)
        VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [key.id, policy, policy.origins]);
      if (!rowCount) throw failure(409, 'KEY_ALREADY_EXISTS');
    },
    disable: id => writePolicy(id, row => ({ ...row, policy: { ...row.policy, enabled: false, disabledAt: clock() }, corsOrigins: null })),
    rotate(key) {
      checkKey(key);
      return writePolicy(key.id, row => {
        const at = clock(), { policy } = row;
        if (!policy.enabled || policy.expiresAt !== null && policy.expiresAt <= at) throw failure(403, 'API_KEY_DISABLED');
        return { ...row, policy: { ...policy, secretHash: key.secretHash, rotatedAt: at } };
      });
    },
    async inherit(binding, backend, epoch, { apply = false, writersDrained = false } = {}) {
      const { transition, apiAdapters } = binding;
      const runId = transition.runId;
      if (!management || !['legacy', 'rtdb'].includes(backend) || !/^[0-9a-f]{32}$/.test(runId || '')
          || !Number.isSafeInteger(epoch) || epoch < 1 || apply && !writersDrained) throw unavailable();
      async function checkSource() {
        const state = await transition.inspect();
        if (state.backend !== backend || state.epoch !== epoch || apply
            && (state.phase !== 'draining' || state.copying || state.unresolved !== 0 || state.externalUnresolved !== 0)) {
          throw failure(409, 'CARD_API_SOURCE_NOT_DRAINED');
        }
      }
      async function receipt(client) {
        const { rows: [row] } = await client.query('SELECT run_id, backend, epoch, imported FROM app.card_api_cutover');
        if (!row) return undefined;
        if (row.run_id !== runId || row.backend !== backend || Number(row.epoch) !== epoch) throw failure(409, 'CARD_API_SOURCE_MISMATCH');
        return { status: 'already_applied', imported: row.imported };
      }
      if (apply) {
        await verifyRole();
        const previous = await receipt(pool);
        if (previous) return previous;
      }
      await checkSource();
      const rows = (await apiAdapters[backend].snapshot()).filter(entry => entry.exists).map(entry => {
        const { policy, usage, corsOrigins } = apiValue(entry.value);
        return { key_id: checkApiKey(entry.key), policy, usage, cors_origins: corsOrigins };
      });
      await checkSource();
      if (!apply) return { status: 'preview', eligible: rows.length };
      return transaction(async client => {
        await client.query('LOCK TABLE app.card_api_keys IN SHARE ROW EXCLUSIVE MODE');
        const previous = await receipt(client);
        if (previous) return previous;
        const { rowCount } = await client.query('SELECT 1 FROM app.card_api_keys LIMIT 1');
        if (rowCount) throw failure(409, 'CARD_API_TARGET_NOT_EMPTY');
        await checkSource();
        const { rowCount: imported } = await client.query(`INSERT INTO app.card_api_keys (key_id, policy, usage, cors_origins)
          SELECT key_id, policy, usage, cors_origins FROM jsonb_to_recordset($1::jsonb)
            AS entry(key_id text, policy jsonb, usage jsonb, cors_origins text[])`, [JSON.stringify(rows)]);
        await client.query('INSERT INTO app.card_api_cutover (run_id, backend, epoch, imported) VALUES ($1, $2, $3, $4)',
          [runId, backend, epoch, imported]);
        return { status: 'applied', imported };
      });
    },
    close: () => ownPool ? pool.end() : Promise.resolve(),
  };
}

module.exports = { createSupabaseCardApiAccess };
