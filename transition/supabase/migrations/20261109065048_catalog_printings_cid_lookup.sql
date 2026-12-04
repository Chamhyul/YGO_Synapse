-- 번호 상태를 제한하는 부분 인덱스와 달리 모든 수록 상태의 정확 CID 조회를 지원한다.
-- 사용자 행·RLS·역할·기존 인덱스를 변경하지 않는다.
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';
CREATE INDEX IF NOT EXISTS card_printings_cid_lookup ON catalog.card_printings (cid);
