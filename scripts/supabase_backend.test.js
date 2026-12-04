const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { randomUUID, webcrypto } = require('node:crypto');

function fixture(cardOverrides = {}, sessionToken = null) {
    const requests = [];
    const legacyRequest = () => { throw Error('기존 서버 호출 금지'); };
    const card = { cid: '4007', name: '합성 카드', type: 'Monster', properties: ['Normal'],
        lv: 8, attribute: 'LIGHT', race: 'Dragon', atk: 3000, def: 2500,
        localizations: [{ locale: 'ko', name: '합성 카드', text: '합성 카드 설명' }],
        artworks: [{ id: '38', locales: ['ko'], sources: [{ id: '2', locale: 'ko', ciid: 1, imageCiid: 1, imageVariant: 'base', released: true }] }],
        printings: [{ id: '10', pid: '20', locale: 'ko', number: 'TEST-KR001', packName: '합성 팩' }],
        variants: [{ id: '30', printingId: '10', rarityId: '1', artworkId: '38' }], rarities: [],
        ...cardOverrides,
    };
    const saved = new Map(sessionToken ? [['synapse-sql-ui-session',sessionToken]] : []);
    const context = vm.createContext({
        location: { hostname: 'localhost' }, console, setTimeout, clearTimeout, URLSearchParams, TextEncoder, AbortSignal, AbortController, crypto:{randomUUID,subtle:webcrypto.subtle},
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
                : url === '/api/v2/cards/4007?locale=ko' ? { card }
                : null;
            return { ok: !!value, status: value ? 200 : 401, json: async () => value || { code: 'UNAUTHORIZED' } };
        },
    });
    vm.runInContext(fs.readFileSync(require.resolve('../public/backend/inventory-state.js'), 'utf8'), context);
    vm.runInContext(fs.readFileSync(require.resolve('../public/backend/supabase.js'), 'utf8'), context);
    return { backend: context.AppBackend, context, requests, legacyRequest,
        async loginDemo() {
            const fetch = context.fetch;
            context.fetch = async (url, options) => url === '/api/v2/environment'
                ? { ok: true, json: async () => ({ environment: 'demo', authMode: 'demo' }) }
                : url === '/api/v2/catalog/registration' && JSON.parse(options.body).includeDetails
                    ? { ok: true, json: async () => ({ cards: [card] }) } : fetch(url, options);
            try { return await context.AppBackend.signIn(); } finally { context.fetch = fetch; }
        },
    };
}

