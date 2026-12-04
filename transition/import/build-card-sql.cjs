'use strict';
const crypto=require('node:crypto');
function buildSql(payload){
 if(payload.card.cid!==4007||payload.localizations.some(x=>x.cid!==4007)||payload.printings.some(x=>x.cid!==4007)||payload.artwork_sources.some(x=>x.cid!==4007))throw Error('백룡 이외 카드 거부');
 const json=JSON.stringify(payload),tag='$blue_eyes_'+crypto.createHash('sha256').update(json).digest('hex').slice(0,16)+'$';
 if(json.includes(tag))throw Error('SQL 구분자 충돌');
 return `BEGIN;
DO $import$ DECLARE
 payload jsonb := ${tag}${json}${tag}::jsonb;
 r jsonb; label jsonb; printing jsonb; rarity_key jsonb;
 rarity_id integer; printing_id bigint; rarity_ids jsonb := '{}';
BEGIN
 IF EXISTS(SELECT FROM catalog.cards) OR EXISTS(SELECT FROM catalog.packs) OR EXISTS(SELECT FROM catalog.rarities) THEN
  RAISE EXCEPTION 'IMPORT_REQUIRES_EMPTY_CATALOG';
 END IF;
 INSERT INTO catalog.cards(cid,card_type,properties,lv,attribute,race,atk,def,pendulum_scale,updated_at)
 SELECT cid,card_type,properties,lv,attribute,race,atk,def,pendulum_scale,updated_at
 FROM jsonb_to_record(payload->'card') AS c(cid integer,card_type text,properties text[],lv smallint,attribute text,race text,atk integer,def integer,pendulum_scale integer,updated_at timestamptz);
 INSERT INTO catalog.card_localizations(cid,locale,name,card_text,pendulum_text)
 SELECT cid,locale,name,card_text,pendulum_text FROM jsonb_to_recordset(payload->'localizations') AS l(cid integer,locale text,name text,card_text text,pendulum_text text);
 INSERT INTO catalog.packs(pid,locale,name,reported_card_count,updated_at)
 SELECT pid,locale,name,reported_card_count,updated_at FROM jsonb_to_recordset(payload->'packs') AS p(pid text,locale text,name text,reported_card_count integer,updated_at timestamptz);
 INSERT INTO catalog.pack_cards(pid,locale,cid,position)
 SELECT pid,locale,cid,min(position) FROM jsonb_to_recordset(payload->'printings') AS p(pid text,locale text,cid integer,position integer) GROUP BY pid,locale,cid;
 FOR r IN SELECT value FROM jsonb_array_elements(payload->'rarities') LOOP
  INSERT INTO catalog.rarities(display_code,sort_order) VALUES(r->>'display_code',(r->>'sort_order')::integer) RETURNING id INTO rarity_id;
  rarity_ids := jsonb_set(rarity_ids,ARRAY[r->>'key'],to_jsonb(rarity_id));
  FOR label IN SELECT value FROM jsonb_array_elements(r->'labels') LOOP
   INSERT INTO catalog.rarity_labels(rarity_id,locale,label,is_preferred) VALUES(rarity_id,label->>'locale',label->>'label',true);
  END LOOP;
 END LOOP;
 FOR printing IN SELECT value FROM jsonb_array_elements(payload->'printings') LOOP
  INSERT INTO catalog.card_printings(cid,pid,locale,number,number_status)
  VALUES((printing->>'cid')::integer,printing->>'pid',printing->>'locale',printing->>'number',printing->>'number_status') RETURNING id INTO printing_id;
  FOR rarity_key IN SELECT value FROM jsonb_array_elements(printing->'rarity_keys') LOOP
   rarity_id := (rarity_ids->>(rarity_key#>>'{}'))::integer;
   IF rarity_id IS NULL THEN RAISE EXCEPTION 'UNRESOLVED_RARITY_REFERENCE'; END IF;
   INSERT INTO catalog.printing_variants(printing_id,rarity_id,artwork_id) VALUES(printing_id,rarity_id,NULL);
  END LOOP;
 END LOOP;
 INSERT INTO catalog.artwork_sources(cid,locale,official_ciid,artwork_id)
 SELECT cid,locale,official_ciid,NULL FROM jsonb_to_recordset(payload->'artwork_sources') AS a(cid integer,locale text,official_ciid integer);
 IF (SELECT count(*) FROM catalog.card_printings)<>jsonb_array_length(payload->'printings') THEN RAISE EXCEPTION 'PRINTING_COUNT_MISMATCH'; END IF;
END $import$;
COMMIT;
`;
}
if(require.main===module){const fs=require('node:fs');const [input,output]=process.argv.slice(2);fs.writeFileSync(output,buildSql(JSON.parse(fs.readFileSync(input,'utf8'))));console.log('CID 4007 전용 트랜잭션 SQL 준비 완료');}
module.exports={buildSql};
