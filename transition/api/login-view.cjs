'use strict';
const model=require('../../public/backend/inventory-state.js');
// 고정 SQL만 재사용하며 사용자 행·권한 결과를 보관하지 않는다.
const queries={
  cards:`select c.cid::text,null::text as name,c.card_type as type,c.atk,c.def,c.properties,c.lv,c.attribute,c.race,c.pendulum_scale as "pendulumScale",c.revision::text from catalog.cards c where c.cid=any($1::integer[]) order by c.cid`,
  printings:`select p.cid::text,p.id::text,p.pid,p.locale,p.number,p.number_status as "numberStatus",pk.name as "packName",pk.reported_card_count as "reportedCardCount" from catalog.card_printings p join catalog.packs pk on pk.pid=p.pid and pk.locale=p.locale where p.id=any($2::bigint[]) order by p.locale,p.id`,
  sources:`select s.cid::text,s.id::text,s.locale,coalesce(s.display_ciid,s.official_ciid) as ciid,s.artwork_id::text as "groupId",s.image_ciid as "imageCiid",s.image_variant as "imageVariant",exists(select from catalog.printing_variants v where v.artwork_source_id=s.id and v.is_active) as released from catalog.artwork_sources s where s.cid=any($1::integer[]) order by s.id`,
  localizations:`select cid::text,locale,name from catalog.card_localizations where cid=any($1::integer[]) order by cid,locale`,
  rarities:`select r.id::text,r.display_code as "displayCode",r.sort_order as "sortOrder",coalesce(jsonb_object_agg(l.locale,l.label) filter(where l.label is not null),'{}') as labels,coalesce(jsonb_object_agg(l.locale,l.display_code) filter(where l.display_code is not null),'{}') as "displayCodes" from catalog.rarities r left join catalog.rarity_labels l on l.rarity_id=r.id and l.is_preferred where r.id=any($3::bigint[]) group by r.id order by r.sort_order,r.id`,
  numbers:`select cid::text,number,count(*)::text as count from catalog.card_printings where cid=any($1::integer[]) and number is not null group by cid,number order by cid,number`,
 };
const column=([name,sql])=>`(select coalesce(json_agg(json_build_array(${model.columns[name].map(key=>'row."'+key+'"').join(',')})),'[]'::json) from (${sql}) row) as ${name}`;
const columns=Object.entries(queries).map(column);
const catalogSql='select '+columns.join(',');
// 사용자 항목, 수록 팩, 레어도는 같은 REPEATABLE READ 스냅샷에서 읽는다.
const packedCards=`from (select json_agg(payload order by cid::text) as entries from catalog.login_cards_v1
   where cid=any($1::integer[]) and payload is not null
   having count(*)=cardinality($1::integer[])) packed`;

const cachedSql=`select packed.entries,
 ${column(['printings',queries.printings])},${column(['rarities',queries.rarities])}
 ${packedCards}`;
// 갱신 중인 팩과 레어도는 제외하고 아래에서 요청 건수까지 확인한다.
const detailSql=`select packed.entries,
 (select coalesce(json_agg(p.payload order by p.locale,p.id),'[]') from catalog.login_printings_v1 p
  where p.id=any($2::bigint[]) and not exists(select from catalog.login_pending_v1 q
    where q.kind='pack' and q.key=p.pid and q.locale=p.locale)) as printings,
 (select coalesce(json_agg(r.payload order by r.sort_order,r.id),'[]') from catalog.login_rarities_v1 r
  where r.id=any($3::integer[]) and not exists(select from catalog.login_pending_v1 q
    where q.kind='rarity' and q.key=r.id::text and q.locale='')) as rarities
 ${packedCards}`;
// 완성된 단일 집계 행에서 DB 내부 경과 시간만 읽는다. 결과 전송·드라이버 파싱은 나머지 구간에 포함된다.
const measured=new Map([catalogSql,cachedSql,detailSql].map(sql=>[sql,
 `select result.*,extract(epoch from clock_timestamp()-statement_timestamp())::float8*1000 as elapsed from (${sql} offset 0) result`]));
