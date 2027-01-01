const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { randomUUID, webcrypto } = require('node:crypto');

function fixture(cardOverrides = {}, sessionToken = null, pathname = '/', hostname = 'localhost', port = '') {
    const requests = [];
    const legacyRequest = () => { throw Error('기존 서버 호출 금지'); };
    const card = { cid: '4007', name: '합성 카드', type: 'Monster', properties: ['Normal'],
        lv: 8, attribute: 'LIGHT', race: 'Dragon', atk: 3000, def: 2500,
        localizations: [{ locale: 'ko', name: '합성 카드', text: '합성 카드 설명' }],
        artworks: [{ id: '38', locales: ['ko'], sources: [{ id: '2', locale: 'ko', ciid: 1, imageCiid: 1, imageVariant: 'base', released: true }] }],
        printings: [{ id: '10', pid: '20', locale: 'ko', number: 'TEST-KR001', packName: '합성 팩' }],
        variants: [{ id: '30', printingId: '10', rarityId: '1', artworkId: '38', artworkSourceId: '2', sourceCiid: 1 }], rarities: [],
        ...cardOverrides,
    };
    const saved = new Map(sessionToken ? [['synapse-sql-ui-session',sessionToken]] : []);
    const context = vm.createContext({
        location: { hostname, pathname, port }, console, setTimeout, clearTimeout, URLSearchParams, TextEncoder, AbortSignal, AbortController, crypto:{randomUUID,subtle:webcrypto.subtle},
        loginInProgress: false, registrationCheckPending: false, serviceLoginFailureCode: null,
        setServiceLoginPending() {}, toggleLoginBtn() {}, checkAndHideInitialLoading() {},
        sessionStorage: {getItem:key=>saved.get(key)??null,setItem:(key,value)=>saved.set(key,value),removeItem:key=>saved.delete(key)},
        requestApi: legacyRequest, isAppConfigured: false, UIStore: { currentRegion: 'ko' },
        CardDataStore: { masterJSON: {} }, cardCacheInstance: { setAllKnownNames() {}, setAllKnownNumbers() {} },
        ClientCache: { rebuildMasterIndexes() {}, registerCid() {} },
        applyMembershipStatus() {},
        updateNormalizedNames() {}, updatePackNamesCache() {}, cidMetaMemoryCache: new Map(), catalogCompleteMetadata: new WeakSet(),
        fetch: async (url, options) => {
            requests.push({ url, options });
            const value = url.startsWith('/api/v2/search?') ? { cards: [card], next: null }
                : url === `/api/v2/cards/${card.cid}?locale=ko` ? { card }
                : null;
            return { ok: !!value, status: value ? 200 : 401, json: async () => value || { code: 'UNAUTHORIZED' } };
        },
    });
    vm.runInContext(fs.readFileSync(require.resolve('../public/backend/inventory-state.js'), 'utf8'), context);
    const store = context.YgoInventoryState.create();
    context.YgoInventoryState = { ...context.YgoInventoryState, create: () => store };
    vm.runInContext(fs.readFileSync(require.resolve('../public/backend/supabase.js'), 'utf8'), context);
    return { backend: context.AppBackend, context, requests, legacyRequest, store,
        async loginDemo(environment = {}) {
            const fetch = context.fetch;
            context.fetch = async (url, options) => url === '/api/v2/environment'
                ? { ok: true, json: async () => ({ environment: 'demo', authMode: 'demo', ...environment }) }
                : url === '/api/v2/catalog/registration' && JSON.parse(options.body).includeDetails
                    ? { ok: true, json: async () => ({ cards: [card] }) } : fetch(url, options);
            try { return await context.AppBackend.signIn(); } finally { context.fetch = fetch; }
        },
    };
}

function inventoryFixture() {
    const f = fixture({ rarities: [{ id: '1', labels: { ko: '울트라 레어' } }] }, 'test-only-session');
    Object.assign(f.context, {
        window: f.context, UserStore: { settings: {} }, document: { getElementById: () => ({}) },
        applyUserData() {}, updateUserInfoCard() {}, renderLinkedAccounts() {}, syncMembershipHeader() {},
        showLoading() {}, getAppModal: () => ({ close() {} }), showToast() {},
    });
    return f;
}

function matchedInventoryItem(id, location, quantity, previousRarity, variantId = '30') {
    return {
        id, cid: '4007', name: '합성 카드', number: 'TEST-KR001', printingId: '10', variantId,
        rarityId: '1', rarity: '울트라 레어', artworkId: '38', quantity: String(quantity),
        locationId: location.id, locationName: location.name,
        ...(previousRarity && { importDetails: {
            name: '합성 카드', number: 'TEST-KR001', rarity: previousRarity, illustration: '1',
        } }),
    };
}

test('보유 카드에서 비활성 판본만 있는 번호는 자동완성과 등록용 번호 색인에서 제외한다', async () => {
    const f = fixture({ inventoryOnly: true,
        printings: [{ id: '10', locale: 'ko', number: 'OLD-KR001' }, { id: '11', locale: 'ko', number: 'KEEP-KR001' }],
        variants: [{ id: '30', printingId: '10', isActive: false }, { id: '31', printingId: '11', isActive: false },
            { id: '32', printingId: '11' }],
    });
    let registered;
    f.context.ClientCache.registerCid = (cid, names, numbers) => { registered = Array.from(numbers); };
    await f.backend.request('getCardMetadata', { cid: '4007' });
    assert.deepEqual(Array.from(f.context.CardDataStore.allCardNumbers), ['KEEP-KR001']);
    assert.deepEqual(registered, ['KEEP-KR001']);
});

test('기존 전역 함수를 덮어쓰지 않고 미연결 요청을 기존 서버 폴백 없이 차단한다', async () => {
    const f = fixture();
    assert.equal(f.context.requestApi, f.legacyRequest);
    for (const action of ['getRegistrationStatus', 'completeRegistration', 'verifyDiscordMembership']) {
        const value = await f.backend.request(action, {}, {});
        assert.equal(value.success, false); assert.equal(value.isError, true); assert.equal(value.code, 'FEATURE_NOT_CONNECTED');
    }
    assert.equal(f.requests.length, 0);
});

test('검색 번호의 언어는 같은 카드의 실제 수록판에서 한 가지로 확인할 때 반환한다', async () => {
    const f = fixture({ printings: [
        { id: '10', pid: '20', locale: 'fr', number: 'TEST-001', packName: '합성 팩' },
        { id: '11', pid: '21', locale: 'de', number: 'TEST-001', packName: '합성 팩' },
        { id: '12', pid: '22', locale: 'ja', number: 'TEST-JP002', packName: '합성 팩' },
    ] });
    await f.backend.request('getCardMetadata', { cid: '4007' });
    assert.equal(f.backend.getCardNumberLocale('4007', ' test-jp002 '), 'ja');
    assert.equal(f.backend.getCardNumberLocale('4007', 'TEST-001 (합성 팩 · fr · 10)'), 'fr');
    assert.equal(f.backend.getCardNumberLocale('4007', 'TEST-001'), null);
    assert.equal(f.backend.getCardNumberLocale('4007', 'TEST-JP999'), null);
    assert.equal(f.backend.getCardNumberLocale('9999', 'TEST-JP002'), null);
    assert.equal(f.requests.length, 1);
});

test('멤버십 준비 요청을 계정별로 공유하고 이전 화면의 늦은 응답을 버린다', async () => {
    const f = fixture({}, 'test-only-session');
    const pending = [];
    const rendered = [];
    f.context.UserStore = { user: { uid: 'first' }, settings: {} };
    f.context.applyMembershipStatus = membership => rendered.push(membership.status);
    f.context.fetch = (url, options) => {
        assert.equal(url, '/api/v2/membership');
        assert.equal(options.headers.Authorization, 'Bearer test-only-session');
        return new Promise(resolve => pending.push(resolve));
    };
    const first = f.backend.prepareMembershipEntry();
    assert.equal(first, f.backend.prepareMembershipEntry());
    f.context.UserStore.user = { uid: 'next' };
    const next = f.backend.prepareMembershipEntry();
    assert.equal(pending.length, 2);
    pending[0]({ ok: true, json: async () => ({ membership: { status: 'active' } }) });
    await first;
    assert.deepEqual(rendered, []);
    pending[1]({ ok: false, status: 503, json: async () => ({ code: 'SERVICE_UNAVAILABLE' }) });
    await next;
    assert.deepEqual(rendered, ['unknown']);
});

test('팩 페이지에서 바뀐 수록번호 개수를 반영하고 번호 없음 표기를 유지한다', async () => {
    const f = fixture({}, 'test-only-session');
    const { json } = await f.context.fetch('/api/v2/cards/4007?locale=ko');
    const { card } = await json();
    const printing = card.printings[0];
    const secondPrinting = { ...printing, id: '11', packName: '다른 팩' };
    const secondCard = { ...card, cid: '4008', printings: [secondPrinting],
        packPrintings: [{ id: secondPrinting.id, uniqueNumber: false }] };
    let page = secondCard;
    const fetch = f.context.fetch;
    f.context.fetch = (url, options) => {
        if (!url.startsWith('/api/v2/packs/20/cards?')) return fetch(url, options);
        assert.equal(options.headers.Authorization, undefined);
        return Promise.resolve({ ok: true, json: async () => ({ cards: [page], total: 1 }) });
    };
    const knownNumbers = () => Array.from(f.context.CardDataStore.allCardNumbers);
    await f.backend.request('getCardMetadata', { cid: card.cid });
    assert.deepEqual(knownNumbers(), ['TEST-KR001']);
    const packPage = await f.backend.fetchPackPage('20', 'ko', 0);
    assert.deepEqual(knownNumbers(), ['TEST-KR001']);
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(f.backend.request('crawlPackCardsBatch', { packId: '20' },
        { packPage, signal: controller.signal }), { name: 'AbortError' });
    assert.deepEqual(knownNumbers(), ['TEST-KR001']);
    await f.backend.request('crawlPackCardsBatch', { packId: '20' }, { packPage });
    assert.deepEqual(knownNumbers(), ['TEST-KR001 (합성 팩 · ko)', 'TEST-KR001 (다른 팩 · ko)']);
    page = { ...secondCard, printings: [{ ...secondPrinting, number: null }] };
    await f.backend.request('crawlPackCardsBatch', { packId: '20' });
    assert.deepEqual(knownNumbers(), ['TEST-KR001', '번호 없음 (다른 팩 · ko)']);
});

for (const [host,port] of [['ygo-synapse.web.app',''],['localhost','5005'],['preview.local','5005']])
test(host+' 체험 화면의 서명 발급은 로그인 정보 없이 App Check만 보내고 만료 시 한 번 갱신한다',async()=>{
    const f=fixture({},null,'/demo',host,port);
    const calls=[];
    const paths=['/api/v2/artwork-sources/2.webp'];
    Object.assign(f.context,{
        firebase:{apps:[{name:'[DEFAULT]'}],appCheck:()=>({})},YgoAuthBootstrap:{appCheckStarted:true},
        awaitApiPreparation:promise=>promise,getApiAppCheckToken:async refresh=>refresh?'new':'first',
        fetch:async(url,options)=>{
            assert.equal(url,'/api/v2/artwork-urls');
            assert.equal(options.credentials,'omit');
            assert.equal(options.redirect,'error');
            assert.equal(options.headers.Authorization,undefined);
            assert.deepEqual(JSON.parse(options.body),{paths});
            calls.push(options.headers['X-Firebase-AppCheck']);
            return calls.length===1?{status:401}:{ok:true,json:async()=>({success:true})};
        },
    });
    assert.equal((await f.backend.requestArtworkUrls(paths)).success,true);
    assert.deepEqual(calls,['first','new']);
});

