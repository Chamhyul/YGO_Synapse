'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { createLocalPreview } = require('../transition/api/local-preview.cjs');

test('공개 화면의 실제 문서 이동 후 뒤로·앞으로 가기는 기존 문서와 입력을 복원한다', async t => {
    const deny = () => { throw new Error('외부 요청 차단'); };
    const app = createLocalPreview({ webRoot: path.resolve('public'), publicPreview: true,
        fetchImpl: deny, fetchEncodedImpl: deny });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    t.after(() => app.close());
    const origin = 'http://127.0.0.1:' + app.server.address().port;
    // 기본 headless shell은 BFCache를 지원하지 않는다. 전체 Chromium에서 실제 복원을 확인한다.
    const browser = await chromium.launch({ channel: 'chromium', ignoreDefaultArgs: ['--disable-back-forward-cache'],
        args: ['--no-sandbox', '--host-resolver-rules=EXCLUDE 127.0.0.1, MAP * ~NOTFOUND'] });
    t.after(() => browser.close());
    for (const mobile of [false, true]) {
        const page = await browser.newPage({ locale: 'ko-KR', isMobile: mobile, hasTouch: mobile,
            viewport: { width: mobile ? 390 : 1380, height: 850 },
            ...(mobile ? { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1' } : {}) });
        page.setDefaultTimeout(6000);
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Network.enable');
        await cdp.send('Network.setBlockedURLs', { urls: ['https://*', '*/__/*', '*/api/*'] });
        await page.addInitScript(() => {
            const original = window.fetch;
            window.fetch = (input, options) => {
                const url = new URL(input.url || input, location.href);
                if (url.pathname === '/api/v2/environment') return Promise.resolve(Response.json({ authMode: 'demo' }));
                if (url.origin !== location.origin || url.pathname.startsWith('/api/') ||
                    (options?.method || input.method || 'GET') !== 'GET') return Promise.resolve(Response.json({}, { status: 404 }));
                return original(input, options);
            };
            addEventListener('pageshow', e => { window.restored = e.persisted; });
        });
        const visit = async route => {
            const response = await page.goto(origin + route);
            assert.equal(response.headers()['cache-control'], 'no-cache');
            await page.waitForFunction(() => !document.documentElement.hasAttribute('data-instant'));
            return page.evaluate(() => performance.timeOrigin);
        };
        const home = await visit('/');
        await page.evaluate(() => { document.getElementById('card-search').value = 'BFCache'; });
        const manage = await visit('/manage?tab=add');
        assert.notEqual(home, manage);
        for (const [direction, id, section] of [['goBack', home, 'home'], ['goForward', manage, 'manage']]) {
            await page[direction]({ waitUntil: 'commit' });
            await page.waitForFunction(mode => window.restored && document.querySelector('#app-page-' + mode + '.active'), section);
            assert.equal(await page.evaluate(() => performance.timeOrigin), id);
            if (section === 'home') assert.equal(await page.locator('#card-search').inputValue(), 'BFCache');
        }
        // 세션 흔적이 있었던 문서가 그대로 노출되지 않고 재확인 경로를 거치는지 확인한다.
        await page.evaluate(() => localStorage.setItem('ygo_synapse_session_hint', '1'));
        await page.goBack({ waitUntil: 'commit' });
        await page.waitForFunction(id => performance.timeOrigin !== id && location.pathname === '/' &&
            performance.getEntriesByType('navigation')[0]?.type === 'reload' &&
            !document.documentElement.hasAttribute('data-instant'), home);
        // 이전 데모 문서가 복원돼도 다른 화면에서 수정한 수량을 과거 값으로 덮지 않는다.
        const demoReady = () => page.waitForFunction(() => window.AppBackend?.inventoryState.phase === 'ready');
        await visit('/demo/inventory?view=dashboard');
        await demoReady();
        await visit('/demo/manage?tab=add');
        await demoReady();
        await page.evaluate(async () => {
            const row = AppBackend.getLocationRows()[0].slice(0, 7);
            row[3] = 5;
            await AppBackend.request('addCards', {}, {rows: [row]});
        });
        await page.goBack({ waitUntil: 'commit' });
        await page.waitForFunction(() => location.pathname === '/demo/inventory' &&
            window.AppBackend?.getLocationRows().reduce((n, row) => n + row[3], 0) === 26);
        await page.reload();
        await demoReady();
        assert.equal(await page.evaluate(() => AppBackend.getLocationRows().reduce((n, row) => n + row[3], 0)), 21);
        assert.deepEqual(errors, []);
        await page.close();
    }
});
