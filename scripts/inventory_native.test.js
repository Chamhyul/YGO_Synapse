'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');

const source = fs.readFileSync(require.resolve('../public/backend/supabase.js'), 'utf8');
const location = { id: 'loc', name: '합성 보관함' };
const unmatchedItem = (id, name) => ({
    id, name, quantity: '2', locationId: location.id, locationName: location.name,
    importDetails: { name, number: 'SAME-001', rarity: '기본', illustration: '1' },
});

const matchedItem = id => ({
    id, cid: '4007', name: '합성 카드 B', quantity: '2',
    locationId: location.id, locationName: location.name,
    printingId: 'p', variantId: 'v', rarityId: '1', artworkId: 'a', artworkSourceId: 's', sourceCiid: 1,
});

const card = {
    cid: '4007', name: '합성 카드 B',
    localizations: [{ locale: 'ko', name: '합성 카드 B' }, { locale: 'ja', name: '合成カード' }],
    printings: [{ id: 'p', pid: 'pack', number: 'SAME-001', packName: '합성 팩', locale: 'ko' }],
    variants: [{ id: 'v', printingId: 'p', rarityId: '1', artworkId: 'a', artworkSourceId: 's', sourceCiid: 1 }],
    rarities: [{ id: '1', labels: { ko: '기본' } }],
    artworks: [{ id: 'a', locales: ['ko'], sources: [{ id: 's', locale: 'ko', ciid: 1 }] }],
};

function fixture() {
    const calls = [];
    const context = vm.createContext({
        portfolioDemo: false,
        productionHost: false,
        sessionStorage: { getItem: () => 'synthetic' },
        UIStore: { currentRegion: 'ko' },
        CardDataStore: { masterJSON: {} },
        ClientCache: { rebuildMasterIndexes() {}, registerCid() {} },
        cardCacheInstance: { setAllKnownNumbers() {} },
        updateNormalizedNames() {}, updatePackNamesCache() {},
        cidMetaMemoryCache: new Map(), isAppConfigured: false, crypto: { randomUUID },
        async fetch(url, options) {
            assert.equal(url, '/api/v2/inventory/commands');
            const command = JSON.parse(options.body);
            calls.push(command);
            const item = state.items.get(command.itemId);
            const quantity = Number(item.quantity) - command.quantity;
            return { ok: true, json: async () => ({
                success: true, requestId: command.requestId, revision: String(Number(state.profile.revision) + 1),
                changed: quantity ? [{ ...item, quantity: String(quantity) }] : [],
                deleted: quantity ? [] : [item.id],
            }) };
        },
    });
    vm.runInContext(fs.readFileSync(require.resolve('../public/backend/inventory-state.js'), 'utf8'), context);
    const start = source.indexOf('const client=');
    vm.runInContext('const root = globalThis;\n'
        + source.slice(start, source.indexOf('let registrationAppCheck;', start)) + '\nthis.client = client;', context);
    const { client } = context;
    const { state } = client;
    state.profile = { userId: 'synthetic', revision: '1' };
    state.generation = '1';
    state.locations = [location];
    state.items = new Map([['A', unmatchedItem('A', '합성 카드 A')], ['B', unmatchedItem('B', '합성 카드 B')]]);

    const discard = patch => client.dispatch('discardCards', {}, { discards: [{
        name: '합성 카드 B', cardNo: 'SAME-001', rarity: 'unmatched-rarity:기본',
        illustration: '1', loc: location.name, qty: 1, ...patch,
    }] });
    return { client, state, calls, discard };
}

test('기존 값 기반 제거는 번호·레어도·위치가 같아도 미매칭 자료를 이름으로 구분한다', async () => {
    const f = fixture();
    const value = await f.discard();
    assert.equal(value.operationResults[0].status, 'success');
    assert.equal(f.calls[0].itemId, 'B');
    assert.equal(f.state.items.get('B').quantity, '1');
    assert.equal(f.state.items.get('A').quantity, '2');
});

test('미매칭 행의 표시값이 모두 같아도 선택한 항목 ID와 위치 ID로 제거한다', async () => {
    const f = fixture();
    f.state.items.set('A', unmatchedItem('A', '합성 카드 B'));
    const value = await f.discard({ selection: { locationId: location.id, itemId: 'B' } });
    assert.equal(value.operationResults[0].status, 'success');
    assert.equal(f.calls[0].itemId, 'B');
    assert.equal(f.state.items.get('A').quantity, '2');
});

test('식별자가 모호하거나 항목·위치·CID가 맞지 않으면 제거 명령을 보내지 않는다', async () => {
    const f = fixture();
    for (const patch of [
        { selection: { locationId: location.id, itemId: 'missing' } },
        { selection: { locationId: '다른 위치 ID', itemId: 'B' } },
        { itemId: 'A' },
    ]) {
        const value = await f.discard(patch);
        assert.equal(value.operationResults[0].failReason, 'invalid_no');
    }
    f.state.items.set('A', unmatchedItem('A', '합성 카드 B'));
    assert.equal((await f.discard()).operationResults[0].failReason, 'invalid_no');

    f.state.items.set('B', matchedItem('B'));
    const invalidCid = await f.discard({ itemId: 'B', cid: '4008' });
    assert.equal(invalidCid.operationResults[0].failReason, 'invalid_no');
    assert.equal(f.calls.length, 0);
});

test('보유·관리 목록의 배열에도 ID를 유지하며 카탈로그 전체를 순회하지 않는다', () => {
    const f = fixture();
    f.state.cards = [card];
    f.client.store.root.catalog.cards.values = () => assert.fail('카탈로그 전체를 순회했다');
    f.state.items.set('C', matchedItem('C'));
    const { allCards, managementInventory } = f.client.snapshot();
    for (const rows of [allCards, managementInventory.cards]) {
        const row = rows.find(row => row[7] === 'C');
        assert.deepEqual(Array.from(row.slice(6)), ['4007', 'C', 'p', 'v', location.id]);
    }
});

test('기존 값 기반 제거도 카탈로그 매칭 행의 다른 언어 이름을 허용한다', async () => {
    const f = fixture();
    f.state.cards = [card];
    f.state.items.set('B', matchedItem('B'));
    await f.client.ready();
    const value = await f.discard({ name: '合成カード', cid: '4007', rarity: '1' });
    assert.equal(value.operationResults[0].status, 'success');
    assert.equal(f.calls[0].itemId, 'B');
});

test('늦게 도착한 낮은 revision 응답으로 최신 수량을 덮어쓰지 않는다', () => {
    const f = fixture();
    f.state.items.set('A', { ...f.state.items.get('A'), quantity: '10' });
    const start = source.indexOf(' function delta(value){');
    const end = source.indexOf(' function applyImportDelta', start);
    const context = vm.createContext({
        state: f.state, inventoryRefresh: 0, older: (a, b) => BigInt(a) < BigInt(b),
    });
    vm.runInContext(source.slice(start, end) + 'this.applyDelta = delta;', context);
    context.applyDelta({ revision: '3', changed: [{ ...f.state.items.get('A'), quantity: '7' }] });
    context.applyDelta({ revision: '2', changed: [{ ...f.state.items.get('A'), quantity: '9' }] });
    assert.equal(f.state.items.get('A').quantity, '7');
    assert.equal(f.state.profile.revision, '3');
    assert.equal(context.inventoryRefresh, 1);
});
