'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isolatedBrowserTest } = require('./fixtures/browser-test.cjs');
const test = isolatedBrowserTest({ headless: true, args: ['--no-sandbox'] });

const source = fs.readFileSync(path.join(__dirname, '../public/script.js'), 'utf8');
function functionSource(name) {
    const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, 'm'));
    assert.ok(start >= 0, name);
    const rest = source.slice(start);
    return rest.slice(0, rest.indexOf('\n}') + 2);
}
const card = {
    cid: '4007', name: '합성 카드', localizations: [{ locale: 'ko', name: '합성 카드' }],
    printings: [
        { id: '10', pid: '20', locale: 'ko', number: 'TEST-KR001', packName: '첫 팩' },
        { id: '11', pid: '21', locale: 'ko', number: 'TEST-KR002', packName: '둘째 팩' },
        { id: '12', pid: '22', locale: 'ko', number: 'TEST-KR003', packName: '셋째 팩' },
        { id: '13', pid: '23', locale: 'ko', number: 'TEST-KR001', packName: '중복 번호 팩' },
        { id: '14', pid: '24', locale: 'ko', number: null, packName: '번호 없는 팩' },
    ],
    artworks: [1, 3, 9].map(ciid => ({ id: String(ciid), locales: ['ko'],
        sources: [{ id: String(ciid), locale: 'ko', ciid, imageCiid: ciid, imageVariant: 'base', released: true }] })),
    variants: [
        { id: '30', printingId: '10', rarityId: '1', artworkId: '1' },
        { id: '31', printingId: '11', rarityId: '2', artworkId: '3' },
        { id: '32', printingId: '11', rarityId: '3', artworkId: '9' },
        { id: '33', printingId: '12', rarityId: '3', artworkId: '9' },
        { id: '34', printingId: '13', rarityId: '3', artworkId: '9' },
        { id: '35', printingId: '14', rarityId: '2', artworkId: '3' },
    ], rarities: [],
};
const lookupSource = fs.readFileSync(path.join(__dirname, '../public/registration-lookup.js'), 'utf8');
const lookupStart = lookupSource.indexOf('    async function loadPackCards(');
const lookupEnd = lookupSource.indexOf('    async function addCards(', lookupStart);
assert.ok(lookupStart >= 0 && lookupEnd > lookupStart);
const photoSource = fs.readFileSync(path.join(__dirname, '../public/photo-card-search.js'), 'utf8');
const photoStart = photoSource.indexOf('    async function finishRegistration()');
const photoEnd = photoSource.indexOf('\n    function render()', photoStart);
assert.ok(photoStart >= 0 && photoEnd > photoStart);
const finishPhotoRegistration = photoSource.slice(photoStart, photoEnd).trim();

const rarityCard = { ...card, variants: [...card.variants,
    { id: '36', printingId: '11', rarityId: '4', artworkId: '3' },
    { id: '37', printingId: '11', rarityId: '4', artworkId: '9' },
] };

for (const mobile of [false, true]) test(`등록 선택은 새 수록번호 자료와 화면 언어가 바뀌어도 같은 ID를 보낸다 (${mobile ? '모바일' : '데스크톱'})`, async browser => {
    let page;
    try {
        const languageCard = { ...card, artworks: card.artworks.map(art => ({ ...art, sources: [...art.sources,
            { id: `ae-${art.id}`, locale: 'ae', ciid: art.id === '3' ? 9 : art.id === '9' ? 3 : 1 }] })),
        variants: [...card.variants, { id: '36', printingId: '11', rarityId: '2', artworkId: '9' }] };
        page = await createFixture(browser, mobile, { fixtureCard: languageCard });
        await page.addScriptTag({ content: ['selectRegion', 'submitPageEntries', 'requireInventoryReady', 'getDesktopCardData', 'getSelectWrapperState']
            .map(functionSource).join('\n') });
        const posted = await page.evaluate(async ({ languageCard }) => {
            const post = [];
            let submittedSelection;
            const otherCard = { ...languageCard, cid: '4008', name: '같은 번호의 다른 카드',
                printings: [{ ...languageCard.printings[1], id: '21' }], variants: [{ ...languageCard.variants[1], id: '41', printingId: '21' }] };
            const bootstrap = { profile: { userId: 'demo-registration', revision: '0' }, generation: '0', locations: [], items: [], preferences: {} };
            const responses = {
                '/api/v2/environment': { environment: 'demo', authMode: 'demo' },
                '/api/v2/demo/session': { ...bootstrap, token: 'test-only' },
                '/api/v2/bootstrap': { ...bootstrap, profile: { ...bootstrap.profile, revision: '1' } },
                '/api/v2/cards/4008': { card: otherCard },
                '/api/v2/cards/4007': { card: languageCard },
            };
            document.body.insertAdjacentHTML('beforeend', '<div id="home-unauth-content"></div><div id="home-auth-content"></div><span id="region-text"></span>');
            Object.assign(window, { loginInProgress: false, registrationCheckPending: false, serviceLoginFailureCode: null,
                managementRequestPending: false, REGION_KEY: 'test-region',
                UserStore: { settings: {} }, setServiceLoginPending() {}, toggleLoginBtn() {}, checkAndHideInitialLoading() {},
                reportAuthFailure(stage, error) { throw error; },
                applyUserData() {}, updateUserInfoCard() {}, renderLinkedAccounts() {}, syncMembershipHeader() {}, showLoading() {},
                updateFaqLanguage() {}, syncRegionOptionSelection() {}, closeDropdowns() {}, updateTooltipsOnly() {},
                updateRarityInputs() {}, updateMemoryDecodedElements() {}, handleHashChange() {},
                findCidByNameOrNo: () => '',
                async requestManagementOperation(action, payload) {
                    submittedSelection = payload.rows[0]?.[7];
                    await AppBackend.request(action, {}, payload);
                    return null;
                },
                getAppModal: () => ({ close() {} }), showToast() {}, fetch: async (url, options) => {
                    const path = new URL(url, location.href).pathname;
                    if (path === '/api/v2/inventory/add-batch') {
                        post.push(...JSON.parse(options.body).rows);
                        return { ok: true, json: async () => ({ success: true, fromRevision: '0', revision: '1', locations: [], changed: [], operationResults: [] }) };
                    }
                    const body = responses[path];
                    return { ok: Boolean(body), json: async () => body };
                } });
            await AppBackend.signIn();
            const selected = await AppBackend.request('searchCardByName', { cid: languageCard.cid });
            const number = document.querySelector('[data-field="no"]');
            const container = number.parentElement;
            const art = container.querySelector('[data-field="illust"]');
            number.value = 'TEST-KR002';
            applyPageCardDataToRows(selected, container);
            setIllustrationValue(art, '3');
            AppBackend.onSelectionChange(art);
            const before = JSON.parse(container.dataset.cardData).registrationSelection;
            const device = document.documentElement.classList.contains('is-mobile-device') ? 'mobile' : 'desktop';
            const list = document.createElement('div');
            list.id = `${device}-cards-list-general`;
            document.body.append(list);
            list.append(container);
            container.removeAttribute('id');
            container.className = `${device}-info-card`;
            container.dataset.index = '0';
            await AppBackend.request('getCardsMetaBatch', {}, { cids: [otherCard.cid] });
            window.YgoLocales = { regions: { ae: ['en', 'Asia'] } };
            window.YgoI18n = { prepare: async () => ({ locale: 'en', translator: { locale: 'en' } }), apply() {} };
            await selectRegion('ae');
            if (UIStore.currentRegion !== 'ae') throw new Error('지역 변경 실패');
            const after = JSON.parse(container.dataset.cardData).registrationSelection;
            container.insertAdjacentHTML('beforeend', '<input data-field="name"><input data-field="loc" value="합성 보관함"><input data-field="qty" value="1">');
            container.querySelector('[data-field="name"]').value = languageCard.name;
            container.querySelector('[data-field="rare"]').dataset.raw = '2';
            await submitPageEntries();
            return { before, after, slot: getIllustrationValue(art), submittedSelection, post };
        }, { languageCard });
        assert.deepEqual(posted.before, { number: 'TEST-KR002', printingId: '11', artworkId: '3' });
        assert.deepEqual(posted.after, posted.before);
        assert.equal(posted.slot, '9');
        assert.deepEqual(posted.submittedSelection, { printingId: '11', artworkId: '3' });
        assert.deepEqual(posted.post, [{ variantId: '31', location: '합성 보관함', quantity: 1 }]);
    } finally { await page?.close(); }
});