test('팩·덱·사진에서 선택한 수록 ID로 번호가 같은 수록 중 정확한 변형을 일괄 저장한다', async () => {
    const f=fixture({},'test-only-session');
    Object.assign(f.context,{window:f.context,UserStore:{settings:{}},document:{getElementById:()=>({})},
        applyUserData(){},updateUserInfoCard(){},renderLinkedAccounts(){},syncMembershipHeader(){},showLoading(){},getAppModal:()=>({close(){}}),showToast(){},
        firebase:{apps:[{name:'[DEFAULT]'}],appCheck:()=>({})},YgoAuthBootstrap:{appCheckStarted:true},
        awaitApiPreparation:promise=>promise,getApiAppCheckToken:async()=> 'synthetic-check',AbortSignal});
    const loc={id:'loc',name:'새 위치',position:1};
    const card=(await f.context.fetch('/api/v2/cards/4007?locale=ko',{}).then(response=>response.json())).card;
    card.printings.push({ ...card.printings[0], id: '11' });
    card.variants.push({ ...card.variants[0], id: '31', printingId: '11' });
    const requests=[];
    f.context.fetch=async (path,options)=>{
        requests.push(path);
        const parsed=new URL(path,'http://test.invalid'), route=parsed.pathname;
        const ok=value=>({ok:true,json:async()=>value});
        if(route==='/api/v2/bootstrap')return ok({profile:{userId:'synthetic',revision:'0'},generation:'0',locations:[],items:[],preferences:{}});
        if(route==='/api/v2/packs'||route==='/api/v2/packs/20/cids'){
            assert.equal(options.method,'GET');
            assert.equal(options.headers.Authorization,undefined);
            return ok(route==='/api/v2/packs'
                ? {packs:[{pid:'20',locale:'ko',name:'합성 팩',totalCards:1}]}
                : {cids:[card.cid],total:1});
        }
        if(route==='/api/v2/packs/20/cards')return ok({cards:[{...card,packPrintings:[{id:'10',uniqueNumber:true}]}],total:1});
        if(route==='/api/v2/searchDeck')return ok({success:true,detailUrl:'https://www.db.yugioh-card.com/yugiohdb/member_deck.action?dno=1'});
        if(route==='/api/v2/getDeckCards')return ok({success:true,cards:[{name:card.name},{name:card.name}]});
        if(route==='/api/v2/search')return ok({cards:[card],next:null});
        if(route==='/api/v2/searchCardByImage'){
            assert.equal(options.headers['X-Firebase-AppCheck'],'synthetic-check');
            assert.equal(options.headers.Authorization,undefined);
            return ok({success:true,regions:[{matches:[{cid:'4007',ciid:1,cardName:card.name}]}]});
        }
        assert.equal(route,'/api/v2/inventory/add-batch');
        const payload=JSON.parse(options.body);
        assert.equal(payload.generation,'0');
        assert.deepEqual(payload.rows,Array.from({length:4},()=>({variantId:'30',location:loc.name,quantity:1})));
        return ok({success:true,fromRevision:'0',revision:'1',locations:[loc],changed:[
            {id:'item',cid:card.cid,name:card.name,printingId:'10',variantId:'30',rarityId:'1',quantity:'4',locationName:loc.name,artworkId:'38'},
        ],operationResults:payload.rows.map((_,requestIndex)=>({requestIndex,status:'success',qty:1}))});
    };
    await f.loginDemo();
    const pack=await f.backend.request('searchPack',{packName:'합성 팩'});
    const summary=await f.backend.request('getPackCids',{packId:pack.packId,locale:pack.validLocale});
    assert.deepEqual(summary.cids,[card.cid]);
    const batch=await f.backend.request('crawlPackCardsBatch',{packId:pack.packId,locale:pack.validLocale});
    const { cardNo, cid, printingId } = batch.cards[0];
    const packCard=await f.backend.request('searchCardByNo',{cardNo,cid,printingId});
    const deck=await f.backend.request('searchDeck',{deckCode:'TEST',locale:'ko'});
    const deckCards=await f.backend.request('getDeckCards',{url:deck.detailUrl});
    const deckSelections=await Promise.all(deckCards.cards.map(row=>f.backend.request('searchCardByName',row)));
    const photo=await f.backend.request('searchCardByImage',{}, {images:['data:image/jpeg;base64,AA==']});
    const photoCard=await f.backend.request('searchCardByName',{name:'다른 이름',cid:photo.regions[0].matches[0].cid});
    const rows = [packCard, ...deckSelections, photoCard].map(row => {
        const option = row.numberOptions.find(candidate => candidate.val === 'printing:10');
        assert.ok(option);
        const selected = f.backend.getRegistrationOptions(row.linkData.id, option.text, option.val.slice('printing:'.length));
        return [row.name, option.text, '1', 1, loc.name, '1', row.linkData.id, {
            printingId: selected.printingId, artworkId: selected.illustrationArtworks['1'],
        }];
    });
    const saved=await f.backend.request('addCards',{}, {rows});
    assert.equal(saved.amount,4);
    assert.equal(saved.operationResults.length,4);
    assert.equal(requests.filter(path=>path==='/api/v2/inventory/add-batch').length,1);
});

test('초기화 응답이 유실되면 같은 ID로 재전송하고 그 사이 등록된 목록을 갱신한다', async () => {
    const f=fixture({}, 'test-only-session'), ids=[];
    Object.assign(f.context,{window:f.context,UserStore:{settings:{}},document:{getElementById:()=>({})},
        applyUserData(){},updateUserInfoCard(){},renderLinkedAccounts(){},syncMembershipHeader(){},showLoading(){},getAppModal:()=>({close(){}}),showToast(){}});
    let revision='1';
    f.context.fetch=async (url,options)=>{
        const ok=value=>({ok:true,json:async()=>value});
        if(url==='/api/v2/bootstrap'){
            const items=revision==='3'?[{id:'new',name:'새 카드',quantity:'4',locationName:'새 위치'}]:[];
            return ok({profile:{userId:'synthetic-only',revision},locations:[],items,preferences:{}});
        }
        assert.equal(url,'/api/v2/clearUserData');
        ids.push(JSON.parse(options.body).requestId);
        if(ids.length===1){revision='2';throw Error('response lost');}
        return ok({success:true,revision:'2'});
    };
    await f.loginDemo();
    await assert.rejects(f.backend.request('clearUserData',{},{}),/response lost/);
    revision='3';
    await f.backend.request('clearUserData',{},{});
    assert.match(ids[0],/^[0-9a-f-]{36}$/);
    assert.equal(ids[1],ids[0]);
    assert.equal((await f.backend.request('getUserData')).amount,4);
});

test('CSV 참조를 지원하는 서버의 v2 변경분은 미캐시 수록을 복원하고 버전이 벌어지면 재조회한다', async () => {
    const f = inventoryFixture();
    let reads = 0, fromRevision = '0';
    const location = { id: 'location', name: '새 위치', position: 1 };
    const data = [{
        name: '이전 카드명', no: '번호 없음', rare: 'UR', illust: '2', loc: location.name, qty: 5,
        catalogRef: 'v1:90:8912:65:23:1',
    }];
    const item = {
        id: 'imported', name: '카탈로그 카드명', cid: '8912', printingId: '65', variantId: '90',
        rarityId: '1', rarity: '울트라 레어', artworkId: '70', artworkSourceId: '23', sourceCiid: 2,
        catalogNumber: null, quantity: '5', locationId: location.id,
        importDetails: { name: data[0].name, number: data[0].no, rarity: data[0].rare, illustration: data[0].illust },
    };
    f.context.fetch = async (url, options) => {
        const ok = value => ({ ok: true, json: async () => value });
        if (url === '/api/v2/bootstrap') {
            reads++;
            return ok({
                profile: { userId: 'synthetic-only', revision: reads === 1 ? '0' : '3' },
                locations: reads === 1 ? [] : [location],
                items: reads === 1 ? [] : [{ ...item, quantity: '8', locationName: location.name }], preferences: {},
            });
        }
        const request = new URL(url, 'http://test.invalid');
        assert.equal(request.pathname, '/api/v2/migrateFromData');
        assert.equal(options.method, 'POST');
        assert.equal(request.searchParams.get('inventoryView'), 'delta-v2');
        assert.deepEqual(JSON.parse(options.body), { data });
        return ok({
            success: true,
            importedItems: [{ cid: item.cid, name: data[0].name, cardNo: data[0].no, rarity: data[0].rare, illustration: data[0].illust, qty: 5 }],
            inventoryDelta: { version: 2, fromRevision, revision: String(Number(fromRevision) + 1), locations: [location], items: [item] },
        });
    };
    await f.loginDemo({ inventoryCsvReferenceVersion: 1 });
    await f.backend.request('migrateFromData', {}, { data });
    const merged=await f.backend.request('getUserData');
    assert.equal(reads, 1);
    assert.deepEqual(Array.from(merged.allCards[0]), [
        '이전 카드명', '번호 없음', '1', 5, '새 위치', '2', '8912', 'imported', '65', '90', 'location',
    ]);
    assert.deepEqual({ ...f.backend.inventoryCsvEntry(item.id) }, {
        name: '카탈로그 카드명', number: '번호 없음', illustration: 2, catalogRef: data[0].catalogRef,
    });
    fromRevision = '2';
    await f.backend.request('migrateFromData', {}, { data });
    const reloaded = await f.backend.request('getUserData');
    assert.equal(reads, 2);
    assert.equal(reloaded.amount, 8);
});

test('사진 검색 및 사진 등록의 카드명 요청에서 음수 CID와 양수 CID를 함께 유지한다', async () => {
    for(const port of ['5005','']){
        const f=fixture({},null,'/','localhost',port);
        const lookups=[];
        f.context.fetch=async (url,options)=>{
            lookups.push([url,JSON.parse(options.body).cids]);
            return {ok:true,json:async()=>({cards:[]})};
        };
        await f.backend.lookupPhotoCardNames(['-8',-2,'12539',-8,0,'00','-01','2147483648','-2147483649'],port?'search':'registration');
        assert.deepEqual(lookups,[[port?'/api/v2/photo/card-names':'/api/v2/catalog/registration',['-8','-2','12539']]]);
    }
});

test('특수판의 API 참조는 CID와 CIID에만 음수를 허용한다', async () => {
    const f = inventoryFixture();
    const location = { id: 'box', name: '합성 보관함', position: 1 };
    const items = [['-8',1,'12'],['12539',-1,'13'],['-1',1,'-14'],['0',1,'15']].map(([cid,sourceCiid,artworkSourceId],i) => ({
        ...matchedInventoryItem('item'+i,location,1,'UR',String(30+i)),cid,sourceCiid,artworkSourceId,
    }));
    f.context.fetch = async url => ({ok:true,json:async()=>url==='/api/v2/bootstrap'
        ? {profile:{userId:'synthetic-only',revision:'0'},locations:[],items:[],preferences:{}}
        : {success:true,importedItems:items.map(item=>({cid:item.cid,name:item.name,cardNo:item.number,qty:1})),
            inventoryDelta:{version:2,fromRevision:'0',revision:'1',locations:[location],items}}});
    await f.loginDemo({inventoryCsvReferenceVersion:1});
    await f.backend.request('migrateFromData',{}, {data:items.map(item=>({name:item.name,no:item.number,qty:1}))});
    assert.deepEqual(items.map(item=>f.backend.inventoryCsvEntry(item.id).catalogRef),
        ['v1:30:-8:10:12:1','v1:31:12539:10:13:1',undefined,undefined]);
    assert.equal(f.backend.inventoryCsvEntry('item1').illustration,-1);
});

