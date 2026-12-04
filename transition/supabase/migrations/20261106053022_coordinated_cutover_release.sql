BEGIN;
CREATE ROLE synapse_cutover_gate_reader NOLOGIN NOBYPASSRLS;
CREATE ROLE synapse_cutover_releaser NOLOGIN NOBYPASSRLS;
GRANT USAGE ON SCHEMA app TO synapse_cutover_gate_reader;
GRANT synapse_cutover_gate_reader TO synapse_transition_api, synapse_cutover_releaser;

CREATE TABLE app.transition_release (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  run_id text NOT NULL CHECK (run_id ~ '^[a-f0-9]{32}$'),
  backend text NOT NULL CHECK (backend IN ('legacy','rtdb')),
  epoch bigint NOT NULL CHECK (epoch > 0),
  review_digest text NOT NULL CHECK (review_digest ~ '^[a-f0-9]{64}$')
);
ALTER TABLE app.transition_release ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.transition_release FROM PUBLIC;
GRANT SELECT (singleton,run_id,backend,epoch) ON app.transition_release TO synapse_cutover_gate_reader;
GRANT SELECT, INSERT ON app.transition_release TO synapse_cutover_releaser;
CREATE POLICY read_release_gate ON app.transition_release FOR SELECT TO synapse_cutover_gate_reader USING (true);

GRANT SELECT (singleton,run_id,backend,epoch) ON app.user_inventory_cutover, app.membership_cutover,
  app.import_receipt_cutover, app.card_api_cutover TO synapse_cutover_gate_reader;
GRANT SELECT (singleton,source_run_id,source,source_epoch) ON app.admin_session_cutover TO synapse_cutover_gate_reader;
GRANT SELECT ON app.import_receipt_coverage TO synapse_cutover_gate_reader;
GRANT SELECT (report) ON app.user_inventory_cutover, app.membership_cutover, app.import_receipt_cutover TO synapse_cutover_releaser;
GRANT SELECT (imported) ON app.admin_session_cutover, app.card_api_cutover TO synapse_cutover_releaser;
DO $$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['user_inventory_cutover','membership_cutover','import_receipt_cutover',
    'admin_session_cutover','card_api_cutover','import_receipt_coverage'] LOOP
    EXECUTE format('CREATE POLICY read_coordinated_gate ON app.%I FOR SELECT TO synapse_cutover_gate_reader USING (true)',relation);
  END LOOP;
  FOREACH relation IN ARRAY ARRAY['user_subjects','user_profiles','inventory_heads','storage_locations',
    'inventory_items','user_memberships','youtube_roster_members','inventory_import_receipts','admin_web_sessions','card_api_keys'] LOOP
    EXECUTE format('CREATE POLICY read_release_review ON app.%I FOR SELECT TO synapse_cutover_releaser USING (true)',relation);
  END LOOP;
END $$;
GRANT SELECT (user_id) ON app.user_subjects,app.user_profiles,app.storage_locations,app.user_memberships,app.admin_web_sessions TO synapse_cutover_releaser;
GRANT SELECT (user_id,state) ON app.inventory_heads TO synapse_cutover_releaser;
GRANT SELECT (user_id,quantity) ON app.inventory_items TO synapse_cutover_releaser;
GRANT SELECT (channel_id) ON app.youtube_roster_members TO synapse_cutover_releaser;
GRANT SELECT (status) ON app.inventory_import_receipts TO synapse_cutover_releaser;
GRANT SELECT (key_id) ON app.card_api_keys TO synapse_cutover_releaser;

CREATE VIEW app.transition_cutover_evidence WITH (security_invoker = true) AS
SELECT u.singleton,u.run_id,u.backend,u.epoch
FROM app.user_inventory_cutover u
JOIN app.membership_cutover m USING (singleton,run_id,backend,epoch)
JOIN app.import_receipt_cutover r USING (singleton,run_id,backend,epoch)
JOIN app.card_api_cutover k USING (singleton,run_id,backend,epoch)
JOIN app.admin_session_cutover s ON s.singleton=u.singleton AND s.source_run_id=u.run_id
  AND s.source=u.backend AND s.source_epoch=u.epoch
JOIN app.import_receipt_coverage c ON c.singleton=u.singleton
WHERE u.singleton AND c.verified;
REVOKE ALL ON app.transition_cutover_evidence FROM PUBLIC;
GRANT SELECT ON app.transition_cutover_evidence TO synapse_cutover_gate_reader;

CREATE POLICY insert_reviewed_release ON app.transition_release FOR INSERT TO synapse_cutover_releaser WITH CHECK (
  EXISTS (SELECT 1 FROM app.transition_cutover_evidence e
    WHERE e.run_id=transition_release.run_id AND e.backend=transition_release.backend AND e.epoch=transition_release.epoch)
);
CREATE VIEW app.transition_release_readiness WITH (security_invoker = true) AS
SELECT EXISTS (SELECT 1 FROM app.transition_cutover_evidence e
  JOIN app.transition_release r USING (singleton,run_id,backend,epoch)) AS ready;
REVOKE ALL ON app.transition_release_readiness FROM PUBLIC;
GRANT SELECT ON app.transition_release_readiness TO synapse_cutover_gate_reader;
CREATE OR REPLACE VIEW app.transition_write_readiness WITH (security_invoker = true) AS
SELECT ready FROM app.transition_release_readiness;
COMMIT;
