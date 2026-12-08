'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const source = fs.readFileSync(path.join(__dirname, '../public/script.js'), 'utf8');
function section(from, to) {
    const start = source.indexOf(from);
    const end = source.indexOf(to, start);
    assert.ok(start >= 0 && end > start, from);
    return source.slice(start, end);
}
const searchFieldMarkup = '<div id="search-wrapper"><input id="card-search"><button id="clear-btn"></button><ul id="custom-dropdown"></ul></div>';

// 실제 검색 입력 바인딩·추천 생성·startSearch를 연결한다. 카드 자료와 탐색/렌더링 경계는 합성이다.
const code = `
const UIStore = { dropdownFocus: -1 };
const RECENT_KEY = 'synthetic-recent';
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
    window.searchResult = { type: 'broad', query, searchType };
    document.getElementById('result').textContent = query;
}
${section('function debounce(', '// HTML 특수 문자')}
${section('function escapeHTML(', '\nfunction ')}
${section('function updateHighlight(', '/**')}
${section('function checkClearBtn()', '\nfunction initPageAdd')}
${section('function filterAndShowDropdown(', '\nfunction deleteRecentItem')}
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
                await page.setContent(`${searchFieldMarkup}<div id="result"></div>`);
                await page.addScriptTag({ content: code });
                const input = page.locator('#card-search');
                await input.fill('입력어');
                await page.waitForFunction(() => document.querySelectorAll('#custom-dropdown li').length === 2);
                for (const key of keys) await input.press(key);
                if (keys.length) assert.equal(await page.locator('#custom-dropdown .selected').getAttribute('data-val'), keyword);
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
                assert.deepEqual(errors, []);
            } finally { await page.close(); }
        });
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
window.AppBackend = {
    prepareSuggestions(query, mobile, signal) {
        return new Promise(resolve => requests.push({
            query, signal,
            reply(payload) {
                if (!signal.aborted) {
                    CardDataStore.allCardNumbers = payload.numbers ?? [];
                    CardDataStore.allCardNamesNormalized = (payload.names ?? []).map(original => ({
                        original, normalized: normalizeStr(original), chosung: getChosung(normalizeStr(original))
                    }));
                }
                // 늦게 성공한 요청은 화면에서 한 번 더 걸러야 한다.
                resolve(true);
            }
        }));
    }
};
${section('const HANGUL_CHOSUNG_LIST =', '// 디바운스')}
${section('function debounce(', '// HTML 특수 문자')}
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

test('메인 검색의 이름·번호는 데스크톱과 모바일에서 100ms 동안 일치하는 후보만 유지한다', async t => {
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
                    await page.addScriptTag({ content: pendingSearchCode });
                    await page.clock.install();
                    await page.clock.pauseAt(new Date(Date.now() + 500));

                    const input = page.locator(mobile ? '#mobile-card-search' : '#card-search');
                    const list = page.locator(mobile ? '#mobile-custom-dropdown' : '#custom-dropdown');
                    const options = () => list.locator('.text-suggest').evaluateAll(rows => rows.map(row => row.dataset.val));
                    const selected = () => list.locator('.text-suggest.selected').count();
                    const requestQueries = () => page.evaluate(() => requests.map(({ query }) => query));
                    const reply = (index, items) => page.evaluate(({ index, items, number }) => {
                        requests[index].reply(number ? { numbers: items } : { names: items });
                    }, { index, items, number });
                    const original = number ? ['DUNE-KR001', 'DUNE-KR002', 'DUNE-KRS01']
                        : ['푸른 눈의 백룡', '푸른 눈의 빛룡', '파란 눈의 소녀'];
                    const first = number ? 'DUNE-KR' : 'ㅍㄹㄴ';
                    const narrow = number ? 'DUNE-KR00' : '푸른 눈의 백';
                    const keep = number ? original.slice(0, 2) : original.slice(0, 1);
                    const fresh = [...keep, number ? 'DUNE-KR005' : '궁극의 푸른 눈의 백룡'];
                    const unrelated = number ? 'PP05-KR' : '블랙';
                    const final = [number ? 'PP05-KR001' : '블랙 매지션'];

                    await input.fill(first);
                    await page.clock.runFor(99);
                    assert.deepEqual(await requestQueries(), []);
                    await page.clock.runFor(1);
                    assert.deepEqual(await requestQueries(), [first]);
                    await reply(0, original);
                    assert.deepEqual(new Set(await options()), new Set(original));
                    if (!mobile) {
                        await input.press('ArrowUp');
                        assert.equal(await selected(), 1);
                    }

                    await input.fill(narrow);
                    assert.deepEqual(await options(), keep);
                    assert.equal(await selected(), 0);
                    await page.clock.runFor(99);
                    assert.deepEqual(await requestQueries(), [first]);
                    await page.clock.runFor(1);
                    assert.deepEqual(await requestQueries(), [first, narrow]);
                    assert.deepEqual(await options(), keep);
                    await reply(1, fresh);
                    assert.deepEqual(await options(), fresh);

                    await input.fill(keep[0]);
                    await page.clock.runFor(100);
                    const before = await list.evaluate(el => getComputedStyle(el).height);
                    await input.fill(unrelated);
                    assert.deepEqual(await options(), []);
                    assert.equal(await list.evaluate(el => el.classList.contains('active')), true);
                    assert.equal(await list.evaluate(el => el.style.height), before);
                    assert.equal(await page.evaluate(() => requests[2].signal.aborted), true);
                    await page.clock.runFor(100);
                    assert.equal(await list.evaluate(el => el.style.height), before);
                    await reply(3, []);
                    assert.equal(await list.evaluate(el => el.style.height), '');
                    await reply(2, [keep[0]]);
                    assert.deepEqual(await options(), []);
                    assert.equal(await selected(), 0);
                    assert.equal(await list.locator('.text-match').count(), 0);

                    await input.fill(unrelated + ' ');
                    assert.deepEqual(await options(), []);
                    await page.clock.runFor(100);
                    await reply(4, final);
                    assert.deepEqual(await options(), final);

                    if (!mobile) await input.press('ArrowDown');
                    await input.fill(unrelated + '  ');
                    await input.press('Enter');
                    assert.deepEqual(await page.evaluate(() => searches), [mobile ? unrelated : unrelated + '  ']);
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