test('구형 가져오기 변경분은 레어도 ID를 복구하고 메타데이터가 없으면 다시 조회한다', async () => {
    const f = inventoryFixture();
    const location = { id: 'a', name: '첫 보관함', position: 1 };
    const others = { id: 'b', name: '두 번째 보관함', position: 2 };
    const migrated = matchedInventoryItem('migrated', location, 2, '울트라 레어');
    const newItem = matchedInventoryItem('new', others, 3);
    const unresolved = {
        id: 'unresolved', cid: null, variantId: null, rarityId: null, name: '미확정 카드', rarity: '1',
        locationId: others.id, locationName: others.name, quantity: '4',
        importDetails: { name: '미확정 카드', number: 'TEST-KR999', rarity: '1', illustration: '1' },
    };
    let revision = '7';
    let bootstrapReads = 0;
    const saved = [migrated, newItem, unresolved];
    const completeImport = async (id, variantId, quantity) => {
        const item = matchedInventoryItem(id, location, quantity, 'UR', variantId);
        await f.backend.request('migrateFromData', {}, { item });
        return f.backend.request('getUserData');
    };
    f.context.fetch = async (url, options) => {
        const ok = value => ({ ok: true, json: async () => value });
        if (url === '/api/v2/bootstrap') {
            bootstrapReads++;
            return ok({ success: true, profile: { userId: 'synthetic', revision }, generation: '0',
                locations: [location, others], items: [...saved], preferences: {} });
        }
        if (url === '/api/v2/membership') return ok({});
        const request = new URL(url, 'http://test.invalid');
        assert.equal(request.pathname, '/api/v2/migrateFromData');
        assert.equal(request.searchParams.get('inventoryView'), 'delta');
        const { item } = JSON.parse(options.body);
        const fromRevision = revision;
        revision = String(Number(revision) + 1);
        saved.push(item);
        return ok({
            success: true,
            importedItems: [{
                name: item.name, cid: item.cid, cardNo: item.number, rarity: 'UR', illustration: '1', qty: Number(item.quantity),
            }],
            inventoryDelta: { fromRevision, revision, locations: [], items: [{
                id: item.id, quantity: item.quantity, locationId: item.locationId, printingId: item.printingId, variantId: item.variantId,
            }] },
        });
    };
    await f.loginDemo();
    const initial = await f.backend.request('getUserData');
    assert.deepEqual(Object.entries(initial.inventoryDisplaySummary.rarities).sort(), [['1', 5], ['unmatched-rarity:1', 4]]);
    assert.deepEqual(Array.from(initial.allCards, row => [row[7], row[2]]), [
        ['migrated', '1'], ['new', '1'], ['unresolved', 'unmatched-rarity:1'],
    ]);
    assert.equal(f.backend.getInventoryRarityLabel('1'), '울트라 레어');
    assert.equal(f.backend.getInventoryRarityLabel('unmatched-rarity:1'), '1');

    const before = f.backend.getInventoryLocations();
    assert.equal(before, f.backend.getInventoryLocations());
    assert.deepEqual(Array.from(before, place => place.amount), [2n, 7n]);
    const merged = await completeImport('cached-import', '30', 6);
    const after = f.backend.getInventoryLocations();
    assert.notEqual(after, before);
    assert.deepEqual(Array.from(after, place => place.amount), [8n, 7n]);
    assert.equal(before[0].amount, 2n);
    assert.equal(bootstrapReads, 1);
    assert.equal(merged.allCards.find(row => row[7] === 'cached-import')[2], '1');
    assert.equal(f.backend.inventoryArtworkUrl('4007','cached-import'), '/api/v2/artwork-sources/2.webp');
    assert.deepEqual({...f.backend.inventoryCsvEntry('cached-import')}, {
        name: '합성 카드', number: 'TEST-KR001', illustration: 1, catalogRef: 'v1:30:4007:10:2:1',
    });
    assert.deepEqual({...f.backend.inventoryCsvEntry('unresolved')}, {catalogRef: 'v1:unmatched'});
    assert.deepEqual(Object.entries(merged.inventoryDisplaySummary.rarities).sort(), [['1', 11], ['unmatched-rarity:1', 4]]);

    const refreshed = await completeImport('uncached-import', '99', 7);
    assert.equal(bootstrapReads, 2);
    assert.equal(refreshed.allCards.find(row => row[7] === 'uncached-import')[2], '1');
    assert.deepEqual(Object.entries(refreshed.inventoryDisplaySummary.rarities).sort(), [['1', 18], ['unmatched-rarity:1', 4]]);
    assert.equal(refreshed.amount, 22);
});

test('이동·제거는 선택한 위치의 같은 변형 행에서 필요한 수량만 처리한다', async () => {
    const f = inventoryFixture();
    const source = { id: 'source', name: '출발 위치', position: 1 };
    const target = { id: 'target', name: '도착 위치', position: 2 };
    const other = { id: 'other', name: '별도 위치', position: 3 };
    const ambiguous = { id: 'ambiguous', name: '다른 변형이 섞인 위치', position: 4 };
    let revision = 3;
    const items = new Map([
        { ...matchedInventoryItem('migrated', source, 1, '울트라 레어'), importDetails: {
            name: '이관 당시 이름', number: 'OLD-PRINTING-NUMBER', rarity: '울트라 레어', illustration: '9',
        } },
        matchedInventoryItem('new', source, 2),
        matchedInventoryItem('other-import', other, 5, 'UR'),
        matchedInventoryItem('different-a', ambiguous, 1, 'UR', '31'),
        matchedInventoryItem('different-b', ambiguous, 1, '울트라 레어', '32'),
    ].map(item => [item.id, item]));
    const commands = [];
    const receipts = new Map();
    f.context.fetch = async (url, options) => {
        const ok = value => ({ ok: true, json: async () => value });
        if (url === '/api/v2/bootstrap') return ok({ success: true,
            profile: { userId: 'synthetic', revision: String(revision) }, generation: '0',
            locations: [source, target, other, ambiguous], items: [...items.values()], preferences: {},
        });
        if (url === '/api/v2/membership') return ok({});
        assert.equal(url, '/api/v2/inventory/commands');
        const command = JSON.parse(options.body);
        const { requestId, action, itemId, locationId, quantity } = command;
        commands.push(command);
        assert.match(requestId, /^[0-9a-f-]{36}$/);
        if (receipts.has(requestId)) {
            const { originalCommand, result } = receipts.get(requestId);
            assert.deepEqual(command, originalCommand);
            return ok({ ...result, replayed: true });
        }
        const original = items.get(itemId);
        assert.ok(original && Number(original.quantity) >= quantity);
        const changed = [], deleted = [];
        if (Number(original.quantity) === quantity) {
            deleted.push(itemId);
            items.delete(itemId);
        } else {
            const remaining = { ...original, quantity: String(Number(original.quantity) - quantity) };
            changed.push(remaining);
            items.set(itemId, remaining);
        }
        if (action === 'move') {
            assert.equal(original.locationId, source.id);
            assert.equal(locationId, target.id);
            const moved = { ...original, id: `moved-${itemId}`, locationId, locationName: target.name, quantity: String(quantity) };
            changed.push(moved);
            items.set(moved.id, moved);
        } else {
            assert.equal(original.locationId, target.id);
        }
        const result = { success: true, requestId, revision: String(++revision), changed, deleted };
        receipts.set(requestId, { originalCommand: command, result });
        if (commands.length === 2) throw Error('합성 응답 유실');
        return ok(result);
    };
    await f.loginDemo();
    const card = { name: '합성 카드', cardNo: 'TEST-KR001', cid: '4007', rarity: '1', illustration: '1' };
    const move = { moves: [{
        ...card, currentLoc: source.name, targetLoc: target.name, moveQty: 3,
        selection: { locationId: source.id, variantId: '30' },
    }] };
    const missing = await f.backend.request('moveCards', {}, { moves: [{ ...move.moves[0], targetLocationId:'missing' }] });
    assert.equal(missing.operationResults[0].status, 'fail');
    assert.equal(commands.length, 0);
    move.moves[0].targetLocationId = target.id;
    move.moves[0].targetLoc = '변경 전 이름';
    const partial = await f.backend.request('moveCards', {}, move);
    assert.equal(partial.operationResults[0].status, 'partial');
    assert.equal(partial.operationResults[0].failReason, 'unconfirmed_result');
    assert.equal(partial.operationResults[0].qty, commands[0].quantity);
    assert.deepEqual(Array.from(partial.allCards.filter(row => row[4] === target.name), row => row[7]),
        [`moved-${commands[0].itemId}`]);

    const moved = await f.backend.request('moveCards', {}, { moves: [{ ...move.moves[0], targetLoc: target.name, illustration: '9' }] });
    assert.equal(moved.operationResults[0].status, 'success');
    assert.equal(moved.operationResults[0].qty, 3);
    assert.equal(commands.length, 3);
    assert.deepEqual(commands.slice(0, 2).map(command => [command.itemId, command.quantity]).sort(), [['migrated', 1], ['new', 2]]);
    assert.deepEqual(commands[2], commands[1]);
    assert.deepEqual(Array.from(moved.allCards.filter(row => row[4] === target.name), row => [row[7], row[3]]).sort(),
        [['moved-migrated', 1], ['moved-new', 2]]);
    assert.equal(moved.allCards.some(row => row[4] === source.name), false);
    assert.equal(moved.allCards.find(row => row[7] === 'other-import')[3], 5);

    for (const selection of [
        { loc: ambiguous.name },
        { loc: target.name, itemId: 'other-import' },
        { loc: target.name, selection: { locationId: 'stale-location', variantId: '30' } },
        { loc: target.name, selection: { locationId: target.id, variantId: '80' } },
    ]) {
        const refused = await f.backend.request('discardCards', {}, { discards: [{ ...card, ...selection, qty: 1 }] });
        assert.equal(refused.operationResults[0].status, 'fail');
        assert.equal(commands.length, 3);
    }
    const discarded = await f.backend.request('discardCards', {}, { discards: [{
        ...card, loc: target.name, qty: 3, selection: { locationId: target.id, variantId: '30' },
    }] });
    assert.equal(discarded.operationResults[0].status, 'success');
    assert.equal(discarded.operationResults[0].qty, 3);
    assert.deepEqual(commands.slice(3).map(command => [command.itemId, command.quantity]).sort(), [['moved-migrated', 1], ['moved-new', 2]]);
    assert.equal(discarded.allCards.some(row => row[4] === target.name), false);
    assert.equal(discarded.allCards.find(row => row[7] === 'other-import')[3], 5);
    assert.deepEqual(Object.entries(discarded.inventoryDisplaySummary.rarities), [['1', 7]]);
});

test('가져오기 영수증을 복구한 뒤 최신 보유 목록을 읽고 초기화 후에는 옛 수량을 표시하지 않는다', async () => {
    const f = fixture({}, 'test-only-session');
    Object.assign(f.context,{window:f.context,UserStore:{settings:{}},document:{getElementById:()=>({})},
        applyUserData(){},updateUserInfoCard(){},renderLinkedAccounts(){},syncMembershipHeader(){},showLoading(){},getAppModal:()=>({close(){}}),showToast(){}});
    let revision='1';
    const oldItem={ id:'item', name:'합성 카드', quantity:'5', locationName:'합성 보관함',
        importDetails:{name:'합성 카드',number:'TEST-001',rarity:'기본',illustration:'2'} };
    f.context.fetch=async (url,options)=>{
        f.requests.push({url,options});
        const parsed=new URL(url,'http://test.invalid');
        const ok=value=>({ok:true,json:async()=>value});
        assert.equal(options.headers.Authorization,'Bearer test-only-session');
        if(parsed.pathname==='/api/v2/bootstrap'){
            const items=revision==='1'?[oldItem]:[];
            return ok({profile:{userId:'synthetic-only',revision},locations:[],items,preferences:{}});
        }
        if(parsed.pathname==='/api/v2/clearUserData'){
            assert.equal(options.method,'POST');
            revision='2';
            return ok({success:true,revision});
        }
        if(parsed.pathname==='/api/v2/checkSheet'){
            assert.equal(options.method,'GET');
            assert.equal(parsed.searchParams.get('targetId'),'sample-sheet');
            return ok({status:'OK'});
        }
        assert.ok(['/api/v2/migrateFromData','/api/v2/migrateFromSheet'].includes(parsed.pathname));
        if(options.method==='POST')return {ok:false,status:409,json:async()=>({code:'SHEET_CHANGED',message:'시트를 다시 확인해 주세요.'})};
        assert.equal(parsed.searchParams.get('importRequestId'),'synthetic-request');
        return ok({success:true,importRequest:{status:'completed'},result:{success:true,importedQty:5}});
    };
    await f.loginDemo();
    assert.equal((await f.backend.request('checkSheet',{targetId:'sample-sheet'})).status,'OK');
    await assert.rejects(f.backend.request('migrateFromSheet',{},{}),{code:'SHEET_CHANGED',message:'시트를 다시 확인해 주세요.'});
    const before=await f.backend.request('getUserData');
    assert.equal(before.amount,5);
    assert.equal(before.allCards[0][5],'2');
    await f.backend.request('clearUserData',{},{});
    const result=await f.backend.request('migrateFromData',{importRequestId:'synthetic-request'},null);
    assert.equal(result.result.importedQty,5);
    assert.equal((await f.backend.request('getUserData')).amount,0);
    assert.equal(f.requests.filter(({url})=>url==='/api/v2/bootstrap').length,2);
});

