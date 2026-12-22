BEGIN;

-- 공개 정보만 저장한다. NULL은 원본과 같은 트랜잭션에서 무효화된 재생성 작업이다.
CREATE TABLE catalog.login_cards_v1 (
  cid integer PRIMARY KEY REFERENCES catalog.cards(cid) ON DELETE CASCADE ON UPDATE CASCADE,
  payload json
);
CREATE INDEX login_cards_pending ON catalog.login_cards_v1(cid) WHERE payload IS NULL;
ALTER TABLE catalog.login_cards_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON catalog.login_cards_v1 FROM PUBLIC, synapse_transition_api, synapse_transition_crawler;
CREATE POLICY login_cards_read ON catalog.login_cards_v1 FOR SELECT TO synapse_transition_api USING (true);
GRANT SELECT ON catalog.login_cards_v1 TO synapse_transition_api;
DO $$
BEGIN
  IF to_regrole('synapse_transition_prod') IS NOT NULL THEN
    REVOKE ALL ON catalog.login_cards_v1 FROM synapse_transition_prod;
    GRANT SELECT ON catalog.login_cards_v1 TO synapse_transition_prod;
    CREATE POLICY login_cards_prod_read ON catalog.login_cards_v1 FOR SELECT TO synapse_transition_prod USING (true);
  END IF;
END $$;

CREATE FUNCTION catalog.invalidate_login_card_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  previous_id integer;
  current_id integer;
BEGIN
  IF TG_TABLE_NAME='printing_variants' THEN
    IF TG_OP <> 'INSERT' THEN
      SELECT cid INTO previous_id FROM catalog.artwork_sources WHERE id=OLD.artwork_source_id;
    END IF;
    IF TG_OP <> 'DELETE' THEN
      SELECT cid INTO current_id FROM catalog.artwork_sources WHERE id=NEW.artwork_source_id;
    END IF;
  ELSE
    IF TG_OP <> 'INSERT' THEN previous_id := OLD.cid; END IF;
    IF TG_OP <> 'DELETE' THEN current_id := NEW.cid; END IF;
  END IF;
  INSERT INTO catalog.login_cards_v1 AS target(cid)
    SELECT cid FROM catalog.cards WHERE cid IN (previous_id,current_id) ORDER BY cid
    ON CONFLICT(cid) DO UPDATE SET payload=NULL WHERE target.payload IS NOT NULL;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION catalog.invalidate_login_card_v1() FROM PUBLIC;

CREATE TRIGGER login_card_change AFTER INSERT OR UPDATE ON catalog.cards
  FOR EACH ROW EXECUTE FUNCTION catalog.invalidate_login_card_v1();
CREATE TRIGGER login_name_change AFTER INSERT OR DELETE OR UPDATE OF cid,locale,name ON catalog.card_localizations
  FOR EACH ROW EXECUTE FUNCTION catalog.invalidate_login_card_v1();
CREATE TRIGGER login_number_change AFTER INSERT OR DELETE OR UPDATE OF cid,number ON catalog.card_printings
  FOR EACH ROW EXECUTE FUNCTION catalog.invalidate_login_card_v1();
CREATE TRIGGER login_source_change AFTER INSERT OR DELETE OR UPDATE ON catalog.artwork_sources
  FOR EACH ROW EXECUTE FUNCTION catalog.invalidate_login_card_v1();
CREATE TRIGGER login_variant_change AFTER INSERT OR DELETE OR UPDATE OF artwork_source_id,is_active ON catalog.printing_variants
  FOR EACH ROW EXECUTE FUNCTION catalog.invalidate_login_card_v1();

-- 따로 커밋하는 작은 묶음. 먼저 잠근 뒤 다음 명령에서 원본을 읽어 동시 변경을 놓치지 않는다.
CREATE FUNCTION catalog.refresh_login_cards_v1() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  ids integer[];
  refreshed integer;
BEGIN
  SELECT array_agg(cid) INTO ids FROM (
    SELECT cid FROM catalog.login_cards_v1 WHERE payload IS NULL
    ORDER BY cid LIMIT 256 FOR UPDATE SKIP LOCKED
  ) pending;
  IF ids IS NULL THEN RETURN 0; END IF;

  -- public/backend/inventory-state.js의 columns 순서. 팩·레어도는 보유 ID로 실시간 조회한다.
  UPDATE catalog.login_cards_v1 cache SET payload=json_build_array(
    json_build_array(c.cid::text,NULL,c.card_type,c.atk,c.def,c.properties,c.lv,c.attribute,c.race,c.pendulum_scale,c.revision::text),
    COALESCE((SELECT json_agg(json_build_array(s.cid::text,s.id::text,s.locale,
      coalesce(s.display_ciid,s.official_ciid),s.artwork_id::text,s.image_ciid,s.image_variant,
      EXISTS(SELECT FROM catalog.printing_variants v WHERE v.artwork_source_id=s.id AND v.is_active))
      ORDER BY s.id) FROM catalog.artwork_sources s WHERE s.cid=c.cid),'[]'),
    COALESCE((SELECT json_agg(json_build_array(l.cid::text,l.locale,l.name) ORDER BY l.locale)
      FROM catalog.card_localizations l WHERE l.cid=c.cid),'[]'),
    COALESCE((SELECT json_agg(json_build_array(c.cid::text,n.number,n.total) ORDER BY n.number)
      FROM (SELECT number,count(*)::text total FROM catalog.card_printings
        WHERE cid=c.cid AND number IS NOT NULL GROUP BY number) n),'[]')
  ) FROM catalog.cards c WHERE cache.cid=c.cid AND cache.cid=ANY(ids);
  GET DIAGNOSTICS refreshed = ROW_COUNT;
  RETURN refreshed;
END $$;
REVOKE ALL ON FUNCTION catalog.refresh_login_cards_v1() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalog.refresh_login_cards_v1() TO synapse_transition_crawler;

-- 마이그레이션 중에는 전체 집계로 원본 쓰기를 오래 막지 않는다.
INSERT INTO catalog.login_cards_v1(cid) SELECT cid FROM catalog.cards;
COMMIT;