async function createFixture(browser, mobile, { fixtureCard = card } = {}) {
    const page = await browser.newPage({ viewport: { width: mobile ? 390 : 1280, height: 800 } });
    await page.route('https://registration.test/**', route => route.fulfill({ contentType: 'text/html', body: '<html><body></body></html>' }));
    await page.goto('https://registration.test/');
    await page.addStyleTag({ content: fs.readFileSync(path.join(__dirname, '../public/styles/illustration-picker.css'), 'utf8') });
    await page.evaluate(({ card, mobile }) => {
        document.documentElement.classList.toggle('is-mobile-device', mobile);
        document.body.innerHTML = `<div ${mobile ? 'id="mobile-entry-bottom-sheet"' : 'class="desktop-info-card"'}>
            <input data-field="no"><div class="custom-select-wrapper"><input data-field="illust"></div>
            <div class="custom-select-wrapper"><input data-field="rare"></div></div>
            ${mobile ? '<div id="original-row" class="mobile-info-card" hidden></div>' : ''}`;
        Object.assign(window, {
            UIStore: { mode: 'add', currentRegion: 'ko' }, CardDataStore: { masterJSON: {}, allProcessingTypes: [] },
            isAppConfigured: false,
            currentEditingRow: document.getElementById('original-row'), ClientCache: { rebuildMasterIndexes() {}, registerCid() {} },
            cardCacheInstance: { setAllKnownNames() {}, setAllKnownNumbers() {} },
            cidMetaMemoryCache: new Map(), catalogCompleteMetadata: new WeakSet(),
            updateNormalizedNames() {}, updatePackNamesCache() {}, updateInputAutoWidth() {},
            prepareCardIllustrations() {}, handleAddRareChange() {}, renderMobileCards() {}, updateDropdownArrowState() {},
            setupDropdownForField(input, wrapper) {
                if (input.dataset.field === 'illust') setupIllustrationField(wrapper, value => AppBackend.onSelectionChange(value));
            },
            AppOverlays: { openPopup() {}, placePopup() {}, closePopup(panel, done) { done(); } },
            openManagedSheet(sheet, { backdrop, initialFocus }) {
                sheet.hidden = false;
                if (backdrop) backdrop.hidden = false;
                initialFocus.focus();
            },
            closeManagedSheet(sheet, { backdrop, onClose }) {
                sheet.hidden = true;
                if (backdrop) backdrop.hidden = true;
                onClose?.();
            },
            getLocalizedRarity: value => value,
            catalogRequests: 0,
            fetch: async () => { window.catalogRequests++; return { ok: true, json: async () => ({ cards: [card], card, matches: [[card.name, card.cid]], next: null }) }; },
        });
    }, { card: fixtureCard, mobile });
    for (const file of ['backend/inventory-state.js', 'backend/supabase.js', 'illustration-images.js', 'illustration-picker.js']) {
        await page.addScriptTag({ content: fs.readFileSync(path.join(__dirname, '../public', file), 'utf8') });
    }
    await page.addScriptTag({ content: lookupSource.slice(lookupStart, lookupEnd) });
    await page.addScriptTag({ content: ['getActiveContainer', 'getRowFromInput', 'getIllustrationValue', 'setIllustrationValue', 'applyPageCardDataToRows', 'setupIllustrationField', 'openIllustrationPicker', 'fetchCardByName', 'fetchCardByNumber', 'updateSubCellsFromCache', 'setupNumberDropdownAndUnlock', 'resetNameInputForSearchFunc', 'handleCardNoInput'].map(functionSource).join('\n') });
    return page;
}