test('공개 카드 조회는 같은 출처 API에서 상세 텍스트·그림 출처를 연결한다', async () => {
    const f = fixture();
    const value = await f.backend.request('getCardMetadata', { cid: '4007' });
    assert.equal(value.info[0][3], '합성 카드 설명');
    assert.equal(value.info[15], 3000);
    assert.deepEqual(f.requests.map(r => r.url), ['/api/v2/cards/4007?locale=ko']);
    let source;
    const image = await f.backend.preloadArtwork('4007', '1', { createImage: () => ({
        set src(value) { source = value; queueMicrotask(() => this.onload()); },
    }) });
    assert.equal(image.status, 'loaded'); assert.equal(source, '/api/v2/artwork-sources/2.webp');
});

test('사진 등록은 이름만 있는 일반 후보의 상세와 이미지를 한 번씩 받아 카드 조회와 공유한다', async () => {
    const f = fixture();
    let images = 0;
    const load = () => f.backend.preloadArtwork('4007', '1', {
        photoRegistration: true,
        createImage: () => ({ set src(url) { images++; queueMicrotask(() => this.onload()); } }),
    });
    const [first, second] = await Promise.all([load(), load(), f.backend.request('getCardMetadata', {cid:'4007'})]);
    assert.equal(first.url, '/api/v2/artwork-sources/2.webp');
    assert.equal(second.url, first.url);
    assert.equal((await load()).url, first.url);
    assert.equal(images, 1);
    assert.deepEqual(f.requests.map(r => r.url), ['/api/v2/cards/4007?locale=ko']);
});

test('사진 등록의 한 후보 조회 실패는 다른 후보를 막지 않고 재시도할 수 있다', async () => {
    const f = fixture();
    const options = { photoRegistration:true,
        createImage: () => ({ set src(url) { queueMicrotask(() => this.onload()); } }) };
    const load = cid => f.backend.preloadArtwork(cid, 1, options);
    const [bad, good] = await Promise.all([load('4008'), load('4007')]);
    assert.equal(bad.url, null);
    assert.equal(good.status, 'loaded');
    assert.equal((await load('4008')).status, 'error');
    assert.equal(f.requests.filter(r => r.url.includes('/cards/4008?')).length, 2);
});

test('사진 검색은 캐시가 비어도 음수 CIID와 발매 지역이 모두 일치하는 원화만 읽는다', async () => {
    const hash = '7'.repeat(64);
    const f = fixture({ artworks: [{ id:'38', locales:['ja'], sources:[
        { id:'2', locale:'ko', ciid:1, released:true, imageAssetHash:'8'.repeat(64) },
        { id:'3', locale:'ja', ciid:-1, released:true, imageAssetHash:hash },
        { id:'4', locale:'en', ciid:-1, released:false, imageAssetHash:hash },
    ] }] });
    const load = artworkKey => f.backend.preloadArtwork('4007', -1, { artworkKey,
        createImage: () => ({ set src(_url) { queueMicrotask(() => this.onload()); } }) });
    assert.equal((await load('4007:ja:-1')).url, `/api/v2/artwork-sources/3/${hash}.webp`);
    for (const key of ['4007:ko:-1', '4007:en:-1', '4007:ja:1', '4008:ja:-1']) {
        assert.equal((await load(key)).status, 'error');
    }
});

test('사진 등록은 선택한 지역 원화의 수록 번호가 하나로 확정될 때만 그 번호를 사용한다', async () => {
    const item = { cid:'4007', ciid:-1, artworkKey:'4007:ja:-1' };
    const card = {
        artworks:[{ id:'38', locales:['ja'], sources:[{ id:'2', locale:'ja', ciid:-1, released:true }] }],
        printings:[{ id:'10', locale:'ja', number:'TEST-JP001' }],
        variants:[{ id:'30', printingId:'10', rarityId:'1', artworkId:'38', artworkSourceId:'2' }],
    };
    const f = fixture(card);
    assert.equal(await f.backend.photoPrintingNumber(item), 'TEST-JP001');
    assert.equal(await f.backend.photoPrintingNumber({ ...item, artworkKey:'4007:ko:-1' }), null);
    assert.equal(await f.backend.photoPrintingNumber({ cid:'4007', ciid:1 }), null);
    const multi = fixture({ ...card,
        printings:[...card.printings,{ id:'11', locale:'ja', number:'TEST-JP002' }],
        variants:[...card.variants,{ ...card.variants[0], id:'31', printingId:'11' }],
    });
    assert.equal(await multi.backend.photoPrintingNumber(item), null);
    assert.equal(await multi.backend.photoPrintingNumber(item, ['TEST-JP002']), 'TEST-JP002');
    assert.equal(await multi.backend.photoPrintingNumber(item, ['TEST-JP001','TEST-JP002']), null);
    assert.equal(await multi.backend.photoPrintingNumber({cid:'4007'}, ['TEST-JP00']), null);
    assert.equal(await multi.backend.photoPrintingNumber({...item,artworkKey:'4007:ko:-1'}, ['TEST-JP002']), null);
    multi.context.PhotoCardOCR = { confirmNumber: () => 'TEST-JP002' };
    assert.equal(await multi.backend.photoPrintingNumber(item, ['TEST-JPOO2']), 'TEST-JP002');
    assert.equal(await multi.backend.photoPrintingNumber(item, ['TEST-JP001']), 'TEST-JP001');
    assert.equal(await multi.backend.photoPrintingNumber(item, ['TEST-JP001','TEST-JP002']), null);
    assert.equal(await multi.backend.photoPrintingNumber({...item,artworkKey:'4007:ko:-1'}, ['TEST-JPOO2']), null);
    const duplicate = fixture({ ...card,
        printings:[...card.printings,{ ...card.printings[0],id:'11' }],
        variants:[...card.variants,{ ...card.variants[0], id:'31', printingId:'11' }],
    });
    duplicate.context.PhotoCardOCR = { confirmNumber: () => 'TEST-JP001' };
    assert.equal(await duplicate.backend.photoPrintingNumber(item,['TEST-JPOO1']),null);
    const [blocked] = await duplicate.backend.photoNumberOptions([item]);
    assert.deepEqual([...blocked.numbers],['TEST-JP001']);
    assert.equal(blocked.blocked.has('TEST-JP001'),true);
    const [allowed,wrongArtwork] = await multi.backend.photoNumberOptions([item,{...item,artworkKey:'4007:ko:-1'}]);
    assert.equal(allowed.blocked.size,0);
    assert.equal(wrongArtwork.blocked.size,2);
});

test('팩의 원화 미리 읽기는 동일 이미지 요청을 합치고 OF와 개별 판본 주소를 보존한다', async () => {
    const hash = 'a'.repeat(64), requests = [];
    const f = fixture({ artworks: ['ko','ja','en'].map((locale, i) => ({
        id: String(38+i), locales:[locale], sources: [
            { id:String(2+i), locale, ciid:1, released:true, imageAssetHash:hash, overframe:i===2 },
        ],
    })) });
    f.context.Image = class { set src(url) { requests.push(url); queueMicrotask(() => this.onload()); } };
    const results = await f.backend.preloadCard('4007');
    assert.equal(results.length, 3);
    assert.equal(requests.length, 2);
    assert.equal(results[2].overframe, true);
    const second = await f.backend.preloadArtwork('4007', 2);
    assert.equal(second.url, `/api/v2/artwork-sources/3/${hash}.webp`);
});

test('Supabase 일러스트 미리 로딩은 진행 중 요청을 공유하며 실패 뒤 다시 요청한다', async () => {
    const f = fixture();
    await f.backend.request('getCardMetadata', { cid: '4007' });
    const requests = [];
    const options = { createImage: () => ({
        set src(url) {
            requests.push(url);
            queueMicrotask(() => requests.length === 1 ? this.onerror() : this.onload());
        },
    }) };
    const first = f.backend.preloadArtwork('4007', '1', options);
    assert.strictEqual(f.backend.preloadArtwork('4007', 1, options), first);
    assert.deepEqual({ ...await first }, { status: 'error', url: null });
    const url = '/api/v2/artwork-sources/2.webp';
    assert.deepEqual({ ...await f.backend.preloadArtwork('4007', '1', options) }, { status: 'loaded', url });
    await f.backend.preloadArtwork('4007', '1', options);
    assert.deepEqual(requests, [url, url]);
});

test('Supabase 일러스트 갤러리는 같은 이미지의 발매 지역을 합치고 아시아 영어권을 구분한다', async () => {
    const source = { ciid: 1, imageCiid: 1, imageVariant: 'base' };
    const f = fixture({ artworks: [{ id: '38', locales: ['ko', 'ae', 'ja'], sources: [
        { ...source, id: '2', locale: 'ko', released: true },
        { ...source, id: '3', locale: 'ae', released: true },
        { ...source, id: '4', locale: 'ja', released: false },
        { ...source, id: '5', locale: 'ja', ciid: 7, imageCiid: 7, released: true },
    ] }] });
    f.context.Image = class {
        set src(_url) { queueMicrotask(() => this.onload()); }
    };
    await f.backend.request('getCardMetadata', { cid: '4007' });
    const entries = await f.backend.galleryEntries('4007');
    assert.deepEqual(Array.from(entries, ([id, regions]) => [id, [...regions]]),
        [['image:1:base', ['한국', '아시아']], ['image:7:base', ['일본']]]);
});

test('5005는 구형 연결이 없는 판본도 로컬 HD Arts 대신 운영 소스 ID로 요청한다', async () => {
    const f = fixture({ artworks: [{ id:'38', locales:['ko'], sources:[
        { id:'2', locale:'ko', ciid:1, released:true },
    ] }] }, null, '/', 'localhost', '5005');
    f.context.IllustrationImages = { resolveHdArts: () => assert.fail('로컬 후보 사용 금지') };
    f.context.Image = class { set src(_url) { queueMicrotask(() => this.onload()); } };
    await f.backend.request('getCardMetadata', { cid:'4007' });
    const [[id]] = await f.backend.galleryEntries('4007');
    const image = await f.backend.preloadArtwork('4007', id, { gallery:true });
    assert.equal(image.url, '/api/v2/artwork-sources/2.webp');
});

test('상세 갤러리는 기존 이미지의 최소 공식 CIID 순으로 정렬하고 동순위에서만 지정 지역을 우선한다', async () => {
    const a = 'a'.repeat(64), b = 'b'.repeat(64), c = 'c'.repeat(64);
    const f = fixture({ artworks: [{ id: '38', locales: ['ko','ja','en'], sources: [
        { id:'2', locale:'ko', ciid:2, imageAssetHash:c, released:true },
        { id:'3', locale:'en', ciid:4, imageAssetHash:a, released:true },
        { id:'4', locale:'ja', ciid:1, imageAssetHash:a, released:true },
        { id:'5', locale:'ko', ciid:1, imageAssetHash:b, released:true },
    ] }] });
    f.context.Image = class { set src(_url) { queueMicrotask(() => this.onload()); } };
    await f.backend.request('getCardMetadata', { cid:'4007' });
    const ids = async () => Array.from(await f.backend.galleryEntries('4007'), ([id]) => id);
    assert.deepEqual(await ids(), ['stored:'+b, 'stored:'+a, 'stored:'+c]);
    f.context.UIStore.currentRegion = 'ja';
    assert.deepEqual(await ids(), ['stored:'+a, 'stored:'+b, 'stored:'+c]);
});

