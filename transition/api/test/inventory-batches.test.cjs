'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const http=require('node:http'),{gunzipSync,brotliDecompressSync}=require('node:zlib');
const {createRepository}=require('../repository.cjs'),{createServer}=require('../server.cjs');

function fixture(){
 let queries=0,active=0,peak=0;
 const db={pool:{query:async(sql,args)=>{
  queries++;active++;peak=Math.max(peak,active);await new Promise(resolve=>setTimeout(resolve,1));active--;
  const ids=args[0];
  if(sql.includes('selected_printings as materialized'))return{rows:[{
   detail_0:ids.map(cid=>({cid,id:'p'+cid,number:'T-'+cid,locale:'ko',pid:'pack'})),detail_1:[],detail_2:[],
   detail_3:ids.map(cid=>({cid,locale:'ko',name:'합성 '+cid})),
   detail_4:args[1] ? [...new Map(ids.map((cid,i)=>{const id='r'+Math.floor((Number(cid)-1)/25),batchIndex=args[1][i];return[batchIndex+':'+id,{batchIndex,id,labels:{ko:id}}];})).values()] : [...new Set(ids.map(cid=>'r'+Math.floor((Number(cid)-1)/25)))].map(id=>({id,labels:{ko:id}})),
  }]};
  return{rows:ids.map(cid=>({cid,name:'합성 '+cid}))};
 }}};
 return{repository:createRepository(db),count:()=>queries,peak:()=>peak};
}
const groups=()=>Array.from({length:4},(_,index)=>({index,cids:Array.from({length:25},(_,i)=>String(index*25+i+1))}));
test('네 묶음은 기존 25종 결과·묶음 순서·레어도 범위를 그대로 유지하고 SQL을8회에서2회로 줄인다',async()=>{
 const f=fixture(),expected=[];
 for(const group of groups())expected.push({index:group.index,...await f.repository.registrationCards({locale:'ko',cids:group.cids,includeDetails:true,inventoryOnly:true})});
 const before=f.count(),value=await f.repository.inventoryCardBatches({locale:'ko',groups:groups()});
 assert.deepEqual(value.groups,expected);assert.equal(f.count()-before,2);assert.equal(f.peak(),1);
 assert.deepEqual(value.groups.map(group=>group.cards[0].rarities.map(r=>r.id)),[['r0'],['r1'],['r2'],['r3']]);
});
test('공유 레어도 전송은 묶음당 한 번만 보내고 기본 응답의 전체 필드·순서를 복원한다',async()=>{
 const f=fixture(),normal=await f.repository.inventoryCardBatches({groups:groups()});
 const shared=await f.repository.inventoryCardBatches({groups:groups(),wireFormat:'shared-rarities-v1'});assert.equal(shared.wireVersion,1);
 const restored={groups:shared.groups.map(({index,cards,rarities})=>({index,cards:cards.map(({printings,variants,artworks,...fields})=>({...fields,rarities,printings,variants,artworks}))}))};
 assert.deepEqual(restored,normal);assert(JSON.stringify(shared).length<JSON.stringify(normal).length);assert(shared.groups.every(g=>g.cards.every(c=>!Object.hasOwn(c,'rarities'))));
});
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
test('HTTP 네 묶음도 App Check·출처·본문 제한을 유지하고 gzip/Brotli/identity에서 같은 응답을 반환한다',async t=>{
 const f=fixture();let checks=0;
 const app=createServer({config:{mode:'firebase',webRoot:'/missing'},database:{close:async()=>{}},repository:f.repository,
  authentication:{verifyAppCheck:async token=>{checks++;if(token!=='synthetic')throw Object.assign(Error('APPCHECK_REQUIRED'),{status:401});}}});
 await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));t.after(()=>app.close());
 const request=({token='synthetic',encoding='identity',origin,body={groups:groups()}}={})=>new Promise((resolve,reject)=>{
  const payload=JSON.stringify(body),req=http.request({hostname:'127.0.0.1',port:app.server.address().port,path:'/api/v2/catalog/inventory-batches',method:'POST',headers:{
   'Content-Type':'application/json','Content-Length':Buffer.byteLength(payload),'Accept-Encoding':encoding,
   ...(token?{'X-Firebase-AppCheck':token}:{}),...(origin?{Origin:origin}:{}),
  }},res=>{const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>{const wire=Buffer.concat(chunks),decoded=res.headers['content-encoding']==='gzip'?gunzipSync(wire):res.headers['content-encoding']==='br'?brotliDecompressSync(wire):wire;
   resolve({status:res.statusCode,headers:res.headers,body:JSON.parse(decoded),bytes:wire.length});});res.on('error',reject);});req.on('error',reject);req.end(payload);
 });
 assert.equal((await request({token:null})).status,401);assert.equal((await request({token:'invalid'})).status,401);
 assert.equal((await request({origin:'https://invalid.example'})).status,403);assert.equal(f.count(),0);
 assert.equal((await request({body:{groups:Array(20000).fill({index:0,cids:['1']})}})).status,413);assert.equal(f.count(),0);
 const identity=await request();assert.equal(identity.status,200);
 for(const encoding of ['gzip','br']){const value=await request({encoding});assert.equal(value.headers['content-encoding'],encoding);assert.deepEqual(value.body,identity.body);assert(value.bytes<identity.bytes);assert.equal(value.headers['cache-control'],'no-store');}
 assert.equal(checks,6);assert.equal(f.count(),6);
});
