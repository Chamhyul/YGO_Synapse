BEGIN;

CREATE ROLE synapse_admin_session_store NOLOGIN NOBYPASSRLS;
CREATE TABLE app.admin_web_sessions (
  session_key text PRIMARY KEY CHECK (session_key ~ '^[a-f0-9]{64}$'),
  user_id text NOT NULL CHECK (length(user_id) BETWEEN 1 AND 128),
  last_activity bigint NOT NULL CHECK (last_activity >= 0),
  expires_at bigint NOT NULL CHECK (expires_at > last_activity)
);

ALTER TABLE app.admin_web_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.admin_web_sessions FROM PUBLIC;
DO $$
DECLARE api_role text;
BEGIN
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role')
  LOOP
    EXECUTE format('REVOKE ALL ON app.admin_web_sessions FROM %I', api_role);
  END LOOP;
END $$;
CREATE POLICY manage_admin_sessions ON app.admin_web_sessions TO synapse_admin_session_store
  USING (true) WITH CHECK (true);
GRANT USAGE ON SCHEMA app TO synapse_admin_session_store;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.admin_web_sessions TO synapse_admin_session_store;

COMMIT;
