BEGIN;

CREATE ROLE synapse_roster_publisher NOLOGIN NOBYPASSRLS;
GRANT USAGE ON SCHEMA app TO synapse_roster_publisher;
ALTER TABLE app.youtube_roster_state ADD COLUMN operation_id text;
ALTER TABLE app.youtube_roster_state ADD COLUMN updated_at bigint;
ALTER TABLE app.youtube_roster_members ADD COLUMN member_name text NOT NULL DEFAULT '';

CREATE TABLE app.youtube_roster_operations (
  id text PRIMARY KEY CHECK (id ~ '^[a-f0-9]{32}$'),
  binding text NOT NULL,
  actor text NOT NULL,
  revision text NOT NULL,
  started_at bigint NOT NULL,
  status text NOT NULL CHECK (status IN ('pending','completed','failed')),
  candidate jsonb,
  result jsonb
);
CREATE TABLE app.youtube_claims_pending (
  user_id text PRIMARY KEY REFERENCES app.user_subjects(user_id) ON DELETE CASCADE
);

ALTER TABLE app.youtube_roster_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.youtube_claims_pending ENABLE ROW LEVEL SECURITY;
CREATE POLICY publish_roster_state ON app.youtube_roster_state TO synapse_roster_publisher USING (true);
CREATE POLICY publish_roster_members ON app.youtube_roster_members TO synapse_roster_publisher USING (true);
CREATE POLICY publish_roster_operations ON app.youtube_roster_operations TO synapse_roster_publisher USING (true);
CREATE POLICY sync_youtube_claims ON app.youtube_claims_pending TO synapse_roster_publisher USING (true);
CREATE POLICY read_youtube_accounts ON app.user_memberships FOR SELECT TO synapse_roster_publisher USING (provider='youtube');
CREATE POLICY update_youtube_accounts ON app.user_memberships FOR UPDATE TO synapse_roster_publisher
  USING (provider='youtube') WITH CHECK (provider='youtube');

GRANT SELECT,INSERT,UPDATE ON app.youtube_roster_state,app.youtube_roster_operations TO synapse_roster_publisher;
GRANT SELECT,INSERT,DELETE ON app.youtube_roster_members,app.youtube_claims_pending TO synapse_roster_publisher;
GRANT SELECT (user_id,provider,provider_account_id,status,level_name),UPDATE (status,level_name)
  ON app.user_memberships TO synapse_roster_publisher;

COMMIT;
