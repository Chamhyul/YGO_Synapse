ALTER TABLE catalog.artworks ADD COLUMN fingerprint text, ADD COLUMN image_object text, ADD COLUMN image_sha256 text;
CREATE UNIQUE INDEX artworks_fingerprint ON catalog.artworks(cid,fingerprint) WHERE fingerprint IS NOT NULL;
ALTER TABLE catalog.rarities ADD COLUMN official_rid integer;
CREATE INDEX rarities_official_rid ON catalog.rarities(official_rid);
ALTER TABLE app.user_preferences ADD COLUMN hide_membership_verify boolean NOT NULL DEFAULT true;
DO $$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='synapse_transition_crawler') THEN
  CREATE ROLE synapse_transition_crawler NOLOGIN NOBYPASSRLS;
 END IF;
END $$;
GRANT USAGE ON SCHEMA catalog TO synapse_transition_crawler;
GRANT SELECT,INSERT,UPDATE ON ALL TABLES IN SCHEMA catalog TO synapse_transition_crawler;
REVOKE INSERT,UPDATE ON catalog.catalog_corrections FROM synapse_transition_crawler;
GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA catalog TO synapse_transition_crawler;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['cards','card_localizations','packs','pack_cards','card_printings','artworks','artwork_sources','rarities','rarity_labels','printing_variants'] LOOP
  EXECUTE format('CREATE POLICY crawler_rows ON catalog.%I TO synapse_transition_crawler USING (true) WITH CHECK (true)',t);
 END LOOP;
END $$;
CREATE POLICY crawler_read_corrections ON catalog.catalog_corrections FOR SELECT TO synapse_transition_crawler USING(true);
COMMENT ON COLUMN catalog.artworks.fingerprint IS '원본 공식 이미지의 고정 내부 영역 디코딩 픽셀 SHA256. 정확히 같은 픽셀일 때만 자동 공통 그림 연결';
COMMENT ON COLUMN catalog.artworks.image_object IS '시험 전용 비공개 버킷 내 그림 객체 경로. API가 같은 출처에서 제공';
