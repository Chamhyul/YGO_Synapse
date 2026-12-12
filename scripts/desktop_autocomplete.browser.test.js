'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const source = fs.readFileSync(path.join(__dirname, '../public/script.js'), 'utf8');
const searchButtonMarkup = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8')
    .match(/<button id="search-btn"[\s\S]*?<\/button>/)[0];
function section(from, to) {
    const start = source.indexOf(from);
    const end = source.indexOf(to, start);
    assert.ok(start >= 0 && end > start, from);
    return source.slice(start, end);
}
const searchFieldMarkup = `
    <div id="search-wrapper" class="search-input-wrapper dropdown-capsule">
        <div class="search-expansion-bg dropdown-capsule__surface"><ul id="custom-dropdown" class="custom-dropdown"></ul></div>
        <input id="card-search" class="search-input"><button id="clear-btn"></button>
    </div>`;
const searchScrollStyles = `
    body { min-height: 160vh; margin: 0; }
    #search-wrapper { position: absolute; top: calc(100vh - 54px); width: 250px; height: 46px; }
    .search-expansion-bg { position: absolute; inset: 0; overflow: hidden; }
    #custom-dropdown { position: absolute; top: 46px; width: 100%; max-height: 24px; overflow: auto; margin: 0; padding: 0; }
    #custom-dropdown li { height: 24px; }
`;

// 실제 검색 입력 바인딩·추천 생성·startSearch를 연결한다. 카드 자료와 탐색/렌더링 경계는 합성이다.
const code = `
const UIStore = { dropdownFocus: -1 };
const RECENT_KEY = 'synthetic-recent';
window.countedTerms = [];
window.YgoCardSuggestionIndex = {
    recordSearch: value => countedTerms.push(value),
    clearSearchCounts: () => { countedTerms.length = 0; },
};
let searchSequence = 0;
const CardDataStore = { allCardNames: ['선택 카드'], allCardNumbers: ['ABC-KR001'] };
const cardCacheInstance = { getAllNames: () => [], getOwnedNumbers: () => [], getInventory: () => [] };
const normalizeStr = value => value.replace(/\\s+/g, '').toLowerCase();
const collectCatalogMatches = () => [
    { val: '선택 카드', type: 'name', isOwned: false },
    { val: 'ABC-KR001', type: 'number', isOwned: false }
];
function showRecentInDropdown() {}
function refreshPublicDataQuietly() { return Promise.resolve(); }
function getCardNameByNumber() { return '선택 카드'; }
function findCidByNameOrNo() { return '100'; }
function getInventoryRowsByCidOrName() { return []; }
function fetchCardMetaWithCache() { return Promise.resolve({}); }
function saveRecentSearch(keyword, searchType, isTarget) { window.savedSearch = { keyword, searchType, isTarget }; }
function showLoading() {}
function renderTargetSearchResult(name, rows, number, mount) { mount.textContent = name; return Promise.resolve(); }
const SearchNavigation = { showTarget(state, render) {
    window.searchResult = state;
    render(document.getElementById('result'));
} };
async function showCatalogSearch(query, searchType) {
    saveRecentSearch(query, searchType, false);
    window.searchResult = { type: 'broad', query, searchType };
    document.getElementById('result').textContent = query;
}
${section('const CARD_SUGGESTION_DEBOUNCE_MS =', '// HTML 특수 문자')}
${section('function escapeHTML(', '\nfunction ')}
${section('function updateHighlight(', '/**')}
${section('function checkClearBtn()', '\nfunction initPageAdd')}
${section('function setCatalogDropdownCandidates(', '\nfunction deleteRecentItem')}
${section('async function startSearch(', '\nconst DECODE_ATTR')}
${section("    const searchInput = document.getElementById('card-search');", "    document.getElementById('clear-btn').addEventListener")}
`;

