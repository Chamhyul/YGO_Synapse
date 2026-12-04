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
  is_detail_mode boolean NOT NULL DEFAULT false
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
COMMIT;
