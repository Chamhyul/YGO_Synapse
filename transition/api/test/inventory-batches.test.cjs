'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createRepository}=require('../repository.cjs');
const {prepareImport}=require('../inventory-import.cjs');

function fixture(){
 let queries=0;
 const db={pool:{query:async(_sql,[ids])=>{
  queries++;
  return queries===1?{rows:ids.map(cid=>({cid,name:'합성 '+cid}))}:
   {rows:[{detail_0:[],detail_1:[],detail_2:[],detail_3:[],detail_4:[]}]};
 }}};
 return{repository:createRepository(db),count:()=>queries};
}
const groups=()=>Array.from({length:4},(_,index)=>({index,cids:Array.from({length:25},(_,i)=>String(index*25+i+1))}));
test('잘못된 묶음 수·CID·중복 인덱스·언어·추가 필드는 모든 SQL 실행 전에 차단한다',async()=>{
 const f=fixture();
 const cases=[{}, {groups:[]},{groups:[...groups(),{index:4,cids:['101']}]},{groups:[{index:0,cids:Array(26).fill('1')}]},
  {groups:[{index:-1,cids:['1']}]},{groups:[{index:0,cids:['1']},{index:0,cids:['2']}]},
  {groups:[{index:0,cids:['1','1']}]},{groups:[{index:0,cids:['1']},{index:1,cids:['1']}]},
  {groups:[{index:0,cids:['2147483648']}]},{groups:[{index:0,cids:['bad']}]},
  {groups:[{index:0,cids:['1'],extra:true}]},{groups:groups(),extra:true},{groups:groups(),locale:'invalid'},{groups:groups(),wireFormat:'invalid'}];
 for(const body of cases)await assert.rejects(f.repository.inventoryCardBatches(body),{message:'INVALID_QUERY'});
 assert.equal(f.count(),0);
});
test('카탈로그 조회에서 0·비정규 표기·범위 초과 CID를 거부하고 첫 검색에만 커서 0을 허용한다',async()=>{
 const f=fixture();
 for(const cid of ['0','-0','-01','+1','-2147483649','2147483648','1.0',-1]){
  const cids=[cid];
  await assert.rejects(f.repository.card(cid),{message:'INVALID_QUERY'});
  await assert.rejects(f.repository.registrationCards({cids}),{message:'INVALID_QUERY'});
  await assert.rejects(f.repository.inventoryCardBatches({groups:[{index:0,cids}]}),{message:'INVALID_QUERY'});
  if(cid!=='0')await assert.rejects(f.repository.search('합성','ko',cid),{message:'INVALID_QUERY'});
 }
 assert.equal(f.count(),0);
});
test('가져오기에서 음수 CID와 일러스트 번호를 보존하고 변형·인쇄·소스·레어도 ID는 양수만 받는다',async()=>{
 const item={name:'합성 카드',no:'SYN-001'};
 const refs=['v1:1:-2147483648:2:3:4','v1:1:12539:2:3:4','v1:unmatched'];
 const data=refs.map((catalogRef,i)=>({...item,catalogRef,illust:i===1?'-1':'1'}));
 const {rows}=await prepareImport('file',{data});
 assert.deepEqual(rows.map(row=>row.catalogRef),refs);
 assert.deepEqual(rows.map(row=>row.illustration),['1','-1','1']);
 for(const catalogRef of ['v1:-1:2:3:4:5','v1:1:2:-3:4:5','v1:1:2:3:-4:5','v1:1:2:3:4:-5',
    ...['0','-0','-01','-2147483649','2147483648'].map(cid=>'v1:1:'+cid+':3:4:5')]){
  await assert.rejects(prepareImport('file',{data:[{...item,catalogRef}]}),{code:'INVALID_IMPORT'});
 }
});
test('조회 실패·취소 뒤에는 후속 SQL·부분 결과를 만들지 않는다',async()=>{
 const none=fixture();await assert.rejects(none.repository.inventoryCardBatches({groups:groups()},{cancelled:()=>true}),{message:'REQUEST_CANCELLED'});assert.equal(none.count(),0);
 const first=fixture();await assert.rejects(first.repository.inventoryCardBatches({groups:groups()},{cancelled:()=>first.count()>=1}),{message:'REQUEST_CANCELLED'});assert.equal(first.count(),1);
 const f=fixture();await assert.rejects(f.repository.inventoryCardBatches({groups:groups()},{cancelled:()=>f.count()>=2}),{message:'REQUEST_CANCELLED'});
 assert.equal(f.count(),2);
 let reads=0;const bad=createRepository({pool:{query:async()=>{reads++;throw Error('synthetic SQL failure');}}});
 await assert.rejects(bad.inventoryCardBatches({groups:groups()}),{message:'synthetic SQL failure'});assert.equal(reads,1);
});
