'use strict';
const { createHash, randomUUID } = require('node:crypto');
const { confirmedPack, createPackSuggestions } = require('./pack-suggestions.cjs');
const { importIdentity, prepareImport, storeImportRows, ensureInventoryLocations } = require('./inventory-import.cjs');
const { isCatalogCid } = require('../../functions/services/migrationService.js');
const fail = (code, status = 400) => Object.assign(Error(code), { status });
const id = value => typeof value === 'string' && /^[1-9]\d{0,17}$/.test(value);
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const clearFingerprint = createHash('sha256').update(JSON.stringify({ action:'clear' })).digest('hex');
const locales = ['ko','ja','ae','cn','en','de','fr','it','es','pt'];
const { initials: hangulInitials, isOpenSyllable: isOpenHangulSyllable, variants: nameVariants,
  pattern: namePattern, normalize: normalizeAutocomplete } = require('../../public/card-name-autocomplete.js');
const indexedAutocompleteName = "lower(regexp_replace(n.name,'[[:space:]]','','g'))";
const indexedAutocompleteNumber = 'lower(p.number)';
const normalizedAutocompleteNumber = "regexp_replace(lower(p.number),'[[:space:]]','','g')";
// 번호를 찾기 전에 비활성 판본만 남은 인쇄를 제외한다. 보유 이력은 기존 ID로 별도 조회한다.
const searchablePrintings = `(select cp.* from catalog.card_printings cp
  where exists(select from catalog.printing_variants av where av.printing_id=cp.id and av.is_active)) p`;
function autocompleteKeys(query, hangul) {
  const tokens = [...query].map((char, index, chars) => {
    if (hangul && hangulInitials.includes(char)) return 'i' + char;
    if (hangul && index === chars.length - 1 && isOpenHangulSyllable(char.codePointAt(0))) return 'f' + char;
    return 'e' + char;
  });
  if (tokens.length === 1) return tokens;
  return [...new Set(tokens.slice(1).map((token, index) => tokens[index] + token))];
}
function numberAutocompleteKeys(query) {
  // 일반 번호 인덱스의 문자 키로 내부 공백이 있는 판본도 찾는다.
  return [...new Set([...query].map(char => 'e' + char))];
}
const itemProjection = `select i.id, i.variant_id::text as "variantId", v.rarity_id::text as "rarityId", i.location_id as "locationId", i.quantity::text,
  p.cid::text, p.id::text as "printingId", coalesce(i.import_details->>'number',p.number,i.unresolved_details->>'number') as number,
  p.number_status as "numberStatus", p.locale,
  case when i.import_key is not null then coalesce(i.import_details,i.unresolved_details) end as "importDetails",
  coalesce(l.name, i.unresolved_details->>'name', '미확인 카드') as name,
  coalesce(rl.label, native_rl.label, r.display_code, i.unresolved_details->>'rarity', '미확인') as rarity,
  coalesce(src.artwork_id::text,'source:'||src.id::text) as "artworkId", src.id::text as "artworkSourceId", coalesce(src.display_ciid,src.official_ciid) as "sourceCiid", v.is_active as "isActive", s.name as "locationName", pk.name as "packName"`;
const itemTables = `
  from app.inventory_items i join app.storage_locations s on s.id=i.location_id
  left join catalog.printing_variants v on v.id=i.variant_id
  left join catalog.artwork_sources src on src.id=v.artwork_source_id
  left join catalog.card_printings p on p.id=v.printing_id
  left join catalog.packs pk on pk.pid=p.pid and pk.locale=p.locale
  left join catalog.card_localizations l on l.cid=p.cid and l.locale='ko'
  left join catalog.rarities r on r.id=v.rarity_id
  left join catalog.rarity_labels rl on rl.rarity_id=r.id and rl.locale='ko' and rl.is_preferred
  left join catalog.rarity_labels native_rl on native_rl.rarity_id=r.id and native_rl.locale=p.locale and native_rl.is_preferred`;
const itemSelect = itemProjection + itemTables;
const importItemSelect = itemProjection + `, p.number as "catalogNumber", src.locale as "sourceLocale",
  src.image_ciid as "sourceImageCiid", src.image_variant as "sourceImageVariant"` + itemTables;
const bootstrapStateSql=`
        select s.user_id as "userId",p.nickname,p.created_at as "createdAt",
          coalesce(h.revision,0)::text as revision,coalesce(h.generation,0)::text as generation,
          coalesce(h.state,'missing') as "inventoryState",(p.user_id is not null) as "hasProfile",
          (p.user_id is not null or coalesce(h.state='active',false)) as registered,
          (select coalesce(json_agg(l order by l.position,l.id),'[]'::json)
            from (select id,name,position,coalesce((to_jsonb(loc)->>'is_deck')::boolean,false) as "isDeck"
              from app.storage_locations loc) l) as locations,
          (select row_to_json(pref) from (select theme,is_detail_mode as "isDetailMode",
            hide_membership_verify as "hideMembershipVerify",read_notices as "readNotices",onboarding
            from app.user_preferences) pref) as preferences
        from app.user_subjects s left join app.user_profiles p on p.user_id=s.user_id
        left join app.inventory_heads h on h.user_id=s.user_id where s.user_id=$1`;
// 마이그레이션 전 DB와 같은 읽기 묶음을 사용한다. 개인 정보 응답에는 포함하지 않는다.
const detailAccessSql=['login_printings_v1','login_rarities_v1','login_pending_v1']
  .map(table=>`coalesce(has_table_privilege(to_regclass('catalog.${table}'),'SELECT'),false)`).join(' and ');
const loginStateSql=`select subject.*,
  coalesce(has_table_privilege(to_regclass('catalog.login_cards_v1'),'SELECT'),false) as "loginCache",
  ${detailAccessSql} as "detailCache"
  from (${bootstrapStateSql}) subject`;
// 로그인은 같은 스냅샷의 카탈로그에서 이름·팩·그림·레어도를 한 번만 읽는다.
// 미매칭 원문과 가져오기 번호의 우선순위는 일반 보유 조회와 같다.
// 고정된 두 SELECT만 생성한다. 캐시 사용 여부는 DB 역할의 읽기 권한으로 결정한다.
function loginItemsSql(cached){
  const source=cached?'catalog.login_variants_v1 v on v.id=i.variant_id':
    'catalog.printing_variants v on v.id=i.variant_id left join catalog.card_printings p on p.id=v.printing_id';
  return `select i.id,i.variant_id::text as "variantId",v.rarity_id::text as "rarityId",
  i.location_id as "locationId",i.quantity::text,
  ${cached?'v':'p'}.cid::text as cid,
  v.printing_id::text as "printingId",i.import_details->>'number' as "importNumber",
  i.unresolved_details->>'number' as "unresolvedNumber",
  case when i.import_key is not null then coalesce(i.import_details,i.unresolved_details) end as "importDetails",
  i.unresolved_details->>'name' as name,i.unresolved_details->>'rarity' as rarity,
  v.artwork_source_id::text as "artworkSourceId",v.is_active as "isActive"
  from app.inventory_items i
  left join ${source}`;
}
const {createLoginReadQueries}=require('./login-read.cjs');
const loginReadQueries=createLoginReadQueries(loginStateSql,loginItemsSql(false));
const cachedReadQueries=createLoginReadQueries(loginStateSql,loginItemsSql(true));
// 가입 조건 때문에 보유 조회가 생략되어도 RLS 누출 여부는 별도로 검사한다.
const prepareLoginSql = queries=>[...queries.map(sql=>sql.replace(/\$1\b/g,"''")),
  'select 1 from app.inventory_items limit 1'].join(';\n');
