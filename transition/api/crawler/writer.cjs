'use strict';
const {clean}=require('./parser.cjs');
const {pendingReleases}=require('./release.cjs');
const {correctPrintingNumber}=require('./number-corrections.cjs');
// 공식 목록의 누락 여부는 수집기가 관리하는 양수 원천의 인쇄에만 적용한다.
const managedVariantSql=`p.cid>0 and not v.is_manual and exists(
 select from catalog.artwork_sources s where s.id=v.artwork_source_id and s.official_ciid>0)`;
function corrected(snapshot,corrections){
 const value=structuredClone({...snapshot,files:undefined});
 for(const page of value.pages)for(const row of [...page.rows,...(page.pendingRows||[])]){
  row.number=correctPrintingNumber({cid:snapshot.cid,locale:page.locale,pid:row.pid,number:row.number});
 }
 const numberMatches=(row,t)=>row.number===(t.number??null)||row.number===correctPrintingNumber({cid:snapshot.cid,locale:t.locale,pid:t.pid,number:t.number??null});
 const commonFields=new Set(['card_type','properties','lv','attribute','race','atk','def','pendulum_scale']);
 for(const c of corrections.filter(c=>Number(c.target.cid)===snapshot.cid)){
  const t=c.target;
  if(c.operation==='set_field'){
   if(commonFields.has(t.field))for(const page of value.pages)page.common[t.field]=c.value;
   else if(['name','text','text_pen'].includes(t.field)){const page=value.pages.find(p=>p.locale===t.locale);if(page)page.localized[t.field]=c.value;}
   else if(t.field==='number')for(const page of value.pages.filter(p=>p.locale===t.locale))for(const row of [...page.rows,...(page.pendingRows||[])].filter(r=>r.pid===t.pid&&numberMatches(r,t))){row.number=c.value==null?null:clean(c.value).toUpperCase();row.numberStatus=row.number?'known':row.status==='awaiting_release'?'unverified':'not_assigned';}
   else throw Error('UNSUPPORTED_CORRECTION_FIELD');
  }
  if(c.operation==='hide_variant')for(const page of value.pages)for(const field of ['rows','pendingRows'])if(page[field])page[field]=page[field].filter(r=>!(r.locale===t.locale&&r.pid===t.pid&&numberMatches(r,t)&&(!t.rarityLabel||r.rarityLabel===t.rarityLabel)&&(!t.ciid||r.ciid===t.ciid)));
  if(c.operation==='add_variant'){
   const page=value.pages.find(p=>p.locale===t.locale);if(!page)continue;
   const reference=page.rows.find(r=>r.pid===t.pid&&numberMatches(r,t));
   if(!reference)throw Error('CORRECTION_PRINTING_NOT_FOUND');
   page.rows.push({...reference,...c.value,cid:snapshot.cid,locale:t.locale,pid:t.pid,number:reference.number});
  }
 }
 return value;
}
async function writeSnapshot(pool,snapshot,{verify=false}={}){
 const client=await pool.connect();try{
  await client.query('begin');await client.query('select pg_advisory_xact_lock($1)',[snapshot.cid]);
  const corrections=(await client.query("select target,operation,value from catalog.catalog_corrections where enabled and target->>'cid'=$1 order by id",[String(snapshot.cid)])).rows;
  const value=corrected(snapshot,corrections),priority=['en','ja','ko','ae','cn','de','fr','it','es','pt'];
  const best=[...value.pages].sort((a,b)=>priority.indexOf(a.locale)-priority.indexOf(b.locale))[0],common=best.common;
  const existingLocales=(await client.query('select locale from catalog.card_localizations where cid=$1',[value.cid])).rows;
  const updateCommon=existingLocales.every(p=>priority.indexOf(p.locale)>=priority.indexOf(best.locale));
  const cardWrite=await client.query(`insert into catalog.cards as c(cid,card_type,properties,lv,attribute,race,atk,def,pendulum_scale)
   values($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict(cid) do update
   set (card_type,properties,lv,attribute,race,atk,def,pendulum_scale) =
     (excluded.card_type,excluded.properties,excluded.lv,excluded.attribute,excluded.race,excluded.atk,excluded.def,excluded.pendulum_scale),
     updated_at=now(),revision=c.revision+1
   where $10 and (c.card_type,c.properties,c.lv,c.attribute,c.race,c.atk,c.def,c.pendulum_scale) is distinct from
     (excluded.card_type,excluded.properties,excluded.lv,excluded.attribute,excluded.race,excluded.atk,excluded.def,excluded.pendulum_scale)`,
   [value.cid,common.card_type,common.properties??null,common.lv??null,common.attribute??null,common.race??null,common.atk??null,common.def??null,common.pendulum_scale??null,updateCommon]);
  let relatedChange=false;
  async function write(sql,params){
   const result=await client.query(sql,params);
   relatedChange ||= result.rowCount>0;
   return result;
  }
  const sourceIds=new Map();
  for(const page of value.pages)for(const ciid of new Set([...(page.localized.ciid||[]),...page.rows.map(r=>r.ciid)].filter(n=>Number.isInteger(n)&&n>0))){
   const params=[value.cid,page.locale,ciid];
   const lookup='select id from catalog.artwork_sources where cid=$1 and locale=$2 and official_ciid=$3';
   // 기존 출처의 ID와 수동 이미지 연결을 그대로 사용한다.
   const result=await client.query(`with existing as (${lookup}), inserted as (
     insert into catalog.artwork_sources(cid,locale,official_ciid)
     select $1,$2,$3 where not exists(select from existing)
     on conflict(cid,locale,official_ciid) do nothing returning id
    ) select id,false as inserted from existing union all select id,true from inserted`,params);
   // 다른 트랜잭션이 먼저 삽입했다면 새 문장의 스냅샷에서 ID를 읽는다.
   const source=result.rows[0]||(await client.query(lookup,params)).rows[0];
   relatedChange ||= source.inserted===true;
   sourceIds.set(page.locale+':'+ciid,source.id);
  }
  if(corrections.some(c=>c.operation==='map_artwork'))throw Error('ARTWORK_MAPPING_REQUIRES_MANUAL_SOURCE_EDIT');
  // 같은 인쇄·레어도의 지정된 원본만 숨기거나 교체한다. 추가 선택은 원본 수집을 막지 않는다.
  const overrides=(await client.query(`select v.printing_id,v.rarity_id,v.artwork_source_id,v.is_active,v.replaced_source_id
   from catalog.printing_variants v join catalog.card_printings p on p.id=v.printing_id
   where p.cid=$1 and p.locale=any($2::text[]) and v.is_manual and (not v.is_active or v.replaced_source_id is not null)`,
   [value.cid,value.pages.map(p=>p.locale)])).rows;
  const hidden=new Set(),replaced=new Map();
  for(const row of overrides){
   const prefix=row.printing_id+':'+row.rarity_id+':';
   if(!row.is_active)hidden.add(prefix+row.artwork_source_id);
   else replaced.set(prefix+row.replaced_source_id,row.artwork_source_id);
  }
  let count=0;const expected=new Set();
  const rareCache=new Map();
  for(const page of value.pages){
   await write(`insert into catalog.card_localizations as l(cid,locale,name,card_text,pendulum_text) values($1,$2,$3,$4,$5)
    on conflict(cid,locale) do update set name=excluded.name,card_text=excluded.card_text,pendulum_text=excluded.pendulum_text
    where (l.name,l.card_text,l.pendulum_text) is distinct from (excluded.name,excluded.card_text,excluded.pendulum_text)`,
    [value.cid,page.locale,page.localized.name,page.localized.text??null,page.localized.text_pen??null]);
   // 미발매 불완전 팩의 기존 확정 조합은 보존한다. 결측 정보로 기존 정보를 지우지 않는다.
   const pendingPids=[...new Set((page.pendingRows||[]).map(r=>r.pid))];
   if(pendingPids.length){
    const preserved=(await client.query(`select p.pid,p.locale,p.number,p.number_status,v.rarity_id::text,v.artwork_source_id::text from catalog.printing_variants v join catalog.card_printings p on p.id=v.printing_id where p.cid=$1 and p.locale=$2 and p.pid=any($3::text[]) and v.is_active and ${managedVariantSql}`,[value.cid,page.locale,pendingPids])).rows;
    for(const r of preserved)expected.add(JSON.stringify([r.pid,r.locale,r.number,r.number_status,r.rarity_id,r.artwork_source_id]));
   }
   const printingCache=new Map();
   const printingIds=[],rarityIds=[],artworkSourceIds=[];
   for(const row of [...page.rows,...(page.pendingRows||[])]){
    const pkey=row.pid+':'+row.numberStatus+':'+row.number;
    let printingId=printingCache.get(pkey);
    if(!printingId){
     await write(`insert into catalog.packs as p(pid,locale,name) values($1,$2,$3)
      on conflict(pid,locale) do update set name=excluded.name,updated_at=now() where p.name is distinct from excluded.name`,
      [row.pid,row.locale,row.packName]);
     await write(`insert into catalog.pack_cards(pid,locale,cid) values($1,$2,$3) on conflict(pid,locale,cid) do nothing`,[row.pid,row.locale,value.cid]);
     const existing=(await client.query(`select id from catalog.card_printings where cid=$1 and pid=$2 and locale=$3 and number is not distinct from $4 and number_status=$5`,[value.cid,row.pid,row.locale,row.number,row.numberStatus])).rows[0];
     printingId=existing?.id||(await write(`insert into catalog.card_printings(cid,pid,locale,number,number_status) values($1,$2,$3,$4,$5) returning id`,[value.cid,row.pid,row.locale,row.number,row.numberStatus])).rows[0].id;
     printingCache.set(pkey,printingId);
    }
    // 확인된 번호·팩 관계까지만 저장한다. 레어도/그림 조합은 추정해서 만들지 않는다.
    if(row.status==='awaiting_release')continue;
    const rkey=row.locale+':'+row.rarityLabel;let rarityId=rareCache.get(rkey);
    if(!rarityId){
     const matches=(await client.query('select distinct rarity_id from catalog.rarity_labels where locale=$1 and (($2::integer is not null and official_rid=$2) or normalize(label,NFKC)=normalize($3,NFKC))',[row.locale,row.officialRid,row.rarityLabel])).rows;
     if(matches.length>1)throw Error('AMBIGUOUS_RARITY_LABEL');
     rarityId=matches[0]?.rarity_id;
     // DP만으로는 QCSE·UR 등의 별도 사양을 구분할 수 없다. 공식 RID와 DP가
     // 함께 같고 사전의 대상이 하나일 때만 다른 언어 명칭을 같은 ID에 누적한다.
     if(!rarityId&&row.officialRid!=null){
      const shared=(await client.query('select distinct rarity_id from catalog.rarity_labels where official_rid=$1 and display_code=$2',[row.officialRid,row.displayCode])).rows;
      if(shared.length>1)throw Error('RARITY_DICTIONARY_REVIEW_REQUIRED');rarityId=shared[0]?.rarity_id;
     }
     if(!rarityId)rarityId=(await write('insert into catalog.rarities(display_code,sort_order) values($1,$2) returning id',[row.displayCode,row.officialRid??1000])).rows[0].id;
     await write(`insert into catalog.rarity_labels as l(rarity_id,locale,label,is_preferred,display_code,official_rid)
      values($1,$2,$3,not exists(select from catalog.rarity_labels where rarity_id=$1 and locale=$2 and is_preferred),$4,$5)
      on conflict(rarity_id,locale,label) do update set display_code=coalesce(l.display_code,excluded.display_code),official_rid=coalesce(l.official_rid,excluded.official_rid)
      where (l.display_code is null and excluded.display_code is not null) or (l.official_rid is null and excluded.official_rid is not null)`,
      [rarityId,row.locale,row.rarityLabel,row.displayCode,row.officialRid]);
     rareCache.set(rkey,rarityId);
    }
    const sourceId=sourceIds.get(row.locale+':'+row.ciid);if(!sourceId)throw Error('CRAWL_ARTWORK_UNRESOLVED');
    const key=printingId+':'+rarityId+':'+sourceId;
    const replacementId=replaced.get(key);
    count++;
    if(!replacementId&&hidden.has(key))continue;
    expected.add(JSON.stringify([row.pid,row.locale,row.number,row.numberStatus,String(rarityId),String(replacementId??sourceId)]));
    if(replacementId)continue;
    printingIds.push(printingId);rarityIds.push(rarityId);artworkSourceIds.push(sourceId);
    await write(`insert into catalog.printing_variants as v(printing_id,rarity_id,artwork_source_id,is_active)
     select $1,$2,$3,true where not exists(select from catalog.printing_variants
      where printing_id=$1 and rarity_id=$2 and artwork_source_id=$3 and is_active)
     on conflict(printing_id,rarity_id,artwork_source_id) do update set is_active=true where not v.is_active and not v.is_manual`,
     [printingId,rarityId,sourceId]);
   }
   // 공식 확인에서 빠진 활성 조합만 비활성화하고 미발매 팩은 보존한다.
   await write(`update catalog.printing_variants v set is_active=false from catalog.card_printings p
    where p.id=v.printing_id and p.cid=$1 and p.locale=$2 and v.is_active and not(p.pid=any($3::text[]))
     and ${managedVariantSql}
     and not exists(select from unnest($4::bigint[],$5::integer[],$6::bigint[]) as keep(printing_id,rarity_id,artwork_source_id)
      where (keep.printing_id,keep.rarity_id,keep.artwork_source_id)=(v.printing_id,v.rarity_id,v.artwork_source_id))`,
    [value.cid,page.locale,pendingPids,printingIds,rarityIds,artworkSourceIds]);
  }
  if(!cardWrite.rowCount&&relatedChange){
   await client.query('update catalog.cards set revision=revision+1,updated_at=now() where cid=$1',[value.cid]);
  }
  if(verify){const actual=(await client.query(`select p.pid,p.locale,p.number,p.number_status,v.rarity_id::text,v.artwork_source_id::text,
    (${managedVariantSql}) as managed from catalog.printing_variants v join catalog.card_printings p on p.id=v.printing_id
    where p.cid=$1 and p.locale=any($2::text[]) and v.is_active`,[value.cid,value.pages.map(p=>p.locale)])).rows;
   const keys=new Set();
   for(const r of actual){
    const key=JSON.stringify([r.pid,r.locale,r.number,r.number_status,r.rarity_id,r.artwork_source_id]);
    // 수동 인쇄가 공식 목록에 등장한 경우에도 기존 행으로 검증한다.
    if(r.managed||expected.has(key))keys.add(key);
   }
   if(keys.size!==expected.size||[...expected].some(k=>!keys.has(k)))throw Error('STORED_VARIANT_VERIFICATION_FAILED');}
  await client.query('commit');return {cid:value.cid,locales:value.pages.length,sourceRows:count,storedVariants:expected.size,officialSources:sourceIds.size,corrections:corrections.length,verified:verify,pendingReleases:pendingReleases(value)};
 }catch(error){await client.query('rollback');throw error;}finally{client.release();}
}
module.exports={writeSnapshot,corrected};
