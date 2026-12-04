BEGIN;
CREATE ROLE synapse_import_receipt_importer NOLOGIN NOBYPASSRLS;
GRANT USAGE ON SCHEMA app TO synapse_import_receipt_importer;
CREATE TABLE app.import_receipt_cutover (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  run_id text NOT NULL CHECK (run_id ~ '^[a-f0-9]{32}$'),
  backend text NOT NULL CHECK (backend IN ('legacy','rtdb')),
  epoch bigint NOT NULL CHECK (epoch > 0),
  report jsonb NOT NULL
);
ALTER TABLE app.import_receipt_cutover ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.import_receipt_cutover FROM PUBLIC;
GRANT SELECT, INSERT ON app.import_receipt_cutover TO synapse_import_receipt_importer;
CREATE POLICY read_import_cutover ON app.import_receipt_cutover FOR SELECT TO synapse_import_receipt_importer USING (true);
CREATE POLICY seal_import_cutover ON app.import_receipt_cutover FOR INSERT TO synapse_import_receipt_importer WITH CHECK (true);
GRANT SELECT, INSERT ON app.inventory_import_receipts TO synapse_import_receipt_importer;
GRANT SELECT, UPDATE (verified) ON app.import_receipt_coverage TO synapse_import_receipt_importer;
CREATE POLICY read_receipts_for_cutover ON app.inventory_import_receipts FOR SELECT TO synapse_import_receipt_importer USING (true);
CREATE POLICY import_legacy_receipts ON app.inventory_import_receipts FOR INSERT TO synapse_import_receipt_importer
  WITH CHECK (status IN ('completed','cancelled') AND bound_generation IS NULL
    AND EXISTS (SELECT 1 FROM app.import_receipt_coverage WHERE singleton AND NOT verified)
    AND NOT EXISTS (SELECT 1 FROM app.import_receipt_cutover));
CREATE POLICY read_cutover_coverage ON app.import_receipt_coverage FOR SELECT TO synapse_import_receipt_importer USING (true);
CREATE POLICY verify_cutover_coverage ON app.import_receipt_coverage FOR UPDATE TO synapse_import_receipt_importer
  USING (singleton AND NOT verified) WITH CHECK (singleton AND verified AND EXISTS (SELECT 1 FROM app.import_receipt_cutover));
ALTER POLICY insert_import_reservation ON app.inventory_import_receipts
  WITH CHECK (user_id=(SELECT app.current_uid()) AND status='reserved' AND bound_generation IS NOT NULL
    AND EXISTS (SELECT 1 FROM app.import_receipt_coverage WHERE singleton AND verified));
COMMIT;
