'use strict';
const { createHash, randomBytes } = require('node:crypto');
const EVENT = 'admin_action_v1';
const ACTIONS = Object.freeze({ 'notice.add': 'notice', 'notice.update': 'notice', 'notice.delete': 'notice',
  'membership.replace': 'membership', 'role.grant': 'role', 'role.revoke': 'role', 'role.owner': 'role' });
const OUTCOMES = ['succeeded', 'rejected', 'unconfirmed'];
const keyOf = uid => createHash('sha256').update('admin-action-v1\0' + uid).digest('hex');
const noticeAction = body => ['add','update','delete'].includes(body?.action) ? 'notice.' + body.action : null;
const roleAction = body => body?.action === 'setOwner' ? 'role.owner'
  : ['settingsSetAdmin','setAdmin'].includes(body?.action) ? (body.isAdmin ? 'role.grant' : 'role.revoke') : null;

// SDK의 stdout 구조화 로그만 사용한다. DB/네트워크/공유 잠금이나 계정 조회를 추가하지 않는다.
function createAdminAuditor({ emit = entry => require('firebase-functions/logger').info('관리자 작업 결과', entry),
  now = Date.now, id = () => randomBytes(16).toString('hex') } = {}) {
  return async function audit({ uid, role, action, targetUid }, work) {
    if (!Object.hasOwn(ACTIONS,action) || typeof uid !== 'string' || !uid || !['admin','owner'].includes(role)) return work();
    const started = now();
    function record(outcome, value) {
      try {
        const entry = { event: EVENT, id: id(), action, actorKey: keyOf(uid), actorRole: role, outcome,
          occurredAt: new Date(now()).toISOString(), durationMs: Math.max(0, Math.min(3600000, now() - started)) };
        if (typeof targetUid === 'string' && targetUid) entry.targetKey = keyOf(targetUid);
        const noticeId = value?.notice?.id || value?.deletedId;
        if (ACTIONS[action] === 'notice' && typeof noticeId === 'string' && /^\d{4}\.\d{2}\.\d{2}T\d{2}:\d{2}$/.test(noticeId)) entry.noticeId = noticeId;
        if (action === 'membership.replace' && Number.isSafeInteger(value?.count) && value.count >= 0 && value.count <= 5000) entry.memberCount = value.count;
        // 기록 장애는 이미 처리된 작업의 결과를 뒤집거나 재실행하지 않는다.
        const sent = emit(entry); if (sent?.catch) sent.catch(() => {});
      } catch (_) { /* 원문 오류·입력·계정 자료를 별도 로그로 남기지 않는다. */ }
    }
    try { const value = await work(); record('succeeded', value); return value; }
    catch (error) { record([400,403,404,405,422].includes(error?.status) ? 'rejected' : 'unconfirmed'); throw error; }
  };
}
const auditAdminAction = createAdminAuditor();
module.exports = { EVENT, ACTIONS, OUTCOMES, keyOf, noticeAction, roleAction, createAdminAuditor, auditAdminAction };
