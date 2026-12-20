#!/bin/sh
set -eu
# 외부 네트워크와 기존 DB 볼륨을 사용하지 않는다.
run_tool() {
  docker compose -f transition/compose.yaml -f transition/compose.intake.yaml run --no-deps --rm -T "$@"
}
pg=$(run_tool -d artwork-test-db)
trap 'docker stop "$pg" >/dev/null' EXIT
for i in $(seq 1 30); do
  if docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres -d artwork_test >/dev/null; then break; fi
  sleep 1
done
INTAKE_NETWORK="container:$pg" run_tool --entrypoint node \
  -v "$PWD/operations/artwork-intake:/work/operations/artwork-intake:ro" \
  -v "$PWD/operations/wifi-preview/match-overframes.cjs:/work/operations/wifi-preview/match-overframes.cjs:ro" \
  -v "$PWD/functions/services:/work/functions/services:ro" -v "$PWD/functions/templates:/work/functions/templates:ro" \
  -v "$PWD/functions/config:/work/functions/config:ro" -v "$PWD/functions/integrations:/work/functions/integrations:ro" \
  -v "$PWD/functions/scrapers:/work/functions/scrapers:ro" -v "$PWD/functions/utils:/work/functions/utils:ro" \
  -v "$PWD/transition/prepare-artwork-manifest.cjs:/work/transition/prepare-artwork-manifest.cjs:ro" \
  -v "$PWD/transition/api:/work/transition/api:ro" -v "$PWD/transition/supabase/migrations:/work/transition/supabase/migrations:ro" \
  -v "$PWD/public:/work/public:ro" -v "$PWD/card-service/src:/work/card-service/src:ro" \
  -e NODE_PATH=/app/api/node_modules:/app/node_modules -w /work artwork-tool \
  --test --test-concurrency=1 operations/artwork-intake/cloud.integration.cjs operations/artwork-intake/*.test.cjs transition/api/test/artwork-delivery.test.cjs
