'use strict';

const { createHash } = require('node:crypto');
const { cookieOf } = require('./admin-services/adminPageSession');

const api = '/admin/api/overframes';
const monitorApi = api + '/monitor';
const media = /^\/admin\/overframe-media\/(?:intake\/[1-9]\d{0,9}\/(?:originals|references|release)\/[a-f0-9]{64}\.(?:jpg|png|webp)|uploads\/[a-f0-9]{64}\.webp)$/;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const failure = status => Object.assign(Error('운영 검수 자료를 불러오지 못했습니다.'), {
  status, code:'OVERFRAME_REVIEW_ERROR',
});

// 운영 adminPages가 매번 세션과 권한을 확인한다. URL·헤더·본문을 통째로 전달하지 않는다.
function productionReader(req, fetchImpl) {
  const session = cookieOf(req);
  return async path => {
    if (!session) throw failure(401);
    const image = media.test(path);
    if (!image && path !== api && path !== monitorApi) throw failure(404);
    const response = await fetchImpl('https://ygo-synapse.web.app' + path, {
      method:'GET', redirect:'error', signal:AbortSignal.timeout(25000),
      headers:{ Cookie:'__session=' + encodeURIComponent(session) },
    });
    if (response.status !== 200) {
      throw failure([401,403,404].includes(response.status) ? response.status : 503);
    }
    const type = response.headers.get('content-type')?.split(';')[0];
    if (image) {
      const expected = path.endsWith('.jpg') ? 'image/jpeg' : path.endsWith('.png') ? 'image/png' : 'image/webp';
      if (type !== expected) throw failure(503);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (digest(bytes) !== path.split('/').pop().split('.')[0]) throw failure(503);
      return { bytes, type };
    }
    if (type !== 'application/json') throw failure(503);
    const data = await response.json();
    if (data?.success !== true || !data.monitor || (path === api &&
        (data.environment !== 'production' || !Array.isArray(data.cases)))) throw failure(503);
    return data;
  };
}

// 운영 결정은 로컬에서 아직 수정하지 않은 항목의 초기값으로만 사용한다.
async function loadReview(read, store) {
  const { cases, monitor } = await read(api);
  const items = [];
  const defaults = {};
  const decisionOnly = ({ upload, publication, ...decision }) => decision;
  for (const remote of cases) {
    const { decision, applied, ...item } = remote;
    if (!/^[1-9]\d{0,9}:[a-z]{2}:[1-9]\d*$/.test(item.id) || !Array.isArray(item.candidates) ||
        !Number.isSafeInteger(decision?.revision) || !/^[a-f0-9]{64}$/.test(item.snapshot)) throw failure(503);
    defaults[item.id] = decisionOnly(decision);
    item.snapshot = digest(item.snapshot + ':' + decision.revision);
    item.applied = false;
    items.push(item);
  }
  // 로컬 결정은 상태만 덧붙인다. 예전 업로드나 목록에서 사라진 후보는 복원하지 않는다.
  const overlay = local => Object.fromEntries(items.map(({ id }) =>
    [id, local[id] ? decisionOnly(local[id]) : defaults[id]]));
  return { cases:items, monitor, store:{
    async read() { return { decisions:overlay((await store.read()).decisions) }; },
    update(change) {
      return store.update(async state => {
        const result = await change({ decisions:overlay(state.decisions), history:state.history });
        const { id, decision } = result.item;
        if (state.decisions[id]) state.history.at(-1).previous = state.decisions[id];
        state.decisions[id] = decision;
        return result;
      });
    },
  }};
}

module.exports = { api, monitorApi, media, productionReader, loadReview };
