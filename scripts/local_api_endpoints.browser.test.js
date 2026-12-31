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
const readPublic = file => fs.readFileSync(path.join(root, 'public', file), 'utf8');
// 본문의 첫 인라인 스크립트가 사용하는 모듈만 HTML 파싱 중에 허용한다.
function serveRouteScripts(route, url, origin) {
    if (url.origin !== origin || route.request().resourceType() !== 'script') return;
    if (/^\/_page\/[a-f0-9]{24}\/(?:i18n\/locales|page-routes)\.js$/.test(url.pathname)) return route.continue();
    if (['/i18n/locales.js', '/page-routes.js'].includes(url.pathname)) {
        return route.fulfill({ contentType: 'text/javascript', body: readPublic(url.pathname.slice(1)) });
    }
}

const appCheckSdk = `(() => {
    const events = window.syntheticAppCheckEvents = [];
    let activated = false;
    const check = {
        activate() { activated = true; events.push('activate'); },
        async getToken() {
            if (!activated) throw Error('App Check를 먼저 활성화해야 합니다.');
            events.push('getToken');
            return { token: 'synthetic-app-token' };
        },
    };
    firebase.appCheck = Object.assign(() => check, { ReCaptchaEnterpriseProvider: class {} });
})();`;

test('5005는 같은 주소의 API로 요청하고 공개 조회와 계정 요청을 각각 시험 서버로 전달한다', async t => {
    const { api, 'inventory-db': inventoryDb } = readCompose('transition/compose.yaml').services;
    assert.deepEqual(api.command, ['node', 'local-preview.cjs']);
    assert.ok(api.volumes.includes('../public:/app/web:ro'));
    assert.equal(api.network_mode, 'service:inventory-db');
    assert.deepEqual(inventoryDb.ports, ['127.0.0.1:${LOCAL_PREVIEW_PORT:-5005}:8080']);
    const mdnsHost = 'preview.local';
    const mdnsOrigin = `https://${mdnsHost}:5005`;
    const mdnsApi = readCompose('transition/compose.mdns.yaml').services.api;
    assert.equal(mdnsApi.ports, undefined, 'Bonjour 설정은 Docker의 루프백 외에 포트를 추가하지 않는다.');
    const allowedOrigins = mdnsApi.environment.TRANSITION_ALLOWED_ORIGINS
        .replace('${TRANSITION_MDNS_ORIGIN:?Set the host Bonjour origin}', mdnsOrigin).split(',');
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
    assert.equal(mdnsApi.environment.TRANSITION_LOCAL_HTTPS, '1');
    // 격리 컨테이너에서만 쓰는 임시 인증서. 개발용 개인키는 읽지 않는다.
    const pem = require('node:child_process').execFileSync('openssl', [
        'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes',
        '-subj', '/CN=preview.local', '-addext', 'subjectAltName=DNS:preview.local,DNS:localhost,IP:127.0.0.1',
        '-days', '1', '-keyout', '-', '-out', '-',
    ], { stdio: ['ignore', 'pipe', 'ignore'] });
    const preview = createLocalPreview({
        tlsOptions: { key: pem, cert: pem },
        webRoot: path.join(root, 'public'), upstreamOrigin, allowedOrigins,
        fetchImpl: upstreamFetch, fetchEncodedImpl: upstreamFetch,
    });
    await new Promise((resolve, reject) => {
        preview.server.once('error', reject);
        preview.server.listen(5005, '127.0.0.1', resolve);
    });
    t.after(() => preview.close());
    const browser = await chromium.launch({ headless: true, args: [`--host-resolver-rules=MAP ${mdnsHost} 127.0.0.1`] });
    t.after(() => browser.close());

    await t.test('허용된 HTTPS Bonjour에서 사진 검색이 정책 버전이 있는 검출 워커를 사용한다', async t => {
        const page = await browser.newPage({ ignoreHTTPSErrors: true, serviceWorkers: 'block' });
        t.after(() => page.close());
        await page.goto(mdnsOrigin + '/robots.txt');
        const policies = await page.evaluate(async () => {
            const html = await (await fetch('/search?photo=1')).text();
            const search = html.match(/\/_page\/[a-f0-9]{24}\/photo-card-search\.js/)[0];
            const script = await (await fetch(search)).text();
            const workers = script.match(/\/_page\/[a-f0-9]{24}\/photo-card-(?:model-)?worker\.js\?policy=[\w.-]+/g) || [];
            return Promise.all(workers.map(async url => {
                const response = await fetch(url, { method: 'HEAD' });
                return [url, response.status, response.headers.get('content-security-policy')];
            }));
        });
        assert.equal(new Set(policies.map(([url]) => new URL(url, mdnsOrigin).pathname)).size, 2);
        for (const [url, status, policy] of policies) {
            assert.equal(status, 200);
            const model = url.includes('model-worker');
            assert.match(policy, model ? /script-src 'self' 'wasm-unsafe-eval';/ : /script-src 'self' 'unsafe-eval';/);
            assert.match(policy, model ? /connect-src 'self';/ : /connect-src 'none';/);
            assert.match(policy, /worker-src 'none'/);
        }
    });

    await t.test('포트폴리오 데모는 인증과 쓰기 요청 없이 동작하고 새로고침하면 초기화된다', async t => {
        const page = await browser.newPage({ ignoreHTTPSErrors: true });
        t.after(() => page.close());
        const origin = 'https://127.0.0.1:5005';
        const unexpected = [];
        page.on('pageerror', error => unexpected.push(error.message));
        await page.route('**/*', route => {
            const request = route.request();
            const url = new URL(request.url());
            if (url.origin !== origin || request.method() !== 'GET' || request.headers().authorization
                || url.pathname.startsWith('/__/') || url.pathname.startsWith('/api/v2/')) {
                unexpected.push(url.pathname);
                return route.abort();
            }
            return route.continue();
        });
        await page.goto(origin + '/demo#inventory');
        const ready = () => page.waitForFunction(() => window.AppBackend?.inventoryState.phase === 'ready', null, { timeout: 8000 });
        await ready();
        assert.equal(page.url(), origin + '/demo/inventory?view=dashboard');
        const summary = () => page.evaluate(() => ({
            sdk: typeof window.firebase, places: AppBackend.getInventoryLocations().length,
            total: AppBackend.getLocationRows().reduce((n, row) => n + row[3], 0),
        }));
        const seed = { sdk: 'undefined', places: 3, total: 21 };
        assert.deepEqual(await summary(), seed);
        assert.equal(await page.evaluate(() => {
            OnboardingManager.start(UIStore.mode);
            return OnboardingManager.isActive();
        }), false);
        await page.locator('#app-page-inventory .help-trigger-btn').click({ timeout: 4000 });
        await page.locator('.onboarding-btn-skip').waitFor({ timeout: 3000 });
        await page.keyboard.press('Escape');
        assert.equal(await page.evaluate(() => OnboardingManager.isActive()), false);
        const results = await page.evaluate(async () => {
            const row = AppBackend.getLocationRows()[0];
            const request = (name, data) => AppBackend.request(name, {}, data);
            const add = await request('addCards', { rows: [[...row.slice(0, 3), 3, ...row.slice(4, 7)]] });
            const target = AppBackend.getInventoryLocations().find(l => l.id !== row[10]);
            const move = await request('moveCards', { moves: [{
                selection: { locationId: row[10], variantId: row[9] }, targetLocationId: target.id, moveQty: 1,
            }] });
            const discard = await request('discardCards', { discards: [row] });
            await request('addLocation', { name: '체험용 위치' });
            return [add, move, discard].map(result => result.operationResults[0].status);
        });
        assert.deepEqual(results, ['success', 'success', 'success']);
        const changed = { ...seed, places: 4, total: 23 };
        assert.deepEqual(await summary(), changed);
        const inventory = () => page.evaluate(() => ({
            rows: AppBackend.getLocationRows(),
            places: AppBackend.getInventoryLocations().map(({ id, name }) => [id, name])
        }));
        const before = await inventory();
        assert.equal(before.places.at(-1)[1], '체험용 위치');
        for (const url of ['/demo/manage?tab=location', '/demo/settings', '/demo', '/demo/inventory?view=list']) {
            const response = await page.goto(origin + url);
            assert.equal(response.status(), 200);
            await ready();
            assert.equal(page.url(), origin + url);
            assert.deepEqual(await summary(), changed);
            assert.deepEqual(await inventory(), before);
        }
        await page.locator('#inventory-grid-body').getByText('GPC1-KR002', { exact: true }).first().waitFor({timeout: 3000});
        await page.goBack();
        await ready();
        assert.deepEqual(await inventory(), before);
        await page.goForward();
        await ready();
        assert.deepEqual(await inventory(), before);
        await page.reload();
        await ready();
        assert.deepEqual(await summary(), seed);
        assert.deepEqual(unexpected, []);
    });

    await t.test('데모 사진 검색은 로그인 없이 App Check로 분석하고 후보 이름을 표시한다', async t => {
        const page = await browser.newPage({ ignoreHTTPSErrors: true });
        t.after(() => page.close());
        page.setDefaultTimeout(6000);
        const origin = 'https://127.0.0.1:5005';
        const unexpected = [], requests = [];
        page.on('pageerror', error => unexpected.push(error.message));
        await page.addInitScript(() => { window.Worker = undefined; });
        await page.route('**/*', route => {
            const request = route.request();
            const url = new URL(request.url()), path = url.pathname;
            const js = body => route.fulfill({ contentType: 'text/javascript', body });
            if (url.origin === origin && !request.headers().authorization) {
                if (path === '/__photo/firebase/init.json') return route.fulfill({ json: { apiKey: 'sample', appId: 'sample', projectId: 'sample' } });
                if (path === '/__photo/firebase/13.0.0/firebase-app-compat.js') return js('window.firebase = { initializeApp: () => firebase };');
                if (path === '/__photo/firebase/13.0.0/firebase-app-check-compat.js') return js(appCheckSdk);
                if (path === '/api/v2/searchCardByImage' && request.headers()['x-firebase-appcheck'] === 'synthetic-app-token') {
                    requests.push([path, request.postDataJSON().images.length]);
                    return route.fulfill({ json: { success: true, regions: [{ matches: [{ cid: '12345', ciid: 1, passcode: '12345678' }] }] } });
                }
                if (path === '/api/v2/photo/card-names') {
                    requests.push([path, request.postDataJSON().cids]);
                    return route.fulfill({ json: { cards: [{ cid: '12345', name: '합성 후보', localizations: [{ locale: 'ko', name: '합성 후보' }], artworks: [] }] } });
                }
                if (request.method() === 'GET' && !path.startsWith('/__/') && !path.startsWith('/api/v2/')) return route.continue();
            }
            unexpected.push(path);
            return route.abort();
        });
        await page.goto(origin + '/demo');
        await page.waitForFunction(() => window.AppBackend?.inventoryState.phase === 'ready');
        await page.locator('#card-search').focus();
        await page.locator('#desktop-photo-search-btn').click();
        const png = await page.evaluate(() => {
            const canvas = document.createElement('canvas');
            canvas.width = 320;
            canvas.height = 460;
            canvas.getContext('2d').fillRect(0, 0, 320, 460);
            return canvas.toDataURL().split(',')[1];
        });
        await page.locator('[data-photo-file]').setInputFiles({ name: 'sample.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
        await page.locator('[data-analyze]').click();
        await page.locator('[data-candidate]').filter({ hasText: '합성 후보' }).waitFor();
        assert.deepEqual(requests, [['/api/v2/searchCardByImage', 1], ['/api/v2/photo/card-names', ['12345']]]);
        assert.deepEqual(unexpected, []);
    });

    for (const host of ['127.0.0.1', 'localhost', mdnsHost]) {
        await t.test(host, async t => {
            const context = await browser.newContext({ ignoreHTTPSErrors: true, serviceWorkers: 'block' });
            t.after(() => context.close());
            const page = await context.newPage();
            const origin = 'https://' + host + ':5005';
            const browserRequests = [];
            const suggestionRequests = [];
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            await page.route('**/*', route => {
                const request = route.request();
                const url = new URL(request.url());
                const script = serveRouteScripts(route, url, origin);
                if (script) return script;
                if (request.isNavigationRequest() && url.href === origin + '/') return route.continue();
                if (url.origin === origin && url.search === '?endpoint-check' && request.resourceType() === 'script') {
                    return route.continue();
                }
                if (url.origin === origin && url.pathname.startsWith('/_local-card-suggestions/')) {
                    suggestionRequests.push(url.pathname);
                    return route.abort();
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
            assert.equal(await page.evaluate(() => isSecureContext && typeof crypto.randomUUID === 'function'), true);
            assert.equal(await page.locator('html').getAttribute('data-backend'), 'supabase');
            assert.deepEqual(suggestionRequests.sort(), [
                '/_local-card-suggestions/manifest.json', '/_local-card-suggestions/priority-gzip.txt',
            ]);
            // 원본 HTML을 사용하고 자동 시작은 제외해 API 요청만 분리해서 검사한다.
            for (const file of ['auth-session.js', 'help-button.js', 'script.js', 'backend/inventory-state.js', 'backend/supabase.js']) {
                await page.addScriptTag({ url: origin + '/' + file + '?endpoint-check' });
            }
            assert.deepEqual(errors, [], '제품 스크립트 로드 오류');
            const start = upstreamRequests.length;
            await page.evaluate(() => { window.firebase = { apps: [{ name: '[DEFAULT]' }] }; });
            await page.addScriptTag({ content: appCheckSdk });
            const results = await page.evaluate(async () => {
                const pack = await requestApi('searchPack', { packName: '시험 팩' });
                const deck = await requestApi('searchDeck', { deckCode: 'sample' });
                const preferences = await requestApi('updateUserSettings', {}, { settings: { theme: 'dark' } });
                const unavailable = await requestApi('updateUserSettings', {}, { settings: { theme: 'light' } })
                    .catch(error => ({ status: error.status, code: error.code }));
                return { pack, deck, preferences, unavailable };
            });
            assert.deepEqual(await page.evaluate(() => ({
                local: IS_LOCAL_DEV, debug: window.FIREBASE_APPCHECK_DEBUG_TOKEN === true,
            })), { local: true, debug: true });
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
            for (const file of ['card-name-autocomplete.js', 'card-suggestion-index.js']) {
                await page.addScriptTag({ url: origin + '/' + file + '?endpoint-check' });
            }
            assert.equal(await page.evaluate(() => typeof window.YgoCardSuggestionIndex?.lookup), 'function');
        });
    }

    const otherOrigin = await new Promise((resolve, reject) => {
        require('node:https').request('https://127.0.0.1:5005/api/v2/preferences', {
            ca: pem, method: 'OPTIONS', headers: { Origin: 'https://other.local:5005' },
        }, response => { response.resume(); resolve(response); }).on('error', reject).end();
    });
    assert.equal(otherOrigin.statusCode, 403);
    assert.equal(otherOrigin.headers['access-control-allow-origin'], undefined);
});

test('비로그인 첫 덱코드 조회가 App Check를 준비하고 덱 카드를 등록 초안에 추가한다', async t => {
    const chromiumBrowser = await chromium.launch({ headless: true });
    t.after(() => chromiumBrowser.close());
    const page = await chromiumBrowser.newPage({ serviceWorkers: 'block' });
    const origin = 'https://ygo-synapse.web.app';
    const detailUrl = 'https://www.db.yugioh-card.com/yugiohdb/member_deck.action?dno=1';
    const card = {
        cid: '4007', name: '합성 덱 카드', localizations: [{ locale: 'ko', name: '합성 덱 카드' }],
        printings: [{ id: '10', pid: '20', locale: 'ko', number: 'TEST-KR001', packName: '합성 팩' }],
        artworks: [], variants: [],
    };
    const sdk = {
        '/__/firebase/13.0.0/firebase-app-compat.js': 'window.firebase = { apps: [] };',
        '/__/firebase/13.0.0/firebase-app-check-compat.js': appCheckSdk,
        '/__/firebase/init.js': "firebase.apps.push({ name: '[DEFAULT]' });",
    };
    const protectedReads = [];
    const environmentReads = [];
    const unexpectedRequests = [];
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== origin) return route.abort();
        if (request.isNavigationRequest() && url.pathname === '/') {
            return route.fulfill({ contentType: 'text/html', body: readPublic('index.html') });
        }
        const script = serveRouteScripts(route, url, origin);
        if (script) return script;
        if (Object.hasOwn(sdk, url.pathname)) {
            return route.fulfill({ contentType: 'text/javascript', body: sdk[url.pathname] });
        }
        if (url.pathname === '/api/v2/environment') {
            environmentReads.push([request.method(), url.search, Boolean(request.headers().authorization)]);
            return route.fulfill({ json: { environment: 'production', authMode: 'firebase' } });
        }
        if (url.pathname === '/api/v2/searchDeck' || url.pathname === '/api/v2/getDeckCards') {
            const { authorization = null, 'x-firebase-appcheck': proof = null } = request.headers();
            protectedReads.push([request.method(), url.pathname + url.search, proof, authorization]);
            if (proof !== 'synthetic-app-token') return route.fulfill({ status: 401, json: { code: 'APP_CHECK_REQUIRED' } });
            return route.fulfill({ json: url.pathname.endsWith('/searchDeck')
                ? { success: true, deckName: '합성 덱', detailUrl }
                : { success: true, cards: [{ name: card.name }] } });
        }
        if (url.pathname === '/api/v2/catalog/registration' && request.method() === 'POST') {
            return route.fulfill({ json: { matches: [[card.name, card.cid]], cards: [card] } });
        }
        if (['fetch', 'xhr'].includes(request.resourceType())) unexpectedRequests.push(request.method() + ' ' + url.pathname);
        return route.abort();
    });
    await page.goto(origin + '/#add');
    // 운영 HTML과 실제 등록·요청 코드를 연결하고 시작 시 자동 로그인은 실행하지 않는다.
    for (const file of ['auth-session.js', 'overlays.js', 'help-button.js', 'script.js', 'backend/inventory-state.js', 'backend/supabase.js', 'registration-lookup.js']) {
        await page.addScriptTag({ content: readPublic(file) });
    }
    await page.evaluate(() => {
        UIStore.mode = 'add';
        document.getElementById('app-page-manage').inert = false;
        document.getElementById('general-mode-wrapper').inert = false;
        window.deckLoginPrompts = 0;
        window.toggleAuthModal = () => { window.deckLoginPrompts++; };
    });
    assert.equal(await page.evaluate(() => typeof firebase), 'undefined');
    const addSection = page.locator('#general-mode-wrapper .desktop-cards-wrapper');
    await addSection.getByRole('button', { name: '덱코드' }).click();
    const deckPane = addSection.locator('[data-registration-pane="deck"]');
    await deckPane.getByRole('searchbox', { name: '뉴런 덱 코드' }).fill('TEST01');
    const [searchResponse] = await Promise.all([
        page.waitForResponse(origin + '/api/v2/searchDeck?deckCode=TEST01&locale=ko', { timeout: 5000 }),
        deckPane.getByRole('button', { name: '덱코드 조회 실행' }).click(),
    ]);
    assert.equal(searchResponse.status(), 200, '첫 덱코드 요청에 App Check가 필요합니다.');
    await deckPane.getByRole('status').getByText('합성 덱', { exact: true }).waitFor({ timeout: 5000 });
    await deckPane.getByRole('button', { name: '추가', exact: true }).click();
    await deckPane.waitFor({ state: 'detached', timeout: 5000 });
    const draftName = addSection.locator('#desktop-cards-list-general [data-field="name"]');
    assert.equal(await draftName.count(), 1);
    assert.equal(await draftName.inputValue(), card.name);
    assert.equal(await page.locator('#auth-modal').isHidden(), true);
    assert.deepEqual(await page.evaluate(() => ({
        user: UserStore.user, prompts: window.deckLoginPrompts, sdk: window.syntheticAppCheckEvents,
    })), { user: null, prompts: 0, sdk: ['activate', 'getToken', 'getToken'] });
    assert.deepEqual(protectedReads, [
        ['GET', '/api/v2/searchDeck?deckCode=TEST01&locale=ko', 'synthetic-app-token', null],
        ['GET', '/api/v2/getDeckCards?' + new URLSearchParams({ url: detailUrl }), 'synthetic-app-token', null],
    ]);
    assert.deepEqual(environmentReads, [['GET', '', false]]);
    assert.deepEqual(unexpectedRequests, []);
    assert.deepEqual(errors, []);
});
