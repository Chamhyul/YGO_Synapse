#!/bin/sh
set -eu

socket_dir=$(mktemp -d)
printf 'local all postgres trust\n' > "$socket_dir/hba.conf"
export PGHOST="$socket_dir" PGUSER=postgres
stop_postgres() {
    pg_ctl -D /var/pack-db -m fast -w stop
    rm -rf "$socket_dir"
}
pg_ctl -D /var/pack-db -l "$socket_dir/postgres.log" -w -o \
    "-c listen_addresses='' -c unix_socket_directories=$socket_dir -c hba_file=$socket_dir/hba.conf -c default_transaction_read_only=off -c shared_buffers=32MB -c max_wal_size=128MB" start
trap stop_postgres EXIT

createdb --template=template0 --encoding=UTF8 --locale-provider=icu --icu-locale=en-US demo_synapse_transition_preview
export PGDATABASE=demo_synapse_transition_preview
for schema in /input/sql/*.sql; do
    psql -X -q -v ON_ERROR_STOP=1 -f "$schema"
done
psql -X -v ON_ERROR_STOP=1 --single-transaction -f /input/catalog/load.sql
psql -X -v ON_ERROR_STOP=1 <<'SQL'
REVOKE CONNECT ON DATABASE demo_synapse_transition_preview FROM PUBLIC;
GRANT CONNECT ON DATABASE demo_synapse_transition_preview TO synapse_transition_api;
ALTER ROLE synapse_transition_api IN DATABASE demo_synapse_transition_preview SET default_transaction_read_only = off;
UPDATE app.import_receipt_coverage SET verified=true WHERE singleton;
SELECT 1 / (NOT EXISTS(SELECT FROM app.user_subjects))::int AS no_accounts;
SELECT 1 / (EXISTS(
    SELECT FROM catalog.printing_variants v JOIN catalog.card_printings p ON p.id=v.printing_id
    JOIN catalog.rarities r ON r.id=v.rarity_id
    WHERE v.is_active AND p.cid=4007 AND p.locale='ko' AND p.number='QCAC-KR021' AND r.display_code='UR'
))::int AS demo_seed_present;
ANALYZE;
SQL
