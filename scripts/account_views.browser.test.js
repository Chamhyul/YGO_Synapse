'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isolatedBrowserTest } = require('./fixtures/browser-test.cjs');
const { bootstrap } = require('./fixtures/supabase-login.cjs');
const test = isolatedBrowserTest({ args: ['--no-sandbox'] });
const origin = 'https://localhost';
const root = path.resolve('public');

function initialView(uid) {
    const data = bootstrap(uid);
    const name = uid + '-BOX';
    data.profile.nickname = uid + '-NICK';
    data.preferences.onboarding = { home: true, manage: true, add: true, move: true, discard: true, location: true, inventory: true, settings: true };
    const items = Array.from({ length: 65 }, (_, i) => ({
        id: String(i), name: uid + '-CARD-' + i, number: 'T-' + i,
        quantity: uid === 'ALPHA' ? '3' : '1', locationId: '1', locationName: name
    }));
    return { ...data, version: 1, rulesVersion: 1, complete: true, locale: 'ko',
        inventoryState: 'active', hasProfile: true, itemCount: items.length, items, locations: [{ id: '1', name }],
        summary: { quantity: String(items.length * Number(items[0].quantity)), entries: items.length, printings: 0 },
        catalog: { cards: [], printings: [], sources: [], localizations: [], rarities: [], numbers: [] } };
}

async function setup(browser, mobile, server = {}) {
    const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: mobile ? 390 : 1380, height: 850 },
        isMobile: mobile, hasTouch: mobile, ...(mobile ? { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1' } : {}) });
    page.setDefaultTimeout(6500);
    const errors = [], requests = [];
    const nextAccount = Promise.withResolvers(), nickname = Promise.withResolvers();
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => {
        let notify;
        const auth = {
            onAuthStateChanged(fn) { notify = fn; window.changeAccount('ALPHA'); },
            async signOut() { await new Promise(resolve => { window.finishSignOut = resolve; }); window.changeAccount(null); localStorage.setItem('fixture-logout', '1'); }
        };
        // Firebase SDK가 다른 탭에 전달하는 로그아웃 콜백을 모사한다.
        addEventListener('storage', e => { if (e.key === 'fixture-logout') window.changeAccount(null); });
        window.changeAccount = uid => {
            auth.currentUser = uid ? { uid, providerData: [], getIdToken: async () => uid,
                getIdTokenResult: async () => ({ claims: {} }) } : null;
            notify(auth.currentUser);
        };
        const check = { activate() {}, getToken: async () => ({ token: 'fixture' }), setTokenAutoRefreshEnabled() {} };
        const app = { name: '[DEFAULT]', options: {} };
        window.firebase = { apps: [app], app: () => app, auth: () => auth, appCheck: () => check };
        firebase.appCheck.ReCaptchaEnterpriseProvider = class {};
    });
    await page.route('**/*', async route => {
        const req = route.request(), url = new URL(req.url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname.startsWith('/api/')) {
            const endpoint = url.pathname.slice('/api/v2/'.length);
            requests.push(endpoint);
            const uid = req.headers().authorization?.split(' ')[1];
            if (endpoint === 'environment') return route.fulfill({ json: { authMode: 'firebase', environment: 'test' } });
            if (endpoint === 'registration') {
                assert.equal(req.headers()['x-firebase-appcheck'], 'fixture');
                if (uid === 'BETA') await nextAccount.promise;
                const view = initialView(uid);
                if (server.revised && uid === 'ALPHA') {
                    await server.hold.promise;
                    view.profile.revision = '2';
                    view.items[0].quantity = '2';
                    view.summary.quantity = '194';
                }
                return route.fulfill({ json: { success: true, registered: true, initialView: view } });
            }
            if (endpoint === 'inventory/commands') {
                server.revised = true;
                return route.fulfill({ json: { success: true, requestId: req.postDataJSON().requestId, revision: '2',
                    changed: [{ ...initialView(uid).items[0], quantity: '2' }], deleted: [] } });
            }
            if (endpoint === 'profile') {
                await nickname.promise;
                return route.fulfill({ json: { profile: { nickname: 'ALPHA-LATE' } } });
            }
            if (endpoint === 'membership') return route.fulfill({ json: { membership: { status: 'none' } } });
            return route.fulfill({ status: 404, json: {} });
        }
        const file = path.join(root, url.pathname === '/' ? 'index.html' : url.pathname);
        if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.abort();
        return route.fulfill({ path: file });
    });
    await page.goto(origin);
    const ready = uid => page.waitForFunction(id => window.AppBackend?.inventoryState.uid === id &&
        AppBackend.inventoryState.phase === 'ready' && !AppBackend.restoringSession, uid);
    await ready('ALPHA');
    const visit = async mode => {
        await page.locator('.app-navi-item[data-page=' + mode + ']:visible').click();
        await page.waitForSelector('#app-page-' + mode + '.active');
    };
    return { page, errors, requests, nextAccount, nickname, ready, visit };
}

