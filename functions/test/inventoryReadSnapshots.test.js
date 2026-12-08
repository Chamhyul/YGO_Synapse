'use strict';
const test = require('node:test');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

for (const target of ['refreshInventoryReadSnapshot', 'prepareInventoryReadSnapshot']) {
  test(`관리형 기동 요청에 퇴역한 ${target}를 지정해도 export하거나 로드하지 않는다`, () => {
    const script = `
      const assert = require('node:assert/strict');
      const functions = require('./index');
      assert.equal(Object.hasOwn(functions, process.env.FUNCTION_TARGET), false);
      assert.equal(require.cache[require.resolve('./tasks/inventoryReadSnapshot')], undefined);
    `;
    execFileSync(process.execPath, ['-e', script], {
      cwd: path.resolve(__dirname, '..'),
      timeout: 20000,
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'test',
        GCLOUD_PROJECT: 'demo-startup',
        K_SERVICE: 'synthetic',
        K_REVISION: 'synthetic',
        FUNCTION_TARGET: target,
      },
    });
  });
}
