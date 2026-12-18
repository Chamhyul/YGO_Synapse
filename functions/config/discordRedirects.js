'use strict';

// Discord 제공자와 인증 상태 저장소에서 같은 복귀 주소를 검증한다.
const DISCORD_REDIRECTS = new Set([
  'https://ygosynapse.com/',
  'https://ygo-synapse.web.app/',
  'http://localhost:5005/',
]);
module.exports = { DISCORD_REDIRECTS };
