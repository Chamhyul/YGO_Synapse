'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {assign,baseChoice}=require('./edition-map.cjs');

function fixture(){
  const key='10:ko:1',ja='10:ja:1',en='10:en:2';
  const old={sha256:'old',inputWidth:256,inputHeight:256,overframe:false,selection:'existing-db-image-mapping'};
  const index={[key]:old,[ja]:{...old,sha256:'a',inputWidth:624,inputHeight:624},
    [en]:{...old,sha256:'b',inputWidth:624,inputHeight:624}};
  const peers={[en]:{kind:'duplicate'},[ja]:{kind:'incomparable'}};
  const scores={a:{s:.95},b:{s:.95}};
  const info={refs:[ja,en],comparisons:{},sources:{a:[ja],b:[en]},result:{
    [key]:{sha:'print',peers,scores},[ja]:{scores},[en]:{scores}}};
  return {ja,en,key,old,info,index,peers,run:()=>assign(key,info,index,old,{},{})};
}
test('발매판 일치가 동일 번호보다 우선',()=>{
  const f=fixture();assert.equal(f.run().h,'b');
});
test('차이가 없는 두 후보는 검수 대상으로 유지',()=>{
  const f=fixture();f.peers[f.ja]=f.peers[f.en];
  assert(f.run().why.includes('두 작품 또는 지역판 점수 근접'));
});
test('한 지역만 있으면 검수 사유 기록',()=>{
  const f=fixture();f.info.refs=[f.en];
  assert(f.run().why.includes('다른 기준 지역 미등록'));
});
test('크롭 근거 없이는 일반판을 OF로 변경하지 않음',()=>{
  const f=fixture();f.index[f.en].overframe=true;
  assert.equal(f.run().h,'old');
});
test('전용 원화가 없는 OF 기준판 보존',()=>{
  const {key,info,index}=fixture();info.extra={};index[key].overframe=true;
  assert.equal(baseChoice(key,info,index,[],{[key]:{values:{}}}).h,'old');
});
test('발매판 대조가 약하면 수동 지정 보존',()=>{
  const f=fixture();f.old.selection='review-decision';f.peers[f.en]={kind:'incomparable'};
  f.info.comparisons.old={b:{corr:.95,edge:.9}};
  assert.equal(f.run().h,'old');
});
