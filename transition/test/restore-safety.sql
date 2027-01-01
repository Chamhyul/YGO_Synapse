BEGIN;
DO $$
DECLARE
  u text := 'demo-restore-owner';
  survivor app.user_profiles%ROWTYPE;
BEGIN
  IF current_database()<>'demo_synapse_transition_restore' OR NOT EXISTS (SELECT 1 FROM app.user_profiles WHERE user_id=u) THEN RAISE EXCEPTION 'wrong fixture'; END IF;
  SELECT * INTO STRICT survivor FROM app.user_profiles WHERE user_id='demo-restore-other';
  IF NOT EXISTS (SELECT FROM pg_class WHERE oid='app.admin_web_sessions'::regclass AND relrowsecurity)
     OR NOT EXISTS (SELECT FROM pg_class WHERE oid='app.erased_account_receipts'::regclass AND relrowsecurity)
  THEN RAISE EXCEPTION 'RLS_MISSING'; END IF;
  IF EXISTS (SELECT FROM app.admin_web_sessions) THEN RAISE EXCEPTION 'old session restored'; END IF;
  IF has_table_privilege('synapse_transition_api','app.admin_web_sessions','SELECT') OR
     has_function_privilege('synapse_transition_api','app.erase_deleted_account(text)','EXECUTE') OR
     NOT has_function_privilege('synapse_account_eraser','app.erase_deleted_account(text)','EXECUTE') THEN RAISE EXCEPTION 'restore privilege mismatch'; END IF;
  IF app.erase_deleted_account(u) THEN RAISE EXCEPTION 'locked'; END IF;
  -- 격리된 복원본의 트랜잭션 안에서만 전환 조건을 충족시킨다.
  INSERT INTO app.transition_release(run_id,backend,epoch,review_digest) values(repeat('c',32),'rtdb',4,repeat('b',64));
  CREATE TEMP TABLE later_deletions AS SELECT sha256(convert_to(u,'UTF8')) AS uid_digest;
  IF NOT EXISTS (SELECT FROM app.user_subjects s JOIN later_deletions e ON sha256(convert_to(s.user_id,'UTF8'))=e.uid_digest) THEN RAISE EXCEPTION 'must detect restored uid'; END IF;
  -- 복원 시점 이후의 탈퇴 이력과 대조해 일치하는 대상만 처리한다.
  FOR u IN SELECT s.user_id FROM app.user_subjects s JOIN later_deletions e
               ON sha256(convert_to(s.user_id,'UTF8'))=e.uid_digest LOOP
    IF app.erase_deleted_account(u) IS NOT TRUE THEN RAISE EXCEPTION 'readiness'; END IF;
  END LOOP;
  u := 'demo-restore-owner';
  IF EXISTS (SELECT FROM app.user_profiles WHERE user_id=u)
     OR EXISTS (SELECT FROM app.inventory_items WHERE user_id=u)
     OR EXISTS (SELECT FROM app.inventory_import_receipts WHERE user_id=u)
     OR NOT EXISTS (SELECT FROM app.user_profiles p WHERE p=survivor)
  THEN RAISE EXCEPTION 'UID_ISOLATION_FAILED'; END IF;
  BEGIN
    INSERT INTO app.user_subjects VALUES(u);
    RAISE EXCEPTION 'reinsertion accepted';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM <> 'ACCOUNT_DELETED' THEN RAISE; END IF;
  END;
  BEGIN
    INSERT INTO app.admin_web_sessions VALUES (repeat('a',64),u,1,4102444800000);
    RAISE EXCEPTION 'session accepted';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM <> 'ACCOUNT_DELETED' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'ERASURE_REPLAY_PASS';
END $$;
ROLLBACK;
