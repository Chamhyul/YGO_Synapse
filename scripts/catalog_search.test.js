const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const CatalogFilters = require('../public/catalog-filters.js');
const source = fs.readFileSync(path.join(__dirname, '../public/catalog-search.js'), 'utf8');
const norm = value => String(value).replace(/\s+/g, '').toLowerCase();
const appSource = fs.readFileSync(path.join(__dirname, '../public/script.js'), 'utf8');
const backendSource = fs.readFileSync(path.join(__dirname, '../public/backend/supabase.js'), 'utf8');

test('최근 기록은 같은 CID의 종류와 번호 표시명을 저장하고 구형 기록만 보완한다', async () => {
    const old = { keyword: '기존', searchType: 'name', isTarget: true, cid: '9' };
    let data = JSON.stringify(['이전 검색어', old]);
    const reads = [];
    const context = vm.createContext({
        RECENT_KEY: 'recent_card_searches', UIStore: { currentRegion: 'ko' },
        localStorage: { getItem: () => data, setItem: (_, value) => { data = value; } },
        YgoCardSuggestionIndex: { cardType: id => id === '-1' ? 'Trap' : undefined },
        AppBackend: {
            getCachedMainSuggestions: ([item]) => item.cid === '1' ? [{ ...item, cardType: 'Monster' }] : undefined,
            resolveRecentCardPresentation: async (value, type, cid) => {
                reads.push(cid);
                return { cid, cardType: 'Spell' };
            },
        },
    });
    vm.runInContext(appSource.slice(appSource.indexOf('function saveRecentSearch('),
        appSource.indexOf('function guardManagementScreen(')) + '\n' +
        appSource.slice(appSource.indexOf('const recentCardPresentationRequests'),
            appSource.indexOf('function appendRecentCardLabel(')), context);
    const save = context.saveRecentSearch;
    save('목록', 'name', true, '1');
    save('색인', 'name', true, '-1');
    save('TEST-001', 'number', true, '2', { type: 'number', val: 'TEST-001', cid: '2',
        cardType: 'Spell', numberName: '번호 표시명' });
    const recent = JSON.parse(data);
    assert.deepEqual(recent.map(row => row.cardType), ['Spell', 'Trap', 'Monster', undefined, undefined]);
    assert.equal(recent[0].displayName, '번호 표시명');
    assert.equal(recent[3], '이전 검색어');
    assert.deepEqual(reads, []);
    for (const row of recent) await context.loadRecentCardPresentation(row);
    assert.deepEqual(reads, ['9']);
    assert.equal(JSON.parse(data)[4].cardType, 'Spell');
    save('TEST-001', 'number', true, '2');
    assert.deepEqual(JSON.parse(data)[0], recent[0]);
    save('TEST-001', 'number', true, '3', { type: 'number', val: 'TEST-001', cid: '2',
        cardType: 'Spell', numberName: '다른 판본' });
    assert.deepEqual(JSON.parse(data)[0], { keyword: 'TEST-001', searchType: 'number', isTarget: true, cid: '3' });
    save('일반', 'auto', false);
    assert.equal(JSON.parse(data).length, 5);
    assert.deepEqual(JSON.parse(data)[0], { keyword: '일반', searchType: 'auto', isTarget: false });
});

test('검색 준비는 익명으로 한 번만 요청하고 실패해도 다음 검색을 막지 않는다', async () => {
    let now = 0;
    const calls = [];
    const context = vm.createContext({
        portfolioDemo: false, scheduleCatalogAppCheck() {},
        performance: { now: () => now }, AbortSignal,
        fetch: async (url, options) => { calls.push({ url, options }); throw Error('offline'); },
    });
    vm.runInContext(backendSource.slice(backendSource.indexOf('let lastSearchWarmup'), backendSource.indexOf('function readAuthEnvironment')), context);
    assert.equal(context.prepareSearchServer(), undefined);
    context.prepareSearchServer();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/api/v2/environment?prepare=search');
    assert.equal(calls[0].options.credentials, 'omit');
    assert.equal(calls[0].options.referrerPolicy, 'no-referrer');
    assert.equal(calls[0].options.headers, undefined);
    now = 60001;
    context.prepareSearchServer();
    assert.equal(calls.length, 2);
});

function fixture(names = [], numbers = [], owned = []) {
    const context = vm.createContext({ CatalogFilters, URLSearchParams, normalizeStr: norm, searchSequence: 1,
        findCidByNameOrNo: () => null, getCardNameByNumber: () => '', cidMetaMemoryCache: new Map(),
        ClientCache: { registerCid() {} },
        mergeCardMetaToCache(cid, data) { context.cidMetaMemoryCache.set(String(cid), { info: data.rawSlot, cachedAt: Date.now() }); },
        CardDataStore: { allCardNamesNormalized: names.map(original => ({ original, normalized: norm(original), chosung: norm(original) })), allCardNumbers: numbers },
        cardCacheInstance: { getOwnedNamesSet: () => new Set(owned), getOwnedNumbersSet: () => new Set(owned),
            getAllNamesNormalized: () => [], getOwnedNumbers: () => [], getInventory: () => [] },
        Hangul: { search: (text, query) => text.indexOf(query) },
    });
    vm.runInContext(source, context);
    return context;
}

test('번호는 공백을 제외한 6자부터, 이름은 길이와 무관하게 검색한다', () => {
    const c = fixture(['ABCDE 카드'], ['ABCDE-001']);
    assert.deepEqual(Array.from(c.collectCatalogMatches('ABCDE'), x => x.type), ['name']);
    assert.deepEqual(Array.from(c.collectCatalogMatches(' ABCDE- '), x => x.val), ['ABCDE-001']);
});

test('Supabase 미매칭 보유량은 동명 카드 후보 순서가 바뀌어도 별도로 유지한다', () => {
    const c = fixture();
    const owned = ['동명 카드', 'SET-001', '1', 2, '서랍', '1', '7'];
    const unmatched = ['동명 카드', 'SET-001', '원문', 4, '상자', '1', null];
    c.AppBackend = { id: 'supabase' };
    c.cardCacheInstance.getInventory = () => [owned, unmatched];
    c.cardCacheInstance._ownedByCid = new Map([['7', [owned]]]);
    c.findCidByNameOrNo = () => assert.fail('표시값으로 CID를 추정했다');
    const cards = ['7', '8'].map(cid => ({ cid, name: '동명 카드', number: 'SET-001' }));
    for (const candidates of [cards, cards.toReversed()]) {
        const indexes = c.getCatalogQuantityIndexes(candidates);
        assert.equal(indexes.quantities.size, 1);
        assert.equal(indexes.quantities.get('7'), 2);
        assert.equal(indexes.numberQuantities.get(norm('SET-001')), 4);
    }
    vm.runInContext(appSource.slice(appSource.indexOf('function getInventoryRowsByCidOrName('),
        appSource.indexOf('function refreshCurrentSearchResult(')), c);
    assert.deepEqual(Array.from(c.getInventoryRowsByCidOrName('7', '동명 카드', 'SET-001')), [owned]);
    assert.deepEqual(Array.from(c.getInventoryRowsByCidOrName('8', '동명 카드', 'SET-001')), []);
    assert.deepEqual(Array.from(c.getInventoryRowsByCidOrName(null, '동명 카드', 'SET-001')), [unmatched]);
});

