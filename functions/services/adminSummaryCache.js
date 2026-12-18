'use strict';

// 홈의 초기 HTML에만 더 긴 재사용 시간을 허용한다. 수동 조회는 기존 1분 기준이다.
const CACHE_MS = 60_000;
const HOME_CACHE_MS = 3 * CACHE_MS;

function canReuseSummary(cached, now, home) {
  if (!cached) return false;
  const age = now - cached.time;
  return age >= 0 && age < (home === true ? HOME_CACHE_MS : CACHE_MS);
}

module.exports = { CACHE_MS, HOME_CACHE_MS, canReuseSummary };
