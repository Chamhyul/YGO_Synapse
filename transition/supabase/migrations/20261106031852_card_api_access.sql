BEGIN;

CREATE ROLE synapse_card_api_runtime NOLOGIN NOBYPASSRLS;
CREATE ROLE synapse_card_api_manager NOLOGIN NOBYPASSRLS;
CREATE TABLE app.card_api_keys (
  key_id text PRIMARY KEY CHECK (key_id ~ '^[0-9a-f]{24}$'),
  policy jsonb NOT NULL CHECK (jsonb_typeof(policy) = 'object'),
  usage jsonb CHECK (jsonb_typeof(usage) = 'object'),
  cors_origins text[]
);
CREATE INDEX card_api_cors_origins_idx ON app.card_api_keys USING gin (cors_origins);
CREATE TABLE app.card_api_cutover (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  run_id text NOT NULL CHECK (run_id ~ '^[0-9a-f]{32}$'),
  backend text NOT NULL CHECK (backend IN ('legacy', 'rtdb')),
  epoch bigint NOT NULL CHECK (epoch > 0),
  imported integer NOT NULL CHECK (imported >= 0)
);
ALTER TABLE app.card_api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.card_api_cutover ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.card_api_keys, app.card_api_cutover FROM PUBLIC;
DO $$
DECLARE api_role text;
BEGIN
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role')
  LOOP
    EXECUTE format('REVOKE ALL ON app.card_api_keys, app.card_api_cutover FROM %I', api_role);
  END LOOP;
END $$;
GRANT USAGE ON SCHEMA app TO synapse_card_api_runtime, synapse_card_api_manager;
GRANT SELECT, UPDATE (usage) ON app.card_api_keys TO synapse_card_api_runtime;
GRANT SELECT, INSERT, UPDATE ON app.card_api_keys TO synapse_card_api_manager;
GRANT SELECT, INSERT ON app.card_api_cutover TO synapse_card_api_manager;
CREATE POLICY card_api_runtime ON app.card_api_keys TO synapse_card_api_runtime USING (true) WITH CHECK (true);
CREATE POLICY card_api_manager ON app.card_api_keys TO synapse_card_api_manager USING (true) WITH CHECK (true);
CREATE POLICY card_api_cutover_manager ON app.card_api_cutover TO synapse_card_api_manager USING (true) WITH CHECK (true);

COMMIT;
