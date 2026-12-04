-- 개인 읽음 상태만 확장한다. 기존 사용자 행·RLS·권한·설정은 유지한다.
ALTER TABLE app.user_preferences
  ADD COLUMN read_notices text[] NOT NULL DEFAULT '{}'
  CHECK (cardinality(read_notices) <= 8 AND array_position(read_notices, NULL) IS NULL);
