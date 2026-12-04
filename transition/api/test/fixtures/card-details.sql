-- 격리된 Docker 시험 DB 전용 합성 자료. 운영 원본을 복제하지 않는다.
DO $$ BEGIN
  IF current_database() <> 'demo_synapse_transition_test' THEN RAISE EXCEPTION 'LOCAL_DATABASE_REQUIRED'; END IF;
END $$;
INSERT INTO catalog.cards(cid,card_type,properties,lv,attribute,race,atk,def,pendulum_scale) VALUES
 (990001,'Monster',ARRAY['Pendulum','Effect'],7,'DARK','Dragon',-1,0,8),
 (990002,'Trap',ARRAY['Continuous Trap'],NULL,NULL,NULL,NULL,NULL,NULL),
 (990003,'Spell',NULL,NULL,NULL,NULL,NULL,NULL,NULL);
INSERT INTO catalog.card_localizations(cid,locale,name,card_text,pendulum_text)
 SELECT 990001,l,'합성 카드 '||l,repeat('합성 본문 '||l||' ',50),'합성 펜듈럼 '||l
 FROM unnest(ARRAY['ko','ja','ae','cn','en','de','fr','it','es','pt']) l;
INSERT INTO catalog.card_localizations(cid,locale,name) VALUES (990002,'ja','合成フォールバック');
INSERT INTO catalog.rarities(display_code,sort_order) VALUES ('DETAIL-A',20),('DETAIL-B',20),('DETAIL-INACTIVE',21);
INSERT INTO catalog.rarity_labels(rarity_id,locale,label,display_code,is_preferred)
 SELECT r.id,l,r.display_code||'-'||l,r.display_code||'-'||l,true
 FROM catalog.rarities r CROSS JOIN unnest(ARRAY['ko','ja','ae','cn','en','de','fr','it','es','pt']) l
 WHERE r.display_code LIKE 'DETAIL-%';
INSERT INTO catalog.artworks(cid) VALUES (990001),(990001);
INSERT INTO catalog.artwork_sources(cid,locale,official_ciid,artwork_id,image_ciid,image_variant)
 SELECT 990001,l,n,case when n=2 then NULL else (SELECT min(id) FROM catalog.artworks WHERE cid=990001)+case when n=3 then 1 else 0 end end,
   case when n=1 then 1 else NULL end,case when n=1 then 'base' else NULL end
 FROM unnest(ARRAY['ko','ja','ae','cn','en','de','fr','it','es','pt']) l CROSS JOIN generate_series(1,3) n;
INSERT INTO catalog.packs(pid,locale,name,reported_card_count)
 SELECT 'detail-pack-'||n,l,'합성 팩 '||l||' '||n,1
 FROM unnest(ARRAY['ko','ja','ae','cn','en','de','fr','it','es','pt']) l CROSS JOIN generate_series(1,40) n;
INSERT INTO catalog.pack_cards(pid,locale,cid,position)
 SELECT pid,locale,990001,1 FROM catalog.packs WHERE pid LIKE 'detail-pack-%';
INSERT INTO catalog.card_printings(cid,pid,locale,number,number_status)
 SELECT 990001,pid,locale,case when n%3=0 then 'DETAIL-'||upper(locale)||'-'||n else NULL end,
   case when n%3=0 then 'known' when n%3=1 then 'not_assigned' else 'unverified' end
 FROM catalog.packs CROSS JOIN LATERAL (SELECT substring(pid from '[0-9]+$')::int AS n) seq WHERE pid LIKE 'detail-pack-%';
INSERT INTO catalog.printing_variants(printing_id,rarity_id,artwork_source_id,is_active)
 SELECT p.id,r.id,s.id,s.official_ciid<>3 FROM catalog.card_printings p
 JOIN catalog.artwork_sources s ON s.cid=p.cid AND s.locale=p.locale
 JOIN catalog.rarities r ON r.display_code=case s.official_ciid when 1 then 'DETAIL-A' when 2 then 'DETAIL-B' else 'DETAIL-INACTIVE' end
 WHERE p.cid=990001;
-- 상세 CID와 무관한 이름·번호를 충분히 배치해 전체 검색 비용을 드러낸다.
INSERT INTO catalog.cards(cid,card_type) SELECT 100000+n,'Monster' FROM generate_series(1,2500) n;
INSERT INTO catalog.card_localizations(cid,locale,name)
 SELECT c.cid,l,'합성 배경 '||c.cid||' '||l FROM catalog.cards c
 CROSS JOIN unnest(ARRAY['ko','ja','ae','cn','en','de','fr','it','es','pt']) l WHERE c.cid BETWEEN 100001 AND 102500;
INSERT INTO catalog.packs(pid,locale,name)
 SELECT 'detail-background',l,'합성 배경 팩 '||l FROM unnest(ARRAY['ko','ja','ae','cn','en','de','fr','it','es','pt']) l;
INSERT INTO catalog.pack_cards(pid,locale,cid,position)
 SELECT 'detail-background',l,cid,cid-100000 FROM catalog.cards
 CROSS JOIN unnest(ARRAY['ko','ja','ae','cn','en','de','fr','it','es','pt']) l WHERE cid BETWEEN 100001 AND 102500;
INSERT INTO catalog.card_printings(cid,pid,locale,number,number_status)
 SELECT cid,pid,locale,'SYNTH-'||upper(locale)||'-'||cid,'known' FROM catalog.pack_cards WHERE pid='detail-background';
ANALYZE catalog.cards;
ANALYZE catalog.card_localizations;
ANALYZE catalog.card_printings;
ANALYZE catalog.printing_variants;
