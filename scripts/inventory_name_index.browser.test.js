'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs');
const { chromium } = require('playwright');
const { clientSource } = require('./fixtures/name-search-index.cjs');
const { fixture: loginFixture, requests, signIn, ready, bootstrap } = require('./fixtures/supabase-login.cjs');
const source = fs.readFileSync('public/script.js', 'utf8');
const search = fs.readFileSync('public/catalog-search.js', 'utf8').split('\nfunction groupCatalogResults')[0];

test('현재 Supabase 계정 전환과 로그아웃은 공개 색인을 유지하고 이전 계정의 보유 검색 정보를 지운다', async () => {
    const location = { id: 'l1', name: '합성 보관함', position: 1 };
    const inventory = (uid, cid, alias) => ({
        ...bootstrap(uid), hasProfile: true, inventoryState: 'active', locations: [location],
        items: [
            { id: 'i' + cid, cid, name: '합성 카드 ' + cid, quantity: '2', locationId: location.id,
                locationName: location.name, printingId: 'p' + cid, variantId: 'v' + cid, rarityId: '1',
                artworkId: 'a' + cid, artworkSourceId: 's' + cid, sourceCiid: 3, isActive: true },
            { id: 'unmatched', name: alias, number: 'UNMATCHED-' + cid, quantity: '1',
                locationId: location.id, locationName: location.name },
        ],
    });
    const f = await loginFixture({ initialData: inventory('synthetic', '4007', '첫 계정 별칭'),
        modelFixture: true, readView: true, realCache: true });
    try {
        await signIn(f); await ready(f);
        await f.page.addScriptTag({ content: search });
        await f.page.evaluate(async () => {
            await AppBackend.request('getCardMetadata', { cid: '4007' });
            fixture.firstKnownName = cardCacheInstance.getKnownNameSearchEntry('합성 카드 4007');
        });
        const inspect = () => f.page.evaluate(() => ({
            previousName: cardCacheInstance.getAllNamesNormalized().some(item => item.original === '첫 계정 별칭'),
            publicEntry: cardCacheInstance.getKnownNameSearchEntry('합성 카드 4007') === fixture.firstKnownName,
            ownedSearch: collectCatalogMatches('4007').some(item => item.val === '합성 카드 4007' && item.isOwned),
            previousCid: cardCacheInstance._inventoryNoToCid['TEST-4007'] ?? null,
            owned: [...cardCacheInstance.getOwnedNamesSet()], amount: cardCacheInstance.getAmount(),
        }));
        const before = await inspect();
        assert.equal(before.previousName, true);
        assert.equal(before.ownedSearch, true);
        assert.equal(before.previousCid, '4007');
        assert.equal(before.amount, 3);

        f.control.initialData = inventory('other', '4008', '둘째 계정 별칭');
        await f.page.evaluate(() => fixture.switchUser());
        await f.page.waitForFunction(() => fixture.state().uid === 'other' && AppBackend.inventoryState.phase === 'ready');
        const after = await inspect();
        assert.equal(after.previousName, false);
        assert.equal(after.previousCid, null);
        assert.equal(after.ownedSearch, false);
        assert.equal(after.publicEntry, true);
        assert(after.owned.includes('둘째 계정 별칭'));
        assert.equal(after.amount, 3);

        await f.page.evaluate(() => AppBackend.signOut());
        const signedOut = await inspect();
        assert.equal(signedOut.publicEntry, true);
        assert.equal(signedOut.previousCid, null);
        assert.equal(signedOut.ownedSearch, false);
        assert.deepEqual(signedOut.owned, []);
        assert.equal(signedOut.amount, 0);
        assert.deepEqual(f.errors, []);
    } finally { await f.close(); }
});

