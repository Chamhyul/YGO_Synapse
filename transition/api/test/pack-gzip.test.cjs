'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { brotliDecompressSync, gunzipSync } = require('node:zlib');
const { createServer } = require('../server.cjs');

test('작은 팩 상세도 Brotli·gzip으로 압축하고 CID 요약은 압축하지 않는다', async t => {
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
  // 헤더 우선순위와 거부 조합은 catalog-responses.test.cjs에서 공통 검사한다.
  const plain = await get('cards', 'identity');
  assert.equal(plain.status, 200);
  assert.ok(plain.body.length < 1024);
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.match(plain.headers.vary, /Accept-Encoding/i);
  for (const [encoding, decode] of [['gzip', gunzipSync], ['br', brotliDecompressSync]]) {
    const response = await get('cards', encoding);
    assert.equal(response.status, 200);
    assert.equal(response.headers['content-encoding'], encoding);
    assert.match(response.headers.vary, /Accept-Encoding/i);
    assert.deepEqual(decode(response.body), plain.body);
  }
  const summary = await get('cids', 'br, gzip');
  assert.equal(summary.status, 200);
  assert.equal(summary.headers['content-encoding'], undefined);
});
