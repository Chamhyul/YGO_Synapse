-- 기존 완료 기록은 유지하고 위치·검색·환경 설정 키를 허용한다.
ALTER TABLE app.user_preferences
  DROP CONSTRAINT user_preferences_onboarding_check,
  ADD CONSTRAINT user_preferences_onboarding_check CHECK (
    jsonb_typeof(onboarding) = 'object'
    AND onboarding - ARRAY['home','add','move','discard','location','inventory','search','settings'] = '{}'::jsonb
  );
