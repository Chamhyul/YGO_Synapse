BEGIN;

CREATE ROLE synapse_membership_writer NOLOGIN NOBYPASSRLS;
GRANT USAGE ON SCHEMA app TO synapse_membership_writer;
GRANT EXECUTE ON FUNCTION app.current_uid() TO synapse_membership_writer;

ALTER TABLE app.user_memberships ADD COLUMN provider_account_id text
  CHECK (provider_account_id IS NULL OR
    (provider IS NOT NULL AND (
      (provider = 'discord' AND provider_account_id ~ '^[0-9]{17,20}$') OR
      (provider = 'youtube' AND provider_account_id ~ '^UC[A-Za-z0-9_-]{22}$')
    )));
REVOKE SELECT ON app.user_memberships FROM synapse_transition_api;
GRANT SELECT (user_id,provider,status,level_name) ON app.user_memberships TO synapse_transition_api;
CREATE POLICY write_own_membership ON app.user_memberships TO synapse_membership_writer
  USING (user_id=(select app.current_uid())) WITH CHECK (user_id=(select app.current_uid()));
GRANT SELECT,INSERT,UPDATE ON app.user_memberships TO synapse_membership_writer;

-- 사용자별 최신 인증 요청 한 건만 유효하다. OAuth 증명 원문은 저장하지 않는다.
CREATE TABLE app.membership_verifications (
  user_id text PRIMARY KEY REFERENCES app.user_subjects(user_id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('discord','youtube')),
  nonce_hash text NOT NULL CHECK (nonce_hash ~ '^[0-9a-f]{64}$'),
  started_at bigint NOT NULL,
  expires_at bigint NOT NULL CHECK (expires_at > started_at),
  phase text NOT NULL CHECK (phase IN ('pending','consumed','completed'))
);
ALTER TABLE app.membership_verifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.membership_verifications FROM PUBLIC;
CREATE POLICY write_own_verification ON app.membership_verifications TO synapse_membership_writer
  USING (user_id=(select app.current_uid())) WITH CHECK (user_id=(select app.current_uid()));
GRANT SELECT,INSERT,UPDATE ON app.membership_verifications TO synapse_membership_writer;

COMMIT;
