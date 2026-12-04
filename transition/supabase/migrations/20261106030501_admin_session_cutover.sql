BEGIN;

CREATE ROLE synapse_admin_session_importer NOLOGIN NOBYPASSRLS;
CREATE TABLE app.admin_session_cutover (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  source_run_id text NOT NULL CHECK (source_run_id ~ '^[a-f0-9]{32}$'),
  source text NOT NULL CHECK (source IN ('legacy', 'rtdb')),
  source_epoch bigint NOT NULL CHECK (source_epoch > 0),
  imported integer NOT NULL CHECK (imported >= 0),
  sealed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE app.admin_session_cutover ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.admin_session_cutover FROM PUBLIC;
DO $$
DECLARE api_role text;
BEGIN
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role')
  LOOP
    EXECUTE format('REVOKE ALL ON app.admin_session_cutover FROM %I', api_role);
  END LOOP;
END $$;

GRANT USAGE ON SCHEMA app TO synapse_admin_session_importer;
GRANT SELECT, INSERT ON app.admin_session_cutover TO synapse_admin_session_importer;
CREATE POLICY read_admin_session_cutover ON app.admin_session_cutover FOR SELECT TO synapse_admin_session_importer USING (true);
CREATE POLICY seal_admin_session_cutover ON app.admin_session_cutover FOR INSERT TO synapse_admin_session_importer WITH CHECK (true);
-- UPDATE 권한은 테이블 잠금에 필요하다. 이 역할에 행 갱신 정책은 부여하지 않는다.
GRANT SELECT, INSERT, UPDATE ON app.admin_web_sessions TO synapse_admin_session_importer;
CREATE POLICY read_cutover_sessions ON app.admin_web_sessions FOR SELECT TO synapse_admin_session_importer USING (true);
CREATE POLICY insert_cutover_sessions ON app.admin_web_sessions FOR INSERT TO synapse_admin_session_importer
  WITH CHECK (NOT EXISTS (SELECT 1 FROM app.admin_session_cutover));

COMMIT;