test('일반 검색 응답은 검색어와 카드 캐시만 갱신한다', () => {
    const c = fixture();
    const owned = { cid: '7', localizations: [{ name: '보유 카드' }], printings: [{ number: 'TEST-001' }] };
    const result = { cid: '42', localizations: [{ name: '검색 카드' }], matchedNumbers: ['TEST-042'] };
    const updates = [];
    Object.assign(c, {
        state: { cards: [owned], summaries: new Map() }, cardFor: () => null,
        numberKey: printing => printing.number, metadata: card => ({ name: card.localizations[0].name }),
        updateNormalizedNames: () => updates.push('name'),
        index: () => assert.fail('전체 카탈로그 색인을 다시 만들었다'),
    });
    c.cardCacheInstance.setAllKnownNumbers = () => updates.push('number');
    vm.runInContext(backendSource.slice(backendSource.indexOf(' function searchablePrintings('), backendSource.indexOf(' function registrationPrintings('))
        + backendSource.slice(backendSource.indexOf(' function indexSearchTerms('), backendSource.indexOf(' function index(){'))
        + backendSource.slice(backendSource.indexOf(' function rememberSearchResults('), backendSource.indexOf(' async function searchAutocomplete(')), c);

    c.rememberSearchResults({ cards: [result] });

    assert.deepEqual(Array.from(c.CardDataStore.allCardNames), ['검색 카드', '보유 카드']);
    assert.deepEqual(Array.from(c.CardDataStore.allCardNumbers), ['TEST-042', 'TEST-001']);
    assert.equal(c.cidMetaMemoryCache.get('42').name, '검색 카드');
    assert.deepEqual(updates, ['name', 'number']);
});

test('이름 100개·번호 50개 이후에도 검색하고 보유 우선 순위를 적용한다', () => {
    const names = Array.from({ length: 120 }, (_, i) => `abcdef 카드 ${i}`);
    const numbers = Array.from({ length: 80 }, (_, i) => `ABCDEF-${i}`);
    const c = fixture(names, numbers, [names[119], numbers[79]]);
    const found = c.collectCatalogMatches('abcdef');
    assert.equal(found.length, 200);
    assert.ok(found.slice(0, 2).every(x => x.isOwned));
    assert.ok(found.some(x => x.val === numbers[79]));
});

test('번호 목록 갱신 시 정규화 캐시도 새 목록을 따른다', () => {
    const c = fixture([], ['ABCDEF-001']);
    assert.equal(c.collectCatalogMatches('abcdef').length, 1);
    c.CardDataStore.allCardNumbers = ['ABCDEF-002', 'ABCDEF-003'];
    assert.equal(c.collectCatalogMatches('abcdef').length, 2);
});

function useSupabaseSearch(c, search, renderCatalogResults) {
    Object.assign(c, {
        UIStore: { mode: 'search' },
        YgoCardNameAutocomplete: require('../public/card-name-autocomplete.js'),
        renderCatalogResults,
        refreshPublicDataQuietly: async () => {},
        updateSearchHash() {},
        saveRecentSearch() {},
        callApi: () => assert.fail('기존 검색 API를 호출했다'),
        client: { search, state: {}, rememberSearchResults() {} },
        catalogTiming: false,
        clearTimeout,
    });
    vm.runInContext(backendSource.slice(backendSource.indexOf('const CATALOG_SEARCH_PAGE_SIZE ='),
        backendSource.indexOf('const suggestionSequences')), c);
    c.AppBackend = { id: 'supabase', loadCatalog: c.loadCatalog };
}

test('Enter는 현재 입력에서 미리 시작한 정식 요청을 재사용한다', async () => {
    const c = fixture();
    const input = { value: '카드 이' };
    const requests = [], indexed = [], opened = [];
    const timers = new Map();
    useSupabaseSearch(c, (query, options) => new Promise(resolve => requests.push({ query, options, resolve })),
        () => assert.fail('일반 검색 목록이 열렸다'));
    Object.assign(c, { AbortController, document: { activeElement: input },
        setTimeout: (task, delay) => { timers.set(delay, task); return delay; }, clearTimeout: id => timers.delete(id),
        SearchNavigation: { showCatalog: () => assert.fail('일반 검색 목록이 열렸다'), openCard: card => opened.push(card.cid) } });
    c.client.rememberSearchResults = result => indexed.push(result);

    c.prepareCatalogSearch(input, { composing: true });
    c.prepareCatalogSearch(input, { suggestionReady: true });
    assert.deepEqual([...timers.keys()], []);
    c.prepareCatalogSearch(input);
    assert.equal(requests.length, 0);
    c.prepareCatalogSearch(input, { suggestionReady: true });
    c.prepareCatalogSearch(input, { suggestionReady: true });
    assert.equal(requests.length, 1);
    assert.equal(timers.has(180), false);
    assert.equal(requests[0].options.updateIndex, false);
    assert.deepEqual(indexed, []);
    assert.deepEqual(opened, []);

    const pending = c.showCatalogSearch(input.value, 'auto', 1, false);
    c.prepareCatalogSearch(null);
    assert.equal(requests[0].options.signal.aborted, false);
    const result = { cards: [{ cid: '42', name: '카드 이름', matchedNames: ['카드 이름'], matchedNumbers: [] }], next: null };
    requests[0].resolve(result);
    await pending;
    assert.equal(requests.length, 1);
    assert.deepEqual(indexed, [result]);
    assert.deepEqual(opened, ['42']);
});

test('공개 미리 조회는 세션 변경 시 재사용하고 입력·지역 변경 또는 실패 시 다시 조회한다', async t => {
    for (const reason of ['입력 변경', '요청 실패', '지역 변경', '세션 변경']) await t.test(reason, async () => {
        const c = fixture();
        const input = { value: '카드 A' };
        const requests = [], applied = [];
        const timers = new Map();
        useSupabaseSearch(c, async (query, options) => {
            requests.push({ query, options });
            if (requests.length === 1 && reason === '요청 실패') throw new Error(reason);
            return { cards: [], next: null, requestNumber: requests.length };
        }, () => {});
        Object.assign(c, { AbortController, document: { activeElement: input },
            setTimeout: (task, delay) => { timers.set(delay, task); return delay; }, clearTimeout: id => timers.delete(id) });
        c.client.rememberSearchResults = result => applied.push(result.requestNumber);
        c.prepareCatalogSearch(input);
        timers.get(180)();
        if (reason === '입력 변경') { input.value = '카드 B'; c.prepareCatalogSearch(input); }
        if (reason === '지역 변경') c.UIStore.currentRegion = 'ja';
        if (reason === '세션 변경') Object.assign(c.client.state, { firebaseUser: {}, token: 'synthetic' });
        await c.showCatalogSearch(input.value, 'auto', 1, false);
        if (reason === '세션 변경') {
            assert.equal(requests.length, 1);
            assert.equal(requests[0].options.signal.aborted, false);
            assert.deepEqual(applied, [1]);
            return;
        }
        assert.equal(requests.length, 2);
        assert.equal(requests[0].options.signal.aborted, reason !== '요청 실패');
        assert.equal(requests[1].query, input.value);
        assert.equal(requests[1].options.locale, c.UIStore.currentRegion || 'ko');
        assert.equal(requests[1].options.updateIndex, false);
        assert.deepEqual(applied, [2]);
    });
});

