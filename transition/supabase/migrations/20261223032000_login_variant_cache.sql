BEGIN;
-- 공개 판본만 저장한다. 수록의 CID 변경은 복합 FK로 같은 트랜잭션에서 반영한다.
CREATE TABLE catalog.login_variants_v1 (
  id bigint PRIMARY KEY REFERENCES catalog.printing_variants(id) ON UPDATE CASCADE ON DELETE CASCADE,
  printing_id bigint NOT NULL, artwork_source_id bigint NOT NULL, cid integer NOT NULL,
  rarity_id integer NOT NULL, is_active boolean NOT NULL,
  FOREIGN KEY (printing_id,cid) REFERENCES catalog.card_printings(id,cid) ON UPDATE CASCADE ON DELETE CASCADE
);
CREATE INDEX login_variants_printing ON catalog.login_variants_v1(printing_id);
ALTER TABLE catalog.login_variants_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON catalog.login_variants_v1 FROM PUBLIC, synapse_transition_crawler;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['synapse_transition_api','synapse_transition_prod'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON catalog.login_variants_v1 FROM %I',r);
      EXECUTE format('GRANT SELECT ON catalog.login_variants_v1 TO %I',r);
      EXECUTE format('CREATE POLICY %I ON catalog.login_variants_v1 FOR SELECT TO %I USING (true)',r,r);
    END IF;
  END LOOP;
END $$;

CREATE FUNCTION catalog.sync_login_variant_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  INSERT INTO catalog.login_variants_v1(id,printing_id,artwork_source_id,cid,rarity_id,is_active)
    SELECT NEW.id,NEW.printing_id,NEW.artwork_source_id,p.cid,NEW.rarity_id,NEW.is_active
    FROM catalog.card_printings p WHERE p.id=NEW.printing_id
  ON CONFLICT(id) DO UPDATE SET printing_id=excluded.printing_id,artwork_source_id=excluded.artwork_source_id,
    cid=excluded.cid,rarity_id=excluded.rarity_id,is_active=excluded.is_active;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION catalog.sync_login_variant_v1() FROM PUBLIC;
CREATE TRIGGER login_variant_insert AFTER INSERT ON catalog.printing_variants
 FOR EACH ROW EXECUTE FUNCTION catalog.sync_login_variant_v1();
CREATE TRIGGER login_variant_update AFTER UPDATE ON catalog.printing_variants
 FOR EACH ROW WHEN ((OLD.printing_id,OLD.artwork_source_id,OLD.rarity_id,OLD.is_active)
    IS DISTINCT FROM (NEW.printing_id,NEW.artwork_source_id,NEW.rarity_id,NEW.is_active))
 EXECUTE FUNCTION catalog.sync_login_variant_v1();
INSERT INTO catalog.login_variants_v1(id,printing_id,artwork_source_id,cid,rarity_id,is_active)
  SELECT v.id,v.printing_id,v.artwork_source_id,p.cid,v.rarity_id,v.is_active
  FROM catalog.printing_variants v JOIN catalog.card_printings p ON p.id=v.printing_id;
ANALYZE catalog.login_variants_v1;
COMMIT;
