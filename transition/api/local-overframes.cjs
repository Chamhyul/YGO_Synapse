'use strict';
const cheerio = require('cheerio');
const { createAdminProxy } = require('./admin-services/adminTransport');
const { cookieOf, renderAdminDocument } = require('./admin-services/adminPageSession');
const { keyOf } = require('./admin-services/adminActionLog');
const { createLocalReviewStore, createOverframeReview } = require('./admin-services/adminOverframeReview');
const { api, monitorApi, media: productionMedia, productionReader, loadReview } = require('./local-intake-review.cjs');
const page = '/admin/overframes';

function createLocalReview({ template, fetchImpl, state = '/review-state' }) {
  const store = createLocalReviewStore(state + '/decisions.json');

  // 로컬 문서 접근과 저장 권한은 기존 카드 관리 문서로 확인한다.
  // 클라이언트의 UID, 권한, 검수 내용, 요청 경로를 인증 요청에 전달하지 않는다.
  const proxy = createAdminProxy({ fetchImpl });
  async function check(req) {
    if (!cookieOf(req)) return { code: 200 };
    let code, type;
    const result = await proxy({ method: 'GET', url: '/admin/cards', protocol: 'https',
      headers: { host: req.headers.host, cookie: req.headers.cookie } }, {
      set(key, value) { if (key.toLowerCase() === 'content-type') type = value; return this; },
      status(status) { code = status; return this; },
      type(value) { type = value; return this; },
      send(body) { return body; }, json() { return null; },
    });
    if (code !== 200 || !type?.startsWith('text/html') || !result) return { code: code === 403 ? 403 : 503 };
    const $ = cheerio.load(result);
    const content = $('#admin-content');
    if (!content.length && $('#admin-login').length) return { code, expired: true };
    const uid = content.attr('data-admin-uid'), role = content.attr('data-admin-role');
    if ($('body').attr('data-admin-page') !== '/admin/cards' || content.length !== 1 ||
        !uid || !['owner', 'admin'].includes(role)) return { code: 503 };
    return { code, access: { uid, role } };
  }

  return async (req, res, url) => {
    const path = url.pathname.replace(/\/$/, '');
    res.set('X-Robots-Tag', 'noindex, nofollow').set('Cross-Origin-Resource-Policy', 'same-origin');
    const reject = status => res.status(status).json({ success: false });
    const remoteImage = productionMedia.test(path);
    if (path !== page && path !== api && path !== monitorApi && !remoteImage) return reject(404);
    if (req.method !== 'GET' && !(path === api && req.method === 'POST')) return reject(405);
    if (url.search) return reject(400);
    const read = productionReader(req, fetchImpl);
    try {
      if (path !== page && !cookieOf(req)) return reject(401);
      if (path === monitorApi) return res.json({success:true,monitor:(await read(path)).monitor});
      let access;
      if (path === page || req.method === 'POST') {
        const session = await check(req);
        access = session.access;
        if (path === page) {
          return res.status(session.code).type('html').send(await renderAdminDocument({
            template, pathname: page, ...session, overframesEnabled: true,
          }));
        }
        if (!access) return reject(session.code === 200 ? 401 : session.code);
      }
      if (remoteImage) {
        const image = await read(path);
        return res.set('X-Content-Type-Options','nosniff').type(image.type).send(image.bytes);
      }
      const snapshot = await loadReview(read, store);
      const service = createOverframeReview({ cases:snapshot.cases, store:snapshot.store });
      if (req.method === 'GET') {
        const { cases } = await service.list();
        return res.json({ success:true, canUpload:false, canPublish:false, cases, monitor:snapshot.monitor, environment:'local' });
      }
      const saved = await service.save(req.body, { uid: keyOf(access.uid), role: access.role }, async () => {
        const latest = await check(req);
        if (latest.access?.uid !== access.uid || latest.access.role !== access.role)
          throw Object.assign(Error('관리자 세션을 다시 확인해 주세요.'), {
            code: 'OVERFRAME_REVIEW_ERROR', status: latest.code === 503 ? 503 : 401,
          });
      });
      return res.json({ success: true, ...saved });
    } catch (error) {
      if (error.code !== 'OVERFRAME_REVIEW_ERROR') return reject(503);
      return res.status(error.status).json({ success: false, message: error.message });
    }
  };
}

module.exports = { createLocalReview };
