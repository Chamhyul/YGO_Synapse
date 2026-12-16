-- 기존 수량 수정 권한과 사용자별 RLS는 그대로 유지한다.
GRANT UPDATE (name, is_deck) ON app.storage_locations TO synapse_transition_prod;
GRANT UPDATE (location_id) ON app.inventory_items TO synapse_transition_prod;
