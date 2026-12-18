BEGIN;
CREATE TABLE app.support_inquiries (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id text NOT NULL REFERENCES app.user_subjects ON DELETE CASCADE,
  nickname text NOT NULL,
  message text NOT NULL CHECK (length(btrim(message)) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  confirmed_at timestamptz
);
CREATE INDEX inquiries_by_user ON app.support_inquiries(user_id, created_at DESC);
CREATE INDEX inquiries_pending ON app.support_inquiries(id DESC) WHERE confirmed_at IS NULL;
ALTER TABLE app.support_inquiries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.support_inquiries FROM PUBLIC, synapse_transition_api;
GRANT INSERT(user_id,nickname,message), SELECT, UPDATE(confirmed_at)
  ON app.support_inquiries TO synapse_transition_api;
CREATE POLICY submit_inquiry ON app.support_inquiries FOR INSERT TO synapse_transition_api
  WITH CHECK (user_id = (SELECT app.current_uid()));
CREATE POLICY check_submission_rate ON app.support_inquiries FOR SELECT TO synapse_transition_api
  USING (user_id = (SELECT app.current_uid()));
CREATE POLICY staff_inbox ON app.support_inquiries FOR SELECT TO synapse_transition_api
  USING (current_setting('synapse.inquiry_staff',true) = 'yes');
CREATE POLICY staff_confirm ON app.support_inquiries FOR UPDATE TO synapse_transition_api
  USING (current_setting('synapse.inquiry_staff',true) = 'yes')
  WITH CHECK (current_setting('synapse.inquiry_staff',true) = 'yes' AND confirmed_at IS NOT NULL);
COMMIT;