test('Supabase 검색은 다음 페이지를 이어 붙이고 늦은 이전 응답을 화면에 반영하지 않는다', async () => {
    const c = fixture(['카드 A', '카드 B']);
    const replies = [];
    const renders = [];
    useSupabaseSearch(c, (query, { after }) => new Promise(resolve => replies.push({ query, after, resolve })),
        state => renders.push({ query: state.query, pending: state.pending, cids: Array.from(state.items, item => item.cid) }));

    const first = c.showCatalogSearch('카드 A', 'auto', 1, false);
    c.searchSequence = 2;
    const second = c.showCatalogSearch('카드 B', 'auto', 2, false);
    const card = (cid, name) => ({ cid, name, matchedNames: [name], matchedNumbers: [] });
    replies[1].resolve({ cards: [{ ...card('2', '카드 B 본편'), matchedNumbers: ['TEST-B'] }], next: '2' });
    await new Promise(setImmediate);
    assert.deepEqual(replies.map(({ query, after }) => [query, after]), [['카드 A', '0'], ['카드 B', '0'], ['카드 B', '2']]);
    replies[0].resolve({ cards: [card('1', '카드 A')] });
    await first;
    replies[2].resolve({ cards: [card('3', '카드 B 추가 수록')] });
    await second;
    assert.equal(c.lastSearchState.items[0].nameMatch, true);
    assert.equal(c.lastSearchState.items[0].numberMatch, true);
    assert.equal(c.lastSearchState.items[0].number, 'TEST-B');
    assert.deepEqual(renders, [
        { query: '카드 B', pending: false, cids: ['2', '3'] },
    ]);
});

test('여러 결과에서는 전체 페이지에서 정확한 카드명이 한 CID일 때만 이름으로 연다', async t => {
    const other = cid => ({ cid: String(cid), name: '다른 카드', matchedNames: ['카드 AB'], matchedNumbers: ['AB-01'] });
    const exact = { ...other(101), matchedNames: ['카드 A', '카드A'] };
    const first = Array.from({ length: 100 }, (_, i) => other(i + 1));
    for (const [label, pages, shouldOpen, filter = 'auto', query = '카 드a', instant = false] of [
        ['101번째 카드의 다른 언어 이름과 일치', [first, [exact]], true],
        ['첫 페이지 일치 후 부분 일치', [[exact, other(1)], [other(2)]], true, 'name', '카드 A'.normalize('NFD')],
        ['후속 페이지에 동명 카드', [[exact, other(1)], [{ ...exact, cid: '102' }]], false],
        ['번호 전용 검색', [[exact, other(1)]], false, 'number'],
        ['기호 차이', [[exact, other(1)]], false, 'auto', '카드-A'],
        ['초성', [[exact, other(1)]], false, 'auto', 'ㅋㄷ'],
        ['일치 후 조회 실패', [[exact, other(1)], null], false],
        ['주소 복원', [[exact, other(1)]], false, 'auto', '카드 A', true],
    ]) await t.test(label, async () => {
        const c = fixture();
        const opened = [], rendered = [];
        let page = 0;
        useSupabaseSearch(c, async () => {
            const cards = pages[page++];
            if (!cards) throw Error('offline');
            return { cards, next: page < pages.length ? cards.at(-1).cid : null };
        }, state => rendered.push(state.pending));
        c.SearchNavigation = {
            showCatalog(state, render) { render(); },
            openCard(card) { opened.push([card.cid, card.name, card.number]); },
        };
        await c.showCatalogSearch(query, filter, 1, instant);
        assert.equal(page, pages.length);
        assert.deepEqual(opened, shouldOpen ? [['101', '카드 A', null]] : []);
        if (shouldOpen) assert.deepEqual(rendered, []);
        else assert.ok(rendered.includes(false));
    });
});

test('완료된 일반 검색에서만 카드 한 장을 상세로 연다', async t => {
    const card = { cid: '42', name: '카드 이름', matchedNames: ['카드 이름'], matchedNumbers: [] };
    const numbered = { ...card, matchedNames: [], matchedNumbers: ['TEST-KR001'] };
    for (const { label, filter = 'auto', pages, chosen, instant = false, changeOrigin } of [
        { label: '이름', pages: [[card]], chosen: ['카드 이름', 'name'] },
        { label: '번호', pages: [[numbered]], chosen: ['TEST-KR001', 'number'] },
        { label: '이름/번호 조건 적용', filter: 'name', pages: [[card, { ...numbered, cid: '43' }]], chosen: ['카드 이름', 'name'] },
        { label: '같은 카드의 이름·번호가 함께 일치', pages: [[{ ...card, matchedNumbers: numbered.matchedNumbers }]], chosen: ['TEST-KR001', 'number'] },
        { label: '0장', pages: [[]] },
        { label: '다음 페이지까지 2장', pages: [[card], [{ ...card, cid: '43' }]] },
        { label: '다음 페이지 조회 실패', pages: [[card], null] },
        { label: '기존 검색 주소 복원', pages: [[card]], instant: true },
        { label: '모바일 검색 오버레이를 다시 연 경우', pages: [[card]], changeOrigin: { mobileSearchOpen: 2 } },
        { label: '응답 전에 브라우저 뒤로가기', pages: [[card]], changeOrigin: {} },
    ]) await t.test(label, async () => {
        const c = fixture();
        const records = [];
        const displayed = [];
        const replies = [...pages];
        useSupabaseSearch(c, async () => {
            const cards = replies.shift();
            assert.deepEqual(records, [], '조회가 끝나기 전에는 최근 검색을 저장하지 않는다');
            if (changeOrigin) c.history.state = changeOrigin;
            if (!cards) throw new Error('조회 실패');
            return { cards, next: replies.length ? '42' : null };
        }, state => displayed.push(state.pending));
        c.saveRecentSearch = (...entry) => records.push(entry);
        const opened = [];
        c.UIStore.mode = 'home';
        Object.assign(c, { history: { state: { mobileSearchOpen: 1 } }, SearchNavigation: {
            showCatalog(state, render) { c.UIStore.mode = 'search'; render(); },
            openCard(card, fromCatalog) {
                assert.equal(fromCatalog, undefined);
                opened.push([card.cid, card.number]);
                c.saveRecentSearch(card.number || card.name, card.number ? 'number' : 'name', true, card.cid);
            },
        } });

        await c.showCatalogSearch('입력 일부', filter, 1, instant);

        assert.deepEqual(opened, chosen ? [['42', chosen[1] === 'number' ? chosen[0] : null]] : []);
        if (chosen || changeOrigin) assert.deepEqual(displayed, []);
        else assert.ok(displayed.includes(false));
        assert.deepEqual(records, changeOrigin ? [] : chosen ? [[...chosen, true, '42']] : [['입력 일부', filter, false]]);
    });
});

