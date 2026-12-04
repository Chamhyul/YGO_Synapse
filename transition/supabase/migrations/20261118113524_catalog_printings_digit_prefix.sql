-- 한 자리 숫자 자동완성의 앞부분 후보를 CID순으로 읽는다.
-- C 정렬을 명시해 DB의 언어별 정렬 규칙에 상관없이 ASCII 첫 글자만 비교한다.
CREATE INDEX IF NOT EXISTS card_printings_digit_prefix_cid
  ON catalog.card_printings ((left(number, 1) COLLATE "C"), cid)
  WHERE number IS NOT NULL AND left(number, 1) COLLATE "C" BETWEEN '0' AND '9';