for (const mobile of [false, true]) test(`사진 등록에서 번호 인식 없이도 처음 본 후보 3개의 그림을 표시한다 (${mobile ? '모바일' : 'PC'})`, async browser => {
    const page = await createFixture(browser, mobile);
    await page.route('**/api/v2/artwork-sources/*.webp', route => route.fulfill({
        contentType:'image/svg+xml', body:'<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32"/></svg>',
    }));
    await page.addScriptTag({ content: photoSource });
    await page.evaluate(card => {
        window.Worker = undefined;
        window.UserStore = {user:{uid:'fixture'}};
        window.checkAuthBeforeAction = () => true;
        window.AppBackend = Object.create(AppBackend, {capabilities:{value:{photoRegistration:true}}});
        window.escapeHTML = s => s;
        window.extractLangData = meta => meta.info[0];
        const matches = ['4007','4008','4009','4010'].map((cid,i) => ({cid,ciid:1,passcode:String(i)}));
        window.callApi = async () => ({success:true,regions:[{matches}]});
        window.details = [];
        window.fetch = async path => {
            if (path === '/api/v2/catalog/registration') return {ok:true,json:async()=>({
                cards:matches.map(({cid}) => ({cid,name:card.name,localizations:card.localizations})),
            })};
            const cid = path.match(/^\/api\/v2\/cards\/(\d+)\?/)[1];
            details.push(cid);
            const source = {...card.artworks[0].sources[0],id:cid};
            return {ok:true,json:async()=>({card:{...card,cid,artworks:[{...card.artworks[0],sources:[source]}]}})};
        };
        const host = document.body.appendChild(document.createElement('main'));
        PhotoCardSearch.openInlineRegistration(host, () => {});
        const canvas = document.createElement('canvas');
        canvas.toBlob(blob => {
            const dt = new DataTransfer();
            dt.items.add(new File([blob],'card.png',{type:'image/png'}));
            const input = host.querySelector('[data-photo-file]');
            input.files = dt.files;
            input.dispatchEvent(new Event('change'));
        });
    }, card);
    await page.locator('[data-analyze]').click({timeout:5000});
    const check = () => page.waitForFunction(() => {
        const imgs = [...document.querySelectorAll('[data-candidate] img')];
        return imgs.length === 3 && imgs.every(img => img.naturalWidth === 32 &&
            img.src.endsWith('/' + img.parentElement.dataset.cid + '.webp'));
    }, null, {timeout:5000});
    await check();
    await page.locator('[data-candidate="1"]').click();
    await check();
    assert.deepEqual(await page.evaluate(() => details.sort()), ['4007','4008','4009']);
});

for (const mobile of [false, true]) test(`수록번호별 일러스트와 선택값·레어도 갱신 (${mobile ? '모바일 시트' : '데스크톱'})`, async browser => {
    let page;
    try {
        page = await createFixture(browser, mobile);
        const initial = await page.evaluate(async () => {
            IllustrationImages.preload = async () => ({ status: 'missing' });
            const byName = await AppBackend.request('searchCardByName', { name: '합성 카드' });
            const initialRequests = catalogRequests;
            const container = document.querySelector('[data-field="no"]').parentElement;
            const no = container.querySelector('[data-field="no"]');
            const illust = container.querySelector('[data-field="illust"]');
            const rare = container.querySelector('[data-field="rare"]');
            const options = input => JSON.parse(input.closest('.custom-select-wrapper').dataset.options).map(option => option.val);
            const apply = (number, data = byName) => { no.value = number; applyPageCardDataToRows(data, container); };
            const snapshot = () => ({ options: options(illust), value: getIllustrationValue(illust),
                rarities: options(rare), rarity: rare.dataset.raw,
                noOption: illust.closest('.custom-select-wrapper').classList.contains('no-option') });
            apply('TEST-KR001 (첫 팩 · ko)');
            const first = snapshot();
            apply('TEST-KR002');
            const multiple = snapshot();
            window.registrationFixture = { apply, snapshot, byName, initialRequests };
            return { first, multiple, all: byName.illustrations };
        });
        const trigger = page.getByRole('button', { name: '일러스트 선택', exact: true });
        assert.equal(await trigger.getAttribute('readonly'), '');
        assert.equal(await trigger.getAttribute('inputmode'), 'none');
        await trigger.focus();
        await trigger.pressSequentially('999');
        assert.equal(await trigger.inputValue(), '');
        await trigger.click();
        assert.deepEqual(await page.locator('.illustration-picker-option').allTextContents(), ['이미지 없음3rd', '이미지 없음9th']);
        await page.getByRole('button', { name: '9th', exact: true }).click();
        await page.waitForFunction(() => !history.state?.illustrationPicker);
        assert.equal(await page.locator('.illustration-picker-root').count(), 0);
        assert.equal(await trigger.inputValue(), '9th');
        assert.equal(await trigger.evaluate(input => document.activeElement === input), true);
        const result = await page.evaluate(async () => {
            const { apply, snapshot, byName, initialRequests } = registrationFixture;
            const selected = snapshot();
            apply('TEST-KR003');
            const retained = snapshot();
            apply('TEST-KR002');
            const restored = snapshot();
            apply('TEST-KR001 (중복 번호 팩 · ko · 13)');
            const pack = snapshot();
            apply('번호 없음 (번호 없는 팩 · ko · 14)');
            const noNumber = snapshot();
            apply('INVALID');
            const invalid = snapshot();
            apply('');
            const empty = snapshot();
            const byNumber = await AppBackend.request('searchCardByNo', { cardNo: 'TEST-KR002' });
            apply(' test-kr002 ', byNumber);
            const direct = snapshot();
            const beforeSelection = { ...byName, illustrations: [] };
            apply('', beforeSelection);
            return { selected, retained, restored, pack, noNumber, invalid, empty, direct,
                explicitEmpty: snapshot(), extraRequests: catalogRequests - initialRequests };
        });
        assert.deepEqual(initial.all, ['1', '3', '9']);
        assert.deepEqual(initial.first.options, ['1']);
        assert.equal(initial.first.value, '1');
        assert.deepEqual(initial.first.rarities, ['1']);
        assert.deepEqual(initial.multiple.options, ['3', '9']);
        assert.equal(initial.multiple.value, '');
        assert.deepEqual(result.selected.rarities, ['3']);
        assert.equal(result.retained.value, '9');
        assert.equal(result.restored.value, '9');
        assert.deepEqual(result.restored.rarities, ['3']);
        assert.deepEqual(result.pack.options, ['9']);
        assert.deepEqual(result.noNumber.options, ['3']);
        for (const value of [result.invalid, result.empty, result.explicitEmpty]) {
            assert.deepEqual(value.options, []);
            assert.equal(value.value, '');
            assert.equal(value.noOption, true);
        }
        assert.deepEqual(result.direct.options, ['3', '9']);
        assert.equal(result.extraRequests, 0);

        // 키보드로 열고 탐색·취소해도 원래 선택값을 보존한다.
        await page.evaluate(() => registrationFixture.apply('TEST-KR002'));
        await trigger.focus();
        await trigger.press('Enter');
        assert.equal(await page.getByRole('button', { name: '3rd', exact: true }).evaluate(button => document.activeElement === button), true);
        await page.keyboard.press('ArrowRight');
        assert.equal(await page.getByRole('button', { name: '9th', exact: true }).evaluate(button => document.activeElement === button), true);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !history.state?.illustrationPicker);
        assert.equal(await trigger.inputValue(), '');
        await trigger.press('Space');
        await page.getByRole('button', { name: '3rd', exact: true }).click();
        await page.waitForFunction(() => !history.state?.illustrationPicker);
        assert.equal(await trigger.inputValue(), '3rd');
        assert.equal(await trigger.getAttribute('data-raw'), '3');
        // 수록번호가 바뀌면 기존 선택창도 닫혀 이전 후보를 선택할 수 없다.
        await trigger.click();
        await page.evaluate(() => registrationFixture.apply('TEST-KR003'));
        await page.waitForFunction(() => !document.querySelector('.illustration-picker-root'));
        await page.waitForFunction(() => !history.state?.illustrationPicker);
        assert.equal(await trigger.inputValue(), '9th');
        await trigger.click();
        assert.equal(await page.locator('.illustration-picker-root').count(), 0);
    } finally { await page?.close(); }
});