function desktopSearchKeyboardFixture({ hidden = false, active = true, focus = -1, items = [] } = {}) {
    const begin = appSource.indexOf("        searchInput.addEventListener('keydown', function (e) {");
    const end = appSource.indexOf("        searchInput.addEventListener('blur'", begin);
    let keydown;
    const calls = [];
    const input = { value: '입력어', blur() {}, addEventListener(_, fn) { keydown = fn; } };
    const list = { hidden, classList: { contains: () => active }, querySelectorAll: () => items };
    const UIStore = { dropdownFocus: focus };
    vm.runInNewContext(appSource.slice(begin, end), { searchInput: input,
        document: { getElementById: () => list }, UIStore, checkClearBtn() {}, updateHighlight() {},
        getSoleNumberSuggestion: () => null,
        startSearch: (instant, type, target, options) => calls.push([instant, type, target, options?.countConfirmedTerm]) });
    return { input, calls, press: (key, options = {}) => keydown.call(input, { key, preventDefault() {}, ...options }) };
}

test('선택 없음·빈 목록·닫힌 목록·유효하지 않은 선택에서는 Enter로 입력어를 검색한다', () => {
    const items = [{ dataset: { val: '다른 추천', type: 'name', isTarget: 'true' } }];
    for (const options of [{ focus: -1 }, { focus: 0, hidden: true }, { focus: 0, active: false },
        { focus: 4 }, { focus: 0, items: [] }]) {
        const f = desktopSearchKeyboardFixture({ items, ...options });
        f.press('Enter');
        assert.equal(f.input.value, '입력어');
        assert.deepEqual(f.calls, [[false, 'auto', false, true]]);
    }
});

test('키보드로 고른 최근 검색은 일반 검색·상세 검색 구분을 보존한다', () => {
    for (const isTarget of ['false', 'true']) {
        const f = desktopSearchKeyboardFixture({ focus: 0,
            items: [{ dataset: { val: '최근 카드', type: 'name', isTarget } }] });
        f.press('Enter');
        assert.equal(f.input.value, '최근 카드');
        assert.deepEqual(f.calls, [[false, 'name', isTarget === 'true', true]]);
    }
});

test('한글 조합 중 Enter는 선택된 자동완성이나 일반 검색을 실행하지 않는다', () => {
    const f = desktopSearchKeyboardFixture({ focus: 0,
        items: [{ dataset: { val: '선택 카드', type: 'name', isTarget: 'true' } }] });
    f.press('Enter', { isComposing: true });
    assert.equal(f.input.value, '입력어');
    assert.deepEqual(f.calls, []);
});

test('언어·표시 수량은 같은 드롭다운 열기, 닫기, 키보드 선택 동작을 사용한다', () => {
    const frames = [];
    function wrapper() {
        const classes = new Set();
        const button = { attributes: {}, setAttribute(k, v) { this.attributes[k] = v; }, focus() { this.focused = true; } };
        const options = Array.from({ length: 3 }, () => ({ focus() { this.focused = true; }, click() { this.selected = true; } }));
        return { button, options, height: '',
            classList: { contains: x => classes.has(x), add: x => classes.add(x), remove: x => classes.delete(x) },
            style: { setProperty(k, value) { this[k] = value; } },
            querySelector: selector => selector === '.region-capsule' ? button : { scrollHeight: 120 },
            querySelectorAll: () => options };
    }
    const region = wrapper(), size = wrapper();
    const c = vm.createContext({ document: { getElementById: () => region,
        querySelectorAll: () => [region, size].filter(w => w.classList.contains('active')) },
        requestAnimationFrame: fn => frames.push(fn) });
    for (const name of ['closeDropdowns', 'toggleRegionDropdown', 'handleRegionButtonKeydown', 'handleRegionOptionKeydown']) {
        const start = appSource.indexOf(`function ${name}(`);
        const end = appSource.indexOf('\nfunction ', start + 1);
        vm.runInContext(appSource.slice(start, end), c);
    }
    const event = { stopPropagation() {}, preventDefault() {} };
    c.toggleRegionDropdown(event);
    assert.equal(region.button.attributes['aria-expanded'], 'true');
    c.toggleRegionDropdown(event, size);
    assert.equal(region.button.attributes['aria-expanded'], 'false');
    assert.equal(size.button.attributes['aria-expanded'], 'true');
    frames.forEach(fn => fn());
    assert.equal(region.style['--region-dropdown-height'], '0px');
    assert.equal(size.style['--region-dropdown-height'], '120px');
    c.handleRegionButtonKeydown({ ...event, key: 'ArrowDown' }, size);
    assert.equal(size.options[0].focused, true);
    c.handleRegionOptionKeydown({ ...event, key: 'Enter', target: { closest: () => size.options[0] } }, size);
    assert.equal(size.options[0].selected, true);
    c.handleRegionButtonKeydown({ ...event, key: 'Escape' }, size);
    assert.equal(size.button.attributes['aria-expanded'], 'false');
});

