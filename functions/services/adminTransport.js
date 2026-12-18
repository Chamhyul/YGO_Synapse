/** 로컬은 요청을 전달하고 운영 서버만 계정 권한과 데이터 접근을 결정한다. */
const { PAGES, cookieOf, originOf, localHttp, renderAdminDocument } = require('./adminPageSession');
const cheerio = require('cheerio');
const BACKEND_URL = 'https://asia-northeast3-ygo-synapse.cloudfunctions.net/adminBackend';
const BACKEND_HEADER = 'X-YGO-Admin-Backend';
const ROUTES = new Set([...PAGES.keys(), '/admin/api/errors', '/admin/api/traffic', '/admin/api/admin-logs', '/admin/api/server-logs',
  '/admin/api/notices', '/admin/api/notices/preview', '/admin/session',
  '/admin/api/membership-csv', '/admin/api/membership-csv/preview', '/admin/api/membership-csv/status',
  '/admin/session/activity', '/admin/session/logout']);
function routeOf(route) {
  if (typeof route !== 'string' || !route.startsWith('/') || route.startsWith('//') || route.length > 4096) return null;
  const parsed = new URL(route, 'https://admin.invalid');
  const pathname = parsed.pathname.replace(/\/$/, '') || '/';
  return ROUTES.has(pathname) ? { pathname, route: pathname + parsed.search } : null;
}
function unavailable(res, pathname) {
  if (pathname.startsWith('/admin/api/') || pathname.startsWith('/admin/session')) {
    return res.status(503).json({ success: false });
  }
  return res.status(503).type('html').send('<!doctype html><html lang="ko"><meta charset="utf-8"><title>관리자 서버 연결 오류</title><p>운영 관리자 서버에 연결할 수 없습니다. 운영 API 배포 상태를 확인한 뒤 새로고침해 주세요.</p></html>');
}
function emulatorConfigured(env) {
  return env.FUNCTIONS_EMULATOR === 'true' || !!env.FIREBASE_EMULATOR_HUB
    || !!env.FIRESTORE_EMULATOR_HOST || !!env.FIREBASE_STORAGE_EMULATOR_HOST || !!env.FIREBASE_AUTH_EMULATOR_HOST
    || !!env.FIREBASE_DATABASE_EMULATOR_HOST;
}
function createAdminBackendHandler({ handler, env = process.env }) {
  return async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    // 에뮬레이터에서 운영 권한 판정자나 직접 데이터 접근 경로를 실행하지 않는다.
    if (emulatorConfigured(env)) return res.status(503).json({ success: false });
    const query = new URL(req.originalUrl || req.url, BACKEND_URL).searchParams;
    if (query.getAll('route').length !== 1 || [...query.keys()].some(key => key !== 'route')) return res.status(404).json({ success: false });
    const selected = routeOf(query.get('route'));
    if (!selected) return res.status(404).json({ success: false });
    res.set(BACKEND_HEADER, '1');
    req.originalUrl = req.url = selected.route;
    // 직접 Functions 주소의 기준 출처는 운영 서버가 고정한다.
    req.headers['x-forwarded-host'] = new URL(BACKEND_URL).host;
    req.headers['x-forwarded-proto'] = 'https';
    return handler(req, res);
  };
}
function createLocalAdminRenderer(template, { overframesEnabled = false } = {}) {
  return async (html, pathname, code) => {
    const $ = cheerio.load(html);
    const content = $('#admin-content');
    let access = null;
    if (content.length) {
      const uid = content.attr('data-admin-uid'), role = content.attr('data-admin-role');
      if (!uid || !['admin', 'owner'].includes(role)) throw Error('관리자 응답 형식이 올바르지 않습니다.');
      access = { uid, role };
    }
    // 운영에서 확인한 접근 결과로 로컬 템플릿을 렌더링한다. 데이터 권한은 계속 운영에서 검사한다.
    return renderAdminDocument({ template, pathname, access, code, overframesEnabled, expired: $('body').attr('data-admin-expired') === 'true',
      noticeDocument: access && pathname === '/admin/notices' ? require('./adminNoticeDocument').readNoticeDocument($) : undefined,
      logDocument: access && ['/admin/admin-logs','/admin/server-logs'].includes(pathname) ? require('./adminLogDocument').readLogDocument($, pathname) : undefined,
      homeDocument: access && pathname === '/admin' ? require('./adminHomeDocument').readHomeDocument($) : undefined });
  };
}
function createAdminProxy({ fetchImpl = fetch, renderDocument, authenticationResultOnly = false } = {}) {
  return async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    res.set('X-Robots-Tag', 'noindex, nofollow');
    const selected = routeOf(req.originalUrl || req.url);
    if (!selected) return res.status(404).send('페이지를 찾을 수 없습니다.');
    if (!['GET', 'HEAD', 'POST'].includes(req.method)) return res.status(405).json({ success: false });
    const sourceOrigin = originOf(req);
    if (req.method === 'POST' && (req.headers.origin !== sourceOrigin
        || !(sourceOrigin.startsWith('https://') || localHttp(sourceOrigin))
        || !String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json'))) {
      return res.status(403).json({ success: false, code: 'ADMIN_REQUEST_REJECTED' });
    }
    const headers = {};
    // 사용자 인증 정보만 전달한다. 로컬 서비스 계정 키·역할·UID 주장으로 인증하지 않는다.
    const cookie = cookieOf(req);
    if (cookie) headers.Cookie = '__session=' + encodeURIComponent(cookie);
    if (req.method === 'POST') {
      headers.Origin = new URL(BACKEND_URL).origin;
      headers['Content-Type'] = 'application/json';
      if (selected.pathname === '/admin/session' && typeof req.headers.authorization === 'string') {
        headers.Authorization = req.headers.authorization;
      }
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    try {
      const target = new URL(BACKEND_URL); target.searchParams.set('route', selected.route);
      const response = await fetchImpl(target.toString(), {
        method: req.method, headers, redirect: 'error', signal: controller.signal,
        ...(req.method === 'POST' ? { body: JSON.stringify(req.body || {}) } : {})
      });
      // 미배포·이전 서버·로그인 리다이렉트 등을 관리자 인증 성공으로 해석하지 않는다.
      if (response.headers.get(BACKEND_HEADER) !== '1') return unavailable(res, selected.pathname);
      const streamed = req.body?.authenticationResultStream === true
        && response.headers.get('Content-Type')?.startsWith('application/x-ndjson')
        && typeof res.write === 'function' && typeof res.end === 'function';
      let body;
      if (!streamed) body = await response.text();
      if (renderDocument && PAGES.has(selected.pathname) && String(response.headers.get('Content-Type') || '').includes('html')) {
        body = await renderDocument(body, selected.pathname, response.status);
      }
      for (const name of ['Content-Type', 'X-Robots-Tag', 'X-Content-Type-Options', 'Content-Security-Policy']) {
        const value = response.headers.get(name); if (value) res.set(name, value);
      }
      const setCookie = response.headers.get('Set-Cookie');
      if (setCookie && setCookie.startsWith('__session=')) {
        // 루프백 HTTP 개발에만 Secure를 제거하며 HttpOnly/SameSite/Path는 유지한다.
        res.set('Set-Cookie', localHttp(sourceOrigin) ? setCookie.replace(/;\s*Secure\b/gi, '') : setCookie);
      }
      if (streamed && authenticationResultOnly && selected.pathname === '/admin/session' && response.ok) {
        // Hosting은 응답을 모아 전달할 수 있다. 고정 backend가 업무 저장을
        // 확정한 첫 결과만 같은 출처의 HttpOnly 쿠키와 함께 완결 응답한다.
        // 기록은 별도 backend의 열린 HTTP 요청에서 끝까지 await한다.
        if (!/^__session=[^;]+;/.test(setCookie || '') || !/;\s*HttpOnly\b/i.test(setCookie)
            || !/;\s*Path=\/admin(?:;|$)/i.test(setCookie) || !/;\s*SameSite=Strict\b/i.test(setCookie)
            || !/;\s*Secure\b/i.test(setCookie)) throw Error('Missing protected administrator cookie');
        res.set('Content-Type', 'application/json; charset=utf-8');
        await require('./authenticationResult').readAuthenticationResponse(response, value => {
          if (!['admin', 'owner'].includes(value.role)) throw Error('Invalid administrator result');
          clearTimeout(timer);
          res.set('X-YGO-Admin-Result-Ready', '1');
          res.status(200).json(value);
        });
        return;
      }
      if (streamed) {
        res.status(response.status).set('Cache-Control', 'private, no-store, no-transform');
        res.set('X-Accel-Buffering', 'no');
        for await (const chunk of response.body) { if (!res.destroyed) res.write(chunk); }
        return res.end();
      }
      return res.status(response.status).send(body);
    } catch (_) {
      if (res.headersSent) {
        if (authenticationResultOnly) console.warn(JSON.stringify({ severity: 'WARNING', event: 'admin_session_recording', status: 'pending' }));
        if (!res.writableEnded) res.end();
        return;
      }
      return unavailable(res, selected.pathname);
    } finally { clearTimeout(timer); }
  };
}
module.exports = { createAdminProxy, createAdminBackendHandler, createLocalAdminRenderer, emulatorConfigured, BACKEND_URL, BACKEND_HEADER };
