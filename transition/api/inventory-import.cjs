'use strict';
const { createHash } = require('node:crypto');
const { migrationFetchPublicMyCardData, validateImportData } = require('../../functions/services/migrationService.js');
const { sheetsIsValidSpreadsheetId } = require('../../functions/integrations/googleSheets.js');
const { digestImport } = require('../../functions/services/inventoryImportRequests.js');

const fail = (code, status) => Object.assign(Error(code), { status });
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const MAX_IMPORT_BYTES = 8 * 1024 * 1024;
const validSheetId = id => sheetsIsValidSpreadsheetId(id);

function importIdentity(uid, requestId, fingerprint) {
  if (typeof requestId !== 'string' || !/^[a-f0-9]{32}$/.test(requestId)
      || typeof fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(fingerprint)) {
    throw fail('IMPORT_REQUEST_INVALID', 400);
  }
  return { operationId: hash(['inventory-import-v1', uid, requestId]).slice(0, 32), fingerprint };
}

async function prepareImport(source, body, readSheet) {
  let parsed;
  let fileRows;
  const locationKinds = new Map();
  if (source === 'sheet') {
    if (!validSheetId(body.spreadsheetId)) throw fail('INVALID_IMPORT', 400);
    parsed = await readSheet(body.spreadsheetId);
    if (!body.fingerprint || body.fingerprint !== parsed.fingerprint) throw fail('SHEET_CHANGED', 409);
  } else {
    if (!Array.isArray(body.data) || !body.data.length || body.data.length > 50000) throw fail('INVALID_IMPORT', 400);
    const cards = [];
    for (const item of body.data) {
      if (item?.locationOnly !== undefined && (item.locationOnly !== true ||
          Object.keys(item).some(key => !['locationOnly','loc','isDeck'].includes(key)))) throw fail('INVALID_IMPORT',400);
      if (item?.locationOnly || item?.isDeck !== undefined) {
        const loc = typeof item.loc === 'string' && item.loc.trim();
        if (!loc || loc.length > 80 || loc.includes('\0') || typeof item.isDeck !== 'boolean' ||
            (locationKinds.has(loc) && locationKinds.get(loc) !== item.isDeck)) throw fail('INVALID_IMPORT',400);
        locationKinds.set(loc,item.isDeck);
      }
      if (!item?.locationOnly) cards.push(item);
    }
    parsed = cards.length ? validateImportData(cards, { catalogReferences:true })
      : {data:[],totalQty:0,skippedZeroCount:0,legacyQuantity:false};
    // 검증기가 생략한 수량 0행을 제외하고, 기본값으로 채우기 전의 원본 CIID를 확인한다.
    fileRows = parsed.skippedZeroCount ? cards.filter(item=>Number(item.qty)!==0) : cards;
  }
  const rows = parsed.data.map((item,index)=>{
    if ([item.name,item.no,item.rare,item.loc,item.illust].some(value => value.includes('\0'))) throw fail('INVALID_IMPORT', 400);
    // 기존 가져오기와 같은 일러스트 번호 정규화. 확인할 수 없는 문자열은 보존한다.
    const match = item.illust.match(/^(\d+)(?:st|nd|rd|th)?$/i);
    const illustration = item.illust === '기본' || item.illust === '0' ? '1'
      : match && Number(match[1]) > 0 ? String(Number(match[1])) : item.illust;
    const rawCiid = item.catalogRef && String(fileRows?.[index]?.illust ?? '').trim();
    return { name:item.name, number:item.no, rarity:item.rare, illustration, location:item.loc,
      qty:item.qty, catalogRef:item.catalogRef,
      ...(rawCiid && /^[1-9]\d{0,9}$/.test(rawCiid) ? { originalCiid:rawCiid } : {}) };
  });
  return { ...parsed, rows, locationKinds };
}

