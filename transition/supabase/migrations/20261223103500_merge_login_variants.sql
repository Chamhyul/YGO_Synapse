BEGIN;
SET LOCAL lock_timeout = '3s';

-- 기존 판본과 수록을 같은 시점에 고정한다. 불일치 시 교체 전체를 취소한다.
LOCK TABLE catalog.card_printings IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE catalog.printing_variants, catalog.login_variants_v1 IN ACCESS EXCLUSIVE MODE;

-- 대량 UPDATE로 이전 행과 인덱스가 남지 않도록 테이블 재작성 중에 CID를 채운다.
CREATE FUNCTION pg_temp.lookup_printing_cid(bigint) RETURNS integer
LANGUAGE sql STABLE STRICT SET search_path=pg_catalog AS $$
  SELECT cid FROM catalog.card_printings WHERE id=$1
$$;
ALTER TABLE catalog.printing_variants ADD COLUMN login_cid bigint;
ALTER TABLE catalog.printing_variants
  ALTER COLUMN login_cid TYPE integer USING pg_temp.lookup_printing_cid(printing_id),
  ALTER COLUMN login_cid SET NOT NULL;
DROP FUNCTION pg_temp.lookup_printing_cid(bigint);

DO $$
BEGIN
  IF EXISTS (
    SELECT FROM catalog.printing_variants v FULL JOIN catalog.login_variants_v1 l ON l.id=v.id
    WHERE (v.id,v.printing_id,v.artwork_source_id,v.login_cid,v.rarity_id,v.is_active)
      IS DISTINCT FROM (l.id,l.printing_id,l.artwork_source_id,l.cid,l.rarity_id,l.is_active)
  ) THEN RAISE EXCEPTION 'LOGIN_VARIANT_MISMATCH'; END IF;
END $$;

-- 기존 printing_id 단독 FK의 삭제 제한을 유지한다.
ALTER TABLE catalog.printing_variants ADD CONSTRAINT printing_variants_login_cid_fk
  FOREIGN KEY (printing_id,login_cid) REFERENCES catalog.card_printings(id,cid) ON UPDATE CASCADE;
CREATE FUNCTION catalog.set_variant_login_cid() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  SELECT cid INTO STRICT NEW.login_cid FROM catalog.card_printings WHERE id=NEW.printing_id;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION catalog.set_variant_login_cid() FROM PUBLIC;
CREATE TRIGGER set_variant_login_cid BEFORE INSERT OR UPDATE OF printing_id
  ON catalog.printing_variants FOR EACH ROW EXECUTE FUNCTION catalog.set_variant_login_cid();

DROP TRIGGER login_variant_insert ON catalog.printing_variants;
DROP TRIGGER login_variant_update ON catalog.printing_variants;
DROP FUNCTION catalog.sync_login_variant_v1();
DROP TABLE catalog.login_variants_v1 RESTRICT;

-- 기존 API의 열 순서와 조회 권한을 보존하고 호출자에게 원본 RLS를 적용한다.
CREATE VIEW catalog.login_variants_v1 WITH (security_invoker=true) AS
  SELECT id,printing_id,artwork_source_id,login_cid AS cid,rarity_id,is_active
  FROM catalog.printing_variants;
REVOKE ALL ON catalog.login_variants_v1 FROM PUBLIC, synapse_transition_crawler;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['synapse_transition_api','synapse_transition_prod'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      IF NOT has_table_privilege(r,'catalog.printing_variants','SELECT') THEN
        RAISE EXCEPTION 'MISSING_VARIANT_ACCESS';
      END IF;
      EXECUTE format('REVOKE ALL ON catalog.login_variants_v1 FROM %I',r);
      EXECUTE format('GRANT SELECT ON catalog.login_variants_v1 TO %I',r);
    END IF;
  END LOOP;
END $$;
ANALYZE catalog.printing_variants;
COMMIT;
