BEGIN;
SET LOCAL lock_timeout = '3s';
-- 20261106034048에서 자동으로 명명한 CHECK만 교체한다.
-- expires_at과 started_at의 CHECK도 여러 열을 참조하므로 이름을 추정하지 않는다.
DO $migration$
DECLARE
  previous_name name;
BEGIN
  SELECT c.conname INTO STRICT previous_name
  FROM pg_catalog.pg_constraint AS c
  WHERE c.conrelid = 'app.membership_verifications'::regclass AND c.contype = 'c'
    AND (SELECT array_agg(a.attname::text ORDER BY a.attname)
         FROM pg_catalog.pg_attribute AS a
         WHERE a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey))
        = ARRAY['provider', 'redirect_uri']
    AND pg_catalog.pg_get_constraintdef(c.oid) LIKE '%https://ygo-synapse.web.app/%'
    AND pg_catalog.pg_get_constraintdef(c.oid) LIKE '%http://localhost:5005/%'
    AND pg_catalog.pg_get_constraintdef(c.oid) NOT LIKE '%ygosynapse.com%';
  EXECUTE format('ALTER TABLE app.membership_verifications DROP CONSTRAINT %I', previous_name);
END
$migration$;
ALTER TABLE app.membership_verifications
  ADD CONSTRAINT membership_verifications_discord_redirect_check CHECK (
    redirect_uri IS NULL OR (provider = 'discord' AND redirect_uri IN (
      'https://ygosynapse.com/', 'https://ygo-synapse.web.app/', 'http://localhost:5005/'
    ))
  );
COMMIT;
