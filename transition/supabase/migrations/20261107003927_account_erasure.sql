BEGIN;

CREATE ROLE synapse_account_eraser NOLOGIN NOBYPASSRLS;
CREATE TABLE app.erased_account_receipts (
  uid_digest bytea PRIMARY KEY CHECK (octet_length(uid_digest) = 32)
);
ALTER TABLE app.erased_account_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.erased_account_receipts FROM PUBLIC;

CREATE FUNCTION app.reject_erased_account() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.user_id, 62061107));
  IF EXISTS (
    SELECT 1 FROM app.erased_account_receipts
    WHERE uid_digest = sha256(convert_to(NEW.user_id, 'UTF8'))
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'ACCOUNT_DELETED';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.reject_erased_account() FROM PUBLIC;
CREATE TRIGGER reject_erased_account
  BEFORE INSERT ON app.user_subjects
  FOR EACH ROW EXECUTE FUNCTION app.reject_erased_account();
CREATE TRIGGER reject_erased_account_session
  BEFORE INSERT ON app.admin_web_sessions
  FOR EACH ROW EXECUTE FUNCTION app.reject_erased_account();

CREATE FUNCTION app.erase_deleted_account(p_uid text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF p_uid IS NULL OR length(p_uid) NOT BETWEEN 1 AND 128 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_ACCOUNT';
  END IF;
  IF NOT (SELECT ready FROM app.transition_release_readiness) THEN
    RETURN false;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_uid, 62061107));
  PERFORM 1 FROM app.user_subjects WHERE user_id = p_uid FOR UPDATE;
  INSERT INTO app.erased_account_receipts(uid_digest)
    VALUES (sha256(convert_to(p_uid, 'UTF8'))) ON CONFLICT DO NOTHING;
  DELETE FROM app.admin_web_sessions WHERE user_id = p_uid;
  DELETE FROM app.inventory_import_receipts WHERE user_id = p_uid;
  DELETE FROM app.inventory_operations WHERE user_id = p_uid;
  DELETE FROM app.inventory_items WHERE user_id = p_uid;
  DELETE FROM app.storage_locations WHERE user_id = p_uid;
  DELETE FROM app.inventory_heads WHERE user_id = p_uid;
  DELETE FROM app.user_consents WHERE user_id = p_uid;
  DELETE FROM app.user_preferences WHERE user_id = p_uid;
  DELETE FROM app.user_profiles WHERE user_id = p_uid;
  DELETE FROM app.user_subjects WHERE user_id = p_uid;
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION app.erase_deleted_account(text) FROM PUBLIC;
GRANT USAGE ON SCHEMA app TO synapse_account_eraser;
GRANT EXECUTE ON FUNCTION app.erase_deleted_account(text) TO synapse_account_eraser;

COMMIT;
