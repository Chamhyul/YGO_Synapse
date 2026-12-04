-- Docker 합성 DB 전용. 실제 Supabase에 실행하지 않는다.
DO $$ BEGIN
  IF current_database() NOT LIKE 'demo_synapse_transition%' THEN
    RAISE EXCEPTION 'LOCAL_DATABASE_REQUIRED';
  END IF;
  ALTER ROLE synapse_transition_api LOGIN PASSWORD 'local_test_only';
END $$;
