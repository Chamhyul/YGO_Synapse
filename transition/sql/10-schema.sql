-- 시험판 초기 스키마. 운영 적용 전 별도 검토하며 데이터 이전을 수행하지 않는다.
BEGIN;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'synapse_transition_api') THEN
    CREATE ROLE synapse_transition_api NOLOGIN NOBYPASSRLS;
  END IF;
END $$;
CREATE SCHEMA catalog;
CREATE SCHEMA app;
REVOKE ALL ON SCHEMA catalog, app FROM PUBLIC;
GRANT USAGE ON SCHEMA catalog, app TO synapse_transition_api;

CREATE TABLE catalog.cards (
  cid integer PRIMARY KEY CHECK (cid > 0),
  card_type text NOT NULL CHECK (card_type IN ('Monster','Spell','Trap')),
  properties text[], lv smallint, attribute text, race text,
  atk integer CHECK (atk >= -1), def integer CHECK (def >= -1), pendulum_scale integer CHECK (pendulum_scale >= -1),
  updated_at timestamptz NOT NULL DEFAULT now(), revision bigint NOT NULL DEFAULT 1
);
CREATE TABLE catalog.card_localizations (
  cid integer NOT NULL REFERENCES catalog.cards,
  locale text NOT NULL CHECK (locale IN ('ko','ja','ae','cn','en','de','fr','it','es','pt')),
  name text NOT NULL, card_text text, pendulum_text text, PRIMARY KEY (cid,locale)
);
CREATE INDEX card_localizations_name ON catalog.card_localizations (name);
CREATE TABLE catalog.packs (
  pid text NOT NULL, locale text NOT NULL, name text NOT NULL,
  reported_card_count integer CHECK (reported_card_count >= 0), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (pid,locale)
);
CREATE TABLE catalog.pack_cards (
  pid text NOT NULL, locale text NOT NULL, cid integer NOT NULL REFERENCES catalog.cards,
  position integer CHECK (position > 0), PRIMARY KEY (pid,locale,cid),
  FOREIGN KEY (pid,locale) REFERENCES catalog.packs
);
CREATE INDEX pack_cards_order ON catalog.pack_cards (pid,locale,position);
CREATE TABLE catalog.card_printings (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cid integer NOT NULL, pid text NOT NULL, locale text NOT NULL, number text,
  number_status text NOT NULL CHECK (number_status IN ('known','not_assigned','unverified')),
  CHECK ((number_status='known' AND number IS NOT NULL AND number=upper(btrim(number)) AND length(number)>0)
    OR (number_status<>'known' AND number IS NULL)),
  FOREIGN KEY (pid,locale,cid) REFERENCES catalog.pack_cards, UNIQUE (id,cid)
);
CREATE UNIQUE INDEX printings_known_unique ON catalog.card_printings (cid,pid,locale,number) WHERE number_status='known';
CREATE UNIQUE INDEX printings_unnumbered_unique ON catalog.card_printings (cid,pid,locale) WHERE number_status='not_assigned';
CREATE INDEX printings_number ON catalog.card_printings (number) WHERE number IS NOT NULL;
CREATE TABLE catalog.artworks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cid integer NOT NULL REFERENCES catalog.cards, UNIQUE (id,cid)
);
CREATE TABLE catalog.artwork_sources (
  cid integer NOT NULL REFERENCES catalog.cards, locale text NOT NULL,
  official_ciid integer NOT NULL CHECK (official_ciid > 0), artwork_id bigint,
  PRIMARY KEY (cid,locale,official_ciid), FOREIGN KEY (artwork_id,cid) REFERENCES catalog.artworks (id,cid)
);
CREATE INDEX artwork_sources_artwork ON catalog.artwork_sources (artwork_id);
CREATE TABLE catalog.rarities (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, display_code text, sort_order integer NOT NULL
);
CREATE TABLE catalog.rarity_labels (
  rarity_id integer NOT NULL REFERENCES catalog.rarities, locale text NOT NULL,
  label text NOT NULL, is_preferred boolean NOT NULL DEFAULT true, PRIMARY KEY (rarity_id,locale,label)
);
CREATE UNIQUE INDEX rarity_preferred_unique ON catalog.rarity_labels (rarity_id,locale) WHERE is_preferred;
CREATE TABLE catalog.printing_variants (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  printing_id bigint NOT NULL REFERENCES catalog.card_printings,
  rarity_id integer NOT NULL REFERENCES catalog.rarities,
  artwork_id bigint REFERENCES catalog.artworks, is_active boolean NOT NULL DEFAULT true,
  UNIQUE NULLS NOT DISTINCT (printing_id,rarity_id,artwork_id)
);
CREATE INDEX variants_artwork ON catalog.printing_variants (artwork_id,printing_id) WHERE is_active;
CREATE FUNCTION catalog.check_variant_card() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.artwork_id IS NOT NULL AND NOT EXISTS (
    SELECT FROM catalog.card_printings p JOIN catalog.artworks a ON a.cid=p.cid
    WHERE p.id=NEW.printing_id AND a.id=NEW.artwork_id
  ) THEN RAISE EXCEPTION 'CARD_ARTWORK_MISMATCH' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER variant_card BEFORE INSERT OR UPDATE ON catalog.printing_variants FOR EACH ROW EXECUTE FUNCTION catalog.check_variant_card();
