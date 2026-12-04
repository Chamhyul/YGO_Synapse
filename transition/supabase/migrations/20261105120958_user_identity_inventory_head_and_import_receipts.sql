BEGIN;

CREATE TABLE app.user_subjects (
  user_id text PRIMARY KEY CHECK (length(user_id) BETWEEN 1 AND 128)
);

CREATE TABLE app.inventory_heads (
  user_id text PRIMARY KEY REFERENCES app.user_subjects,
  state text NOT NULL CHECK (state IN ('active', 'deleted')),
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  generation bigint NOT NULL DEFAULT 0 CHECK (generation BETWEEN 0 AND revision),
  next_location_number bigint NOT NULL DEFAULT 1 CHECK (next_location_number > 0),
  CHECK (state <> 'deleted' OR generation > 0)
);

-- 기존 시험 계정의 UUID와 revision을 보존한다. 운영 RTDB 자료는 여기에서 읽지 않는다.
INSERT INTO app.user_subjects (user_id) SELECT user_id FROM app.user_profiles;

ALTER TABLE app.storage_locations ADD COLUMN location_number bigint;
WITH numbered AS (
  SELECT id, row_number() OVER (PARTITION BY user_id ORDER BY position,id) AS location_number
  FROM app.storage_locations
)
UPDATE app.storage_locations s SET location_number = n.location_number
FROM numbered n WHERE s.id = n.id;

INSERT INTO app.inventory_heads (user_id,state,revision,next_location_number)
SELECT p.user_id,'active',p.inventory_revision,coalesce(max(s.location_number),0)+1
FROM app.user_profiles p LEFT JOIN app.storage_locations s ON s.user_id=p.user_id
GROUP BY p.user_id,p.inventory_revision
HAVING count(s.id)>0 OR p.inventory_revision>0;

ALTER TABLE app.user_profiles
  ALTER COLUMN nickname DROP NOT NULL,
  DROP COLUMN inventory_revision,
  ADD FOREIGN KEY (user_id) REFERENCES app.user_subjects;
ALTER TABLE app.storage_locations
  ALTER COLUMN location_number SET NOT NULL,
  DROP CONSTRAINT storage_locations_name_check,
  ADD CHECK (location_number > 0),
  ADD UNIQUE (user_id,location_number),
  DROP CONSTRAINT storage_locations_user_id_fkey,
  ADD FOREIGN KEY (user_id) REFERENCES app.inventory_heads;
ALTER TABLE app.inventory_items
  DROP CONSTRAINT inventory_items_user_id_fkey,
  ADD FOREIGN KEY (user_id) REFERENCES app.user_subjects;
ALTER TABLE app.inventory_operations
  DROP CONSTRAINT inventory_operations_user_id_fkey,
  ADD FOREIGN KEY (user_id) REFERENCES app.user_subjects;

CREATE TABLE app.inventory_import_receipts (
  user_id text NOT NULL REFERENCES app.user_subjects,
  operation_id text NOT NULL CHECK (operation_id ~ '^[0-9a-f]{32}$'),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  status text NOT NULL CHECK (status IN ('completed', 'cancelled', 'pending')),
  result jsonb,
  PRIMARY KEY (user_id,operation_id),
  CHECK (
    (status = 'completed' AND jsonb_typeof(result) = 'object'
      AND (result->'success') IS NOT DISTINCT FROM 'true'::jsonb)
    OR (status <> 'completed' AND result IS NULL)
  )
);

-- 보관 이력까지 대조하기 전에는 조회 결과의 부재를 확정하지 않는다.
CREATE TABLE app.import_receipt_coverage (
  singleton boolean PRIMARY KEY CHECK (singleton),
  verified boolean NOT NULL DEFAULT false
);
INSERT INTO app.import_receipt_coverage (singleton) VALUES (true);

ALTER TABLE app.user_subjects ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.inventory_heads ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.inventory_import_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.import_receipt_coverage ENABLE ROW LEVEL SECURITY;

CREATE POLICY own_subject ON app.user_subjects TO synapse_transition_api
  USING (user_id=(select app.current_uid())) WITH CHECK (user_id=(select app.current_uid()));
CREATE POLICY own_inventory_head ON app.inventory_heads TO synapse_transition_api
  USING (user_id=(select app.current_uid())) WITH CHECK (user_id=(select app.current_uid()));
CREATE POLICY own_import_receipt ON app.inventory_import_receipts FOR SELECT TO synapse_transition_api
  USING (user_id=(select app.current_uid()));
CREATE POLICY read_import_coverage ON app.import_receipt_coverage FOR SELECT TO synapse_transition_api USING (true);

GRANT SELECT,INSERT,UPDATE ON app.user_subjects, app.inventory_heads TO synapse_transition_api;
GRANT SELECT ON app.inventory_import_receipts, app.import_receipt_coverage TO synapse_transition_api;

COMMIT;