test('Chromium에서 공개 목록 재발행·증분·보유 별칭 승계가 검색 순서와 보유 결과를 유지한다', async () => {
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage();
        await page.addScriptTag({ content: clientSource() });
        const result = await page.evaluate(() => {
            const f = nameFixture, names = ['청안의 백룡', 'ABC', 'abc', ' ABC ', '日本語 카드', '中文 카드', '😀 카드'];
            f.publish(names);
            f.cache.setInventory([['청안의 백룡','TEST-000001','N',3,'상자','1','100'],['사설 별칭','TEST-000002','N',0,'상자','1','200']]);
            const queries = ['ㅊㅇ','ABC','카드','TEST-00000',' 백 룡 '];
            const initial = f.snapshot(queries), entries=f.data.allCardNamesNormalized;
            f.reset();f.publish([...names]);
            const same=f.snapshot(queries), stable=f.data.allCardNamesNormalized===entries;
            f.publish([...names,'사설 별칭']);f.publish(names);
            return {initial,same,stable,counts:f.counts(),after:f.snapshot(queries),alias:f.cache.getAllNamesNormalized().some(e=>e.original==='사설 별칭')};
        });
        assert.deepEqual(result.same,result.initial);assert.deepEqual(result.after,result.initial);
        assert(result.stable);assert(result.alias);assert.equal(result.counts.normalized,0);assert.equal(result.counts.indexes,0);
        assert.equal(result.initial.matches[0][0].isOwned,true);
        assert.deepEqual(result.initial.matches[1].map(x=>x.val),['abc','ABC',' ABC ']);
    } finally { await browser.close(); }
});

test('1,000종 로그인과 상세 승격도 실제 정규화 경로·동일 보유 결과·초기 조회 App Check를 유지한다', async () => {
    const f = await loginFixture({ inventoryCount: 1000, modelFixture: true, readView: true, realCache: true,
        account: { inventoryCatalogVersion: 1, inventoryCatalogBatchVersion: 1, inventoryCatalogWireVersion: 1 } });
    try {
        await signIn(f); await ready(f);
        const result = await f.page.evaluate(async () => {
            const names = CardDataStore.allCardNamesNormalized;
            const rows = JSON.stringify(cardCacheInstance.getInventory());
            const shared = names.every(entry => entry === cardCacheInstance.getKnownNameSearchEntry(entry.original));
            const ordered = JSON.stringify(names.map(e => e.original)) === JSON.stringify(CardDataStore.allCardNames);
            await AppBackend.request('getCardMetadata', { cid: '4007' });
            return { shared, ordered, count: names.length, amount: cardCacheInstance.getAmount(),
                stable: names === CardDataStore.allCardNamesNormalized, equal: rows === JSON.stringify(cardCacheInstance.getInventory()),
                sorted: cardCacheInstance.getAllNames() };
        });
        assert(result.shared && result.ordered && result.stable && result.equal);
        assert.equal(result.count,1000); assert.equal(result.amount,3000);
        assert.deepEqual(result.sorted,[...result.sorted].sort());
        assert.equal(requests(f,'registration').length,1);
        assert.equal(requests(f,'catalog/inventory-batches').length,0);
        const protectedCalls = f.calls.filter(r => r.path === '/api/v2/registration' || r.path === '/api/v2/cards/4007');
        assert.equal(protectedCalls.length,2);
        assert.equal(requests(f,'registration')[0].appCheck,'synthetic-app-check');
        assert.equal(requests(f,'registration')[0].authorization,'Bearer synthetic-id-token');
        await f.page.evaluate(() => AppBackend.signOut());
        assert.equal(await f.page.evaluate(() => cardCacheInstance.getInventory().length),0);
        assert.deepEqual(f.errors,[]);
    } finally { await f.close(); }
});

