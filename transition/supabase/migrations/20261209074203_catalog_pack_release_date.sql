ALTER TABLE catalog.packs ADD COLUMN release_date date;

COMMENT ON COLUMN catalog.packs.release_date IS '공식 발매일 목록의 PID·로캘별 날짜. 예정일을 포함하며 미확인은 NULL.';