test('같은 파일을 쓰는 일반판과 오버프레임은 다른 갤러리 항목으로 유지한다', async () => {
    const hash = '4'.repeat(64);
    const f = fixture({ artworks: [{ id:'38', locales:['ko'], sources:[
        { id:'2', locale:'ko', ciid:1, released:true, imageAssetHash:hash },
        { id:'3', locale:'ko', ciid:2, released:true, imageAssetHash:hash, overframe:true },
    ] }] });
    f.context.Image = class { set src(_url) { queueMicrotask(() => this.onload()); } };
    await f.backend.request('getCardMetadata', { cid:'4007' });
    const entries = await f.backend.galleryEntries('4007');
    assert.equal(entries.length, 2);
    const [ordinary, overframe] = await Promise.all(entries.map(([id]) => f.backend.preloadArtwork('4007', id, { gallery:true })));
    assert.equal(ordinary.url, `/api/v2/artwork-sources/2/${hash}.webp`);
    assert.equal(ordinary.overframe, undefined);
    assert.equal(overframe.url, `/api/v2/artwork-sources/3/${hash}.webp`);
    assert.equal(overframe.overframe, true);
});

test('이름·번호 조회와 상세 캐시는 공식 카드 페이지의 지역 목록을 같은 계약으로 전달한다', async () => {
    const f = fixture({ localizations: [
        { locale: 'en', name: 'Synthetic card' }, { locale: 'ko', name: '합성 카드' },
        { locale: 'ja', name: '合成カード' }, { locale: 'ko', name: '합성 카드' },
        { locale: 'unsupported', name: '제외할 지역' },
    ] });
    const expected = { id: '4007', locale: 'ko', locales: ['ko', 'ja', 'en'] };
    for (const [action, params] of [
        ['searchCardByName', { name: '합성 카드' }],
        ['searchCardByNo', { cardNo: 'TEST-KR001' }],
        ['getCardMetadata', { cid: '4007' }],
    ]) {
        const value = await f.backend.request(action, params);
        assert.deepEqual(JSON.parse(JSON.stringify(value.linkData)), expected, action);
        assert.deepEqual(JSON.parse(JSON.stringify(f.context.cidMetaMemoryCache.get('4007').linkData)), expected);
        assert.deepEqual(JSON.parse(JSON.stringify(f.backend.getCardLinkData('4007'))), expected);
    }
    assert.equal(f.backend.getCardLinkData('9999'), null);
});

test('지역이 하나뿐인 카드는 현재 화면 지역과 달라도 존재하는 공식 페이지로 직접 연결한다', async () => {
    const f = fixture({ localizations: [{ locale: 'ja', name: '合成カード' }] });
    const value = await f.backend.request('getCardMetadata', { cid: '4007' });
    assert.deepEqual(JSON.parse(JSON.stringify(value.linkData)), { id: '4007', locale: 'ja', locales: ['ja'] });
});

test('설정 저장의 인증 실패는 유지하고 자동 재시도·다른 API 호출을 하지 않는다', async () => {
    const f = fixture();
    await assert.rejects(f.backend.request('updateUserSettings', {}, { settings: { theme: 'dark' } }), { message: 'UNAUTHORIZED', status: 401 });
    assert.equal(f.requests.length, 1); assert.equal(f.requests[0].url, '/api/v2/preferences');
    assert.equal(f.requests[0].options.method, 'POST');
});

test('Supabase 기본 페이지에서 연결 모듈이 없으면 기존 요청 경로로 복귀하지 않는다', async () => {
    const source = fs.readFileSync(require.resolve('../public/script.js'), 'utf8');
    const request = source.match(/async function requestApi\(action, params = \{\}, postData = null\) \{[\s\S]*?\n\}/)[0];
    let sent = 0;
    const context = vm.createContext({ document: { documentElement: { dataset: { backend: 'supabase' } } }, fetch: () => { sent++; } });
    vm.runInContext(request, context);
    await assert.rejects(context.requestApi('getUserData'), /Supabase 연결 모듈/);
    assert.equal(sent, 0);
});

test('추천 응답을 기다리다 입력란을 벗어나면 늦은 결과로 목록을 다시 열지 않는다', async () => {
    const f = fixture({ matchedNames: ['합성 카드'], matchedNumbers: [] });
    const input = { value: '합성' };
    f.context.document = { activeElement: input, getElementById: () => input };
    const pending = f.backend.prepareSuggestions('합성', false);
    f.context.document.activeElement = null;
    assert.equal(await pending, false);
    f.context.document.activeElement = input;
    assert.deepEqual(Array.from(await f.backend.prepareSuggestions('합성', false), item => item.value), ['합성 카드']);
});

test('현재 검색어의 추천 실패만 표시할 수 있게 전달한다', async () => {
    const f = fixture();
    const input = { value: '합성' };
    f.context.document = { activeElement: input, getElementById: () => input };
    f.context.fetch = async () => { throw new Error('합성 추천 조회 실패'); };

    await assert.rejects(f.backend.prepareSuggestions('합성', false), /합성 추천 조회 실패/);
    const stale = f.backend.prepareSuggestions('합성', false);
    f.context.document.activeElement = null;
    assert.equal(await stale, false);
});

test('후보 API는 필드별 상한을 사용하고 공유 번호는 정확 조회를 끝까지 이어 간다', async () => {
    const f = fixture();
    const input = { value: '0' };
    Object.assign(f.context, {
        window: f.context, UserStore: {},
        document: { activeElement: input, getElementById: id => id === 'card-search' ? input : {} },
    });
    const calls = [];
    f.context.fetch = async url => {
        const resource = new URL(url, 'http://localhost');
        if (resource.pathname === '/api/v2/environment') return {
            ok: true, json: async () => ({ environment: 'demo', authMode: 'demo', cardSuggestionVersion: 1 }),
        };
        const params = Object.fromEntries(resource.searchParams);
        calls.push(params);
        const result = params.view === 'number-cards' ? {
            cards: [{ cid: params.after === '0' ? '4007' : '4011', name: params.after === '0' ? '합성 카드 A' : '합성 카드 B' }],
            next: params.after === '0' ? '4007' : null,
        } : { suggestions: params.field ? [{ type: 'number', value: 'TEST-KR001' }]
            : [{ type: 'name', value: '합성 카드 A', cid: '4007', cardType: 'Monster' }] };
        return { ok: true, json: async () => result };
    };

    await f.backend.initAuth();
    assert.deepEqual(Array.from(await f.backend.prepareSuggestions('0', false), item => item.value), ['합성 카드 A']);
    assert.deepEqual(Array.from(await f.backend.registrationSuggestions('0', 'no', undefined, 8), item => item.value), ['TEST-KR001']);
    const cards = await f.backend.registrationNumberCards('TEST-KR001', () => true);
    assert.deepEqual(Array.from(cards, item => [item.cid, item.value]), [['4007', '합성 카드 A'], ['4011', '합성 카드 B']]);
    assert.deepEqual(calls.map(({ q, view, field, after, limit }) => [q, view, field, after, limit]), [
        ['0', 'candidates', undefined, '0', '5'], ['0', 'candidates', 'number', '0', '8'],
        ['TEST-KR001', 'number-cards', 'number', '0', '100'], ['TEST-KR001', 'number-cards', 'number', '4007', '100'],
    ]);
});

test('번호 검색의 첫 페이지에서 음수 CID로 이어지고 같은 커서는 거부한다',async()=>{
    const f=fixture();
    Object.assign(f.context,{window:f.context,UserStore:{},document:{getElementById:()=>({})}});
    const pages=['-8','-2','4007',null];
    f.context.fetch=async url=>{
        const path=new URL(url,'http://localhost').pathname;
        return {ok:true,json:async()=>path==='/api/v2/environment'
            ? {environment:'demo',authMode:'demo',cardSuggestionVersion:1}
            : {cards:[],next:pages.shift()}};
    };
    await f.backend.initAuth();
    await f.backend.registrationNumberCards('ABC-01',()=>true);
    assert.equal(pages.length,0);
    pages.push('-1','-1');
    await assert.rejects(f.backend.registrationNumberCards('ABC-01',()=>true),/카드 번호 응답/);
});

test('구형 API에서도 자모를 이어 쓸 수 있는 카드 이름을 조회한다', async () => {
    const f = fixture();
    f.context.YgoCardNameAutocomplete = require('../public/card-name-autocomplete.js');
    const queries = [];
    f.context.fetch = async url => {
        const params = new URL(url, 'http://localhost').searchParams;
        queries.push(params.get('q'));
        assert.equal(params.get('field'), 'name');
        return { ok: true, json: async () => ({ next: null, cards: params.get('q') === '푸른눈의'
            ? [{ cid: '4007', matchedNames: ['푸른 눈의 백룡'] }] : [] }) };
    };
    const candidates = await f.backend.registrationSuggestions('푸른 눈으', 'name');
    assert.deepEqual(queries, ['푸른눈으', '푸른눈의']);
    assert.deepEqual(Array.from(candidates, ({ value }) => value), ['푸른 눈의 백룡']);
});

test('메인 번호 추천은 같은 번호의 모든 카드와 수록판 언어를 보여주고 상세 응답을 재사용한다', async () => {
    const f = fixture();
    const number = 'TEST-JP001';
    const input = { value: number };
    f.context.document = { activeElement: input, getElementById: () => input };
    const raw = [{ type: 'number', value: number }];
    f.context.YgoCardSuggestionIndex = { get: () => raw };
    const { card } = await (await f.context.fetch('/api/v2/cards/4007?locale=ko')).json();
    const makeCard = (cid, names) => ({
        ...card, cid,
        printings: [{ ...card.printings[0], locale: 'ja', number }],
        localizations: Object.entries(names).map(([locale, name]) => ({ locale, name })),
    });
    const cards = {
        '4007': makeCard('4007', { ja: 'カード A', ko: '카드 A' }),
        '4011': makeCard('4011', { ja: 'カード B', en: 'Card B' }),
    };
    const pages = [];
    const details = [];
    f.context.fetch = async url => {
        const resource = new URL(url, 'http://localhost');
        const respond = data => ({ ok: true, json: async () => data });
        if (resource.pathname === '/api/v2/search') {
            const after = resource.searchParams.get('after');
            assert.equal(resource.searchParams.get('q'), number);
            pages.push(after);
            return respond(after === '0' ? {
                cards: [{ cid: '4006', matchedNumbers: [number + 'A'] }, { cid: '4007', matchedNumbers: [number] }],
                next: '4007',
            } : { cards: [{ cid: '4011', matchedNumbers: [number] }], next: null });
        }
        const cid = resource.pathname.split('/').at(-1);
        details.push(cid);
        assert.ok(cards[cid]);
        return respond({ card: cards[cid] });
    };
    assert.equal(f.backend.getCachedMainSuggestions(raw), undefined);
    const row = ({ cid, value, cardType, numberName, koreanName }) => [cid, value, cardType, numberName, koreanName];
    const expected = [['4007', number, 'Monster', 'カード A', '카드 A'], ['4011', number, 'Monster', 'カード B', undefined]];
    assert.deepEqual(Array.from(await f.backend.prepareSuggestions(number, false), row), expected);
    assert.deepEqual(Array.from(f.backend.getCachedMainSuggestions(raw), row), expected);
    assert.equal(await f.backend.resolveRecentCardPresentation(number, 'number'), null);
    const recent = await f.backend.resolveRecentCardPresentation(number, 'number', '4011');
    assert.deepEqual([recent.cid, recent.displayName, recent.cardType], ['4011', 'カード B', 'Monster']);
    await f.backend.request('getCardMetadata', { cid: '4011' });
    assert.deepEqual(pages, ['0', '4007']);
    assert.deepEqual(details, ['4007', '4011']);
});

test('이름 후보는 종류를 확인한 뒤에만 반환하고 완료된 종류를 재사용한다', async () => {
    const f = fixture({ type: 'Spell' });
    const input = { value: '합성 카드' };
    const raw = [{ type: 'name', value: input.value, cid: '4007' }];
    f.context.document = { activeElement: input, getElementById: () => input };
    f.context.YgoCardSuggestionIndex = { get: () => raw };
    const fetch = f.context.fetch;
    let release;
    f.context.fetch = (...args) => new Promise(resolve => { release = () => resolve(fetch(...args)); });

    let settled = false;
    const pending = f.backend.prepareSuggestions(input.value, false).finally(() => { settled = true; });
    await Promise.resolve();
    assert.equal(settled, false);
    assert.equal(f.backend.getCachedMainSuggestions(raw), undefined);
    release();
    assert.equal((await pending)[0].cardType, 'Spell');
    assert.equal(f.backend.getCachedMainSuggestions(raw)[0].cardType, 'Spell');
    assert.equal((await f.backend.prepareSuggestions(input.value, false))[0].cardType, 'Spell');
    assert.equal(f.requests.length, 1);
});

