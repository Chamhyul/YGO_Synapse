'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isolatedBrowserTest } = require('./fixtures/browser-test.cjs');
const test = isolatedBrowserTest({ args: ['--no-sandbox', '--host-resolver-rules=MAP localhost host.docker.internal'] });
const live = process.env.MPA_PREVIEW === '5015';
const origin = live ? 'http://localhost:5015' : 'https://localhost';
const root = path.resolve('public');
const ready = page => page.waitForFunction(() => document.querySelector('#app-page-stack > .active') &&
    !document.documentElement.hasAttribute('data-instant') &&
    document.querySelector('#app-page-' + (location.pathname === '/' ? 'home' : location.pathname.slice(1)) + '.active'));
async function setup(browser, mobile = false, fallback = false) {
    const page = await browser.newPage({
        locale: 'ko-KR', viewport: { width: mobile ? 390 : 1380, height: 850 },
        isMobile: mobile, hasTouch: mobile,
        ...(mobile ? { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1' } : {})
    });
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(disable => {
        if (disable) delete window.CSSViewTransitionRule;
        window.documentId = performance.timeOrigin;
        window.transitions = [];
        window.firstVisible = null;
        addEventListener('transitionrun', event => {
            if (event.propertyName !== 'grid-template-rows' || !event.target.matches('.content-section.active')) return;
            const motion = event.target.getAnimations().find(a => a.transitionProperty === event.propertyName);
            if (motion) window.transitions.push(motion.effect.getTiming().duration);
        });
        addEventListener('pagereveal', event => {
            event.viewTransition?.ready.then(() => {
                window.transitions = document.getAnimations().filter(a => a.animationName === 'page-unfold')
                    .map(a => a.effect.getTiming().duration);
            }).catch(() => {});
        });
        function frame() {
            if (!document.body || getComputedStyle(document.body).opacity === '0') return requestAnimationFrame(frame);
            const html = document.documentElement;
            window.firstVisible = [document.querySelector('.content-section.active')?.id, html.lang,
                html.dataset.region, html.classList.contains('dark-mode')];
        }
        requestAnimationFrame(frame);
    }, fallback);
    if (live) {
        // Playwright 라우팅은 HTTP 캐시를 끄므로 실제 문서 이동은 브라우저에 맡긴다.
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Network.enable');
        await cdp.send('Network.setBlockedURLs', { urls: ['https://*', '*/__/*'] });
        await page.addInitScript(() => {
            const original = window.fetch;
            window.fetch = (input, options) => {
                const request = new Request(input, options);
                if (new URL(request.url).origin !== location.origin || request.method !== 'GET'
                    || request.headers.has('Authorization')) return Promise.reject(new Error('검증 범위 외 요청'));
                return original(input, options);
            };
        });
        return { page, errors };
    }
    await page.route('**/*', route => {
        const req = route.request(), url = new URL(req.url());
        if (url.origin !== origin || req.method() !== 'GET' || req.headers().authorization) return route.abort();
        if (url.pathname === '/api/v2/environment') return route.fulfill({ json: { authMode: 'demo' } });
        const file = path.join(root, /^\/(?:demo\/)?(?:demo|inventory|search|manage|settings)?$/.test(url.pathname)
            ? 'index.html' : url.pathname);
        if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.abort();
        return route.fulfill({ path: file });
    });
    return { page, errors };
}

test('모바일 전역 검색은 키보드가 늦게 내려가도 하단 메뉴를 움직이지 않는다', async browser => {
    const { page, errors } = await setup(browser, true);
    await page.goto(origin);
    await ready(page);
    const nav = page.locator('.app-navi--mobile');
    const top = () => nav.evaluate(node => node.getBoundingClientRect().top);
    const initialTop = await top();
    const resize = height => page.evaluate(value => {
        Object.defineProperty(visualViewport, 'height', { configurable: true, value });
        visualViewport.dispatchEvent(new Event('resize'));
    }, height);
    await page.evaluate(() => {
        const dock = document.querySelector('.app-mobile-dock');
        window.dockMotion = [];
        dock.addEventListener('transitionrun', event => {
            if (event.target === dock && ['opacity', 'transform'].includes(event.propertyName))
                window.dockMotion.push(event.propertyName);
        });
    });
    await page.locator('[data-mode=search]').tap();
    await page.waitForFunction(() => getComputedStyle(document.getElementById('mobile-search-overlay')).opacity === '1');
    assert.ok(await nav.evaluate(node => node.inert));
    assert.equal(await top(), initialTop);
    assert.ok(await page.evaluate(() => document.elementFromPoint(innerWidth / 2, innerHeight - 10)
        .closest('#mobile-search-overlay') !== null));
    await resize(400);
    await page.waitForFunction(() => Math.abs(document.getElementById('mobile-search-overlay').getBoundingClientRect().height - 400) < 1);
    assert.equal(await top(), initialTop);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('mobile-search-overlay').hidden);
    assert.ok(await page.locator('[data-mode=search]').evaluate(node => node === document.activeElement));
    await resize(500);
    assert.equal(await top(), initialTop);
    assert.ok(await nav.evaluate(node => !node.inert));
    assert.equal(await page.locator('html.nav-hidden').count(), 0);
    await resize(850);
    assert.deepEqual(await page.evaluate(() => window.dockMotion), []);
    // 다른 입력란으로 키보드가 바로 넘어가면 기존 하단 메뉴 전환을 적용한다.
    await page.locator('[data-mode=search]').tap();
    await page.waitForSelector('#mobile-search-overlay.active');
    await resize(400);
    await page.locator('#mobile-search-overlay .mobile-search__back').tap();
    await page.waitForFunction(() => document.getElementById('mobile-search-overlay').hidden);
    assert.deepEqual(await page.evaluate(() => window.dockMotion), []);
    await page.evaluate(() => document.body.appendChild(document.createElement('input')).focus());
    await page.waitForFunction(() => document.querySelector('.app-navi--mobile').getBoundingClientRect().top > innerHeight);
    assert.ok(await page.evaluate(() => window.dockMotion.includes('transform')));
    assert.deepEqual(errors, []);
});

for (const mobile of [false, true]) test('같은 문서에서 메뉴 이동과 탭 기록 ' + (mobile ? '모바일' : 'PC'), async browser => {
    const { page, errors } = await setup(browser, mobile);
    await page.goto(origin);
    await ready(page);
    const id = () => page.evaluate(() => window.documentId);
    const home = await id();
    if (mobile) {
        await page.locator('[data-mode=search]').click();
        await page.waitForSelector('#mobile-search-overlay.active');
        await page.goBack();
        await page.waitForSelector('#mobile-search-overlay', { state: 'hidden' });
        assert.equal(await id(), home);
    }
    await page.locator('.app-navi-item[data-page=manage]:visible').click();
    await page.waitForURL('**/manage?tab=add');
    await ready(page);
    const manage = await id();
    assert.equal(home, manage);
    await page.waitForFunction(() => window.transitions.includes(400));
    await page.locator('label[for=tab-mode-move]').click();
    assert.equal(page.url(), origin + '/manage?tab=move');
    await page.goBack();
    assert.equal(await page.evaluate(() => UIStore.mode), 'add');
    await page.goForward();
    assert.equal(await page.evaluate(() => UIStore.mode), 'move');
    assert.equal(await id(), manage);
    await page.locator('.app-navi-item[data-page=inventory]:visible').click();
    await page.waitForURL('**/inventory?view=dashboard');
    await ready(page);
    assert.equal(await id(), manage);
    assert.equal(await page.locator('.app-navi-item[data-page=manage]:visible').getAttribute('href'), '/manage?tab=move');
    await page.locator('label[for=inv-mode-list]').click();
    assert.equal(page.url(), origin + '/inventory?view=list');
    await page.goBack();
    assert.equal(await page.evaluate(() => UIStore.inventoryMode), 'dashboard');
    assert.deepEqual(errors, []);
});

test('초기 사전 재사용과 화면 도구 사전 다운로드, 첫 방문에만 등록 행 생성', async browser => {
    const { page, errors } = await setup(browser);
    const requests = [];
    page.on('request', request => {
        const path = new URL(request.url()).pathname;
        if (path.includes('/i18n/messages/')) requests.push(path);
    });
    await page.goto(origin + '/?region=ae');
    await ready(page);
    const expected = ['en/common', 'en/faq', 'en/home', 'en/interface', 'ko/common', 'ko/home']
        .map(name => '/i18n/messages/' + name + '.json');
    const preload = await page.locator('link[rel=preload][as=fetch]').evaluateAll(links =>
        links.map(link => new URL(link.href).pathname).sort());
    assert.deepEqual(requests.sort(), preload);
    if (live) assert.ok(preload.every(path => path.startsWith('/_page/')));
    assert.deepEqual(preload.map(path => path.replace(/^\/_page\/[a-f0-9]{24}\//, '/')).sort(), expected);
    const rows = page.locator('#desktop-cards-list-general .desktop-info-card[data-index]');
    assert.equal(await rows.count(), 0);
    assert.equal(await page.locator('#app-page-manage > .page-transition-inner')
        .evaluate(node => getComputedStyle(node).display), 'none');
    const menu = page.locator('.app-navi-item--sidebar[data-page=manage]');
    await menu.hover();
    await menu.dispatchEvent('pointerdown');
    assert.equal(await page.locator('link[rel=prefetch]').count(), 0);
    await menu.click();
    await page.waitForURL('**/manage?tab=add&region=ae');
    await ready(page);
    assert.equal(await rows.count(), 1);
    assert.ok(await rows.locator('input[data-field=name]').isVisible());
    await page.locator('label[for=tab-mode-move]').click();
    await page.locator('label[for=tab-mode-add]').click();
    assert.equal(await rows.count(), 1);
    assert.deepEqual(errors, []);
});

for (const mobile of [false, true]) test('데모 메뉴·방문 기록은 체험 데이터를 유지한다 ' + (mobile ? '모바일' : '데스크톱'), async browser => {
    const { page, errors } = await setup(browser, mobile);
    await page.goto(origin + '/demo');
    await page.waitForFunction(() => window.AppBackend?.inventoryState.phase === 'ready' &&
        !document.documentElement.hasAttribute('data-instant'));
    const id = await page.evaluate(() => window.documentId);
    assert.deepEqual(await page.evaluate(() => [
        PageRoutes.href('#search?m=1&key=test'), PageRoutes.href('#location/abc'),
        !!document.querySelector('script[src*="registration-lookup"]'),
    ]), ['/demo/search?q=test&mode=name', '/demo/manage?tab=location#location/abc', false]);
    const nav = mode => page.locator((mobile ? '.app-navi--mobile' : '.app-sidebar') + ' [data-page="' + mode + '"]');
    await nav('manage').click();
    await page.waitForSelector('#app-page-manage.active');
    assert.equal(page.url(), origin + '/demo/manage?tab=add');
    const snapshot = () => page.evaluate(() => [window.documentId, AppBackend.getLocationRows(), AppBackend.getInventoryLocations()]);
    await page.evaluate(async () => {
        const row = AppBackend.getLocationRows()[0].slice(0, 7);
        row[3] = 2;
        row[4] = '추가 보관함';
        await AppBackend.request('addCards', {}, { rows: [row] });
        AppBackend.refreshInventory();
    });
    const saved = await snapshot();
    assert.equal(saved[0], id);
    assert.equal(saved[1].reduce((n, row) => n + row[3], 0), 23);
    assert.equal(saved[2].at(-1).name, '추가 보관함');
    await nav('inventory').click();
    await page.waitForSelector('#app-page-inventory.active');
    assert.equal(page.url(), origin + '/demo/inventory?view=dashboard');
    assert.deepEqual(await snapshot(), saved);
    await page.goBack();
    await page.waitForSelector('#app-page-manage.active');
    assert.deepEqual(await snapshot(), saved);
    await page.goForward();
    await page.waitForSelector('#app-page-inventory.active');
    assert.deepEqual(await snapshot(), saved);
    await nav('home').click();
    await page.waitForSelector('#app-page-home.active');
    assert.equal(page.url(), origin + '/demo');
    assert.deepEqual(await snapshot(), saved);
    assert.deepEqual(errors, []);
});

test('메뉴 문서는 요청하지 않고 첫 표시 후 화면 도구만 탭당 한 번 받는다', async browser => {
    const { page, errors } = await setup(browser, true);
    const documents = [], scripts = [];
    page.on('request', request => {
        const path = new URL(request.url()).pathname;
        if (request.resourceType() === 'document' || request.headers()['sec-purpose'] === 'prefetch') documents.push(path);
        if (request.resourceType() === 'fetch' && path.endsWith('.js')) scripts.push(path.split('/').pop());
    });
    await page.addInitScript(() => {
        const original = window.fetch;
        window.warmRequests = [];
        window.fetch = (url, options) => {
            if (options?.priority === 'low' && String(url).includes('.js')) {
                window.warmRequests.push(document.documentElement.hasAttribute('data-instant'));
            }
            return original(url, options);
        };
    });
    await page.goto(origin);
    await ready(page);
    await page.waitForFunction(() => sessionStorage.getItem('synapse.tab.pageScripts'));
    assert.deepEqual(await page.evaluate(() => window.warmRequests), Array(6).fill(false));
    assert.deepEqual(scripts.sort(), ['data-transfer.js', 'import-attempt.js', 'management-locations.js',
        'photo-card-ocr.js', 'registration-lookup.js', 'spreadsheet-loader.js']);
    assert.equal(await page.evaluate(() => !!(window.PhotoCardOCR || window.ManagementLocations || window.AppDataTransfer)), false);
    for (const mode of ['manage', 'inventory', 'settings']) {
        await page.locator('.app-navi-item--mobile[data-page=' + mode + ']').dispatchEvent('pointerover');
    }
    assert.deepEqual(documents, ['/']);
    await page.locator('.app-navi-item--mobile[data-page=manage]').tap();
    await page.waitForURL('**/manage?tab=add');
    await ready(page);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.deepEqual(await page.evaluate(() => window.warmRequests), Array(6).fill(false));
    assert.deepEqual(documents, ['/']);
    assert.equal(scripts.length, 6);
    assert.deepEqual(errors, []);
});

if (live) test('실제 워커는 내부 문서만 재사용하고 새로고침·직접 진입·캐시 유실을 처리한다', async browser => {
    const { page, errors } = await setup(browser);
    const first = await page.goto(origin);
    assert.equal(first.fromServiceWorker(), false);
    await ready(page);
    // CacheStorage는 비동기이므로 응답을 실제로 읽은 뒤 저장 시각을 비교한다.
    const waitForUpdate = (previous = 0) => page.evaluate(async stamp => {
        const deadline = performance.now() + 5000;
        while (performance.now() < deadline) {
            const response = await caches.match('/index.html');
            const saved = Number(response?.headers.get('X-Synapse-Saved'));
            if (saved > stamp) return saved;
            await new Promise(requestAnimationFrame);
        }
        throw new Error('공통 문서 캐시 갱신 시간 초과');
    }, previous);
    await waitForUpdate();
    const visit = async mode => {
        const response = page.waitForResponse(r => r.request().isNavigationRequest());
        // 메뉴는 현재 문서를 쓰므로 별도 문서 이동을 명시적으로 발생시킨다.
        const link = page.locator('.app-navi-item--sidebar[data-mode=' + mode + ']');
        await link.evaluate(a => a.removeAttribute('data-page'));
        await link.click();
        const document = await response;
        await ready(page);
        return document.headers()['x-synapse-build'];
    };
    assert.ok(await visit('manage'));
    assert.equal(await page.locator('#app-page-manage.active').count(), 1);
    const beforeReload = await waitForUpdate();
    const reload = await page.reload();
    assert.equal(reload.fromServiceWorker(), false);
    await ready(page);
    const beforeDirect = await waitForUpdate(beforeReload);
    const direct = await page.goto(origin + '/settings?region=ae');
    assert.equal(direct.fromServiceWorker(), false);
    await ready(page);
    assert.equal(await page.locator('html').getAttribute('lang'), 'en');
    // 빌드가 고정되지 않은 로컬 미리보기는 주소창 진입 시에도 공통 문서를 교체한다.
    if (await page.locator('html[data-page-build=local]').count()) await waitForUpdate(beforeDirect);
    const keys = await page.evaluate(async () => {
        const cache = await caches.open('synapse-page-shell-v1');
        return (await cache.keys()).map(key => key.url);
    });
    assert.deepEqual(keys, [origin + '/index.html']);
    await page.evaluate(() => caches.delete('synapse-page-shell-v1'));
    assert.equal(await visit('inventory'), undefined);
    await waitForUpdate();
    assert.deepEqual(errors, []);
});

test('비활성 홈 FAQ는 문서 내 복귀할 때 현재 지역으로 준비한다', async browser => {
    const { page, errors } = await setup(browser);
    await page.goto(origin + '/manage?tab=add&region=ae');
    await ready(page);
    const faq = page.locator('#home-faq-section .home-resources__language');
    assert.equal(await faq.evaluate(node => node.classList.contains('home-resources__language--live')), false);
    await page.locator('#desktop-cards-list-general input[data-field=name]').first().fill('MPA');
    const id = await page.evaluate(() => window.documentId);
    await page.locator('.app-navi-item--sidebar[data-page=home]').click();
    await page.waitForSelector('#app-page-home.active');
    assert.equal(await page.evaluate(() => window.documentId), id);
    assert.equal(await faq.getAttribute('lang'), 'en');
    assert.deepEqual(errors, []);
});

test('목적 화면의 도구만 준비하고 문서 내 탭 복귀에서 중복 실행하지 않는다', async browser => {
    const { page, errors } = await setup(browser);
    const tools = () => page.evaluate(() => [
        !!window.RegistrationLookup, !!window.PhotoCardOCR, !!window.ManagementLocations,
        !!window.AppDataTransfer, !!window.YgoImportAttempt, !!window.AppSpreadsheet
    ]);
    for (const [url, expected] of [
        ['/', [false, false, false, false, false, false]],
        ['/inventory', [false, false, true, false, false, false]],
        ['/settings', [false, false, false, true, true, true]],
        ['/manage?tab=add', [true, true, true, false, false, false]]
    ]) {
        await page.goto(origin + url);
        await ready(page);
        assert.deepEqual(await tools(), expected, url);
    }
    const input = page.locator('#desktop-cards-list-general input[data-field=name]').first();
    await input.fill('MPA');
    await page.locator('.app-navi-item--sidebar[data-page=settings]').click();
    await page.waitForSelector('#app-page-settings.active');
    assert.deepEqual(await tools(), Array(6).fill(true));
    await page.goBack();
    await page.waitForSelector('#app-page-manage.active');
    assert.equal(await input.inputValue(), 'MPA');
    assert.equal(await page.locator('script[src*="registration-lookup.js"]').count(), 1);
    assert.deepEqual(errors, []);
});

test('첫 화면에서 실패한 등록 도구만 재시도한다', async browser => {
    const { page, errors } = await setup(browser);
    const requests = [];
    page.on('request', req => {
        const name = new URL(req.url()).pathname.split('/').pop();
        if (['registration-lookup.js', 'photo-card-ocr.js'].includes(name)) requests.push(name);
    });
    await page.route('**/registration-lookup.js*', route => route.abort(), { times: 1 });
    await page.goto(origin + '/manage?tab=add');
    await ready(page);
    assert.deepEqual(requests.sort(), ['photo-card-ocr.js', 'registration-lookup.js', 'registration-lookup.js']);
    assert.equal(await page.evaluate(() => typeof window.RegistrationLookup?.openInline), 'function');
    assert.deepEqual(errors, []);
});

test('직접 진입, 기존 북마크, 새로고침, 지역 우선순위', async browser => {
    const { page, errors } = await setup(browser);
    await page.addInitScript(() => {
        localStorage.setItem('yugioh_theme_mode', 'dark');
        localStorage.setItem('yugioh_region_setting', 'ja');
    });
    for (const [region, language] of Object.entries({ ko:'ko', ja:'ja', ae:'en', en:'en', cn:'zh-Hans',
        de:'de', es:'es', fr:'fr', it:'it', pt:'pt' })) {
        await page.goto(origin + '/?region=' + region + '#inventory/list');
        await ready(page);
        assert.equal(page.url(), origin + '/inventory?view=list&region=' + region);
        assert.deepEqual(await page.evaluate(() => window.firstVisible), ['app-page-inventory', language, region, true]);
        assert.equal(await page.evaluate(() => localStorage.getItem('yugioh_region_setting')), 'ja');
        assert.deepEqual(await page.evaluate(() => window.transitions), []);
    }
    await page.goto(origin + '/#manage/discard');
    await ready(page);
    assert.equal(page.url(), origin + '/manage?tab=discard');
    await page.reload();
    await ready(page);
    assert.deepEqual(await page.evaluate(() => window.firstVisible), ['app-page-manage', 'ja', 'ja', true]);
    assert.deepEqual(await page.evaluate(() => window.transitions), []);
    assert.deepEqual(errors, []);
});

test('검색 주소 호환과 단일 카드 300ms', async browser => {
    const { page, errors } = await setup(browser);
    await page.goto(origin + '/?region=ae');
    await ready(page);
    assert.deepEqual(await page.evaluate(() => [
        PageRoutes.href('#search?m=2&key=A%2BB'), PageRoutes.href('#search?cid=4007&code=TEST-001'),
        PageRoutes.href('#search?photo=1'), PageRoutes.href('#location/abc')
    ]), ['/search?q=A%2BB&mode=number&region=ae', '/search?cid=4007&number=TEST-001&region=ae',
        '/search?photo=1&region=ae', '/manage?tab=location&region=ae#location/abc']);
    const id = await page.evaluate(() => window.documentId);
    await page.evaluate(() => renderTargetByCid('4007'));
    await page.waitForURL('**/search?cid=4007&region=ae');
    await ready(page);
    await page.waitForFunction(() => window.transitions.includes(300));
    assert.equal(await page.evaluate(() => window.documentId), id);
    await page.goBack();
    await ready(page);
    assert.equal(page.url(), origin + '/?region=ae');
    assert.deepEqual(errors, []);
});

for (const fallback of [false, true]) test('관리 입력 보존 및 문서 전환 지원 ' + !fallback, async browser => {
    const { page, errors } = await setup(browser, false, fallback);
    await page.goto(origin + '/manage?tab=add');
    await ready(page);
    const id = await page.evaluate(() => window.documentId);
    const input = page.locator('#desktop-cards-list-general input[data-field=name]').first();
    if (!fallback) await input.fill('MPA');
    const settings = page.locator('.app-navi-item--sidebar[data-page=settings]');
    await settings.hover();
    assert.equal(await page.locator('link[rel=prefetch]').count(), 0);
    await settings.click();
    await page.waitForSelector('#app-page-settings.active');
    assert.equal(await page.evaluate(() => window.documentId), id);
    await page.goBack();
    await page.waitForSelector('#app-page-manage.active');
    if (!fallback) assert.equal(await input.inputValue(), 'MPA');
    assert.deepEqual(errors, []);
});

test('약관 해시와 새 탭, 동작 줄이기', async browser => {
    const { page, errors } = await setup(browser);
    await page.goto(origin + '/settings#terms');
    await ready(page);
    await page.waitForSelector('#terms-modal:not([hidden])');
    await page.locator('#terms-modal .modal-close').first().click();
    await page.waitForURL(origin + '/settings');
    const link = page.locator('.app-navi-item--sidebar[data-page=inventory]');
    // 새 탭은 원래 탭의 요청 가로채기를 상속하지 않아 로컬 서버에서만 검증한다.
    if (live) {
        const [tab] = await Promise.all([page.context().waitForEvent('page'), link.click({ modifiers: ['Control'] })]);
        await tab.waitForURL(origin + '/inventory?view=dashboard');
        assert.equal(tab.url(), origin + '/inventory?view=dashboard');
        assert.equal(page.url(), origin + '/settings');
        await tab.close();
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await link.click();
    await page.waitForURL('**/inventory?view=dashboard');
    await ready(page);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.deepEqual(await page.evaluate(() => window.transitions), []);
    assert.deepEqual(errors, []);
});

// 같은 문서의 실제 CSS 전환을 첫 프레임에서 멈춘 뒤, 동일한 시각의 배치와 색상을 비교한다.
for (const mobile of [false, true]) test('본문 접힘과 펼침, 로고, 검색창, 메뉴와 첫 등록 행 ' + (mobile ? '모바일' : 'PC'), async browser => {
    const { page, errors } = await setup(browser, mobile);
    await page.addInitScript(() => {
        window.rowMotion = false;
        window.maxScroll = 0;
        addEventListener('scroll', () => { window.maxScroll = Math.max(window.maxScroll, scrollY); });
        const animate = Element.prototype.animate;
        Element.prototype.animate = function (...args) {
            if (this.matches('.desktop-info-card, .mobile-info-card')) window.rowMotion = true;
            return animate.apply(this, args);
        };
        addEventListener('transitionrun', event => {
            if (event.propertyName !== 'grid-template-rows' || !event.target.matches('.content-section.active')) return;
            window.motion = document.getAnimations().filter(a => a.transitionProperty);
            window.motion.forEach(a => a.pause());
        });
    });
    await page.goto(origin);
    await ready(page);
    const id = await page.evaluate(() => window.documentId);
    await page.evaluate(() => document.fonts.ready);
    let firstManage = true;
    for (const name of ['manage', 'home', 'manage', 'inventory', 'settings', 'home']) {
        await page.locator('.app-navi-item[data-page=' + name + ']:visible').click();
        await page.waitForFunction(mode => window.motion && document.querySelector('#app-page-' + mode + '.active'), name);
        assert.equal(await page.evaluate(() => window.documentId), id);
        const samples = await page.evaluate(async () => {
            const animations = window.motion;
            const pages = animations.filter(a => a.transitionProperty === 'grid-template-rows' &&
                a.effect.target.matches('.content-section'));
            const next = document.querySelector('.content-section.active');
            const old = pages.find(a => a.effect.target !== next)?.effect.target;
            const nav = [...document.querySelectorAll('.app-navi-item.active')].find(e => e.offsetWidth);
            const rect = selector => document.querySelector(selector).getBoundingClientRect();
            const opacity = selector => Number(getComputedStyle(document.querySelector(selector)).opacity);
            const frames = [];
            for (const ms of [0, 100, 140, 200, 300, 390]) {
                animations.forEach(a => { a.currentTime = ms; });
                await new Promise(requestAnimationFrame);
                const outgoing = old.getBoundingClientRect(), incoming = next.getBoundingClientRect();
                const input = rect('#card-search'), button = rect('#search-btn');
                frames.push({
                    oldHeight: outgoing.height, height: incoming.height, seam: outgoing.top - incoming.bottom,
                    oldOpacity: Number(getComputedStyle(old).opacity), opacity: Number(getComputedStyle(next).opacity),
                    top: input.top, width: input.width, sizes: [input.height, button.width, button.height],
                    contentTop: next.querySelector('.page-transition-inner').getBoundingClientRect().top,
                    help: opacity('.search-header-row'), logo: opacity('#app-search-masthead'),
                    gap: incoming.top - input.bottom, color: getComputedStyle(nav).color,
                    panel: rect('#general-mode-wrapper').height, dock: rect('.app-mobile-dock').top,
                    footer: rect('#main-footer').top - outgoing.bottom
                });
            }
            const durations = pages.map(a => a.effect.getTiming().duration);
            animations.forEach(a => a.finish());
            window.motion = null;
            return { frames, durations, from: old.id };
        });
        assert.deepEqual(samples.durations, [400, 400]);
        const { frames, from } = samples;
        const [start, middle, half, colored, afterHelp, last] = frames;
        // 관리·보유·설정은 접힌 상태에도 본문 위쪽 여백이 남는다.
        assert.equal(start.height, name === 'home' ? 0 : 10);
        assert.equal(start.opacity, 0);
        assert.ok(Math.abs(half.opacity - 0.5) < 0.01);
        for (const [i, frame] of frames.entries()) {
            assert.ok(Math.abs(frame.seam - start.seam) < 1 && frame.footer >= -1, JSON.stringify(frame));
            assert.ok(Math.abs(frame.contentTop - last.contentTop) < 1, JSON.stringify(frames.map(f => f.contentTop)));
            if (mobile) assert.equal(frame.dock, start.dock);
            if (i) {
                assert.ok(frame.height >= frames[i-1].height && frame.oldHeight <= frames[i-1].oldHeight);
                assert.ok(frame.opacity > frames[i-1].opacity && frame.oldOpacity < frames[i-1].oldOpacity);
            }
        }
        assert.notEqual(start.color, middle.color);
        assert.notEqual(middle.color, colored.color);
        assert.equal(colored.color, last.color);
        if (from === 'app-page-home' || name === 'home') {
            const leavingHome = name !== 'home';
            if (mobile) {
                for (const f of frames) assert.ok(Math.abs(f.logo - (leavingHome ? f.oldOpacity : f.opacity)) < 0.01);
            } else {
                const direction = leavingHome ? -1 : 1;
                for (const key of ['width', 'top']) {
                    assert.ok(direction * (middle[key] - start[key]) > 0);
                    assert.ok(direction * (last[key] - middle[key]) > 0);
                }
                for (const f of frames) {
                    assert.deepEqual(f.sizes, start.sizes);
                    assert.ok(f.gap >= -1);
                }
                assert.equal(start.help, leavingHome ? 1 : 0);
                assert.ok(middle.help > 0 && middle.help < 1);
                assert.equal(afterHelp.help, 1 - start.help);
            }
        }
        if (name === 'manage' && firstManage) {
            assert.ok(start.panel < middle.panel && middle.panel < last.panel);
            firstManage = false;
        }
        assert.deepEqual(await page.evaluate(() => [window.rowMotion, window.maxScroll]), [false, 0]);
    }
    await page.goto(origin + '/manage?tab=add');
    for (const reload of [false, true]) {
        if (reload) await page.reload();
        await ready(page);
        assert.deepEqual(await page.evaluate(() => [window.rowMotion, window.maxScroll, window.transitions]), [false, 0, []]);
    }
    assert.deepEqual(errors, []);
});

test('메뉴에서 복귀한 검색 상세와 목록의 전환 및 뒤로 가기 링크', async browser => {
    const { page, errors } = await setup(browser);
    const finishExit = () => page.evaluate(async () => {
        await Promise.all(document.getAnimations().filter(a => a.transitionProperty === 'grid-template-rows')
            .map(a => a.finished));
        window.transitions = [];
    });
    const list = origin + '/search?q=test&mode=name';
    await page.goto(list);
    await ready(page);
    await page.waitForFunction(() => lastSearchState?.type === 'broad');
    await page.evaluate(() => openCatalogCard({ cid: '4007', name: '푸른 눈의 백룡' }, lastSearchState));
    await page.waitForURL('**/search?cid=4007');
    await page.waitForSelector('#result-area:not(.is-transitioning) .search-results__back');
    await page.locator('.app-navi-item--sidebar[data-page=home]').click();
    await page.waitForURL(origin + '/');
    await ready(page);
    await finishExit();
    await page.goBack();
    await ready(page);
    const back = page.locator('#result-area:not(.is-transitioning) .search-results__back');
    await back.waitFor();
    assert.equal(await back.evaluate(a => a.href), list);
    await page.waitForFunction(() => window.transitions.includes(300));
    await back.click();
    await page.waitForURL(list);
    await page.waitForSelector('#result-area[data-transition=back]:not(.is-transitioning)');
    await page.goForward();
    await page.waitForSelector('#result-area[data-transition=forward]:not(.is-transitioning)');
    await page.goBack();
    await page.waitForSelector('#result-area[data-transition=back]:not(.is-transitioning)');
    await page.locator('.app-navi-item--sidebar[data-page=settings]').click();
    await page.waitForURL(origin + '/settings');
    await ready(page);
    await finishExit();
    await page.goBack();
    await ready(page);
    assert.equal(page.url(), list);
    await page.waitForFunction(() => window.transitions.includes(400));
    assert.deepEqual(errors, []);
});
