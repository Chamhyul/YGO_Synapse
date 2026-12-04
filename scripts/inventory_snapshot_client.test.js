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
test('전체 보유 응답은 기존 결과와 같으며 집계·검색 인덱스를 한 번만 구성한다', () => {
  const rows = [['합성', ' A ', '기본', 2, '상자', '1', '101'], ['합성', 'B', '레어', 3, '다른 상자', '2', '102']];
  const old = fixture(), next = fixture();
  old.setInventory(rows); old.setSummary(5, { 상자: ['A'] }, { 기본: 5 }); old.rebuildSummaryFromInventory();
  let indexes = 0, summaries = 0;
  const refresh = next.refreshIndexes.bind(next), rebuild = next.rebuildSummaryFromInventory.bind(next);
  next.refreshIndexes = () => { indexes++; return refresh(); };
  next.rebuildSummaryFromInventory = () => { summaries++; return rebuild(); };
  next.setInventorySnapshot(rows, 5, { 상자: ['A'] }, { 기본: 5 });
  for (const read of ['getInventory', 'getAmount', 'getLocationsMap', 'getRaritiesMap', 'getAllNames', 'getOwnedNumbers', 'getAllLocations'])
    assert.equal(JSON.stringify(next[read]()), JSON.stringify(old[read]()), read);
  assert.equal(indexes, 1); assert.equal(summaries, 1);
  assert.equal(next._inventoryRevision, 1); rows[0][3] = 99; assert.equal(next.getInventory()[0][3], 2);
});
test('빈 목록·구형 서버 집계와 후속 수정/초기화도 기존 의미를 유지한다', () => {
  for (const amount of [0, 4]) {
    const a = fixture(), b = fixture(); a.setInventory([]); a.setSummary(amount, { 상자: ['A'] }, { 기본: amount }); a.rebuildSummaryFromInventory();
    b.setInventorySnapshot([], amount, { 상자: ['A'] }, { 기본: amount });
    assert.equal(JSON.stringify(b._summary), JSON.stringify(a._summary));
    b.setInventorySnapshot([['카드', 'A', '기본', 2, '상자', '1', '101']], 2, {}, {});
    const before = b._inventoryRevision;
    b.updateInventory([{ cardNo: 'A', rarity: '기본', loc: '상자', illustration: '1', isDeleted: true }]);
    assert(b._inventoryRevision > before); b.clearAll(); assert.equal(b.getInventory().length, 0); assert.equal(b.getAmount(), 0);
  }
});


test('SQL 항목·수록·변형·위치 ID는 캐시와 복사에서 유지하고 구형 7열도 지원한다',()=>{
 const c=fixture(),row=['합성','A','기본',2,'상자','1','101','item','printing','variant','location'];
 c.setInventorySnapshot([row],2,{},{});
 assert.deepEqual(Array.from(c.getInventory()[0]),row);
 row[7]='changed';assert.equal(c.getInventory()[0][7],'item');
 c.setInventory([['구형','B','기본',1,'상자','1']]);assert.equal(c.getInventory()[0][6],null);
});
test('한 번 만든 표시 집계는 캐시에서 다시 계산하지 않고 같은 결과를 유지한다',()=>{
 const rows=[['합성',' A ','기본',2,'상자','1','101','item'],['합성','B','레어',3,'상자','2','101','other']];
 const old=fixture(),next=fixture();old.setInventorySnapshot(rows,5,{},{});
 let recomputations=0;next.rebuildSummaryFromInventory=()=>{recomputations++;};
 next.setInventorySnapshot(rows,5,{상자:['A','B']},{기본:2,레어:3},{summaryComplete:true});
 assert.equal(recomputations,0);
 for(const read of ['getInventory','getAmount','getLocationsMap','getRaritiesMap','getAllNames','getOwnedNumbers','getAllLocations'])
  assert.equal(JSON.stringify(next[read]()),JSON.stringify(old[read]()),read);
 next.setInventorySnapshot([],0,{}, {},{summaryComplete:true});assert.equal(next.getAmount(),0);assert.deepEqual(Object.keys(next.getLocationsMap()),[]);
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