async function resolveImportVariants(client, rows) {
  const keys = new Map();
  const keyFor = ({name,number,rarity,illustration,catalogRef,originalCiid}) =>
    JSON.stringify([name,number,rarity,illustration,catalogRef??null,originalCiid??null]);
  for (const row of rows) {
    if (row.catalogRef==='v1:unmatched') continue;
    const key = keyFor(row);
    if (keys.has(key)) continue;
    const [,variant_id,cid,printing_id,artwork_source_id,rarity_id] = row.catalogRef?.split(':') ?? [];
    keys.set(key,{ordinal:keys.size,name:row.name,number:row.number,rarity:row.rarity,illustration:row.illustration,
      variant_id,cid,printing_id,artwork_source_id,rarity_id,original_ciid:row.originalCiid});
  }
  if (!keys.size) return rows.map(()=>null);
  const { rows: matches } = await client.query(`
    with input as materialized (
      select * from jsonb_to_recordset($1::jsonb) as i(ordinal integer,name text,number text,rarity text,illustration text,
        variant_id bigint,cid text,printing_id text,artwork_source_id text,rarity_id text,original_ciid text)
    ), candidates as (
      select i.ordinal,v.id from input i
      join catalog.card_printings p on p.number=i.number
      join catalog.printing_variants v on v.printing_id=p.id and v.is_active
      join catalog.rarities r on r.id=v.rarity_id
      join catalog.artwork_sources a on a.id=v.artwork_source_id and coalesce(a.display_ciid,a.official_ciid)::text=i.illustration
      where i.variant_id is null and exists (select 1 from catalog.card_localizations l where l.cid=p.cid and l.name=i.name)
        and (r.display_code=i.rarity or exists (
          select 1 from catalog.rarity_labels l where l.rarity_id=r.id and (l.label=i.rarity or l.display_code=i.rarity)))
      union all
      select i.ordinal,v.id from input i
      join catalog.printing_variants v on v.id=i.variant_id and v.printing_id::text=i.printing_id and v.rarity_id::text=i.rarity_id
      join catalog.card_printings p on p.id=v.printing_id and p.cid::text=i.cid and coalesce(p.number,'번호 없음')=i.number
      join catalog.artwork_sources a on a.id=i.artwork_source_id::bigint and a.cid=p.cid
      where (a.id=v.artwork_source_id and (coalesce(a.display_ciid,a.official_ciid)::text=i.illustration
          or (a.official_ciid>0 and a.official_ciid::text=i.illustration)))
        -- 구형 v1에는 교체 전 지역 소스의 공식 CIID가 기록됐다. 같은 판본의 명시된 교체만 허용한다.
        or (v.is_manual and a.id=v.replaced_source_id and a.locale=p.locale
          and a.official_ciid::text=i.original_ciid)
    ) select ordinal,min(id)::text as "variantId" from candidates group by ordinal having count(distinct id)=1`, [JSON.stringify([...keys.values()])]);
  const variants = new Map(matches.map(row=>[row.ordinal,row.variantId]));
  return rows.map(row=>variants.get(keys.get(keyFor(row))?.ordinal)??null);
}

async function ensureInventoryLocations(client,uid,locationNames,locationKinds = new Map()) {
  await client.query(`
    insert into app.inventory_heads(user_id,state) values($1,'active')
    on conflict(user_id) do update set state='active'`, [uid]);
  const added = await client.query(`
    with names as (
      select e.name,e.is_deck,e.ordinality
      from unnest($2::text[], $3::boolean[]) with ordinality as e(name,is_deck,ordinality)
      where not exists (select 1 from app.storage_locations s where s.user_id=$1 and s.name=e.name)
    ), numbered as (select name,is_deck,row_number() over(order by ordinality) as n from names)
    insert into app.storage_locations(user_id,name,position,location_number,is_deck)
    select $1,n.name,
      (select coalesce(max(position),0) from app.storage_locations where user_id=$1)+n.n,
      h.next_location_number+n.n-1,n.is_deck
    from numbered n join app.inventory_heads h on h.user_id=$1
    returning id,name,position,is_deck as "isDeck"`, [uid,locationNames,locationNames.map(name=>locationKinds.get(name) ?? false)]);
  return added.rows;
}