function record(onTiming,name,ms){
 if(Number.isFinite(ms)&&ms>=0)try{onTiming?.(name,ms);}catch{}
}
async function readCatalog(client,params,loginCache,timing,detailCache,onTiming){
 async function fetchRow(sql){
  const start=performance.now();
  const row=(await client.query(measured.get(sql),params)).rows[0];
  const duration=performance.now()-start;
  if(row && Object.hasOwn(row,'elapsed')){
   const pg=row.elapsed;
   delete row.elapsed;
   if(Number.isFinite(pg)&&pg>=0){
    record(onTiming,'db_catalog_pg',pg);
    if(pg<=duration)record(onTiming,'db_catalog_other',duration-pg);
   }
  }
  return row;
 }
 if(loginCache){
  const {entries,printings,rarities}=await timing('db_catalog_cache',()=>fetchRow(detailCache?detailSql:cachedSql))||{};
  if(entries?.length===params[0].length && printings?.length===params[1].length && rarities?.length===params[2].length){
   const cards=[],sources=[],localizations=[],numbers=[];
   for(const [card,images,names,counts] of entries){
    cards.push(card);
    for(const image of images)sources.push(image);
    for(const name of names)localizations.push(name);
    for(const count of counts)numbers.push(count);
   }
   // 언어와 번호는 원본의 텍스트 CID 순서, 카드 자체는 정수 CID 순서다.
   cards.sort((a,b)=>Number(a[0])-Number(b[0]));
   // 원본은 전체 소스 ID 순이다. bigint를 Number로 바꾸면 정밀도를 잃는다.
   sources.sort((a,b)=>a[1].length-b[1].length|| (a[1]<b[1]?-1:a[1]>b[1]?1:0));
   return {cards,printings,sources,localizations,rarities,numbers};
  }
 }
 // 누락·갱신 대기 중에는 기존 SQL로 한 번에 완전한 결과를 얻는다.
 return timing(loginCache?'db_catalog_fallback':'db_catalog_live',()=>fetchRow(catalogSql));
}
const nameColumn=model.columns.cards.indexOf('name');
// 로그인 응답의 기존 항목 형식과 순서를 유지한다. 화면 언어와 무관하게
// 보유 이름은 한국어, 레어도는 한국어 → 수록 언어 → 표시 코드 순이다.
function restoreItems(items,catalog,locations){
 const locationNames=new Map(locations.map(l=>[l.id,l.name]));
 const names=new Map();
 for(const [cid,language,name] of catalog.localizations)if(language==='ko')names.set(cid,name);
 const sources=new Map(catalog.sources.map(row=>[row[1],row]));
 const packs=new Map(catalog.printings.map(row=>[row[1],row]));
 const rarities=new Map(catalog.rarities.map(row=>[row[0],row]));
 return items.map(item=>{
  const source=sources.get(item.artworkSourceId),rare=rarities.get(item.rarityId);
  if(item.variantId!==null && (!source||source[0]!==item.cid||!rare||!packs.has(item.printingId))){
   throw Error('INCOMPLETE_LOGIN_CATALOG');
  }
  const labels=rare?.[3];
  const printing=packs.get(item.printingId),locale=printing?.[3]??null;
  if(!locationNames.has(item.locationId))throw Error('INCOMPLETE_LOGIN_LOCATION');
  // 같은 스냅샷에 이미 있는 보관 위치와 수록 정보를 재사용한다. 기존 응답의 키 순서를 유지한다.
  return {id:item.id,variantId:item.variantId,rarityId:item.rarityId,locationId:item.locationId,quantity:item.quantity,
   cid:item.cid,printingId:item.printingId,number:item.importNumber??printing?.[4]??item.unresolvedNumber,
   numberStatus:printing?.[5]??null,locale,importDetails:item.importDetails,
   name:names.get(item.cid)??item.name??'미확인 카드',
   rarity:labels?.ko??labels?.[locale]??rare?.[1]??item.rarity??'미확인',
   artworkId:source?(source[4]??'source:'+item.artworkSourceId):null,artworkSourceId:item.artworkSourceId,
   sourceCiid:source?.[3]??null,isActive:item.isActive,locationName:locationNames.get(item.locationId),packName:printing?.[6]??null};
 });
}
async function projectLogin(client,data,locale,{timing=(_name,work)=>work(),onTiming,loginCache=false,detailCache=false,compactItems=false}={}){
 const start=performance.now();
 const ids=[...new Set(data.items.map(i=>i.cid).filter(Boolean))],printingIds=[...new Set(data.items.map(i=>i.printingId).filter(Boolean))],rarityIds=[...new Set(data.items.map(i=>i.rarityId).filter(Boolean))];
 const keyed=performance.now();
 const catalog=ids.length ? await timing('db_catalog_sql',()=>readCatalog(client,[ids,printingIds,rarityIds],loginCache,timing,detailCache,onTiming)) : Object.fromEntries(Object.keys(model.columns).map(key=>[key,[]]));
 const loaded=performance.now();
 // localizations는 기존 SQL의 cid·locale 순서다. 첫 언어를 대체값으로 쓰고 요청 언어가 있으면 우선한다.
 // 빈 이름도 유효하며, 언어 행이 없을 때만 기존 LEFT JOIN과 같은 null을 유지한다.
 const names=new Map();
 for(const [cid,language,name] of catalog.localizations)if(!names.has(cid)||language===locale)names.set(cid,name);
 for(const card of catalog.cards)card[nameColumn]=names.get(card[0])??null;
 const items=compactItems?restoreItems(data.items,catalog,data.locations):data.items;
 record(onTiming,'db_transform',keyed-start+performance.now()-loaded);
 return {version:1,rulesVersion:1,complete:true,locale,profile:data.profile,hasProfile:data.hasProfile,inventoryState:data.inventoryState,generation:data.generation,
  preferences:data.preferences||{},locations:data.locations,items,itemCount:items.length,summary:data.summary,catalog};
}
module.exports={projectLogin};
