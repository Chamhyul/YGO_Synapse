'use strict';
const { Pool, Client, escapeLiteral } = require('pg');
const {performance}=require('node:perf_hooks');
function createDatabase(connectionString, max = 4, expectedRole = 'synapse_transition_api', { prepareCatalog = false, prepareMembership = false } = {}) {
  const connections=new WeakMap();
  class ObservedClient extends Client {
    connect(callback){
      const entry={connectStart:performance.now()};connections.set(this,entry);
      if(typeof callback==='function')return super.connect(error=>{entry.connectEnd=performance.now();callback(error);});
      return super.connect().finally(()=>{entry.connectEnd=performance.now();});
    }
  }
  const pool = new Pool({Client:ObservedClient, connectionString, max, min: prepareCatalog ? Math.min(2,max) : prepareMembership ? 1 : 0, onConnect: prepareCatalog || prepareMembership ? async client => {
    const preparation=connections.get(client);if(preparation)preparation.prepareStart=performance.now();
    try {
    // 실제 사용자 행을 읽지 않고 새 PostgreSQL 세션의 로그인·RLS 계획 정보를 준비한다.
    if(prepareCatalog){
      await require('./repository.cjs').createRepository({}).prepareLoginRead(client);
    }
    if(prepareMembership)await client.query('select provider,status,level_name,provider_account_id from app.user_memberships limit 0');
    } finally {if(preparation)preparation.prepareEnd=performance.now();}
  } : undefined, connectionTimeoutMillis: 8000, idleTimeoutMillis: 120000, keepAlive: true,
    statement_timeout: 10000, application_name: 'ygo-synapse-transition' });
  pool.on('error', () => {});
  async function acquire({onTiming,timingPrefix='db'}={}) {
    const prefix=timingPrefix==='membership_db'?'membership_db':'db';
    const record=(suffix,ms)=>{try{if(Number.isFinite(ms)&&ms>=0)onTiming?.(prefix+'_'+suffix,ms);}catch(_){}};
    const measure=async(suffix,work)=>{const start=performance.now();try{return await work();}finally{record(suffix,performance.now()-start);}};
    const start=performance.now();let client;
    try {client=await pool.connect();}
    catch(error){record('acquire',performance.now()-start);throw error;}
    const acquired=performance.now(),entry=connections.get(client);record('acquire',acquired-start);
    const overlap=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)?Math.max(0,Math.min(acquired,b)-Math.max(start,a)):0;
    const connected=overlap(entry?.connectStart,entry?.connectEnd),prepared=overlap(entry?.prepareStart,entry?.prepareEnd);
    record('connect',connected);record('prepare',prepared);record('pool_wait',Math.max(0,acquired-start-connected-prepared));
    return {client,measure,record};
  }
  async function queryCatalog(sql, values, {onTiming} = {}) {
    const {client,measure}=await acquire({onTiming});
    let failure;
    try { return await measure('sql',()=>client.query(sql,values)); }
    catch(error) { failure=error; throw error; }
    finally { client.release(failure); }
  }
  async function withUser(uid, action, { readOnly = false, onTiming, timingPrefix='db' } = {}) {
    const {client,measure}=await acquire({onTiming,timingPrefix});
    try {
      if (prepareMembership && !readOnly) {
        if (typeof uid !== 'string' || !uid.length || uid.includes('\0')) throw Error('INVALID_USER_SCOPE');
        const scope=await measure('begin',()=>client.query(
          `BEGIN; select set_config('synapse.uid',${escapeLiteral(uid)},true) as uid;`));
        if (!Array.isArray(scope) || scope.length!==2 || scope[0].command!=='BEGIN' ||
            scope[1].command!=='SELECT' || scope[1].rows[0]?.uid!==uid) throw Error('INVALID_USER_SCOPE');
      } else {
        await measure('begin',()=>client.query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN'));
        await measure('uid',()=>client.query("select set_config('synapse.uid', $1, true)", [uid]));
      }
      const value = await action(client);
      await measure('commit',()=>client.query('COMMIT'));
      return value;
    } catch (error) { await measure('rollback',()=>client.query('ROLLBACK')).catch(() => {}); throw error; }
    finally { client.release(); }
  }
  async function runUserRead(uid, queries, action, {onTiming,timingPrefix='db',loginTiming=false}={}) {
    // 여러 명령을 한 Query로 보낼 때는 바인드 변수를 사용할 수 없다. 고정 SQL의 UID만
    // 같은 pg 드라이버의 SQL 리터럴 인용으로 치환하며 클라이언트 SQL은 받지 않는다.
    if(typeof uid!=='string'||!uid.length||uid.includes('\0'))throw Error('INVALID_USER_SCOPE');
    // 같은 단순 쿼리 메시지 안에서 두 SELECT의 종료 시점을 잰다. 서버 시각 자체는 반환하지 않는다.
    const observe=loginTiming && typeof onTiming==='function' && queries.length===2 && typeof action==='function';
    const stamp='select extract(epoch from clock_timestamp()-statement_timestamp())::float8*1000 as elapsed';
    const statements=observe?queries.flatMap(sql=>[sql,stamp]):queries;
    const literal=escapeLiteral(uid),query=statements.map(sql=>sql.replace(/\$1\b/g,()=>literal)).join(';\n');
    const complete=typeof action!=='function';
    const {client,measure,record}=await acquire({onTiming,timingPrefix});
    const entry=connections.get(client),first=loginTiming && entry && !entry.loginRead;
    if(loginTiming && entry)entry.loginRead=true;
    let broken;
    try {
      const batchStart=performance.now();
      let results,elapsed;
      try {results=await client.query(`BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
        select set_config('synapse.uid',${literal},true) as uid,
          current_setting('transaction_isolation') as isolation,current_setting('transaction_read_only') as readonly;
        ${query}; ${complete?'COMMIT;':''}`);
      } finally {
        elapsed=performance.now()-batchStart;
        record('read_batch',elapsed);
      }
      const commands=['BEGIN','SELECT',...statements.map(()=>'SELECT'),...(complete?['COMMIT']:[])];
      if(!Array.isArray(results)||results.length!==commands.length||results.map(r=>r.command).join(',')!==commands.join(',')
        ||results[1].rows[0]?.uid!==uid||results[1].rows[0]?.isolation!=='repeatable read'||results[1].rows[0]?.readonly!=='on')throw Error('INVALID_READ_SCOPE');
      const values=observe?[results[2],results[4]]:results.slice(2,complete?-1:undefined);
      if(observe){
        const state=results[3].rows[0]?.elapsed,total=results[5].rows[0]?.elapsed;
        if(first)record('first_read',elapsed);
        if(Number.isFinite(state) && Number.isFinite(total) && state>=0 && total>=state){
          record('state_pg',state);
          record('items_pg',total-state);
          // DB 벽시계와 클라이언트 단조 시계의 차이로 음수가 되면 잔여 시간만 생략한다.
          if(total<=elapsed)record('read_other',elapsed-total);
        }
      }
      if(complete)return values[0];
      const value=await action(client,values);
      const committed=await measure('commit',()=>client.query('COMMIT'));
      if(committed.command!=='COMMIT')throw Error('READ_COMMIT_FAILED');
      return value;
    } catch(error) {
      try{await measure('rollback',()=>client.query('ROLLBACK'));}catch(rollbackError){broken=rollbackError;}
      throw error;
    } finally {client.release(broken);}
  }
  const readUser=(uid,sql,options)=>runUserRead(uid,[sql],null,options);
  const withUserRead=(uid,queries,action,options)=>runUserRead(uid,queries,action,options);
  async function writeMembershipNonce(uid, sql, values) {
    // 호출자는 내부 nonce SQL만 전달한다. OAuth 증명 원문은 파라미터로 받지 않는다.
    if (typeof uid!=='string' || !uid.length || uid.includes('\0') || values[0]!==uid) throw Error('INVALID_USER_SCOPE');
    const literals=values.map(value=>{
      if (value===null) return 'NULL';
      if (Number.isSafeInteger(value)) return String(value);
      if (typeof value==='string' && !value.includes('\0')) return escapeLiteral(value);
      throw Error('INVALID_NONCE_PARAMETER');
    });
    const statement=sql.replace(/\$(\d+)\b/g,(_,index)=>{
      const literal=literals[Number(index)-1];
      if (literal===undefined) throw Error('INVALID_NONCE_PARAMETER');
      return literal;
    });
    const {client}=await acquire({timingPrefix:'membership_db'});
    let broken;
    try {
      const results=await client.query(`BEGIN; select set_config('synapse.uid',${literals[0]},true) as uid;
        ${statement}; COMMIT;`);
      if (!Array.isArray(results) || results.length!==4 || results[0].command!=='BEGIN' ||
          results[1].rows[0]?.uid!==uid || !['INSERT','UPDATE'].includes(results[2].command) ||
          results[3].command!=='COMMIT') throw Error('INVALID_NONCE_WRITE');
      return results[2];
    } catch(error) {
      try { await client.query('ROLLBACK'); } catch (rollbackError) { broken=rollbackError; }
      throw error;
    } finally { client.release(broken); }
  }
  let initialPool,loginVariants=false;
  async function preparePool() {
    if(!prepareCatalog)return;
    // 두 연결은 서로 독립적이다. 한쪽 준비가 실패해도 나머지 획득을 기다린 뒤 모두 반납한다.
    const results=await Promise.allSettled(Array.from({length:Math.min(2,max)},()=>pool.connect()));
    for(const result of results)if(result.status==='fulfilled')result.value.release();
    const failed=results.find(result=>result.status==='rejected');if(failed)throw failed.reason;
  }
  async function ready() {
    // Google 인증 뒤 병렬 조회에 쓸 두 세션을 수신 시작 전에 준비한다.
    initialPool ||= preparePool().catch(error=>{initialPool=undefined;throw error;});
    await initialPool;
    const { rows: [role] } = await pool.query(`
      select current_user as name,
        coalesce(has_table_privilege(to_regclass('catalog.login_variants_v1'),'SELECT'),false) as variants,
        not (rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication) as restricted
      from pg_roles where rolname = current_user`);
    if (role?.name !== expectedRole || !role.restricted) throw Error('DB 계정 권한이 올바르지 않습니다.');
    loginVariants=role.variants===true;
    // 역할 확인 뒤 고정된 스키마 검사 세 개를 한 번에 보낸다.
    await pool.query(`
      select cid from catalog.cards limit 1;
      select s.user_id,h.state,r.status,r.bound_generation,i.import_key,i.import_details,c.verified
      from app.user_subjects s
      left join app.inventory_heads h using (user_id)
      left join app.inventory_import_receipts r using (user_id)
      left join app.inventory_items i using (user_id)
      cross join app.import_receipt_coverage c
      limit 0;
      select user_id,provider,status,level_name from app.user_memberships limit 0`);
  }
  async function writesReady() {
    const { rows: [state] } = await pool.query('select ready from app.transition_release_readiness');
    return state?.ready === true;
  }
  return { pool, hasLoginVariants:()=>loginVariants, queryCatalog, withUser, readUser, withUserRead, ready, writesReady, close: () => pool.end(),
    ...(prepareMembership ? {writeMembershipNonce} : {}) };
}
module.exports = { createDatabase };
