#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."
project="ygo-synapse-restore-check-$$"
compose=(docker compose -p "$project" -f transition/compose.demo.yaml --profile restore)
trap '"${compose[@]}" down' EXIT

"${compose[@]}" build api
"${compose[@]}" up -d --wait --wait-timeout 100 database-test database-restore
"${compose[@]}" exec -T database-test psql -X -v ON_ERROR_STOP=1 -U postgres \
  -d demo_synapse_transition_test < transition/test/backup-restore-fixture.sql

# 양쪽 모두 임시 DB다. 로그인 역할은 복원하되 비밀번호는 덤프에 넣지 않는다.
# 대상에 이미 있는 초기 관리자 생성문만 건너뛴다. 기존 grantor로 역할 부여를 복원한다.
"${compose[@]}" exec -T database-test pg_dumpall -U postgres --roles-only --no-role-passwords |
  sed '/^CREATE ROLE postgres;$/d' |
  "${compose[@]}" exec -T database-restore psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres
"${compose[@]}" exec -T database-test pg_dump -U postgres -Fc demo_synapse_transition_test |
  "${compose[@]}" exec -T database-restore pg_restore --exit-on-error --single-transaction \
    -U postgres -d demo_synapse_transition_restore
"${compose[@]}" exec -T database-restore psql -X -v ON_ERROR_STOP=1 -U postgres \
  -d demo_synapse_transition_restore < transition/sql/20-local-role.sql

"${compose[@]}" run --rm --no-deps restore-tests
