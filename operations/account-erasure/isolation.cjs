'use strict';

const schema = 'erasure_check';
const owner = 'synapse_erasure_check_owner';
const caller = 'synapse_erasure_check_api';

// Only schema definitions are copied. The dedicated owner has no production role membership.
const installSql = `BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
CREATE ROLE ${owner} NOLOGIN NOINHERIT NOBYPASSRLS;
CREATE ROLE ${caller} NOLOGIN NOINHERIT NOBYPASSRLS CONNECTION LIMIT 2;
GRANT ${owner} TO CURRENT_USER;
CREATE SCHEMA ${schema} AUTHORIZATION ${owner};
REVOKE ALL ON SCHEMA ${schema} FROM PUBLIC;
DO $copy$
DECLARE item record; definition text; api_role text;
BEGIN
  FOR item IN SELECT tablename FROM pg_tables WHERE schemaname='app' ORDER BY tablename LOOP
    EXECUTE format('CREATE TABLE ${schema}.%I (LIKE app.%I INCLUDING ALL)',item.tablename,item.tablename);
    EXECUTE format('ALTER TABLE ${schema}.%I OWNER TO ${owner}',item.tablename);
    EXECUTE format('ALTER TABLE ${schema}.%I ENABLE ROW LEVEL SECURITY',item.tablename);
    EXECUTE format('REVOKE ALL ON ${schema}.%I FROM PUBLIC',item.tablename);
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='${schema}'
        AND table_name=item.tablename AND column_name='user_id') THEN
      EXECUTE format('ALTER TABLE ${schema}.%I ADD CONSTRAINT synthetic_uid_only
        CHECK (user_id LIKE ''synapse-erasure-check-%%'')',item.tablename);
    END IF;
  END LOOP;
  -- Refuse defaults that could allocate a production sequence or call production code.
  IF EXISTS (SELECT 1 FROM pg_attrdef d JOIN pg_class c ON c.oid=d.adrelid
      JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='${schema}'
      AND pg_get_expr(d.adbin,d.adrelid) ~ '(nextval|app\\.|catalog\\.)') THEN
    RAISE EXCEPTION 'UNSAFE_TEST_DEFAULT';
  END IF;
  FOR item IN SELECT c.relname AS table_name,p.conname,pg_get_constraintdef(p.oid) AS definition
      FROM pg_constraint p JOIN pg_class c ON c.oid=p.conrelid
      JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='app' AND p.contype='f' LOOP
    definition=replace(item.definition,'REFERENCES app.','REFERENCES ${schema}.');
    EXECUTE format('ALTER TABLE ${schema}.%I ADD CONSTRAINT %I %s',item.table_name,item.conname,definition);
  END LOOP;
  FOREACH definition IN ARRAY ARRAY['transition_cutover_evidence','transition_release_readiness','transition_write_readiness'] LOOP
    EXECUTE format('CREATE VIEW ${schema}.%I WITH (security_invoker=true) AS %s',definition,
      replace(pg_get_viewdef(format('app.%I',definition)::regclass,true),'app.','${schema}.'));
    EXECUTE format('ALTER VIEW ${schema}.%I OWNER TO ${owner}',definition);
    EXECUTE format('REVOKE ALL ON ${schema}.%I FROM PUBLIC',definition);
  END LOOP;
  FOREACH definition IN ARRAY ARRAY['app.erase_deleted_account(text)','app.reject_erased_account()'] LOOP
    EXECUTE replace(pg_get_functiondef(definition::regprocedure),'app.','${schema}.');
  END LOOP;
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL ON SCHEMA ${schema} FROM %I',api_role);
    EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA ${schema} FROM %I',api_role);
    EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA ${schema} FROM %I',api_role);
  END LOOP;
END
$copy$;
ALTER FUNCTION ${schema}.erase_deleted_account(text) OWNER TO ${owner};
ALTER FUNCTION ${schema}.reject_erased_account() OWNER TO ${owner};
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA ${schema} FROM PUBLIC;
CREATE TRIGGER reject_erased_account BEFORE INSERT ON ${schema}.user_subjects
  FOR EACH ROW EXECUTE FUNCTION ${schema}.reject_erased_account();
CREATE TRIGGER reject_erased_account_session BEFORE INSERT ON ${schema}.admin_web_sessions
  FOR EACH ROW EXECUTE FUNCTION ${schema}.reject_erased_account();
GRANT USAGE ON SCHEMA ${schema} TO ${caller};
GRANT EXECUTE ON FUNCTION ${schema}.erase_deleted_account(text) TO ${caller};
COMMIT;`;

