-- 빈 작업 폴더에서 psql -X -f 로 실행한다. 공개 카탈로그의 같은 시점만 읽는다.
-- 발매 예정·미상일은 정렬에 쓰지 않는다. 정정 전 번호만 남은 비활성 인쇄는 추천하지 않는다.
\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '60s';
SET LOCAL TIME ZONE 'Asia/Seoul';
SET LOCAL DateStyle = 'ISO, YMD';

COPY (
    SELECT DISTINCT l.name COLLATE "C" AS value, l.cid
    FROM catalog.card_localizations l
    WHERE EXISTS (
        SELECT FROM catalog.card_printings p
        JOIN catalog.printing_variants v ON v.printing_id = p.id
        WHERE p.cid = l.cid AND v.is_active
    )
    ORDER BY value, l.cid
) TO STDOUT WITH (FORMAT csv, HEADER true)
\g names.csv

COPY (
    SELECT c.cid, c.card_type AS "cardType"
    FROM catalog.cards c
    WHERE EXISTS (
        SELECT FROM catalog.card_printings p
        JOIN catalog.printing_variants v ON v.printing_id = p.id
        WHERE p.cid = c.cid AND v.is_active
    )
    ORDER BY c.cid
) TO STDOUT WITH (FORMAT csv, HEADER true)
\g card_types.csv

COPY (
    SELECT DISTINCT p.number COLLATE "C" AS value, p.cid
    FROM catalog.card_printings p
    JOIN catalog.printing_variants v ON v.printing_id = p.id
    WHERE p.number IS NOT NULL AND v.is_active
    ORDER BY value, p.cid
) TO STDOUT WITH (FORMAT csv, HEADER true)
\g numbers.csv

-- 공식 목록이 발매일 미상에 쓰는 1990-01-01은 제외한다.
COPY (
    SELECT p.cid, max(k.release_date) AS "releaseDate"
    FROM catalog.card_printings p
    JOIN catalog.packs k USING (pid, locale)
    JOIN catalog.printing_variants v ON v.printing_id = p.id
    WHERE v.is_active AND k.release_date <> DATE '1990-01-01' AND k.release_date <= CURRENT_DATE
    GROUP BY p.cid ORDER BY p.cid
) TO STDOUT WITH (FORMAT csv, HEADER true)
\g release_names.csv

COPY (
    SELECT p.number COLLATE "C" AS value, p.cid, max(k.release_date) AS "releaseDate"
    FROM catalog.card_printings p
    JOIN catalog.packs k USING (pid, locale)
    JOIN catalog.printing_variants v ON v.printing_id = p.id
    WHERE p.number IS NOT NULL AND v.is_active
        AND k.release_date <> DATE '1990-01-01' AND k.release_date <= CURRENT_DATE
    GROUP BY value, p.cid ORDER BY value, p.cid
) TO STDOUT WITH (FORMAT csv, HEADER true)
\g release_numbers.csv
COMMIT;
