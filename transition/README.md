# Supabase 전환 시험판

브랜치 `codex/supabase-card-transition`. 로컬 [개발 화면](http://localhost:5005/).

## 구성

| 대상 | 설정 |
|---|---|
| Supabase | 서울 `xeipznzgzvmybnsxavin`, 테이블 17개, 적용된 마이그레이션 6개 |
| API | 서울 Cloud Run `ygo-supabase-transition`, 256 MiB·1 vCPU, 최소 0개·최대 1개 |
| 크롤러 | 서울 Cloud Run Job `ygo-supabase-crawler`, 512 MiB·1 vCPU, 수동 실행 |
| Hosting | `firebase.transition.json`의 `supabase-transition` 미리보기 채널 |

원격 카드 자료는 운영 공개 카드 자료와 공식 DB의 카드·수록 메타데이터로 구성한다. 로그인 버튼은 별도 샘플 계정을 만들며 세션 유효 시간은 2시간이다. 실제 SNS 계정이나 운영 사용자 자료를 연결하지 않는다. Compose의 database/database-test는 합성 자료용이며 기본5005 화면은 이 DB에 연결하지 않는다.

DB 연결과 세션 서명은 Secret Manager의 `ygo-synapse-transition-db`, `ygo-synapse-transition-crawler-db`, `ygo-synapse-transition-session`으로 주입한다. 연결 이름은 [API 명세](cloud-run.preview.yaml)와 [설정 도구](provision-secrets.py)를 참조한다. 비밀값을 파일·웹 산출물에 넣지 않는다.

## 화면과 데이터

- `public/`을 단일 프론트엔드 원본으로 사용한다. `public/backend/supabase.js`를 기본 연결 모듈로 로드하고 기존 화면 함수는 `AppBackend` 경계에서 명시적으로 호출한다. 미연결 기능의 기존 구현은 유지하며 예전 API로 자동 폴백하지 않는다.
- 보유 목록은 로그인 시 전체 조회하고 브라우저에서 검색한다. 등록·이동·제거 후에는 변경된 행만 반영한다.
- 수록·조합·보유 행은 내부 ID로 식별한다. 번호 없음·중복 번호는 팩명과 언어를 함께 표시한다.
- 일러스트별 레어도와 발매 국가는 실제 유효 수록 조합을 기준으로 표시한다.
- 테마·상세 보기·멤버십 확인 안내 숨김·공지 읽음 설정과 닉네임을 SQL에 저장한다.

크롤러는 공식 페이지의 메타데이터만 수집한다. 수록 조합은 `printing_variants.artwork_source_id`로 `artwork_sources.id`를 참조한다. 각 출처는 `(cid, locale, official_ciid)`로 구분하며, 언어 간 CIID가 같다는 이유로 같은 그림으로 묶지 않는다.

## 합성 데이터 로컬 데모

저장소 루트에서 아래 명령으로 실행한 뒤 [로컬 데모](http://127.0.0.1:5021/)에 접속한다. 앱과 PostgreSQL은 내부 네트워크에 연결하고, 로컬 포트는 API로만 전달하는 게이트웨이에 연다. 기존 5005의 원격 시험 연결과는 별개다.

```sh
docker compose -f transition/compose.demo.yaml up -d --build --wait
bash transition/test/rehearse-backup.sh
```

데모는 전용 볼륨에 합성 카탈로그와 샘플 계정 변경을 저장한다. 화면은 `public/`에서 빌드한 자산을 제공한다. Google Sheets·덱·사진 같은 외부 서비스 의존 기능은 이 환경에서 사용할 수 없다.

복원 검사는 데모 볼륨과 분리된 임시 PostgreSQL 두 개를 사용한다. 역할과 DB 덤프를 새 DB에 복원한 뒤 카탈로그 외래 키, 본인만 조회할 수 있는 완료 영수증, 최종 표식이 없을 때의 API 쓰기 차단을 대조한다.

## 로컬5005의 Supabase 연결

`docker compose -f transition/compose.yaml up -d --no-deps api`로 실행한다. 서버 코드 변경 시 먼저 `docker compose -f transition/compose.yaml build api`를 실행한다. 호스트5005만 공개하며 이전5095는 제공하지 않는다. 기존 DB를 시작·재생성할 필요가 없다.

- Compose의 api는 `node local-preview.cjs`를 실행한다. HTML·CSS·브라우저 JS는 `public/`의 `/app/web/` 읽기 전용 마운트에서 직접 제공하며 `/api/v2/**`는 고정된 원격 시험 API로 전달한다. `/healthz`는 원격의 공개 환경 경로(`/api/v2/environment`)로 연결 상태를 확인한다. 원격 API가 기존 전용 DB 계정으로 Supabase에 연결한다.
- `TRANSITION_REMOTE_API_ORIGIN`은 고정 시험 Cloud Run 주소만 허용한다. 공개 자동완성과 팩 추천은 기존 시험 카탈로그로 연결한다. 브라우저는 같은 로컬 출처에서 요청한다.
- 들어오는 Origin은 로컬 허용 목록으로 검사하고, 상태 변경 요청은 JSON16KiB 이내로 제한한다. Authorization은 기존 시험 API로 전달하고 쿠키·Host 등은 전달하지 않는다. 원격 상태 코드·JSON/이미지 본문을 유지하며 리다이렉트·통신 실패는502로 반환한다. 로컬 DB 폴백·자동 재시도는 없다.
- 브라우저가 연결을 닫으면 해당 원격 요청·본문 전송도 취소한다. 응답 본문 전송이 시작된 뒤 시간 초과가 나면 해당 연결만 종료하고 서버는 다음 요청을 계속 받는다. 완료·실패한 요청의 시간 제한과 취소 이벤트는 정리한다.
- 5005는 기존 Firebase Google·X 인증을 사용한다. 시험 API는 본인 Firebase ID 토큰과 App Check를 검증한 뒤, 고정 운영 가입 조회에서 등록 여부만 확인한다. 운영 가입 계정은 별도 약관 동의 없이 시험 보유 공간을 만든다. 카드 조회는 시험 경로를 사용한다. 보유 카드·수량·위치와 설정은 시험용 PostgreSQL에 저장하며 시험 인스턴스 교체 시 초기화된다.
- `TRANSITION_PREVIEW_INVENTORY_DB=1`은 `preview/demo`와 `preview/firebase`에서 허용된다. [시험 DB 이미지](preview-inventory/Dockerfile)는 팩 DB와 별도인 사용자 DB를 컨테이너 루프백으로 제공한다. UID 단위 RLS를 적용하고 공유 Supabase 연결은 카탈로그에 사용한다. 시험 서버는 인스턴스 한 개로 제한한다.
- 샘플 DB 이미지를 다시 만들 때는 샘플 DB 추가 전 팩 DB 원본 이미지의 고정 digest를 `PACK_IMAGE`로 사용한다. 별도 빌드 컨텍스트에 Dockerfile과 `input/init.sh`, `input/sql/`의 `10-schema.sql`·`20-local-role.sql`·사용자 식별/인벤토리/가져오기 쓰기/멤버십 상태 SQL을 준비한다. [스냅샷 도구](preview-inventory/snapshot.py)로 비어 있는 `input/catalog/`를 채운다. 공개 카탈로그의 지정된 열을 읽기 전용으로 복사하며 기존 사용자 자료는 이미지에 포함하지 않는다.

## 운영 배포 설정 검토

저장소 루트에서 운영 설정을 검토한다. `review`는 시크릿의 이름과 버전만 출력한다. 게시된 API·Job 이미지의 digest와 시크릿의 숫자 버전을 채운 별도 입력을 사용하면 `api`, `job`, `hosting`으로 각각의 명세를 출력할 수 있다. Hosting 명세를 사용할 때는 기존 `public/`이 같은 디렉터리에 있도록 검토 묶음을 구성한다.

```sh
node scripts/prepare_supabase_production.cjs transition/production.example.json review
docker build -t ygo-synapse:cutover-check-local .
MAIN_IMAGE=ygo-synapse:cutover-check-local docker compose -f transition/compose.cutover-check.yaml run --rm tests
MAIN_IMAGE=ygo-synapse:cutover-check-local docker compose -f transition/compose.cutover-check.yaml run --rm signup-tests
docker compose -f transition/compose.cutover-check.yaml down
```

- 운영 Cloud Run 서비스는 서울의 `ygo-supabase-production`이다. Firebase Auth와 App Check에 기존 `ygo-synapse` 프로젝트를 사용한다. Hosting은 `/api/v2/**`만 이 서비스에 연결하고 배포 시점의 리비전을 고정한다. 기존 관리자·일러스트 rewrite와 정적 설정은 유지한다. 공개 HTTP 진입점의 보호는 API의 Firebase 인증, 필요한 App Check 검증과 전환 상태 조회에서 처리한다.
- 운영 전환 시 기존 Hosting 자동 배포도 같은 rewrite를 사용하도록 연결한다. 기존 기본 설정으로 Hosting을 다시 배포하면 운영 API 연결이 빠진다.
- 서비스 계정은 Auth 사용자 조회, 승인된 이미지 버킷의 객체 읽기와 서비스에 지정한 시크릿 버전 접근이 필요하다. 운영 API 기본 DB 연결은 `synapse_transition_prod`, 멤버십은 `synapse_membership_api`로 같은 Supabase 대상에 TLS `verify-full`로 연결한다. 시험 환경의 기본 로그인은 `synapse_transition_api`다. 운영 Hosting 출처와 Discord 복귀 주소는 배포 전에 실제 등록값과 대조한다.
- Job은 등록된 RTDB writer를 사용하며 태스크 1개, 재시도 0회, 기본 인수 `writer --help`로 시작한다. 다섯 승계와 최종 대조에 각 전용 DB 로그인의 시크릿을 연결한다. `SUPABASE_CA_CERTIFICATE`에는 CA 시크릿의 숫자 버전을 지정한다. Job은 그 인증서를 파일로 마운트하고 `NODE_EXTRA_CA_CERTS`로 읽는다. 실행 시점에 확인한 backend와 epoch를 지정한다.
- 운영 Hosting 연결과 기존 Firebase 쓰기 차단은 별도 단계다. 기존 Functions 및 예약·CLI는 전환 시간에 `USER_CUTOVER_WRITE_GATE=required`와 해당 경로의 전용 시크릿·backend 설정을 적용해야 한다. 구 리비전과 기존 요청의 종료를 확인한 다음 원본을 drain한다.

## 공지 조회·읽음 상태

- `/api/v2/notices`는 기존 공개 Storage의 `public/notices.json`만 읽는다. 원본 공지 작성·관리자 API·Storage 권한은 변경하지 않는다. 브라우저 인증정보를 원본으로 전달하지 않으며 재전송 주소 입력·리다이렉트·2MiB 초과·잘못된 JSON은 허용하지 않는다. 로컬 미리보기에도 같은 읽기 전용 경로가 있다.
- 공지 미리보기·상세·선택별 읽음·배지의 기존 UI를 유지한다. 조회 실패는 빈 목록과 구분하고 창 재열기로 다시 조회한다. 읽음의 로컬 저장 키는 비로그인/계정별로 나누며 기존 비분리 기록은 비로그인 공간으로 이관한다.
- 계정 저장 계약은 `app.user_preferences.read_notices`와 `/api/v2/preferences`의 `readNotices`다. 인증된 본인 행만 기존 RLS를 통해 갱신하고 다른 설정을 보존한다. 기존 읽음과 합치되 현재 요청의 읽음 목록을 우선해 최대8개를 저장하므로 오래된 고정 공지도 유지한다. bootstrap으로 복원한다.
- 현재 시험 DB/API는 readNotices 저장·bootstrap 복원을 제공한다. 같은 시험 계정의 읽음은 다른 브라우저에서도 복원되며 서로 다른 계정과 비로그인 기록은 분리한다. 기존 샘플 인증의2시간 세션 범위와 실제 SNS 계정 이전은 구분한다.
- 스키마가 없는 원격 환경은 `20261104151709_notice_read_state.sql` 적용과 시험 API 반영이 필요하다. 별도 승인 없이 원격에 적용하지 않는다. bootstrap에 readNotices가 없는 동안에는 브라우저 기록을 유지하고 미지원 필드를 전송하지 않는다. DB 변경은 이 필드 추가에 한정되며 기존 사용자·공지 데이터 이전이나 권한 변경을 포함하지 않는다.

## 온보딩 완료 상태

- public 온보딩은 UserStore의 서비스 로그인/데이터 준비 상태와 현재 UIStore 모드를 사용한다. 단계는 현재 보이는 대상만 강조하고 기존 입력·탭·모드·카드 행을 바꾸지 않는다. 완료/건너뛰기는 페이지별 저장, Esc/로그아웃/계정 변경/이탈은 미완료 종료다.
- 로컬 상태는 계정별로 분리한다. 서버 저장 계약은 `app.user_preferences.onboarding` JSON 객체와 `/api/v2/preferences`의 onboarding이다. home/add/move/discard/inventory의 boolean 상태만 허용하고 기존 행의 다른 설정·읽음·타 페이지는 보존하여 병합한다.
- 현재 시험 DB/API는 `20261105024727_onboarding_progress.sql`의 필드와 완료 상태 저장·bootstrap 복원을 지원한다. 같은 계정의 다른 브라우저는 로그인·새로고침 시 복원하고 다른 계정의 기록은 분리한다. 실시간으로 열린 화면을 갱신하는 구독 방식은 사용하지 않는다. bootstrap에 onboarding이 없는 환경에서는 브라우저 기록만 유지하고 미지원 필드를 전송하지 않는다. 해당 환경의 원격 DB/API 반영에는 별도 승인이 필요하다.

## 수동 이미지 연결

Supabase Table Editor의 `catalog.artwork_sources`에서 CID·locale·official_ciid로 행을 찾고 **Edit row에서 두 필드를 함께** 수정한다.

| 필드 | 값 |
|---|---|
| `image_ciid` | 기존 `{cid}_{ciid}.webp` 파일의 CIID. 공식 CIID와 별개 |
| `image_variant` | `base`: 접미사 없는 기존 파일, `jp`: 첫 번째 그림의 `_1_jp.webp` |

최초 기본 연결은 같은 `cid_ciid.webp`가 실제로 있을 때만 공식 CIID와 같은 번호로 지정한다. 이는 그림 동일성·검열 여부를 확인한 연결이 아니며 관리자가 예외를 수정한다. 기존 연결은 덮어쓰지 않는다. 두 값이 모두 NULL이면 미확정이며 다른 이미지로 대체하지 않는다. `base`는 검열 여부를 뜻하지 않는다. `_jp`·로스트 아트 대응은 수동 관리한다. 연결 변경은 카드 revision을 갱신한다. 수정 후 페이지를 새로고침하면 선택한 지역의 연결을 우선 표시한다. 크롤러의 이미지 컬럼·공통 그림 연결 직접 UPDATE는 허용하지 않으며, 공식 출처 식별자도 변경할 수 없다.

전체 수집의 최초 연결은 비공개 `catalog.link_existing_images(cid, ciids)` 제한 함수를 사용한다. 실행 권한은 크롤러에만 있으며, GCS 실제 기존 파일 목록에서 확인한 동일 CIID의 두 NULL 필드만 base로 채운다. 기존 연결 수정·임의 이미지 번호/variant·공식 출처·공통 그림 그룹 변경은 허용하지 않는다. API/anon에는 실행 권한을 부여하지 않는다. 크롤러의 이미지 컬럼 직접 UPDATE 권한은 계속 없다.

이미지는 GCS 테스트 버킷 `ygo-synapse-transition-artworks`의 기존 `private/illustrations/` 파일을 조회한다. 파일 경로·지문·해시는 SQL의 공통 그림 테이블에 저장하지 않는다. 연결한 실제 파일이 없으면 API는 404를 반환한다.

레어도는 공통 ID와 언어별 이름·DP·공식 지역별 rarity 번호를 연결한다. 같은 공식 번호라도 종류가 다른 경우는 분리한다.

## 검색·수집 계약

- 팩 상세 `GET /api/v2/packs/{pid}/cards`는 요청에서 허용하는 Brotli 또는 gzip으로 동일한 JSON을 압축해 전송한다. 선호도가 같으면 Brotli를 사용한다. 로컬 5005 프록시는 브라우저가 허용하는 압축 형식을 전달하고, 원격 본문과 압축 헤더를 그대로 브라우저에 보낸다.
- 팩 등록표는 상세 페이지를 최대 두 건까지 미리 받는다. 페이지의 CID를 먼저 조회한 수록 목록과 대조하고, 카드 캐시와 등록표는 수록 순서대로 한 페이지씩 갱신한다. 팩 조회를 중단하면 남은 요청을 취소한다.
- 팩 상세 API는 매 페이지에서 팩 수록 상태를 확인하고, 해당 페이지의 수록·변형·일러스트 출처·언어별 정보·레어도 조회를 한 SQL로 묶는다.

- 팩 이름 자동완성은 150ms 디바운스 후 공개 `GET /api/v2/packs/suggestions?q=…`를 호출한다. 서버는 정규화한 팩 이름과 발매 버전 목록을 인스턴스별로 30초 동안 재사용한다. 한글 자모 부분 일치로 찾은 후보의 수록 상태는 요청마다 DB에서 확인하며, 확정된 팩 이름을 중복 없이 최대 5개 반환한다. 선택 후에는 기존 이름 조회와 발매 국가 선택을 거쳐 PID·언어별 수록 목록을 읽는다.

- 초기 화면에서 카드 전체를 내려받지 않는다. `/api/v2/search`는 이름·번호·분류 요약을 CID 커서로 최대 100장씩 조회하고, 상세·등록 화면은 `/api/v2/cards/{cid}`에서 필요한 카드의 수록 정보를 받는다. 이름 검색은 공백과 대소문자를 정규화하고 한국어 초성·입력 중인 마지막 음절을 지원한다.
- 메인 검색바의 자동완성은 같은 API에 `mode=autocomplete`를 붙이며 로그인 여부와 관계없이 인증 헤더를 생략한다. 보유 카드 우선순위는 브라우저에 복원한 보유 목록으로 계산한다. 서버는 이름·수록번호의 한 글자와 연속 두 글자 GIN 색인으로 후보를 찾고 기존 일치 조건을 다시 적용한 뒤 같은 CID 순서·커서·응답 형식으로 반환한다. 이름 색인은 초성과 받침을 제외한 음절도 포함한다. 색인은 원본 행의 변경과 함께 갱신된다. 원격 반영은 DB 색인 마이그레이션을 먼저 적용한 뒤 API를 배포한다.
- 크롤러는 공식 팩 목록·팩 상세·카드 상세 HTML만 요청한다. 이미지 다운로드·가공·업로드는 실행하지 않는다. 요청 시작 간격은 최소 3초, 병렬 요청은 1개이며 403·429에서는 배치 전체를 중단한다. 단일·배치·팩 실행은 같은 DB 잠금으로 중복 실행을 막는다.
- 공식 페이지의 대상 CID·언어와 `none` 표시가 함께 확인되는 경우만 `not_listed`로 기록한다. 이는 현재 공식 DB에 정보가 없다는 뜻이며 미발매 확정 판정은 아니다. 통신·HTML·파싱 오류는 실패로 기록하며 기존 언어 데이터를 비우지 않는다.
- 카드 상세 수록행의 유효한 `YYYY-MM-DD` 발매일을 한국 시간의 확인일과 비교한다. 발매일이 미래이고 수록번호·레어도 명칭/코드·그림 식별자/참조가 불완전한 행만 `awaiting_release`로 분리한다. 발매 당일·과거·날짜 미확인은 기존 필수 정보 검사를 유지하며, CID/PID·카드 분류 등 구조 오류는 미발매 예외로 숨기지 않는다.
- 부분 저장은 확인된 카드 본문·팩·수록번호·공식 그림 출처까지 보존한다. 없는 번호는 `unverified`, 없는 레어도/CIID는 미확정으로 남기며 조합을 추정 생성하지 않는다. 불완전한 팩의 기존 확정 조합은 보존하고 다른 정상 팩의 수록은 계속 갱신한다. 누락 필드·공식 발매일·원문 수록행 순번·확인일·재확인일은 `pendingReleases`로 실행 결과와 체크포인트에 남긴다.
- `?` 능력치는 -1, 링크 DEF는 NULL로 변환한다. 레어도 명칭은 기존 언어별 사전을 먼저 조회하고, 새 언어는 RID와 DP가 모두 일치하는 사전 항목이 하나일 때만 같은 ID에 연결한다. 모호하면 검토 필요 오류로 중단한다.
- 카드별 수집으로 팩 전체의 순서를 추정하지 않는다. 팩 상세를 수집한 경우 카드번호순의 CID 배열에서 중복 CID를 처음 나온 순서대로 제거하고 `pack_cards.position`을 1부터 기록한다. 그 밖의 미확인 값은 NULL로 보존한다.
- 팩 상세의 `og:url`에서 공식 호스트·경로·ope=1·PID·언어가 요청 대상과 일치하는지 확인한다. 제목과 수록 행 팩명은 후리가나(rt/rp)를 제외하고 br를 공백으로 변환한다. 큰 제목 차이는 경고로 기록하고 목록의 팩 이름을 유지한다. 식별자 불일치·빈 목록·페이지 분할·불완전한 카드 행은 완료로 처리하지 않는다.

배치는 `node crawler/batch.cjs <batch-id> <cid:cid:...>`로 최대 100장까지 지정한다. `CRAWL_STATE_BUCKET=ygo-synapse-transition-artworks`가 필요하다. 상태·검증용 카드 메타데이터는 `system/catalog-crawl/<batch-id>/`에 저장한다. 이미지 경로와 인덱스는 쓰지 않는다.

같은 배치 ID와 대상 목록으로 재실행하면 저장 완료 카드는 건너뛴다. 중단 당시 처리 중이던 카드는 다시 시도하고, 실패 카드는 `CRAWL_RETRY_FAILED=true`를 명시해야 재시도한다. 배치 대상 변경은 새 ID를 사용한다. Cloud Run Job의 자동 재시도는 0을 유지하고 실행별 제한 시간만 필요한 범위로 지정한다.

팩 단위 수집은 `node crawler/packs.cjs <batch-id> <pid_locale:pid_locale:...>`를 사용한다. 실행별 최대 10개 팩·100개 CID/언어 작업·500회 메타데이터 요청으로 제한한다. 공식 언어별 전체 팩 목록에서 지정 팩을 확인하되, 실제 팩 상세는 지정한 대상만 요청한다. 각 카드의 해당 언어 전체 수록을 저장하고 같은 회차의 `(cid,locale)` 중복 요청은 생략한다.

`packs` 행의 존재는 수집 완료를 뜻하지 않는다. 완료 여부·CID 목록·실패·재개 상태는 배치 체크포인트가 관리한다. 카드 저장 후 공식 CID 배열과 실제 활성 수록을 대조하고 누락/예상 외 카드가 없을 때만 팩을 완료 처리한다. 0장·페이지 분할·파싱 불완전은 검토 오류로 남기고 완료 처리하지 않는다. 새 회차의 목록 갱신은 새 배치 ID를 사용한다.

## 전체 팩 수집

`node crawler/full.cjs <full-run-id>`는 10개 언어의 전체 팩 목록을 확정한 뒤 언어별 팩을 순차 처리한다. `FULL_DISCOVERY_ONLY=true`는 목록 확인만 수행한다. API의 `/api/v2/full-crawl/status`는 현재 전환 회차 `full-20261030`의 공개 수집 상태만 읽는다.

- 기존 이미지 객체 목록과 해시를 회차 시작 때 고정하고, 실제 파일 존재를 확인한 base 후보만 연결한다. 이미지 본문 다운로드·업로드는 수행하지 않는다.
- 같은 회차의 `(cid,locale)` 성공/실패 영수증을 재사용한다. 작업 상태 파일 전체를 카드마다 덮어쓰지 않고 작은 개별 영수증과 팩 결과를 저장한다. 전체 카드 원문/HTML/이미지 사본은 체크포인트에 보관하지 않는다.
- 카드 저장 트랜잭션 안에서 원본의 보정 후 수록번호/레어도/공식출처 조합을 활성 SQL 조합과 전수 대조한다. 다른 언어 수록은 유지하고 공통 값은 영어→일본어→한국어 순의 기존 원문 우선순위를 유지한다.
- 개별 카드/팩 오류·미연결 이미지는 별도로 기록하며 다른 정상 대상을 계속 처리한다. 403/429·DB 접근/용량 장애·반복 네트워크 장애는 회차를 paused로 바꾸고 후속 태스크도 요청하지 않는다. paused 상태의 자동 재개는 하지 않는다.
- 미발매 부분 저장 카드는 성공 영수증에 `pendingReleases`를 함께 남기고 `pendingCards`·`pendingRows`로 집계한다. 해당 팩만 `pending_release`·`pendingPacks`로 구분하며 카드/팩 오류나 반복 파싱 실패에 합산하지 않는다. 다른 오류 없이 재확인 대상만 남으면 `complete_with_pending`이며, 이는 완전한 메타데이터 확인 완료와 구분한다. 같은 회차의 후속 태스크는 저장 영수증을 재사용하고 자동으로 다시 요청하지 않는다.
- 기본 작업 시간은 3시간45분이며 Cloud Run 태스크 제한시간 전에 저장하고 반환한다. 동일 인수의 순차 태스크가 이어받는다. 실행 병렬도1·태스크 자동재시도0·API 최소 인스턴스0을 유지한다. 정상 종료와 `complete_with_issues`를 구분한다.
- 전체 체크포인트는 같은 객체의 쓰기 시작 간격을 최소1.25초로 제한한다. 상태 갱신은5초 안의 중복을 합치되 중단·인계·종료 때 강제로 저장한다. GCS408/429/일시적5xx·일부 통신 오류는 최대5회 지수 지연으로 재시도하고, 실패하면 작업 종류·키·원래 상태 코드를 남긴다. 공식 사이트403/429 중단 정책과는 별개다.
- 정상 빈 목록 오류를 제외한 팩 실패5건이 연속되면 paused로 중단한다. 개별 오류를 수백 건 건너뛰며 계속하지 않는다.

중단 원인이 `FULL_CRAWL_FAILED`인 일본어 회차를 명시적으로 복구할 때는 `FULL_RESUME_ID=<새 식별자>,FULL_RECHECK_LOCALE=ja`를 실행에 지정한다. 원래 상태와 검토 목록을 `resumes/<식별자>`에 보존하고, 이미 지나간 검토 팩만 `recovery` 목록으로 처리한 뒤 원래 커서부터 계속한다. 원래 팩 결과는 유지하고 재검증 결과는 `pack-rechecks/<식별자>/`에 따로 저장한다. 정상 완료된 건만 남은 검토 수에서 차감하며 기존 CID/언어 영수증은 재사용한다. 같은 식별자는 한 번만 중단을 해제하므로, 후속 태스크가 새 차단·오류 중단을 자동 해제하지 않는다. 상태 API는 복구 목록 전체 대신 total/index/resolved/remainingIssues를 제공한다.

검토 팩의 명시적 단독 복구는 `node crawler/repair-pack.cjs <repair-id> <full-run-id> <pid_locale>`로 실행한다. 전체 작업이 이미 지나간 검토/미완료 팩 한 개만 허용한다. 별도 복구 잠금과 체크포인트를 사용하며 전체 실행의 이미지·잠금·상태/결과 파일을 변경하지 않는다. 카드 저장은 기존 CID별 트랜잭션 잠금으로 직렬화하고 해당 언어 전체 수록을 검증한다. 요청 간격 최소3초·병렬1·403/429 중단·기존 이미지 파일 연결만 허용한다. 전체 회차가 paused이면 복구도 중단한다. 공개 전체 상태의 원래 검토 건수는 유지되므로 복구 결과는 별도 체크포인트와 함께 확인한다.

### Supabase 자동 증분 크롤링

Cloud Run Job `ygo-supabase-auto-full`은 한국 시간04:00에10개 언어, `ygo-supabase-auto-quick`은12:00/22:00에ko/ja/en을 처리한다. Cloud Scheduler가 전용 호출 계정의 OAuth로 각 Job의 `:run` API를 호출한다. 기존 Firebase 예약과 수동 크롤러 Job은 별개이며 자동 생성/전환하지 않는다.

진입점은 `node crawler/automatic-run.cjs full|quick`이다. 공식 팩 목록과 SQL의 확인된 집계/소속/순서를 대조해 신규·미완료·집계 불일치 팩을 선택한다. 미발매·선별 미리보기·0장·카드 수록 정보 미완성은 재확인 목록에 유지한다. 목록에 아직 없는 SQL 미완료 팩과 기존 자동 재확인 대상도 포함한다. 선택된 언어의 대기 팩은 발매일 전에도 매 예약에서 재확인하며, 확인된 본문/번호/레어도/공식CIID 메타데이터만 저장한다. 이미지 파일 목록 조회·다운로드·업로드·기존 파일 연결 함수는 호출하지 않는다.

미리보기는 관측된 카드 수를 전체 집계로 확정하지 않고, 기존 확정 집계/순서를 보존한다. 공식 전체 목록 공개·날짜 도래·필수 카드 정보 저장·누락/초과 대조를 모두 통과한 뒤에만 전체 수록 순서와 카드 수를 확정한다. 공식 팩 제목의 미리보기/예고 날짜 문맥은 해당PID의 불완전한 수록행에만 전달하며 다른 발매 팩의 필수 검사는 유지한다. 원문 스냅샷과 번호 보정 규칙을 보존한다.

상태와 관측 메타데이터는 `system/catalog-crawl/automatic-v1/`에 저장한다. 이전 전체 수집/오류 회차는 변경하지 않는다. 공통 크롤러/단독복구 잠금·태스크/병렬1·최소3초 간격·900요청/50분 소프트 제한·60분 태스크 제한·태스크 재시도0을 사용한다. 시간/요청 제한으로 남은 팩은 다음 해당 언어 예약에서 저장된CID 진행부터 이어간다.5xx/네트워크 장애는 다음 예약으로 미루며403/429·반복 파싱/카드 오류·체크포인트 장애는 자동 재개하지 않는paused로 기록한다. `control.json`의stop은 수집을 중지하고, 명시적인 운영 재개에만 새로운resumeId를 사용한다.

`AUTO_PLAN_ONLY=true`는 DB READ ONLY·체크포인트 무쓰기 모드로 공식 팩 목록과 재확인 대상만 출력한다. 카드 상세/저장/이미지 작업 없이 Scheduler 인증과 실행 경로를 검증할 수 있다. 예약 활성화 전 이 모드로 실제 호출을 확인하고, 검증 후false로 전환한다. 운영 스케줄·Job·IAM 변경과 수집 실행은 해당 사용자 승인 범위에서만 수행한다.

### 확정 수록번호 보정

공식 원문 파싱 결과는 보존하고 `writer`의 저장 전 처리에서 `crawler/number-corrections.cjs`의 확정 규칙을 적용한다. 한국어 PID78809000의 `DP15-JP`는 `DP15-KR`, 한국어 PID78812002/78812003의 `20AP-JP`는 `20AP-KR`로 바꾸며 세 자리 숫자만 허용한다. 일본어 번호와 다른 팩은 변경하지 않는다. 독일어 PID23301000의 CID4439(고대 엘프)는 `SDY-G023`을 `SDY-G022`로 보정하고 CID4476의 `SDY-G023`은 유지한다. 전각 표기는 이 규칙으로 정규화하지 않는다.

정상·미발매 대기 수록 모두 같은 보정을 사용하며 재적용해도 값이 바뀌지 않는다. 명시적인 DB 수동 보정은 이 처리 뒤에 적용한다. 이미 저장된 번호를 보완할 때는 수록·조합 ID와 소속/순서/집계/이미지 연결을 유지한다. `audit/catalog.cjs`의 `approved_number_corrections` 검사는 같은 규칙을 사용해 보정 누락을 오류로 검출한다. 이전 배포 크롤러의 보호가 필요하면 승인된 대상별 `catalog_corrections`의 `set_field/number` 규칙을 별도로 등록한다. 코드 수정과 크롤러 배포는 구분한다.

### 미발매 재확인 목록

`CRAWL_STATE_BUCKET=ygo-synapse-transition-artworks node crawler/pending.cjs <run-id>`는 지정 회차의 체크포인트만 읽어 `CID+locale` 카드 수·수록행 수·발매일 도래 여부와 누락 필드를 출력한다. 전체 회차는 성공 영수증, 단일 배치·팩 배치·단독 복구는 상태의 카드 결과를 사용한다. 발매일이 도래하면 `due`로 표시할 뿐 공식 사이트 요청·DB 쓰기·크롤러 재실행을 수행하지 않는다.

목록은 지정 회차에서 관측한 기록이다. 이전 회차의 오류를 소급 변경하거나 이후 회차의 해결 상태를 자동 반영하지 않는다. 재확인은 별도로 승인된 새 수집 회차/복구로 실행하며, 정보가 완전해진 페이지의 저장 결과에는 `pendingReleases`가 남지 않는다. 단독 카드 실행(`run.cjs`)의 재확인 항목은 표준 출력의 저장 결과와 선택적 `CRAWL_OUTPUT` 스냅샷에 포함된다.

### 기존 ES/PT 카드 오류의 제한 재처리

`node crawler/retry-errors.cjs <retry-id> <full-run-id>`는 종료된 전체 회차의 ES/PT `OFFICIAL_VARIANT_INCOMPLETE` 오류만 새 회차에서 처리한다. `RETRY_EXPECTED_ERRORS`와 승인된 대상 배열의 SHA-256인 `RETRY_TARGET_SHA256`을 반드시 지정한다. 배열은 `{cid,code,locale}` 순서의 객체를 locale·CID 순으로 정렬한 JSON이며, 원래 오류 영수증의 개수·중복·언어·오류 코드·해시와 원래 성공 영수증 부재를 저장 전에 확인한다.

각 대상은 해당 언어의 카드 상세만 한 번 요청한다. 전체 팩/언어 수집·이미지 파일/연결 변경은 하지 않는다. 기존 공통 원문의 우선순위와 다른 언어·수동 이미지 연결을 유지하고, 저장 트랜잭션의 수록 대조를 통과한 결과만 새 회차 영수증과 상태에 기록한다. 원래 전체 회차의 상태·팩 결과·오류 영수증은 유지한다. 새 회차의 부분 저장은 같은 `pending.cjs` 명령으로 조회한다.

동일 DB 잠금·요청 간격 최소3초·병렬1·403/429 즉시 중단·연속 오류3건 중단을 적용한다. 완료·대기 완료·실패·중단한 회차를 자동 재개하지 않는다. 실행 인수·환경·태스크1·시간 제한은 Cloud Run 실행에만 지정하고 태스크 자동 재시도0을 유지한다. `Dockerfile.crawler`는 기존 배포 digest에 크롤러 소스만 추가하는 배포 경계이며 전용 ignore 목록으로 UI/API·비공개 기록·자격증명을 제외한다.

## 실행

기존 서버 상태를 확인한 뒤 필요한 컨테이너만 실행한다. 기본 UI 수정은 public을 편집하고 새로고침한다. API 서버 코드·Compose 변경 시 아래 빌드/교체를 수행한다. 빌드는 public 원본과 같은 출처 UI 자산만 사용하며 이전 생성본 캐시가 필요하지 않다.

```sh
docker compose -f transition/compose.yaml build api
docker compose -f transition/compose.yaml up -d --no-deps api
```

PostgreSQL 검사는 기본 CI와 같은 목록을 별도 Compose 프로젝트에서 실행한다.

```sh
docker compose -p ygo-sql-validation -f transition/compose.yaml --profile test up --abort-on-container-exit --exit-code-from tests tests
docker compose -p ygo-sql-validation -f transition/compose.yaml --profile test down
```

백룡의 원격 수동 수집은 아래 명령으로 실행한다. 완료 여부와 오류는 Job 실행 상태·로그에서 확인한다.

```sh
gcloud run jobs execute ygo-supabase-crawler --project ygo-synapse --region asia-northeast3 --wait
```

`supabase/migrations/`는 적용 이력이다. `sql/10-schema.sql`은 로컬 부트스트랩이며 `20-local-role.sql`, `30-local-fixtures.sql`은 로컬 전용이다. `import/`의 초기 변환 도구는 구 스키마 재현용이며 새 스키마에 다시 실행하지 않는다. 원본 자료·변환 SQL은 웹에 게시하지 않는다.

배포 준비가 필요하면 `prepare-preview.cjs`로 public의 허용 정적 자산을 변환 없이 복사하거나 이미지의 `/app/web/`를 `previews/supabase-transition/site/`로 추출한다. 이 디렉터리는 편집·로컬 실행 원본이 아니다. Hosting 배포는 별도 승인된 미리보기 채널만 대상으로 한다. 채널 만료가 Cloud Run·DB를 삭제하지는 않는다. API는 상시 대기 인스턴스를 유지하지 않는다.

## 로컬 사용자 데이터 연결과 전환 범위

Firebase 모드의 브라우저는 `/api/v2/registration?includeUserData=true`에서 현재 UID의 가입 여부와 초기 자료를 함께 확인한다. 가입된 회원의 `initialData`는 기존 `/api/v2/bootstrap` 전체 응답이며 인벤토리·설정·현재 권한/멤버십을 포함한다. 미가입자는 동의 버전만 받고 기존 약관 동의 화면에서 두 문서에 동의한 뒤 서버가 반환한 버전을 제출한다. 가입 상태 조회와 동의 저장은 Firebase ID 토큰과 App Check를 요구한다. 파라미터 없는 가입 GET·`includeUserData=false`·동의 POST·bootstrap은 기존 계약을 유지한다. 구형 API에 `initialData` 필드가 없을 때만 브라우저가 같은 Supabase bootstrap을 별도로 조회하며, 존재하는 초기 자료가 불완전하거나 UID가 다르면 준비 완료로 처리하지 않는다. 가입은 프로필 또는 활성 인벤토리의 존재로 판정한다. 인벤토리만 있는 기존 회원의 조회·가입 재요청은 프로필이나 동의를 생성하지 않는다. `app.inventory_heads`가 인벤토리 상태·revision·삭제 세대·다음 위치 번호를 보관한다.

초기 자료의 `inventoryCatalogVersion:1`은 `catalog/registration`에서 `includeDetails:true, inventoryOnly:true`를 지원한다는 표식이다. 이 요청도 App Check와 기존 CID25개 제한을 유지하며 전체 이름·수록·변형·일러스트·레어도에서 설명문만 제외하고 카드에 `inventoryOnly:true`를 반환한다. `cards/:cid`와 기존 상세 응답은 전체 형식을 유지한다. 브라우저는 목록용 자료를 완전한 상세로 취급하지 않고 상세 진입에서 같은 CID 요청을 공유한다. 표식이 없는 구형 API에는 목록 전용 옵션을 보내지 않는다.

초기 자료의 `inventoryCatalogBatchVersion:1`은 `POST /api/v2/catalog/inventory-batches`를 지원한다는 표식이다. 본문은 `{locale,groups:[{index,cids}]}`이며 묶음1~4개·묶음당 CID1~25개·전체 CID 중복 금지·고유한0이상 안전 정수 index·기존16KiB 본문 한도를 적용한다. App Check를 먼저 검증하고 전체 입력이 유효해야 SQL을 실행한다. 응답은 `{success:true,groups:[{index,cards}]}`이며 각 cards는 기존25종 `inventoryOnly:true` 결과와 같다. 서버는 전체 최대100종을 기본 카드·통합 상세의 두 SQL로 읽고, 비활성 변형까지 포함한 레어도를 원래25종 묶음별로 나누어 정렬을 보존한다. SQL은 요청당 한 번에1개씩 실행하고 취소를 확인하면 다음 SQL을 시작하지 않는다. 브라우저는 HTTP 최대2개를 유지하고 전체 결과 검증 뒤 한 번 반영한다. 새 표식이 없는 API는 기존 경로를 사용하며 오류·429 뒤 자동으로 작은 요청을 보내지 않는다. SQL 쿼리 수는 최대4묶음당8개에서2개로 줄이며 HTTP·응답 계약과 보호 조건은 유지한다. 두 SQL은 같은 대여 연결에서 순차 실행하고 완료·오류·취소 후 반환한다. API 풀의 유휴 유지 시간은120초이며 TCP keepalive를 사용한다. 기존 최대4개·TLS·UID 트랜잭션 로컬 경계는 유지한다. 초기 자료의 `inventoryCatalogWireVersion:1`을 확인한 클라이언트만 `wireFormat:"shared-rarities-v1"`을 요청할 수 있다. 해당 응답은 `wireVersion:1`이며 레어도 배열을 묶음의 `rarities`에 한 번만 넣고 카드에서는 생략한다. 클라이언트는 검증 후 기존 카드 배열로 복원한다. 형식 미지정·기존 클라이언트의 응답은 그대로이고, 형식 오류는 다른 경로로 재시도하지 않는다.

5005는 이 카탈로그 POST와 기존 카탈로그/가입 경로의 App Check 헤더를 고정 시험 API에 전달한다. 카탈로그 POST·초기 자료 GET은 원시 HTTPS 전송으로 압축 본문·길이·인코딩을 보존하고 Origin/본문 한도/redirect 거부/취소 정책은 유지한다. 프론트엔드는 원본 public을 새로고침해 읽지만 local-preview 서버 코드 변경은 후보 이미지와 실행 컨테이너 적용을 별도로 확인한다.

초기 자료는 같은 UID·RLS·읽기 스냅샷 안에서 두 SELECT로 조회한다. 프로필/위치/설정과 일반 항목 행을 분리하며 식별자·수량 문자열/날짜/정렬 계약을 유지한다. 호환 집계는 같은 항목 행에서 BigInt 수량과 수록 ID 집합으로 계산해 추가 DB 집계를 하지 않는다. 초기 가입 GET과 bootstrap은 `no-store`를 보존한 gzip/Brotli 협상을 지원한다. 가입 GET의 Firebase ID 토큰과 App Check 검증은 독립 실행하되 둘 다 통과해야 자료를 조회한다. 현재 계정 권한 조회는 자료 조회 뒤에 유지한다.

`GET /api/v2/migrateFromData`, `GET /api/v2/migrateFromSheet`는 같은 UID·기존 작업 키의 가져오기 영수증을 조회한다. 이력 대조가 확인되기 전에는 조회되지 않은 기록을 `missing`으로 응답하지 않으며 신규 ID 저장을 차단한다. API 역할은 자신의 새 예약을 만들고 완료 또는 취소할 수 있다. 기존 영수증과 대조 완료 표식은 별도의 이전 작업에서 관리한다.

`POST /api/v2/clearUserData`는 UUID `requestId`를 받아 보유 카드·위치를 삭제하고 삭제 세대와 revision을 올린다. 위치 번호 순서와 완료 영수증을 보존하고 진행 중인 가져오기 예약은 취소한다. 같은 UID의 같은 초기화 ID는 최초 영수증을 반환한다.

`GET /api/v2/checkSheet`는 공개 MyCard 시트의 수량과 지문을 반환한다. 가져오기 영수증 조회에서 `missing`과 함께 받은 세대를 첫 저장 시도에 사용한다. 파일·시트 저장은 쿼리의 `importRequestId`, `importFingerprint`, `importGeneration`을 본문 수신 전에 현재 UID에 예약한다. 본문의 ID와 지문을 대조하고 동일 UID 잠금 아래 수량과 영수증을 함께 확정한다. 같은 API 프로세스에서 UID·요청 ID·지문·세대가 같은 시트 저장은 진행 중인 읽기와 저장을 공유한다. 시트 읽기는 잠금 밖에서 수행하며 미리보기와 실제 저장의 지문이 다르면 저장을 거부한다. 같은 ID와 지문의 완료 결과는 기존 영수증으로 재사용한다. 브라우저는 응답이 확인될 때까지 처음 사용한 ID와 세대를 보관한다.

가져오기 원본의 수록번호·레어도·일러스트 및 위치를 저장한다. 카탈로그의 이름·수록번호·레어도·공식 그림 번호가 한 변형으로 확정될 때만 변형 ID를 연결한다. 나머지 원본은 미확정 항목으로 보존한다. 브라우저는 저장 시 `inventoryView=delta`를 요청한다. 신규 저장에서 반환된 변경 항목의 ID·최종 수량과 새 위치는 로컬 목록이 직전 revision일 때 병합한다. 버전이 맞지 않거나 이전 영수증을 복구할 때는 bootstrap으로 현재 목록을 확인한다. 기존 호출의 저장 결과와 영수증에는 `updatedItems`를 제공한다.

새 API는 UID·인벤토리 상태·영수증 스키마를 기동 시 확인한다. 격리 `database-test`는 마이그레이션을 초기화 시 적용한다. 원격 적용을 계획할 때는 기존 API가 읽는 `user_profiles.inventory_revision`과 신규 외래 키의 변경을 고려해 API 교체 순서와 복구를 함께 검증한다.

팩 등록은 Supabase의 이름·PID·발매 언어로 팩을 찾고 확정된 수록 순서와 활성 변형을 등록표에 채운다. 덱 등록은 공식 덱 코드 및 상세 페이지를 조회하고 카드 순서와 반복 행을 유지한다. 사진 등록은 기존 Draw2 분석에 Firebase App Check를 전달하고 확인한 후보의 CID를 등록표의 카드 조회에 사용한다. 사진에서 받은 그림 번호는 해당 CID와 그림 출처가 한 그룹으로 연결된 경우에 입력한다.

일반·팩·덱·사진에서 확정한 등록 행은 `POST /api/v2/inventory/add-batch`에 전달한다. UID 잠금에서 초기화 세대와 작업 영수증을 확인하고 성공한 행·새 위치·행별 결과를 한 트랜잭션에서 확정한다. 동일 요청 ID는 결과를 재사용한다. 5005의 원격 시험 API에서 이 경로를 사용하려면 API 반영 및 실제 덱·사진의 App Check 검증이 필요하다.

`GET /api/v2/bootstrap`과 `GET /api/v2/membership`은 철회 검사한 Firebase UID의 Supabase 원본과 현재 Auth 계정 권한을 읽는다. `accountRole`은 최신 `role: owner`, `role: admin`, `admin: true`로 판정하며 오래된 ID 토큰의 역할을 사용하지 않는다. `membership`은 최종 혜택, `sourceMembership`은 실제 외부 인증 상태다. 소유자·관리자 혜택을 외부 회원으로 저장하거나 표시하지 않는다. 원본·계정 혜택이 모두 없으면 `unknown`, 확인된 비회원은 `none`으로 구분한다. 현재 계정 확인 실패는503, 비활성·삭제 계정은401이며 과거 권한으로 대체하지 않는다.

원본 조회는 기존 멤버십 writer 연결의 본인 행 읽기 권한을 사용한다. 기본 API DB 로그인에 제공자 식별자 조회 권한을 추가하지 않으며 응답에도 외부 계정 식별자·전체 Auth 레코드·다른 claims를 포함하지 않는다. `membershipClaims`는 SQL 원본으로 만든 기존 writer 호환 권한 버전과 최신 Auth 요약을 읽기 전용으로 대조한다. 외부 원본·기존 요약이 모두 없으면 `not_required`, 불일치는 `pending`이다. 조회에서 Auth/DB를 쓰지 않는다. 브라우저의 `getUserData`에 `membershipClaimsOnly`를 지정하면 전체 목록 없이 이 경량 조회를 사용한다. 실제 관리자 작업의 세션·권한 검사는 별도로 유지한다.

bootstrap의 프로필에는 `createdAt`이 포함되며 프로필 없는 회원은 null이다. 로그인·설정 진입·외부 인증 완료에서 같은 회원 결과를 적용한다. 설정 진입의 확인 실패는 과거 혜택을 해제해 확인 필요로 표시한다. Discord 시작의 `redirectUri`는 기존 허용 목록으로 검사하여 인증 요청에 고정한다.

로그인 전용 `GET /api/v2/registration?includeUserData=true&initialView=inventory-v1&inventoryLocale=ko`는 기존 Firebase 인증·App Check·최신 Auth/멤버십 확인·no-store를 유지하면서 `initialView`를 반환한다. 상세 계약은 [개발 가이드](../docs/Development/guide_development.md)의 기본 데이터 연결을 따른다. `transition/api/login-view.cjs`는 기존 초기 두 SELECT와 같은 본인 RLS 스냅샷에서 보유 표시용 카탈로그만 한 SELECT로 읽는다. 빈 카탈로그는 SQL을 추가하지 않는다. 클라이언트는 `public/backend/inventory-state.js`의 고정 열/참조/집계 검사를 통과한 전체 자료만 반영하며, 전체 카드 상세는 필요할 때 기존 경로로 조회한다. 전용 파라미터가 없는 기존 응답은 유지한다. 이 경로에 DB 스키마·역할·권한 추가는 필요하지 않다.

`POST /api/v2/membership/{discord|youtube}/{start|verify}`는 Firebase 모드와 전용 `TRANSITION_MEMBERSHIP_DATABASE_URL`에서 동작한다. 같은 DB의 멤버십 writer 로그인으로 연결한다. Discord를 활성화하려면 기존 허용 복귀 주소를 `TRANSITION_DISCORD_REDIRECT_URI`에, 기존 OAuth 설정은 `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_GUILD_ID`에 전달한다. YouTube는 채널 소유 확인과 검증된 명단의 등급을 사용한다. 명단 revision이 없거나 인증 중 변경되면 상태를 저장하지 않는다. 명단 발행은 `hashtextextended('app.youtube_roster',0)` 키의 배타 트랜잭션 잠금 아래 행과 revision을 함께 교체한다.

설정 화면은 Firebase 모드에서 현재 Firebase 계정의 ID 토큰과 App Check를 사용한다. 외부 검증이 끝나면 계정을 다시 확인한 뒤 같은 일회용 요청의 완료와 상태 저장을 한 트랜잭션에서 처리한다. 인증 코드와 액세스 토큰은 저장하지 않는다. 기존 조회 역할은 제공자 계정 식별자와 인증 요청 테이블을 읽을 수 없다.

기존 `syncYoutubeMembershipCsvFromDrive`는 `MEMBERSHIP_DRIVE_ROSTER_BACKEND=supabase`와 전용 Secret `MEMBERSHIP_DRIVE_SUPABASE_URL`이 설정된 경우 Supabase에 전체 명단을 발행한다. 발행용 로그인에는 `synapse_roster_publisher`만 연결한다. 명단과 YouTube 상태 및 claims 갱신 대상은 한 트랜잭션에서 확정한다. 예약 함수는 미확정 claims를 다음 실행에서 다시 확인한다. 운영 활성화 순서에는 기존 Firebase claims writer를 정리하고 쓰기 권한을 전환하는 단계가 필요하다.

관리자 페이지와 관리자 백엔드는 `ADMIN_SESSION_BACKEND=supabase`일 때 `app.admin_web_sessions`를 사용한다. `SUPABASE_PROJECT_REF` 및 `ADMIN_SESSION_SUPABASE_URL` Secret이 필요하며, DB 로그인 `synapse_admin_session_api`에는 전용 역할 `synapse_admin_session_store`만 부여한다. 연결은 `sslmode=verify-full`을 사용한다. Firebase Auth와 UID는 유지하며 DB에는 쿠키의 SHA-256 해시, UID, 활동 시각, 절대 만료 시각만 저장한다. 30분간 활동이 없거나 발급 12시간이 지나면 차단한다. 기본 선택은 기존 저장소다. 운영 전환에서 기존 유효 세션을 유지하려면 원본 쓰기 중단과 유효 행 승계 및 대조가 선행돼야 한다. 새 저장소에서 누락된 세션을 기존 저장소로 다시 조회하지 않는다.

유효 세션 승계는 공통 writer의 등록된 Cloud Run Job에서 실행한다. `node scripts/user_writer_job.cjs session-inherit --backend legacy|rtdb --epoch N`은 활성 원본의 집계만 반환한다. `legacy`는 Firestore다. 두 원본을 합치지 않으며 운영 대상과 epoch는 기존 writer 설정·상태와 일치해야 한다.

1. 원본 관리자 세션·권한 writer의 새 요청을 차단하고, 기존 인스턴스·Job·진행 중 쓰기의 종료를 확인한다. 공통 writer 상태는 `draining`이며 미확정 작업과 진행 중 복사가 없어야 한다. Supabase 관리자 경로의 트래픽도 승계가 확정될 때까지 차단한다.
2. 같은 명령에 `--apply --writers-drained`를 붙여 승계한다. 전용 로그인 `synapse_admin_session_import_api`에는 `synapse_admin_session_importer`만 부여한다. Job은 `ADMIN_SESSION_IMPORT_SUPABASE_URL` Secret과 `SUPABASE_PROJECT_REF`로 대상에 연결한다. 대상 세션 테이블이 비어 있어야 하며 해시·UID·원래 시각과 완료 표식을 한 트랜잭션으로 기록한다. 삭제·만료·권한 회수 행은 제외한다. 같은 원본, writer 실행 ID, epoch로 다시 호출하면 완료 건수만 반환한다.
3. `imported`를 미리보기와 대조한다. 승계 중 만료 또는 권한 회수가 확인된 행은 집계에서 별도로 표시한다. 기존 쿠키의 최종 유효성은 전환 후에도 각 요청에서 Firebase Auth와 Supabase로 확인한다. 해시에는 쿠키의 `auth_time`이 없으므로 승계에서는 계정의 철회 기준이 세션 발급 초보다 나중인 경우를 제외한다.

`getCardInfo`는 `CARD_API_ACCESS_BACKEND=supabase`에서 키·사용량·CORS에 `app.card_api_keys`를 사용한다. `SUPABASE_PROJECT_REF`와 `CARD_API_SUPABASE_URL` Secret을 설정하고 로그인 `synapse_card_api_read`에는 `synapse_card_api_runtime`만 부여한다. 카드 조회 경로는 기존 카드 설정을 따른다. 요청은 키별 행을 잠가 최신 해시·활성·만료·출처를 확인하고 분·UTC 일 한도를 함께 차감한다. `OPTIONS`는 등록 출처의 합집합을 확인한다.

키 발급·교체·중지는 관리형 Job에서 `scripts/manage_card_api_keys.js`의 `--supabase` 대상으로 실행한다. 관리 Secret은 `CARD_API_MANAGEMENT_SUPABASE_URL`이며 로그인 `synapse_card_api_manage`에는 `synapse_card_api_manager`만 부여한다. 두 DB 연결 모두 `sslmode=verify-full`을 요구한다.

기존 키의 승계는 `node scripts/user_writer_job.cjs api-access-inherit --backend legacy|rtdb --epoch N`으로 집계를 먼저 확인한다. `legacy`는 Firestore다. 활성 원본의 카드 API·키 관리 트래픽을 중단하고, 기존 writer와 요청이 모두 끝나 공통 writer가 미확정 작업 없이 `draining`인 상태에서 같은 명령에 `--apply --writers-drained`를 붙인다. 빈 대상에 키 ID·비밀 해시·활성 및 만료 상태·분/일 창과 카운터·CORS를 완료 표식과 함께 기록한다. 동일 원본과 실행 ID·epoch의 재호출은 완료 건수를 반환한다. 승계 대조 후 Supabase의 카드 API 및 관리 트래픽을 연다.

관리자 홈의 CSV 미리보기·수동 발행·결과 조회는 같은 설정으로 동일한 활성 명단과 작업 영수증을 사용한다. 발행 직전 현재 관리자 세션과 역할을 다시 대조한다. 명단은 발행됐지만 계정 권한 갱신이 남아 있다면 결과 확인 요청에서 이어서 처리할 수 있다.

`MEMBERSHIP_DRIVE_ROSTER_BACKEND=supabase`에서는 기존 Discord·YouTube 시작/검증 함수도 전환 API와 동일한 인증 요청·상태 테이블을 사용한다. 기존 함수에는 같은 프로젝트의 `MEMBERSHIP_VERIFICATION_SUPABASE_URL` Secret을 연결하며 로그인은 `synapse_membership_api`다. 기존 Discord 복귀 주소는 요청 해시와 함께 고정한다. 기존 `uploadMembershipCsv` API, 관리형 Job의 `scripts/upload_membership_csv.js --supabase`, 관리자 화면, Drive 예약 함수는 동일한 Supabase 명단과 발행 영수증을 사용한다.

제공자 인증은 결과와 Firebase 권한 갱신 대기 항목을 같은 트랜잭션에서 기록한다. 예약 함수는 Drive 가져오기가 비활성인 경우에도 대기 항목을 처리한다. CSV 발행은 결과 반환 전에 제한된 수의 대기 항목을 처리하며 남은 항목은 예약 실행에서 재시도한다. 멤버십 갱신과 관리자 역할 변경은 동일 UID 잠금 뒤 최신 Firebase claims를 읽어 각자 담당하는 필드만 합친다. 구 RTDB 프로필 트리거는 Supabase 모드에서 claims 쓰기를 종료한다. 운영 전환에서는 모든 관련 함수에 동일한 backend와 DB 프로젝트를 지정하고 이전 버전의 함수·이벤트·관리 작업을 끝낸 뒤 새 쓰기를 연다.

회원·인벤토리 승계는 관리형 Job의 `node scripts/user_writer_job.cjs user-inventory-inherit --backend legacy|rtdb --epoch N`으로 미리 본다. `legacy`는 Firestore 프로필과 Storage 인벤토리 및 기존 writer 상태를 사용한다. Firebase Auth는 그대로 유지한다. 프로필이 없어도 활성 인벤토리가 있으면 같은 UID의 기존 회원이며 프로필·동의를 만들지 않는다. 가입 회원의 bootstrap은 `hasProfile`과 `inventoryState`(`missing`, `active`, `deleted`)로 프로필 유무와 인벤토리 상태를 구분한다. 기존 가입 판정에 포함되지 않는 Auth 전용 계정은 계속 Firebase에만 남는다. 삭제 표식은 세대와 다음 위치 번호를 유지한다.

적용 전에는 원본과 대상의 쓰기를 중단하고, 미확정 작업 없는 `draining` 상태에서 `--apply --writers-drained`를 추가한다. 빈 대상에만 쓸 수 있다. Job에 `USER_INVENTORY_IMPORT_SUPABASE_URL`과 `SUPABASE_PROJECT_REF`를 지정하고, 로그인 `synapse_user_inventory_import_api`에 `synapse_user_inventory_importer`를 부여한다. 프로필·설정·확인된 동의와 인벤토리를 트랜잭션에서 대조한다. 유일하게 일치하지 않는 카드 수록은 원래 식별자와 수량을 유지한 채 미확정으로 저장한다. 성공 뒤 멤버십과 가져오기 영수증을 차례로 승계한다.

기존 회원 연결과 활성 명단의 승계는 `node scripts/user_writer_job.cjs membership-inherit --backend legacy|rtdb --epoch N`으로 미리 본다. `legacy`는 Firestore다. 현재 활성 원본의 프로필과 명단 포인터를 읽고 UID별 상태와 명단 건수를 집계한다. 확인된 연결은 기존 UID와 제공자 계정 식별자로 이어지고, 검증 근거가 없는 구형 제공자 연결은 재인증 대상으로 집계한다. 원본에 멤버십 기록이 없는 사용자의 상태는 `unknown`으로 조회된다.

적용 전에 Supabase의 UID 기반 계정 승계를 마치고 원본·대상 멤버십 인증 및 명단 발행 트래픽을 중단한다. 활성 YouTube 상태·등급과 현재 명단이 어긋난 행은 원본에서 대조한다. 기존 작업이 끝나고 공통 writer가 미확정 작업 없는 `draining` 상태이면 같은 명령에 `--apply --writers-drained`를 추가한다. 관리형 Job은 `MEMBERSHIP_IMPORT_SUPABASE_URL` Secret과 `SUPABASE_PROJECT_REF`를 사용하며, 로그인 `synapse_membership_import_api`에 `synapse_membership_importer`를 부여한다. 대상 UID가 모두 존재하고 멤버십·명단 대상이 비어 있으면 상태·명단·활성 발행 기록과 완료 표식을 한 번에 기록한다. 같은 원본·실행 ID·epoch의 재호출은 완료 집계를 반환한다.

활성 명단의 revision과 발행 영수증을 보존한다. 이전 CSV 형식에 발행 시각이 없으면 마지막으로 확인 가능한 행 갱신 시각을 Drive 파일 비교에 사용하고, 그 시각도 없으면 승계 시각을 기준으로 삼는다. Firebase claims와 운영 역할은 기존 Auth 계정에서 유지한다.

파일·시트 가져오기 영수증은 관리형 Job에서 `node scripts/user_writer_job.cjs import-receipts-inherit --backend legacy|rtdb --epoch N`으로 미리 본다. 등록된 writer 실행의 현재 저널과 이전 backend epoch를 포함한 보관 이력을 함께 확인한다. 요청 ID로 저장된 완료 결과와 취소 상태가 승계 대상이며, 요청 ID 없이 처리된 구형 호출은 재전송에 사용할 영수증이 없다.

대상 계정과 인벤토리의 별도 승계·대조를 마치고, 원본 writer와 이력 정리 작업을 중지한다. 미확정 작업이 없는 `draining` 상태에서 같은 명령에 `--apply --writers-drained`를 추가한다. 관리형 Job은 `IMPORT_RECEIPT_SUPABASE_URL`과 `SUPABASE_PROJECT_REF`를 사용하며, 로그인 `synapse_import_receipt_api`에 `synapse_import_receipt_importer`를 부여한다. 대상 영수증은 비어 있어야 한다. 이력의 건수와 영수증별 요청 해시·상태·결과를 대조한 뒤, 영수증 기록과 신규 가져오기 허용을 같은 트랜잭션에서 처리한다. 원본이 달라지거나 대조가 실패하면 허용 상태는 열리지 않는다. 이 작업은 인벤토리 수량을 쓰지 않는다.

Firebase 인증 모드의 전환 API는 보호된 POST마다 회원·인벤토리, 멤버십, 가져오기 영수증, 관리자 세션, 카드 API 다섯 승계의 writer 실행 ID·backend·epoch와 최종 완료 표식이 일치하는지 확인한다. 가져오기 이력 대조도 완료 상태여야 한다. 조건이 충족되지 않으면 `503 CUTOVER_WRITE_UNAVAILABLE`로 응답한다. 샘플 인증 모드는 기존 시험 DB를 사용한다.

전환을 시작하기 전에 기존 Firebase 쓰기 함수와 관리 CLI에 `USER_CUTOVER_WRITE_GATE=required`를 지정하고, 최종 완료 뒤 재개할 경로에 읽기 전용 `USER_CUTOVER_GATE_SUPABASE_URL` Secret을 연결한다. 이 로그인 `synapse_cutover_gate_api`에는 `synapse_cutover_gate_reader`만 부여한다. 전환 설정이 없는 구 리비전, 이미 시작한 요청과 작업, 별도 쓰기 도구가 종료됐는지 확인한 뒤 원본 writer를 drain한다. 관리자 세션과 카드 API 요청은 조회 과정에서도 세션 활동 또는 사용량을 저장할 수 있어 함께 차단한다. 원본 전용 가입·인벤토리 함수 및 이력/claims 작업은 전환 설정을 유지하는 동안 닫아 둔다. CSV·멤버십, 관리자, 카드 API 경로는 해당 Supabase backend를 지정한 경우에만 완료 후 다시 실행한다.

다섯 작업을 적용한 뒤 관리 Job에서 `node scripts/user_writer_job.cjs finalize-cutover --backend legacy|rtdb --epoch N`으로 완료 표식과 대상 집계를 미리 대조한다. Job의 `USER_CUTOVER_RELEASE_SUPABASE_URL`은 `synapse_cutover_release_api` 로그인과 `synapse_cutover_releaser` 역할을 사용한다. 집계와 원본 상태를 확인한 뒤 같은 명령에 `--apply --writers-drained --review-digest HEX`를 추가한다. 명령은 다시 대조한 결과가 확인한 지문과 같을 때만 완료 표식을 기록한다. 대조 오류·누락·세대 불일치에서는 쓰기 차단을 유지한다.

실제 사용자 이전·신규 가입·계정 연결/탈퇴·멤버십 명단 발행과 Firebase claims 동기화·관리자는 기능별 연결 범위다. 미지원 호출은 FEATURE_NOT_CONNECTED로 종료한다. CSV 내보내기는 브라우저에서 기존 보유 목록으로 생성한다. 초기화·가져오기 저장은 시험 API와 스키마 적용 범위를 확인한다. Firebase 인증·멤버십·관리자 등의 기존 코드와 비활성 서비스 로더는 기능별 연결을 위해 보존한다.

## 카드 데이터 정합성 검사

`python3 transition/audit-catalog.py --pack-limit 20`은 기존 GCP 로그인과 시험 API용 Secret 참조를 사용해 Docker에서 읽기 전용 검사를 실행한다. 토큰·DSN은 메모리와 stdin으로만 전달한다. 원격 DB·체크포인트·이미지·크롤러 설정을 쓰지 않으며 서버를 배포하거나 재시작하지 않는다. 결과 JSON은 필요할 때 private/의 해당 작업일 증거 폴더로 리디렉션한다.

- DB 검사는 `REPEATABLE READ READ ONLY`, 쿼리 30초·잠금 대기 2초 제한을 사용한다. 수집 완료 범위는 해당 회차의 체크포인트로 고정하므로 현재 팩과 아직 돌지 않은 언어의 기존 시험 데이터를 팩 누락으로 판정하지 않는다.
- 완료 팩의 카드 수·순서, 수록/조합 중복, 카드·언어·레어도·공식 일러스트 출처 연결을 검사한다. 보존된 비활성 수록은 현재 조합 검사에서 제외한다.
- 공식 팩 원문과 CID/순서 대조는 언어마다 완료 구간에 균등한 표본을 선택한다. `--pack-limit 0`은 완료 구간 전체 원문 대조이며 체크포인트 조회량이 커진다. `coverage`의 대조 수·검토·증거 누락을 함께 읽고 표본을 전수 대조로 해석하지 않는다. 일본어 복구 결과가 있으면 원래 실패 결과 대신 복구 스냅샷을 사용한다. 별도 단독 팩 복구는 원래 검토 기록이 남으므로 결과를 따로 확인한다.
- `error`는 구조·필수 연결 위반, `review`는 사람 확인 대상(전각 수록번호·같은 팩의 번호 중복·DP 미정 등), `pending`은 이미지 연결 대기다. 번호 없음·NULL 수치·다른 팩의 같은 번호·미확정 공통 그림 그룹은 오류가 아니다.
- `unresolvedImageSources`는 CID+언어+공식 CIID 건수다. `unresolvedImageCidCiidPairs`는 언어를 제거한 번호 쌍이며 같은 실제 그림이나 고유 이미지 파일 개수가 아니다. 이 검사는 파일 내용·검열 여부·서로 다른 지역 CIID의 그림 동일성을 판정하지 않는다.
- `--sql`은 DB에 접속하지 않고 조회 SQL과 체크포인트 대조 범위만 만든다. 결과에는 비밀값이 없으며 Supabase SQL 도구에서 별도 읽기 전용 트랜잭션으로 실행할 수 있다.
- 단위 검사는 `transition/api/test/catalog-audit.test.cjs`, 합성 PostgreSQL 검사는 `transition/test/catalog-audit-db.cjs`를 Docker에서 실행한다. 후자는 이름이 고정된 전용 `demo_synapse_audit` DB만 사용하며 그 합성 자료를 초기화한다. 기존 개발 DB를 연결하지 않는다.