test('데스크톱 실제 방향키·Enter는 선택한 이름/번호를 상세 검색에 전달하고 미선택은 일반 검색한다', async t => {
    const browser = await chromium.launch();
    try {
        for (const [label, keys, type, keyword] of [
            ['이름 선택', ['ArrowDown'], 'name', '선택 카드'],
            ['번호 선택', ['ArrowUp'], 'number', 'ABC-KR001'],
            ['미선택', [], 'auto', '입력어'],
        ]) await t.test(label, async () => {
            const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
            try {
                const errors = [];
                page.on('pageerror', error => errors.push(error.message));
                await page.route('**/*', route => route.abort());
                await page.setContent(`<!DOCTYPE html>${searchFieldMarkup}<div id="result"></div>`);
                if (type === 'name') await page.addStyleTag({ content: searchScrollStyles });
                await page.addScriptTag({ content: code });
                const input = page.locator('#card-search');
                await input.fill('입력어');
                await page.waitForFunction(() => document.querySelectorAll('#custom-dropdown li').length === 2);
                const surface = page.locator('.search-expansion-bg');
                const scrollPositions = () => page.evaluate(() => ({
                    document: document.scrollingElement.scrollTop,
                    surface: document.querySelector('.search-expansion-bg').scrollTop,
                    list: document.getElementById('custom-dropdown').scrollTop,
                }));
                const initialScroll = type === 'name' ? await scrollPositions() : null;
                if (initialScroll) {
                    assert.equal(await surface.evaluate(element => element.scrollHeight > element.clientHeight), true);
                }
                for (const key of keys) await page.keyboard.press(key);
                if (keys.length) assert.equal(await page.locator('#custom-dropdown .selected').getAttribute('data-val'), keyword);
                if (initialScroll) {
                    assert.deepEqual(await scrollPositions(), initialScroll);
                    await surface.evaluate(element => { element.style.height = '70px'; });
                    await page.keyboard.press('ArrowDown');
                    assert.equal(await page.locator('#custom-dropdown .selected').getAttribute('data-val'), 'ABC-KR001');
                    assert.deepEqual(await scrollPositions(), { ...initialScroll, list: 24 });
                    await page.keyboard.press('ArrowDown');
                    assert.deepEqual(await scrollPositions(), initialScroll);
                }
                await input.press('Enter');
                await page.waitForFunction(() => !!window.searchResult);
                const result = await page.evaluate(() => ({ result: searchResult, saved: savedSearch }));
                assert.deepEqual(result.saved, { keyword, searchType: type, isTarget: keys.length > 0 });
                if (keys.length) {
                    assert.equal(result.result.type, 'target');
                    assert.equal(result.result.targetCid, '100');
                    assert.equal(result.result.targetCardName, '선택 카드');
                    assert.equal(result.result.prioritizeNumber, type === 'number' ? keyword : null);
                    assert.equal(await page.locator('#result').textContent(), '선택 카드');
                } else assert.deepEqual(result.result, { type: 'broad', query: '입력어', searchType: 'auto' });
                assert.equal(await input.inputValue(), keyword);
                assert.equal(await page.locator('#custom-dropdown').isVisible(), false);
                assert.equal(await page.locator('#custom-dropdown').evaluate(list => list.style.display), '');
                assert.deepEqual(await page.evaluate(() => countedTerms), [keyword]);
                assert.deepEqual(errors, []);
            } finally { await page.close(); }
        });
    } finally { await browser.close(); }
});

test('돋보기와 추천 클릭만 새로 집계하고 검색 복원과 상세 이동은 집계하지 않는다', async () => {
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage();
        const origin = 'http://counted-search.test/';
        await page.route('**/*', route => route.request().url() === origin
            ? route.fulfill({ contentType: 'text/html', body: `${searchFieldMarkup}${searchButtonMarkup}<div id="result"></div>` }) : route.abort());
        await page.goto(origin);
        await page.addScriptTag({ content: code });
        const input = page.locator('#card-search');
        await input.fill('  입력어  ');
        await page.locator('#search-btn').click();
        assert.deepEqual(await page.evaluate(() => countedTerms), ['입력어']);

        await input.fill('추천을 고르는 중');
        await page.locator('#custom-dropdown .text-suggest').first().click();
        assert.deepEqual(await page.evaluate(() => countedTerms), ['입력어', '선택 카드']);

        await page.evaluate(async () => {
            document.getElementById('card-search').value = '자동 실행';
            await startSearch(true, 'auto');
            await startSearch(false, 'name', true, { backId: '기존 검색 결과' });
        });
        assert.deepEqual(await page.evaluate(() => countedTerms), ['입력어', '선택 카드']);

    } finally { await browser.close(); }
});

