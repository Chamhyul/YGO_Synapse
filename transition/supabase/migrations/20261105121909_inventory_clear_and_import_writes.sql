BEGIN;

ALTER TABLE app.inventory_import_receipts
  ADD COLUMN bound_generation bigint CHECK (bound_generation >= 0),
  DROP CONSTRAINT inventory_import_receipts_status_check,
  ADD CHECK (status IN ('completed','cancelled','pending','reserved')),
  ADD CHECK (status <> 'reserved' OR bound_generation IS NOT NULL);

-- 기존 RTDB 영수증의 변경은 계속 이전 작업만 수행한다.
CREATE POLICY insert_import_reservation ON app.inventory_import_receipts FOR INSERT TO synapse_transition_api
  WITH CHECK (user_id=(select app.current_uid()) AND status='reserved' AND bound_generation IS NOT NULL);
CREATE POLICY finish_import_reservation ON app.inventory_import_receipts FOR UPDATE TO synapse_transition_api
  USING (user_id=(select app.current_uid()) AND status='reserved' AND bound_generation IS NOT NULL)
  WITH CHECK (user_id=(select app.current_uid()) AND status IN ('completed','cancelled') AND bound_generation IS NOT NULL);
GRANT INSERT (user_id,operation_id,fingerprint,status,bound_generation),
  UPDATE (status,result) ON app.inventory_import_receipts TO synapse_transition_api;

-- 같은 카탈로그 변형에 연결되어도 가져오기 원본의 수록번호·레어도·그림 구분을 유지한다.
ALTER TABLE app.inventory_items
  ADD COLUMN import_key text CHECK (import_key ~ '^[0-9a-f]{64}$'),
  ADD COLUMN import_details jsonb,
  ADD CHECK (import_details IS NULL OR (import_key IS NOT NULL AND variant_id IS NOT NULL AND jsonb_typeof(import_details)='object'));
DROP INDEX app.inventory_resolved_unique;
CREATE UNIQUE INDEX inventory_resolved_unique ON app.inventory_items (user_id,variant_id,location_id)
  WHERE variant_id IS NOT NULL AND import_key IS NULL;
CREATE UNIQUE INDEX inventory_import_key_unique ON app.inventory_items (user_id,location_id,import_key)
  WHERE import_key IS NOT NULL;

COMMIT;