CREATE TABLE catalog.catalog_corrections (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, target jsonb NOT NULL,
  operation text NOT NULL CHECK (operation IN ('set_field','add_variant','hide_variant','map_artwork')),
  value jsonb NOT NULL, reason text NOT NULL, enabled boolean NOT NULL DEFAULT true,
  revision bigint NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.user_profiles (
  user_id text PRIMARY KEY, nickname text NOT NULL CHECK (length(nickname) BETWEEN 1 AND 20),
  created_at timestamptz, registration_completed boolean NOT NULL DEFAULT false,
  inventory_revision bigint NOT NULL DEFAULT 0
);
CREATE TABLE app.user_preferences (
  user_id text PRIMARY KEY REFERENCES app.user_profiles, theme text NOT NULL DEFAULT 'light' CHECK (theme IN ('light','dark')),
  is_detail_mode boolean NOT NULL DEFAULT false,
  read_notices text[] NOT NULL DEFAULT '{}' CHECK (cardinality(read_notices) <= 8 AND array_position(read_notices, NULL) IS NULL),
  onboarding jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(onboarding) = 'object' AND onboarding - ARRAY['home','add','move','discard','location','inventory','search','settings'] = '{}'::jsonb)
);
CREATE TABLE app.user_consents (
  user_id text NOT NULL REFERENCES app.user_profiles, document_type text NOT NULL,
  document_version text NOT NULL, accepted_at timestamptz, PRIMARY KEY(user_id,document_type,document_version)
);
CREATE TABLE app.storage_locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id text NOT NULL REFERENCES app.user_profiles,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80), position integer NOT NULL,
  UNIQUE (user_id,name), UNIQUE(id,user_id)
);
CREATE TABLE app.inventory_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id text NOT NULL REFERENCES app.user_profiles,
  variant_id bigint REFERENCES catalog.printing_variants, location_id uuid NOT NULL,
  quantity bigint NOT NULL CHECK (quantity BETWEEN 1 AND 9007199254740991), unresolved_details jsonb,
  CHECK ((variant_id IS NOT NULL AND unresolved_details IS NULL) OR (variant_id IS NULL AND unresolved_details IS NOT NULL)),
  FOREIGN KEY(location_id,user_id) REFERENCES app.storage_locations(id,user_id)
);
-- 미매칭 자료는 별도 구분이 필요하므로 합침 제약은 확정 자료에만 적용한다.
CREATE UNIQUE INDEX inventory_resolved_unique ON app.inventory_items (user_id,variant_id,location_id) WHERE variant_id IS NOT NULL;
CREATE INDEX inventory_user_items ON app.inventory_items (user_id,id);
CREATE TABLE app.inventory_operations (
  user_id text NOT NULL REFERENCES app.user_profiles, request_id uuid NOT NULL,
  fingerprint text NOT NULL, result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id,request_id)
);
CREATE FUNCTION app.current_uid() RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog
  RETURN current_setting('synapse.uid',true);
