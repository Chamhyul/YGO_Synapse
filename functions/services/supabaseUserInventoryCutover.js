'use strict';

const {createHash} = require('node:crypto');
const {normalizeIllustrationId} = require('./inventoryMigrationService');
const {checkProfileKey} = require('./userProfileWriterAdapters');
const {checkInventoryKey} = require('./userInventoryWriterAdapters');

const fail = code => Object.assign(new Error(code), {code});
const invalid = () => fail('USER_INVENTORY_CUTOVER_INVALID_SOURCE');
const text = value => typeof value === 'string' && !value.includes('\0');
const plain = value => value && typeof value === 'object' && [Object.prototype,null].includes(Object.getPrototypeOf(value));
const tables = ['user_subjects','user_profiles','user_preferences','user_consents','inventory_heads','storage_locations','inventory_items'];
function timestamp(value) {
  if (value == null) return null;
  const date = typeof value?.toDate === 'function' ? value.toDate()
    : value instanceof Date ? value
    : Number.isSafeInteger(value) || typeof value === 'string' && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value) ? new Date(value) : null;
  if (!date || !Number.isFinite(date.getTime())) throw invalid();
  return date.toISOString();
}
function profileOf(value) {
  if (!plain(value) || value.registration != null && !plain(value.registration)
      || value.settings != null && !plain(value.settings)) throw invalid();
  const nickname = value.Nickname == null || value.Nickname === '' ? null : value.Nickname;
  const completed = value.registration?.completed ?? false;
  if (nickname !== null && (!text(nickname) || [...nickname].length > 20) || typeof completed !== 'boolean') throw invalid();
  const consent = value.registration?.consent;
  if (consent != null && !plain(consent)) throw invalid();
  const consents = [];
  for (const type of ['terms','privacy']) if (consent?.[type] != null) {
    if (!text(consent[type]) || !consent[type]) throw invalid();
    consents.push([type,consent[type],timestamp(consent.acceptedAt)]);
  }
  const {theme,isDetailMode,hideMembershipVerify,readNotices,onboarding} = value.settings || {};
  if (theme != null && !['light','dark'].includes(theme)
      || [isDetailMode,hideMembershipVerify].some(v=>v != null && typeof v !== 'boolean')
      || readNotices != null && (!Array.isArray(readNotices) || readNotices.length > 8 || !Array.from(readNotices).every(text))
      || onboarding != null && (!plain(onboarding) || Object.keys(onboarding).some(k=>!['home','add','move','discard','location','inventory','search','settings'].includes(k)))) throw invalid();
  const preferences = [theme,isDetailMode,hideMembershipVerify,readNotices,onboarding].some(v=>v != null)
    ? [theme ?? 'light',isDetailMode ?? false,hideMembershipVerify ?? true,readNotices ?? [],onboarding ?? {}] : null;
  return {profile:[nickname,timestamp(value.createdAt),completed],consents,preferences};
}
function inventoryOf(entry) {
  const {revision,generation,active,inventory,locationState} = entry;
  if (!Number.isSafeInteger(revision) || revision < 1 || !Number.isSafeInteger(generation) || generation < 0
      || generation > revision || typeof active !== 'boolean' || !active && generation === 0
      || !Number.isSafeInteger(locationState?.nextLocationId) || locationState.nextLocationId < 1) throw invalid();
  const head = [active ? 'active' : 'deleted',revision,generation,locationState.nextLocationId];
  const locations = [], names = new Set();
  if (active) for (const [key,name] of Object.entries(locationState.locationNames)) {
    const number = Number(key.slice(1));
    if (!/^l[1-9]\d*$/.test(key) || !Number.isSafeInteger(number) || number >= head[3] || !text(name) || names.has(name)) throw invalid();
    names.add(name);
    locations.push({number,name});
  }
  locations.sort((a,b)=>a.number-b.number);
  const rows = new Map();
  let quantity = 0;
  for (const [number,card] of Object.entries(inventory.cards || {})) {
    if (!active || !text(number) || !plain(card) || !Array.isArray(card.items)) throw invalid();
    const cid = card.cid == null || card.cid === '' ? null : String(card.cid);
    if (cid !== null && (!/^\d+$/.test(cid) || !Number.isSafeInteger(Number(cid)))) throw invalid();
    const name = card.name || '미확인 카드';
    if (!text(name)) throw invalid();
    for (const item of card.items) {
      if (!plain(item) || !Number.isSafeInteger(item.qty) || item.qty < 1) throw invalid();
      const location = item.loc ?? '', rarity = item.rarity || item.proc || '', illustration = normalizeIllustrationId(item.illustration ?? item.another);
      if (!text(location) || !text(rarity) || !text(illustration)) throw invalid();
      if (!names.has(location)) {
        // 번호가 아직 없는 구형 Storage 위치만 새 번호를 받는다.
        if (head[3] >= Number.MAX_SAFE_INTEGER) throw invalid();
        locations.push({number:head[3]++,name:location});
        names.add(location);
      }
      const key = createHash('sha256').update(JSON.stringify([number,rarity,illustration])).digest('hex');
      const at = JSON.stringify([key,location]);
      if (!rows.has(at)) rows.set(at,{key,number,name,rarity,illustration,cid,location,qty:0});
      rows.get(at).qty += item.qty;
      quantity += item.qty;
      if (!Number.isSafeInteger(quantity)) throw invalid();
    }
  }
  if (active && inventory.amount != null && inventory.amount !== quantity) throw invalid();
  return {head,locations,items:[...rows.values()],quantity};
}
async function writeInventory(client,uid,data) {
  await client.query('insert into app.inventory_heads(user_id,state,revision,generation,next_location_number) values($1,$2,$3,$4,$5)',[uid,...data.head]);
  const locations = await client.query(`insert into app.storage_locations(user_id,location_number,name,position)
    select $1,source.number,source.name,row_number() over(order by source.number)
    from jsonb_to_recordset($2::jsonb) source(number bigint,name text)`,[uid,JSON.stringify(data.locations)]);
  if (locations.rowCount !== data.locations.length) throw fail('USER_INVENTORY_CUTOVER_TARGET_MISMATCH');
  const {rows:[result]} = await client.query(`
    with input as (
      select source.*,s.id as location_id
      from jsonb_to_recordset($2::jsonb) source(key text,number text,name text,rarity text,illustration text,cid text,location text,qty bigint)
      join app.storage_locations s on s.user_id=$1 and s.name=source.location
    ), choices as (
      select i.key,min(v.id) as variant_id
      from (select distinct key,number,name,rarity,illustration,cid from input) i
      join catalog.card_printings p on p.number=i.number
      join catalog.printing_variants v on v.printing_id=p.id
      join catalog.rarities r on r.id=v.rarity_id
      join catalog.artwork_sources a on a.id=v.artwork_source_id and a.official_ciid::text=i.illustration
      where (i.cid=p.cid::text or i.cid is null and exists(select 1 from catalog.card_localizations l where l.cid=p.cid and l.name=i.name))
        and (r.display_code=i.rarity or exists(select 1 from catalog.rarity_labels l
          where l.rarity_id=r.id and (l.label=i.rarity or l.display_code=i.rarity)))
      group by i.key having count(distinct v.id)=1
    ), proposed as (
      select i.*,c.variant_id,count(*) over(partition by location_id,c.variant_id) as matches,
        jsonb_strip_nulls(jsonb_build_object('number',i.number,'name',i.name,'rarity',i.rarity,'illustration',i.illustration,'cid',i.cid)) as original
      from input i left join choices c on c.key=i.key
    ), resolved as (
      select *,case when matches=1 then variant_id end as confirmed from proposed
    ), written as (
      insert into app.inventory_items(user_id,location_id,variant_id,quantity,unresolved_details,import_key,import_details)
      select $1,location_id,confirmed,qty,case when confirmed is null then original end,key,case when confirmed is not null then original end
      from resolved returning quantity,variant_id
    )
    select count(*)::int as items,count(*) filter(where variant_id is null)::int as unresolved,
      coalesce(sum(quantity),0)::text as quantity from written`,[uid,JSON.stringify(data.items)]);
  if (result.items !== data.items.length || result.quantity !== String(data.quantity)) throw fail('USER_INVENTORY_CUTOVER_TARGET_MISMATCH');
  return result.unresolved;
}
async function inheritUserInventory({binding,backend,epoch,pool,apply=false,writersDrained=false}) {
  const {transition,accountSources,adminRequests} = binding;
  const runId = transition.runId;
  if (!['legacy','rtdb'].includes(backend) || !/^[a-f0-9]{32}$/.test(runId || '')
      || !Number.isSafeInteger(epoch) || epoch < 1 || apply && (!writersDrained || !pool)) throw fail('USER_INVENTORY_CUTOVER_INVALID');
  const prior = async client => {
    const {rows:[row]} = await client.query('select run_id,backend,epoch,report from app.user_inventory_cutover');
    if (!row) return null;
    if (row.run_id !== runId || row.backend !== backend || Number(row.epoch) !== epoch) throw fail('USER_INVENTORY_CUTOVER_SOURCE_MISMATCH');
    return {...row.report,status:'already_applied'};
  };
  if (apply) {
    const {rows:[role]} = await pool.query(`select pg_has_role(current_user,'synapse_user_inventory_importer','USAGE')
      and not rolsuper and not rolbypassrls as allowed from pg_roles where rolname=current_user`);
    if (role?.allowed !== true) throw fail('USER_INVENTORY_CUTOVER_DATABASE_ROLE_INVALID');
    const existing = await prior(pool);
    if (existing) return existing;
  }
  const {check} = await transition.cutoverCheckpoint({backend,epoch},{requireDrained:apply,kind:'ACCOUNT'});
  await adminRequests.auditLegacyLocks();
  const report = {status:'preview',subjects:0,profiles:0,profilelessMembers:0,active:0,empty:0,deleted:0,locations:0,items:0,quantity:'0'};
  if (apply) report.unresolved = 0;
  const profiles = new Set(), subjects = new Set(), seen = new Set();
  const client = apply ? await pool.connect() : null;
  try {
    if (client) {
      await client.query('begin');
      await client.query("set local lock_timeout = '5s'");
      await client.query("select pg_advisory_xact_lock(hashtextextended('app.user_inventory_cutover',0))");
      const previous = await prior(client);
      if (previous) { await client.query('rollback'); return previous; }
      // 업무 쓰기는 원본과 대상 모두 운영 절차에서 중단한다. 이 잠금은 승계 작업끼리 직렬화한다.
      const {rows:[target]} = await client.query('select '+tables.map(t=>'exists(select 1 from app.'+t+')').join(' or ')+' as occupied');
      if (target.occupied) throw fail('USER_INVENTORY_CUTOVER_TARGET_NOT_EMPTY');
    }
    let cursor = null, total = 0n;
    do {
      const page = await accountSources[backend].page(cursor);
      for await (const entry of page.entries) {
        if (!entry.exists || seen.has(entry.key)) continue;
        seen.add(entry.key);
        const profile = entry.key.startsWith('fs/users/');
        const uid = profile ? checkProfileKey(entry.key) : checkInventoryKey(entry.key);
        if (!subjects.has(uid)) {
          if (client) await client.query('insert into app.user_subjects(user_id) values($1)',[uid]);
          subjects.add(uid);
        }
        if (profile) {
          const data = profileOf(entry.value);
          profiles.add(uid);
          if (client) {
            await client.query('insert into app.user_profiles(user_id,nickname,created_at,registration_completed) values($1,$2,$3,$4)',[uid,...data.profile]);
            if (data.preferences) await client.query(`insert into app.user_preferences
              (user_id,theme,is_detail_mode,hide_membership_verify,read_notices,onboarding) values($1,$2,$3,$4,$5,$6)`,[uid,...data.preferences]);
            for (const consent of data.consents) await client.query(`insert into app.user_consents
              (user_id,document_type,document_version,accepted_at) values($1,$2,$3,$4)`,[uid,...consent]);
          }
        } else {
          const data = inventoryOf(entry);
          report[entry.active ? 'active' : 'deleted']++;
          if (entry.active && data.items.length===0) report.empty++;
          if (entry.active && !profiles.has(uid)) report.profilelessMembers++;
          report.locations += data.locations.length;
          report.items += data.items.length;
          total += BigInt(data.quantity);
          if (client) report.unresolved += await writeInventory(client,uid,data);
        }
      }
      cursor = page.cursor;
    } while (cursor);
    report.subjects = subjects.size;
    report.profiles = profiles.size;
    report.quantity = String(total);
    await adminRequests.auditLegacyLocks();
    await check();
    if (!client) return report;
    const {rows:[verified]} = await client.query(`select
      (select count(*)::int from app.user_subjects) as subjects,
      (select count(*)::int from app.user_profiles) as profiles,
      (select count(*)::int from app.inventory_heads where state='active') as active,
      (select count(*)::int from app.inventory_heads where state='deleted') as deleted,
      (select count(*)::int from app.storage_locations) as locations,
      (select count(*)::int from app.inventory_items) as items,
      (select coalesce(sum(quantity),0)::text from app.inventory_items) as quantity`);
    if (Object.entries(verified).some(([k,v])=>report[k]!==v)) throw fail('USER_INVENTORY_CUTOVER_TARGET_MISMATCH');
    await client.query('insert into app.user_inventory_cutover(run_id,backend,epoch,report) values($1,$2,$3,$4)',[runId,backend,epoch,report]);
    await client.query('commit');
    return {...report,status:'applied'};
  } catch (error) {
    if (client) await client.query('rollback').catch(()=>{});
    throw error;
  } finally {client?.release();}
}
module.exports = {inheritUserInventory};
