'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createServer}=require('../server.cjs');
test('상세 CID 일괄 조회는 App Check 없이 저장소에 도달하지 않으며 기존 공개 이름 조회는 유지한다',async t=>{
 const called=[],verified=[];
 const app=createServer({config:{mode:'firebase',webRoot:'/missing'},database:{close:async()=>{}},
  authentication:{verifyAppCheck:async token=>{verified.push(token);if(token!=='synthetic-valid')throw Object.assign(Error('APPCHECK_REQUIRED'),{status:401});}},
  repository:{registrationCards:async body=>{called.push(body);return{cards:[]};}}});
 await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));t.after(()=>app.close());
 const url='http://127.0.0.1:'+app.server.address().port+'/api/v2/catalog/registration';
 const request=(body,token)=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json',...(token?{'X-Firebase-AppCheck':token}:{})},body:JSON.stringify(body)});
 const body={cids:['4007'],includeDetails:true};
 assert.equal((await request(body)).status,401);assert.equal((await request(body,'invalid')).status,401);assert.equal(called.length,0);
 assert.equal((await request(body,'synthetic-valid')).status,200);assert.deepEqual(called,[body]);assert.deepEqual(verified,[undefined,'invalid','synthetic-valid']);
 const compact={...body,inventoryOnly:true};
 assert.equal((await request(compact)).status,401);assert.equal(called.length,1);
 assert.equal((await request(compact,'invalid')).status,401);assert.equal(called.length,1);
 assert.equal((await request(compact,'synthetic-valid')).status,200);assert.deepEqual(called.at(-1),compact);
 const checks=verified.length;
 assert.equal((await request({names:['합성 카드']})).status,200);assert.equal(verified.length,checks);
 const tooLarge=await request({cids:Array(20000).fill('4007'),includeDetails:true},'synthetic-valid');assert.equal(tooLarge.status,413);assert.equal(called.length,3);
});