const catalogSource = fs.readFileSync(path.join(__dirname, '../public/catalog-search.js'), 'utf8');
const pendingSearchCode = `
const UIStore = { dropdownFocus: -1 };
const RECENT_KEY = 'synthetic-recent';
const CardDataStore = { allCardNamesNormalized: [], allCardNumbers: [] };
const cardCacheInstance = { getOwnedNamesSet: () => new Set(), getOwnedNumbersSet: () => new Set(),
    getAllNamesNormalized: () => [], getOwnedNumbers: () => [] };
window.searches = [];
function startSearch() { searches.push(document.getElementById('card-search').value); }
function executeMobileSearch(value) { searches.push(value); }
window.requests = [];
window.preparedQueries = [];
window.cachedSuggestions = new Map();
window.AppBackend = {
    prepareCatalogSearch(input, { suggestionReady } = {}) {
        if (suggestionReady) preparedQueries.push(input.value.trim());
    },
    getCachedCardSuggestions(query) { return cachedSuggestions.get(query); },
    prepareSuggestions(query, mobile, signal) {
        return new Promise((resolve, reject) => requests.push({
            query, signal,
            fail() { reject(new Error('합성 추천 API 오류')); },
            reply(payload) {
                // 늦게 성공한 요청은 화면에서 한 번 더 걸러야 한다.
                resolve([
                    ...(payload.names ?? []).map(value => ({ type: 'name', value })),
                    ...(payload.numbers ?? []).map(value => ({ type: 'number', value })),
                ]);
            }
        }));
    }
};
${section('const HANGUL_CHOSUNG_LIST =', '// 디바운스')}
${section('const CARD_SUGGESTION_DEBOUNCE_MS =', '// HTML 특수 문자')}
${section('function normalizeStr(', '\nfunction ')}
${section('function escapeHTML(', '\nfunction ')}
${section('function updateHighlight(', '/**')}
${section('function checkClearBtn()', '\nfunction initPageAdd')}
${catalogSource.slice(0, catalogSource.indexOf('\nfunction groupCatalogResults'))}
${section('function showRecentInDropdown(', '\nfunction deleteRecentItem')}
${section('function appendMobileRecentHistory(', 'async function executeMobileSearch(')}
${section('function initMobileSearchListeners(', '\n/* ===')}
${section("    const searchInput = document.getElementById('card-search');", "    document.getElementById('clear-btn').addEventListener")}
initMobileSearchListeners();
`;

