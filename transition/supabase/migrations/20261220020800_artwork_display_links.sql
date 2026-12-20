BEGIN;

-- 원천 키와 소스 ID를 유지하면서 서비스에서 지정한 구판·신판 번호를 따로 관리한다.
ALTER TABLE catalog.artwork_sources ADD COLUMN display_ciid integer
  CHECK (display_ciid <> 0);
CREATE UNIQUE INDEX artwork_sources_display_key
  ON catalog.artwork_sources (cid, locale, (coalesce(display_ciid, official_ciid)));
COMMENT ON COLUMN catalog.artwork_sources.display_ciid IS
  '같은 지역의 공식 CIID와 표시 번호가 다를 때만 지정한다.';
CREATE TRIGGER artwork_display_revision AFTER UPDATE OF display_ciid ON catalog.artwork_sources
  FOR EACH ROW WHEN (OLD.display_ciid IS DISTINCT FROM NEW.display_ciid)
  EXECUTE FUNCTION catalog.touch_artwork_source_card();

-- 수집기는 직접 지역 예외를 만들 수 없다. 수동 지정도 다른 카드의 원화는 사용할 수 없다.
REVOKE INSERT, UPDATE ON catalog.printing_variants FROM synapse_transition_crawler;
GRANT INSERT (printing_id, rarity_id, artwork_source_id, is_active), UPDATE (is_active)
  ON catalog.printing_variants TO synapse_transition_crawler;
CREATE OR REPLACE FUNCTION catalog.check_variant_card()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM catalog.card_printings p JOIN catalog.artwork_sources s ON s.cid=p.cid
    WHERE p.id=NEW.printing_id AND s.id=NEW.artwork_source_id
      AND (s.locale=p.locale OR NEW.is_manual)
  ) THEN RAISE EXCEPTION 'PRINTING_ARTWORK_SOURCE_MISMATCH' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

-- 인쇄와 소스 ID를 그대로 둔 채 수동 지정만 해제할 때도 지역을 다시 검사한다.
CREATE OR REPLACE TRIGGER variant_card BEFORE INSERT OR UPDATE ON catalog.printing_variants
  FOR EACH ROW EXECUTE FUNCTION catalog.check_variant_card();

COMMIT;
