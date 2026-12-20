BEGIN;
-- 잘못 수록된 CID도 기존 판본 및 보유 참조를 보존하기 위해 물리적으로 삭제하지 않는다.
ALTER TABLE catalog.pack_cards ADD COLUMN is_listed boolean NOT NULL DEFAULT true;
COMMENT ON COLUMN catalog.pack_cards.is_listed IS
  '팩 목록 수록 여부. 수동으로 제외한 과거 인쇄는 원본 키와 판본 이력을 유지한다.';
COMMIT;
