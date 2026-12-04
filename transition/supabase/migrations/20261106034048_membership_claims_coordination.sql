BEGIN;
ALTER TABLE app.youtube_claims_pending RENAME TO membership_claims_pending;
ALTER TABLE app.membership_claims_pending ADD COLUMN last_attempt_at timestamptz;
CREATE POLICY enqueue_own_membership_claims ON app.membership_claims_pending
  FOR INSERT TO synapse_membership_writer WITH CHECK (user_id=(SELECT app.current_uid()));
GRANT INSERT ON app.membership_claims_pending TO synapse_membership_writer;
GRANT UPDATE (last_attempt_at) ON app.membership_claims_pending TO synapse_roster_publisher;
CREATE POLICY read_discord_for_claims ON app.user_memberships FOR SELECT TO synapse_roster_publisher USING (provider='discord');

ALTER TABLE app.membership_verifications ADD COLUMN redirect_uri text
  CHECK (redirect_uri IS NULL OR (provider='discord' AND redirect_uri IN ('https://ygo-synapse.web.app/', 'http://localhost:5005/')));

CREATE FUNCTION app.membership_registered() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM app.user_profiles WHERE user_id=app.current_uid())
    OR EXISTS (SELECT 1 FROM app.inventory_heads WHERE user_id=app.current_uid() AND state='active');
$$;
REVOKE ALL ON FUNCTION app.membership_registered() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.membership_registered() TO synapse_membership_writer;
COMMIT;