test('로컬 대체 색인은 메인 검색과 이름 등록에서 자소 후보를 조회하고 재사용한다', async () => {
    const f = fixture({}, 'test-only-session');
    const input = { value: '블랙 맺' };
    f.context.document = { documentElement: { dataset: { localCardCandidates: '1' } },
        activeElement: input, getElementById: () => input };
    f.context.YgoCardNameAutocomplete = require('../public/card-name-autocomplete.js');
    let indexed;
    let workerLookups = 0;
    f.context.YgoCardSuggestionIndex = {
        get: () => indexed, canSearch: () => true,
        async lookup() { workerLookups++; },
    };
    const requests = [];
    f.context.fetch = async (url, options) => {
        const params = Object.fromEntries(new URL(url, 'http://localhost').searchParams);
        requests.push(params);
        assert.equal(options.headers.Authorization, undefined);
        return { ok: true, json: async () => params.source === 'local'
            ? { success: true, suggestions: [{ type: 'name', value: '블랙 매지션', cid: '4007', cardType: 'Monster' }] }
            : { cards: [], next: null } };
    };

    assert.deepEqual(Array.from(await f.backend.prepareSuggestions(input.value, false), item => item.value), ['블랙 매지션']);
    assert.deepEqual(Array.from(await f.backend.prepareSuggestions(input.value, false), item => item.value), ['블랙 매지션']);
    assert.equal(workerLookups, 1);
    indexed = [{ type: 'name', value: '블랙 매지션 걸', cid: '4011', cardType: 'Monster' }];
    assert.deepEqual(Array.from(await f.backend.prepareSuggestions(input.value, false), item => item.value), ['블랙 매지션 걸']);
    assert.equal(workerLookups, 1);
    assert.deepEqual(Array.from(await f.backend.registrationSuggestions('블랙 매짓', 'name', undefined, 8), item => item.value), ['블랙 매지션']);
    assert.deepEqual(Array.from(f.backend.getCachedLocalCardSuggestions('블 랙 매 짓', 'name', 8), item => item.value), ['블랙 매지션']);
    await f.backend.registrationSuggestions('블랙 맺', 'no', undefined, 8);
    assert.deepEqual(requests.map(({ q, field, limit, mode, view, source }) => [q, field, limit, mode, view, source]), [
        ['블랙 맺', undefined, '5', 'autocomplete', 'candidates', 'local'],
        ['블랙 매짓', 'name', '8', 'autocomplete', 'candidates', 'local'],
        ['블랙 맺', 'number', '25', 'autocomplete', 'suggestions', undefined],
    ]);
});

test('로컬 대체 조회의 누락과 오류는 시험 API로 이어지고 취소는 대기를 끝낸다', async () => {
    const f = fixture();
    f.context.document = { documentElement: { dataset: { localCardCandidates: '1' } } };
    f.context.YgoCardNameAutocomplete = require('../public/card-name-autocomplete.js');
    const requests = [];
    const controller = new AbortController();
    const aborted = Error('새 입력');
    let snapshotAvailable = false;
    f.context.fetch = async (url, { signal }) => {
        const params = new URL(url, 'http://localhost').searchParams;
        const query = params.get('q');
        requests.push([query, params.get('source')]);
        if (params.get('source') !== 'local') return { ok: true, json: async () => ({ cards: [], next: null }) };
        if (query === '블랙 매짓') return { ok: false, status: 503, json: async () => ({ code: 'SERVICE_UNAVAILABLE' }) };
        if (query === '블랙 매지션') {
            assert.equal(signal, controller.signal);
            controller.abort(aborted);
        }
        return { ok: true, json: async () => ({ success: true,
            suggestions: snapshotAvailable && query === '블랙 맺'
                ? [{ type: 'name', value: '블랙 매지션', cid: '4007' }] : null }) };
    };

    assert.equal((await f.backend.registrationSuggestions('블랙 맺', 'name')).length, 0);
    assert.equal((await f.backend.registrationSuggestions('블랙 매짓', 'name')).length, 0);
    assert.equal(f.backend.getCachedCardSuggestions('블랙 맺', 'name'), undefined);
    assert.equal(f.backend.getCachedCardSuggestions('블랙 매짓', 'name'), undefined);
    snapshotAvailable = true;
    assert.deepEqual(Array.from(await f.backend.registrationSuggestions('블랙 맺', 'name'), item => item.value), ['블랙 매지션']);
    await assert.rejects(f.backend.registrationSuggestions('블랙 매지션', 'name', controller.signal), aborted);
    assert.deepEqual(requests, [
        ['블랙 맺', 'local'], ['블랙 맺', null], ['블랙 매짓', 'local'], ['블랙 매짓', null],
        ['블랙 맺', 'local'], ['블랙 매지션', 'local'],
    ]);
});

test('늦은 원격 추천은 먼저 회복된 로컬 추천 캐시를 덮지 않는다', async () => {
    const f = fixture();
    f.context.document = { documentElement: { dataset: { localCardCandidates: '1' } } };
    f.context.YgoCardNameAutocomplete = require('../public/card-name-autocomplete.js');
    const remote = Promise.withResolvers();
    const waiting = Promise.withResolvers();
    const suggestions = [{ type: 'name', value: '블랙 매지션', cid: '4007' }];
    let snapshotAvailable = false;
    f.context.fetch = async url => {
        if (new URL(url, 'http://localhost').searchParams.get('source') === 'local') {
            return { ok: true, json: async () => ({ suggestions: snapshotAvailable ? suggestions : null }) };
        }
        waiting.resolve();
        return remote.promise;
    };

    const first = f.backend.registrationSuggestions('블랙 맺', 'name');
    await waiting.promise;
    snapshotAvailable = true;
    assert.deepEqual(await f.backend.registrationSuggestions('블랙 맺', 'name'), suggestions);
    remote.resolve({ ok: true, json: async () => ({ cards: [{ cid: '4011', matchedNames: ['블랙 매지션 걸'] }] }) });
    assert.deepEqual(await first, suggestions);
    assert.deepEqual(f.backend.getCachedLocalCardSuggestions('블랙 맺', 'name', 25), suggestions);
});

test('로컬 응답이 늦게 비었더라도 복구된 후보가 있으면 원격 요청을 시작하지 않는다', async () => {
    const f = fixture();
    f.context.document = { documentElement: { dataset: { localCardCandidates: '1' } } };
    f.context.YgoCardNameAutocomplete = require('../public/card-name-autocomplete.js');
    const initialLocal = Promise.withResolvers();
    const suggestions = [{ type: 'name', value: '블랙 매지션', cid: '4007' }];
    let localReads = 0;
    f.context.fetch = async url => {
        assert.equal(new URL(url, 'http://localhost').searchParams.get('source'), 'local');
        if (++localReads === 1) return initialLocal.promise;
        return { ok: true, json: async () => ({ suggestions }) };
    };

    const first = f.backend.registrationSuggestions('블랙 맺', 'name');
    assert.deepEqual(await f.backend.registrationSuggestions('블랙 맺', 'name'), suggestions);
    initialLocal.resolve({ ok: true, json: async () => ({ suggestions: null }) });
    assert.deepEqual(await first, suggestions);
    assert.equal(localReads, 2);
});

test('로컬 후보를 기다리는 사이 지역을 바꿔도 시작 지역으로 원격 추천을 요청한다', async () => {
    const f = fixture();
    f.context.document = { documentElement: { dataset: { localCardCandidates: '1' } } };
    f.context.YgoCardNameAutocomplete = require('../public/card-name-autocomplete.js');
    const local = Promise.withResolvers();
    const requests = [];
    f.context.fetch = async url => {
        const params = new URL(url, 'http://localhost').searchParams;
        const locale = params.get('locale');
        const source = params.get('source');
        requests.push([locale, source]);
        if (source === 'local') return local.promise;
        return { ok: true, json: async () => ({ cards: [{ cid: '4007', matchedNames: [locale + ' 블랙 매지션'] }] }) };
    };

    const pending = f.backend.registrationSuggestions('블랙 맺', 'name');
    f.context.UIStore.currentRegion = 'en';
    local.resolve({ ok: true, json: async () => ({ suggestions: null }) });
    assert.deepEqual(Array.from(await pending, ({ value }) => value), ['ko 블랙 매지션']);
    assert.deepEqual(requests, [['ko', 'local'], ['ko', null]]);
    assert.equal(f.backend.getCachedCardSuggestions('블랙 맺', 'name'), undefined);
    f.context.UIStore.currentRegion = 'ko';
    assert.deepEqual(Array.from(f.backend.getCachedCardSuggestions('블랙 맺', 'name'), ({ value }) => value), ['ko 블랙 매지션']);
});

test('자동완성 캐시는 동일한 언어·조회 범위의 정규화된 입력만 60초 동안 재사용한다', async () => {
    const f = fixture({ matchedNames: ['합성 카드'], matchedNumbers: ['TEST-KR001'] });
    const input = { value: 'Test-KR001' };
    let now = 100;
    f.context.Date = class extends Date { static now() { return now; } };
    f.context.document = { activeElement: input, getElementById: () => input };

    await f.backend.prepareSuggestions(input.value, false);
    assert.ok(f.backend.getCachedCardSuggestions(' test-kr001 '));
    assert.equal(f.backend.getCachedCardSuggestions(' '.repeat(100) + input.value), undefined);
    assert.equal(f.backend.getCachedCardSuggestions(input.value, 'no', 8), undefined);
    await f.backend.registrationSuggestions(input.value, 'no', undefined, 8);
    assert.ok(f.backend.getCachedCardSuggestions('test-kr001', 'no', 8));
    assert.equal(f.backend.getCachedCardSuggestions(input.value, 'no', 10), undefined);
    assert.equal(f.backend.getCachedCardSuggestions(input.value, 'name', 8), undefined);
    await f.backend.registrationSuggestions('test-kr001', 'no', undefined, 8);
    assert.equal(f.requests.filter(({ url }) => url.startsWith('/api/v2/search?')).length, 2);

    f.context.UIStore.currentRegion = 'en';
    assert.equal(f.backend.getCachedCardSuggestions(input.value), undefined);
    assert.equal(f.backend.getCachedCardSuggestions(input.value, 'no', 8), undefined);
    f.context.UIStore.currentRegion = 'ko';
    now += 59_999;
    assert.ok(f.backend.getCachedCardSuggestions(input.value));
    now++;
    assert.equal(f.backend.getCachedCardSuggestions(input.value), undefined);
    await f.backend.prepareSuggestions(input.value, false);
    assert.equal(f.requests.filter(({ url }) => url.startsWith('/api/v2/search?')).length, 3);
    assert.equal(f.requests.filter(({ url }) => url.startsWith('/api/v2/cards/')).length, 2);
});

test('자동완성 캐시는 최신 64개 성공 응답을 보관하며 실패·취소 응답은 다시 조회한다', async () => {
    const f = fixture();
    const controller = new AbortController();
    let requests = 0;
    f.context.fetch = async url => {
        requests++;
        const query = new URL(url, 'http://localhost').searchParams.get('q');
        if (query === '실패') throw new Error('추천 오류');
        if (query === '취소') controller.abort();
        return { ok: true, json: async () => ({ cards: [], next: null }) };
    };
    await assert.rejects(f.backend.registrationSuggestions('실패', 'name'), /추천 오류/);
    assert.equal(f.backend.getCachedCardSuggestions('실패', 'name'), undefined);
    await f.backend.registrationSuggestions('취소', 'name', controller.signal);
    assert.equal(f.backend.getCachedCardSuggestions('취소', 'name'), undefined);

    for (let i = 0; i < 64; i++) await f.backend.registrationSuggestions('번호' + i, 'no');
    assert.equal(f.backend.getCachedCardSuggestions('번호0', 'no').length, 0);
    await f.backend.registrationSuggestions('번호0', 'no');
    assert.equal(requests, 66);
    await f.backend.registrationSuggestions('번호64', 'no');
    assert.equal(f.backend.getCachedCardSuggestions('번호1', 'no'), undefined);
    assert.equal(f.backend.getCachedCardSuggestions('번호0', 'no').length, 0);
});

