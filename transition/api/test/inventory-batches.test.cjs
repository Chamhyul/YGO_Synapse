'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createRepository}=require('../repository.cjs');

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
test('조회 실패·취소 뒤에는 후속 SQL·부분 결과를 만들지 않는다',async()=>{
 const none=fixture();await assert.rejects(none.repository.inventoryCardBatches({groups:groups()},{cancelled:()=>true}),{message:'REQUEST_CANCELLED'});assert.equal(none.count(),0);
 const first=fixture();await assert.rejects(first.repository.inventoryCardBatches({groups:groups()},{cancelled:()=>first.count()>=1}),{message:'REQUEST_CANCELLED'});assert.equal(first.count(),1);
 const f=fixture();await assert.rejects(f.repository.inventoryCardBatches({groups:groups()},{cancelled:()=>f.count()>=2}),{message:'REQUEST_CANCELLED'});
 assert.equal(f.count(),2);
 let reads=0;const bad=createRepository({pool:{query:async()=>{reads++;throw Error('synthetic SQL failure');}}});
 await assert.rejects(bad.inventoryCardBatches({groups:groups()}),{message:'synthetic SQL failure'});assert.equal(reads,1);
});
