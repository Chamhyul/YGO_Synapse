'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { brotliDecompressSync, gunzipSync } = require('node:zlib');
const { createServer } = require('../server.cjs');

test('팩 상세는 Brotli·gzip을 협상하며 압축 해제 결과는 기존 응답과 같다', async t => {
  const app = createServer({
    config: { webRoot: '/missing-web-root' },
    database: { close: async () => {} },
    authentication: {},
    repository: { packCards: async (_pid, _locale, { summaryOnly }) =>
      summaryOnly ? { cids: ['2', '1'] } : { cards: [{ cid: '2', name: '시험 카드' }, { cid: '1', name: '두 번째 카드' }], total: 2 } },
  });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + app.server.address().port + '/api/v2/packs/test/';
  const get = (path, encoding) => new Promise((resolve, reject) => {
    http.get(base + path, { headers: { 'Accept-Encoding': encoding } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status:res.statusCode, headers:res.headers, body:Buffer.concat(chunks) }));
      res.on('error', reject);
    }).on('error', reject);
  });
  const plain = await get('cards', 'br;q=0, *;q=1, gzip;q=0');
  const encoded = await get('cards', 'br;q=0.5, gzip;q=0.8');
  const brotli = await get('cards', 'gzip, br');
  assert.equal(plain.status, 200);
  assert.equal(encoded.status, 200);
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(encoded.headers['content-encoding'], 'gzip');
  assert.match(plain.headers.vary, /Accept-Encoding/i);
  assert.match(encoded.headers.vary, /Accept-Encoding/i);
  assert.deepEqual(gunzipSync(encoded.body), plain.body);
  assert.equal(brotli.status, 200);
  assert.equal(brotli.headers['content-encoding'], 'br');
  assert.match(brotli.headers.vary, /Accept-Encoding/i);
  assert.deepEqual(brotliDecompressSync(brotli.body), plain.body);
  assert.equal((await get('cards', 'br;q=0, gzip')).headers['content-encoding'], 'gzip');
  const summary = await get('cids', 'br, gzip');
  assert.equal(summary.status, 200);
  assert.equal(summary.headers['content-encoding'], undefined);
});