test('로그인 중에도 공개 자동완성·검색·상세는 인증 토큰을 생략하고 설정은 유지한다', async () => {
    const f = fixture({ matchedNames: ['합성 카드'], matchedNumbers: [] }, 'test-only-session');
    const input = { value: '합성' };
    f.context.document = { activeElement: input, getElementById: () => input };
    assert.deepEqual(Array.from(await f.backend.prepareSuggestions(input.value, false), item => item.value), ['합성 카드']);
    assert.equal(new URL(f.requests[0].url, 'http://localhost:5005').searchParams.get('mode'), 'autocomplete');
    assert.equal(f.requests[0].options.headers.Authorization, undefined);

    await f.backend.request('searchCardByName', { name: '합성 카드' });
    await assert.rejects(f.backend.request('updateUserSettings', {}, { settings: { theme: 'dark' } }), { status: 401 });
    const ordinarySearch = f.requests.find(r => r.url.includes('/search?') && !r.url.includes('mode='));
    const preferences = f.requests.find(r => r.url === '/api/v2/preferences');
    assert.equal(ordinarySearch.options.headers.Authorization, undefined);
    assert.equal(f.requests.find(r => r.url.includes('/cards/4007?')).options.headers.Authorization, undefined);
    assert.equal(preferences.options.headers.Authorization, 'Bearer test-only-session');
});

test('초기 세션 정리 중 공개 검색과 상세는 한 번씩 완료하고 설정 응답은 거부한다', async () => {
    const f = fixture();
    const fetch = f.context.fetch;
    f.context.fetch = async (...args) => {
        const response = await fetch(...args);
        f.store.clear();
        return response;
    };
    const result = await f.backend.request('searchCardByName', { name: '합성 카드' });
    assert.equal(result.success, true);
    assert.deepEqual(f.requests.map(r => r.url.split('?')[0]), ['/api/v2/search', '/api/v2/cards/4007']);
    await assert.rejects(f.backend.request('updateUserSettings', {}, { settings: { theme: 'dark' } }), /서비스 계정이 변경/);
});

test('등록용 공개 상세 조회 중 계정이 바뀌면 새 계정에 저장하지 않는다', async () => {
    const f = inventoryFixture();
    await f.backend.ready();
    f.store.root.catalog.cards.set('4007', { cid: '4007', projectionOnly: true, inventoryOnly: true, numberUsage: [] });
    const fetch = f.context.fetch;
    f.context.fetch = async (...args) => {
        const response = await fetch(...args);
        f.store.clear();
        f.store.aliases.profile = { userId: 'other' };
        return response;
    };
    const row = ['합성 카드', 'TEST-KR001', '일반', 1, '보관함', '', '4007'];
    await assert.rejects(f.backend.request('addCards', {}, { rows: [row] }), /서비스 계정이 변경/);
    assert.deepEqual(f.requests.map(r => r.url.split('?')[0]), ['/api/v2/cards/4007']);
});

test('공지 조회는 같은 출처 공개 경로를 사용하고 기존 읽음 기록은 비로그인 공간으로만 이관한다',async()=>{
 const f=fixture(),storage=new Map([['ygo_synapse_read_notices','["2026.11.04T12:00"]']]);
 f.context.localStorage={getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value)};
 f.context.fetch=async url=>{assert.equal(url,'/api/v2/notices');return {ok:true,json:async()=>({success:true,notices:[]})};};
 assert.equal((await f.backend.fetchNotices()).success,true);
 assert.equal(f.backend.readNoticesStorageKey(),'ygo_synapse_read_notices:supabase:guest');
 assert.equal(storage.get(f.backend.readNoticesStorageKey()),'["2026.11.04T12:00"]');
 assert.equal((await f.backend.syncReadNotices(['2026.11.04T12:00'])).pending,true);
});

for (const practiceOnboarding of [false, true]) test('첫 설정 저장 시 연습 안내 지원 여부에 따라 전송한다 ' + practiceOnboarding, async () => {
    const f = inventoryFixture();
    const requests = [], preferences = {};
    f.context.fetch = async (url, options) => {
        if (url === '/api/v2/bootstrap') {
            return { ok: true, json: async () => ({ profile: { userId: 'synthetic', revision: '0' },
                generation: '0', locations: [], items: [], preferences: {}, practiceOnboarding }) };
        }
        assert.equal(url, '/api/v2/preferences');
        const patch = JSON.parse(options.body);
        requests.push(patch);
        Object.assign(preferences, patch);
        return { ok: true, json: async () => ({ success: true, preferences: { ...preferences } }) };
    };
    await f.loginDemo();
    await Promise.all([
        f.backend.syncOnboarding({ inventory: true, location: true, search: true, settings: true }),
        f.backend.syncReadNotices(['2026-11-04T12:00']),
    ]);
    assert.equal(requests.length, 2);
    assert.deepEqual(preferences, { onboarding: practiceOnboarding ? { inventory: true, location: true, search: true, settings: true } : { inventory: true }, readNotices: ['2026.11.04T12:00'] });
    await f.backend.syncOnboarding({ inventory: true, location: true, search: true, settings: true });
    await f.backend.syncReadNotices(['2026.11.04T12:00']);
    assert.equal(requests.length, 2);
});

test('샘플 로그인 완료 알림은 유효한 인자를 사용하고 온보딩 시작 훅까지 실행한다',async()=>{
 const f=fixture(),calls=[];
 Object.assign(f.context,{window:f.context,UserStore:{settings:{}},document:{getElementById:()=>({})},
  applyUserData(){},updateUserInfoCard(){},renderLinkedAccounts(){},syncMembershipHeader(){},showLoading(){},getAppModal:()=>({close(){}}),
  showToast(message,classes){assert.equal(typeof classes,'string');calls.push(message);},OnboardingManager:{authChanged:auto=>calls.push(auto)}});
 f.context.sessionStorage.setItem=()=>{};
 f.context.fetch=async()=>({ok:true,json:async()=>({token:'synthetic-only',profile:{userId:'synthetic-only'},locations:[],items:[],preferences:{}})});
 await f.loginDemo();assert.deepEqual(calls,['샘플 계정으로 연결했습니다.',true]);assert.equal(f.context.UserStore.isUserDataSyncDone,true);
});

test('포트폴리오 체험은 저장된 세션과 무관하게 공개 카드만 익명으로 조회한다', async () => {
    const { backend, requests } = fixture({}, 'synthetic', '/demo');
    await backend.request('searchCardByName', { cid: '4007' });
    backend.prepareSearchServer();
    await assert.rejects(backend.request('updateNickname', {}, { nickname: '샘플' }), /체험 데이터/);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].options.credentials, 'omit');
    assert.equal(requests[0].options.headers.Authorization, undefined);
});

test('체험 페이지에서 캐시에 없는 음수 CID 상세는 익명으로만 조회하고 잘못된 CID는 보내지 않는다', async () => {
    const { backend, requests } = fixture({ cid: '-8' }, 'synthetic', '/demo', 'ygosynapse.com');
    const result = await backend.request('searchCardByName', { cid: '-8' });
    assert.equal(result.success, true);
    await backend.request('getCardMetadata', { cid: '-8' });
    for (const cid of ['0', '-0', '-01', '--8', '-2147483649', '-8/inventory']) {
        await assert.rejects(backend.request('searchCardByName', { cid }), /체험 데이터/);
    }
    assert.deepEqual(requests.map(r => r.url), ['/api/v2/cards/-8?locale=ko']);
    const { options } = requests[0];
    assert.equal(options.method, 'GET');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.headers.Authorization, undefined);
});

test('데모 사진 분석은 App Check 발급에 실패하면 전송하지 않고 성공해도 계정 인증을 제외한다', async () => {
    const { backend, context, requests } = fixture({}, 'synthetic', '/demo');
    Object.assign(context, {
        firebase: { apps: [{ name: '[DEFAULT]' }], appCheck: () => ({}) },
        YgoAuthBootstrap: { appCheckStarted: true }, awaitApiPreparation: promise => promise,
        getApiAppCheckToken: async () => { throw Error('app-check-failed'); },
    });
    const analyze = () => backend.request('searchCardByImage', {}, { images: ['data:image/jpeg;base64,AA=='] });
    await assert.rejects(analyze(), /app-check-failed/);
    assert.equal(requests.length, 0);
    context.getApiAppCheckToken = async () => 'synthetic-check';
    context.fetch = async (url, options) => {
        requests.push({ url, options });
        return { ok: true, json: async () => ({ success: true, regions: [] }) };
    };
    assert.equal((await analyze()).success, true);
    assert.equal(requests.length, 1);
    const [{ url, options }] = requests;
    assert.equal(url, '/api/v2/searchCardByImage');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.headers.Authorization, undefined);
    assert.equal(options.headers['X-Firebase-AppCheck'], 'synthetic-check');
});

test('신규 도메인의 이미지 발급은 프록시 차단이 풀린 뒤 한 번만 재시도한다',async()=>{
    for(const [seconds,success] of [['10',true],[null,true],['60',false]]){
        const f=fixture({},null,'/demo','ygosynapse.com');
        let calls=0;
        const delays=[];
        Object.assign(f.context,{
            firebase:{apps:[{name:'[DEFAULT]'}],appCheck:()=>({})},YgoAuthBootstrap:{appCheckStarted:true},
            awaitApiPreparation:promise=>promise,getApiAppCheckToken:async()=> 'synthetic',
            setTimeout:(fn,ms)=>{delays.push(ms);fn();},
            fetch:async(url,options)=>{
                assert.equal(options.headers['X-Firebase-AppCheck'],'synthetic');
                return ++calls===1?{status:429,headers:{get:()=>seconds}}:{ok:true,json:async()=>({success:true})};
            },
        });
        const grant=f.backend.requestArtworkUrls(['/api/v2/artwork-sources/2.webp']);
        if(success){
            assert.equal((await grant).success,true);
            assert.equal(delays.length,1);
            assert.ok(delays[0]>=10000 && delays[0]<10250);
        }else await assert.rejects(grant,/ARTWORK_GRANT_UNAVAILABLE/);
        assert.equal(calls,success?2:1);
    }
});

test('운영 개인 API와 문의 알림은 두 토큰을 병렬 준비하고 인증 실패·계정 변경 시 전송하지 않는다',async()=>{
    const calls=[];
    const user={getIdToken:async()=> 'synthetic-id'};
    const auth={currentUser:user};
    const context=vm.createContext({
        location:{hostname:'ygo-synapse.web.app',pathname:'/'},sessionStorage:{getItem:()=>null},
        URLSearchParams,AbortSignal,AbortController,TextEncoder,setTimeout,clearTimeout,
        firebase:{apps:[{name:'[DEFAULT]'}],appCheck:()=>({}),auth:()=>auth},
        YgoAuthBootstrap:{appCheckStarted:true},awaitApiPreparation:promise=>promise,
        getApiAppCheckToken:async()=> 'synthetic-check',
        fetch:async(url,options)=>{calls.push({url,...options});return {ok:true,json:async()=>({success:true})};},
    });
    vm.runInContext(fs.readFileSync(require.resolve('../public/backend/inventory-state.js'),'utf8'),context);
    const source=fs.readFileSync(require.resolve('../public/backend/supabase.js'),'utf8');
    vm.runInContext(source.replace('return {inventoryCardLabel,','return {api,inventoryCardLabel,')
        .replace('let registrationAppCheck;','root.testClient=client;let registrationAppCheck;'),context);
    const {state,api}=context.testClient;
    Object.assign(state,{firebaseUser:user,auth:'firebase'});
    for(const path of ['bootstrap','membership','inquiries/status','migrateFromData?status=1','migrateFromSheet?status=1'])await api(path);
    for(const path of ['inventory/add-batch','inventory/commands','locations','locations/delete','locations/rename',
        'locations/move','locations/merge','preferences','profile','migrateFromData?inventoryView=delta','migrateFromSheet?inventoryView=delta','inquiries'])await api(path,{});
    assert.equal(calls.length,17);
    for(const {headers} of calls){
        assert.equal(headers.Authorization,'Bearer synthetic-id');
        assert.equal(headers['X-Firebase-AppCheck'],'synthetic-check');
    }
    context.getApiAppCheckToken=async()=>{throw Error('proof failed');};
    await assert.rejects(api('profile',{}),/proof failed/);
    let release,started=false;
    user.getIdToken=()=>new Promise(resolve=>{release=resolve;});
    context.getApiAppCheckToken=async()=>{started=true;return 'synthetic-check';};
    const pending=api('preferences',{});
    await new Promise(setImmediate);
    assert.equal(started,true);
    auth.currentUser=null;
    release('synthetic-id');
    await assert.rejects(pending,/계정이 변경/);
    assert.equal(calls.length,17);
});

