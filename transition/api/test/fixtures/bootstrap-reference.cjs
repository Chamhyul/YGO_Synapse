'use strict';
// 변경 전 초기 조회를 보존한 비교 기준. 실제 PostgreSQL 결과를 대조한다.
const itemSelect = `select i.id, i.variant_id as "variantId", v.rarity_id::text as "rarityId", i.location_id as "locationId", i.quantity::text,
  p.cid::text, p.id as "printingId", coalesce(i.import_details->>'number',p.number,i.unresolved_details->>'number') as number,
  p.number_status as "numberStatus", p.locale,
  case when i.import_key is not null then coalesce(i.import_details,i.unresolved_details) end as "importDetails",
  coalesce(l.name, i.unresolved_details->>'name', '미확인 카드') as name,
  coalesce(rl.label, native_rl.label, r.display_code, i.unresolved_details->>'rarity', '미확인') as rarity,
  coalesce(src.artwork_id::text,'source:'||src.id::text) as "artworkId", src.id as "artworkSourceId", src.official_ciid as "sourceCiid", v.is_active as "isActive", s.name as "locationName", pk.name as "packName"
  from app.inventory_items i join app.storage_locations s on s.id=i.location_id
  left join catalog.printing_variants v on v.id=i.variant_id
  left join catalog.artwork_sources src on src.id=v.artwork_source_id
  left join catalog.card_printings p on p.id=v.printing_id
  left join catalog.packs pk on pk.pid=p.pid and pk.locale=p.locale
  left join catalog.card_localizations l on l.cid=p.cid and l.locale='ko'
  left join catalog.rarities r on r.id=v.rarity_id
  left join catalog.rarity_labels rl on rl.rarity_id=r.id and rl.locale='ko' and rl.is_preferred
  left join catalog.rarity_labels native_rl on native_rl.rarity_id=r.id and native_rl.locale=p.locale and native_rl.is_preferred`;
module.exports=async function referenceBootstrap(db,uid){
 return db.withUser(uid,async client=>{
  const {rows:[state]}=await client.query(`select s.user_id as "userId",p.nickname,p.created_at as "createdAt",coalesce(h.revision,0)::text as revision,
   coalesce(h.generation,0)::text as generation,coalesce(h.state,'missing') as "inventoryState",(p.user_id is not null) as "hasProfile",
   (p.user_id is not null or coalesce(h.state='active',false)) as registered
   from app.user_subjects s left join app.user_profiles p on p.user_id=s.user_id left join app.inventory_heads h on h.user_id=s.user_id where s.user_id=$1`,[uid]);
  if(!state?.registered)throw Object.assign(Error('REGISTRATION_REQUIRED'),{status:403});
  const {userId,nickname,createdAt,revision,generation,inventoryState,hasProfile}=state;
  const locations=(await client.query('select id,name,position,is_deck as "isDeck" from app.storage_locations order by position,id')).rows;
  const items=(await client.query(itemSelect+' order by i.id')).rows;
  const summary=(await client.query(`select coalesce(sum(quantity),0)::text as quantity,count(*)::int as entries,count(distinct v.printing_id)::int as printings
   from app.inventory_items i left join catalog.printing_variants v on v.id=i.variant_id left join catalog.artwork_sources src on src.id=v.artwork_source_id`)).rows[0];
  const preferences=(await client.query('select theme,is_detail_mode as "isDetailMode",hide_membership_verify as "hideMembershipVerify",read_notices as "readNotices",onboarding from app.user_preferences')).rows[0];
  return{profile:{userId,nickname,createdAt,revision},hasProfile,generation,inventoryState,locations,items,summary,preferences};
 },{readOnly:true});
};