for (const mobile of [false, true]) test('세션별 화면 재사용과 계정 교체·로그아웃 격리 ' + (mobile ? '모바일' : 'PC'), async browser => {
    const server = { hold: Promise.withResolvers() };
    const { page, errors, requests, nextAccount, nickname, ready, visit } = await setup(browser, mobile, server);
    const rows = page.locator('#inventory-grid-body tr');
    await visit('manage');
    await page.locator('label[for=tab-mode-location]').click();
    await page.waitForFunction(() => document.getElementById('manage-location-list').textContent.includes('ALPHA-BOX'));
    await visit('inventory');
    await page.locator('label[for=inv-mode-list]').click();
    await rows.first().waitFor();
    await page.evaluate(() => {
        window.savedRows = inventoryGridState.filteredData;
        window.savedRow = document.querySelector('#inventory-grid-body tr');
        window.savedStat = document.querySelector('#inv-location-stats .stat-item');
    });
    await visit('settings');
    await visit('inventory');
    await rows.first().waitFor();
    assert.deepEqual(await page.evaluate(() => [savedRows === inventoryGridState.filteredData,
        savedRow === document.querySelector('#inventory-grid-body tr'), savedStat === document.querySelector('#inv-location-stats .stat-item'),
        savedRow.textContent.includes('ALPHA-BOX')]), [true, true, true, true]);
    assert.equal(requests.filter(x => ['registration', 'bootstrap'].includes(x)).length, 1);
    assert.equal(await page.evaluate(() => /ALPHA-(NICK|BOX|CARD)/.test(JSON.stringify([localStorage, sessionStorage, history.state]))), false);
    // 이전 세션의 새 보유 자료와 닉네임 응답이 모두 다음 로그인 뒤에 도착한다.
    server.revised = true;
    const refresh = page.waitForRequest(/\/api\/v2\/registration\?/);
    await page.evaluate(() => {
        const channel = new BroadcastChannel('synapse-inventory');
        channel.postMessage('changed');
        channel.close();
    });
    const lateRead = await refresh;
    const profile = page.waitForRequest('**/api/v2/profile');
    await page.evaluate(() => { window.pendingName = updateNickname('ALPHA-LATE'); });
    await profile;
    await page.evaluate(() => {
        inventoryGridState.filters[4] = new Set(['ALPHA-BOX']);
        openInventoryFilter(4, document.querySelector('.inventory-table th'));
        handleGridScroll({ target: { scrollHeight: 100, clientHeight: 100, scrollTop: 0 } });
        const input = getAccountCardElement('nickname-input');
        input.value = input.placeholder = 'ALPHA-EDIT';
        window.leaks = [];
        window.inspectOwner = previous => {
            const nodes = document.querySelectorAll('input,textarea,[data-account],#app-page-stack,body > .ui-overlay,[data-options]');
            return [...nodes].filter(n => [n.textContent, n.value, n.placeholder, ...Object.values(n.dataset)]
                .some(value => typeof value === 'string' && value.includes(previous + '-'))).map(n => n.id || n.className);
        };
        window.watchOwner = previous => {
            const sample = () => { leaks.push(...inspectOwner(previous)); window.frame = requestAnimationFrame(sample); };
            sample();
        };
        changeAccount('BETA');
        watchOwner('ALPHA');
    });
    await page.waitForFunction(() => AppBackend.restoringSession && !UserStore.user);
    assert.deepEqual(await page.evaluate(() => [inventoryGridState.allData.length, Object.keys(inventoryGridState.filters).length,
        document.querySelectorAll('#inventory-grid-body tr').length, leaks]), [0,0,0,[]]);
    nextAccount.resolve();
    await ready('BETA');
    server.hold.resolve();
    await (await lateRead.response()).finished();
    nickname.resolve();
    await page.evaluate(() => window.pendingName);
    await page.waitForTimeout(360);
    assert.deepEqual(await page.evaluate(() => [getAccountCardElement('nickname').textContent, document.getElementById('total-cards').textContent,
        inventoryGridState.displayLimit, leaks]), ['BETA-NICK', '65', 50, []]);
    assert.ok((await rows.first().textContent()).includes('BETA-BOX'));
    await page.evaluate(() => {
        cancelAnimationFrame(frame);
        window.out = AppBackend.signOut();
        watchOwner('BETA');
    });
    await page.waitForFunction(() => !!window.finishSignOut);
    assert.deepEqual(await page.evaluate(() => [UserStore.user, AppBackend.inventoryState.uid, leaks]), [null, null, []]);
    await page.evaluate(async () => { finishSignOut(); await window.out; });
    await visit('settings');
    await visit('inventory');
    assert.deepEqual(await page.evaluate(() => [cardCacheInstance.getInventory().length, leaks]), [0, []]);
    assert.deepEqual(errors, []);
});

