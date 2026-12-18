#!/bin/sh
set -eu
# 외부 네트워크와 기존 DB 볼륨을 사용하지 않는다.
pg=$(docker run -d --rm --network none --tmpfs /var/lib/postgresql/data:rw,size=256m \
  -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=artwork_test postgres:17-alpine)
trap 'docker stop "$pg" >/dev/null' EXIT
for i in $(seq 1 30); do
  if docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres -d artwork_test >/dev/null; then break; fi
  sleep 1
done
docker run --rm --read-only --network "container:$pg" --cap-drop=ALL --tmpfs /tmp:rw,size=512m \
  -v "$PWD/operations/artwork-intake:/work/operations/artwork-intake:ro" \
  -v "$PWD/operations/wifi-preview/match-overframes.cjs:/work/operations/wifi-preview/match-overframes.cjs:ro" \
  -v "$PWD/functions/services:/work/functions/services:ro" -v "$PWD/functions/templates:/work/functions/templates:ro" \
  -v "$PWD/functions/config:/work/functions/config:ro" -v "$PWD/functions/integrations:/work/functions/integrations:ro" \
  -v "$PWD/functions/scrapers:/work/functions/scrapers:ro" -v "$PWD/functions/utils:/work/functions/utils:ro" \
  -v "$PWD/transition/api:/work/transition/api:ro" -v "$PWD/transition/supabase/migrations:/work/transition/supabase/migrations:ro" \
  -v "$PWD/public:/work/public:ro" -v "$PWD/card-service/src:/work/card-service/src:ro" \
  -e NODE_PATH=/app/api/node_modules:/app/node_modules -w /work --entrypoint node "${ARTWORK_INTAKE_IMAGE:-ygo-synapse:persistent-preview}" \
  --test --test-concurrency=1 operations/artwork-intake/cloud.integration.cjs operations/artwork-intake/*.test.cjs transition/api/test/artwork-delivery.test.cjs
