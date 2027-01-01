#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."
project="ygo-synapse-restore-check-$$"
compose=(docker compose -p "$project" -f transition/compose.demo.yaml --profile restore)
src() { "${compose[@]}" exec -T database-test "$@"; }
dst() { "${compose[@]}" exec -T database-restore "$@"; }
db=demo_synapse_transition_restore

# 기존 로컬 이미지만 쓰는 오프라인 검사도 지원한다.
up=(up -d --wait --wait-timeout 100)
case "${1:-}" in
  '') "${compose[@]}" build api ;;
  --offline)
    docker image inspect postgres:17-alpine ygo-synapse:local-synthetic-demo >/dev/null
    up+=(--pull never --no-build) ;;
  *) echo "사용법: bash transition/test/rehearse-backup.sh [--offline]" >&2; exit 2 ;;
esac
trap '"${compose[@]}" down' EXIT
"${compose[@]}" "${up[@]}" database-test database-restore
"${compose[@]}" exec -T database-test psql -X -v ON_ERROR_STOP=1 -U postgres \
  -d demo_synapse_transition_test < transition/test/backup-restore-fixture.sql

src psql -X -v ON_ERROR_STOP=1 -U postgres -d demo_synapse_transition_test \
  < transition/supabase/migrations/20261107003927_account_erasure.sql
# 양쪽 모두 임시 DB다. 로그인 역할은 복원하되 비밀번호는 덤프에 넣지 않는다.
# 대상에 이미 있는 초기 관리자 생성문만 건너뛴다. 기존 grantor로 역할 부여를 복원한다.
"${compose[@]}" exec -T database-test pg_dumpall -U postgres --roles-only --no-role-passwords |
  sed '/^CREATE ROLE postgres;$/d' |
  "${compose[@]}" exec -T database-restore psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres
# 합성 DB의 메모리 파일시스템에서만 보관한다. 기존 관리자 로그인은 전부 폐기한다.
src sh -ec '
  umask 077
  cd /dev/shm
  pg_dump -U postgres --exclude-table-data=app.admin_web_sessions -Fc demo_synapse_transition_test -f fixture.dump
  sha256sum fixture.dump > fixture.sha256
  pg_restore -l fixture.dump | grep -q "TABLE DATA app inventory_items"
  sha256sum -c fixture.sha256
  size=$(wc -c < fixture.dump)
  echo "$size fixture.dump"
  test "$size" -gt 8192
  head -c "$((size - 128))" fixture.dump > truncated.dump
  test "$(wc -c < truncated.dump)" -eq "$((size - 128))"
'
src cat /dev/shm/fixture.dump |
  dst pg_restore --exit-on-error --single-transaction -U postgres -d "$db"
dst psql -X -v ON_ERROR_STOP=1 -U postgres -d "$db" < transition/sql/20-local-role.sql
"${compose[@]}" run --rm --no-deps --pull never restore-tests
dst psql -X -v ON_ERROR_STOP=1 -U postgres -d "$db" < transition/test/restore-safety.sql

# 입력 또는 연결 실패를 손상 감지 성공으로 간주하지 않는다.
dst createdb -U postgres corrupted_synthetic
if src cat /dev/shm/truncated.dump |
  dst pg_restore --exit-on-error --single-transaction -U postgres -d corrupted_synthetic; then
  echo '손상된 시험 백업을 복원했습니다.' >&2
  exit 1
else
  codes=("${PIPESTATUS[@]}")
  [[ "${codes[0]}" == 0 && "${codes[1]}" == 1 ]]
fi
test "$(dst psql -X -At -U postgres -d corrupted_synthetic -c "SELECT count(*) FROM pg_namespace WHERE nspname IN ('app','catalog')")" = 0
echo '손상 백업 거부 및 부분 복원 없음 확인'
