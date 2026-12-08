'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const source = fs.readFileSync('public/script.js', 'utf8');
const start = source.indexOf('class ClientCache {'), end = source.indexOf('\nconst cardCacheInstance', start);
function fixture() {
  const context = { normalizeStr: x => String(x).replace(/\s+/g, '').toLowerCase(), getChosung: x => x,
    refreshLocalLookups() {}, MasterDB: {}, document: { querySelectorAll: () => [] } };
  vm.createContext(context);
  // 클래스만 사용해 메서드의 실제 집계·위치·CID 인덱스 동작을 검사한다.
  const cls = source.slice(start, end > start ? end : source.indexOf('\n}', start) + 2);
  vm.runInContext(cls + '\nthis.cache=new ClientCache();', context);
  return context.cache;
}
test('Supabase 보유 모델의 항목·수록·변형·위치 ID는 읽기 전용 화면 캐시에서 유지한다', () => {
  const cache = fixture();
  const backend = fs.readFileSync('public/backend/supabase.js', 'utf8');
  const item = { id: 'item', printingId: 'printing', variantId: 'variant', locationId: 'location',
    cid: '101', name: '합성', number: 'A', rarityId: '1', quantity: '2', locationName: '상자' };
  const context = vm.createContext({ state: { items: new Map([[item.id, item]]), preferences: {},
    locations: [{ id: item.locationId, name: item.locationName }] },
  cardFor: () => null, printingById: () => null, managementInventory: () => [] });
  const row = backend.slice(backend.indexOf(' const unmatchedRarityPrefix'), backend.indexOf(' function snapshot('));
  const build = backend.slice(backend.indexOf(' function buildSnapshot('), backend.indexOf(' function receive('));
  vm.runInContext(row + build, context);
  const value = context.buildSnapshot();
  cache.bindInventorySource({ snapshot: () => value });
  const cached = cache.getInventory()[0];
  assert.strictEqual(cached, value.allCards[0]);
  assert.deepEqual(Array.from(cached.slice(6)), ['101', 'item', 'printing', 'variant', 'location']);
  item.id = 'changed';
  assert.throws(() => { cached[7] = 'changed'; }, TypeError);
  assert.equal(cache.getInventory()[0][7], 'item');
});
test('Supabase 바인딩 뒤 화면 캐시는 단일 상태의 읽기 전용 파생값이며 자체 수정하지 않는다',()=>{
 const cache=fixture(),model=require('../public/backend/inventory-state.js'),store=model.create();
 const rows=()=>store.cached('rows',()=>{const allCards=Object.freeze([...store.aliases.items.values()].map(i=>Object.freeze([i.name,i.number,'기본',Number(i.quantity),i.locationName,'1',i.cid])));return{allCards,amount:allCards.reduce((n,r)=>n+r[3],0),inventoryDisplaySummary:{locations:allCards.length?{상자:allCards.map(r=>r[1])}:{},rarities:allCards.length?{기본:allCards.reduce((n,r)=>n+r[3],0)}:{}}};});
 store.commit({profile:{userId:'synthetic',revision:'1'},generation:'2',locations:[{id:'L',name:'상자'}],items:[{id:'A',cid:'101',name:'추가 이름',number:'A',quantity:'2',locationName:'상자'}]});
 cache.bindInventorySource({snapshot:rows});assert.strictEqual(cache.getInventory(),rows().allCards);assert.equal(cache.getAmount(),2);
 const revision=cache._inventoryRevision;cache.setInventory([['잘못된 복사','X','기본',999,'다른 위치']]);cache.updateInventory([{cardNo:'A',qty:99}]);cache.setSummary(999,{},{});cache.clearAll();
 assert.equal(cache.getAmount(),2);assert.equal(cache._inventoryRevision,revision);assert.strictEqual(cache.getInventory(),rows().allCards);assert.throws(()=>{cache.getInventory()[0][3]=999;},TypeError);
 store.aliases.items.set('A',{...store.aliases.items.get('A'),quantity:'5'});assert.equal(cache.getAmount(),5);assert.equal(cache.getInventory()[0][3],5);assert.equal(cache._inventoryRevision,revision+1);
 store.aliases.items.delete('A');assert.equal(cache.getAllNames().length,0);assert.equal(cache.getOwnedNumbers().length,0);assert.equal(cache._ownedByCid.size,0);assert.equal(cache.getAmount(),0);
 store.clear();assert.equal(store.root.session.uid,null);assert.equal(cache.getInventory().length,0);assert.equal(cache.getOwnedNamesSet().size,0);
 store.commit({profile:{userId:'other',revision:'0'},generation:'0',locations:[],items:[{id:'B',cid:'202',name:'새 계정',number:'B',quantity:'3',locationName:'상자'}]});assert.equal(cache.getAmount(),3);assert.equal(cache.getAllNames().includes('추가 이름'),false);assert.equal(cache._inventoryNoToCid.A,undefined);
});