function domFixture(mobile = false) {
    const c = fixture();
    class Element {
        constructor(tag) {
            this.tagName = tag.toUpperCase(); this.children = []; this.attributes = {}; this.dataset = {}; this._text = '';
            this.className = ''; this.listeners = {}; this.style = { removeProperty(key) { delete this[key]; } };
            this.classList = { contains: name => this.className.split(' ').includes(name),
                toggle: (name, force) => { const classes = new Set(this.className.split(' ').filter(Boolean));
                    if (force ?? !classes.has(name)) classes.add(name); else classes.delete(name); this.className = [...classes].join(' '); },
                add: (...names) => names.forEach(name => this.classList.toggle(name, true)), remove: name => this.classList.toggle(name, false) };
        }
        set textContent(value) { this._text = String(value); this.replaceChildren(); }
        get textContent() { return this._text + this.children.map(child => child.textContent).join(''); }
        get isConnected() { return this === body || !!this.parentNode?.isConnected; }
        get lastElementChild() { return this.children.at(-1) || null; }
        getBoundingClientRect() { return {left:0,top:0,bottom:100,width:100,height:100}; }
        appendChild(child) { return this.insertBefore(child, null); }
        append(...children) { children.forEach(child => this.appendChild(child)); }
        prepend(...children) { [...children].reverse().forEach(child => this.insertBefore(child, this.children[0] || null)); }
        insertBefore(child, before) {
            child.remove(); const at = before ? this.children.indexOf(before) : -1;
            if (at >= 0) this.children.splice(at, 0, child); else this.children.push(child);
            child.parentNode = this; return child;
        }
        remove() { if (this.parentNode) { this.parentNode.children = this.parentNode.children.filter(child => child !== this); this.parentNode = null; } }
        replaceChildren(...children) { for (const child of [...this.children]) child.remove(); this.append(...children); }
        setAttribute(key, value) { this.attributes[key] = String(value); }
        removeAttribute(key) { delete this.attributes[key]; }
        getAttribute(key) { return this.attributes[key] ?? null; }
        addEventListener(key, listener) { (this.listeners[key] ||= []).push(listener); }
        focus() { c.document.activeElement = this; }
        scrollIntoView() { this.scrolledIntoView = true; }
        contains(node) { return this === node || this.children.some(child => child.contains(node)); }
        querySelectorAll(selector) {
            const found = [];
            const matches = node => selector.startsWith('[data-') ? Object.hasOwn(node.dataset, selector.slice(6,-1).replace(/-([a-z])/g,(_,c)=>c.toUpperCase())) : selector.startsWith('.') ? node.classList.contains(selector.slice(1))
                : selector.startsWith('#') ? node.id === selector.slice(1) : node.tagName === selector.toUpperCase();
            const visit = node => { for (const child of node.children) { if (matches(child)) found.push(child); visit(child); } };
            visit(this); return found;
        }
        querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
        click(extra = {}) { if (!this.disabled) this.onclick?.({ button: 0, currentTarget: this, target: this, preventDefault() {}, ...extra }); }
    }
    const body = new Element('body'), area = new Element('div'); area.id = 'result-area'; body.appendChild(area);
    const html = new Element('html'); if (mobile) html.classList.add('is-mobile-device');
    const document = { body, documentElement: html, activeElement: body,
        createElement: tag => new Element(tag), createElementNS: (_,tag) => new Element(tag), getElementById: id => body.querySelector(`#${id}`), addEventListener() {} };
    Object.assign(c, { document, requestAnimationFrame: callback => callback(), updateSearchHash() {}, closeDropdowns() {},
        openManagedSheet(root) { root.hidden = false; }, closeManagedSheet(root) { root.hidden = true; },
        saveRecentSearch() {}, renderTargetByCid() {}, startSearch() {} });
    const state = { type: 'broad', items: Array.from({ length: 65 }, (_, i) => ({ cid: String(i), name: `카드 ${i}`, nameMatch: i < 25, numberMatch: i >= 25 })),
        query: '카드', filter: 'auto', page: 2, pageSize: 20, pending: false };
    c.matchKorean = (text,query) => norm(text).includes(norm(query));
    vm.runInContext(fs.readFileSync(path.join(__dirname,'../public/filter-editor.js'),'utf8'),c);
    vm.runInContext(fs.readFileSync(require.resolve('../public/help-button.js'), 'utf8'), c);
    c.renderCatalogResults(state);
    return { c, area, body, state };
}

test('필터·표시 수량을 변경해도 toolbar/status/현재 행 DOM과 편집기는 유지한다', () => {
    const { c, area, body, state } = domFixture();
    const toolbar = area.querySelector('.catalog-search-toolbar'), status = area.querySelector('.catalog-search-progress');
    assert.equal(area.querySelector('.catalog-search-list').children.length, 20);
    assert.equal(c.applyCatalogFilter(state, 'target', ['name']), null);
    assert.equal(state.page, 1); assert.equal(state.filter, 'name');
    assert.equal(area.querySelector('.catalog-search-toolbar'), toolbar);
    assert.equal(area.querySelector('.catalog-search-progress'), status);
    const link = area.querySelector('.catalog-search-row');
    const trigger = area.querySelector('.catalog-search-chip__edit');
    trigger.click();
    const editor = body.querySelector('#catalog-filter-editor');
    const checkbox = editor.querySelector('input'); checkbox.focus();
    c.renderCatalogResults(state);
    assert.equal(editor.querySelector('input'), checkbox); assert.equal(c.document.activeElement, checkbox);
    assert.equal(area.querySelector('.catalog-search-row'), link);
    toolbar.querySelector('.region-dropdown-list').children[1].click();
    assert.equal(state.pageSize, 50); assert.equal(state.page, 1);
    assert.equal(area.querySelector('.catalog-search-list').children.length, 25);
    assert.equal(area.querySelector('.catalog-search-page').tagName, 'SPAN');
});

test('전체 후보를 필터링하며 미확정 항목은 0건 확정 안내에 섞지 않는다', () => {
    const { c, area, state } = domFixture();
    for (const item of state.items.slice(40)) c.cidMetaMemoryCache.set(item.cid, { info: { 10: 0, 13: 1 } });
    c.applyCatalogFilter(state, 'attribute', ['light']);
    state.pending = true; c.renderCatalogResults(state);
    assert.equal(area.querySelector('.catalog-search-total').textContent, '확인된 25장');
    assert.equal(area.querySelector('.catalog-search-list').children.length, 20);
    assert.match(area.querySelector('.catalog-search-loading').textContent, /40장 대기/);
    assert.equal(area.querySelector('.catalog-search-list').getAttribute('aria-busy'), 'true');
    state.pending = false; state.error = 'failed'; c.renderCatalogResults(state);
    assert.match(area.querySelector('.catalog-search-progress').textContent, /40장의 조건 확인 불가/);
    assert.equal(area.querySelector('.catalog-search-list').getAttribute('aria-busy'), 'false');
});

for (const mobile of [false, true]) {
    test(`${mobile ? '모바일' : '데스크톱'} 조회 중에는 필터 자리의 live 안내만 표시하고 완료·실패 후 같은 칩으로 복구한다`, () => {
        const { c, area, body, state } = domFixture(mobile);
        c.applyCatalogFilter(state, 'target', ['name']);
        const filterArea = area.querySelector('.catalog-search-filter-area');
        const desktopChips = area.querySelector('.catalog-search-filters');
        const mobileChips = area.querySelector('.catalog-search-filters--mobile');
        const activeChips = mobile ? mobileChips : desktopChips;
        const trigger = activeChips.querySelector('.catalog-search-chip__edit');
        const loading = area.querySelector('.catalog-search-loading');
        const status = area.querySelector('.catalog-search-progress');
        const storedFilters = JSON.stringify(state.filters);
        const storedAdded = JSON.stringify(state.addedFilters);
        assert.ok(filterArea.contains(desktopChips) && filterArea.contains(mobileChips));
        assert.equal(loading.parentNode, filterArea, '진행 안내가 필터 컨트롤과 같은 영역을 사용한다');
        assert.equal(loading.getAttribute('role'), 'status');
        assert.equal(loading.getAttribute('aria-live'), 'polite');
        assert.equal(loading.hidden, true);

        for (const error of ['', '조회 실패']) {
            state.error = ''; state.pending = true; c.renderCatalogResults(state);
            assert.equal(desktopChips.hidden, true);
            assert.equal(mobileChips.hidden, true);
            assert.equal(loading.hidden, false);
            assert.equal(status.hidden, true, '필터 자리 아래에 별도 진행 안내를 중복하지 않는다');
            assert.match(loading.textContent, /확인 중/);
            assert.equal(area.querySelector('.catalog-search-list').getAttribute('aria-busy'), 'true');
            for (let node = loading; node; node = node.parentNode) {
                assert.notEqual(node.getAttribute('aria-busy'), 'true', 'live 안내는 갱신을 기다리는 결과 목록 밖에 둔다');
            }
            trigger.click();
            c.openCatalogFilterEditor(state, 'add', trigger);
            assert.ok(!body.querySelector('#catalog-filter-editor') || body.querySelector('#catalog-filter-editor').hidden);
            assert.match(c.applyCatalogFilter(state, 'target', ['number']), /확인.*뒤/);
            assert.equal(JSON.stringify(state.filters), storedFilters);
            assert.equal(JSON.stringify(state.addedFilters), storedAdded);

            state.pending = false; state.error = error; c.renderCatalogResults(state);
            assert.equal(loading.hidden, true);
            assert.equal(desktopChips.hidden, false);
            assert.equal(mobileChips.hidden, false);
            assert.equal(activeChips.querySelector('.catalog-search-chip__edit'), trigger);
            assert.equal(JSON.stringify(state.filters), storedFilters);
            assert.equal(JSON.stringify(state.addedFilters), storedAdded);
            assert.equal(status.hidden, false);
            assert.equal(status.classList.contains('visually-hidden'), !error);
            if (error) assert.match(status.textContent, /확인하지 못/);
            trigger.click();
            assert.equal(body.querySelector('#catalog-filter-editor').hidden, false, '완료와 실패 후 모두 편집을 다시 열 수 있다');
            c.closeCatalogFilterEditor();
        }
    });
}