REVOKE ALL ON FUNCTION app.current_uid() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.current_uid() TO synapse_transition_api;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['user_profiles','user_preferences','user_consents','storage_locations','inventory_items','inventory_operations'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY own_rows ON app.%I TO synapse_transition_api USING (user_id=(select app.current_uid())) WITH CHECK (user_id=(select app.current_uid()))',t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['cards','card_localizations','packs','pack_cards','card_printings','artworks','artwork_sources','rarities','rarity_labels','printing_variants'] LOOP
    EXECUTE format('ALTER TABLE catalog.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY catalog_read ON catalog.%I FOR SELECT TO synapse_transition_api USING (true)',t);
  END LOOP;
END $$;
ALTER TABLE catalog.catalog_corrections ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON ALL TABLES IN SCHEMA catalog TO synapse_transition_api;
REVOKE ALL ON catalog.catalog_corrections FROM synapse_transition_api;
GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA app TO synapse_transition_api;
-- FK 조회와 RLS 소유자 조회에 필요한 인덱스.
CREATE INDEX pack_cards_cid ON catalog.pack_cards(cid);
CREATE INDEX artworks_cid ON catalog.artworks(cid);
CREATE INDEX artwork_sources_card_artwork ON catalog.artwork_sources(artwork_id,cid);
CREATE INDEX variants_rarity ON catalog.printing_variants(rarity_id);
CREATE INDEX variants_artwork_all ON catalog.printing_variants(artwork_id);
CREATE INDEX inventory_variant ON app.inventory_items(variant_id);
CREATE INDEX inventory_location_owner ON app.inventory_items(location_id,user_id);
REVOKE ALL ON FUNCTION catalog.check_variant_card() FROM PUBLIC;
COMMENT ON COLUMN catalog.cards.atk IS 'NULL: 미확정 또는 해당 없음. -1: ?. 0 이상: 실제 수치';
COMMENT ON COLUMN catalog.cards.def IS 'NULL: 미확정 또는 해당 없음. -1: ?. 0 이상: 실제 수치';
COMMENT ON COLUMN catalog.cards.pendulum_scale IS 'NULL: 미확정 또는 해당 없음. -1: ?. 0 이상: 실제 수치';
COMMENT ON COLUMN catalog.pack_cards.position IS '팩 상세에서 확인한 카드 배열의 1부터 시작하는 순서. 미확인 NULL';
COMMENT ON COLUMN catalog.printing_variants.artwork_id IS '수록 그림이 확인된 경우에만 공통 그림 ID. 기존 자료에서 확인 불가하면 NULL';
COMMENT ON COLUMN catalog.artwork_sources.artwork_id IS '언어별 공식 CIID의 공통 그림 대응. 숫자 일치만으로 확정하지 않으며 미확인 NULL';
COMMENT ON COLUMN catalog.rarities.display_code IS '기존 DP 표시 코드. 미매핑 NULL이며 코드가 같아도 별도 레어도 종류일 수 있음';
DO $$ DECLARE role_name text; BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS (SELECT FROM pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON SCHEMA catalog, app FROM %I',role_name);
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA catalog, app FROM %I',role_name);
      EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA catalog, app FROM %I',role_name);
    END IF;
  END LOOP;
END $$;
CREATE INDEX printings_pack_cid ON catalog.card_printings(pid,locale,cid);
CREATE POLICY corrections_no_api_access ON catalog.catalog_corrections TO synapse_transition_api USING (false) WITH CHECK (false);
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
COMMIT;

BEGIN;
LOCK TABLE catalog.printing_variants,catalog.artwork_sources,catalog.rarities,catalog.rarity_labels IN SHARE ROW EXCLUSIVE MODE;
ALTER TABLE catalog.artwork_sources ADD COLUMN id bigint GENERATED ALWAYS AS IDENTITY,
 ADD COLUMN image_ciid integer, ADD COLUMN image_variant text;
ALTER TABLE catalog.artwork_sources DROP CONSTRAINT artwork_sources_pkey,
 ADD PRIMARY KEY(id), ADD CONSTRAINT artwork_sources_official_key UNIQUE(cid,locale,official_ciid),
 ADD CONSTRAINT artwork_sources_image_link CHECK (
 (image_ciid IS NULL AND image_variant IS NULL) OR
 (image_ciid IS NOT NULL AND image_variant IS NOT NULL AND image_ciid BETWEEN 1 AND 100
 AND (image_variant='base' OR (image_variant='jp' AND image_ciid=1))));
COMMENT ON COLUMN catalog.artwork_sources.image_ciid IS '수동 연결한 기존 이미지 파일의 CIID. 공식 CIID와 별개이며 미확정은 NULL';
COMMENT ON COLUMN catalog.artwork_sources.image_variant IS 'base는 접미사 없는 파일이며 검열 여부를 뜻하지 않음. jp는 _1_jp 파일. 직접 확인한 연결만 입력';
ALTER TABLE catalog.printing_variants ADD COLUMN artwork_source_id bigint REFERENCES catalog.artwork_sources;
DO $$ BEGIN
 IF EXISTS(SELECT FROM app.inventory_items i JOIN catalog.printing_variants v ON v.id=i.variant_id WHERE NOT v.is_active AND v.artwork_id IS NULL) THEN
  RAISE EXCEPTION 'UNRESOLVED_VARIANT_HAS_OWNERS';
 END IF;
END $$;
DELETE FROM catalog.printing_variants WHERE NOT is_active AND artwork_id IS NULL;
DO $$ BEGIN
 IF EXISTS(SELECT v.id FROM catalog.printing_variants v JOIN catalog.card_printings p ON p.id=v.printing_id
 LEFT JOIN catalog.artwork_sources s ON s.cid=p.cid AND s.locale=p.locale AND s.artwork_id=v.artwork_id
 GROUP BY v.id HAVING count(s.id)<>1) THEN RAISE EXCEPTION 'OFFICIAL_ARTWORK_SOURCE_AMBIGUOUS'; END IF;
END $$;
UPDATE catalog.printing_variants v SET artwork_source_id=s.id FROM catalog.card_printings p,catalog.artwork_sources s
 WHERE p.id=v.printing_id AND s.cid=p.cid AND s.locale=p.locale AND s.artwork_id=v.artwork_id;
ALTER TABLE catalog.printing_variants ALTER COLUMN artwork_source_id SET NOT NULL;

-- 공식 rarity 번호는 지역별 출처 속성이다. 일본 EXSE와 서구 Platinum Secret처럼 같은 번호라도 다른 종류가 있다.
ALTER TABLE catalog.rarity_labels ADD COLUMN display_code text, ADD COLUMN official_rid integer;
UPDATE catalog.rarity_labels l SET display_code=r.display_code,official_rid=r.official_rid FROM catalog.rarities r WHERE r.id=l.rarity_id;
-- 표기 정규화만 다른 기존 종류를 먼저 복원한다.
UPDATE catalog.rarities a SET official_rid=b.official_rid FROM catalog.rarities b
 WHERE a.official_rid IS NULL AND b.official_rid IS NOT NULL AND EXISTS(
 SELECT FROM catalog.rarity_labels x JOIN catalog.rarity_labels y ON y.locale=x.locale AND normalize(y.label,NFKC)=normalize(x.label,NFKC)
 WHERE x.rarity_id=a.id AND y.rarity_id=b.id);
UPDATE catalog.rarity_labels l SET official_rid=r.official_rid FROM catalog.rarities r WHERE r.id=l.rarity_id AND l.official_rid IS NULL;
CREATE TEMP TABLE rarity_merge ON COMMIT DROP AS SELECT id old_id,min(id) OVER(PARTITION BY
 CASE WHEN official_rid IS NULL THEN 'id:'||id::text ELSE 'rid:'||official_rid::text||
 CASE WHEN official_rid=15 THEN CASE WHEN display_code='EXSE' THEN ':ocg' ELSE ':tcg' END ELSE ':all' END END) keep_id FROM catalog.rarities;
INSERT INTO catalog.rarity_labels(rarity_id,locale,label,is_preferred,display_code,official_rid)
 SELECT m.keep_id,l.locale,l.label,false,l.display_code,l.official_rid FROM catalog.rarity_labels l JOIN rarity_merge m ON m.old_id=l.rarity_id
 WHERE m.old_id<>m.keep_id ON CONFLICT(rarity_id,locale,label) DO NOTHING;
DELETE FROM catalog.rarity_labels l USING rarity_merge m WHERE l.rarity_id=m.old_id AND m.old_id<>m.keep_id;
WITH ranked AS(SELECT rarity_id,locale,label,row_number() OVER(PARTITION BY rarity_id,locale ORDER BY is_preferred DESC,label) n FROM catalog.rarity_labels)
 UPDATE catalog.rarity_labels l SET is_preferred=(r.n=1) FROM ranked r WHERE l.rarity_id=r.rarity_id AND l.locale=r.locale AND l.label=r.label;
UPDATE catalog.printing_variants v SET rarity_id=m.keep_id FROM rarity_merge m WHERE v.rarity_id=m.old_id AND m.old_id<>m.keep_id;
DELETE FROM catalog.rarities r USING rarity_merge m WHERE r.id=m.old_id AND m.old_id<>m.keep_id;
CREATE UNIQUE INDEX rarity_labels_official_source ON catalog.rarity_labels(locale,official_rid) WHERE is_preferred AND official_rid IS NOT NULL;
ALTER TABLE catalog.rarities DROP COLUMN official_rid;

CREATE OR REPLACE FUNCTION catalog.check_variant_card() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM catalog.card_printings p JOIN catalog.artwork_sources s ON s.cid=p.cid AND s.locale=p.locale
 WHERE p.id=NEW.printing_id AND s.id=NEW.artwork_source_id) THEN RAISE EXCEPTION 'PRINTING_ARTWORK_SOURCE_MISMATCH' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
ALTER TABLE catalog.printing_variants DROP COLUMN artwork_id,
 ADD CONSTRAINT printing_variants_source_unique UNIQUE(printing_id,rarity_id,artwork_source_id);
CREATE INDEX variants_source ON catalog.printing_variants(artwork_source_id,printing_id) WHERE is_active;
ALTER TABLE catalog.artworks DROP COLUMN fingerprint,DROP COLUMN image_object,DROP COLUMN image_sha256;
DELETE FROM catalog.catalog_corrections WHERE operation='map_artwork' AND (target ? 'fingerprint' OR target ? 'fingerprints');
GRANT USAGE,SELECT ON SEQUENCE catalog.artwork_sources_id_seq TO synapse_transition_crawler;
REVOKE INSERT,UPDATE ON catalog.artwork_sources,catalog.artworks FROM synapse_transition_crawler;
GRANT INSERT(cid,locale,official_ciid),UPDATE(official_ciid) ON catalog.artwork_sources TO synapse_transition_crawler;
CREATE FUNCTION catalog.protect_official_artwork_source() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF OLD.cid IS DISTINCT FROM NEW.cid OR OLD.locale IS DISTINCT FROM NEW.locale OR OLD.official_ciid IS DISTINCT FROM NEW.official_ciid THEN
  RAISE EXCEPTION 'OFFICIAL_ARTWORK_IDENTITY_IMMUTABLE' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER artwork_source_identity BEFORE UPDATE OF cid,locale,official_ciid ON catalog.artwork_sources
 FOR EACH ROW EXECUTE FUNCTION catalog.protect_official_artwork_source();
CREATE FUNCTION catalog.touch_artwork_source_card() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 UPDATE catalog.cards SET revision=revision+1,updated_at=now() WHERE cid=NEW.cid;
 RETURN NEW;
END $$;
CREATE TRIGGER artwork_source_revision AFTER UPDATE OF image_ciid,image_variant,artwork_id ON catalog.artwork_sources
 FOR EACH ROW WHEN (OLD.image_ciid IS DISTINCT FROM NEW.image_ciid OR OLD.image_variant IS DISTINCT FROM NEW.image_variant OR OLD.artwork_id IS DISTINCT FROM NEW.artwork_id)
 EXECUTE FUNCTION catalog.touch_artwork_source_card();
COMMIT;

BEGIN;
-- 호출자는 GCS의 실제 기존 파일 목록에서 확인한 CIID만 전달한다.
-- 이 함수는 기존 수동 연결/공식 출처/그룹/_jp를 바꾸는 인터페이스가 아니다.
CREATE FUNCTION catalog.link_existing_images(p_cid integer,p_ciids integer[])
RETURNS TABLE(source_id bigint) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF p_cid IS NULL OR p_cid<1 OR p_ciids IS NULL OR cardinality(p_ciids)>1024
    OR EXISTS(SELECT FROM unnest(p_ciids) n WHERE n IS NULL OR n<1) THEN
  RAISE EXCEPTION 'INVALID_EXISTING_IMAGE_INPUT' USING ERRCODE='22023';
 END IF;
 RETURN QUERY UPDATE catalog.artwork_sources s
 SET image_ciid=s.official_ciid,image_variant='base'
 WHERE s.cid=p_cid AND s.official_ciid=ANY(p_ciids)
 AND s.image_ciid IS NULL AND s.image_variant IS NULL
 RETURNING s.id;
END $$;
REVOKE ALL ON FUNCTION catalog.link_existing_images(integer,integer[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalog.link_existing_images(integer,integer[]) TO synapse_transition_crawler;
COMMENT ON FUNCTION catalog.link_existing_images(integer,integer[]) IS '크롤러 전용: 실제 기존 GCS 파일을 확인한 동일 CIID의 빈 이미지 연결만 base로 채움. 기존 수동값/공식키/그룹 변경 불가.';
COMMIT;
