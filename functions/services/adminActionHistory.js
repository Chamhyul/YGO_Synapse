'use strict';
const { EVENT, ACTIONS, OUTCOMES, keyOf } = require('./adminActionLog');
const { createHash } = require('node:crypto');
const DAY = 86400000, PAGE_SIZE = 30;
const invalid = () => Object.assign(new Error('조회 조건을 확인해 주세요.'), { status: 400, code: 'ADMIN_LOG_QUERY_INVALID' });
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const allowedServices = new Set(['adminpages','adminbackend','adminhandleoperationrequest','managenotice','manageadminrole','uploadmembershipcsv']);
function queryOf(params, now, {types=['all','notice','membership','role'],outcomes=['all',...OUTCOMES],scope} = {}) {
  if (!(params instanceof URLSearchParams) || [...params.keys()].some(k => !['days','type','outcome','cursor'].includes(k) || params.getAll(k).length !== 1)) throw invalid();
  const days = Number(params.get('days') || 7), type = params.get('type') || 'all', outcome = params.get('outcome') || 'all';
  if (![7,30].includes(days) || !types.includes(type) || !outcomes.includes(outcome)) throw invalid();
  const signature = digest([days,type,outcome,...(scope?[scope]:[])]);
  let until = now, token;
  if (params.has('cursor')) {
    const cursor = params.get('cursor');
    if (!/^[\w-]{1,8192}$/.test(cursor)) throw invalid();
    let saved; try { saved = JSON.parse(Buffer.from(cursor,'base64url').toString('utf8')); } catch (_) { throw invalid(); }
    if (!saved || Object.keys(saved).sort().join(',') !== 'signature,token,until' || saved.signature !== signature
      || !Number.isSafeInteger(saved.until) || saved.until > now || saved.until < now - DAY
      || typeof saved.token !== 'string' || !saved.token || saved.token.length > 4096) throw invalid();
    until = saved.until; token = saved.token;
  }
  return { days, type, outcome, signature, until, since: until - days * DAY, token };
}
function normalize(entry, query) {
  const p = entry?.jsonPayload, time = Date.parse(p?.occurredAt);
  if (entry?.resource?.type !== 'cloud_run_revision' || !allowedServices.has(entry.resource.labels?.service_name)
    || p?.event !== EVENT || !Object.hasOwn(ACTIONS,p.action) || !/^[a-f0-9]{32}$/.test(p.id || '') || !/^[a-f0-9]{64}$/.test(p.actorKey || '')
    || !['admin','owner'].includes(p.actorRole) || !OUTCOMES.includes(p.outcome) || !Number.isFinite(time)
    || time < query.since || time > query.until || query.type !== 'all' && ACTIONS[p.action] !== query.type
    || query.outcome !== 'all' && p.outcome !== query.outcome) return null;
  const row = { id: p.id, action: p.action, actorKey: p.actorKey, actorRole: p.actorRole, outcome: p.outcome, occurredAt: new Date(time).toISOString() };
  if (/^[a-f0-9]{64}$/.test(p.targetKey || '')) row.targetKey = p.targetKey;
  if (ACTIONS[p.action] === 'notice' && /^\d{4}\.\d{2}\.\d{2}T\d{2}:\d{2}$/.test(p.noticeId || '')) row.noticeId = p.noticeId;
  if (p.action === 'membership.replace' && Number.isSafeInteger(p.memberCount) && p.memberCount >= 0 && p.memberCount <= 5000) row.memberCount = p.memberCount;
  if (Number.isSafeInteger(p.durationMs) && p.durationMs >= 0 && p.durationMs <= 3600000) row.durationMs = p.durationMs;
  return row;
}
function createAdminActionHistory({ list, now = Date.now }) {
  return async (params, access) => {
    const q = queryOf(params, now());
    const filter = ['resource.type="cloud_run_revision"',
      'resource.labels.service_name=~"^(adminpages|adminbackend|adminhandleoperationrequest|managenotice|manageadminrole|uploadmembershipcsv)$"',
      `jsonPayload.event="${EVENT}"`, `timestamp >= "${new Date(q.since).toISOString()}"`, `timestamp <= "${new Date(q.until).toISOString()}"`,
      ...(q.type === 'all' ? [] : ['(' + Object.keys(ACTIONS).filter(a => ACTIONS[a] === q.type).map(a => `jsonPayload.action="${a}"`).join(' OR ') + ')']),
      ...(q.outcome === 'all' ? [] : [`jsonPayload.outcome="${q.outcome}"`])].join(' AND ');
    return {...await historyPage({list,q,filter,normalize,now}), currentActorKey:keyOf(access.uid)};
  };
}
// 두 기록 화면은 같은 한 페이지/커서 경계를 사용한다. 인증은 호출한 서버 경로가 담당한다.
async function historyPage({list,q,filter,normalize,now}) {
  // 한 요청당 한 페이지만 읽고 토큰이 있는 빈 페이지도 다음 조회를 허용한다.
  const data = await list({ filter, pageSize: PAGE_SIZE, orderBy: 'timestamp desc', ...(q.token ? { pageToken: q.token } : {}) });
  if (!data || data.entries !== undefined && !Array.isArray(data.entries) || data.entries?.length > PAGE_SIZE
      || data.nextPageToken !== undefined && (typeof data.nextPageToken !== 'string' || data.nextPageToken.length > 4096 || data.nextPageToken && data.nextPageToken === q.token)) throw Error('admin-history-response-invalid');
  const seen = new Set(), entries = (data.entries || []).map(e => normalize(e,q)).filter(e => e && !seen.has(e.id) && seen.add(e.id));
  return { entries, queriedAt: new Date(now()).toISOString(),
      nextCursor: data.nextPageToken ? Buffer.from(JSON.stringify({ signature: q.signature, until: q.until, token: data.nextPageToken })).toString('base64url') : null };
}
module.exports = { createAdminActionHistory, queryOf, normalize, PAGE_SIZE, historyPage };