test('이름 추천은 사전 검색의 CID별 종류를 순서대로 사용하고 누락된 카드만 상세 조회한다', async () => {
    const f = fixture({ type: 'Trap' });
    const input = { value: '합성' };
    const raw = ['4009','4007','4008'].map(cid => ({ type: 'name', value: '합성 '+cid, cid }));
    f.context.document = { activeElement: input, getElementById: () => input };
    f.context.YgoCardSuggestionIndex = { get: () => raw };
    const fetch = f.context.fetch;
    let searches = 0;
    f.context.fetch = async (url, options) => {
        if (!url.startsWith('/api/v2/search?')) return fetch(url, options);
        searches++;
        return { ok: true, json: async () => ({ cards: [{ cid: '4008', type: 'Monster' },
            { cid: '4009', type: 'Spell' }, { cid: '4007', type: 'unknown' }], next: null }) };
    };
    f.backend.prepareCatalogSearch(input);
    const pending = f.backend.prepareSuggestions(input.value, false);
    f.backend.prepareCatalogSearch(input, { suggestionReady: true });
    assert.deepEqual(Array.from(await pending, card => card.cardType), ['Spell','Trap','Monster']);
    assert.equal(searches, 1);
    assert.deepEqual(f.requests.map(r=>r.url), ['/api/v2/cards/4007?locale=ko']);
    assert.deepEqual(Array.from(f.backend.getCachedMainSuggestions(raw), card => card.cardType), ['Spell','Trap','Monster']);
});

function exactSuggestionFixture(query = '합성 카드') {
    const f = fixture({ matchedNames:['합성 카드'], matchedNumbers:[] });
    const input = { value:query };
    f.context.document = { activeElement:input, getElementById:()=>input };
    f.context.YgoCardNameAutocomplete = require('../public/card-name-autocomplete.js');
    f.context.YgoCardSuggestionIndex = { get:()=>[{ type:'name', value:'합성 카드' }] };
    f.backend.prepareCatalogSearch(input);
    return { ...f, input, async submit() {
        const state = { query };
        await f.backend.loadCatalog(state, { isCurrent:()=>true, onProgress(){}, onComplete(){} });
        assert.equal(state.error, '');
        assert.equal(state.items.length, 1);
    }};
}

test('CID 없는 추천은 완전히 같은 검색어만 목록 첫 페이지와 공유한다', async () => {
    for (const query of ['합성 카드', '합성']) {
        const f = exactSuggestionFixture(query);
        const matches = await f.backend.prepareSuggestions(query, false);
        assert.deepEqual(Array.from(matches, x=>x.cid), ['4007']);
        await f.submit();
        assert.equal(f.requests.length, query === '합성 카드' ? 1 : 2);
    }
});

test('공유한 첫 페이지 뒤의 동명 카드도 계속 조회한다', async () => {
    const f = exactSuggestionFixture();
    const fetch = f.context.fetch;
    f.context.fetch = async (...args) => {
        const result = await fetch(...args);
        const page = await result.json();
        if (f.requests.length === 1) page.next = '4007';
        else page.cards = [{ ...page.cards[0], cid:'4008' }];
        return result;
    };
    const matches = await f.backend.prepareSuggestions(f.input.value, true);
    assert.deepEqual(Array.from(matches, x=>x.cid), ['4007','4008']);
    assert.equal(f.requests.length, 2);
    assert.match(f.requests[1].url, /after=4007/);
});

test('초기 색인이 직전에 준비되면 빈 결과도 사용하고 입력 취소 시 서버 호출을 생략한다', async () => {
    for (const cancel of [false,true]) {
        const f = exactSuggestionFixture();
        const index = f.context.YgoCardSuggestionIndex = { status:'loading', get:()=>undefined, canSearch:()=>false };
        const pending = f.backend.prepareSuggestions(f.input.value, false);
        if (cancel) f.input.value = '';
        else index.get = ()=>[];
        const result = await pending;
        assert.equal(cancel ? result : result.length, cancel ? false : 0);
        f.backend.prepareCatalogSearch(null);
        assert.equal(f.requests.length, 0);
    }
});

test('입력이 바뀌면 취소된 추천을 위해 상세를 요청하지 않는다', async () => {
    const f = fixture(), input = { value: '합성' };
    f.context.document = { activeElement: input, getElementById: () => input };
    f.context.YgoCardSuggestionIndex = { get: () => ['4007','4008'].map(cid => ({ type:'name', value:'합성 '+cid, cid })) };
    f.backend.prepareCatalogSearch(input);
    const pending = f.backend.prepareSuggestions(input.value, false);
    input.value = '';
    f.backend.prepareCatalogSearch(null);
    assert.equal(await pending, false);
    assert.equal(f.requests.length, 1);
    assert.match(f.requests[0].url, /^\/api\/v2\/search\?/);
    assert.equal(f.requests[0].options.signal.aborted, true);
});

function lookupFixture(rows) {
    const f = fixture(), fetch = f.context.fetch;
    const details = [];
    f.context.fetch = async (url, options) => {
        if (url.startsWith('/api/v2/search?')) return { ok:true, json:async()=>({cards:rows,next:null}) };
        const cid = url.match(/cards\/(\d+)/)[1];
        details.push(cid);
        const {card} = await (await fetch('/api/v2/cards/4007?locale=ko',options)).json();
        const row = rows.find(r=>r.cid===cid);
        return {ok:true,json:async()=>({card:{...card,...row,
            printings:[{...card.printings[0],number:row.matchedNumbers?.[0] || 'TEST-KR001'}]}})};
    };
    return {...f,details};
}

test('100개 후보 중 다른 언어의 정확한 이름, 번호, 첫 메타데이터만 상세 조회한다', async () => {
    const rows = Array.from({length:100},(_,i)=>({cid:String(4007+i),name:'합성 '+i,
        localizations:[{locale:'ko',name:'합성 '+i}],matchedNumbers:['TEST-KR001'+i],type:'Monster'}));
    rows[50].localizations.push({locale:'en',name:'Exact'});
    rows[70].matchedNumbers=['TEST-KR001'];
    const f=lookupFixture(rows);
    const name=await f.backend.request('searchCardByName',{name:'Exact'});
    assert.equal(name.cid,rows[50].cid);
    const number=await f.backend.request('searchCardByNo',{cardNo:' test-kr001 '});
    assert.equal(number.cid,rows[70].cid);
    assert.equal(number.printingId,'10');
    assert.equal((await f.backend.request('getCardMetadata',{name:'합성'})).cid,rows[0].cid);
    assert.equal((await f.backend.request('searchCardByName',{name:'합성'})).success,false);
    assert.deepEqual(f.details,[rows[50].cid,rows[70].cid,rows[0].cid]);
});

test('동일 번호의 서로 다른 CID는 모두 확인하고 부분 일치는 제외한다',async()=>{
    const rows=['ABC','ABC','ABCD'].map((number,i)=>({cid:String(4007+i),name:'카드 '+i,matchedNumbers:[number]}));
    const f=lookupFixture(rows);
    assert.equal((await f.backend.request('searchCardByNo',{cardNo:'abc'})).success,false);
    assert.deepEqual(f.details,['4007','4008']);
});

function deferredSuggestion(){
    const f=fixture(), fetch=f.context.fetch, signals=[];
    let release;
    const gate=new Promise(resolve=>{release=resolve;});
    f.context.document={getElementById:()=>null};
    f.context.YgoCardSuggestionIndex={get:()=>[{type:'name',value:'합성 카드',cid:'4007'}]};
    f.context.fetch=async(url,options)=>{
        signals.push(options.signal);
        await gate;
        options.signal?.throwIfAborted();
        return fetch(url,options);
    };
    return {...f,signals,release};
}

test('추천 취소는 같은 카드의 실제 상세 조회를 취소하지 않는다',async()=>{
    const f=deferredSuggestion(), controller=new AbortController();
    const suggestion=f.backend.prepareSuggestions('합성',false,controller.signal);
    assert.equal(f.signals.length,1);
    const detail=f.backend.request('getCardMetadata',{cid:'4007'});
    // dispatch가 초기 색인 준비를 마치고 진행 중인 추천에 합류할 때까지 기다린다.
    await new Promise(setImmediate);
    controller.abort();
    f.release();
    assert.equal(await suggestion,false);
    assert.equal((await detail).cid,'4007');
    assert.equal(f.signals.length,1);
    assert.equal(f.signals[0].aborted,false);
});

test('마지막 추천 취소 후 새 요청과 이전 요청의 정리를 분리한다',async()=>{
    const f=deferredSuggestion(), controller=new AbortController();
    const first=f.backend.prepareSuggestions('합성',false,controller.signal);
    controller.abort();
    assert.equal(f.signals[0].aborted,true);
    const second=f.backend.prepareSuggestions('합성',true);
    f.release();
    assert.equal(await first,false);
    assert.equal((await second)[0].cid,'4007');
    assert.equal(f.signals.length,2);
});

test('상세가 먼저 시작해도 데스크톱·모바일 추천은 같은 전송을 사용한다',async()=>{
    const f=deferredSuggestion();
    const detail=f.backend.request('getCardMetadata',{cid:'4007'});
    await new Promise(setImmediate);
    const suggestions=[false,true].map(mobile=>f.backend.prepareSuggestions('합성',mobile));
    f.release();
    await detail;
    for(const result of await Promise.all(suggestions))assert.equal(result[0].cardType,'Monster');
    assert.equal(f.signals.length,1);
});

test('공유한 상세의 일시 오류만 한 번 복구하고 429는 다음 사용자 요청까지 재전송하지 않는다',async()=>{
    for(const status of [503,429]){
        const f=deferredSuggestion(), fetch=f.context.fetch;
        let attempts=0;
        f.context.fetch=async(...args)=>{
            const response=await fetch(...args);
            return ++attempts===1 ? {ok:false,status,json:async()=>({})} : response;
        };
        const suggestion=assert.rejects(f.backend.prepareSuggestions('합성',false),{status});
        const read=()=>f.backend.request('getCardMetadata',{cid:'4007'});
        const detail=read();
        await new Promise(setImmediate);
        f.release();
        if(status===429){
            await assert.rejects(detail,{status});
            assert.equal(attempts,1);
            assert.equal((await read()).cid,'4007');
        }else assert.equal((await detail).cid,'4007');
        await suggestion;
        assert.equal(attempts,2);
    }
});

test('언어가 바뀌면 동일 CID 요청을 분리하고 이전 언어 응답으로 현재 카드를 대체하지 않는다',async()=>{
    const f=fixture(), fetch=f.context.fetch, locales=[];
    const read=()=>f.backend.request('getCardMetadata',{cid:'4007'});
    let release;
    const gate=new Promise(resolve=>{release=resolve;});
    f.context.fetch=async(url,options)=>{
        const locale=url.split('locale=')[1];
        locales.push(locale);
        await gate;
        const {card}=await (await fetch('/api/v2/cards/4007?locale=ko',options)).json();
        return {ok:true,json:async()=>({card:{...card,name:locale}})};
    };
    const first=read();
    await new Promise(setImmediate);
    f.context.UIStore.currentRegion='en';
    const second=read();
    await new Promise(setImmediate);
    release();
    assert.equal((await first).name,'ko');
    assert.equal((await second).name,'en');
    assert.equal((await read()).name,'en');
    assert.deepEqual(locales,['ko','en']);
});
