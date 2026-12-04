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