test('필터 초안은 닫기로 버리고 적용으로만 확정하며 대상이 없으면 적용 불가', () => {
    const {c,body,area,state}=domFixture(); const trigger=area.querySelector('.catalog-search-chip__edit');trigger.click();
    const editor=body.querySelector('#catalog-filter-editor');let inputs=editor.querySelectorAll('input');
    inputs[0].checked=false;inputs[0].onchange();c.closeCatalogFilterEditor();
    assert.deepEqual(Array.from(state.filters.target),['name','number']);
    trigger.click();inputs=editor.querySelectorAll('input');inputs[1].checked=false;inputs[1].onchange();
    const apply=editor.querySelector('.ui-overlay__footer').children[0];apply.click();assert.deepEqual(Array.from(state.filters.target),['name']);
    trigger.click();const header=editor.querySelector('.ui-overlay__header');header.children[1].children[0].click();
    assert.deepEqual(Array.from(state.filters.target),['name']);assert.equal(apply.disabled,true);
    assert.equal(editor.querySelector('.ui-overlay__footer').children.length,1);
});
test('모바일 특성은 별도 편집창이며 다른 종류의 적용값을 유지한다',()=>{
 const {c,body,area,state}=domFixture(true);const chips=area.querySelector('.catalog-search-filters--mobile');
 assert.equal(chips.children.length,11);
 c.applyCatalogFilter(state,'monster',{values:['effect'],operator:'and'});
 const trigger=chips.children.find(node=>node.dataset.filterKey==='spell').children[0];c.openCatalogFilterEditor(state,'spell',trigger);
 const editor=body.querySelector('#catalog-filter-editor');const inputs=editor.querySelectorAll('input');const quick=inputs.find(input=>input.value==='quick');quick.checked=true;quick.onchange();
 editor.querySelector('.ui-overlay__footer').children[0].click();
 assert.deepEqual(Array.from(state.filters.spell.values),['quick']);assert.deepEqual(Array.from(state.filters.monster.values),['effect']);
 c.applyCatalogFilter(state,'kind',['spell']);assert.deepEqual(chips.children.map(node=>node.dataset.filterKey),['target','kind','spell']);
 c.applyCatalogFilter(state,'kind',['monster']);assert.ok(chips.children.some(node=>node.dataset.filterKey==='monster'));assert.deepEqual(Array.from(state.filters.monster.values),['effect']);
});

