-- 한 글자 초성 검색의 앞부분 후보를 첫 한글 음절 범위로 찾는다.
CREATE INDEX IF NOT EXISTS card_localizations_initial_prefix_cid
  ON catalog.card_localizations ((left(lower(regexp_replace(name,'[[:space:]]','','g')), 1) COLLATE "C"), cid)
  WHERE left(lower(regexp_replace(name,'[[:space:]]','','g')), 1) COLLATE "C" BETWEEN '가' AND '힣';