async function storeImportRows(client, uid, parsed, fromRevision, readItems) {
  if (parsed.rows.length) {
    const { rows: [{ quantity }] } = await client.query(
      'select coalesce(sum(quantity),0)::text as quantity from app.inventory_items where user_id=$1', [uid]);
    if (BigInt(quantity) + BigInt(parsed.totalQty) > BigInt(Number.MAX_SAFE_INTEGER)) throw fail('QUANTITY_LIMIT', 409);
  }
  const variants = await resolveImportVariants(client,parsed.rows);
  const groups = new Map();
  for (const [index,row] of parsed.rows.entries()) {
    const variantId = variants[index];
    const key = variantId ? hash(['inventory-import-row-v2','variant',variantId])
      : hash(['inventory-import-row-v2','original',row.name,row.number,row.rarity,row.illustration]);
    const bucket = JSON.stringify([key,row.location]);
    if (!groups.has(bucket)) groups.set(bucket,{...row,key,variantId,qty:0,
      legacyKey:hash([row.number,row.rarity,row.illustration])});
    groups.get(bucket).qty += row.qty;
  }
  const names = new Set(parsed.rows.map(row=>row.location));
  for (const name of parsed.locationKinds.keys()) names.add(name);
  const added = await ensureInventoryLocations(client,uid,[...names],parsed.locationKinds);

  const rows = [...groups.values()];
  const saved = rows.length ? (await client.query(`
    with located as (
      select i.*,s.id as location_id,
        jsonb_build_object('name',i.name,'number',i.number,'rarity',i.rarity,'illustration',i.illustration) as original
      from jsonb_to_recordset($2::jsonb) as i(key text,name text,number text,rarity text,illustration text,location text,qty bigint,"variantId" bigint,"legacyKey" text)
      join app.storage_locations s on s.user_id=$1 and s.name=i.location
    ), input as materialized (
      select i.*,case when current.id is null and legacy.id is not null then i."legacyKey" else i.key end as write_key
      from located i
      left join app.inventory_items current on current.user_id=$1 and current.location_id=i.location_id and current.import_key=i.key
      left join app.inventory_items legacy on legacy.user_id=$1 and legacy.location_id=i.location_id and legacy.import_key=i."legacyKey"
        and legacy.variant_id is not distinct from i."variantId"
        and (i."variantId" is not null or legacy.unresolved_details @> i.original)
    ), written as (
      insert into app.inventory_items(user_id,location_id,variant_id,quantity,unresolved_details,import_key,import_details)
      select $1,location_id,"variantId",qty,
        case when "variantId" is null then original end,write_key,case when "variantId" is not null then original end
      from input
      on conflict(user_id,location_id,import_key) where import_key is not null
      do update set quantity=app.inventory_items.quantity+excluded.quantity
      returning id,location_id,import_key
    )
    select w.id,i.key,i.location
    from written w join input i on i.location_id=w.location_id and i.write_key=w.import_key`, [uid,JSON.stringify(rows)])).rows : [];
  if (saved.length !== rows.length) throw fail('IMPORT_RETRY_UNAVAILABLE', 503);
  const { rows:[{ revision }] } = await client.query(`
    update app.inventory_heads set revision=revision+1,next_location_number=next_location_number+$2
    where user_id=$1 returning revision::text`, [uid,added.length]);

  const byKey = new Map(saved.map(row => [JSON.stringify([row.key,row.location]),row.id]));
  const written = saved.length ? await readItems(client,saved.map(row=>row.id)) : [];
  const byId = new Map(written.map(item=>[item.id,item]));
  const items = [], importedItems = [];
  for (const row of rows) {
    const current = byId.get(byKey.get(JSON.stringify([row.key,row.location])));
    if (!current) throw fail('IMPORT_RETRY_UNAVAILABLE',503);
    const item = { cardNo:row.number, name:row.name, cid:current.cid, rarity:row.rarity,
      loc:row.location, illustration:row.illustration, qty:row.qty,
      ...(current.rarityId!=null && { rarityId:current.rarityId, rarityLabel:current.rarity }) };
    importedItems.push(item);
    items.push(current);
  }
  const kinds = new Set(importedItems.map(item => item.cid ? 'cid:'+item.cid : 'name:'+item.name));
  return { success:true, importedCount:parsed.data.length, importedCardCount:kinds.size, importedQty:parsed.totalQty,
    importedItems, skippedZeroCount:parsed.skippedZeroCount, legacyQuantity:parsed.legacyQuantity,
    inventoryDelta:{version:2,fromRevision,revision,locations:added,items} };
}

function importResultView(result, { delta = false, fullDelta = false, applied = false } = {}) {
  if (!result?.inventoryDelta) return result;
  const { inventoryDelta, ...summary } = result;
  if (delta) {
    if (!applied) return summary;
    if (fullDelta || inventoryDelta.version!==2) return result;
    const { fromRevision,revision,locations,items } = inventoryDelta;
    return {...summary,inventoryDelta:{fromRevision,revision,locations,items:items.map((item,index)=>{
      const {id,locationId,quantity,printingId,variantId}=item;
      const name=item.importDetails?.name;
      return {id,locationId,quantity,printingId,variantId,
        ...(name!=null && name!==summary.importedItems[index].name && {name})};
    })}};
  }
  const updatedItems = summary.importedItems.map((item,index)=>({
    ...item, qty:Number(inventoryDelta.items[index].quantity), isDeleted:false,
  }));
  return { ...summary, updatedItems };
}

module.exports = { MAX_IMPORT_BYTES, validSheetId, importIdentity, digestImport, prepareImport, storeImportRows, ensureInventoryLocations,
  importResultView, readPublicSheet:migrationFetchPublicMyCardData };