test('데스크톱 칩 삭제와 기본 대상 초기화는 즉시 적용하고 수정키 링크 클릭은 그대로 둔다', () => {
    const { c, area, state } = domFixture();
    c.applyCatalogFilter(state, 'kind', ['monster']);
    c.applyCatalogFilter(state, 'attribute', ['dark']);
    c.applyCatalogFilter(state, 'kind', ['spell']);
    const chips = area.querySelector('.catalog-search-filters').querySelectorAll('.catalog-search-chip');
    const attribute = chips.find(chip => chip.dataset.filterKey === 'attribute');
    assert.equal(attribute.children[0].disabled, true);
    assert.equal(!!attribute.hidden, false, '데스크톱은 비활성 필터를 숨기지 않는다');
    attribute.children[1].click();
    assert.deepEqual(Array.from(state.filters.attribute), []); assert.equal(state.addedFilters.includes('attribute'), false);
    c.applyCatalogFilter(state, 'kind', []);
    c.applyCatalogFilter(state, 'target', ['name']);
    area.querySelector('.catalog-search-chip__remove').click();
    assert.deepEqual(Array.from(state.filters.target), []);
    const link = area.querySelector('.catalog-search-row'); let prevented = false;
    link.click({ ctrlKey: true, preventDefault() { prevented = true; } }); assert.equal(prevented, false);
    assert.match(link.href, /^#search\?cid=/);
});

test('Supabase 검색에서 실패한 부분 캐시와 값이 없는 완료 응답을 구분한다', async () => {
    const c = fixture(['카드 A']);
    const searchState = { type: 'broad', query: '카드 A', items: [], pending: true, error: '' };
    c.cidMetaMemoryCache.set('7', { info: { 10: 0 }, cachedAt: Date.now() });
    const state = CatalogFilters.create(); state.attack = { from: 0, to: 0 };
    const card = { cid: '7', nameMatch: true };
    let fails = true;
    Object.assign(c, {
        lastSearchState: searchState, state: { summaries: new Map() },
        cardFor: () => null, metadata: value => ({ info: value.info }), indexSearchTerms() {},
        api: async url => {
            assert.match(url, /^search\?/);
            if (fails) throw new Error('합성 검색 오류');
            return { cards: [{ cid: '7', name: '카드 A', matchedNames: ['카드 A'], matchedNumbers: [], info: { 10: 0 } }] };
        },
    });
    vm.runInContext(backendSource.slice(backendSource.indexOf(' async function search('),
        backendSource.indexOf(' async function searchAutocomplete(')), c);
    useSupabaseSearch(c, c.search, () => {});
    c.client.rememberSearchResults = c.rememberSearchResults;
    const evaluate = () => CatalogFilters.evaluate(card, state, c.getCatalogNormalizedMeta(card));
    assert.equal(evaluate(), 'pending');
    await c.resumeCatalogSearch(searchState, 1);
    assert.match(searchState.error, /일부 카드/);
    assert.equal(evaluate(), 'pending');
    fails = false;
    await c.resumeCatalogSearch(searchState, 1);
    assert.equal(searchState.error, '');
    assert.equal(evaluate(), 'miss');
});

test('목록 복귀 후 미완료 조회를 재개해도 적용 필터·페이지·표시 수량을 초기화하지 않는다', async () => {
    const c = fixture(Array.from({ length: 65 }, (_, i) => `카드 ${i}`));
    const state = { type: 'broad', query: '카드', items: [], filters: CatalogFilters.create(), addedFilters: ['target', 'kind'],
        page: 2, pageSize: 50, pending: true };
    state.filters.kind = ['monster'];
    const renders = [];
    c.lastSearchState = state;
    const cursors = [];
    useSupabaseSearch(c, async (query, { after }) => {
        assert.equal(query, '카드');
        cursors.push(after);
        const offset = Number(after);
        return { cards: Array.from({ length: after === '0' ? 40 : 25 }, (_, i) =>
            ({ cid: String(offset + i + 1), name: `카드 ${offset + i}`, matchedNames: ['카드'], matchedNumbers: [] })),
            next: after === '0' ? '40' : null };
    }, value => renders.push(value.items.length));
    await c.resumeCatalogSearch(state, 1);
    assert.deepEqual(state.filters.kind, ['monster']); assert.equal(state.page, 2); assert.equal(state.pageSize, 50);
    assert.equal(state.items.length, 65); assert.equal(state.pending, false);
    assert.deepEqual(cursors, ['0', '40']); assert.deepEqual(renders, [40, 65, 65]);
});

test('발매 지역을 바꾸면 같은 검색어를 다시 조회하고 필터와 페이지를 유지한다', async () => {
    const { c, area, state } = domFixture();
    state.catalogRegion = 'en';
    state.query = 'blue';
    state.filters.target = ['name'];
    c.lastSearchState = state;
    const previousToolbar = area.querySelector('.catalog-search-toolbar');
    const requests = [];
    const render = c.renderCatalogResults;
    useSupabaseSearch(c, async (query, { locale, after }) => {
        requests.push([query, locale, after]);
        const cards = Array.from({ length: 20 }, (_, i) => ({
            cid: String(Number(after) + i + 1), name: '青眼' + (Number(after) + i + 1),
            matchedNames: ['blue'], matchedNumbers: []
        }));
        return { cards, next: after === '0' ? '20' : null };
    }, render);
    c.UIStore.currentRegion = 'ja';
    c.document.documentElement.lang = 'ja';
    await c.resumeCatalogSearch(state, 1);
    assert.deepEqual(requests, [['blue', 'ja', '0'], ['blue', 'ja', '20']]);
    assert.notEqual(area.querySelector('.catalog-search-toolbar'), previousToolbar);
    assert.deepEqual(state.filters.target, ['name']);
    assert.equal(state.page, 2);
    assert.equal(state.items[20].name, '青眼21');
});

test('카드 검색 보유 배지는 0부터 x수량으로 갱신하고 검색 총수와 구분한다', () => {
    const { c } = domFixture();
    const items = [{ cid: '7', name: '카드' }];
    const view = { rows: new Map(), list: c.document.createElement('ul') };
    for (const qty of [0, 1, 12, 0]) {
        const inventory = qty ? [['카드', 'TEST', 'N', qty, 'A', '', '7']] : [];
        c.updateCatalogRows({ items }, view, items, inventory);
        assert.equal(view.list.querySelector('.catalog-search-quantity').textContent, 'x' + qty);
    }
});

test('CID를 확인하지 못한 로컬 후보를 확정 카드 총수로 표시하지 않는다', () => {
    const { c, area, state } = domFixture();
    state.items = [{ cid: '7', name: '연결된 카드', nameMatch: true }, { cid: null, name: '미확인 이름', nameMatch: true }];
    state.error = '부분 실패'; state.page = 1;
    c.renderCatalogResults(state);
    assert.equal(area.querySelector('.catalog-search-total').textContent, '확인된 1장');
    assert.match(area.querySelector('.catalog-search-progress').textContent, /미확인 후보 1개/);
    assert.equal(area.querySelector('.catalog-search-list').children.length, 2, '필터 없는 로컬 후보는 계속 표시');
});


test('정상 확정 총수의 live 상태는 시각적으로 중복하지 않고 진행·오류 때만 노출한다', () => {
    const { c, area, state } = domFixture();
    const status = area.querySelector('.catalog-search-progress');
    assert.equal(status.classList.contains('visually-hidden'), true);
    assert.equal(status.getAttribute('role'), 'status');
    assert.equal(status.getAttribute('aria-live'), 'polite');
    assert.equal(status.textContent, '총 65장');
    state.pending = true; c.renderCatalogResults(state);
    assert.equal(status.hidden, true);
    assert.equal(area.querySelector('.catalog-search-loading').hidden, false);
    assert.match(area.querySelector('.catalog-search-loading').textContent, /확인 중/);
    state.pending = false; state.error = '조회 실패'; c.renderCatalogResults(state);
    assert.equal(status.hidden, false);
    assert.equal(status.classList.contains('visually-hidden'), false);
    state.error = ''; c.renderCatalogResults(state);
    assert.equal(status.classList.contains('visually-hidden'), true);
});


test('특성 OR/AND 스위치는 적용 전 초안에만 반영하고 기존 입력 노드를 유지한다',()=>{
 const {c,body,area,state}=domFixture(true);c.openCatalogFilterEditor(state,'monster',area.querySelector('.catalog-search-chip__edit'));
 const editor=body.querySelector('#catalog-filter-editor');const toggle=editor.querySelectorAll('input').find(input=>input.getAttribute('role')==='switch');
 toggle.focus();toggle.checked=true;toggle.onchange();assert.equal(c.document.activeElement,toggle);assert.equal(state.filters.monster.operator,'or');
});

function inventoryFixture(mobile=false) {
 const {c,body}=domFixture(mobile);
 c.IllustrationImages=require('../public/illustration-images.js');
 const illustrationStart=appSource.indexOf('function formatInventoryIllustration(');
 vm.runInContext(appSource.slice(illustrationStart,appSource.indexOf('\n}',illustrationStart)+2),c);
 for (const id of ['inventory-filter-popup','mobile-grid-filter-sheet','grid-filter-sheet-overlay']) {const root=c.document.createElement('section');root.id=id;body.append(root);}
 c.inventoryGridState={allData:[['백룡','SDK-001','UR',1,'A','기본'],['흑룡','SDK-002','SR',10,'B','2nd'],['백룡','SDK-001','UR',2,'B','기본']],filters:{},sort:{colIndex:1,dir:'asc'}};
 c.getLocalizedRarity=value=>value;c.startGridRendering=()=>{c.renderCount=(c.renderCount||0)+1;};
 c.AppOverlays={openPopup(root){root.hidden=false;},closePopup(root){root.hidden=true;}};
 const start=appSource.indexOf('let inventoryFilterEditor = null;'),end=appSource.indexOf('function switchToMode(',start);
 vm.runInContext(appSource.slice(start,end),c);
 const filterStart=appSource.indexOf('function applyGridFiltersAndSort('),filterEnd=appSource.indexOf('function renderInventoryListTable()',filterStart);
 vm.runInContext(appSource.slice(filterStart,filterEnd),c);return {c,body};
}
test('보유 이름 체크박스는 닫기에 미반영하고 빈 선택과 전체 선택을 구분한다',()=>{
 const {c,body}=inventoryFixture();c.openGridFilter(null,0);
 let root=body.querySelector('#inventory-filter-popup');let inputs=root.querySelectorAll('input');
 inputs.forEach(input=>{input.checked=false;input.onchange?.();});c.closeInventoryFilter();assert.deepEqual(c.inventoryGridState.filters,{});
 c.openGridFilter(null,0);root=body.querySelector('#inventory-filter-popup');inputs=root.querySelectorAll('input');
 inputs.filter(input=>input.type==='checkbox').forEach(input=>{input.checked=false;input.onchange();});
 root.querySelector('#inventory-filter-apply').click();assert.equal(c.inventoryGridState.filters[0].size,0);
 c.applyGridFiltersAndSort();assert.equal(c.inventoryGridState.filteredData.length,0);
 c.openGridFilter(null,0);root=body.querySelector('#inventory-filter-popup');root.querySelector('header').children[1].children[1].click();root.querySelector('#inventory-filter-apply').click();assert.equal(c.inventoryGridState.filters[0],undefined);
});
test('보유 필터 정렬 버튼은 후보의 숫자 순서를 바꾸고 적용 때만 목록 정렬을 확정한다',()=>{
 const {c,body}=inventoryFixture();c.openGridFilter(null,3);const root=body.querySelector('#inventory-filter-popup'),sort=root.querySelector('header').children[1].children[0];
 sort.click();sort.click();assert.deepEqual(root.querySelectorAll('.filter-option-item').map(row=>row.textContent),['10','2','1']);
 assert.equal(c.inventoryGridState.sort.colIndex,1);root.querySelector('#inventory-filter-apply').click();assert.equal(c.inventoryGridState.sort.colIndex,3);assert.equal(c.inventoryGridState.sort.dir,'desc');
 c.applyGridFiltersAndSort();assert.deepEqual(Array.from(c.inventoryGridState.filteredData,row=>row[3]),[10,2,1]);
});

test('모바일 보유 필터는 검색란을 목록 아래에 놓고 수량은 정렬만 제공한다',()=>{
 const {c,body}=inventoryFixture(true);c.openGridFilterMobile(0);
 let root=body.querySelector('#mobile-grid-filter-sheet');const group=root.querySelector('[data-selection-group]');
 assert.equal(group.lastElementChild.type,'text');assert.equal(root.querySelectorAll('[role="switch"]').length,0);
 c.closeGridFilterSheet();c.openGridFilterMobile(3);root=body.querySelector('#mobile-grid-filter-sheet');
 assert.equal(root.querySelectorAll('.filter-option-item').length,0);assert.match(root.querySelector('header').textContent,/수량/);
 c.closeGridFilterSheet();c.openGridFilterMobile(5);root=body.querySelector('#mobile-grid-filter-sheet');
 assert.equal(root.querySelector('header').children[1].children.length,2);
});

test('데스크톱 추가 칩은 즉시 표시하고 미적용 상태로 닫으면 제거한다', () => {
    const { c, area, body, state } = domFixture();
    let updates = 0;
    c.AppOverlays = { openPopup() {}, closePopup() {}, updatePopup(panel, update) { updates++; update(); } };
    area.querySelector('.catalog-search-add').click();
    const editor = body.querySelector('#catalog-filter-editor');
    const options = editor.querySelector('.catalog-search-filters');
    assert.ok(options);
    options.querySelectorAll('button').find(button => button.textContent === '몬스터 유형').click();
    assert.equal(updates, 1);
    assert.equal(state.addedFilters.includes('monster'), true);
    assert.deepEqual(Array.from(state.filters.monster.values), []);
    const chip = area.querySelectorAll('.catalog-search-chip').find(node => node.dataset.filterKey === 'monster');
    assert.ok(chip);
    assert.equal(chip.classList.contains('color-tint-neutral'), true);
    const input = editor.querySelector('.filter-option-list').querySelector('input');
    input.checked = true; input.onchange();
    editor.querySelectorAll('button').find(button => button.getAttribute('aria-label') === '필터 편집 닫기').click();
    assert.deepEqual(Array.from(state.filters.monster.values), []);
    assert.equal(state.addedFilters.includes('monster'), false);
    assert.equal(chip.isConnected, false);
});

test('필터 편집 취소는 기존 적용 조건과 칩을 유지하며 숫자 0도 설정으로 취급한다', () => {
    const { c, area, body, state } = domFixture();
    c.applyCatalogFilter(state, 'monster', { values: ['effect'], operator: 'or' });
    c.openCatalogFilterEditor(state, 'monster', area.querySelector('.catalog-search-add'));
    const editor = body.querySelector('#catalog-filter-editor');
    editor.querySelectorAll('button').find(button => button.getAttribute('aria-label') === '초기화').click();
    c.closeCatalogFilterEditor();
    assert.deepEqual(Array.from(state.filters.monster.values), ['effect']);
    assert.equal(state.addedFilters.includes('monster'), true);
    c.applyCatalogFilter(state, 'level', 0);
    c.openCatalogFilterEditor(state, 'level', area.querySelector('.catalog-search-add'));
    c.closeCatalogFilterEditor();
    assert.equal(state.filters.level, 0);
    assert.equal(state.addedFilters.includes('level'), true);
    c.openCatalogFilterEditor(state, 'target', area.querySelector('.catalog-search-add'));
    c.closeCatalogFilterEditor();
    assert.equal(state.addedFilters.includes('target'), true);
});

test('모바일 미설정 필터 종료는 상시 칩과 데스크톱 추가 상태를 제거하지 않는다', () => {
    const { c, area, state } = domFixture(true);
    state.addedFilters.push('monster');
    c.openCatalogFilterEditor(state, 'monster', area.querySelector('.catalog-search-add'));
    c.closeCatalogFilterEditor();
    assert.equal(state.addedFilters.includes('monster'), true);
    assert.equal(area.querySelectorAll('.catalog-search-chip').some(node => node.dataset.filterKey === 'monster' && !node.hidden), true);
});

test('사전 검색은 5초 요청 제한과 완료 후 30초 재사용 기한을 구분한다', async t => {
    for (const elapsed of [5500, 29999, 30000, 'timeout']) await t.test(String(elapsed), async () => {
        const c = fixture(), timers = new Map(), input = { value: '합성 카드' };
        let now = 1000, calls = 0;
        useSupabaseSearch(c, async () => ({ cards: [], next: null, sequence: ++calls }), () => {});
        Object.assign(c, { AbortController, Date: { now: () => now }, document: { activeElement: input },
            setTimeout: (fn, delay) => { timers.set(delay, fn); return delay; }, clearTimeout: id => timers.delete(id) });
        c.prepareCatalogSearch(input);
        timers.get(180)();
        if (elapsed === 'timeout') timers.get(5000)();
        now += 300;
        await vm.runInContext('preparedCatalogSearch.response', c);
        assert.equal(timers.has(5000), false);
        if (elapsed !== 'timeout') now += elapsed;
        const applied = [];
        c.client.rememberSearchResults = result => applied.push(result.sequence);
        await c.showCatalogSearch(input.value, 'auto', 1, false);
        assert.equal(calls, elapsed < 30000 ? 1 : 2);
        assert.deepEqual(applied, [calls]);
    });
});