function createRepository(db) {
  const sheetImports = new Map();
  async function accountState(client, uid) {
    const { rows: [state] } = await client.query(`
      select s.user_id as "userId", p.nickname, p.created_at as "createdAt", coalesce(h.revision,0)::text as revision,
        coalesce(h.generation,0)::text as generation, coalesce(h.state,'missing') as "inventoryState",
        (p.user_id is not null) as "hasProfile",
        (p.user_id is not null or coalesce(h.state='active',false)) as registered
      from app.user_subjects s
      left join app.user_profiles p on p.user_id=s.user_id
      left join app.inventory_heads h on h.user_id=s.user_id
      where s.user_id=$1`, [uid]);
    return state || { registered: false };
  }
  async function requireRegistered(client, uid) {
    const state = await accountState(client, uid);
    if (!state.registered) throw fail('REGISTRATION_REQUIRED', 403);
    return state;
  }
  async function lockSubject(client, uid) {
    // 신규 가입과 인벤토리 변경이 동일한 사용자 행을 잠근다.
    await client.query('select user_id from app.user_subjects where user_id=$1 for update', [uid]);
  }
  async function registrationStatus(uid) {
    return db.withUser(uid, async client => (await accountState(client, uid)).registered, { readOnly: true });
  }
  async function membershipWriteGate(uid) {
    const { rows: [gate] } = await db.readUser(uid, `
      select (select ready from app.transition_release_readiness) as ready,
        exists (select 1 from app.user_profiles where user_id=$1)
        or exists (select 1 from app.inventory_heads where user_id=$1 and state='active') as registered`);
    return gate;
  }
  async function membershipStatus(uid) {
    return db.withUser(uid, async client => {
      await requireRegistered(client, uid);
      const { rows: [membership] } = await client.query(
        'select provider,status,level_name as "levelName" from app.user_memberships where user_id=$1', [uid]);
      return membership || { provider: null, status: 'unknown', levelName: null };
    }, { readOnly: true });
  }
  async function completeRegistration(uid, versions) {
    return db.withUser(uid, async client => {
      await client.query('insert into app.user_subjects (user_id) values ($1) on conflict do nothing', [uid]);
      await lockSubject(client, uid);
      if ((await accountState(client, uid)).registered) return;
      await client.query(`
        insert into app.user_profiles (user_id,created_at,registration_completed)
        values ($1,now(),true)`, [uid]);
      await client.query(`
        insert into app.user_consents (user_id,document_type,document_version,accepted_at)
        values ($1,'terms',$2,now()),($1,'privacy',$3,now())`, [uid, versions.terms, versions.privacy]);
    });
  }
  async function importStatus(uid, requestId, fingerprint) {
    const identity = importIdentity(uid, requestId, fingerprint);
    return db.withUser(uid, async client => {
      const receipt = await readImportReceipt(client, uid, identity);
      // 예약은 준비 단계만 고정한다. 같은 세대에서는 같은 키로 준비를 다시 시도할 수 있다.
      if (receipt && receipt.status !== 'reserved') {
        return { importRequest: { status: receipt.status }, ...(receipt.result ? { result: receipt.result } : {}) };
      }
      const { generation } = await requireRegistered(client, uid);
      await requireImportCoverage(client);
      return { importRequest: { status: 'missing', generation } };
    }, { readOnly: true });
  }
  async function readImportReceipt(client, uid, identity) {
    const { rows: [receipt] } = await client.query(`
      select fingerprint,status,result,bound_generation::text as generation
      from app.inventory_import_receipts where user_id=$1 and operation_id=$2`, [uid,identity.operationId]);
    if (receipt && receipt.fingerprint !== identity.fingerprint) throw fail('IMPORT_REQUEST_CONFLICT', 409);
    return receipt;
  }
  async function requireImportCoverage(client) {
    const { rows: [coverage] } = await client.query('select verified from app.import_receipt_coverage where singleton');
    if (!coverage?.verified) throw fail('IMPORT_RETRY_UNAVAILABLE', 503);
  }
  function checkGeneration(current, expected) {
    if (current !== expected) throw fail('INVENTORY_GENERATION_CHANGED', 409);
  }
  function checkImportReceipt(receipt, generation) {
    if (!receipt || receipt.status === 'completed') return;
    if (receipt.status === 'cancelled') throw fail('IMPORT_REQUEST_CANCELLED', 409);
    if (receipt.status === 'pending') throw fail('IMPORT_REQUEST_PENDING', 409);
    checkGeneration(receipt.generation, generation);
  }
  async function inventoryGeneration(uid) {
    return db.withUser(uid, async client => (await requireRegistered(client, uid)).generation, { readOnly: true });
  }
  async function clearInventory(uid, requestId) {
    if (!uuid(requestId)) throw fail('INVALID_COMMAND');
    return db.withUser(uid, async client => {
      await lockSubject(client, uid);
      const { rows: [prior] } = await client.query(
        'select fingerprint,result from app.inventory_operations where user_id=$1 and request_id=$2', [uid,requestId]);
      if (prior) {
        if (prior.fingerprint !== clearFingerprint) throw fail('IDEMPOTENCY_CONFLICT', 409);
        return prior.result;
      }
      await requireRegistered(client, uid);
      await client.query('delete from app.inventory_items where user_id=$1', [uid]);
      await client.query('delete from app.storage_locations where user_id=$1', [uid]);
      const { rows: [{ revision }] } = await client.query(`
        insert into app.inventory_heads(user_id,state,revision,generation) values($1,'deleted',1,1)
        on conflict(user_id) do update set state='deleted',
          revision=app.inventory_heads.revision+1,generation=app.inventory_heads.generation+1
        returning revision::text`, [uid]);
      await client.query(`
        update app.inventory_import_receipts set status='cancelled'
        where user_id=$1 and status='reserved'`, [uid]);
      const result = { revision };
      await client.query('insert into app.inventory_operations(user_id,request_id,fingerprint,result) values($1,$2,$3,$4)',
        [uid,requestId,clearFingerprint,result]);
      return result;
    });
  }
  async function reserveImport(uid, identity, generation) {
    const admission = await db.withUser(uid, async client => {
      await lockSubject(client, uid);
      const receipt = await readImportReceipt(client, uid, identity);
      if (receipt?.status === 'completed') return { result:receipt.result };
      checkImportReceipt(receipt, generation);
      const state = await requireRegistered(client, uid);
      await requireImportCoverage(client);
      if (!receipt) await client.query(`
        insert into app.inventory_import_receipts(user_id,operation_id,fingerprint,status,bound_generation)
        values($1,$2,$3,'reserved',$4)`, [uid,identity.operationId,identity.fingerprint,generation]);
      if (state.generation !== generation) {
        await client.query(`
          update app.inventory_import_receipts set status='cancelled'
          where user_id=$1 and operation_id=$2 and status='reserved'`, [uid,identity.operationId]);
        return { cancelled:true };
      }
      return {};
    });
    if (admission.cancelled) throw fail('IMPORT_REQUEST_CANCELLED', 409);
    return admission.result;
  }

  async function saveImport(uid, source, body, identity, generation, readSheet) {
    const parsed = await prepareImport(source, body, readSheet);
    return db.withUser(uid, async client => {
      await lockSubject(client, uid);
      const receipt = await readImportReceipt(client, uid, identity);
      if (!receipt) throw fail('IMPORT_RETRY_UNAVAILABLE', 503);
      checkImportReceipt(receipt, generation);
      if (receipt.status === 'completed') return { result:receipt.result, applied:false };
      const state = await requireRegistered(client, uid);
      await requireImportCoverage(client);
      checkGeneration(state.generation, generation);
      const result = await storeImportRows(client, uid, parsed, state.revision,
        (connection,ids)=>items(connection,ids,importItemSelect));
      const completed = await client.query(`
        update app.inventory_import_receipts set status='completed',result=$3
        where user_id=$1 and operation_id=$2 and status='reserved'`, [uid,identity.operationId,result]);
      if (completed.rowCount !== 1) throw fail('IMPORT_RETRY_UNAVAILABLE', 503);
      return { result, applied:true };
    });
  }
  async function importInventory(uid, source, body, identity, generation, readSheet) {
    if (source !== 'sheet') return saveImport(uid,source,body,identity,generation,readSheet);
    const key = JSON.stringify([uid,identity.operationId,identity.fingerprint,generation]);
    if (sheetImports.has(key)) return sheetImports.get(key);
    const work = (async () => {
      // 다른 요청이 먼저 끝난 경우에는 시트를 다시 열지 않는다.
      const receipt = await db.withUser(uid,client=>readImportReceipt(client,uid,identity),{readOnly:true});
      if (!receipt) throw fail('IMPORT_RETRY_UNAVAILABLE',503);
      checkImportReceipt(receipt,generation);
      if (receipt.status === 'completed') return { result:receipt.result, applied:false };
      return saveImport(uid,source,body,identity,generation,readSheet);
    })();
    sheetImports.set(key,work);
    try { return await work; }
    finally { sheetImports.delete(key); }
  }
  async function items(client, ids, select = itemSelect) {
    const where = ids ? ' where i.id=any($1::uuid[])' : '';
    return (await client.query(select + where + ' order by i.id', ids ? [ids] : [])).rows;
  }
  async function summary(client) {
    return (await client.query(`select coalesce(sum(quantity),0)::text as quantity,
      count(*)::int as entries, count(distinct v.printing_id)::int as printings
      from app.inventory_items i left join catalog.printing_variants v on v.id=i.variant_id
  left join catalog.artwork_sources src on src.id=v.artwork_source_id`)).rows[0];
  }
  async function readBootstrapState(client,uid,timing=(_name,work)=>work()) {
      // 같은 UID·RLS·스냅샷 안에서 연결을 늘리지 않고 조회 왕복을 줄인다.
      return (await timing('db_state_sql',()=>client.query(bootstrapStateSql,[uid]))).rows[0];
  }
  async function prepareLoginRead(client) {
    // 실제 로그인 SQL을 고정된 빈 UID로만 준비한다. 개인 행이 하나라도 보이면 연결을 거부한다.
    try {
      // 개인 테이블 접근 전 읽기 전용 트랜잭션과 빈 UID를 한 번의 왕복으로 확인한다.
      const setup=await client.query(`BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
        select set_config('synapse.uid', '', true) as uid,
          current_setting('transaction_read_only') as readonly,
          current_setting('transaction_isolation') as isolation,
          coalesce(has_table_privilege(to_regclass('catalog.login_cards_v1'),'SELECT'),false) as cached,
          ${detailAccessSql} as "detailCache",
          coalesce(has_table_privilege(to_regclass('catalog.login_variants_v1'),'SELECT'),false) as variants`);
      const scope=setup[1]?.rows?.[0];
      if(setup.length!==2 || setup[0]?.command!=='BEGIN' || setup[1]?.command!=='SELECT' ||
         scope?.uid!=='' || scope.readonly!=='on' || scope.isolation!=='repeatable read'){
        throw Error('DB 준비에서 빈 UID 격리가 유지되지 않았습니다.');
      }
      const result = await client.query(prepareLoginSql(scope.variants?cachedReadQueries:loginReadQueries));
      if (!Array.isArray(result) || result.length !== 3 || result.some(r=>r.command!=='SELECT'||r.rows.length)) {
        throw Error('DB 준비에서 빈 UID 격리가 유지되지 않았습니다.');
      }
      // 소량의 공개 카드만 사용한다. 캐시가 없거나 갱신 대기 중이면 로그인과 동일하게 원본으로 대체한다.
      const {rows}=await client.query(`select c.cid::text, sample.id::text as "printingId",sample.rarity_id::text as "rarityId"
        from (select cid from catalog.cards order by cid limit 8) c
        left join lateral (select p.id,v.rarity_id from catalog.card_printings p
          left join catalog.printing_variants v on v.printing_id=p.id
          where p.cid=c.cid order by p.id,v.id limit 1) sample on true`);
      if(rows.length)await require('./login-view.cjs').projectLogin(client,{items:rows,locations:[]},'ko',{loginCache:scope.cached,detailCache:scope.detailCache});
    } finally {await client.query('ROLLBACK');}
  }
  async function readBootstrap(client,uid,timing=(_name,work)=>work()) {
      const state=await readBootstrapState(client,uid,timing);
      if(!state?.registered)throw fail('REGISTRATION_REQUIRED',403);
      const inventory=await timing('db_items_sql',()=>items(client));
      return bootstrapData(state,inventory);
  }
  function bootstrapData(state,inventory){
      const { userId,nickname,createdAt,revision,generation,inventoryState,hasProfile,locations,preferences }=state;
      const printings=new Set();let quantity=0n;
      for(const item of inventory){quantity+=BigInt(item.quantity);if(item.printingId!==null)printings.add(item.printingId);}
      const summary={quantity:String(quantity),entries:inventory.length,printings:printings.size};
      return { profile:{userId,nickname,createdAt,revision},hasProfile,generation,inventoryState,locations,items:inventory,summary,
        preferences:preferences??undefined,inventoryCatalogVersion:1,inventoryCatalogBatchVersion:1,inventoryCatalogWireVersion:1 };
  }
  async function bootstrap(uid,{timing,onTiming}={}){return db.withUser(uid,client=>readBootstrap(client,uid,timing),{readOnly:true,onTiming});}
  async function loginView(uid,locale='ko',{timing=(_name,work)=>work(),onTiming}={}){
    if(!locales.includes(locale))throw fail('INVALID_QUERY');
    if(typeof db.withUserRead!=='function')return db.withUser(uid,async client=>require('./login-view.cjs').projectLogin(client,await readBootstrap(client,uid,timing),locale,{timing}),{readOnly:true,onTiming});
    const cached=db.hasLoginVariants?.()===true;
    return db.withUserRead(uid,cached?cachedReadQueries:loginReadQueries,async(client,[subject,inventory])=>{
      const state=subject.rows[0];if(!state?.registered)throw fail('REGISTRATION_REQUIRED',403);
      // 미매칭 원문은 variantId 자체가 없다. 실제 판본 누락만 같은 UID·RR에서 원본으로 재조회한다.
      if(cached && inventory.rows.some(row=>row.variantId!==null && row.cid===null)){
        inventory=await timing('db_variant_fallback',()=>client.query(loginReadQueries[1],[uid]));
      }
      return require('./login-view.cjs').projectLogin(client,bootstrapData(state,inventory.rows),locale,{timing,onTiming,loginCache:state.loginCache,detailCache:state.detailCache,compactItems:true});
    },{onTiming,loginTiming:true});
  }
  async function createDemo(uid) {
    await db.withUser(uid, async client => {
      await client.query('insert into app.user_subjects(user_id) values($1)', [uid]);
      await client.query("insert into app.user_profiles(user_id,nickname,created_at,registration_completed) values($1,'체험 계정',now(),true)", [uid]);
      await client.query("insert into app.inventory_heads(user_id,state,next_location_number) values($1,'active',3)", [uid]);
      await client.query('insert into app.user_preferences(user_id) values($1)', [uid]);
      await client.query("insert into app.storage_locations(user_id,name,position,location_number) values($1,'미보관',1,1),($1,'바인더',2,2)", [uid]);
      await client.query(`insert into app.inventory_items(user_id,variant_id,location_id,quantity)
        select $1,v.id,s.id,2 from catalog.printing_variants v join catalog.card_printings p on p.id=v.printing_id
        join catalog.rarities r on r.id=v.rarity_id cross join app.storage_locations s
        where s.user_id=$1 and s.position=1 and p.cid=4007 and p.number='QCAC-KR021' and p.locale='ko' and r.display_code='UR' and v.is_active
        order by v.artwork_source_id,v.id limit 1`, [uid]);
    });
    return bootstrap(uid);
  }
  async function catalog(query, locale = 'ko') {
    if (typeof query !== 'string' || query.length > 100 || !locales.includes(locale)) throw fail('INVALID_QUERY');
    const { rows } = await db.pool.query(`select c.cid::text,coalesce(l.name, fallback.name) as name,c.card_type as type,
      c.atk,c.def,c.properties,c.lv,c.attribute,c.race,c.pendulum_scale as "pendulumScale",c.revision::text from catalog.cards c
      left join catalog.card_localizations l on l.cid=c.cid and l.locale=$2
      left join lateral (select name from catalog.card_localizations where cid=c.cid order by locale limit 1) fallback on true
      where $1='' or c.cid::text=$1 or exists(select from catalog.card_localizations n where n.cid=c.cid and position(lower($1) in lower(n.name))>0)
      or exists(select from ${searchablePrintings} where p.cid=c.cid and position(upper($1) in p.number)>0)
      order by c.cid limit 50`, [query.normalize('NFC').trim(), locale]);
    return rows;
  }
  function queryCatalogSearch(sql, args, { autocomplete, onTiming, traceId }) {
    // PostgreSQL 세션에서 같은 요청을 찾을 수 있게 쿼리 앞에 UUID만 기록한다.
    const trace = autocomplete && typeof traceId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(traceId)
      ? `/* preview-trace:${traceId} */\n` : '';
    return autocomplete && onTiming && typeof db.queryCatalog === 'function'
      ? db.queryCatalog(trace + sql,args,{onTiming}) : db.pool.query(trace + sql,args);
  }
  async function searchSuggestions(query, limit, field, timing) {
    if (!query) return { suggestions: [] };
    const args = [limit];
    const bind = value => `$${args.push(value)}`;
    const characters = [...query];
    const staged = characters.length === 1;
    const hasInitial = characters.some(char => hangulInitials.includes(char));
    const input = field !== 'name' || !hasInitial ? bind(query) : null;
    const sources = [];
    const middle = [];
    function addSource(columns, table, match, prefix, exact) {
      if (staged) {
        sources.push(`select ${columns}, case when ${exact} then 0 else 1 end as rank from ${table} where ${prefix}`);
        middle.push(`select ${columns}, 2 as rank from ${table} where ${match} and not (${prefix})`);
      } else {
        sources.push(`select ${columns}, case when ${exact} then 0 when ${prefix} then 1 else 2 end as rank
          from ${table} where ${match}`);
      }
    }
    if (field !== 'number') {
      const name = indexedAutocompleteName;
      const variants = nameVariants(query);
      const pattern = bind(namePattern(query, variants));
      const keys = variants.map(variant =>
        `catalog.autocomplete_keys(${name},true) @> ${bind(autocompleteKeys(variant,true))}::text[]`);
      const match = `(${name} COLLATE "C")`;
      let exact = hasInitial
        ? `${match} ~ ('^(' || ${pattern} || ')$')` : `${match} = ${input}`;
      let prefix = `${match} ~ ('^(' || ${pattern} || ')')`;
      if (staged && hasInitial) {
        const first = `left(${name},1) collate "C"`;
        const low = 0xac00 + hangulInitials.indexOf(query) * 588;
        prefix = `${first} between '가' and '힣' and
          ${first} between ${bind(String.fromCodePoint(low))} and ${bind(String.fromCodePoint(low + 587))}`;
        exact = `char_length(${name})=1`;
      }
      addSource(`'name'::text as type, n.name collate "C" as value, ${name} collate "C" as normalized, n.cid`,
        'catalog.card_localizations n', `(${keys.join(' or ')}) and ${match} ~ ${pattern}`, prefix, exact);
    }
    if (field !== 'name') {
      const number = normalizedAutocompleteNumber;
      const keys = bind(numberAutocompleteKeys(query));
      addSource(`'number'::text as type, p.number collate "C" as value, ${number} collate "C" as normalized, p.cid`,
        searchablePrintings,
        `p.number is not null and catalog.autocomplete_keys(${indexedAutocompleteNumber},false) @> ${keys}::text[]
          and position(${input} in ${number}) > 0`,
        `p.number is not null and starts_with(${number},${input})`, `${number} = ${input}`);
    }
    const order = `candidate.rank, candidate.normalized collate "C", candidate.value collate "C",
      candidate.type collate "C", candidate.cid`;
    const ranked = (items, budget) => `
      select candidate.* from (
        select type, value, normalized, rank, case when min(cid)=max(cid) then min(cid) end as cid
        from (${items.join(' union all ')}) matches
        group by type, value, normalized, rank${field === 'name' ? ', matches.cid' : ''}
      ) candidate order by ${order} limit ${budget}`;
    // 한 글자 입력에서 우선 후보가 상한을 채우면 LIMIT 0으로 중간 일치 조회를 건너뛴다.
    const candidates = staged ? `
      with priority as materialized (${ranked(sources, '$1::integer')}),
      candidate as (
        select * from priority
        union all
        (${ranked(middle, '(select $1::integer - count(*) from priority)')})
      )` : `with candidate as (${ranked(sources, '$1::integer')})`;
    const sql = `${candidates}
      select candidate.type, candidate.value, candidate.cid::text as cid
      from candidate order by ${order}`;
    const { rows } = await queryCatalogSearch(sql, args, timing);
    return { suggestions: rows.map(({ type, value, cid }) => cid === null ? { type, value } : { type, value, cid }) };
  }
  async function searchCardsByNumber(query, locale, after, limit, timing) {
    if (!query) return { cards: [], next: null };
    const { rows } = await queryCatalogSearch(`
      with selected as (
        select distinct p.cid from ${searchablePrintings}
        where p.number is not null and catalog.autocomplete_keys(${indexedAutocompleteNumber},false) @> $5::text[]
          and ${normalizedAutocompleteNumber} = $1 and ($3::integer=0 or p.cid > $3::integer)
        order by p.cid limit $4
      )
      select s.cid::text, coalesce(l.name,fallback.name) as name
      from selected s
      left join catalog.card_localizations l on l.cid=s.cid and l.locale=$2
      left join lateral (
        select name from catalog.card_localizations where cid=s.cid order by locale limit 1
      ) fallback on l.name is null
      order by s.cid`, [query, locale, after, limit + 1, numberAutocompleteKeys(query)], timing);
    const cards = rows.slice(0, limit);
    return { cards, next: rows.length > limit ? cards.at(-1).cid : null };
  }
  async function search(query,locale='ko',after='0',limit=50,{autocomplete=false,field,view,continuation=false,onTiming,traceId}={}){
    // 0은 첫 페이지를 뜻하며, 음수 CID도 정렬 순서대로 커서로 사용한다.
    if(typeof query!=='string'||query.length>100||!locales.includes(locale)||(after!=='0'&&!isCatalogCid(after))||!Number.isInteger(limit)||limit<1||limit>100)throw fail('INVALID_QUERY');
    const normalized=normalizeAutocomplete(query);
    if (field != null && (!autocomplete || !['name', 'number'].includes(field))) throw fail('INVALID_QUERY');
    const timing = { autocomplete, onTiming, traceId };
    if (view === 'candidates') {
      if (!autocomplete || Number(after) !== 0 || limit > 25) throw fail('INVALID_QUERY');
      return searchSuggestions(normalized, limit, field, timing);
    }
    if (view === 'number-cards') {
      if (!autocomplete || field !== 'number') throw fail('INVALID_QUERY');
      return searchCardsByNumber(normalized, locale, after, limit, timing);
    }
    if (view != null && (view !== 'suggestions' || !autocomplete || !field)) throw fail('INVALID_QUERY');
    const indexed = normalized !== '';
    const ranked = autocomplete && indexed;
    const variants = ranked && continuation && field !== 'number' ? nameVariants(normalized) : [normalized];
    const args = [normalized, locale, after, limit + 1, namePattern(normalized, variants)];
    if (indexed) {
      const exactCid = isCatalogCid(normalized) ? Number(normalized) : null;
      args.push(autocompleteKeys(normalized, true), autocompleteKeys(normalized, false), exactCid);
    }
    const name = indexedAutocompleteName;
    const hasInitial = [...normalized].some(char => hangulInitials.includes(char));
    const fullNameMatch = value => hasInitial ? `${value} ~ ('^(' || $5 || ')$')` : `${value} = $1`;
    const prefixNameMatch = value => `${value} ~ ('^(' || $5 || ')')`;
    const nameRank = `case when ${fullNameMatch(name)} then 0 when ${prefixNameMatch(name)} then 1 else 2 end`;
    const numberRank = 'case position($1 in lower(p.number)) when 1 then case when lower(p.number)=$1 then 0 else 1 end else 2 end';
    if (ranked) args.push(field ?? null);
    const nameKeys = `catalog.autocomplete_keys(${name},true)`;
    const keyFilters = [`${nameKeys} @> $6::text[]`];
    for (const variant of variants.slice(1)) {
      args.push(autocompleteKeys(variant, true));
      keyFilters.push(`${nameKeys} @> $${args.length}::text[]`);
    }
    const nameMatches = `(${keyFilters.join(' or ')}) and ${name} ~ $5`;
    const numberMatches = `catalog.autocomplete_keys(lower(p.number),false) @> $7::text[]
          and position($1 in lower(p.number))>0`;
    // 한글 일반 검색은 번호 후보를 한 번만 구한다. 한글 번호가 추가돼도 이름으로 찾은 카드와 함께 반환한다.
    const reuseNumbers = !autocomplete && /^[가-힣ㄱ-ㅎㅏ-ㅣ]+$/u.test(normalized);
    const numberRows = `from ${searchablePrintings} where ($3::integer=0 or p.cid > $3::integer)
      and p.number is not null and ${numberMatches}`;
    const matches = ({ rank = false } = {}) => `
      select n.cid${rank ? `, ${nameRank} as rank` : ''}
      from catalog.card_localizations n where ${rank ? "$9::text is distinct from 'number'" : '($3::integer=0 or n.cid > $3::integer)'} and ${nameMatches}
      ${rank ? 'union all' : 'union'}
      ${rank ? `select p.cid, ${numberRank} as rank from ${searchablePrintings}
        where $9::text is distinct from 'name' and p.number is not null and ${numberMatches}`
        : reuseNumbers ? 'select cid from number_hits' : `select p.cid ${numberRows}`}
      ${rank ? 'union all' : 'union'}
      select cid${rank ? ', 0 as rank' : ''}
      from catalog.cards where cid = $8::integer and ${rank ? '$9::text is null' : '($3::integer=0 or cid > $3::integer)'}`;
    let candidates = '';
    if (ranked && Number(after) === 0 && [...normalized].length === 1) {
      const initial = field === 'number' ? -1 : hangulInitials.indexOf(normalized);
      let upperNameMatches = nameMatches;
      if (initial >= 0) {
        const firstNameCharacter = `left(${name}, 1) COLLATE "C"`;
        const firstSyllable = 0xac00 + initial * 588;
        args.push(String.fromCodePoint(firstSyllable), String.fromCodePoint(firstSyllable + 587));
        upperNameMatches = `${firstNameCharacter} BETWEEN '가' AND '힣' and ${firstNameCharacter} BETWEEN $10::text AND $11::text`;
      }
      const numeric = /^[0-9]$/.test(normalized);
      const exactNumber = numeric ? 'p.number=$1' : `${numberMatches} and lower(p.number)=$1`;
      const firstNumberCharacter = 'left(p.number, 1) COLLATE "C"';
      const prefixNumber = numeric
        ? `${firstNumberCharacter} BETWEEN '0' AND '9' and ${firstNumberCharacter}=$1`
        : `${numberMatches} and starts_with(lower(p.number),$1)`;
      const selectMatches = (nameCondition, numberCondition, { exact = false, excluded = [], afterLow = false } = {}) => {
        const filter = cid => [
          ...excluded.map(stage => `${cid} not in (select cid from ${stage})`),
          ...(afterLow ? [`${cid} > coalesce((select max(cid) from low_cards),0)`] : []),
        ].map(condition => ' and ' + condition).join('');
        const nameSource = afterLow ? 'catalog.card_localizations' : 'upper_names';
        return `select n.cid from ${nameSource} n
          where $9::text is distinct from 'number' and ${nameCondition}${filter('n.cid')}
          union
          select p.cid from ${searchablePrintings}
          where $9::text is distinct from 'name' and p.number is not null and ${numberCondition}${filter('p.cid')}
          ${exact ? 'union select cid from catalog.cards where $9::text is null and cid=$8::integer' : ''}`;
      };
      // LIMIT 0에서는 하위 순위의 후보 조회를 실행하지 않는다. 다음 페이지 판정용 한 장도 예산에 포함한다.
      const remaining = stages => `(select $4::integer - ${stages.map(stage => `(select count(*) from ${stage})`).join(' - ')})`;
      const middleBudget = remaining(['exact_matches','prefix_matches']);
      const lowMiddle = `, low_cards as materialized (
        select cid from catalog.cards order by cid limit 640
      ), low_middle as materialized (
        select c.cid from low_cards c
        where c.cid not in (select cid from exact_matches) and c.cid not in (select cid from prefix_matches)
          and (
            ($9::text is distinct from 'number' and exists (
              select from catalog.card_localizations n where n.cid=c.cid and ${name} ~ $5
            )) or ($9::text is distinct from 'name' and exists (
              select from ${searchablePrintings} where p.cid=c.cid and p.number is not null and position($1 in lower(p.number))>0
            ))
          )
        order by c.cid limit ${middleBudget}
      )`;
      candidates = `with upper_names as materialized (
        select n.cid, ${name} as normalized_name
        from catalog.card_localizations n where $9::text is distinct from 'number' and ${upperNameMatches}
      ), exact_matches as materialized (
        ${selectMatches(initial >= 0 ? 'char_length(n.normalized_name)=1' : fullNameMatch('n.normalized_name'), exactNumber, {exact:true})}
        order by cid limit $4
      ), prefix_matches as materialized (
        ${selectMatches(initial >= 0 ? 'true' : prefixNameMatch('n.normalized_name'), prefixNumber, {excluded:['exact_matches']})}
        order by cid limit ${remaining(['exact_matches'])}
      )${lowMiddle}, middle_matches as materialized (
        ${selectMatches(nameMatches, numberMatches, {excluded:['exact_matches','prefix_matches'],afterLow:true})}
        order by cid limit ${remaining(['exact_matches','prefix_matches','low_middle'])}
      ), candidates as materialized (
        select cid, 0 as rank from exact_matches where $3::integer=0
        union all select cid, 1 as rank from prefix_matches
        union all select cid, 2 as rank from low_middle
        union all select cid, 2 as rank from middle_matches
      )`;
    } else if (ranked) {
      candidates = `with scored as materialized (
        select cid, min(rank) as rank from (${matches({ rank: true })}) matches group by cid
      ), candidates as materialized (
        select cid, rank from scored
        where ($3::integer=0 or (rank,cid) > (coalesce((select rank from scored where cid=$3::integer),2),$3::integer))
        order by rank,cid limit $4
      )`;
    } else if (indexed) {
      const hits = reuseNumbers ? `number_hits as materialized (select p.cid,p.number ${numberRows}),` : '';
      candidates = `with ${hits} candidates as materialized (${matches()} order by cid limit $4)`;
    }
    const matchedNames = `array(select n.name from catalog.card_localizations n
      where n.cid=c.cid and ($1='' or ${name} ~ $5)
      order by ${ranked ? `${nameRank}, ` : ''}n.locale) as "matchedNames"`;
    const matchedNumbers = reuseNumbers
      ? `array(select distinct h.number from number_hits h where h.cid=c.cid order by h.number) as "matchedNumbers"`
      : `array(select p.number from ${searchablePrintings}
      where p.cid=c.cid and p.number is not null and $1<>'' and position($1 in lower(p.number))>0
      group by p.number order by ${ranked ? `${numberRank}, ` : ''}p.number) as "matchedNumbers"`;
    const resultFields = view === 'suggestions' ? (field === 'name' ? matchedNames : matchedNumbers)
      : `c.card_type as type,c.atk,c.def,c.properties,c.lv,c.attribute,c.race,c.pendulum_scale as "pendulumScale",c.revision::text,
        (select jsonb_agg(jsonb_build_object('locale',n.locale,'name',n.name) order by n.locale) from catalog.card_localizations n where n.cid=c.cid) as localizations,
        ${matchedNames},${matchedNumbers}`;
    const sql=`${candidates} select c.cid::text,coalesce(l.name,fallback.name) as name,${resultFields}
      from catalog.cards c ${indexed ? 'join candidates using (cid)' : ''}
      left join catalog.card_localizations l on l.cid=c.cid and l.locale=$2
      left join lateral(select name from catalog.card_localizations where cid=c.cid order by locale limit 1) fallback on true
      ${indexed ? '' : `where ($3::integer=0 or c.cid>$3::integer) and ($1='' or c.cid::text=$1
       or exists(select from catalog.card_localizations n where n.cid=c.cid and lower(regexp_replace(n.name,'[[:space:]]','','g')) ~ $5)
       or exists(select from ${searchablePrintings} where p.cid=c.cid and position($1 in lower(p.number))>0))`}
      order by ${ranked ? 'candidates.rank, ' : ''}c.cid limit $4`;
    const { rows } = await queryCatalogSearch(sql,args,timing);
    const more=rows.length>limit,cards=rows.slice(0,limit);return {cards,next:more?cards.at(-1).cid:null};
  }
  async function details(cards, locale, { combine = false, singleCard = false, inventoryOnly = false, rarityGroups, queryable = db.pool, timing = (_name,work)=>work() } = {}) {
    if (!cards.length) return [];
    const ids = cards.map(c=>c.cid);
    const printingsTable = combine ? 'selected_printings' : 'catalog.card_printings';
    const variantsTable = combine ? 'selected_variants' : 'catalog.printing_variants';
    const sourcesTable = combine ? 'selected_sources' : 'catalog.artwork_sources';
    const packsTable = combine ? 'selected_packs' : 'catalog.packs';
    const raritySource = combine ? 'selected_variants v'
      : 'catalog.printing_variants v join catalog.card_printings p on p.id=v.printing_id where p.cid=any($1::integer[])';
    // 단일 상세의 selected_printings는 이미 CID로 제한된다. 재필터링하면 팩 조인 행 수를 과소 추정한다.
    const printingFilter = combine && singleCard ? '' : 'where p.cid=any($1::integer[])';
    const printingsSql = `select p.cid::text,p.id::text as id,p.pid,p.locale,p.number,p.number_status as "numberStatus",${combine?'null::text':'pk.name'} as "packName",${combine?'null::integer':'pk.reported_card_count'} as "reportedCardCount"
      from ${printingsTable} p join ${packsTable} pk on pk.pid=p.pid and pk.locale=p.locale
      ${printingFilter}
      order by p.locale,p.id`;
    const variantsSql = `select p.cid::text,v.id::text as id,v.printing_id::text as "printingId",v.rarity_id::text as "rarityId",coalesce(src.artwork_id::text,'source:'||src.id::text) as "artworkId", src.id::text as "artworkSourceId",
      null::text as rarity,null::text as "displayCode",
      coalesce(src.display_ciid,src.official_ciid) as "sourceCiid"
      from ${variantsTable} v join ${printingsTable} p on p.id=v.printing_id
      join ${sourcesTable} src on src.id=v.artwork_source_id
      join catalog.rarities r on r.id=v.rarity_id
      where p.cid=any($1::integer[]) and v.is_active order by p.id,r.sort_order,src.id`;
    const sourcesSql = `select s.cid::text,s.id::text as id,s.locale,coalesce(s.display_ciid,s.official_ciid) as ciid,s.artwork_id::text as "groupId",s.image_ciid as "imageCiid",s.image_variant as "imageVariant",
      false as released
      from ${sourcesTable} s where s.cid=any($1::integer[]) order by s.id`;
    const localizationsSql = `select cid::text,locale,name${inventoryOnly ? '' : ',card_text as "text",pendulum_text as "pendulumText"'} from catalog.card_localizations where cid=any($1::integer[]) order by cid,locale`;
    const groupedRarities = rarityGroups ? `select distinct g.group_index,v.rarity_id
      from selected_variants v join selected_printings p on p.id=v.printing_id
      join unnest($1::integer[],$2::bigint[]) as g(cid,group_index) on g.cid=p.cid` : null;
    const raritiesSql = groupedRarities ? `select g.group_index as "batchIndex",r.id::text,r.display_code as "displayCode",r.sort_order as "sortOrder",
      coalesce(jsonb_object_agg(l.locale,l.label) filter(where l.label is not null),'{}') as labels,
      coalesce(jsonb_object_agg(l.locale,l.display_code) filter(where l.display_code is not null),'{}') as "displayCodes"
      from (${groupedRarities}) g join catalog.rarities r on r.id=g.rarity_id
      left join catalog.rarity_labels l on l.rarity_id=r.id and l.is_preferred
      group by g.group_index,r.id order by g.group_index,r.sort_order,r.id` : `select r.id::text,r.display_code as "displayCode",r.sort_order as "sortOrder",coalesce(jsonb_object_agg(l.locale,l.label) filter(where l.label is not null),'{}') as labels,coalesce(jsonb_object_agg(l.locale,l.display_code) filter(where l.display_code is not null),'{}') as "displayCodes" from catalog.rarities r left join catalog.rarity_labels l on l.rarity_id=r.id and l.is_preferred
      where r.id in (select v.rarity_id from ${raritySource}) group by r.id order by r.sort_order,r.id`;
    const queries = [
      [printingsSql, [ids]], [variantsSql, [ids]], [sourcesSql, [ids]],
      [localizationsSql, [ids]], [raritiesSql, [ids]],
    ];
    const results = [];
    if (combine) {
      // 레어도 목록에는 비활성 변형도 필요하므로 활성 조건은 상세 변형 조회에만 적용한다.
      // DB→API에서도 필드명을 반복 전송하지 않는다. API 객체는 아래에서 정확히 복원한다.
      const fields=[
        ['cid','id','pid','locale','number','numberStatus','packName','reportedCardCount'],
        ['cid','id','printingId','rarityId','artworkId','artworkSourceId','rarity','displayCode','sourceCiid'],
        ['cid','id','locale','ciid','groupId','imageCiid','imageVariant','released'],
        ['cid','locale','name',...(inventoryOnly?[]:['text','pendulumText'])],
        [...(rarityGroups?['batchIndex']:[]),'id','displayCode','sortOrder','labels','displayCodes'],
      ];
      const columns = queries.map(([sql], index) =>
        `(select coalesce(json_agg(json_build_array(${fields[index].map(key=>`detail."${key}"`).join(',')})),'[]'::json) from (${sql}) detail) as detail_${index}`);
      columns.push(`(select coalesce(json_agg(json_build_array(pid,locale,name,reported_card_count)),'[]'::json) from selected_packs) as detail_packs`);
      const {rows:[page]} = await timing('catalog_detail_sql',()=>queryable.query(`
        with selected_printings as materialized (
          select id,cid,pid,locale,number,number_status from catalog.card_printings where cid=any($1::integer[])
        ), selected_variants as materialized (
          select v.id,v.printing_id,v.rarity_id,v.artwork_source_id,v.is_active from selected_printings p join catalog.printing_variants v on p.id=v.printing_id
        ), selected_sources as materialized (
          select id,cid,locale,official_ciid,display_ciid,artwork_id,image_ciid,image_variant from catalog.artwork_sources where cid=any($1::integer[])
        ), selected_packs as materialized (
          select pk.pid,pk.locale,pk.name,pk.reported_card_count from catalog.packs pk
          join (select distinct pid,locale from selected_printings) keys using(pid,locale)
        )
        select ${columns.join(', ')}`, rarityGroups ? [ids,ids.map(cid=>rarityGroups.get(cid))] : [ids]));
      queries.forEach((_, index) => results.push(page[`detail_${index}`].map(row=>{
        if(!Array.isArray(row))return row;
        if(row.length!==fields[index].length)throw fail('CATALOG_INVALID_RESULT',503);
        return Object.fromEntries(fields[index].map((key,i)=>[key,row[i]]));
      })));
      if(Array.isArray(page.detail_packs)){
        const packs=new Map(page.detail_packs.map(([pid,locale,name,count])=>[pid+':'+locale,{name,count}]));
        for(const printing of results[0]){const pack=packs.get(printing.pid+':'+printing.locale);if(!pack)throw fail('CATALOG_INVALID_RESULT',503);printing.packName=pack.name;printing.reportedCardCount=pack.count;}
      }
    } else {
      for (const [sql, params] of queries) results.push((await queryable.query(sql, params)).rows);
    }
    return timing('catalog_shape',()=>{
    const [printings, variants, sourceRows, localizations, rarities] = results;
    // 같은 조회에서 받은 우선 라벨로 기존 SQL COALESCE 순서를 복원한다.
    const rarityById=new Map(rarities.map(row=>[row.id,row])),printingById=new Map(printings.map(row=>[row.id,row]));
    for(const variant of variants){
      const rarity=rarityById.get(variant.rarityId),native=printingById.get(variant.printingId)?.locale;
      variant.rarity=rarity?.labels?.[locale]??rarity?.labels?.[native]??rarity?.displayCode??'미확인';
      variant.displayCode=rarity?.displayCodes?.[locale]??rarity?.displayCodes?.[native]??rarity?.displayCode??null;
    }
    const releasedSources=new Set(variants.map(variant=>variant.artworkSourceId));
    for(const source of sourceRows)source.released=releasedSources.has(source.id);
    const grouped=new Map();for(const source of sourceRows){const id=source.groupId||'source:'+source.id;const key=source.cid+':'+id;
      if(!grouped.has(key))grouped.set(key,{cid:source.cid,id,locales:[],sources:[]});const art=grouped.get(key);art.sources.push(source);if(source.released&&!art.locales.includes(source.locale))art.locales.push(source.locale);}
    const artworks=[...grouped.values()];
    const byCid=rows=>{const map=new Map();for(const row of rows){if(!map.has(row.cid))map.set(row.cid,[]);map.get(row.cid).push(row);}return map;};
    const activeIds=inventoryOnly?null:new Set(variants.map(v=>v.printingId));
    const printed=byCid(inventoryOnly?printings:printings.filter(p=>activeIds.has(p.id)));
    const localized=byCid(localizations),varied=byCid(variants),illustrated=byCid(artworks);
    const groupedRarityRows=new Map();
    if(rarityGroups)for(const {batchIndex,...rarity} of rarities){
      if(!groupedRarityRows.has(batchIndex))groupedRarityRows.set(batchIndex,[]);
      groupedRarityRows.get(batchIndex).push(rarity);
    }
    return cards.map(selected=>({...selected,...(inventoryOnly?{inventoryOnly:true}:{}),localizations:localized.get(selected.cid)||[],rarities:rarityGroups?(groupedRarityRows.get(rarityGroups.get(selected.cid))||[]):rarities,
      printings:printed.get(selected.cid)||[],variants:varied.get(selected.cid)||[],artworks:illustrated.get(selected.cid)||[]}));
    });
  }

  async function catalogDetails(query, locale = 'ko') { return details(await catalog(query,locale),locale); }
  async function selectedCards(cids,locale,queryable=db.pool){
    const { rows } = await queryable.query(`
          select c.cid::text,coalesce(l.name,fallback.name) as name,c.card_type as type,
            c.atk,c.def,c.properties,c.lv,c.attribute,c.race,c.pendulum_scale as "pendulumScale",c.revision::text
          from catalog.cards c
          left join catalog.card_localizations l on l.cid=c.cid and l.locale=$2
          left join lateral (select name from catalog.card_localizations where cid=c.cid order by locale limit 1) fallback on true
          where c.cid=any($1::integer[]) order by c.cid`, [cids,locale]);
    return rows;
  }
  async function inventoryCardBatches({locale='ko',groups,wireFormat,...extra}, {cancelled=()=>false,timing=(_name,work)=>work()}={}) {
    if((wireFormat!==undefined && wireFormat!=='shared-rarities-v1') || !locales.includes(locale) || Object.keys(extra).length || !Array.isArray(groups) || groups.length<1 || groups.length>4)throw fail('INVALID_QUERY');
    const indexes=new Set(),cids=new Set();
    // 모든 입력을 확인한 뒤 조회한다. 묶음별 레어도·CID 정렬 계약은 기존 함수가 유지한다.
    for(const group of groups){
      if(!group || typeof group!=='object' || Array.isArray(group) || Object.keys(group).some(key=>!['index','cids'].includes(key))
        || !Number.isSafeInteger(group.index) || group.index<0 || indexes.has(group.index)
        || !Array.isArray(group.cids) || group.cids.length<1 || group.cids.length>25)throw fail('INVALID_QUERY');
      indexes.add(group.index);
      for(const cid of group.cids){
        if(!isCatalogCid(cid) || cids.has(cid))throw fail('INVALID_QUERY');
        cids.add(cid);
      }
    }
    if(cancelled())throw fail('REQUEST_CANCELLED',499);
    // 같은 최대100종을 두 번만 읽고, 묶음별 레어도 범위와 정렬은 그대로 나눈다.
    const rarityGroups=new Map(groups.flatMap(group=>group.cids.map(cid=>[cid,group.index])));
    const connection=db.pool.connect ? await timing('catalog_connect',()=>db.pool.connect()) : null;
    try{
      if(cancelled())throw fail('REQUEST_CANCELLED',499);
      const queryable=connection||db.pool;
      const selected=await timing('catalog_base',()=>selectedCards([...cids],locale,queryable));
      if(cancelled())throw fail('REQUEST_CANCELLED',499);
      const cards=await details(selected,locale,{combine:true,inventoryOnly:true,rarityGroups,queryable,timing});
      if(cancelled())throw fail('REQUEST_CANCELLED',499);
      const results=groups.map(group=>({index:group.index,cards:cards.filter(card=>rarityGroups.get(card.cid)===group.index)}));
      if(wireFormat)return {wireVersion:1,groups:results.map(({index,cards})=>({index,rarities:cards[0]?.rarities||[],cards:cards.map(({rarities,...card})=>card)}))};
      return {groups:results};
    }finally{connection?.release();}
  }
  async function registrationCards({ locale = 'ko', names, cids, includeDetails, inventoryOnly, ...extra }) {
    if (!locales.includes(locale) || Object.keys(extra).length || (names === undefined) === (cids === undefined)) throw fail('INVALID_QUERY');
    if (includeDetails !== undefined && (includeDetails !== true || cids === undefined)) throw fail('INVALID_QUERY');
    if (inventoryOnly !== undefined && (inventoryOnly !== true || includeDetails !== true)) throw fail('INVALID_QUERY');
    if (cids !== undefined) {
      if (!Array.isArray(cids) || cids.length < 1 || cids.length > (includeDetails ? 25 : 100) ||
        !cids.every(isCatalogCid)) throw fail('INVALID_QUERY');
      if (includeDetails) {
        const rows=await selectedCards(cids,locale);
        return { cards:await details(rows,locale,{combine:true,inventoryOnly:inventoryOnly===true}) };
      }
      const { rows } = await db.pool.query(`
        select cid::text, coalesce(max(name) filter(where locale=$2),(array_agg(name order by locale))[1]) as name,
          jsonb_agg(jsonb_build_object('locale',locale,'name',name)) as localizations
        from catalog.card_localizations where cid=any($1::integer[]) group by cid`, [cids,locale]);
      return { cards:rows };
    }
    if (!Array.isArray(names) || names.length < 1 || names.length > 25 ||
      !names.every(name => typeof name === 'string' && name.length <= 100 && name.trim())) throw fail('INVALID_QUERY');
    const normalized = [...new Set(names.map(name=>name.normalize('NFC').trim()))];
    const { rows } = await db.pool.query(`
      with resolved as (
        select name,min(cid) as cid from catalog.card_localizations
        where name=any($1::text[]) group by name having count(distinct cid)=1
      ), selected as (
        select cid,array_agg(name) as names from resolved group by cid
      )
      select c.cid::text,coalesce(l.name,fallback.name) as name,c.card_type as type,
        c.atk,c.def,c.properties,c.lv,c.attribute,c.race,c.pendulum_scale as "pendulumScale",c.revision::text,s.names
      from selected s join catalog.cards c using(cid)
      left join catalog.card_localizations l on l.cid=c.cid and l.locale=$2
      left join lateral (select name from catalog.card_localizations where cid=c.cid order by locale limit 1) fallback on l.name is null
      order by c.cid`, [normalized,locale]);
    const matches = rows.flatMap(({cid,names})=>names.map(name=>[name,cid]));
    const cards = await details(rows.map(({names,...card})=>card),locale);
    return { cards,matches };
  }
  const packDisplayName = "regexp_replace(btrim(p.name),'[[:space:]]+',' ','g')";
  const findPackSuggestions = createPackSuggestions(db.pool);
  async function findPacks(name) {
    if (typeof name !== 'string' || !name.trim() || name.length>160) throw fail('INVALID_QUERY');
    const normalized=name.normalize('NFC').replace(/[\u200B-\u200D\uFEFF]/g,'').replace(/\s+/gu,' ').trim();
    const { rows } = await db.pool.query(`
      select p.pid,p.locale,p.name,count(m.cid)::int as "totalCards"
      from catalog.packs p join catalog.pack_cards m using(pid,locale)
      left join catalog.card_localizations l on l.cid=m.cid and l.locale=m.locale
      where ${packDisplayName}=$1 and m.is_listed
        and p.pid ~ '^[a-zA-Z0-9-]{1,40}$'
      group by p.pid,p.locale,p.name,p.reported_card_count
      having ${confirmedPack}
      order by p.locale,p.pid limit 50`,[normalized]);
    return rows;
  }
  async function packCards(pid,locale,{offset=0,limit=20,summaryOnly=false}={}) {
    if (!/^[a-z0-9-]{1,40}$/i.test(pid||'') || !locales.includes(locale)
      || !Number.isSafeInteger(offset) || offset<0 || offset>5000 || !Number.isInteger(limit) || limit<1 || limit>20) throw fail('INVALID_QUERY');
    // 전체 수록 검증과 페이지 선택은 같은 SQL 스냅샷에서 수행한다.
    const { rows } = await db.pool.query(`
      with confirmed as (
        select p.name as "packName",p.reported_card_count as "reportedCardCount",count(*)::int as total
          ${summaryOnly ? ',array_agg(m.cid::text order by m.position) as cids' : ''}
        from catalog.pack_cards m join catalog.packs p using(pid,locale)
        left join catalog.card_localizations l on l.cid=m.cid and l.locale=m.locale
        where m.pid=$1 and m.locale=$2 and m.is_listed
        group by p.name,p.reported_card_count
        having ${confirmedPack}
      )
      ${summaryOnly ? 'select cids,"packName",total from confirmed' : `
        select confirmed.*,page.*
        from confirmed
        left join lateral (
          select m.cid::text,l.name,c.card_type as type,c.atk,c.def,c.properties,c.lv,c.attribute,c.race,c.pendulum_scale as "pendulumScale",
            coalesce((select jsonb_agg(jsonb_build_object('id',p.id::text,'uniqueNumber',p.number is not null
              and not exists(select from catalog.card_printings other where other.number=p.number and other.id<>p.id
                and exists(select from catalog.printing_variants av where av.printing_id=other.id and av.is_active)))
              order by p.id) from catalog.card_printings p where p.pid=$1 and p.locale=$2 and p.cid=m.cid
              and exists(select from catalog.printing_variants v where v.printing_id=p.id and v.is_active)),'[]') as "packPrintings",
            m.position
          from (
            select cid,position from catalog.pack_cards where pid=$1 and locale=$2 and is_listed
            order by position limit $3 offset $4
          ) m
          join catalog.cards c using(cid)
          join catalog.card_localizations l on l.cid=m.cid and l.locale=$2
        ) page on true
        order by page.position`}`,summaryOnly ? [pid,locale] : [pid,locale,limit,offset]);
    if (!rows.length) throw fail('PACK_UNAVAILABLE',404);
    if (summaryOnly) return rows[0];
    const total=rows[0].total;
    const page=rows[0].cid===null ? [] : rows.map(({total,...card})=>card);
    return { cards:await details(page,locale,{combine:true}),total };
  }
  async function card(cid, locale = 'ko', { timing = (_name,work)=>work() } = {}) {
    if (!isCatalogCid(cid) || !locales.includes(locale)) throw fail('INVALID_QUERY');
    const rows = await timing('catalog_base',()=>selectedCards([cid],locale));
    const cards = await details(rows,locale,{combine:true,singleCard:true,timing});
    if (!cards.length) throw fail('NOT_FOUND',404);
    return cards[0];
  }
  async function addLocation(uid, name, generation, isDeck = false) {
    if (typeof isDeck !== 'boolean') throw fail('INVALID_COMMAND');
    if (typeof name !== 'string' || !(name = name.normalize('NFC').trim()) || name.length > 80 || name.includes('\0')) throw fail('INVALID_LOCATION');
    return db.withUser(uid, async client => {
      await lockSubject(client, uid);
      const state = await requireRegistered(client, uid);
      checkGeneration(state.generation, generation);
      const { rows: [existing] } = await client.query(
        'select id,name,position,is_deck as "isDeck" from app.storage_locations where user_id=$1 and name=$2', [uid,name]);
      if (existing) return existing;
      const { rows: [head] } = await client.query(`
        insert into app.inventory_heads(user_id,state,revision,next_location_number) values ($1,'active',1,2)
        on conflict(user_id) do update set state='active',
          revision=app.inventory_heads.revision+1,
          next_location_number=app.inventory_heads.next_location_number+1
        returning next_location_number-1 as number`, [uid]);
      return (await client.query(`insert into app.storage_locations(user_id,name,position,location_number,is_deck)
        select $1,$2,coalesce(max(position),0)+1,$3,$4 from app.storage_locations where user_id=$1
        returning id,name,position,is_deck as "isDeck"`, [uid,name,head.number,isDeck])).rows[0];
    });
  }
  async function deleteLocation(uid, body) {
    const { requestId, locationId, generation, revision } = body;
    const version = /^(0|[1-9]\d{0,18})$/;
    if (!uuid(requestId) || !uuid(locationId) || typeof generation !== 'string' || !version.test(generation)
        || typeof revision !== 'string' || !version.test(revision)
        || Object.keys(body).length !== 4) throw fail('INVALID_COMMAND');
    const fingerprint = createHash('sha256')
      .update(JSON.stringify({ action: 'deleteLocation', locationId, generation, revision })).digest('hex');
    return db.withUser(uid, async client => {
      await lockSubject(client, uid);
      const state = await requireRegistered(client, uid);
      const { rows: [prior] } = await client.query(
        'select fingerprint,result from app.inventory_operations where user_id=$1 and request_id=$2', [uid,requestId]);
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw fail('IDEMPOTENCY_CONFLICT', 409);
        return { ...prior.result, replayed: true };
      }
      checkGeneration(state.generation, generation);
      if (state.revision !== revision) throw fail('INVENTORY_REVISION_CHANGED', 409);
      await client.query('delete from app.inventory_items where location_id=$1 and user_id=$2', [locationId,uid]);
      const removed = await client.query('delete from app.storage_locations where id=$1 and user_id=$2', [locationId,uid]);
      if (!removed.rowCount) throw fail('LOCATION_NOT_FOUND', 404);
      const { rows: [head] } = await client.query(
        'update app.inventory_heads set revision=revision+1 where user_id=$1 returning revision::text', [uid]);
      const result = { locationId, revision: head.revision };
      await client.query('insert into app.inventory_operations(user_id,request_id,fingerprint,result) values($1,$2,$3,$4)',
        [uid,requestId,fingerprint,result]);
      return result;
    });
  }
  async function editLocation(uid, action, body) {
    const { requestId, locationId, generation, revision } = body ?? {};
    const version = /^(0|[1-9]\d{0,18})$/;
    const rename = action === 'rename';
    const name = rename && typeof body?.name === 'string' ? body.name.normalize('NFC').trim() : '';
    const destinationId = rename ? null : body?.destinationId;
    const isDeck = body?.isDeck;
    if (isDeck !== undefined && (!rename || typeof isDeck !== 'boolean')) throw fail('INVALID_COMMAND');
    if ((!rename && action !== 'move' && action !== 'merge') || !uuid(requestId) || !uuid(locationId) || typeof generation !== 'string' || !version.test(generation)
        || typeof revision !== 'string' || !version.test(revision) || Object.keys(body).length !== (isDeck === undefined ? 5 : 6)
        || (!rename && !uuid(destinationId))) throw fail('INVALID_COMMAND');
    if (rename && (!name || name.length > 80 || name.includes('\0'))) throw fail('INVALID_LOCATION');
    const fingerprint = createHash('sha256')
      .update(JSON.stringify({ action, locationId, generation, revision, name, destinationId, isDeck })).digest('hex');
    return db.withUser(uid, async client => {
      await lockSubject(client, uid);
      const state = await requireRegistered(client, uid);
      const { rows: [prior] } = await client.query(
        'select fingerprint,result from app.inventory_operations where user_id=$1 and request_id=$2', [uid,requestId]);
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw fail('IDEMPOTENCY_CONFLICT', 409);
        return { ...prior.result, replayed: true };
      }
      checkGeneration(state.generation, generation);
      if (state.revision !== revision) throw fail('INVENTORY_REVISION_CHANGED', 409);
      const { rows: locations } = await client.query(
        'select id from app.storage_locations where user_id=$1 and id=any($2::uuid[])',
        [uid,rename ? [locationId] : [locationId,destinationId]]);
      if (!locations.some(location => location.id === locationId.toLowerCase())) throw fail('LOCATION_NOT_FOUND', 404);
      if (rename) {
        if ((await client.query('select 1 from app.storage_locations where user_id=$1 and name=$2 and id<>$3',
          [uid,name,locationId])).rowCount) throw fail('LOCATION_NAME_EXISTS', 409);
        await client.query('update app.storage_locations set name=$1,is_deck=coalesce($4,is_deck) where user_id=$2 and id=$3', [name,uid,locationId,isDeck]);
      } else {
        if (locationId.toLowerCase() === destinationId.toLowerCase()) throw fail('SAME_LOCATION');
        if (locations.length !== 2) throw fail('LOCATION_NOT_FOUND', 404);
        // 개별 이동과 같은 식별자로 합산한다. 합산할 대상이 없는 행은 기존 ID를 유지한다.
        await client.query(`
          with merged as (
            update app.inventory_items target set quantity=target.quantity+source.quantity
            from app.inventory_items source
            where target.user_id=$1 and source.user_id=$1 and source.location_id=$2 and target.location_id=$3
              and (target.import_key=source.import_key or
                (target.import_key is null and source.import_key is null and target.variant_id=source.variant_id))
            returning source.id
          ) delete from app.inventory_items where id in (select id from merged)`, [uid,locationId,destinationId]);
        await client.query('update app.inventory_items set location_id=$3 where user_id=$1 and location_id=$2',
          [uid,locationId,destinationId]);
        if (action === 'merge') {
          await client.query('delete from app.storage_locations where user_id=$1 and id=$2', [uid,locationId]);
        }
      }
      const { rows: [head] } = await client.query(
        'update app.inventory_heads set revision=revision+1 where user_id=$1 returning revision::text', [uid]);
      const result = { locationId, revision: head.revision };
      await client.query('insert into app.inventory_operations(user_id,request_id,fingerprint,result) values($1,$2,$3,$4)',
        [uid,requestId,fingerprint,result]);
      return result;
    });
  }
  function validateCommand(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some(k => !['requestId','action','variantId','itemId','locationId','quantity'].includes(k)) ||
      !uuid(body.requestId) || !['add','move','discard'].includes(body.action) ||
      !Number.isSafeInteger(body.quantity) || body.quantity < 1) throw fail('INVALID_COMMAND');
    if (body.action === 'add' ? !id(body.variantId) || !uuid(body.locationId) || body.itemId !== undefined
      : !uuid(body.itemId) || body.variantId !== undefined || (body.action === 'move' ? !uuid(body.locationId) : body.locationId !== undefined)) throw fail('INVALID_COMMAND');
    return { action: body.action, variantId: body.variantId, itemId: body.itemId, locationId: body.locationId, quantity: body.quantity };
  }
  async function addBatch(uid,body) {
    const { requestId,generation,rows }=body;
    if (!uuid(requestId) || typeof generation!=='string' || !/^(0|[1-9]\d{0,18})$/.test(generation)
      || !Array.isArray(rows) || rows.length<1 || rows.length>1000) throw fail('INVALID_COMMAND');
    const normalized=rows.map(row=>({
      variantId:row?.variantId,quantity:row?.quantity,
      location:typeof row?.location==='string'?row.location.normalize('NFC').trim():'',
    }));
    const fingerprint=createHash('sha256').update(JSON.stringify(['add-batch',generation,normalized])).digest('hex');
    return db.withUser(uid,async client=>{
      await lockSubject(client,uid);
      const prior=(await client.query('select fingerprint,result from app.inventory_operations where request_id=$1',[requestId])).rows[0];
      if (prior) {
        if (prior.fingerprint!==fingerprint) throw fail('IDEMPOTENCY_CONFLICT',409);
        return {...prior.result,replayed:true};
      }
      const state=await requireRegistered(client,uid);
      checkGeneration(state.generation,generation);
      const ids=[...new Set(normalized.map(row=>row.variantId).filter(id))];
      const variants=new Set((await client.query(
        'select id::text from catalog.printing_variants where id=any($1::bigint[]) and is_active',[ids])).rows.map(row=>row.id));
      const stored=(await client.query(`
        select i.variant_id::text as "variantId",s.name as location,i.quantity::text
        from app.inventory_items i join app.storage_locations s on s.id=i.location_id
        where i.user_id=$1 and i.import_key is null and i.variant_id=any($2::bigint[])
          and s.name=any($3::text[])`,[uid,ids,[...new Set(normalized.map(row=>row.location).filter(name=>!name.includes('\0')))]] )).rows;
      const keyOf=row=>JSON.stringify([row.variantId,row.location]);
      const quantities=new Map(stored.map(row=>[keyOf(row),BigInt(row.quantity)]));
      const additions=new Map();
      const operationResults=normalized.map((row,requestIndex)=>{
        const rejected=failReason=>({requestIndex,status:'fail',failReason,qty:0});
        if (!variants.has(row.variantId)) return rejected('invalid_no');
        if (!row.location || row.location.length>80 || row.location.includes('\0')) return rejected('no_loc');
        if (!Number.isSafeInteger(row.quantity) || row.quantity<1) return rejected('invalid_qty');
        const key=keyOf(row), total=(quantities.get(key)??0n)+BigInt(row.quantity);
        if (total>BigInt(Number.MAX_SAFE_INTEGER)) return rejected('invalid_qty');
        quantities.set(key,total);
        additions.set(key,{...row,quantity:(additions.get(key)?.quantity??0)+row.quantity});
        return {requestIndex,status:'success',qty:row.quantity};
      });
      const result={fromRevision:state.revision,revision:state.revision,locations:[],changed:[],operationResults};
      if (additions.size) {
        const updates=[...additions.values()], names=[...new Set(updates.map(row=>row.location))];
        const added=await ensureInventoryLocations(client,uid,names);
        result.locations=(await client.query('select id,name,position,is_deck as "isDeck" from app.storage_locations where user_id=$1 and name=any($2::text[]) order by position,id',[uid,names])).rows;
        const written=await client.query(`
          insert into app.inventory_items(user_id,variant_id,location_id,quantity)
          select $1,i."variantId",s.id,i.quantity
          from jsonb_to_recordset($2::jsonb) as i("variantId" bigint,location text,quantity bigint)
          join app.storage_locations s on s.user_id=$1 and s.name=i.location
          on conflict(user_id,variant_id,location_id) where variant_id is not null and import_key is null
          do update set quantity=app.inventory_items.quantity+excluded.quantity returning id`,[uid,JSON.stringify(updates)]);
        if(written.rowCount!==updates.length) throw fail('SERVICE_UNAVAILABLE',503);
        result.changed=await items(client,written.rows.map(row=>row.id));
        const head=await client.query(`
          update app.inventory_heads set revision=revision+1,next_location_number=next_location_number+$2
          where user_id=$1 returning revision::text`,[uid,added.length]);
        result.revision=head.rows[0].revision;
      }
      await client.query('insert into app.inventory_operations(user_id,request_id,fingerprint,result) values($1,$2,$3,$4)',[uid,requestId,fingerprint,result]);
      return result;
    });
  }
  async function command(uid, body, generation) {
    const input = validateCommand(body);
    const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    return db.withUser(uid, async client => {
      await lockSubject(client, uid);
      const state = await requireRegistered(client, uid);
      const prior = (await client.query('select fingerprint,result from app.inventory_operations where request_id=$1', [body.requestId])).rows[0];
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw fail('IDEMPOTENCY_CONFLICT', 409);
        return { ...prior.result, replayed: true };
      }
      checkGeneration(state.generation, generation);
      const touched = new Set();
      let source;
      if (input.action !== 'add') {
        source = (await client.query('select * from app.inventory_items where id=$1 for update', [input.itemId])).rows[0];
        if (!source) throw fail('NOT_FOUND', 404);
        if (BigInt(source.quantity) < BigInt(input.quantity)) throw fail('INSUFFICIENT_QUANTITY', 409);
        if (input.action === 'move' && source.location_id === input.locationId) throw fail('SAME_LOCATION');
        touched.add(source.id);
      }
      if (input.action !== 'discard') {
        const location = await client.query('select id from app.storage_locations where id=$1', [input.locationId]);
        if (!location.rowCount) throw fail('LOCATION_NOT_FOUND', 404);
        const variantId = input.action === 'add' ? input.variantId : source.variant_id;
        if (input.action === 'add') {
          const variant = await client.query('select id from catalog.printing_variants where id=$1 and is_active', [variantId]);
          if (!variant.rowCount) throw fail('VARIANT_UNAVAILABLE', 409);
        }
        const target = source?.import_key ? (await client.query(`
          insert into app.inventory_items(user_id,variant_id,location_id,quantity,unresolved_details,import_key,import_details)
          values($1,$2,$3,$4,$5,$6,$7) on conflict(user_id,location_id,import_key) where import_key is not null
          do update set quantity=app.inventory_items.quantity+excluded.quantity returning id`,
          [uid,variantId,input.locationId,input.quantity,source.unresolved_details,source.import_key,source.import_details])).rows[0]
          : variantId===null ? (await client.query(`insert into app.inventory_items(user_id,variant_id,location_id,quantity,unresolved_details)
          values($1,null,$2,$3,$4) returning id`,[uid,input.locationId,input.quantity,source.unresolved_details])).rows[0] : (await client.query(`insert into app.inventory_items(user_id,variant_id,location_id,quantity)
          values($1,$2,$3,$4) on conflict(user_id,variant_id,location_id) where variant_id is not null and import_key is null
          do update set quantity=app.inventory_items.quantity+excluded.quantity returning id`, [uid,variantId,input.locationId,input.quantity])).rows[0];
        touched.add(target.id);
      }
      if (source) {
        if (BigInt(source.quantity) === BigInt(input.quantity)) await client.query('delete from app.inventory_items where id=$1', [source.id]);
        else await client.query('update app.inventory_items set quantity=quantity-$2 where id=$1', [source.id,input.quantity]);
      }
      const { rows: [{ revision }] } = await client.query(`
        update app.inventory_heads set revision=revision+1 where user_id=$1 and state='active' returning revision::text`, [uid]);
      const changed = await items(client, [...touched]);
      const deleted = [...touched].filter(value => !changed.some(item => item.id === value));
      const result = { requestId: body.requestId, revision, changed, deleted, summary: await summary(client) };
      await client.query('insert into app.inventory_operations(user_id,request_id,fingerprint,result) values($1,$2,$3,$4)', [uid,body.requestId,fingerprint,result]);
      return result;
    });
  }
  async function submitInquiry(uid,body) {
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (Object.keys(body).length !== 1 || !message || message.length > 2000 || message.includes('\0')) throw fail('INVALID_COMMAND');
    return db.withUser(uid,async client=>{
      await client.query('select user_id from app.user_subjects where user_id=$1 for update',[uid]);
      const account = await requireRegistered(client,uid);
      const recent = await client.query(`select 1 from app.support_inquiries
        where user_id=$1 and created_at > now()-interval '30 seconds' limit 1`,[uid]);
      if (recent.rowCount) throw fail('INQUIRY_RATE_LIMIT',429);
      await client.query('insert into app.support_inquiries(user_id,nickname,message) values($1,$2,$3)',
        [uid,account.nickname || '닉네임 미설정',message]);
    });
  }

  async function staffInquiries(uid,action,input,verifyStaff) {
    return db.withUser(uid,async client=>{
      await client.query("select set_config('synapse.inquiry_staff','yes',true)");
      if (action === 'confirm') {
        if (!id(input.id) || Object.keys(input).length !== 1) throw fail('INVALID_COMMAND');
        const item = await client.query('select id from app.support_inquiries where id=$1 for update',[input.id]);
        if (!item.rowCount) throw fail('NOT_FOUND',404);
        await verifyStaff();
        await client.query('update app.support_inquiries set confirmed_at=now() where id=$1 and confirmed_at is null',[input.id]);
        return {};
      }
      if (action === 'status') {
        const result = await client.query('select exists(select from app.support_inquiries where confirmed_at is null) as pending');
        return result.rows[0];
      }
      const {before,filter} = input;
      if ((before !== null && !id(before)) || !['pending','all'].includes(filter)) throw fail('INVALID_QUERY');
      const {rows} = await client.query(`select id::text as id,nickname,message,created_at as "createdAt",confirmed_at as "confirmedAt"
        from app.support_inquiries where ($1::bigint is null or id < $1)
        ${filter === 'pending' ? 'and confirmed_at is null' : ''}
        order by support_inquiries.id desc limit 21`,[before]);
      return {items:rows.slice(0,20),more:rows.length>20};
    },{readOnly:action !== 'confirm'});
  }

  async function preferences(uid,patch){
    if(!patch||Object.keys(patch).some(k=>!['theme','isDetailMode','hideMembershipVerify','readNotices','onboarding'].includes(k))||('theme'in patch&&!['light','dark'].includes(patch.theme))||['isDetailMode','hideMembershipVerify'].some(k=>k in patch&&typeof patch[k]!=='boolean'))throw fail('INVALID_COMMAND');
    if ('readNotices' in patch && (!Array.isArray(patch.readNotices) || patch.readNotices.length > 8 || patch.readNotices.some(id => typeof id !== 'string' || !/^\d{4}\.\d{2}\.\d{2}T\d{2}:\d{2}$/.test(id)))) throw fail('INVALID_COMMAND');
    if ('onboarding' in patch && (!patch.onboarding || typeof patch.onboarding !== 'object' || Array.isArray(patch.onboarding) || Object.keys(patch.onboarding).some(page => !['home','add','move','discard','location','inventory','search','settings'].includes(page) || typeof patch.onboarding[page] !== 'boolean'))) throw fail('INVALID_COMMAND');
    return db.withUser(uid, async client => {
      await lockSubject(client, uid);
      await requireRegistered(client, uid);
      await client.query('insert into app.user_profiles(user_id) values($1) on conflict do nothing', [uid]);
      await client.query('insert into app.user_preferences(user_id) values($1) on conflict do nothing', [uid]);
      return (await client.query(`update app.user_preferences set theme=coalesce($1,theme),is_detail_mode=coalesce($2,is_detail_mode),hide_membership_verify=coalesce($3,hide_membership_verify),
      read_notices=ARRAY(select id from unnest(coalesce($4::text[],'{}'::text[]) || read_notices) with ordinality as marked(id,position) group by id order by min(position) limit 8),onboarding=onboarding || coalesce($5::jsonb,'{}'::jsonb)
      returning theme,is_detail_mode as "isDetailMode",hide_membership_verify as "hideMembershipVerify",read_notices as "readNotices",onboarding`,[patch.theme??null,patch.isDetailMode??null,patch.hideMembershipVerify??null,patch.readNotices??null,patch.onboarding?JSON.stringify(patch.onboarding):null])).rows[0];
    });
  }
  async function nickname(uid, value) {
    if (typeof value !== 'string' || !value.trim() || Array.from(value.trim()).length > 20) throw fail('INVALID_COMMAND');
    return db.withUser(uid, async client => {
      await lockSubject(client, uid);
      await requireRegistered(client, uid);
      const { rows: [profile] } = await client.query(`
        insert into app.user_profiles(user_id,nickname) values($1,$2)
        on conflict(user_id) do update set nickname=excluded.nickname returning nickname`, [uid,value.trim()]);
      return profile;
    });
  }
  return {submitInquiry,staffInquiries,prepareLoginRead,loginView, preferences,nickname,bootstrap, createDemo, search,catalog: catalogDetails, card, registrationCards,inventoryCardBatches, findPackSuggestions,findPacks,packCards,addLocation,deleteLocation,editLocation,command,addBatch,
    registrationStatus, membershipWriteGate, membershipStatus, completeRegistration, importStatus, inventoryGeneration, clearInventory, reserveImport, importInventory };
}
module.exports = { createRepository, fail, randomUUID };
