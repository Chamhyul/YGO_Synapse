BEGIN;

-- 추가 도안과 공식 연결의 교체를 구별한다. 교체할 때만 원본을 명시한다.
ALTER TABLE catalog.printing_variants
  ADD COLUMN replaced_source_id bigint REFERENCES catalog.artwork_sources(id),
  ADD CONSTRAINT printing_variants_manual_replacement CHECK (
    replaced_source_id IS NULL OR (is_manual AND replaced_source_id <> artwork_source_id)
  );
COMMENT ON COLUMN catalog.printing_variants.replaced_source_id IS
  '같은 인쇄·레어도에서 이 수동 도안이 대신하는 원래 지역 소스 ID. 추가 도안은 NULL.';
CREATE UNIQUE INDEX printing_variants_active_replacement
  ON catalog.printing_variants (replaced_source_id, printing_id, rarity_id)
  WHERE replaced_source_id IS NOT NULL AND is_active;

CREATE FUNCTION catalog.check_replaced_source()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM catalog.card_printings p
    JOIN catalog.artwork_sources s ON s.cid=p.cid AND s.locale=p.locale
    WHERE p.id=NEW.printing_id AND s.id=NEW.replaced_source_id
  ) THEN RAISE EXCEPTION 'REPLACED_ARTWORK_SOURCE_MISMATCH' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION catalog.check_replaced_source() FROM PUBLIC;
CREATE TRIGGER variant_replaced_source BEFORE INSERT OR UPDATE OF printing_id,replaced_source_id
  ON catalog.printing_variants FOR EACH ROW WHEN (NEW.replaced_source_id IS NOT NULL)
  EXECUTE FUNCTION catalog.check_replaced_source();

COMMIT;
