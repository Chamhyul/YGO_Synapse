'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isolatedBrowserTest } = require('./fixtures/browser-test.cjs');
const test = isolatedBrowserTest({ headless: true, args: ['--no-sandbox'] });
const root = path.resolve('public');

async function setup(browser, width, locale = 'ko-KR', demo = true) {
    const mobile = width < 600;
    const page = await browser.newPage({
        locale, viewport: { width, height: 860 }, reducedMotion: 'reduce',
        isMobile: mobile, hasTouch: mobile,
        ...(mobile ? { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1' } : {})
    });
    page.setDefaultTimeout(6000);
    const errors = [], requests = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        const file = path.join(root, ['/', '/demo'].includes(url.pathname) ? 'index.html' : url.pathname);
        if (url.origin !== 'https://localhost' || !file.startsWith(root + path.sep)
            || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.abort();
        if (url.pathname.startsWith('/i18n/messages/')) requests.push(url.pathname);
        return route.fulfill({ path: file });
    });
    await page.goto('https://localhost/' + (demo ? 'demo' : ''));
    await page.waitForFunction(() => window.YgoI18n?.t('nav.home'));
    if (demo) await page.waitForFunction(() => window.AppBackend?.inventoryState.phase === 'ready');
    await page.evaluate(() => document.querySelector('.onboarding-btn-skip')?.click());
    return { page, errors, requests };
}

for (const width of [390, 720, 1280]) {
    test('홈 언어 전환·선택 유지·헤더 ' + width, async browser => {
        const { page, errors, requests } = await setup(browser, width);
        assert.ok(requests.every(url => url.includes('/ko/')));
        const regionNames = () => page.locator('#region-dropdown [data-region="ae"], #region-dropdown [data-region="en"]').allTextContents();
        assert.deepEqual(await regionNames(), ['Asia', 'English']);
        await page.evaluate(() => {
            window.switchFaqTab('tips');
            window.firstTip = document.querySelector('[data-resource-panel="tips"] details');
            firstTip.open = true;
            document.getElementById('card-search').value = 'TEST-KR001';
        });
        await page.locator('#region-capsule').click();
        await page.locator('[data-region="en"][role="option"]').click();
        await page.waitForFunction(() => document.documentElement.lang === 'en');
        assert.equal(await page.locator('#auth-btn-text').textContent(), 'Account');
        assert.match(await page.locator('#auth-capsule-btn').getAttribute('aria-label'), /^My account/);
        assert.doesNotMatch(await page.locator('#app-page-home').textContent(), /[가-힣]/);
        assert.doesNotMatch(await page.locator('meta[name="description"]').getAttribute('content'), /<span/);
        assert.equal(await page.locator('#theme-toggle-btn').getAttribute('aria-label'), 'Switch to dark mode');
        await page.evaluate(() => applyTheme('dark'));
        assert.equal(await page.locator('#theme-toggle-btn').getAttribute('aria-label'), 'Switch to light mode');
        assert.equal(await page.locator('#noti-popup [data-notice-read-all]').textContent(), 'Mark all read');
        for (const id of ['notice-modal', 'notice-list-modal']) {
            const button = page.locator('#' + id + ' [data-notice-read-all]');
            assert.equal(await button.getAttribute('title'), 'Mark all read');
            assert.equal(await button.getAttribute('aria-label'), 'Mark all read');
        }
        assert.equal(await page.locator('#home-desktop-help span').textContent(), 'Tour');
        assert.equal(await page.locator('#home-summary-title').textContent(), 'Your collection');
        assert.equal(await page.locator('#card-search').inputValue(), 'TEST-KR001');
        assert.equal(await page.locator('[data-resource-panel="tips"] strong').textContent(), '59 × 86 mm');
        assert.equal(await page.locator('.home-resources__language a').count(), 4);
        const verifyGame = async expected => {
            for (const selector of ['[data-i18n="home.about"]', '[data-resource-panel="faq"] .ui-disclosure__body']) {
                const text = await page.locator(selector).first().textContent();
                assert.deepEqual(text.match(/OCG|TCG|\{game\}/g), [expected], text);
            }
        };
        await verifyGame('TCG');
        assert.deepEqual(await regionNames(), ['Asia', 'English']);
        const loaded = requests.length;
        await page.evaluate(() => selectRegion('ae'));
        await verifyGame('OCG');
        assert.equal(await page.locator('#region-text').textContent(), 'Asia');
        assert.deepEqual(await page.evaluate(() => [UIStore.currentRegion, UIStore.uiLanguage]), ['ae','en']);
        await page.evaluate(() => selectRegion('en'));
        await verifyGame('TCG');
        assert.equal(await page.locator('#region-text').textContent(), 'English');
        assert.equal(requests.length, loaded);
        for (const region of ['ja','cn','de','fr','it','es','pt','ko']) {
            await page.evaluate(region => selectRegion(region), region);
            await verifyGame(['ja','cn','ko'].includes(region) ? 'OCG' : 'TCG');
            const lang = region === 'cn' ? 'zh-Hans' : region;
            assert.equal(await page.locator('html').getAttribute('lang'), lang);
            assert.equal(await page.locator('.home-resources__language').getAttribute('lang'), lang);
            assert.deepEqual(await regionNames(), ['Asia', 'English']);
            if (region === 'cn') {
                assert.equal(await page.locator('#region-text').textContent(), '简体中文');
                assert.equal(await page.locator('#home-summary-title').textContent(), '收藏概览');
                assert.equal(await page.locator('#noti-popup [data-notice-read-all]').textContent(), '全部标为已读');
                assert.deepEqual(await regionNames(), ['Asia', 'English']);
            }
            if (region === 'ja') {
                assert.equal(await page.locator('#region-text').textContent(), '日本語');
                assert.equal(await page.locator('#home-summary-title').textContent(), '所持状況');
                assert.equal(await page.locator('#noti-popup [data-notice-read-all]').textContent(), 'すべて既読にする');
                assert.deepEqual(await regionNames(), ['Asia', 'English']);
            }
            assert.ok(await page.evaluate(() => firstTip.isConnected && firstTip.open && document.getElementById('faq-radio-tips').checked));
        }
        assert.deepEqual(await regionNames(), ['Asia', 'English']);
        assert.equal(await page.locator('#auth-btn-text').textContent(), '내 계정');
        assert.deepEqual(errors, []);
    });
}

test('비로그인 첫 방문·기존 지역 복원·실패 후 재시도·늦은 요청 무시', async browser => {
    const { page, errors } = await setup(browser, 1200, 'en-US', false);
    assert.equal(await page.locator('#auth-btn-text').textContent(), 'Sign in');
    await page.evaluate(() => selectRegion('ko'));
    await page.reload();
    await page.waitForFunction(() => window.YgoI18n?.t('nav.home') === '홈');
    await page.route('**/i18n/messages/en/home.json*', route => route.abort(), { times: 1 });
    await page.evaluate(() => selectRegion('en'));
    assert.deepEqual(await page.evaluate(() => [UIStore.currentRegion, localStorage.getItem(REGION_KEY), document.documentElement.lang]), ['ko','ko','ko']);
    await page.evaluate(() => selectRegion('en'));
    assert.equal(await page.locator('#home-signin-title').textContent(), 'Sign in to use the following features.');
    await page.evaluate(() => Promise.all([selectRegion('ja'), selectRegion('ko')]));
    assert.deepEqual(await page.evaluate(() => [UIStore.currentRegion, document.documentElement.lang]), ['ko','ko']);
    assert.deepEqual(errors, []);
});

test('비로그인 홈의 기능 안내 6개는 지역 전환과 글자 확대 후에도 카드 안에 표시된다', async browser => {
    const { page, errors } = await setup(browser, 320, 'ko-KR', false);
    const card = page.locator('#home-unauth-content');
    const keys = ['signIn', 'add', 'pack', 'deck', 'storage', 'dashboard', 'export', 'login'];
    for (const region of await page.locator('#region-dropdown [data-region]').evaluateAll(nodes => nodes.map(n => n.dataset.region))) {
        await page.evaluate(code => selectRegion(code), region);
        const language = await page.locator('html').getAttribute('lang');
        const home = JSON.parse(fs.readFileSync(path.join(root, 'i18n/messages', language, 'home.json')));
        assert.deepEqual(await card.locator('[data-i18n]').allTextContents(), keys.map(key => home['home.' + key]));
        assert.equal(await card.getByRole('listitem').count(), 6);
        assert.ok(await card.evaluate(node => {
            const root = document.documentElement;
            const original = root.style.fontSize;
            const fits = [16, 24, 32].every(size => {
                root.style.fontSize = size + 'px';
                return node.scrollWidth <= node.clientWidth + 1;
            });
            root.style.fontSize = original;
            return fits;
        }), region);
    }
    await card.getByRole('button').click();
    await page.locator('#auth-modal').waitFor();
    assert.deepEqual(errors, []);
});

test('320px 모바일에서 열린 지역 목록과 헤더는 글자 확대 후에도 조작 가능하다', async browser => {
    const { page } = await setup(browser, 320, 'en-US', false);
    await page.evaluate(() => selectRegion('ae'));
    await page.locator('#region-capsule').click();
    for (const size of [16, 24, 32]) {
        await page.evaluate(size => document.documentElement.style.fontSize = size + 'px', size);
        await page.waitForFunction(() => {
            const list = document.querySelector('#region-dropdown').getBoundingClientRect();
            const box = document.querySelector('.region-expansion-bg').getBoundingClientRect();
            return list.bottom <= box.bottom + 2;
        });
        assert.ok(await page.locator('.app-header').evaluate(node => node.scrollWidth <= node.clientWidth));
        assert.ok(await page.locator('#theme-toggle-btn').evaluate(node => {
            const r = node.getBoundingClientRect();
            return node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        }));
    }
    await page.locator('[role=option][data-region=pt]').click();
    await page.waitForFunction(() => UIStore.currentRegion === 'pt');
});

const firstVisits = [
    ['ko-KR', 'ko', 'ko'], ['en-US', 'en', 'en'],
    ['ja-JP', 'ja', 'ja'], ['zh-CN', 'cn', 'zh-Hans'], ['de-DE', 'de', 'de'],
    ['fr-FR', 'fr', 'fr'], ['it-IT', 'it', 'it'], ['es-ES', 'es', 'es'], ['pt-BR', 'pt', 'pt']
];
for (const [locale, region, language] of firstVisits) {
    test(language + ' 첫 방문과 320px 등록·보유 화면의 문구 너비', async browser => {
        const { page, errors, requests } = await setup(browser, 320, locale);
        assert.deepEqual(await page.evaluate(() => [UIStore.currentRegion, UIStore.uiLanguage, document.documentElement.lang]), [region, language, language]);
        assert.ok(requests.some(url => url.endsWith('/' + language + '/common.json')));
        if (language !== 'ko') assert.ok(requests.some(url => url.endsWith('/' + language + '/interface.json')));
        assert.ok(requests.every(url => url.includes('/' + language + '/') || url.includes('/ko/')));
        const fits = async selector => {
            const element = page.locator(selector + ':visible').first();
            await element.waitFor();
            assert.ok(await element.evaluate(node => node.scrollWidth <= node.clientWidth + 1), selector);
        };
        await page.locator('[data-mode=manage]:visible').first().click();
        await fits('.mobile-add-dashed-card .manage-registration-options > button:last-child');
        for (const mode of ['add', 'move', 'discard', 'location']) {
            await fits('label[for=tab-mode-' + mode + ']');
        }
        await page.locator('label[for=tab-mode-move]:visible').click();
        for (const field of ['illust', 'rarity', 'location', 'to-loc']) {
            await fits('.mobile-info-card .card-info-badge.' + field);
        }
        await page.locator('[data-mode=inventory]:visible').first().click();
        await fits('label[for=inv-mode-dashboard]');
        await fits('#inv-location-heading');
        assert.ok(await page.locator('#inv-location-heading').evaluate(title =>
            title.getBoundingClientRect().right < title.nextElementSibling.getBoundingClientRect().left));
        await page.locator('label[for=inv-mode-list]:visible').click();
        for (const col of ['card-name', 'card-no', 'qty', 'loc']) {
            await fits('.inventory-table .col-' + col + ' .header-text');
        }
        assert.deepEqual(errors, []);
        await page.close();
    });
}

const copyByLanguage = {
    en: { regions: ['ae', 'en'], add: 'Add', monster: 'Monster', list: 'List', account: 'Demo account', card: /Blue-Eyes White Dragon/ },
    ja: { regions: ['ja'], add: '登録', monster: 'モンスター', list: '一覧', account: '体験用アカウント', card: /青眼の白龍/ },
    'zh-Hans': { regions: ['cn'], add: '添加', monster: '怪兽', list: '列表', account: '体验账号', card: /青眼白龙/ },
    de: { regions: ['de'], add: '+ Karten', monster: 'Monster', list: 'Liste', account: 'Demokonto', card: /Blauäugiger w[.] Drache/ },
    fr: { regions: ['fr'], add: 'Ajouter', monster: 'Monstre', list: 'Liste', account: 'Compte démo', card: /Dragon Blanc aux Yeux Bleus/ },
    it: { regions: ['it'], add: 'Aggiungi', monster: 'Mostro', list: 'Elenco', account: 'Account demo', card: /Drago Bianco Occhi Blu/ },
    es: { regions: ['es'], add: 'Añadir', monster: 'Monstruo', list: 'Lista', account: 'Cuenta demo', card: /Dragón Blanco de Ojos Azules/ },
    pt: { regions: ['pt'], add: 'Adicionar', monster: 'Monstro', list: 'Lista', account: 'Conta demo', card: /Dragão Branco de Olhos Azuis/ }
};
for (const width of [390, 1280]) for (const [language, copy] of Object.entries(copyByLanguage)) {
    test('관리·보유·계정·독립 문서 전환과 원본 보존 ' + language + ' ' + width, async browser => {
        const { page, errors } = await setup(browser, width);
        const click = selector => page.locator(selector + ':visible').first().click();
        const change = async region => {
            await click('#region-capsule');
            await click('[role=option][data-region=' + region + ']');
            await page.waitForFunction(code => UIStore.currentRegion === code, region);
        };
        const legal = () => page.evaluate(() => ['terms', 'privacy'].map(id => [
            document.querySelector('#' + id + '-modal .document-view__content').innerHTML,
            document.getElementById(id + '-agree-cb').checked
        ]));
        const before = await legal();
        await click('[data-mode=manage]');
        if (width === 1280) {
            await click('button[onclick*="openInline"][onclick*="deck"]');
            await page.locator('#registration-lookup-deck-inline').fill('DEMO01');
        }
        await page.evaluate(() => { document.getElementById('auto-location-input').value = '등록'; });
        for (const region of copy.regions) {
            await change(region);
            const ui = JSON.parse(fs.readFileSync(path.join(root, 'i18n/messages', language, 'interface.json')));
            assert.equal(await page.locator('[for=tab-mode-add]').textContent(), copy.add);
            const sheet = page.locator('#registration-lookup-sheet');
            assert.equal(await sheet.locator('[data-lookup-add]').textContent(), ui['추가']);
            assert.equal(await sheet.locator('#registration-lookup-pack').getAttribute('placeholder'), ui['팩 이름 검색']);
            assert.equal(await sheet.locator('#registration-lookup-deck').getAttribute('aria-label'), ui['뉴런 덱 코드']);
            if (width === 1280) {
                const inline = page.locator('#registration-lookup-deck-inline');
                assert.equal(await inline.getAttribute('placeholder'), ui['뉴런 덱 코드']);
                assert.equal(await inline.inputValue(), 'DEMO01');
            }
            const number = new Intl.NumberFormat(language);
            const expected = n => ui['{0} / {1}자'].replace('{0}', number.format(n)).replace('{1}', number.format(2000));
            const previous = await page.locator('#support-message').inputValue();
            assert.equal(await page.locator('#support-count').textContent(), expected(previous.length));
            for (const size of [0, 1500]) {
                const count = await page.evaluate(n => {
                    const input = document.querySelector('#support-message');
                    input.value = 'a'.repeat(n);
                    input.dispatchEvent(new Event('input'));
                    return document.querySelector('#support-count').textContent;
                }, size);
                assert.equal(count, expected(size));
            }
            assert.deepEqual(await page.evaluate(() => [0, 1, 2].map(YgoI18n.quantity)), ['x0', 'x1', 'x2']);
            const results = await page.evaluate(() => [...document.querySelectorAll('[data-result-operation]')].map(original => {
                const modal = original.cloneNode(true);
                AppManagementResults.render(modal, [{ name: 'Demo', qty: 1, processedQty: 1, status: 'success' }]);
                return [modal.dataset.resultOperation, modal.querySelector('[data-result-title]').textContent,
                    modal.querySelector('[data-result-status]').textContent];
            }));
            const actions = { add: '등록', move: '이동', discard: '제거', import: '가져오기' };
            const summary = ui[['ja', 'zh-Hans'].includes(language) ? '총 {0}종 · {1}장 {2}' : '총 {0}종 · {1}장'];
            for (const [operation, , status] of results) {
                assert.equal(status, summary.replace('{0}', '1').replace('{1}', '1').replace('{2}', ui[actions[operation]]));
            }
            assert.deepEqual(Object.fromEntries(results), {
                add: ui['카드 등록 완료!'], move: ui['카드 이동 완료!'],
                discard: ui['카드 제거 완료!'], import: ui['카드 가져오기 완료!']
            });
            assert.equal(await page.locator('#auto-location-input').inputValue(), '등록');
            assert.deepEqual(await page.evaluate(async () => {
                await PageRoutes.preparePage('settings');
                const { label, value } = CatalogFilters.definitions.kind.options[0];
                const places = [{ name: '등록', isDeck: false }, { name: '이동', isDeck: true }];
                const csv = AppDataTransfer.toCsv([], null, places);
                const { data } = AppDataTransfer.parseRows(AppDataTransfer.parseCsv(csv));
                return [label, value, data.map(row => [row.loc, row.isDeck])];
            }), [copy.monster, 'monster', [['등록', false], ['이동', true]]]);
            assert.deepEqual(await legal(), before);
        }
        await click('[data-mode=inventory]');
        await click('label[for=inv-mode-dashboard]');
        const heading = await page.evaluate(() => YgoI18n.label('보관 위치별 카드 종류'));
        assert.equal(await page.locator('#inv-location-heading').textContent(), heading);
        assert.deepEqual(await page.locator('#inv-total-cards,#inv-kind-cards').allTextContents(), ['21', '10']);
        await click('label[for=inv-mode-list]');
        assert.equal(await page.locator('[for=inv-mode-list]').textContent(), copy.list);
        await page.locator('#inventory-grid-body tr td:nth-child(4)').first().waitFor();
        const amounts = await page.locator('#inventory-grid-body tr td:nth-child(4)').allTextContents();
        assert.ok(amounts.includes('3') && amounts.every(value => /^\d+$/.test(value)));
        await click('[data-mode=settings]');
        assert.equal(await page.locator('[data-account=nickname]').textContent(), copy.account);
        await click('[data-mode=manage]');
        await click('label[for=tab-mode-location]');
        const count = await page.evaluate(() => YgoI18n.cardCount(10));
        assert.ok((await page.locator('#manage-location-list').innerText()).includes(count));
        await click('.location-open');
        await page.locator('#stock-rows .owned-card__number').first().waitFor();
        assert.match(await page.locator('#stock-rows').innerText(), copy.card);
        assert.match(await page.locator('#detail-count').innerText(), /^\d+$/);
        assert.match(await page.locator('#stock-rows .owned-card__quantity').first().textContent(), /^x\d+$/);
        await change('ko');
        assert.equal(await page.locator('[data-account=nickname]').textContent(), '체험 계정');
        assert.deepEqual(await legal(), before);
        // 데모는 탭 이동 때 폐기되는 전용 저장소를 쓰므로 일반 진입점에서 선택한다.
        await page.goto('https://localhost/');
        await page.waitForFunction(() => window.YgoI18n?.t('nav.home'));
        await change(copy.regions[0]);
        await page.route('**/public/notices.json', route => route.fulfill({
            json: { notices: [{ id: 'sample', title: '등록', content: '<strong>보관 위치</strong>' }] }
        }));
        for (const route of ['landing/index.html', 'notice.html?id=sample', 'licenses.html', 'discord-popup.html']) {
            await page.goto('https://localhost/' + route);
            await page.waitForFunction(lang => document.documentElement.lang === lang, language);
            if (route.startsWith('landing')) {
                assert.equal(await page.locator('[for=preview-tab-mode-add]').textContent(), copy.add);
                assert.equal(await page.locator('.sample-ui').count(), 14);
                assert.ok((await page.locator('[data-screen=location] .sample-ui').first().textContent()).includes(count));
                const dashboard = page.locator('[data-screen=dashboard] .sample-ui');
                assert.equal(await dashboard.locator('.sample-stats .sample-title').first().textContent(), heading);
                assert.deepEqual(await dashboard.locator('.sample-total .sample-title, .sample-chip').allTextContents(),
                    ['21', '10', '10', '3', '3', '1', '5', '11', '4']);
                assert.doesNotMatch((await page.locator('.sample-ui').allTextContents()).join(''), /[가-힣]|undefined/);
                for (const theme of ['light', 'dark']) {
                    await page.evaluate(dark => setTheme(dark), theme === 'dark');
                    const sources = await page.locator('.hero-device image').evaluateAll(nodes => nodes.map(n => n.getAttribute('href')));
                    assert.equal(sources.length, 2);
                    for (const source of sources) {
                        assert.ok(source.includes('-' + copy.regions[0] + '-' + theme + '.png'));
                        assert.ok(fs.existsSync(path.join(root, source.split('?')[0])));
                    }
                }
            }
            if (route.startsWith('notice')) {
                assert.equal(await page.locator('article h1').textContent(), '등록');
                assert.equal(await page.locator('article strong').textContent(), '보관 위치');
                assert.doesNotMatch(await page.locator('body > a').textContent(), /[가-힣]/);
            } else assert.doesNotMatch(await page.title(), /[가-힣]/);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
        }
        assert.deepEqual(errors, []);
        await page.close();
    });
}

test('모바일 수량 휠을 다시 열면 기존 행의 읽기용 이름도 새 언어를 따른다', async browser => {
    const { page, errors } = await setup(browser, 390);
    await page.locator('[data-mode=manage]:visible').first().click();
    const first = page.locator('#qty-picker-scroll-area .qty-picker-item').first();
    for (const [region, label] of [['ko', '1장'], ['ja', '1枚'], ['cn', '1张'], ['en', '1 card']]) {
        await page.evaluate(code => selectRegion(code), region);
        await page.locator('.mobile-info-card:visible').first().click();
        await page.locator('#sheet-card-qty-button').click();
        await first.waitFor();
        assert.equal(await first.getAttribute('aria-label'), label);
        await page.evaluate(() => closeQtyOverlay());
        await first.waitFor({ state: 'hidden' });
        await page.keyboard.press('Escape');
        await page.locator('#mobile-entry-bottom-sheet').waitFor({ state: 'hidden' });
    }
    assert.deepEqual(errors, []);
    await page.close();
});

test('320px에서 홈·소개 FAQ 질문과 펼침 아이콘이 일본어·간체 중국어에서도 잘리지 않는다', async browser => {
    const { page } = await setup(browser, 320, 'ko-KR', false);
    const check = async selector => {
        const overflow = await page.locator(selector).evaluateAll(async nodes => {
            await document.fonts.ready;
            return nodes.filter(node => node.clientWidth).map(node =>
                Math.max(0, node.scrollWidth - node.clientWidth, node.firstElementChild.scrollWidth - node.firstElementChild.clientWidth));
        });
        assert.deepEqual(overflow, [0, 0, 0, 0, 0, 0]);
    };
    for (const [region, lang] of [['ja', 'ja'], ['cn', 'zh-Hans']]) {
        await page.evaluate(code => selectRegion(code), region);
        await check('[data-resource-panel="faq"] summary');
        await page.goto('https://localhost/landing/index.html');
        await page.waitForFunction(l => document.documentElement.lang === l, lang);
        await check('#faq summary');
        await page.goto('https://localhost/');
        await page.waitForFunction(() => window.YgoI18n?.t('nav.home'));
    }
    await page.close();
});
