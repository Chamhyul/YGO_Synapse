BEGIN;
GRANT SELECT (singleton, run_id, backend, epoch)
  ON app.user_inventory_cutover, app.membership_cutover, app.import_receipt_cutover
  TO synapse_transition_api;
CREATE POLICY read_cutover_gate ON app.user_inventory_cutover FOR SELECT TO synapse_transition_api USING (true);
CREATE POLICY read_cutover_gate ON app.membership_cutover FOR SELECT TO synapse_transition_api USING (true);
CREATE POLICY read_cutover_gate ON app.import_receipt_cutover FOR SELECT TO synapse_transition_api USING (true);

CREATE VIEW app.transition_write_readiness WITH (security_invoker = true) AS
SELECT EXISTS (
  SELECT 1
  FROM app.user_inventory_cutover u
  JOIN app.membership_cutover m USING (singleton, run_id, backend, epoch)
  JOIN app.import_receipt_cutover r USING (singleton, run_id, backend, epoch)
  JOIN app.import_receipt_coverage c USING (singleton)
  WHERE u.singleton AND c.verified
) AS ready;
REVOKE ALL ON app.transition_write_readiness FROM PUBLIC;
GRANT SELECT ON app.transition_write_readiness TO synapse_transition_api;
COMMIT;
