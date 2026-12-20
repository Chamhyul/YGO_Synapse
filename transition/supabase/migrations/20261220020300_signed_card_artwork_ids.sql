BEGIN;

-- 특수 카드에는 음수 CID를, 기존 카드의 별도 도안에는 음수 CIID를 쓸 수 있다.
-- 기존 공식 키의 변경 금지 트리거, 인쇄 지역 일치 검사와 구형 파일 번호는 유지한다.
ALTER TABLE catalog.cards
  DROP CONSTRAINT cards_cid_check,
  ADD CONSTRAINT cards_cid_check CHECK (cid <> 0);
ALTER TABLE catalog.artwork_sources
  DROP CONSTRAINT artwork_sources_official_ciid_check,
  ADD CONSTRAINT artwork_sources_official_ciid_check CHECK (official_ciid <> 0);

-- 공식 목록에 없는 수동 인쇄는 같은 카드의 정기 수집 시에도 보존한다.
ALTER TABLE catalog.printing_variants
  ADD COLUMN is_manual boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN catalog.printing_variants.is_manual IS
  '공식 수집 대상과 별도로 등록한 인쇄. 공식 목록에서 빠져도 자동 비활성화하지 않는다.';

-- 검수 기능을 설치하지 않은 로컬 카탈로그에서도 카드와 인쇄를 사용할 수 있다.
DO $migration$
BEGIN
  IF to_regclass('artwork.published') IS NOT NULL THEN
    ALTER TABLE artwork.published
      DROP CONSTRAINT published_key_check,
      ADD CONSTRAINT published_key_check CHECK (
        CASE WHEN key ~ '^-?[1-9][0-9]{0,9}:(ko|ja|en|ae|cn|de|es|fr|it|pt):-?[1-9][0-9]{0,9}$'
          THEN split_part(key, ':', 1)::bigint BETWEEN -2147483648 AND 2147483647
           AND split_part(key, ':', 3)::bigint BETWEEN -2147483648 AND 2147483647
          ELSE false END
      );
  END IF;
END;
$migration$;
COMMIT;
