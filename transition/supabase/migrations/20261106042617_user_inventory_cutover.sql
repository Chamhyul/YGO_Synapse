BEGIN;
CREATE ROLE synapse_user_inventory_importer NOLOGIN NOBYPASSRLS;
GRANT USAGE ON SCHEMA app, catalog TO synapse_user_inventory_importer;
GRANT SELECT ON catalog.card_printings, catalog.printing_variants, catalog.artwork_sources,
  catalog.card_localizations, catalog.rarities, catalog.rarity_labels TO synapse_user_inventory_importer;
CREATE TABLE app.user_inventory_cutover (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  run_id text NOT NULL CHECK (run_id ~ '^[a-f0-9]{32}$'),
  backend text NOT NULL CHECK (backend IN ('legacy','rtdb')),
  epoch bigint NOT NULL CHECK (epoch > 0),
  report jsonb NOT NULL
);
ALTER TABLE app.user_inventory_cutover ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.user_inventory_cutover FROM PUBLIC;
GRANT SELECT, INSERT ON app.user_inventory_cutover TO synapse_user_inventory_importer;
CREATE POLICY read_user_inventory_cutover ON app.user_inventory_cutover FOR SELECT TO synapse_user_inventory_importer USING (true);
CREATE POLICY seal_user_inventory_cutover ON app.user_inventory_cutover FOR INSERT TO synapse_user_inventory_importer WITH CHECK (true);
DO $$
DECLARE target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['user_subjects','user_profiles','user_preferences','user_consents',
    'inventory_heads','storage_locations','inventory_items'] LOOP
    EXECUTE format('GRANT SELECT, INSERT ON app.%I TO synapse_user_inventory_importer',target);
    EXECUTE format('CREATE POLICY cutover_read ON app.%I FOR SELECT TO synapse_user_inventory_importer USING (true)',target);
    EXECUTE format('CREATE POLICY cutover_insert ON app.%I FOR INSERT TO synapse_user_inventory_importer
      WITH CHECK (NOT EXISTS (SELECT 1 FROM app.user_inventory_cutover))',target);
  END LOOP;
  FOREACH target IN ARRAY ARRAY['card_printings','printing_variants','artwork_sources',
    'card_localizations','rarities','rarity_labels'] LOOP
    EXECUTE format('CREATE POLICY cutover_catalog_read ON catalog.%I FOR SELECT TO synapse_user_inventory_importer USING (true)',target);
  END LOOP;
END $$;
COMMIT;
