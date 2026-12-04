'use strict';

const { isDeepStrictEqual } = require('node:util');
const { CLAIM, membershipClaim, mergeClaims } = require('./membershipClaims');

const { lockRoster, lockClaims } = require('./supabaseMembershipLocks');
const conflict = () => Object.assign(Error('회원 목록이 변경되었습니다. 파일 내용을 다시 확인해 주세요.'),
  { code:'MEMBERSHIP_CSV_CONFLICT',status:409 });
const revision = state => state?.operation_id || state?.source_revision || (state ? 'initial-'+state.revision : 'initial');

function createSupabaseYoutubeRoster({ pool, auth }) {
  async function transaction(work, roster = 'exclusive') {
    const client=await pool.connect();
    try {
      await client.query('begin');
      if (roster) await lockRoster(client, roster === 'shared');
      const result=await work(client);
      await client.query('commit');
      return result;
    } catch(error) {
      await client.query('rollback').catch(()=>{});
      throw error;
    } finally { client.release(); }
  }
  const state = async db => (await db.query('select * from app.youtube_roster_state where singleton')).rows[0];
  const operation = async (db,id) => (await db.query(
    'select binding,actor,revision,status,result from app.youtube_roster_operations where id=$1',[id])).rows[0];
  async function checkRevision(db,expected) {
    if(revision(await state(db))!==expected)throw conflict();
  }
  const store = {
    async read(){
      const {rows:[row]}=await pool.query(`
        select s.operation_id,s.source_revision,s.source_cutoff_at,s.revision,s.updated_at,
          (select coalesce(jsonb_agg(jsonb_build_object('channelId',channel_id,'memberName',member_name,'levelName',level_name)),'[]')
           from app.youtube_roster_members) as members
        from app.youtube_roster_state s where s.singleton`);
      return {revision:revision(row),updatedAt:row?.updated_at==null?null:Number(row.updated_at),members:row?.members||[],
        ...(row?.source_cutoff_at==null?{}:{sourceCutoff:Number(row.source_cutoff_at)})};
    },
    status:id=>operation(pool,id),
    begin(id,binding,expected,actor,startedAt){
      return transaction(async client=>{
        const record=await operation(client,id);
        if(record){
          if(record.binding!==binding)throw conflict();
          return record;
        }
        await checkRevision(client,expected);
        await client.query(`insert into app.youtube_roster_operations (id,binding,actor,revision,started_at,status)
          values($1,$2,$3,$4,$5,'pending')`,[id,binding,actor,expected,startedAt]);
        return null;
      });
    },
    async stage(id,members){
      const saved=await pool.query(`update app.youtube_roster_operations set candidate=$2
        where id=$1 and status='pending' and candidate is null`,[id,JSON.stringify(members)]);
      if(!saved.rowCount)throw conflict();
    },
    commit(id,expected,result,beforeCommit){
      return transaction(async client=>{
        const record=await operation(client,id);
        if(record?.status==='completed')return record.result;
        if(record?.status!=='pending' || record.revision!==expected)throw conflict();
        await checkRevision(client,expected);
        const {rows:[candidate]}=await client.query('select jsonb_array_length(candidate) as count from app.youtube_roster_operations where id=$1',[id]);
        if(!candidate?.count || candidate.count!==result.count)throw conflict();
        await beforeCommit?.();
        await client.query('delete from app.youtube_roster_members');
        await client.query(`insert into app.youtube_roster_members(channel_id,member_name,level_name)
          select member."channelId",member."memberName",member."levelName"
          from app.youtube_roster_operations op,
            jsonb_to_recordset(op.candidate) as member("channelId" text,"memberName" text,"levelName" text)
          where op.id=$1`,[id]);
        await client.query(`insert into app.youtube_roster_state(singleton,revision,operation_id,updated_at)
          values(true,1,$1,$2) on conflict(singleton) do update
          set revision=app.youtube_roster_state.revision+1,operation_id=excluded.operation_id,updated_at=excluded.updated_at,
            source_revision=null,source_cutoff_at=null`,[id,result.updatedAt]);
        await client.query(`
          with desired as (
            select m.user_id,case when r.channel_id is null then 'none' else 'active' end as status,r.level_name
            from app.user_memberships m left join app.youtube_roster_members r on r.channel_id=m.provider_account_id
            where m.provider='youtube' and m.provider_account_id is not null
          ), changed as (
            update app.user_memberships m set status=d.status,level_name=d.level_name
            from desired d where m.user_id=d.user_id
              and (m.status,m.level_name) is distinct from (d.status,d.level_name)
            returning m.user_id
          )
          insert into app.membership_claims_pending(user_id)
          select user_id from changed union select user_id from desired where status='none'
          on conflict do nothing`);
        await client.query(`update app.youtube_roster_operations set status='completed',candidate=null,result=$2
          where id=$1`,[id,result]);
        return result;
      });
    },
    fail(id){
      return transaction(async client=>{
        const record=await operation(client,id);
        if(record?.status==='completed')return record.result;
        await client.query(`update app.youtube_roster_operations set status='failed',candidate=null
          where id=$1 and status='pending'`,[id]);
        return null;
      });
    },
    expire(id,now){
      return transaction(async client=>{
        await client.query(`update app.youtube_roster_operations set status='failed',candidate=null
          where id=$1 and status='pending' and started_at+120000<=$2`,[id,now]);
        return operation(client,id);
      });
    },
  };

  function desiredClaim(source) {
    const provider = source?.provider;
    const membership = source?.provider_account_id && ['discord','youtube'].includes(provider) ? {
      type:provider==='youtube'?'csv':provider, status:source.status, levelName:source.level_name||'일반',
      [provider==='youtube'?'userChannelId':'discordId']:source.provider_account_id,
      verificationVersion:2, verificationProvider:provider,
    } : undefined;
    return membershipClaim({membership});
  }
  const sourceFor = async (client,uid) => (await client.query(
    'select provider,status,level_name,provider_account_id from app.user_memberships where user_id=$1',[uid])).rows[0];
  async function patchAccount(uid,account,patch) {
    const current=account.customClaims||{}, next=mergeClaims(current,patch);
    if(isDeepStrictEqual(current,next))return;
    await auth.setCustomUserClaims(uid,next);
    if(!isDeepStrictEqual((await auth.getUser(uid)).customClaims,next))throw Error('MEMBERSHIP_CLAIMS_UNCONFIRMED');
  }
  async function syncUser(client,uid) {
    await lockClaims(client,uid);
    if (!(await client.query('select 1 from app.membership_claims_pending where user_id=$1',[uid])).rowCount) return;
    const claim=desiredClaim(await sourceFor(client,uid));
    let account;
    try { account=await auth.getUser(uid); }
    catch(error) { if(error.code!=='auth/user-not-found')throw error; }
    if(account) await patchAccount(uid,account,{[CLAIM]:claim});
    await client.query('delete from app.membership_claims_pending where user_id=$1',[uid]);
  }
  const syncClaimsForUser = uid => transaction(client=>syncUser(client,uid),'shared');
  async function syncClaims({limit=100,budgetMs=90000}={}){
    const {rows}=await pool.query('select user_id from app.membership_claims_pending order by last_attempt_at nulls first,user_id limit $1',[limit]);
    const deadline=Date.now()+budgetMs;
    for(const {user_id:uid} of rows){
      if(Date.now()>=deadline)break;
      try { await syncClaimsForUser(uid); }
      catch (_) {
        await pool.query('update app.membership_claims_pending set last_attempt_at=clock_timestamp() where user_id=$1',[uid]);
      }
    }
    const {rows:[result]}=await pool.query('select count(*)::int as pending from app.membership_claims_pending');
    return result.pending;
  }
  function updateRole(uid,patch,validateCurrentClaims) {
    return transaction(async client=>{
      await lockClaims(client,uid);
      const account=await auth.getUser(uid);
      await validateCurrentClaims?.(account.customClaims||{},account);
      await patchAccount(uid,account,patch);
      return {status:'synced'};
    },false);
  }
  async function readClaimsStatus(uid) {
    const {rows:[pending]}=await pool.query('select 1 from app.membership_claims_pending where user_id=$1',[uid]);
    if(pending)return {status:'pending'};
    const expected=desiredClaim(await sourceFor(pool,uid)), account=await auth.getUser(uid);
    return isDeepStrictEqual(account.customClaims?.[CLAIM],expected)
      ? {status:'synced',version:expected.version} : {status:'pending'};
  }
  return {store,syncClaims,syncClaimsForUser,updateRole,readClaimsStatus};
}

function createManagedSupabaseYoutubeRoster(config,auth){
  const { Pool }=require('pg');
  const pool=new Pool({connectionString:config.databaseUrl,max:2,connectionTimeoutMillis:5000,statement_timeout:10000});
  pool.on('error',()=>{});
  return {...createSupabaseYoutubeRoster({pool,auth}),close:()=>pool.end(),
    async ready(){
      const {rows:[role]}=await pool.query(`select rolsuper,rolbypassrls,
        pg_has_role(current_user,'synapse_roster_publisher','usage') as publisher,
        has_table_privilege(current_user,'app.inventory_items','SELECT,INSERT,UPDATE,DELETE') as inventory
        from pg_roles where rolname=current_user`);
      if(!role?.publisher || role.rolsuper || role.rolbypassrls || role.inventory) {
        throw Object.assign(Error('MEMBERSHIP_DRIVE_CONFIG_INVALID'),{code:'MEMBERSHIP_DRIVE_CONFIG_INVALID'});
      }
    },
  };
}
module.exports = { createSupabaseYoutubeRoster, createManagedSupabaseYoutubeRoster };
