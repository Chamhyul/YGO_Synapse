-- 공개 카드 사례로 만든 관계 검증용 샘플. 운영 DB 이전 자료가 아니다.
DO $$ BEGIN
  IF current_database() NOT LIKE 'demo_synapse_transition%' THEN RAISE EXCEPTION 'LOCAL_DATABASE_REQUIRED'; END IF;
END $$;
INSERT INTO catalog.cards(cid,card_type,properties,lv,attribute,race,atk,def) VALUES
 (4007,'Monster',ARRAY['Normal'],8,'LIGHT','Dragon',3000,2500),
 (4538,'Monster',ARRAY['Normal'],4,'EARTH','Spellcaster',1900,900),
 (4499,'Monster',ARRAY['Effect'],4,'LIGHT','Spellcaster',1550,1400),
 (14742,'Spell',ARRAY['Normal Spell'],NULL,NULL,NULL,NULL,NULL);
INSERT INTO catalog.card_localizations(cid,locale,name) VALUES
 (4007,'ko','푸른 눈의 백룡'),(4007,'ja','青眼の白龍'),
 (4538,'ko','쌍둥이 자매 엘프'),(4538,'ja','ヂェミナイ・エルフ'),
 (4499,'ko','마하 바일로'),(4499,'ja','マハー・ヴァイロ'),
 (14742,'ko','명왕결계파');
INSERT INTO catalog.packs(pid,locale,name) VALUES
 ('1010001467000','ko','쿼터 센추리 아트 컬렉션'),
 ('1010001503000','ko','더 로스트 아트 프로모션 Vol.4'),
 ('3301004','ja','Booster 4'),
 ('141402000','ja','2002/11 프로모션 · 노멀'),('141402001','ja','2002/11 프로모션 · 패러렐'),
 ('demo-early-a','ja','번호 없는 초기 수록 A · 시험용'),('demo-early-b','ja','번호 없는 초기 수록 B · 시험용');
INSERT INTO catalog.pack_cards(pid,locale,cid,position) VALUES
 ('1010001467000','ko',4007,21),('1010001503000','ko',4538,1),('3301004','ja',4538,1),
 ('141402000','ja',4499,1),('141402001','ja',4499,1),('demo-early-a','ja',4007,1),('demo-early-b','ja',4007,1);
INSERT INTO catalog.card_printings(cid,pid,locale,number,number_status) VALUES
 (4007,'1010001467000','ko','QCAC-KR021','known'),(4538,'1010001503000','ko','LART-KR039','known'),
 (4538,'3301004','ja',NULL,'not_assigned'),(4499,'141402000','ja','PC1-001','known'),
 (4499,'141402001','ja','PC1-001','known'),(4007,'demo-early-a','ja',NULL,'not_assigned'),
 (4007,'demo-early-b','ja',NULL,'not_assigned');
INSERT INTO catalog.rarities(display_code,sort_order) VALUES ('N',1),('P',2),('UR',3),('SE',4),('QCSE',5);
INSERT INTO catalog.rarity_labels(rarity_id,locale,label) VALUES
 (1,'ko','노멀'),(2,'ko','패러렐'),(3,'ko','울트라 레어'),(4,'ko','시크릿 레어'),(5,'ko','쿼터 센추리 시크릿 레어');
INSERT INTO catalog.artworks(cid) VALUES (4007),(4007),(4007),(4007),(4007),(4538),(4538),(4538),(4499);
INSERT INTO catalog.artwork_sources(cid,locale,official_ciid,artwork_id) VALUES
 (4007,'ko',2,1),(4007,'ko',3,2),(4007,'ko',4,3),(4007,'ko',9,4),(4007,'ko',14,5),
 (4007,'ja',1,1),(4007,'ja',3,2),(4538,'ja',1,6),(4538,'ko',3,6),(4538,'ja',2,7),(4538,'ko',2,7),(4538,'ko',1,8),(4499,'ja',1,9);
WITH combinations(printing_id,rarity_id,artwork_id) AS (VALUES
 (1,3,2),(1,4,1),(1,4,2),(1,4,3),(1,4,4),
 (1,5,1),(1,5,2),(1,5,3),(1,5,4),(1,5,5),
 (2,3,6),(2,4,6),(3,1,6),(4,1,9),(5,2,9),(6,3,1),(7,3,2))
INSERT INTO catalog.printing_variants(printing_id,rarity_id,artwork_source_id)
 SELECT c.printing_id,c.rarity_id,s.id FROM combinations c JOIN catalog.card_printings p ON p.id=c.printing_id
 JOIN catalog.artwork_sources s ON s.cid=p.cid AND s.locale=p.locale AND s.artwork_id=c.artwork_id;