test('메인 검색은 현재 입력과 일치하는 후보와 최신 요청의 상태를 표시한다', async t => {
    const browser = await chromium.launch();
    try {
        // 이름·번호 매칭은 공통 함수에서 갈리고, 두 기기는 입력 이벤트와 표시 방식이 다르다.
        for (const { mobile, number } of [{ mobile: false, number: false }, { mobile: true, number: true }]) {
            await t.test(`${mobile ? '모바일' : '데스크톱'} ${number ? '번호' : '이름'}`, async () => {
                const page = await browser.newPage({ viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 } });
                try {
                    const errors = [];
                    page.on('pageerror', error => errors.push(error.message));
                    const origin = 'http://main-search.test/';
                    const html = `<!DOCTYPE html>${searchFieldMarkup}
                        <div id="mobile-search-overlay" class="active"><input id="mobile-card-search"><button id="mobile-search-clear-btn"></button>
                        <ul id="mobile-custom-dropdown"></ul></div>`;
                    await page.route('**/*', route => route.request().url() === origin
                        ? route.fulfill({ contentType: 'text/html', body: html }) : route.abort());
                    await page.goto(origin);
                    if (!mobile) {
                        for (const file of ['base.css', 'components.css', 'search.css']) {
                            await page.addStyleTag({ path: path.join(__dirname, '../public/styles', file) });
                        }
                    }
                    await page.addScriptTag({ path: path.join(__dirname, '../public/card-name-autocomplete.js') });
                    await page.addScriptTag({ content: pendingSearchCode });
                    await page.clock.install();
                    await page.clock.pauseAt(new Date(Date.now() + 500));

                    const input = page.locator(mobile ? '#mobile-card-search' : '#card-search');
                    const list = page.locator(mobile ? '#mobile-custom-dropdown' : '#custom-dropdown');
                    const background = page.locator('.search-expansion-bg');
                    const heightDuration = () => background.evaluate(el => getComputedStyle(el).transitionDuration.split(',')[0]);
                    const heightEasing = () => background.evaluate(el => getComputedStyle(el).transitionTimingFunction);
                    const targetHeight = () => background.evaluate(el => Number.parseFloat(el.parentElement.style.getPropertyValue('--dropdown-height')));
                    const options = () => list.locator('.text-suggest').evaluateAll(rows => rows.map(row => row.dataset.val));
                    const selected = () => list.locator('.text-suggest.selected').count();
                    const loading = list.getByRole('status').filter({ hasText: '카드 추천을 불러오는 중…' });
                    const requestQueries = () => page.evaluate(() => requests.map(({ query }) => query));
                    const reply = (index, items) => page.evaluate(({ index, items, number }) => {
                        requests[index].reply(number ? { numbers: items } : { names: items });
                    }, { index, items, number });
                    const original = number ? ['DUNE-KR001', 'DUNE-KR002', 'DUNE-KRS01']
                        : ['푸른 눈의 백룡', '푸른 눈의 빛룡', '파란 눈의 소녀'];
                    const first = number ? 'DUNE-KR' : 'ㅍㄹㄴ';
                    const narrow = number ? 'DUNE-KR00' : '푸른 눈의 백';
                    const keep = number ? original.slice(0, 2) : original.slice(0, 1);
                    const fresh = number ? [...keep, 'DUNE-KR005'] : [narrow, ...keep];
                    const unrelated = number ? 'PP05' : '블랙';
                    const final = [number ? 'PP05-KR001' : '블랙 매지션'];
                    const previousSearch = list.getByRole('button', { name: /^검색어\s*이전 검색$/ });
                    if (mobile) {
                        await page.evaluate(() => {
                            localStorage.setItem('synthetic-recent', JSON.stringify(['이전 검색']));
                            showMobileRecentInDropdown();
                        });
                        assert.equal(await previousSearch.count(), 1);
                    }

                    await input.fill(first);
                    if (mobile) assert.equal(await previousSearch.count(), 0);
                    await page.clock.runFor(49);
                    assert.deepEqual(await requestQueries(), []);
                    await page.clock.runFor(1);
                    assert.deepEqual(await requestQueries(), [first]);
                    await reply(0, original);
                    assert.deepEqual(new Set(await options()), new Set(original));
                    assert.deepEqual(await page.evaluate(() => preparedQueries), []);
                    let initialHeight;
                    if (!mobile) {
                        initialHeight = await targetHeight();
                        assert.ok(initialHeight > 0);
                        assert.equal(await heightDuration(), '0.3s');
                        assert.match(await heightEasing(), /^cubic-bezier\(0\.25, 0\.12, 1, 1\)/);
                        await page.clock.runFor(16);
                        await input.press('ArrowUp');
                        assert.equal(await selected(), 1);
                    }

                    await input.fill(narrow);
                    assert.deepEqual(await options(), keep);
                    assert.equal(await selected(), 0);
                    await page.clock.runFor(16);
                    let narrowedHeight;
                    if (!mobile) {
                        narrowedHeight = await targetHeight();
                        assert.ok(narrowedHeight < initialHeight);
                        assert.equal(await heightDuration(), '0.12s');
                        assert.match(await heightEasing(), /^cubic-bezier\(0\.4, 0, 1, 1\)/);
                    }
                    await page.clock.runFor(33);
                    assert.deepEqual(await requestQueries(), [first]);
                    await page.clock.runFor(1);
                    assert.deepEqual(await requestQueries(), [first, narrow]);
                    assert.deepEqual(await options(), keep);
                    await page.clock.runFor(300);
                    assert.equal(await loading.count(), 0);
                    let chosen;
                    if (!mobile) {
                        await input.press('ArrowDown');
                        assert.equal(await list.locator('.selected').getAttribute('data-val'), keep[0]);
                        chosen = await list.locator('.selected').elementHandle();
                    }
                    await reply(1, fresh);
                    assert.deepEqual(await options(), fresh);
                    if (!mobile) {
                        await page.clock.runFor(16);
                        assert.ok(await targetHeight() > narrowedHeight);
                        assert.equal(await heightDuration(), '0.12s');
                        const photoDuration = await background.evaluate(el => {
                            el.parentElement.classList.add('photo-search-open');
                            const duration = getComputedStyle(el).transitionDuration.split(',')[0];
                            el.parentElement.classList.remove('photo-search-open');
                            return duration;
                        });
                        assert.equal(photoDuration, '0.3s');
                        assert.equal(await list.locator('.selected').getAttribute('data-val'), keep[0]);
                        assert.equal(await chosen.evaluate(row => row === document.querySelector('#custom-dropdown .selected')), true);
                        assert.equal(await page.evaluate(() => UIStore.dropdownFocus), 1);
                        await input.click();
                        assert.deepEqual(await requestQueries(), [first, narrow, narrow]);
                        await reply(2, [narrow]);
                        assert.deepEqual(await options(), [narrow]);
                        assert.equal(await selected(), 0);
                        assert.equal(await page.evaluate(() => UIStore.dropdownFocus), -1);
                    }

                    const pending = (await requestQueries()).length;
                    await input.fill(mobile ? keep[0] : narrow + ' ');
                    await page.clock.runFor(50);
                    await input.fill(unrelated.slice(0, -1));
                    await page.clock.runFor(40);
                    await input.fill(unrelated);
                    assert.deepEqual(await options(), []);
                    assert.equal(await list.evaluate(el => el.classList.contains('active')), false);
                    assert.equal(await list.evaluate(el => el.style.height), '');
                    assert.equal(await input.evaluate(el => el === document.activeElement), true);
                    if (mobile) {
                        assert.equal(await previousSearch.count(), 0);
                        assert.equal(await list.locator(':scope > li').count(), 0);
                    } else {
                        assert.equal(await list.isVisible(), false);
                        const height = await page.locator('#search-wrapper').evaluate(wrapper => ({
                            input: wrapper.getBoundingClientRect().height,
                            background: wrapper.querySelector('.search-expansion-bg').getBoundingClientRect().height,
                            duration: getComputedStyle(wrapper).getPropertyValue('--dropdown-height-duration').trim(),
                        }));
                        assert.deepEqual(height, { input: height.input, background: height.input, duration: '0s' });
                    }
                    assert.equal(await page.evaluate(index => requests[index].signal.aborted, pending), true);
                    await page.clock.runFor(49);
                    assert.equal((await requestQueries()).length, pending + 1);
                    await page.clock.runFor(1);
                    assert.deepEqual((await requestQueries()).slice(pending + 1), [unrelated]);
                    await page.clock.runFor(299);
                    assert.equal(await loading.count(), 0);
                    assert.equal(await list.getByText('일치하는 카드가 없습니다.', { exact: true }).count(), 0);
                    await page.clock.runFor(1);
                    assert.equal(await loading.isVisible(), true);
                    assert.deepEqual(await options(), []);
                    await reply(pending + 1, []);
                    assert.equal(await loading.count(), 0);
                    assert.equal(await list.getByText('일치하는 카드가 없습니다.', { exact: true }).count(), 1);
                    assert.equal(await list.evaluate(el => el.style.height), '');
                    await reply(pending, [keep[0]]);
                    assert.deepEqual(await options(), []);
                    assert.equal(await selected(), 0);
                    assert.equal(await list.locator('.text-match').count(), 0);

                    await input.fill(unrelated + ' ');
                    assert.deepEqual(await options(), []);
                    await page.clock.runFor(350);
                    assert.equal(await loading.count(), 1);
                    await page.evaluate(index => requests[index].fail(), pending + 2);
                    assert.equal(await loading.count(), 0);
                    assert.equal(await list.getByText('일치하는 카드가 없습니다.', { exact: true }).count(), 0);
                    assert.equal(await list.getByText('카드 추천을 불러오지 못했습니다.', { exact: true }).count(), 1);

                    await input.fill(unrelated + '  ');
                    assert.deepEqual(await options(), []);
                    await page.clock.runFor(50);
                    await reply(pending + 3, final);
                    assert.deepEqual(await options(), final);
                    assert.equal(await page.evaluate(() => preparedQueries.at(-1)), unrelated);

                    if (!mobile) await input.press('ArrowDown');
                    await input.fill(unrelated + '   ');
                    assert.deepEqual(await options(), final);
                    assert.equal(await selected(), 0);
                    await input.press('Enter');
                    assert.deepEqual(await page.evaluate(() => searches), [mobile ? unrelated : unrelated + '   ']);
                    if (!mobile) {
                        await page.clock.runFor(75);
                        assert.equal(await list.evaluate(el => el.classList.contains('active')), false);
                        assert.equal(await heightDuration(), '0.3s');
                        assert.match(await heightEasing(), /^cubic-bezier\(0\.4, 0, 1, 1\)/);
                    }

                    const cached = [...original].reverse();
                    const emptyQuery = number ? 'PP20' : '없는 카드';
                    await page.evaluate(({ first, cached, emptyQuery, number }) => {
                        cachedSuggestions.set(first, cached.map(value => ({ type: number ? 'number' : 'name', value })));
                        cachedSuggestions.set(emptyQuery, []);
                    }, { first, cached, emptyQuery, number });
                    const fillAndReadOptions = query => input.evaluate((element, { query, listId }) => {
                        element.value = query;
                        element.dispatchEvent(new InputEvent('input', { bubbles: true }));
                        return [...document.getElementById(listId).querySelectorAll('.text-suggest')].map(row => row.dataset.val);
                    }, { query, listId: mobile ? 'mobile-custom-dropdown' : 'custom-dropdown' });

                    await input.evaluate(element => {
                        element.value = '';
                        element.focus();
                    });
                    const inFlight = (await requestQueries()).length;
                    await input.fill(unrelated);
                    await page.clock.runFor(50);
                    assert.equal((await requestQueries())[inFlight], unrelated);
                    if (!mobile) await page.evaluate(() => toggleSearchWrapper(false, { immediate: true }));
                    assert.deepEqual(await fillAndReadOptions(first), cached);
                    if (!mobile) {
                        assert.ok(await targetHeight() > 0);
                        assert.equal(await heightDuration(), '0.3s');
                    }
                    assert.equal(await page.evaluate(index => requests[index].signal.aborted, inFlight), true);
                    await reply(inFlight, final);
                    assert.deepEqual(await options(), cached);
                    await page.clock.runFor(100);
                    assert.equal((await requestQueries()).length, inFlight + 1);

                    await input.fill(narrow);
                    await page.clock.runFor(49);
                    assert.deepEqual(await fillAndReadOptions(emptyQuery), []);
                    assert.equal(await list.getByText('일치하는 카드가 없습니다.', { exact: true }).count(), 1);
                    await page.clock.runFor(100);
                    assert.equal((await requestQueries()).length, inFlight + 1);

                    assert.deepEqual(await fillAndReadOptions(first), cached);
                    await page.evaluate(() => {
                        window.suggestionCacheReads = 0;
                        window.YgoCardSuggestionIndex = {
                            get() { window.suggestionCacheReads++; }, canSearch: () => true,
                        };
                    });
                    const localStart = (await requestQueries()).length;
                    assert.deepEqual(await fillAndReadOptions(narrow), cached);
                    assert.equal(await page.evaluate(() => window.suggestionCacheReads), 1);
                    assert.equal((await requestQueries())[localStart], narrow);
                    const beforeStaleClick = await page.evaluate(() => searches);
                    await list.locator('.text-suggest').first().evaluate(element => element.click());
                    assert.deepEqual(await page.evaluate(() => searches), beforeStaleClick);
                    assert.deepEqual(await fillAndReadOptions(unrelated), cached);
                    assert.equal(await page.evaluate(() => window.suggestionCacheReads), 2);
                    assert.equal((await requestQueries())[localStart + 1], unrelated);
                    assert.equal(await page.evaluate(index => requests[index].signal.aborted, localStart), true);
                    await reply(localStart, fresh);
                    assert.deepEqual(await options(), cached);
                    await reply(localStart + 1, final);
                    assert.deepEqual(await options(), final);
                    await page.clock.runFor(100);
                    assert.equal((await requestQueries()).length, localStart + 2);
                    if (mobile) {
                        await input.fill('');
                        assert.deepEqual(await options(), []);
                        assert.equal(await previousSearch.count(), 1);
                    }
                    assert.deepEqual(errors, []);
                } finally {
                    await page.close();
                }
            });
        }
    } finally {
        await browser.close();
    }
});
