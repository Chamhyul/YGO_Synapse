'use strict';

const candidate = 'user_cutover_candidate';
const archive = 'user_cutover_backup_epoch4';
const importRoles = ['synapse_user_inventory_importer','synapse_membership_importer',
  'synapse_import_receipt_importer','synapse_admin_session_importer','synapse_card_api_manager'];
const rolesSql = importRoles.map(role => `'${role}'`).join(',');

const prepareSql = `BEGIN;
SET LOCAL lock_timeout='3s';
CREATE SCHEMA ${candidate};
REVOKE ALL ON SCHEMA ${candidate} FROM PUBLIC;
DO $copy$
DECLARE item record; definition text; grantee text; role_list text;
BEGIN
  IF EXISTS(SELECT 1 FROM app.transition_release) THEN RAISE EXCEPTION 'CUTOVER_ALREADY_RELEASED'; END IF;
  IF EXISTS(SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='app' AND NOT t.tgisinternal AND t.tgname NOT IN ('reject_erased_account','reject_erased_account_session')) THEN
    RAISE EXCEPTION 'UNREVIEWED_APP_TRIGGER';
  END IF;
  FOR item IN SELECT tablename FROM pg_tables WHERE schemaname='app' ORDER BY tablename LOOP
    EXECUTE format('CREATE TABLE ${candidate}.%I (LIKE app.%I INCLUDING ALL)',item.tablename,item.tablename);
    EXECUTE format('ALTER TABLE ${candidate}.%I ENABLE ROW LEVEL SECURITY',item.tablename);
    EXECUTE format('REVOKE ALL ON ${candidate}.%I FROM PUBLIC',item.tablename);
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_attrdef d JOIN pg_class c ON c.oid=d.adrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='${candidate}' AND pg_get_expr(d.adbin,d.adrelid) ~ '(nextval|app\\.)') THEN
    RAISE EXCEPTION 'UNSAFE_CANDIDATE_DEFAULT';
  END IF;
  FOR item IN SELECT c.relname AS name,p.conname,pg_get_constraintdef(p.oid) AS definition
      FROM pg_constraint p JOIN pg_class c ON c.oid=p.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='app' AND p.contype='f' LOOP
    EXECUTE format('ALTER TABLE ${candidate}.%I ADD CONSTRAINT %I %s',item.name,item.conname,
      replace(item.definition,'REFERENCES app.','REFERENCES ${candidate}.'));
  END LOOP;
  FOR item IN SELECT c.relname AS name,r.rolname,a.privilege_type FROM pg_class c
      JOIN pg_namespace n ON n.oid=c.relnamespace CROSS JOIN LATERAL aclexplode(c.relacl) a
      JOIN pg_roles r ON r.oid=a.grantee WHERE n.nspname='app' AND c.relkind='r' AND r.rolname IN (${rolesSql}) LOOP
    EXECUTE format('GRANT %s ON ${candidate}.%I TO %I',item.privilege_type,item.name,item.rolname);
  END LOOP;
  FOR item IN SELECT c.relname AS name,col.attname,r.rolname,a.privilege_type FROM pg_class c
      JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute col ON col.attrelid=c.oid AND col.attnum>0
      CROSS JOIN LATERAL aclexplode(col.attacl) a JOIN pg_roles r ON r.oid=a.grantee
      WHERE n.nspname='app' AND c.relkind='r' AND r.rolname IN (${rolesSql}) LOOP
    EXECUTE format('GRANT %s (%I) ON ${candidate}.%I TO %I',item.privilege_type,item.attname,item.name,item.rolname);
  END LOOP;
  FOR item IN SELECT p.*,c.relname AS name FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid
      JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='app' LOOP
    SELECT string_agg(quote_ident(rolname),',') INTO role_list FROM pg_roles
      WHERE oid=ANY(item.polroles) AND rolname IN (${rolesSql});
    IF role_list IS NULL THEN CONTINUE; END IF;
    definition=format('CREATE POLICY %I ON ${candidate}.%I AS %s FOR %s TO %s',item.polname,item.name,
      CASE WHEN item.polpermissive THEN 'PERMISSIVE' ELSE 'RESTRICTIVE' END,
      CASE item.polcmd WHEN 'r' THEN 'SELECT' WHEN 'a' THEN 'INSERT' WHEN 'w' THEN 'UPDATE' WHEN 'd' THEN 'DELETE' ELSE 'ALL' END,role_list);
    IF item.polqual IS NOT NULL THEN definition=definition||' USING ('||replace(pg_get_expr(item.polqual,item.polrelid),'app.','${candidate}.')||')'; END IF;
    IF item.polwithcheck IS NOT NULL THEN definition=definition||' WITH CHECK ('||replace(pg_get_expr(item.polwithcheck,item.polrelid),'app.','${candidate}.')||')'; END IF;
    EXECUTE definition;
  END LOOP;
  FOREACH definition IN ARRAY ARRAY['transition_cutover_evidence','transition_release_readiness','transition_write_readiness'] LOOP
    EXECUTE format('CREATE VIEW ${candidate}.%I WITH (security_invoker=true) AS %s',definition,
      replace(pg_get_viewdef(format('app.%I',definition)::regclass,true),'app.','${candidate}.'));
  END LOOP;
  EXECUTE replace(pg_get_functiondef('app.reject_erased_account()'::regprocedure),'app.','${candidate}.');
  FOR grantee IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL ON SCHEMA ${candidate} FROM %I',grantee);
    EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA ${candidate} FROM %I',grantee);
  END LOOP;
END $copy$;
CREATE TRIGGER reject_erased_account BEFORE INSERT ON ${candidate}.user_subjects
  FOR EACH ROW EXECUTE FUNCTION ${candidate}.reject_erased_account();
CREATE TRIGGER reject_erased_account_session BEFORE INSERT ON ${candidate}.admin_web_sessions
  FOR EACH ROW EXECUTE FUNCTION ${candidate}.reject_erased_account();
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA ${candidate} FROM PUBLIC;
GRANT USAGE ON SCHEMA ${candidate} TO ${importRoles.join(',')};
INSERT INTO ${candidate}.erased_account_receipts SELECT * FROM app.erased_account_receipts;
INSERT INTO ${candidate}.import_receipt_coverage(singleton,verified) VALUES(true,false);

CREATE FUNCTION ${candidate}.fingerprint(namespace text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog AS $fingerprint$
DECLARE relation text; digest text; result jsonb='{}';
BEGIN
  IF namespace NOT IN ('app','${candidate}','${archive}') THEN RAISE EXCEPTION 'INVALID_NAMESPACE'; END IF;
  FOR relation IN SELECT tablename FROM pg_tables WHERE schemaname='app' ORDER BY tablename LOOP
    EXECUTE format($sql$SELECT encode(sha256(convert_to(coalesce(string_agg(row_hash,'' ORDER BY row_hash),''),'UTF8')),'hex')
      FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_hash FROM %I.%I t) hashed_rows$sql$,namespace,relation) INTO digest;
    result=result||jsonb_build_object(relation,digest);
  END LOOP;
  RETURN encode(sha256(convert_to(result::text,'UTF8')),'hex');
END $fingerprint$;
REVOKE ALL ON FUNCTION ${candidate}.fingerprint(text) FROM PUBLIC;

CREATE FUNCTION ${candidate}.review() RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog AS $review$
DECLARE relation text; previous_sql text; next_sql text; projection text; suffix text; difference jsonb;
  differences jsonb='{}'; previous_digest text; next_digest text; receipt jsonb; result jsonb;
BEGIN
  IF EXISTS(SELECT 1 FROM app.transition_release) OR NOT EXISTS(SELECT 1 FROM ${candidate}.transition_cutover_evidence) THEN
    RAISE EXCEPTION 'CANDIDATE_REVIEW_NOT_READY';
  END IF;
  FOR relation IN SELECT tablename FROM pg_tables WHERE schemaname='app' ORDER BY tablename LOOP
    projection='to_jsonb(t)'; suffix='';
    IF relation='storage_locations' THEN projection=$sql$to_jsonb(t)-'id'$sql$; END IF;
    IF relation='inventory_items' THEN
      projection=$sql$(to_jsonb(t)-ARRAY['id','location_id'])||jsonb_build_object('location_number',s.location_number)$sql$;
      suffix=' JOIN %I.storage_locations s ON s.id=t.location_id AND s.user_id=t.user_id';
    END IF;
    previous_sql=format('SELECT %s AS value FROM app.%I t',projection,relation)||CASE WHEN suffix='' THEN '' ELSE format(suffix,'app') END;
    next_sql=format('SELECT %s AS value FROM ${candidate}.%I t',projection,relation)||CASE WHEN suffix='' THEN '' ELSE format(suffix,'${candidate}') END;
    EXECUTE format($sql$WITH previous AS (%s), next AS (%s) SELECT jsonb_build_object(
      'previous',(SELECT count(*) FROM previous),'candidate',(SELECT count(*) FROM next),
      'oldOnly',(SELECT count(*) FROM (SELECT * FROM previous EXCEPT ALL SELECT * FROM next) d),
      'candidateOnly',(SELECT count(*) FROM (SELECT * FROM next EXCEPT ALL SELECT * FROM previous) d))$sql$,
      previous_sql,next_sql) INTO difference;
    differences=differences||jsonb_build_object(relation,difference);
  END LOOP;
  previous_digest=${candidate}.fingerprint('app'); next_digest=${candidate}.fingerprint('${candidate}');
  SELECT to_jsonb(e) INTO receipt FROM ${candidate}.transition_cutover_evidence e;
  result=jsonb_build_object('previousDigest',previous_digest,'candidateDigest',next_digest,'source',receipt,'tables',differences);
  RETURN result||jsonb_build_object('reviewDigest',encode(sha256(convert_to(result::text,'UTF8')),'hex'));
END $review$;
REVOKE ALL ON FUNCTION ${candidate}.review() FROM PUBLIC;
COMMIT;`;

