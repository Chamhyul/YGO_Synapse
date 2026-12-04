BEGIN;

CREATE TABLE app.youtube_roster_state (
  singleton boolean PRIMARY KEY CHECK (singleton),
  revision bigint NOT NULL CHECK (revision > 0)
);
CREATE TABLE app.youtube_roster_members (
  channel_id text PRIMARY KEY CHECK (channel_id ~ '^UC[A-Za-z0-9_-]{22}$'),
  level_name text NOT NULL CHECK (length(btrim(level_name)) BETWEEN 1 AND 200)
);
ALTER TABLE app.youtube_roster_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.youtube_roster_members ENABLE ROW LEVEL SECURITY;
CREATE POLICY read_roster_state ON app.youtube_roster_state FOR SELECT TO synapse_membership_writer USING (true);
CREATE POLICY read_roster_members ON app.youtube_roster_members FOR SELECT TO synapse_membership_writer USING (true);
GRANT SELECT ON app.youtube_roster_state, app.youtube_roster_members TO synapse_membership_writer;
ALTER TABLE app.user_memberships DROP CONSTRAINT user_memberships_level_name_check;
ALTER TABLE app.user_memberships ADD CHECK (level_name IS NULL OR length(btrim(level_name)) BETWEEN 1 AND 200);

COMMIT;