test('다른 탭의 보유 변경은 재인증 조회로 반영하고 로그아웃 통지 시 즉시 비운다', async browser => {
    const context = await browser.newContext({ locale: 'ko-KR' });
    const server = { hold: Promise.withResolvers() };
    const writer = await setup(context, false, server);
    const reader = await setup(context, false, server);
    const { page, visit } = reader;
    await visit('inventory');
    await page.locator('label[for=inv-mode-list]').click();
    await page.locator('#inventory-grid-body tr').first().waitFor();
    await page.evaluate(() => {
        window.messages = [];
        window.observer = new BroadcastChannel('synapse-inventory');
        observer.onmessage = e => messages.push(e.data);
        window.savedRow = document.querySelector('#inventory-grid-body tr');
    });
    const refresh = page.waitForRequest(/\/api\/v2\/registration\?/);
    const status = await writer.page.evaluate(async () => {
        const result = await AppBackend.request('discardCards', {}, {
            discards: [{ qty: 1, selection: { itemId: '0', locationId: '1' } }]
        });
        AppBackend.refreshInventory();
        return result.operationResults[0].status;
    });
    assert.equal(status, 'success');
    await refresh;
    assert.deepEqual(await page.evaluate(() => [UserStore.inventorySyncStatus, savedRow.cells[3].textContent,
        document.getElementById('inv-total-cards').textContent, messages]), ['ready', '3', '195', ['changed']]);
    server.hold.resolve();
    await page.waitForFunction(() => document.getElementById('inv-total-cards').textContent === '194');
    assert.deepEqual(await page.evaluate(() => [savedRow === document.querySelector('#inventory-grid-body tr'),
        [...document.querySelectorAll('#inventory-grid-body tr')].filter(row => row.cells[3].textContent === '2').length]), [true, 1]);
    await writer.page.evaluate(() => { window.out = AppBackend.signOut(); });
    await writer.page.waitForFunction(() => !!window.finishSignOut);
    await writer.page.evaluate(async () => { finishSignOut(); await window.out; });
    await page.waitForFunction(() => !UserStore.user);
    assert.deepEqual(await page.evaluate(() => [AppBackend.inventoryState.uid, cardCacheInstance.getInventory().length,
        document.querySelectorAll('#inventory-grid-body tr').length, document.body.textContent.includes('ALPHA-')]), [null, 0, 0, false]);
    assert.deepEqual([...writer.errors, ...reader.errors], []);
});

test('화면 정리 중 오류가 있어도 Firebase 로그아웃을 실행한다', async browser => {
    const { page, errors } = await setup(browser, false);
    await page.evaluate(() => {
        const reset = window.resetAccountViews;
        window.resetAccountViews = () => {
            reset();
            throw Error('fixture-ui-error');
        };
        window.out = AppBackend.signOut().catch(e => e.message);
    });
    await page.waitForFunction(() => !!window.finishSignOut);
    await page.evaluate(() => finishSignOut());
    assert.equal(await page.evaluate(() => window.out), 'fixture-ui-error');
    assert.deepEqual(await page.evaluate(() => [firebase.auth().currentUser, UserStore.user, AppBackend.inventoryState.uid]), [null, null, null]);
    assert.deepEqual(errors, []);
});