function promoteSql(reviewDigest) {
  if (!/^[a-f0-9]{64}$/.test(reviewDigest)) throw Error('INVALID_REVIEW_DIGEST');
  return `BEGIN;
SET LOCAL lock_timeout='5s';
DO $promote$
DECLARE relation text; tables text; pending text[]; progress boolean; report jsonb; receipt record; identity jsonb;
BEGIN
  IF EXISTS(SELECT 1 FROM app.transition_release) THEN RAISE EXCEPTION 'CUTOVER_ALREADY_RELEASED'; END IF;
  FOR relation IN SELECT tablename FROM pg_tables WHERE schemaname='app' ORDER BY tablename LOOP
    EXECUTE format('LOCK TABLE app.%I,${candidate}.%I IN SHARE ROW EXCLUSIVE MODE',relation,relation);
  END LOOP;
  IF to_regclass('${archive}.promotion_receipt') IS NOT NULL THEN
    SELECT * INTO receipt FROM ${archive}.promotion_receipt;
    IF receipt.review_digest <> '${reviewDigest}' OR receipt.target_digest <> ${candidate}.fingerprint('app')
        OR receipt.target_digest <> ${candidate}.fingerprint('${candidate}') THEN RAISE EXCEPTION 'PROMOTION_RETRY_CONFLICT'; END IF;
    RETURN;
  END IF;
  report=${candidate}.review();
  IF report->>'reviewDigest' <> '${reviewDigest}' THEN RAISE EXCEPTION 'PROMOTION_REVIEW_CHANGED'; END IF;
  SELECT to_jsonb(e) INTO identity FROM app.transition_cutover_evidence e;
  IF identity IS NULL OR identity->>'run_id' <> report->'source'->>'run_id'
      OR identity->>'backend' <> report->'source'->>'backend'
      OR (identity->>'epoch')::bigint >= (report->'source'->>'epoch')::bigint THEN RAISE EXCEPTION 'PROMOTION_SOURCE_MISMATCH'; END IF;
  IF EXISTS(SELECT 1 FROM app.inventory_operations) OR EXISTS(SELECT 1 FROM ${candidate}.inventory_operations)
      OR EXISTS(SELECT * FROM app.erased_account_receipts EXCEPT SELECT * FROM ${candidate}.erased_account_receipts)
      OR EXISTS(SELECT * FROM ${candidate}.erased_account_receipts EXCEPT SELECT * FROM app.erased_account_receipts) THEN
    RAISE EXCEPTION 'UNEXPECTED_TARGET_WRITES';
  END IF;
  CREATE SCHEMA ${archive};
  REVOKE ALL ON SCHEMA ${archive} FROM PUBLIC;
  FOR relation IN SELECT tablename FROM pg_tables WHERE schemaname='app' ORDER BY tablename LOOP
    EXECUTE format('CREATE TABLE ${archive}.%I AS TABLE app.%I',relation,relation);
    EXECUTE format('ALTER TABLE ${archive}.%I ENABLE ROW LEVEL SECURITY',relation);
    EXECUTE format('REVOKE ALL ON ${archive}.%I FROM PUBLIC',relation);
  END LOOP;
  FOR relation IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL ON SCHEMA ${archive} FROM %I',relation);
    EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA ${archive} FROM %I',relation);
  END LOOP;
  IF ${candidate}.fingerprint('${archive}') <> report->>'previousDigest' THEN RAISE EXCEPTION 'ARCHIVE_MISMATCH'; END IF;
  SELECT string_agg(format('app.%I',tablename),','),array_agg(tablename) INTO tables,pending
    FROM pg_tables WHERE schemaname='app' AND tablename<>'erased_account_receipts';
  EXECUTE 'TRUNCATE '||tables;
  WHILE cardinality(pending)>0 LOOP
    progress=false;
    FOREACH relation IN ARRAY pending LOOP
      IF EXISTS(SELECT 1 FROM pg_constraint f JOIN pg_class parent ON parent.oid=f.confrelid
          JOIN pg_namespace n ON n.oid=parent.relnamespace WHERE f.contype='f'
          AND f.conrelid=format('app.%I',relation)::regclass AND n.nspname='app'
          AND parent.relname=ANY(pending) AND parent.relname<>relation) THEN CONTINUE; END IF;
      EXECUTE format('INSERT INTO app.%I SELECT * FROM ${candidate}.%I',relation,relation);
      pending=array_remove(pending,relation); progress=true;
    END LOOP;
    IF NOT progress THEN RAISE EXCEPTION 'APP_FOREIGN_KEY_CYCLE'; END IF;
  END LOOP;
  IF ${candidate}.fingerprint('app') <> report->>'candidateDigest' THEN RAISE EXCEPTION 'PROMOTION_TARGET_MISMATCH'; END IF;
  CREATE TABLE ${archive}.promotion_receipt(singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
    review_digest text NOT NULL,target_digest text NOT NULL);
  ALTER TABLE ${archive}.promotion_receipt ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON ${archive}.promotion_receipt FROM PUBLIC;
  INSERT INTO ${archive}.promotion_receipt(review_digest,target_digest) VALUES('${reviewDigest}',report->>'candidateDigest');
END $promote$;
COMMIT;`;
}

module.exports = { candidate, archive, prepareSql, promoteSql };
