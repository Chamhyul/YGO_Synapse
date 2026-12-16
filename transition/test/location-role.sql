-- 격리된 통합 테스트 DB에서만 운영의 위치 변경 전 권한을 재현한다.
DO $$
BEGIN
  IF current_database() <> 'demo_synapse_transition_test' THEN
    RAISE EXCEPTION 'TEST_DATABASE_REQUIRED';
  END IF;
  REVOKE UPDATE ON app.storage_locations, app.inventory_items FROM synapse_transition_api;
  GRANT UPDATE (quantity) ON app.inventory_items TO synapse_transition_api;
  CREATE ROLE synapse_transition_prod LOGIN PASSWORD 'local_test_only' IN ROLE synapse_transition_api;
END $$;