test('기존 전역 함수를 덮어쓰지 않고 미연결 요청을 기존 서버 폴백 없이 차단한다', async () => {
    const f = fixture();
    assert.equal(f.context.requestApi, f.legacyRequest);
    for (const action of ['getRegistrationStatus', 'completeRegistration', 'verifyDiscordMembership']) {
        const value = await f.backend.request(action, {}, {});
        assert.equal(value.success, false); assert.equal(value.isError, true); assert.equal(value.code, 'FEATURE_NOT_CONNECTED');
    }
    assert.equal(f.requests.length, 0);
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

test('팩 수록·덱 카드·사진 후보가 같은 변형 ID의 일괄 저장으로 연결된다', async () => {
    const f=fixture({},'test-only-session');
    Object.assign(f.context,{window:f.context,UserStore:{settings:{}},document:{getElementById:()=>({})},
        applyUserData(){},updateUserInfoCard(){},renderLinkedAccounts(){},syncMembershipHeader(){},showLoading(){},getAppModal:()=>({close(){}}),showToast(){},
        firebase:{apps:[{name:'[DEFAULT]'}],appCheck:()=>({})},YgoAuthBootstrap:{appCheckStarted:true},
        awaitApiPreparation:promise=>promise,getApiAppCheckToken:async()=> 'synthetic-check',AbortSignal});
    const loc={id:'loc',name:'새 위치',position:1};
    const card=(await f.context.fetch('/api/v2/cards/4007?locale=ko',{}).then(response=>response.json())).card;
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
    const packCard=await f.backend.request('searchCardByNo',{cardNo:batch.cards[0].cardNo});
    const deck=await f.backend.request('searchDeck',{deckCode:'TEST',locale:'ko'});
    const deckCards=await f.backend.request('getDeckCards',{url:deck.detailUrl});
    const deckSelections=await Promise.all(deckCards.cards.map(row=>f.backend.request('searchCardByName',row)));
    const photo=await f.backend.request('searchCardByImage',{}, {images:['data:image/jpeg;base64,AA==']});
    const photoCard=await f.backend.request('searchCardByName',{name:'다른 이름',cid:photo.regions[0].matches[0].cid});
    const rows=[packCard,...deckSelections,photoCard].map(row=>[row.name,row.numbers[0],'1',1,loc.name,'1',row.linkData.id]);
    const saved=await f.backend.request('addCards',{}, {rows});
    assert.equal(saved.amount,4);
    assert.equal(saved.operationResults.length,4);
    assert.equal(requests.filter(path=>path==='/api/v2/inventory/add-batch').length,1);
});

test('위치 삭제 결과가 없으면 화면을 유지하고 같은 요청을 확인한 뒤 위치와 카드 목록을 갱신한다', async () => {
    const f = fixture({}, 'test-only-session');
    const location = {id:'location',name:'합성 보관함',position:1};
    const other = {id:'other-location',name:'다른 보관함',position:2};
    const empty = {id:'empty-location',name:'빈 보관함',position:3};
    const item = {name:'합성 카드',number:'TEST-001',rarity:'1',quantity:'3',locationId:location.id,locationName:location.name};
    const items = [{...item,id:'first'},{...item,id:'second'},{...item,id:'other',locationId:other.id,locationName:other.name}];
    const requests = [], errors = [];
    let display, closed = 0;
    Object.assign(f.context,{
        window:f.context, UserStore:{settings:{}}, document:{getElementById:()=>({value:location.name})},
        applyUserData(value){display=value;},updateUserInfoCard(){},renderLinkedAccounts(){},syncMembershipHeader(){},
        showLoading(){},getAppModal:()=>({close(){}}),showToast(text,type){if(type==='toast-error')errors.push(text);},
        requireInventoryReady:()=>true,isDeleteLocationMode:true,isDeleteLocationConfirmPending:false,
        deleteLocationSubmitting:false,syncCounter:0,updateManageFooter(){},
        toggleDeleteLocationMode(){closed++;},
    });
    f.context.cardCacheInstance.getAllLocations=()=>[location.name,other.name];
    const ok=value=>({ok:true,json:async()=>value});
    f.context.fetch=async(url,options)=>{
        if(url==='/api/v2/bootstrap')return ok({profile:{userId:'synthetic',revision:'7'},generation:'2',items,locations:[location,other,empty],preferences:{}});
        assert.equal(url,'/api/v2/locations/delete');
        requests.push(JSON.parse(options.body));
        if(requests.length===1)throw Error('response lost');
        return ok({success:true,locationId:location.id,revision:'8',replayed:true});
    };
    await f.loginDemo();
    const source=fs.readFileSync(require.resolve('../public/script.js'),'utf8');
    const start=source.indexOf('function getDeletableLocations()');
    const end=source.indexOf('\n// ==========================================',start);
    assert.ok(start>=0 && end>start);
    vm.runInContext(source.slice(start,end),f.context);
    assert.ok(f.context.getDeletableLocations().includes(empty.name));
    await f.context.submitDeleteLocation();
    assert.equal(requests.length,0);
    await f.context.submitDeleteLocation();
    assert.equal(closed,0);
    assert.equal(errors.length,1);
    assert.equal((await f.backend.request('getUserData')).amount,9);
    await f.context.submitDeleteLocation();
    await f.context.submitDeleteLocation();
    assert.equal(closed,1);
    assert.deepEqual(requests[1],requests[0]);
    assert.deepEqual(requests[0],{requestId:requests[0].requestId,locationId:location.id,revision:'7',generation:'2'});
    assert.equal(display.amount,3);
    assert.deepEqual(Object.keys(display.locations),[other.name,empty.name]);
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

test('연속된 가져오기 변경분은 전체 목록 재조회 없이 적용하고 버전이 벌어지면 재조회한다', async () => {
    const f=fixture({}, 'test-only-session');
    Object.assign(f.context,{window:f.context,UserStore:{settings:{}},document:{getElementById:()=>({})},
        applyUserData(){},updateUserInfoCard(){},renderLinkedAccounts(){},syncMembershipHeader(){},showLoading(){},getAppModal:()=>({close(){}}),showToast(){}});
    let reads=0, from='0';
    const location={id:'location',name:'새 위치',position:1};
    const imported={name:'표시 이름',cardNo:'TEST-001',rarity:'기본',illustration:'2',qty:5};
    f.context.fetch=async (url,options)=>{
        const ok=value=>({ok:true,json:async()=>value});
        if(url==='/api/v2/bootstrap'){
            reads++;
            return ok({profile:{userId:'synthetic-only',revision:reads===1?'0':'3'},locations:reads===1?[]:[location],
                items:reads===1?[]:[{id:'current',name:'현재 카드',number:'TEST-002',quantity:'8',locationName:location.name}],preferences:{}});
        }
        assert.equal(options.method,'POST');
        assert.equal(new URL(url,'http://test.invalid').searchParams.get('inventoryView'),'delta');
        return ok({success:true,importedItems:[imported],inventoryDelta:{fromRevision:from,revision:String(Number(from)+1),locations:[location],
            items:[{id:'item',locationId:location.id,quantity:'5',name:'저장 이름'}]}});
    };
    await f.loginDemo();
    await f.backend.request('migrateFromData',{}, {data:[]});
    const merged=await f.backend.request('getUserData');
    assert.equal(reads,1);
    assert.equal(merged.amount,5);
    assert.deepEqual(Array.from(merged.allCards[0].slice(0,6)),['저장 이름','TEST-001','기본',5,'새 위치','2']);
    from='2';
    await f.backend.request('migrateFromData',{}, {data:[]});
    const reloaded=await f.backend.request('getUserData');
    assert.equal(reads,2);
    assert.equal(reloaded.amount,8);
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
    const f = fixture();
    const input = { value: '합성' };
    f.context.document = { activeElement: input, getElementById: () => input };
    const pending = f.backend.prepareSuggestions('합성', false);
    f.context.document.activeElement = null;
    assert.equal(await pending, false);
    f.context.document.activeElement = input;
    assert.equal(await f.backend.prepareSuggestions('합성', false), true);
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

test('로그인 중에도 공개 자동완성만 인증 토큰을 생략한다', async () => {
    const f = fixture({}, 'test-only-session');
    const input = { value: '합성' };
    f.context.document = { activeElement: input, getElementById: () => input };
    assert.equal(await f.backend.prepareSuggestions(input.value, false), true);
    assert.equal(new URL(f.requests[0].url, 'http://localhost:5005').searchParams.get('mode'), 'autocomplete');
    assert.equal(f.requests[0].options.headers.Authorization, undefined);

    await f.backend.request('searchCardByName', { name: '합성 카드' });
    await assert.rejects(f.backend.request('updateUserSettings', {}, { settings: { theme: 'dark' } }), { status: 401 });
    const ordinarySearch = f.requests.find(r => r.url.includes('/search?') && !r.url.includes('mode='));
    const preferences = f.requests.find(r => r.url === '/api/v2/preferences');
    assert.equal(ordinarySearch.options.headers.Authorization, 'Bearer test-only-session');
    assert.equal(preferences.options.headers.Authorization, 'Bearer test-only-session');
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

test('샘플 로그인 완료 알림은 유효한 인자를 사용하고 온보딩 시작 훅까지 실행한다',async()=>{
 const f=fixture(),calls=[];
 Object.assign(f.context,{window:f.context,UserStore:{settings:{}},document:{getElementById:()=>({})},
  applyUserData(){},updateUserInfoCard(){},renderLinkedAccounts(){},syncMembershipHeader(){},showLoading(){},getAppModal:()=>({close(){}}),
  showToast(message,classes){assert.equal(typeof classes,'string');calls.push(message);},OnboardingManager:{authChanged:auto=>calls.push(auto)}});
 f.context.sessionStorage.setItem=()=>{};
 f.context.fetch=async()=>({ok:true,json:async()=>({token:'synthetic-only',profile:{userId:'synthetic-only'},locations:[],items:[],preferences:{}})});
 await f.loginDemo();assert.deepEqual(calls,['샘플 계정으로 연결했습니다.',true]);assert.equal(f.context.UserStore.isUserDataSyncDone,true);
});
