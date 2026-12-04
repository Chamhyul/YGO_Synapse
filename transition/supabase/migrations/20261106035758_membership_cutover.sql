BEGIN;

CREATE ROLE synapse_membership_importer NOLOGIN NOBYPASSRLS;
GRANT USAGE ON SCHEMA app TO synapse_membership_importer;
ALTER TABLE app.youtube_roster_state ADD COLUMN source_revision text
  CHECK (source_revision ~ '^legacy-[a-f0-9]{64}$');
ALTER TABLE app.youtube_roster_state ADD COLUMN source_cutoff_at bigint
  CHECK (source_cutoff_at >= 0);

CREATE TABLE app.membership_cutover (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  run_id text NOT NULL CHECK (run_id ~ '^[a-f0-9]{32}$'),
  backend text NOT NULL CHECK (backend IN ('legacy','rtdb')),
  epoch bigint NOT NULL CHECK (epoch > 0),
  report jsonb NOT NULL
);
ALTER TABLE app.membership_cutover ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.membership_cutover FROM PUBLIC;
GRANT SELECT, INSERT ON app.membership_cutover TO synapse_membership_importer;
CREATE POLICY read_membership_cutover ON app.membership_cutover FOR SELECT TO synapse_membership_importer USING (true);
CREATE POLICY seal_membership_cutover ON app.membership_cutover FOR INSERT TO synapse_membership_importer WITH CHECK (true);

GRANT SELECT (user_id) ON app.user_subjects TO synapse_membership_importer;
CREATE POLICY read_membership_subjects ON app.user_subjects FOR SELECT TO synapse_membership_importer USING (true);
DO $$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['user_memberships','youtube_roster_state','youtube_roster_members','youtube_roster_operations']
  LOOP
    EXECUTE format('GRANT SELECT, INSERT ON app.%I TO synapse_membership_importer', relation);
    EXECUTE format('CREATE POLICY read_cutover_source ON app.%I FOR SELECT TO synapse_membership_importer USING (true)', relation);
    EXECUTE format('CREATE POLICY insert_cutover_source ON app.%I FOR INSERT TO synapse_membership_importer WITH CHECK (NOT EXISTS (SELECT 1 FROM app.membership_cutover))', relation);
  END LOOP;
END $$;

COMMIT;
