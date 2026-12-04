'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const yaml = require('../functions/node_modules/js-yaml');
const { createLocalPreview, previewOrigin } = require('../transition/api/local-preview.cjs');

const root = path.resolve(__dirname, '..');
const readCompose = file => yaml.load(fs.readFileSync(path.join(root, file), 'utf8'));

test('5005는 같은 주소의 API로 요청하고 공개 조회와 계정 요청을 각각 시험 서버로 전달한다', async t => {
    const { api } = readCompose('transition/compose.yaml').services;
    assert.deepEqual(api.command, ['node', 'local-preview.cjs']);
    assert.ok(api.volumes.includes('../public:/app/web:ro'));
    assert.deepEqual(api.ports, ['127.0.0.1:5005:8080']);
    assert.ok(!readCompose('compose.yaml').services.dev.ports.some(port => String(port).split(':').at(-2) === '5005'));
    const target = /^\$\{TRANSITION_REMOTE_API_ORIGIN:-(https:\/\/[^}]+)\}$/.exec(api.environment.TRANSITION_REMOTE_API_ORIGIN);
    assert.ok(target, '5005의 기본 시험 API 주소가 필요합니다.');
    const [, upstreamOrigin] = target;
    assert.notEqual(upstreamOrigin, previewOrigin, '계정 요청은 Firebase 인증이 연결된 시험 API로 전달해야 합니다.');

    // 실제 프로필·보유 데이터에 닿지 않도록 원격 응답만 합성한다.
    const upstreamRequests = [];
    const upstreamFetch = async (url, { method, headers, body }) => {
        const payload = body ? JSON.parse(body) : null;
        upstreamRequests.push({
            origin: url.origin, endpoint: url.pathname + url.search, method, payload,
            authorization: headers.Authorization ?? null, appCheck: headers['X-Firebase-AppCheck'] ?? null,
        });
        switch (url.pathname) {
            case '/api/v2/packs':
                return Response.json({ packs: [{ pid: 'sample', name: '시험 팩', totalCards: 2, locale: 'ko' }] });
            case '/api/v2/searchDeck':
                return Response.json({ success: true });
            case '/api/v2/preferences':
                return payload.theme === 'light'
                    ? Response.json({ code: 'TEST_UNAVAILABLE' }, { status: 503 })
                    : Response.json({ preferences: payload });
            default:
                return Response.json({ code: 'UNEXPECTED_TEST_REQUEST' }, { status: 404 });
        }
    };
    const preview = createLocalPreview({
        webRoot: path.join(root, 'public'), upstreamOrigin, fetchImpl: upstreamFetch, fetchEncodedImpl: upstreamFetch,
    });
    await new Promise((resolve, reject) => {
        preview.server.once('error', reject);
        preview.server.listen(5005, '127.0.0.1', resolve);
    });
    t.after(() => preview.close());
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());

    for (const host of ['127.0.0.1', 'localhost']) {
        await t.test(host, async t => {
            const context = await browser.newContext({ serviceWorkers: 'block' });
            t.after(() => context.close());
            const page = await context.newPage();
            const origin = 'http://' + host + ':5005';
            const browserRequests = [];
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            await page.route('**/*', route => {
                const request = route.request();
                const url = new URL(request.url());
                if (request.isNavigationRequest() && url.href === origin + '/') return route.continue();
                if (url.origin === origin && url.search === '?endpoint-check' && request.resourceType() === 'script') {
                    return route.continue();
                }
                if (['fetch', 'xhr'].includes(request.resourceType())) {
                    browserRequests.push([url.origin, request.method(), url.pathname]);
                    if (url.origin === origin && url.pathname.startsWith('/api/v2/')) return route.continue();
                }
                return route.abort();
            });
            await context.addInitScript(() => {
                sessionStorage.setItem('synapse-sql-ui-session', 'synthetic-user-token');
            });
            const response = await page.goto(origin);
            assert.equal(response.status(), 200);
            assert.equal(await page.locator('html').getAttribute('data-backend'), 'supabase');
            // 원본 HTML을 사용하고 자동 시작은 제외해 API 요청만 분리해서 검사한다.
            for (const file of ['auth-session.js', 'script.js', 'backend/inventory-state.js', 'backend/supabase.js']) {
                await page.addScriptTag({ url: origin + '/' + file + '?endpoint-check' });
            }
            assert.deepEqual(errors, [], '제품 스크립트 로드 오류');
            const start = upstreamRequests.length;
            const results = await page.evaluate(async () => {
                window.firebase = { appCheck: () => ({ getToken: async () => ({ token: 'synthetic-app-token' }) }) };
                const pack = await requestApi('searchPack', { packName: '시험 팩' });
                const deck = await requestApi('searchDeck', { deckCode: 'sample' });
                const preferences = await requestApi('updateUserSettings', {}, { settings: { theme: 'dark' } });
                const unavailable = await requestApi('updateUserSettings', {}, { settings: { theme: 'light' } })
                    .catch(error => ({ status: error.status, code: error.code }));
                return { pack, deck, preferences, unavailable };
            });
            assert.equal(results.pack.packId, 'sample');
            assert.deepEqual(results.deck, { success: true });
            assert.deepEqual(results.preferences, { success: true });
            assert.deepEqual(results.unavailable, { status: 503, code: 'TEST_UNAVAILABLE' });
            assert.deepEqual(browserRequests, [
                [origin, 'GET', '/api/v2/packs'],
                [origin, 'GET', '/api/v2/searchDeck'],
                [origin, 'POST', '/api/v2/preferences'],
                [origin, 'POST', '/api/v2/preferences'],
            ]);
            const authorization = 'Bearer synthetic-user-token';
            assert.deepEqual(upstreamRequests.slice(start), [
                { origin: previewOrigin, endpoint: '/api/v2/packs?' + new URLSearchParams({ name: '시험 팩' }),
                    method: 'GET', payload: null, authorization: null, appCheck: null },
                { origin: upstreamOrigin, endpoint: '/api/v2/searchDeck?deckCode=sample',
                    method: 'GET', payload: null, authorization, appCheck: 'synthetic-app-token' },
                ...['dark', 'light'].map(theme => ({
                    origin: upstreamOrigin, endpoint: '/api/v2/preferences', method: 'POST',
                    payload: { theme }, authorization, appCheck: null,
                })),
            ]);
            assert.deepEqual(errors, []);
        });
    }
});
