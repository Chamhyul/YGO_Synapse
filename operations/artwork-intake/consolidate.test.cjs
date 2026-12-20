'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {decide}=require('./consolidate.cjs');
const key='1:ko:1';
const row={selection:'existing-db-image-mapping',sha256:'low',width:512,height:512,
  inputWidth:256,inputHeight:256,provider:'legacy-storage',overframe:false};
const hd={...row,sha256:'high',inputWidth:624,inputHeight:624,provider:'hd-arts'};
const refs={'1:ja:1':hd,'1:en:1':hd};
const match={to:'high',corr:.99,diff:7,peak:18,tint:10,params:[0,0,0,0]};
const check=(changes={},index=refs)=>decide(key,row,index,[{...match,...changes}],new Set());

test('같은 그림의 더 큰 원본만 허용한다',()=>{
  assert.equal(check().target,hd);
  assert.equal(check({},{'1:ja:1':{...hd,inputWidth:256}}),'no-reference');
  assert.equal(check({to:'different'}),'reference-conflict');
  assert.equal(check({crop:true}),'crop');
  assert.equal(check({tint:40}),'local-difference');
  assert.equal(check({peak:50}),'local-difference');
});

test('지역판 충돌과 근소한 후보 차이를 보존한다',()=>{
  const split={...refs,'1:en:1':{...hd,sha256:'other'}};
  for(const locale of ['ko','cn']){
    assert.equal(decide('1:'+locale+':1',row,split,[match],new Set()),'regional-review');
  }
  assert.equal(decide(key,row,refs,[match,{...match,to:'other',corr:.98}],new Set()),'ambiguous');
});

test('OF와 검수 이력은 자동 교체하지 않는다',()=>{
  assert.equal(decide(key,{...row,overframe:true},refs,[match],new Set()),'protected');
  assert.equal(decide(key,row,refs,[match],new Set([key])),'protected');
  assert.equal(decide(key,{...row,selection:'manual-review'},refs,[match],new Set()),'protected');
});

const {comparisonAssets,size}=require('./consolidate.cjs');
const {classify,residual}=require('./recheck.cjs');
const metrics={mean:4,peak:12,tint:14,edge:.99,fit:[[1,0,0],[1,0,0],[1,0,0]]};
const job={cid:'1',from:'low',matches:[{...match,corrected:metrics}]};

test('OF와 공유하는 일반판은 입력 순서와 무관하게 비교한다',()=>{
  const of={...hd,overframe:true};
  for(const list of [[hd,of],[of,hd]])assert.equal(comparisonAssets(list).get('high'),hd);
  assert.equal(comparisonAssets([of]).get('high').overframe,true);
  assert.equal(of.overframe,true);
});

test('전역 색상 변화는 보정하지만 국소 수정은 유지한다',()=>{
  const a=Buffer.alloc(size*size*3);
  for(let i=0;i<a.length;i++)a[i]=20+(i*73%180);
  const b=Buffer.from(a.map(x=>x+10));
  const checkPixels=()=>residual(b,a,[0,0,0,0]);
  assert.ok(checkPixels().tint<.01);
  for(let y=30;y<36;y++)for(let x=30;x<36;x++)b[(y*size+x)*3]=255;
  assert.ok(checkPixels().tint>30);
  const index={...refs,[key]:row};
  assert.equal(classify(key,index,job),hd);
  assert.equal(classify(key,index,{...job,matches:[{...match,corrected:{...metrics,tint:45}}]}),'local');
});

test('세로 원화는 가로 영역 일치와 양쪽의 동일한 참조가 필요하다',()=>{
  const wide={...row,height:381,inputWidth:290,inputHeight:216};
  const tall={...hd,width:401,inputWidth:712,inputHeight:908};
  const index={[key]:wide,'1:ja:1':tall,'1:en:1':tall};
  const crop={...job,matches:[{...job.matches[0],crop:true}]};
  assert.equal(classify(key,index,crop),tall);
  assert.equal(classify(key,index,job),'aspect');
  index['1:en:1']={...tall,sha256:'alternate'};
  assert.equal(classify(key,index,crop),'regional');
  delete index['1:en:1'];
  assert.equal(classify(key,index,crop),'aspect');
});
