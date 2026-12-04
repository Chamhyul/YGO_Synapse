-- 페이지별 온보딩 상태만 확장한다. 기존 설정·RLS·권한은 유지한다.
ALTER TABLE app.user_preferences
  ADD COLUMN onboarding jsonb NOT NULL DEFAULT '{}'
  CHECK (jsonb_typeof(onboarding) = 'object'
    AND onboarding - ARRAY['home','add','move','discard','inventory'] = '{}'::jsonb);