test('이관·가져오기·등록의 매칭 레어도는 한 번 표시하고 미매칭 원문과 이동 위치를 구분한다', async () => {
    const locations = [
        { id: 'a', name: '공통 보관함', position: 1 },
        { id: 'b', name: '신규 보관함', position: 2 },
        { id: 'c', name: '미매칭 보관함', position: 3 },
    ];
    const card = { cid: '4007', name: '합성 카드 4007', printingId: 'p4007', variantId: 'v4007', rarityId: '1',
        artworkId: 'a4007', artworkSourceId: 's4007', sourceCiid: 3, isActive: true };
    const owned = (id, quantity, location, rarity) => ({ ...card, id, quantity, locationId: location.id, locationName: location.name,
        ...(rarity && { importDetails: { name: card.name, number: id === 'migrated' ? 'LEGACY-4007' : 'TEST-4007',
            rarity, illustration: id === 'migrated' ? '9' : '3' } }) });
    const initialData = { ...bootstrap('synthetic'), hasProfile: true, inventoryState: 'active', locations, items: [
        owned('migrated', '2', locations[0], '울트라 레어'),
        owned('imported', '3', locations[0], 'UR'),
        owned('created', '4', locations[1]),
        { id: 'unmatched', name: '미매칭 카드', number: 'UNRESOLVED-1', cid: null, rarityId: null, quantity: '7',
            locationId: 'c', locationName: locations[2].name,
            importDetails: { name: '미매칭 카드', number: 'UNRESOLVED-1', rarity: '1', illustration: '3' } },
    ] };
    const f = await loginFixture({ initialData, modelFixture: true, readView: true, realCache: true });
    try {
        await signIn(f); await ready(f);
        await f.page.evaluate(() => {
            document.body.insertAdjacentHTML('beforeend', `
                <style>.custom-options:not(.active){display:none}</style>
                <span id="inv-total-cards"></span><span id="inv-kind-cards"></span>
                <section id="inv-rarity-stats"><i class="loading-spinner-small"></i><div data-stat-content></div></section>
                <button id="rarity-filter">레어도 필터</button><div id="inventory-filter-popup" hidden></div>
                <pre id="filtered-rows"></pre>
                <div id="desktop-cards-list-move"><div class="desktop-info-card" data-index="0" id="move-card">
                    <input data-field="no" value="TEST-4007"><input data-field="illust" value="3rd" data-raw="3">
                    <input data-field="rare" value="울트라 레어" data-raw="1">
                    <label class="custom-select-wrapper">출발 위치 <input class="custom-input desktop-card-loc" data-field="loc"></label>
                    <label>이동 수량 <input data-field="qty" type="number"></label>
                </div></div>`);
        });
        const appFunction = name => source.match(new RegExp('^function ' + name + '\\([\\s\\S]*?^}', 'm'))?.[0];
        const functions = ['getLocalizedRarity', 'compareRarity', 'applyGridFiltersAndSort', 'renderInventoryFilter', 'openInventoryFilter', 'closeInventoryFilter',
            'renderDashboardStatList', 'renderDashboardStats', 'updateDashboardStats', 'moveAvailability', 'moveLocationOptions', 'updateLocationQuantity', 'updateMoveLocations', 'handleMoveLocChange',
            'managementLocationOptions', 'rememberManagementLocation', 'getManagementLocation',
            'setupDropdownForField', 'setupCustomDropdown', 'decomposeHangul', 'updateHighlight'];
        await f.page.addScriptTag({ content: `
            ${fs.readFileSync('public/filter-editor.js', 'utf8')}
            ${functions.map(name => { const declaration = appFunction(name); assert.ok(declaration, name); return declaration; }).join('\n')}
            const AppOverlays = { openPopup(element) { element.hidden = false; }, closePopup(element, done) { element.hidden = true; done(); } };
            let inventoryFilterEditor = null;
            const inventoryGridState = { allData: cardCacheInstance.getInventory(), filters: {}, sort: { colIndex: 0, dir: '' } };
            function startGridRendering() {
                applyGridFiltersAndSort();
                document.getElementById('filtered-rows').textContent = JSON.stringify(inventoryGridState.filteredData.map(row => row[7]));
            }
            const Hangul = { search: (name, query) => name.indexOf(query), disassemble: value => [...value] };
            const getRowFromInput = input => input.closest('.desktop-info-card');
            const getQueryTarget = row => row;
            const getIllustrationValue = field => field.dataset.raw;
            function handleAutoLocInput() {} function updateDropdownArrowState() {} function updateInputAutoWidth() {} function positionDropdown(list) { list.classList.add('desktop-card-dropdown'); }
            rarityColMap.ko = 0;
            rarityRows = [['울트라 레어']];
            rarityReverseMap['1'] = 0;
            UIStore.mode = 'move';
            document.getElementById('rarity-filter').onclick = event => openInventoryFilter(2, event.currentTarget);
            updateDashboardStats();
            const moveCard = document.getElementById('move-card');
            updateMoveLocations(moveCard, cardCacheInstance.getManagementInventory().filter(row => row[1] === 'TEST-4007' && row[2] === '1'));
        ` });
        assert.equal(await f.page.locator('#inv-total-cards').textContent(), '16');
        assert.equal(await f.page.locator('#inv-kind-cards').textContent(), '2');
        const rarityStats = await f.page.locator('#inv-rarity-stats .stat-item').evaluateAll(rows => Object.fromEntries(rows.map(row =>
            [row.querySelector('.stat-name').textContent, row.querySelector('.stat-cnt').textContent])));
        assert.deepEqual(rarityStats, { '울트라 레어': '9', '1': '7' });

        await f.page.getByRole('button', { name: '레어도 필터' }).click();
        const filter = f.page.locator('#inventory-filter-popup');
        assert.equal(await filter.getByRole('checkbox').count(), 2);
        await filter.getByRole('checkbox', { name: '1', exact: true }).uncheck();
        await filter.getByRole('button', { name: '적용' }).click();
        assert.deepEqual(JSON.parse(await f.page.locator('#filtered-rows').textContent()), ['migrated', 'imported', 'created']);
        await f.page.getByRole('button', { name: '레어도 필터' }).click();
        await filter.getByRole('checkbox', { name: '울트라 레어', exact: true }).uncheck();
        await filter.getByRole('checkbox', { name: '1', exact: true }).check();
        await filter.getByRole('button', { name: '적용' }).click();
        assert.deepEqual(JSON.parse(await f.page.locator('#filtered-rows').textContent()), ['unmatched']);

        const from = f.page.getByRole('textbox', { name: '출발 위치' });
        await from.click();
        const menu = f.page.locator('.global-dropdown.active');
        assert.deepEqual(await menu.locator('li').allTextContents(), ['공통 보관함 (잔여: 5)', '신규 보관함 (잔여: 4)']);
        await menu.getByText('신규 보관함 (잔여: 4)').click();
        await from.press('Tab');
        assert.equal(await from.inputValue(), '신규 보관함');
        assert.deepEqual(JSON.parse(await from.getAttribute('data-management-selection')),
            { loc: '신규 보관함', locationId: 'b', variantId: 'v4007' });
        assert.equal(await f.page.getByRole('spinbutton', { name: '이동 수량' }).getAttribute('max'), '4');
        // 탐색 중에는 저장된 출발 위치를 유지하고 탐색 행 하나만 강조한다.
        for (const file of ['tokens', 'desktop-card-fields', 'keyboard-focus']) {
            await f.page.addStyleTag({ path: `public/styles/${file}.css` });
        }
        const highlights = () => menu.locator('li').evaluateAll(items => items.map(item => {
            const style = getComputedStyle(item);
            return [style.outlineStyle, style.backgroundColor !== 'rgba(0, 0, 0, 0)'];
        }));
        await from.click();
        assert.deepEqual(await highlights(), [['none', false], ['none', true]]);
        await from.press('ArrowDown');
        assert.deepEqual(await highlights(), [['none', true], ['none', false]]);
        assert.equal(await menu.locator('.is-current').getAttribute('data-val'), '신규 보관함');
        await from.click();
        assert.deepEqual(await highlights(), [['none', false], ['none', true]]);
        await from.press('Tab');
        assert.equal(await from.inputValue(), '신규 보관함');
        assert.deepEqual(f.errors, []);
    } finally { await f.close(); }
});