const run = 'e'.repeat(32);
const controlsSql = `
INSERT INTO ${schema}.user_inventory_cutover(run_id,backend,epoch,report) VALUES('${run}','rtdb',1,'{}');
INSERT INTO ${schema}.membership_cutover(run_id,backend,epoch,report) VALUES('${run}','rtdb',1,'{}');
INSERT INTO ${schema}.import_receipt_cutover(run_id,backend,epoch,report) VALUES('${run}','rtdb',1,'{}');
INSERT INTO ${schema}.card_api_cutover(run_id,backend,epoch,imported) VALUES('${run}','rtdb',1,0);
INSERT INTO ${schema}.admin_session_cutover(source,source_run_id,source_epoch,imported) VALUES('rtdb','${run}',1,0);
INSERT INTO ${schema}.import_receipt_coverage(singleton,verified) VALUES(true,true);`;

const releaseSql = `INSERT INTO ${schema}.transition_release(run_id,backend,epoch,review_digest)
  VALUES('${run}','rtdb',1,'${'e'.repeat(64)}');`;

function seedSql(uid) {
  if (!/^synapse-erasure-check-[a-z0-9-]{1,70}$/.test(uid)) throw Error('INVALID_TEST_UID');
  return `BEGIN;
INSERT INTO ${schema}.user_subjects(user_id) VALUES('${uid}');
INSERT INTO ${schema}.user_profiles(user_id,nickname,registration_completed) VALUES('${uid}','synthetic',true);
INSERT INTO ${schema}.user_preferences(user_id) VALUES('${uid}');
INSERT INTO ${schema}.user_consents(user_id,document_type,document_version,accepted_at)
  VALUES('${uid}','terms','synthetic',now());
INSERT INTO ${schema}.inventory_heads(user_id,state,next_location_number) VALUES('${uid}','active',2);
INSERT INTO ${schema}.storage_locations(user_id,name,position,location_number) VALUES('${uid}','synthetic',0,1);
INSERT INTO ${schema}.inventory_items(user_id,location_id,quantity,unresolved_details)
  SELECT '${uid}',id,7,'{"name":"synthetic","number":"synthetic","rarity":"synthetic"}'
  FROM ${schema}.storage_locations WHERE user_id='${uid}';
INSERT INTO ${schema}.inventory_operations(user_id,request_id,fingerprint,result)
  VALUES('${uid}',gen_random_uuid(),'synthetic','{"success":true}');
INSERT INTO ${schema}.inventory_import_receipts(user_id,operation_id,fingerprint,status,result)
  VALUES('${uid}','${'1'.repeat(32)}','${'2'.repeat(64)}','completed','{"success":true}');
INSERT INTO ${schema}.user_memberships(user_id,provider,status,level_name)
  VALUES('${uid}','discord','active','synthetic');
INSERT INTO ${schema}.membership_verifications(user_id,provider,nonce_hash,started_at,expires_at,phase)
  VALUES('${uid}','discord','${'3'.repeat(64)}',1,2,'pending');
INSERT INTO ${schema}.membership_claims_pending(user_id) VALUES('${uid}');
INSERT INTO ${schema}.admin_web_sessions(session_key,user_id,last_activity,expires_at)
  VALUES(encode(sha256(convert_to('${uid}','UTF8')),'hex'),'${uid}',1,2);
COMMIT;`;
}

const stateSql = `SELECT (SELECT ready FROM app.transition_release_readiness) AS production_ready,
  (SELECT ready FROM ${schema}.transition_release_readiness) AS test_ready,
  pg_get_functiondef('app.erase_deleted_account(text)'::regprocedure)
    =replace(pg_get_functiondef('${schema}.erase_deleted_account(text)'::regprocedure),'${schema}.','app.') AS identical_erase,
  NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname IN ('app','catalog') AND
    has_table_privilege('${caller}',format('%I.%I',schemaname,tablename),'SELECT,INSERT,UPDATE,DELETE')) AS caller_denied,
  NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname IN ('app','catalog') AND
    has_table_privilege('${owner}',format('%I.%I',schemaname,tablename),'SELECT,INSERT,UPDATE,DELETE')) AS owner_denied,
  NOT has_function_privilege('${caller}','app.erase_deleted_account(text)','EXECUTE') AS production_erase_denied;`;

// Refuse cleanup while any test connection remains. No backend termination is performed.
const cleanupSql = `BEGIN;
SET LOCAL lock_timeout='3s';
DO $guard$ BEGIN
  IF (SELECT nspowner::regrole::text FROM pg_namespace WHERE nspname='${schema}') IS DISTINCT FROM '${owner}'
      OR (SELECT ready FROM app.transition_release_readiness)
      OR EXISTS(SELECT 1 FROM pg_stat_activity WHERE usename='${caller}') THEN
    RAISE EXCEPTION 'TEST_CLEANUP_PRECONDITION_FAILED';
  END IF;
END $guard$;
ALTER ROLE ${caller} NOLOGIN;
DROP SCHEMA ${schema} CASCADE;
DROP ROLE ${caller};
DROP ROLE ${owner};
COMMIT;`;

module.exports = { schema, owner, caller, installSql, controlsSql, releaseSql, seedSql, stateSql, cleanupSql };
if (require.main === module) process.stdout.write(installSql);
