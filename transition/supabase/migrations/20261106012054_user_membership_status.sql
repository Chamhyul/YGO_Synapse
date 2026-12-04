BEGIN;

-- 기존 UID에 연결하는 조회용 상태. 행이 없으면 이관·검증 여부가 확인되지 않은 상태다.
CREATE TABLE app.user_memberships (
  user_id text PRIMARY KEY REFERENCES app.user_subjects(user_id) ON DELETE CASCADE,
  provider text CHECK (provider IN ('youtube','discord')),
  status text NOT NULL CHECK (status IN ('active','none')),
  level_name text,
  CHECK (level_name IS NULL OR length(btrim(level_name)) BETWEEN 1 AND 100),
  CHECK (status <> 'active' OR (provider IS NOT NULL AND level_name IS NOT NULL))
);

ALTER TABLE app.user_memberships ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.user_memberships FROM PUBLIC;
CREATE POLICY own_membership ON app.user_memberships FOR SELECT TO synapse_transition_api
  USING (user_id=(select app.current_uid()));
GRANT SELECT ON app.user_memberships TO synapse_transition_api;

COMMIT;
