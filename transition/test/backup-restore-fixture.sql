BEGIN;

DO $$ BEGIN
  IF current_database() <> 'demo_synapse_transition_test' THEN
    RAISE EXCEPTION 'SYNTHETIC_BACKUP_DATABASE_REQUIRED';
  END IF;
END $$;

INSERT INTO app.user_subjects VALUES ('demo-restore-owner'), ('demo-restore-other');
INSERT INTO app.user_profiles(user_id, nickname, registration_completed)
VALUES ('demo-restore-owner', '합성 복원 회원', true), ('demo-restore-other', '별도 회원', true);
INSERT INTO app.inventory_heads(user_id, state, revision, generation, next_location_number)
VALUES ('demo-restore-owner', 'active', 7, 2, 2);
INSERT INTO app.storage_locations(id, user_id, name, position, location_number)
VALUES ('11111111-1111-4111-8111-111111111111', 'demo-restore-owner', '합성 보관함', 1, 1);
INSERT INTO app.inventory_items(id, user_id, location_id, variant_id, quantity)
SELECT '22222222-2222-4222-8222-222222222222', 'demo-restore-owner',
  '11111111-1111-4111-8111-111111111111', v.id, 3
FROM catalog.printing_variants v JOIN catalog.card_printings p ON p.id = v.printing_id
JOIN catalog.rarities r ON r.id = v.rarity_id
WHERE p.cid = 4007 AND p.number = 'QCAC-KR021' AND r.display_code = 'UR';

INSERT INTO app.inventory_import_receipts(user_id, operation_id, fingerprint, status, result, bound_generation)
VALUES (
  'demo-restore-owner',
  left(encode(sha256(convert_to('["inventory-import-v1","demo-restore-owner","' || repeat('a', 32) || '"]', 'UTF8')), 'hex'), 32),
  repeat('b', 64), 'completed', '{"success":true,"imported":3}', 2
);
UPDATE app.import_receipt_coverage SET verified = true WHERE singleton;

-- 다섯 승계가 끝나도 최종 표식이 없으면 새 쓰기가 차단되는 상태.
INSERT INTO app.user_inventory_cutover(run_id, backend, epoch, report)
VALUES (repeat('c', 32), 'rtdb', 4, '{"subjects":2,"items":1,"quantity":"3"}');
INSERT INTO app.membership_cutover(run_id, backend, epoch, report)
VALUES (repeat('c', 32), 'rtdb', 4, '{}');
INSERT INTO app.import_receipt_cutover(run_id, backend, epoch, report)
VALUES (repeat('c', 32), 'rtdb', 4, '{"completed":1,"pending":0}');
INSERT INTO app.admin_session_cutover(source_run_id, source, source_epoch, imported)
VALUES (repeat('c', 32), 'rtdb', 4, 0);
INSERT INTO app.card_api_cutover(run_id, backend, epoch, imported)
VALUES (repeat('c', 32), 'rtdb', 4, 0);

-- 만료된 세션과 백업 뒤 철회된 것으로 가정한 세션
INSERT INTO app.admin_web_sessions(session_key,user_id,last_activity,expires_at) VALUES
  (repeat('1',64),'demo-restore-owner',1,2),
  (repeat('2',64),'demo-restore-other',1,4102444800000);

COMMIT;
