#!/bin/sh
set -eu
cd /app

if ! sha256sum --status -c /opt/dependency-locks.sha256; then
  echo '의존성 목록이 변경됐습니다. Docker 이미지를 다시 빌드한 뒤 컨테이너를 다시 생성하세요.' >&2
  exit 1
fi

case "${1:-dev}" in
  dev)
    node docker/prepare-dev.cjs
    set -- firebase emulators:start --config /app/firebase.docker.json \
      --project ygo-synapse --only hosting,functions,firestore,storage \
      --export-on-exit /data/emulators --non-interactive
    if [ -f /data/emulators/firebase-export-metadata.json ]; then
      set -- "$@" --import /data/emulators
    fi
    exec "$@"
    ;;
  test)
    # Git 제외 규칙 테스트용 빈 저장소. 호스트의 Git 이력·인증설정은 가져오지 않는다.
    git init --quiet /app
    exec node docker/run-tests.cjs
    ;;
  legacy-test)
    exec node docker/run-tests.cjs legacy
    ;;
  browser-test)
    # Compose와 이미지 단독 실행에 같은 오프라인 Chromium 환경을 제공한다.
    export MEMBERSHIP_TEST_BROWSER="${MEMBERSHIP_TEST_BROWSER:-chromium}"
    export TEST_WEB_ASSETS="${TEST_WEB_ASSETS:-/opt/browser-assets}"
    export TEST_ARTIFACT_DIR="${TEST_ARTIFACT_DIR:-/test-results}"
    exec node --test --test-concurrency=1 scripts/app_styles.browser.test.js scripts/admin_notice_editor.browser.test.js scripts/admin_notice_initial.browser.test.js scripts/admin_log_initial.browser.test.js scripts/admin_home_initial.browser.test.js scripts/admin_membership_csv.browser.test.js scripts/admin_settings.browser.test.js scripts/admin_cards.browser.test.js scripts/admin_activity.browser.test.js scripts/local_api_endpoints.browser.test.js scripts/desktop_autocomplete.browser.test.js scripts/supabase_login_recovery.browser.test.js scripts/login_direct.browser.test.js scripts/login_preconnect.browser.test.js scripts/login_server_prepare.browser.test.js scripts/google_api_loader.browser.test.js scripts/firebase_sdk_prepare.browser.test.js scripts/inventory_name_index.browser.test.js scripts/membership_claims_followup.browser.test.js scripts/registration_illustrations.browser.test.js \
      scripts/import_attempt.browser.test.js scripts/i18n.browser.test.js scripts/catalog_search_timing.browser.test.js \
      scripts/account_views.browser.test.js scripts/auth_startup.browser.test.js scripts/authentication_result.browser.test.js \
      scripts/inquiries.browser.test.js scripts/session_loading.browser.test.js scripts/page_cache.browser.test.js scripts/page_routes.browser.test.js
    ;;
  *) exec "$@" ;;
esac
