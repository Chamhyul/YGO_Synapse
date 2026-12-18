#!/bin/sh
# 저장소 루트에서 실행한다. 로컬 API와 독립된 Docker 작업이다.
set -eu
mode=${1:-}
scheduled=no
public=no
case "$mode" in
  schedule) scheduled=yes; mode=sync; public=yes; shift ;;
  plan|sync|index|match) shift ;;
  *) echo '사용법: sh operations/artwork-intake/run.sh plan|sync (--catalog FILE | --database | --public) [--verify] [--limit N] 또는 index, match [--refresh], schedule' >&2; exit 1 ;;
esac
source_file=''
database=no
verify=no
refresh=no
limit=30
while [ "$#" -gt 0 ]; do
  case "$1" in
    --catalog) source_file=$2; shift 2 ;;
    --database) database=yes; shift ;;
    --public) public=yes; shift ;;
    --verify) verify=yes; shift ;;
    --refresh) refresh=yes; shift ;;
    --limit) limit=$2; shift 2 ;;
    *) echo '지원하지 않는 옵션입니다.' >&2; exit 1 ;;
  esac
done
if [ "$public" = yes ]; then
  test -z "$source_file" && test "$database" = no && { [ "$mode" = sync ] || [ "$mode" = plan ]; } ||
    { echo '공개 API 모드는 다른 입력과 함께 사용할 수 없습니다.' >&2; exit 1; }
fi
case "$limit" in ''|0*|*[!0-9]*) echo '처리 상한을 확인해 주세요.' >&2; exit 1 ;; esac
root=$(pwd)
test -f "$root/operations/artwork-intake/cli.cjs" || { echo '저장소 루트에서 실행해 주세요.' >&2; exit 1; }
out="$root/previews/artwork-intake"
seed="$root/previews/artwork-storage/data/full/plan.json"
mkdir -p "$out"
if [ "$scheduled" = yes ]; then
  set -- docker run -d --name ygo-artwork-intake --restart unless-stopped --init \
    --cpus 1 --memory 768m --log-opt max-size=2m --log-opt max-file=2
else
  set -- docker run --rm
fi
set -- "$@" --read-only --cap-drop=ALL \
  -v "$root/operations/artwork-intake:/app/api/intake:ro" -v "$out:/output"
if [ "$mode" = match ] || [ "$mode" = sync ]; then
  set -- "$@" -v "$root/operations/wifi-preview/match-overframes.cjs:/app/api/wifi-preview/match-overframes.cjs:ro" \
    -v "$root/public/vendor/opencv.js:/app/public/vendor/opencv.js:ro"
fi
if [ "$mode" != index ]; then
  release=${ARTWORK_RELEASE_DIR:-}
  if [ -z "$release" ] && [ -f transition/.env ]; then
    release=$(sed -n 's/^LOCAL_ARTWORK_RELEASE=//p' transition/.env)
    case "$release" in
      /*|'') ;;
      *) release="$root/transition/$release" ;;
    esac
  fi
  test -n "$release" && test -f "$release/manifest.json" && test -f "$release/source-map.json" ||
    { echo 'ARTWORK_RELEASE_DIR에 기존 배포 묶음의 경로를 지정해 주세요.' >&2; exit 1; }
  set -- "$@" -v "$(cd "$release" && pwd):/release:ro"
  if [ "$mode" = match ]; then
    test -f "$out/queue.json" || { echo '먼저 sync로 후보를 준비해 주세요.' >&2; exit 1; }
  elif [ "$public" = yes ]; then
    :
  elif [ "$database" = yes ]; then
    test -z "$source_file" && test -n "${ARTWORK_CATALOG_DATABASE_URL:-}" ||
      { echo 'DB 모드는 별도 읽기 전용 접속 환경 변수만 사용합니다.' >&2; exit 1; }
    set -- "$@" -e ARTWORK_CATALOG_DATABASE_URL
  else
    test -f "$source_file" || { echo '현재 전체 카탈로그를 --catalog FILE로 전달해 주세요.' >&2; exit 1; }
    case "$source_file" in /*) ;; *) source_file="$root/$source_file" ;; esac
    set -- "$@" -v "$source_file:/catalog.json:ro"
    if [ "$mode" = plan ]; then set -- "$@" --network none; fi
  fi
fi
if [ -f "$seed" ]; then set -- "$@" -v "$seed:/seed.json:ro"; fi
image=${ARTWORK_INTAKE_IMAGE:-ygo-synapse:persistent-preview}
if [ "$scheduled" = yes ]; then
  set -- "$@" --entrypoint node "$image" intake/schedule.cjs
else
  set -- "$@" --entrypoint flock "$image" -n -E 75 -F /output/.intake.lock node intake/cli.cjs
fi
set -- "$@" "$mode" --output /output --limit "$limit"
if [ -f "$seed" ]; then set -- "$@" --seed /seed.json; fi
if [ "$mode" != index ]; then
  set -- "$@" --release /release
  if [ "$mode" != match ]; then
    if [ "$public" = yes ]; then set -- "$@" --public
    elif [ "$database" = yes ]; then set -- "$@" --database
    else set -- "$@" --catalog /catalog.json; fi
  fi
  if [ "$refresh" = yes ]; then set -- "$@" --refresh; fi
  if [ "$verify" = yes ]; then set -- "$@" --verify; fi
fi
exec "$@"
