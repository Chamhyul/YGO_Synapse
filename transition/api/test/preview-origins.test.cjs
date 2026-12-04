'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createServer } = require('../server.cjs');

test('PR 출처는 설정을 켠 격리 샘플 환경에서만 허용한다', async t => {
  const sampleConfig = { environment: 'preview', mode: 'demo', allowPrPreviewOrigins: true };
  const webRoot = process.env.TRANSITION_WEB_ROOT || path.resolve(__dirname, '../../../public');
  const prOrigin = 'https://ygo-synapse--pr-12-example.web.app';
  const cases = [
    ['격리 샘플', sampleConfig, true, 204],
    ['설정 꺼짐', { ...sampleConfig, allowPrPreviewOrigins: false }, true, 403],
    ['격리 저장소 없음', sampleConfig, false, 403],
    ['시험 Firebase', { ...sampleConfig, mode: 'firebase' }, true, 403],
    ['운영', { ...sampleConfig, environment: 'production', mode: 'firebase' }, false, 403],
  ];
  for (const [label, config, isolated, status] of cases) {
    await t.test(label, async subtest => {
      const app = createServer({
        config: { ...config, webRoot },
        database: { close: async () => {} },
        authentication: {},
        repository: {},
        previewInventoryDatabase: isolated ? { ensureUser() {} } : undefined,
      });
      await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
      subtest.after(() => app.close());
      const url = `http://127.0.0.1:${app.server.address().port}/api/v2/demo/session`;
      const request = origin => fetch(url, {
        method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' },
      });
      const response = await request(prOrigin);
      assert.equal(response.status, status);
      assert.equal(response.headers.get('access-control-allow-origin'), status === 204 ? prOrigin : null);
      assert.equal((await request(prOrigin + '.example')).status, 403);
    });
  }
});
