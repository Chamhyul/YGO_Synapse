'use strict';
// benchmark_login_db_roundtrips와 같은 격리 DB에서만 합성 자료를 사용한다.
const {prepare,finish,systems,users}=require('./benchmark_login_db_roundtrips.cjs');
const assert=require('node:assert/strict');
async function explain(mode,count){
 const {db}=systems[mode],uid=users.get(count);
 const factory=require(mode==='before'?'/workspace/baseline/api/repository.cjs':'../transition/api/repository.cjs');
 const plans=[];
 const repo=factory.createRepository({...db,withUserRead:(id,queries,action)=>db.withUser(id,async client=>{
  async function run(sql,params){
   const result=await client.query('explain (analyze,buffers,format json) '+sql,params);
   const plan=result.rows[0]['QUERY PLAN'][0],nodes=[];
   function visit(n){
    nodes.push([n['Node Type'],n['Relation Name']||'',n['Actual Rows'],n['Actual Loops'],n['Shared Hit Blocks'],n['Actual Total Time']]);
    for(const child of n.Plans||[])visit(child);
   }
   visit(plan.Plan);plans.push({planMs:plan['Planning Time'],execMs:plan['Execution Time'],nodes});
   return client.query(sql,params);
  }
  const results=[];
  for(const sql of queries)results.push(await run(sql,[id]));
  return action({query:run},results);
 },{readOnly:true})});
 const view=await repo.loginView(uid);
 assert.equal(view.items.length,count);
 console.log(JSON.stringify({mode,count,plans}));
}
(async()=>{try{await prepare();for(const count of [64,1000])for(const mode of ['before','after'])await explain(mode,count);}finally{await finish();}})().catch(e=>{console.error(e.stack);process.exitCode=1;});
