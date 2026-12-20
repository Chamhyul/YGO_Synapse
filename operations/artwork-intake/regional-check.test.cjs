'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {decideRegional}=require('./regional-check.cjs');
const metric={corr:.99,local:.96,edge:.96,lower:.91,min:.8,coverage:67,
  original:{params:[0,0,0,0],corr:.99,edge:.98,mean:4,peak:11,tint:17,fit:[[1,0,0]]}};
const local={stage:'regional-review',print:'print',choice:{reason:'ambiguous'},
  peers:[{key:'1:ja:2',sha:'jp',score:.999,min:.93,low:.98,peak:4}],
  scores:[{...metric,hash:'en',score:.98},{...metric,hash:'jp',score:.979}]};

test('지역 발매 이미지가 번호가 다른 원화와 일치하면 그 파일을 선택한다',()=>{
  assert.equal(decideRegional(local).sha,'jp');
  assert.equal(decideRegional({...local,peers:[]}),'unresolved');
  assert.equal(decideRegional({...local,peers:[{...local.peers[0],peak:22}]}),'unresolved');
});
test('검수 보호 및 발매 이미지 누락은 점수와 무관하게 유지한다',()=>{
  assert.equal(decideRegional({...local,stage:'protected'}),'protected');
  assert.equal(decideRegional({...local,print:null}),'missing-print');
});
test('지역판에 맞아도 기존 그림의 국소 수정이 있으면 교체하지 않는다',()=>{
  const scores=local.scores.map(s=>({...s,original:{...s.original,tint:60}}));
  assert.equal(decideRegional({...local,scores}),'legacy-difference');
});
test('동일 판정된 복수 후보도 상세 그림 검사를 통과해야 한다',()=>{
  const result={...local,stage:'no-reference',peers:[]};
  assert.equal(decideRegional(result,true).sha,'en');
  assert.equal(decideRegional({...result,scores:[{...result.scores[0],min:.1}]},true),'detail');
});

test('복수 원본은 미세한 색감 차이만 허용하고 국소 수정을 구분한다',async()=>{
  const sharp=require('sharp');
  const {sameSourceDrawing}=require('./regional-check.cjs');
  const data=Buffer.alloc(96*96*3);
  for(let i=0;i<data.length;i++)data[i]=20+((i*37+Math.floor(i/17)*29)%180);
  const encode=b=>sharp(b,{raw:{width:96,height:96,channels:3}}).png().toBuffer();
  const base=await encode(data),other=Buffer.from(data.map(x=>x+2));
  assert.equal(await sameSourceDrawing(base,await encode(other)),true);
  for(let y=25;y<34;y++)other.fill(245,(y*96+32)*3,(y*96+40)*3);
  assert.equal(await sameSourceDrawing(base,await encode(other)),false);
});

test('일·영 발매판 대조 결과가 있을 때만 단일 후보의 상세 일치를 인정한다',()=>{
  const result={...local,stage:'no-reference',peers:[],choice:{reason:'insufficient_detail'},
    scores:[{...local.scores[0],corr:.978,min:.91,lower:.93}]};
  assert.equal(decideRegional(result,false,false),'unresolved');
  assert.equal(decideRegional(result,false,true).sha,'en');
});
