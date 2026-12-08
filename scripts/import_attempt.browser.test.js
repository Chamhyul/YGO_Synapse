'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { chromium } = require('playwright');

test('Supabase 가져오기 응답을 잃은 탭은 새로고침 후 같은 영수증을 확인하고 새 작업만 추가한다', async () => {
  const browser = await chromium.launch();
  const receipts = new Map(), requests = [];
  const row = { name: '검증 카드', no: '번호 없음', qty: 4, catalogRef: 'v1:30:4007:10:8:3' };
  const payload = { data: [row] };
  const digest = createHash('sha256').update(JSON.stringify(['file', payload.data])).digest('hex');
  const generation = '7';
  let quantity = 0;
  try {
    const page = await browser.newPage();
    const json = (route, body) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
    await page.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.pathname === '/import-attempt.js') {
        return route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync('public/import-attempt.js', 'utf8') });
      }
      if (url.pathname === '/api/v2/migrateFromData') {
        const params = Object.fromEntries(url.searchParams);
        const receipt = receipts.get(params.importRequestId);
        if (request.method() === 'GET') {
          requests.push({ method: 'GET', params });
          if (receipt) return json(route, { success: true, importRequest: { status: 'completed' }, result: receipt });
          return json(route, { success: true, importRequest: { status: 'missing', generation } });
        }
        const body = request.postDataJSON();
        requests.push({ method: 'POST', params, body });
        if (receipt) return json(route, receipt);
        const result = { success: true, importedQty: row.qty, importedItems: [row] };
        receipts.set(params.importRequestId, result);
        quantity += row.qty;
        if (receipts.size === 1) return route.abort();
        return json(route, result);
      }
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><meta charset="utf-8">
        <button id="run">가져오기</button><div id="result"></div><script src="/import-attempt.js"></script><script>
        document.getElementById('run').onclick = async event => {
          const button = event.currentTarget;
          const output = document.getElementById('result');
          button.disabled = true;
          output.textContent = '';
          try {
            const result = await YgoImportAttempt.execute({
              uid: 'synthetic', source: 'file', payload: ${JSON.stringify(payload)}, bindGeneration: true,
              isCurrent: () => true,
              send: async (query, body) => {
                const response = await fetch('/api/v2/migrateFromData?' + new URLSearchParams(query), {
                  method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined
                });
                return response.json();
              }
            });
            output.textContent = '완료 ' + result.importedQty;
          } catch (error) {
            output.textContent = error.code || error.message;
          } finally {
            button.disabled = false;
          }
        };
        </script>` });
    });
    const run = async message => {
      await page.locator('#run').click();
      await page.waitForFunction(text => document.getElementById('result').textContent === text, message, { timeout: 5000 });
    };
    await page.goto('https://synthetic.web.app/');
    await run('IMPORT_RESULT_UNCONFIRMED');
    const firstId = requests[0].params.importRequestId;
    assert.match(firstId, /^[a-f0-9]{32}$/);
    const status = id => ({ method: 'GET', params: { importRequestId: id, importFingerprint: digest } });
    const save = id => ({ method: 'POST', params: { ...status(id).params, importGeneration: generation },
      body: { ...payload, importRequestId: id } });
    assert.deepEqual(requests, [status(firstId), save(firstId)]);
    assert.equal(quantity, 4);

    await page.reload();
    await run('완료 4');
    assert.deepEqual(requests.slice(2), [status(firstId)]);
    assert.equal(quantity, 4);

    await run('완료 4');
    const newId = requests[3].params.importRequestId;
    assert.notEqual(newId, firstId);
    assert.deepEqual(requests.slice(3), [status(newId), save(newId)]);
    assert.equal(quantity, 8);
  } finally {
    await browser.close();
  }
});
