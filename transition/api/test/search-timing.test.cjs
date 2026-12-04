'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {setImmediate:nextTurn}=require('node:timers/promises');
const {createServer}=require('../server.cjs');
const {createRepository}=require('../repository.cjs');

test('시험 자동완성의 요청 ID와 단계만 기록하고 병렬 요청·오류 응답을 구분한다',async t=>{
  const logs=[],sqlCalls=[];
  const liveSearch=createRepository({queryCatalog:async(sql,values)=>{
    sqlCalls.push({sql,values});return {rows:[]};
  }});
  const app=createServer({
    config:{mode:'demo',environment:'preview',webRoot:'/missing'},
    database:{close:async()=>{}},authentication:{},
    repository:{search:async(query,locale,after,limit,options)=>{
      const {onTiming}=options;
      await liveSearch.search(query,locale,after,limit,options);
      onTiming('db_acquire',12);onTiming('db_connect',4);onTiming('db_prepare',7);onTiming('db_pool_wait',1);onTiming('db_sql',8);
      onTiming('private_parameter',99);
      await new Promise(resolve=>setTimeout(resolve,query==='fail-private-value'?12:2));
      if(query==='fail-private-value')throw Error(query);
      return {cards:[{cid:'4007',name:'합성 카드'}],next:null};
    }},logAutocompleteTiming:entry=>logs.push(entry),
  });
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  t.after(()=>app.close());
  const origin='http://127.0.0.1:'+app.server.address().port;
  const ids=[randomUUID(),randomUUID()];
  const responses=await Promise.all(ids.map((id,i)=>fetch(origin+'/api/v2/search?mode=autocomplete&q='+(i?'fail-private-value':'private-search-value'),{
    headers:{'X-Preview-Trace-Id':id,Cookie:'private-cookie-value'},
  })));
  assert.deepEqual(await responses[0].json(),{success:true,cards:[{cid:'4007',name:'합성 카드'}],next:null});
  assert.equal(responses[1].status,503);await responses[1].json();
  await nextTurn();
  assert.equal(logs.length,2);
  for(const [i,response] of responses.entries()){
    assert.equal(response.headers.get('x-preview-trace-id'),ids[i]);
    assert.match(response.headers.get('server-timing'),/db_sql;dur=8\.0/);
    const entry=logs.find(row=>row.traceId===ids[i]);
    assert.equal(entry.event,'autocomplete_request_timing');
    assert.equal(entry.status,response.status);assert.equal(entry.completed,true);
    assert.equal(entry.phases.db_acquire,12);assert.equal(entry.phases.db_sql,8);
    assert(!Object.hasOwn(entry.phases,'private_parameter'));
    assert(sqlCalls.some(({sql})=>sql.startsWith(`/* preview-trace:${ids[i]} */\n`)));
  }
  const replacement=await fetch(origin+'/api/v2/search?mode=autocomplete&q=private-search-value',{
    headers:{'X-Preview-Trace-Id':'invalid-private-request-id */ select 1'},
  });
  await replacement.json();await nextTurn();
  assert.match(replacement.headers.get('x-preview-trace-id'),/^[0-9a-f-]{36}$/);
  assert(sqlCalls.at(-1).sql.startsWith(`/* preview-trace:${replacement.headers.get('x-preview-trace-id')} */\n`));
  assert.doesNotMatch(sqlCalls.at(-1).sql,/invalid-private-request-id/);
  assert.equal(logs.length,3);
  assert.doesNotMatch(JSON.stringify(logs),/private-|합성|4007|cookie|authorization/i);
});