// 표시 함수에 바로 자료를 넣지 않고 등록 진입점 → 실제 번호 조회 → 선택창을 연결한다.
// 팩·덱은 같은 행 추가 함수를 쓰고 사진은 기기별 등록 함수를 직접 선택한다.
for (const { entry, mobile, ocr } of [
    { entry: 'general', mobile: false },
    { entry: 'pack', mobile: true },
    { entry: 'deck', mobile: false },
    { entry: 'photo', mobile: false },
    { entry: 'photo', mobile: true },
    ...[false,true].flatMap(mobile => ['TEST-KR001','TEST-KR002','TEST-KR003','TEST-KR999']
        .map(ocr => ({ entry:'photo', mobile, ocr }))),
]) {
    test(`${entry} ${ocr ? "OCR " + ocr : "중복 수록번호 변경 후 실제 일러스트 선택"} (${mobile ? '모바일' : '데스크톱'})`, async browser => {
        let page;
        try {
            page = await createFixture(browser, mobile, { fixtureCard: rarityCard });
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            const initial = await page.evaluate(async ({ card, entry, finishPhotoRegistration, ocr }) => {
                IllustrationImages.preload = async () => ({ status: 'missing' });
                const mobile = document.documentElement.classList.contains('is-mobile-device');
                const container = document.querySelector('[data-field="no"]').parentElement;
                container.className = mobile ? 'mobile-info-card' : 'desktop-info-card';
                container.dataset.index = '0';
                if (mobile) { container.removeAttribute('id'); window.currentEditingRow = null; }
                const no = container.querySelector('[data-field="no"]');
                const noWrap = document.createElement('div');
                noWrap.className = 'custom-select-wrapper'; no.replaceWith(noWrap); noWrap.append(no);
                const name = document.createElement('input'); name.dataset.field = 'name'; container.prepend(name);
                const list = document.createElement('div');
                list.id = `${mobile ? 'mobile' : 'desktop'}-cards-list-general`;
                document.body.append(list); list.append(container);
                const quantity = document.createElement('input'); quantity.dataset.field = 'qty'; container.append(quantity);
                Object.assign(window, {
                    isMobile: () => mobile, updateMobileCardDisplay() {},
                    callApi(action, params, options) {
                        if (action === 'getPackCids') return { cids: [card.cid] };
                        if (action === 'getDeckCards') return { success: true, cards: [{ name: card.name }] };
                        if (action === 'crawlPackCardsBatch') return AppBackend.request(action, params, { ...options,
                            packPage: { cards: [{ ...card, packPrintings: [{ id: '10', uniqueNumber: false }] }], total: 1 } });
                        return AppBackend.request(action, params, options);
                    },
                    lockNameInputAndSetLink(input, value) { input.value = value; },
                    findCidByNameOrNo: () => card.cid, setupCustomDropdown() {}, showLoading() {}, showToast() {},
                    desktopAddEntry: () => container, mobileAddEntry: () => container,
                });
                no.onblur = () => { window.numberLookup = fetchCardByNumber(no, true); };
                if (entry === 'pack' || entry === 'deck') {
                    const signal = new AbortController().signal;
                    const cards = entry === 'pack'
                        ? await loadPackCards({ name: '첫 팩' }, { targetUrl: '20', locale: 'ko' }, signal)
                        : await loadDeckCards({ detailUrl: 'synthetic-deck' }, signal);
                    const handler = entry === 'pack' ? 'fetchCardByNumber' : 'fetchCardByName';
                    const fetchCard = window[handler];
                    let pending;
                    window[handler] = (...args) => (pending = fetchCard(...args));
                    appendCards(cards);
                    if (!pending) throw new Error('등록 행 조회가 시작되지 않았습니다.');
                    await pending;
                    window[handler] = fetchCard;
                } else if (entry === 'photo') {
                    const state = { regions: [{ photoNumbers: ocr ? [ocr] : [], selected: { cardName: card.name, cid: card.cid, ciid: 9 }, manualName: '' }] };
                    // 사진 분석 결과는 합성이고 완료→행 추가→이름 조회→그림 반영은 실제 함수다.
                    await new Function('state', 'root', 'closeRegistrationSheet', `return (${finishPhotoRegistration})()`)(state, window, () => {});
                } else {
                    name.value = card.name;
                    await fetchCardByName(name, true);
                }
                const illustration = container.querySelector('[data-field="illust"]');
                const snapshot = () => ({
                    options: JSON.parse(illustration.closest('.custom-select-wrapper').dataset.options || '[]').map(option => option.val),
                    value: getIllustrationValue(illustration),
                });
                window.entryFixture = { snapshot, illustration, cid: card.cid, requests: catalogRequests };
                window.entryFixture.cardData = () => JSON.parse(container.dataset.cardData);
                const rare = container.querySelector('[data-field="rare"]');
                window.entryFixture.rareSnapshot = () => ({
                    options: JSON.parse(rare.closest('.custom-select-wrapper').dataset.options || '[]').map(option => option.val),
                    value: rare.dataset.raw || '',
                    single: rare.closest('.custom-select-wrapper').classList.contains('single-option'),
                    empty: rare.closest('.custom-select-wrapper').classList.contains('no-option'),
                });
                window.entryFixture.selectRare = value => { rare.value = value; rare.dataset.raw = value; };
                return snapshot();
            }, { card: rarityCard, entry, finishPhotoRegistration, ocr });
            const checkRare = async (options, value) => assert.deepEqual(
                await page.evaluate(() => entryFixture.rareSnapshot()),
                { options, value, single: options.length === 1, empty: options.length === 0 });
            if (ocr) {
                const selected = await page.evaluate(() => entryFixture.cardData().registrationSelection?.printingId);
                if (ocr === 'TEST-KR003') {
                    assert.equal(selected, '12');
                    await checkRare(['3'], '3');
                } else if (ocr === 'TEST-KR002') {
                    assert.equal(selected, '11');
                    await checkRare(['2','3','4'], '');
                } else {
                    assert.equal(selected == null, true);
                    await checkRare([], '');
                }
                assert.equal(await page.locator('[data-field="no"]').evaluate(input =>
                    JSON.parse(input.closest('.custom-select-wrapper').dataset.options).length), card.printings.length);
                assert.deepEqual(errors, []);
                return;
            }
            await checkRare(entry === 'pack' ? ['1'] : [], entry === 'pack' ? '1' : '');
            assert.deepEqual(initial.options, entry === 'pack' ? ['1'] : []);
            if (entry === 'photo') {
                assert.equal(initial.value, '');
                assert.equal(await page.evaluate(() => entryFixture.cardData().photoArtworkId), '9');
            }
            const no = page.locator('[data-field="no"]');
            const chooseNumber = async value => {
                await no.fill(value);
                await no.press('Tab');
                await page.evaluate(() => window.numberLookup);
                return page.evaluate(() => entryFixture.snapshot());
            };
            const matched = await chooseNumber('TEST-KR002');
            assert.deepEqual(matched.options, ['3', '9']);
            const numberOptions = await no.evaluate(input =>
                JSON.parse(input.closest('.custom-select-wrapper').dataset.options));
            assert.deepEqual(numberOptions.map(option => option.val), rarityCard.printings.map(p => 'printing:' + p.id));
            const numberLabels = new Map(numberOptions.map(option => [option.val, option.text]));
            assert.notEqual(numberLabels.get('printing:10'), numberLabels.get('printing:13'));
            if (entry === 'photo') {
                assert.equal(matched.value, '9');
                const data = await page.evaluate(() => entryFixture.cardData());
                assert.deepEqual(data.registrationSelection, { number: 'TEST-KR002', printingId: '11', artworkId: '9' });
                assert.equal(data.photoArtworkId, undefined);
                await checkRare(['3', '4'], '');
            } else {
                await checkRare(['2', '3', '4'], '');
            }
            const trigger = page.getByRole('button', { name: '일러스트 선택', exact: true });
            await trigger.click();
            assert.deepEqual(await page.locator('.illustration-picker-option').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label'))), ['3rd', '9th']);
            await page.getByRole('button', { name: '9th', exact: true }).click();
            await page.waitForFunction(() => !history.state?.illustrationPicker);
            await checkRare(['3', '4'], '');
            await page.evaluate(() => entryFixture.selectRare('4'));
            await trigger.click();
            await page.getByRole('button', { name: '3rd', exact: true }).click();
            await page.waitForFunction(() => !history.state?.illustrationPicker);
            await checkRare(['2', '4'], '4');
            await page.evaluate(() => entryFixture.selectRare('2'));
            await trigger.click();
            await page.getByRole('button', { name: '9th', exact: true }).click();
            await page.waitForFunction(() => !history.state?.illustrationPicker);
            await checkRare(['3', '4'], '');
            assert.deepEqual(await chooseNumber(numberLabels.get('printing:10')), { options: ['1'], value: '1' });
            await checkRare(['1'], '1');
            assert.deepEqual(await chooseNumber('TEST-KR001 (중복 번호 팩 · KO)'), { options: ['9'], value: '9' });
            await checkRare(['3'], '3');
            assert.deepEqual(await chooseNumber('TEST-KR001 (중복 번호 팩 · KO · 13)'), { options: ['9'], value: '9' });
            assert.deepEqual(await chooseNumber(numberLabels.get('printing:14')), { options: ['3'], value: '3' });
            await checkRare(['2'], '2');
            assert.deepEqual((await chooseNumber('TEST-KR002')).options, ['3', '9']);
            assert.equal((await page.evaluate(() => entryFixture.snapshot())).value, '3');
            await checkRare(['2', '4'], '2');
            if (entry === 'photo') {
                const values = await page.evaluate(() => {
                    const { illustration, cid, snapshot } = entryFixture;
                    AppBackend.applyPhotoIllustration(illustration, { cid, ciid: 1 });
                    const rejected = snapshot().value;
                    AppBackend.applyPhotoIllustration(illustration, { cid, ciid: 9 });
                    return { rejected, accepted: snapshot().value };
                });
                assert.deepEqual(values, { rejected: '3', accepted: '9' });
                await checkRare(['3', '4'], '');
            }
            // 다른 번호에서 공백 있는 번호로 바꿔 중복조회 방지에 가려지지 않게 한다.
            // 일반 수록번호에는 실제 입력 정규화도 연결해 붙여넣기를 확인한다.
            await no.evaluate(input => { input.oninput = () => handleCardNoInput(input); });
            for (const padded of [' TEST-KR003', 'TEST-KR003 ', ' TEST-KR003 ']) {
                await chooseNumber('TEST-KR002');
                assert.deepEqual(await chooseNumber(padded), { options: ['9'], value: '9' });
                await checkRare(['3'], '3');
            }
            await no.evaluate(input => { input.oninput = null; });
            for (const [padded, illustration, rarity] of [
                [' TEST-KR001 (첫 팩 · ko) ', '1', '1'],
                [' TEST-KR001 (중복 번호 팩 · KO · 13) ', '9', '3'],
                [' 번호 없음 (번호 없는 팩 · ko) ', '3', '2'],
            ]) {
                await chooseNumber('TEST-KR002');
                assert.deepEqual(await chooseNumber(padded), { options: [illustration], value: illustration });
                await checkRare([rarity], rarity);
            }
            if (entry === 'photo') {
                await chooseNumber(' TEST-KR002 ');
                await page.evaluate(() => AppBackend.applyPhotoIllustration(entryFixture.illustration, { cid: entryFixture.cid, ciid: 9 }));
                await checkRare(['3', '4'], '');
            }
            assert.equal(await page.evaluate(() => catalogRequests - entryFixture.requests), 0);
            assert.deepEqual(await chooseNumber('TEST-KR404 (없는 팩 · ko)'), { options: [], value: '' });
            await checkRare([], '');
            assert.deepEqual(await chooseNumber(''), { options: [], value: '' });
            await checkRare([], '');
            assert.equal(await page.locator('.illustration-picker-root').count(), 0);
            assert.deepEqual(errors, []);
        } finally { await page?.close(); }
    });
}

async function managementFixture(browser, mode) {
    const page = await browser.newPage({ permissions: ['clipboard-read', 'clipboard-write'] });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const root = path.join(__dirname, '../public');
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    await page.route('**/*', route => route.request().url() === 'https://management.test/'
        ? route.fulfill({ contentType: 'text/html', body: html }) : route.abort());
    await page.goto('https://management.test/');
    // 앱 시작과 인증은 건너뛰고 실제 행 생성, 자동완성, 선택창과 재고 캐시를 사용한다.
    for (const file of ['auth-session.js', 'card-name-autocomplete.js', 'illustration-images.js', 'illustration-picker.js', 'help-button.js', 'script.js']) {
        await page.addScriptTag({ path: path.join(root, file) });
    }
    assert.deepEqual(errors, []);
    await page.evaluate(mode => {
        UIStore.mode = mode;
        // 화면 너비가 바뀌면 공지 접근성 처리기도 실행되므로 실제 모달을 유지한다.
        document.body.replaceChildren(document.getElementById(`desktop-cards-list-${mode}`),
            document.getElementById(`mobile-cards-list-${mode}`), document.getElementById('notice-modal'));
        window.callApi = async () => ({ success: true });
        window.AppOverlays = { openPopup() {}, placePopup() {}, closePopup(panel, done) { done(); } };
        IllustrationImages.preloadCard = () => {};
        IllustrationImages.preload = async () => ({ status: 'missing' });
        cardCacheInstance.setInventory([
            ['단일 카드', 'TEST-KR001', 'UR', 5, 'A', '1', '4007', 'i1', 'p1', 'v1', 'a'],
            ['복수 카드', 'TEST-KR002', 'SR', 1, 'A', '1', '4008', 'i2', 'p2', 'v2', 'a'],
            ['복수 카드', 'TEST-KR002', 'SR', 2, 'A', '3', '4008', 'i3', 'p2', 'v3', 'a'],
            ['복수 카드', 'TEST-KR002', 'UR', 3, 'A', '3', '4008', 'i4', 'p2', 'v4', 'a'],
            ['복수 카드', 'TEST-KR002', 'UR', 4, 'B', '3', '4008', 'i5', 'p2', 'v4', 'b'],
        ]);
    }, mode);
    async function addRow() {
        const index = await page.evaluate(() => desktopAddEntry(UIStore.mode).dataset.index);
        return page.locator(`.desktop-info-card[data-index="${index}"]`);
    }
    return { page, addRow, errors };
}

test('데스크톱 이름·번호 자동완성은 온전한 행만 표시하고 방향키도 그 안에서 순환한다', async browser => {
    const { page, addRow, errors } = await managementFixture(browser, 'move');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (const file of ['tokens', 'components', 'field-controls', 'desktop-card-fields']) {
        await page.addStyleTag({ path: path.join(__dirname, '../public/styles', file + '.css') });
    }
    await page.evaluate(() => cardCacheInstance.setInventory(Array.from({ length: 12 }, (_, i) =>
        ['카드 ' + i, 'TEST-KR' + i, 'UR', 5, 'A', '1', String(4007 + i), 'i' + i, 'p' + i, 'v' + i, 'a'])));
    const row = await addRow();
    for (const field of ['name', 'no']) {
        const input = row.locator(`[data-field="${field}"]`);
        await input.fill(field === 'name' ? '카드' : 'TEST');
        const list = page.locator(`.active[data-card-search-field="${field}"]`);
        await list.locator('li').nth(1).waitFor({ timeout: 3000 });
        await list.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
        const metrics = await list.evaluate(el => ({
            rows: el.childElementCount, row: el.firstElementChild.getBoundingClientRect().height,
            height: el.clientHeight, content: el.scrollHeight, border: el.offsetHeight - el.clientHeight,
        }));
        assert.equal(metrics.rows, Math.floor((250 - metrics.border) / metrics.row));
        assert.equal(metrics.height, metrics.content);
        assert.equal(metrics.height, Math.round(metrics.row * metrics.rows));
        await input.press('ArrowUp');
        assert.equal(await list.locator('li:last-child.selected').count(), 1);
        const initial = await list.locator('li').allTextContents();
        await page.evaluate(() => document.documentElement.style.fontSize = '24px');
        await page.waitForFunction(count => {
            const menu = document.querySelector('.active[data-card-search-field]');
            return menu.childElementCount < count && !menu.querySelector('.selected');
        }, metrics.rows, { timeout: 2000 });
        await list.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
        assert.equal(await list.evaluate(el => el.scrollHeight === el.clientHeight), true);
        await page.evaluate(() => document.documentElement.style.removeProperty('font-size'));
        await list.locator('li').nth(metrics.rows - 1).waitFor({ timeout: 2000 });
        assert.deepEqual(await list.locator('li').allTextContents(), initial);
        await input.press('ArrowDown');
        assert.equal(await list.locator('li:first-child.selected').count(), 1);
        await input.press('Escape');
    }
    assert.deepEqual(errors, []);
});

// 일반 input 이벤트는 대문자로 바꾼다. 값 대입 뒤 원문이 남은 경로도 Enter로 확정한다.
async function confirmNumber(row, number) {
    const input = row.locator('[data-field="no"]');
    await input.evaluate((el, value) => { el.value = value; }, number);
    await input.press('Enter');
}

function optionValues(row, field) {
    return row.locator(`[data-card-field="${field}"]`).evaluate(wrapper =>
        JSON.parse(wrapper.dataset.options || '[]').map(option => option.val));
}

for (const mode of ['move', 'discard']) {
    test(`데스크톱·모바일 ${mode} 혼합 번호로 입력 행을 복원해도 재고 선택이 유지된다`, async browser => {
        const { page, errors } = await managementFixture(browser, mode);
        for (const mobile of [false, true]) {
            await page.setViewportSize({ width: mobile ? 390 : 1280, height: 800 });
            const restored = await page.evaluate(mobile => {
                document.documentElement.classList.toggle('is-mobile-device', mobile);
                const render = mobile ? renderMobileCardsFromData : renderDesktopCardsFromData;
                render([{ name: '복수 카드', cardNo: 'Test-kR002', illustration: '3', rarity: 'UR', loc: 'B', qty: 2 }]);
                const row = document.querySelector(mobile ? '.mobile-info-card' : '.desktop-info-card');
                const data = getDesktopCardData(row);
                return [data.cardNo, data.illustration, data.rarity, data.loc, data.qty,
                    data.managementSelection?.variantId, row.querySelector('[data-field="qty"]').max];
            }, mobile);
            assert.deepEqual(restored, ['TEST-KR002', '3', 'UR', 'B', 2, 'v4', '4']);
            // 미디어 쿼리 변경 이벤트가 처리된 뒤 페이지 오류를 검사한다.
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve())));
            assert.deepEqual(errors, []);
        }
    });

    test(`데스크톱 ${mode} 번호 표기별 단일 일러스트 자동 선택과 수량`, async browser => {
        const { addRow, errors } = await managementFixture(browser, mode);
        for (const number of ['TEST-KR001', 'test-kr001', 'TeSt-kR001', '  test-Kr001  ']) {
            const row = await addRow();
            await confirmNumber(row, number);
            assert.deepEqual(errors, []);
            assert.equal(await row.locator('[data-field="name"]').inputValue(), '단일 카드');
            assert.deepEqual(await optionValues(row, 'illust'), ['1'], number);
            assert.equal(await row.locator('button[data-field="illust"]').textContent(), '기본');
            assert.equal(await row.locator('button[data-field="rare"]').textContent(), 'UR');
            assert.equal(await row.locator('[data-field="loc"]').inputValue(), 'A');
            assert.equal(await row.locator('[data-field="qty"]').getAttribute('max'), '5');
            await row.evaluate(el => el.remove());
        }
    });

    test(`데스크톱 ${mode} 연속 Tab과 레어도 버튼의 너비·선택·취소`, async browser => {
        const { page, addRow, errors } = await managementFixture(browser, mode);
        for (const file of ['field-controls.css', 'desktop-card-fields.css']) {
            await page.addStyleTag({ path: path.join(__dirname, '../public/styles', file) });
        }
        const row = await addRow();
        const rarity = row.locator('button[data-field="rare"]');
        const illustration = row.locator('button[data-field="illust"]');
        assert.ok(await rarity.isDisabled());
        assert.ok(await illustration.isDisabled());
        const number = row.locator('[data-field="no"]');
        await number.fill('kr001');
        await page.locator('.custom-options.active').getByText('TEST-KR001', { exact: true }).waitFor();
        await number.press('Tab');
        await page.keyboard.press('Tab');
        await page.keyboard.press('Tab');
        assert.equal(await illustration.textContent(), '기본');
        assert.equal(await rarity.textContent(), 'UR');
        assert.equal(await illustration.evaluate(button => button.offsetWidth), 65);
        const long = '쿼터 센추리 시크릿 레어';
        await rarity.evaluate((button, label) => {
            button.parentElement.dataset.options = JSON.stringify([{ val: 'UR', text: 'UR' }, { val: 'Q', text: label }]);
        }, long);
        await rarity.focus();
        await page.keyboard.type('abc');
        assert.equal(await rarity.textContent(), 'UR');
        await rarity.press('End');
        await rarity.press('Escape');
        assert.equal(await rarity.getAttribute('aria-expanded'), 'false');
        assert.equal(await rarity.textContent(), 'UR');
        await rarity.press('Enter');
        await rarity.press('End');
        await rarity.press('Tab');
        assert.equal(await rarity.textContent(), long);
        assert.equal(await row.evaluate(el => getDesktopCardData(el).rarity), 'Q');
        assert.ok(await rarity.evaluate(button => button.offsetWidth > 70 &&
            button.firstElementChild.scrollWidth <= button.firstElementChild.clientWidth));
        await rarity.focus();
        await rarity.press('Home');
        await rarity.press('Enter');
        assert.equal(await rarity.textContent(), 'UR');
        assert.deepEqual(errors, []);
    });

    test(`데스크톱 ${mode} 혼합 번호의 복수 일러스트, 레어도와 위치 선택`, async browser => {
        const { page, addRow, errors } = await managementFixture(browser, mode);
        async function selectVariant(number) {
            const row = await addRow();
            await confirmNumber(row, number);
            assert.deepEqual(await optionValues(row, 'illust'), ['1', '3']);
            await row.locator('[data-field="illust"]').click();
            await page.getByRole('button', { name: '3rd', exact: true }).click();
            assert.deepEqual(await optionValues(row, 'rare'), ['SR', 'UR']);
            await row.locator('[data-field="rare"]').click();
            await page.locator('.custom-options.active [data-val="UR"]').click();
            return row;
        }
        const row = await selectVariant(' TeSt-kr002 ');
        await row.locator('[data-field="loc"]').click();
        const locations = page.locator('.custom-options.active [data-val]:visible');
        const quantityLabel = mode === 'move' ? '잔여' : '보유';
        assert.deepEqual(await locations.allTextContents(), [`A (${quantityLabel}: 3)`, `B (${quantityLabel}: 4)`]);
        await locations.filter({ hasText: /^B / }).click();
        assert.equal(await row.locator('[data-field="qty"]').getAttribute('max'), '4');
        assert.deepEqual(await row.evaluate(el => getDesktopCardData(el).managementSelection),
            { loc: 'B', variantId: 'v4', locationId: 'b' });
        await row.locator('[data-field="qty"]').fill('4');
        const next = await selectVariant('test-KR002');
        assert.deepEqual(await optionValues(next, 'loc'), ['A']);
        assert.equal(await next.locator('[data-field="qty"]').getAttribute('max'), '3');
        assert.deepEqual(errors, []);
    });

    test(`데스크톱 ${mode} 다른 행의 재고 사용과 소진·미보유 번호 차단`, async browser => {
        const { addRow, errors } = await managementFixture(browser, mode);
        const first = await addRow();
        await confirmNumber(first, ' test-kr001 ');
        const qty = first.locator('[data-field="qty"]');
        assert.equal(await qty.isEditable(), true);
        await qty.fill('2');
        // 이동은 앞 행의 수량만 차감하고 제거는 같은 보관 위치의 재선택을 막는다.
        if (mode === 'move') {
            const second = await addRow();
            await confirmNumber(second, 'TEST-KR001');
            const remaining = second.locator('[data-field="qty"]');
            assert.equal(await remaining.getAttribute('max'), '3');
            await remaining.fill('5');
            assert.equal(await remaining.inputValue(), '3');
            await qty.focus();
            assert.equal(await qty.getAttribute('max'), '2');
        }
        for (const [number, message] of [['TeSt-Kr001', '모두 선택됨'], ['test-kr999', '번호 확인!']]) {
            const row = await addRow();
            await confirmNumber(row, number);
            const input = row.locator('[data-field="no"]');
            assert.equal(await input.inputValue(), '');
            assert.equal(await input.getAttribute('placeholder'), message);
            assert.deepEqual(await optionValues(row, 'illust'), []);
            assert.equal(await row.locator('[data-field="qty"]').isEditable(), false);
        }
        assert.deepEqual(errors, []);
    });

    test(`데스크톱 ${mode} 키보드·붙여넣기·자동완성으로 번호 확정 후 포커스 이동`, async browser => {
        const { page, addRow, errors } = await managementFixture(browser, mode);
        for (const method of ['keyboard', 'paste', 'suggestion']) {
            const row = await addRow();
            const input = row.locator('[data-field="no"]');
            if (method === 'suggestion') {
                await input.fill('kr001');
                await page.locator('.custom-options.active').getByText('TEST-KR001', { exact: true }).click();
            } else {
                if (method === 'paste') {
                    await page.evaluate(() => navigator.clipboard.writeText('  TeSt-kr001  '));
                    await input.press('Control+v');
                } else {
                    await input.pressSequentially('test-kr001');
                }
                assert.equal((await input.inputValue()).trim(), 'TEST-KR001');
                await input.press('Enter');
            }
            await input.blur();
            assert.equal(await row.locator('button[data-field="illust"]').textContent(), '기본', method);
            assert.equal(await row.locator('[data-field="qty"]').getAttribute('max'), '5', method);
            await row.evaluate(el => el.remove());
        }
        assert.deepEqual(errors, []);
    });
}
