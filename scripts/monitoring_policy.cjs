'use strict';

const { maxAge } = require('./backup_policy.cjs');

// 예약 실행 한 건의 종료 상태와 같은 실행 ID의 로그, 종료 후 읽은 대기열만 사용한다.
// overdue는 실행별 허용 시간이 지났을 때만 true로 전달한다.
function refreshStatus(run) {
  const { execution, result, login, dirty, pending } = run;
  const same = event => !!execution && event?.execution === execution;
  if (run.failed || (same(login) && login.status === 'retry-next-run')
      || (same(result) && ['paused','deferred'].includes(result.status))) return 'alert';
  if (!run.done || !same(result) || !same(login) || result.stage !== 'automatic-result'
      || login.stage !== 'login-catalog' || !Number.isSafeInteger(login.refreshed)
      || login.refreshed < 0 || dirty !== 0 || pending !== 0) return run.overdue ? 'alert' : 'wait';
  if (result.status !== 'complete' || result.review !== 0 || result.pending !== 0) return 'review';
  return 'ok';
}

// 검토용 임계값. 실제 알림·과금 설정 및 외부 전송 없음. 비용은 사용자가 정한 월 예산 대비 비율.
function health({ requests, errors, p95ms, baselineMs, dbRatio, budgetRatio, backupAgeMs, backupVerified }) {
  function ratio(value, warn, alert) {
    if (!Number.isFinite(value) || value < 0) return 'unknown';
    return value >= alert ? 'alert' : value >= warn ? 'review' : 'ok';
  }
  const valid = Number.isSafeInteger(requests) && requests > 0
    && Number.isSafeInteger(errors) && errors >= 0 && errors <= requests;
  return {
    server: !valid ? 'unknown' : errors >= 3 ? ratio(errors / requests, 0.01, 0.05) : errors ? 'review' : 'ok',
    latency: Number.isFinite(baselineMs) && baselineMs > 0 && Number.isFinite(p95ms)
      ? ratio(p95ms / baselineMs, 1.5, 2) : 'unknown',
    database: ratio(dbRatio, 0.8, 0.9),
    budget: ratio(budgetRatio, 0.8, 1),
    backup: backupVerified === false || backupAgeMs > maxAge ? 'alert'
      : backupVerified === true && Number.isFinite(backupAgeMs) && backupAgeMs >= 0 ? 'ok' : 'unknown'
  };
}

module.exports = { refreshStatus, health };
