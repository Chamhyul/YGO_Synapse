BEGIN;
CREATE ROLE synapse_catalog_reader NOLOGIN NOBYPASSRLS;
GRANT USAGE ON SCHEMA catalog TO synapse_catalog_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA catalog TO synapse_catalog_reader;
DO $policies$
DECLARE relation text;
BEGIN
  FOR relation IN SELECT tablename FROM pg_tables WHERE schemaname='catalog' LOOP
    EXECUTE format('CREATE POLICY catalog_compatibility_reader ON catalog.%I FOR SELECT TO synapse_catalog_reader USING (true)',relation);
  END LOOP;
END $policies$;
COMMIT;
