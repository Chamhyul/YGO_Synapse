/** 서버가 검증한 Firebase 세션으로만 관리자 문서를 제공한다. */
const { createHash } = require('node:crypto');
const cheerio = require('cheerio');
const { currentAdminUser, roleOf } = require('./adminSessionIdentity');
const { measure } = require('./adminRequestTiming');
const IDLE_MS = 30 * 60 * 1000;
const ABSOLUTE_MS = 12 * 60 * 60 * 1000;
const PAGES = new Map([['/admin', 'home'], ['/admin/notices', 'notices'], ['/admin/cards', 'cards'],
  ['/admin/overframes', 'overframes'], ['/admin/server-logs', 'server-logs'], ['/admin/admin-logs', 'admin-logs'], ['/admin/settings', 'settings']]);
const OVERFRAMES_PATH = '/admin/overframes';
const hash = cookie => createHash('sha256').update(cookie).digest('hex');
function cookieOf(req) {
  const values = String(req.headers.cookie || '').split(';').map(s => s.trim()).filter(s => s.startsWith('__session='));
  if (values.length !== 1) return '';
  try { return decodeURIComponent(values[0].slice(10)); } catch { return ''; }
}
function originOf(req) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  const protocol = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  return `${protocol}://${host}`;
}
function localHttp(origin) {
  try { const u = new URL(origin); return u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname); }
  catch { return false; }
}
function createMemoryStore() {
  const entries = new Map();
  return {
    singleAccountRead: true,
    async get(key) { return entries.get(key); },
    async set(key, value) {
      for (const [id, entry] of entries) if (entry.expiresAt <= value.lastActivity || value.lastActivity - entry.lastActivity >= IDLE_MS) entries.delete(id);
      entries.set(key, value);
    },
    async remove(key) { entries.delete(key); },
    async touch(key, uid, now) {
      const value = entries.get(key);
      if (!value || value.uid !== uid || value.expiresAt <= now || now - value.lastActivity >= IDLE_MS) return false;
      entries.set(key, { ...value, lastActivity: now }); return true;
    }
  };
}
function createFirestoreStore(db) {
  const doc = key => db.collection('AdminWebSessions').doc(key);
  return {
    async get(key) { const s = await doc(key).get(); return s.exists ? s.data() : undefined; },
    async set(key, value) { await doc(key).set(value); },
    async remove(key) { await doc(key).delete(); },
    async touch(key, uid, now) {
      return db.runTransaction(async tx => {
        const ref = doc(key); const snapshot = await tx.get(ref); const value = snapshot.data();
        if (!value || value.uid !== uid || value.expiresAt <= now || now - value.lastActivity >= IDLE_MS) return false;
        tx.update(ref, { lastActivity: now }); return true;
      });
    }
  };
}
async function renderAdminDocument({ template, source: preparedSource, pathname, access, code = 200, expired = false, noticeDocument, logDocument, homeDocument, overframesEnabled = false }) {
  return measure('admin.html', async () => {
  const source = preparedSource ?? await measure('admin.html.template', () => template(access ? PAGES.get(pathname) : 'home'));
  const $ = measure('admin.html.parse', () => cheerio.load(source));
  $('body').attr('data-admin-page', pathname);
  if (access) {
    const title = $('#admin-content').attr('data-admin-title');
    $('#admin-login').attr('hidden', '');
    $('#admin-content').removeAttr('hidden').attr('data-admin-uid', access.uid).attr('data-admin-role', access.role);
    if (access.role === 'owner') $('#admin-settings').removeAttr('hidden');
    if (overframesEnabled) {
      $('.admin-sidebar-links, .admin-bottom-nav').each((_, menu) => {
        const mobile = $(menu).hasClass('admin-bottom-nav');
        const link = $('<a>').attr({ href: OVERFRAMES_PATH, 'aria-label': '일러스트 검수',
          class: 'ui-button app-navi-item color-navi app-navi-item--' + (mobile ? 'mobile' : 'sidebar') });
        link.append($('<i>').attr({ class: 'material-icons app-navi-item__icon', 'aria-hidden': 'true' }).text('collections'),
          $('<span>').attr('class', 'app-navi-item__label').text(mobile ? '검수' : '일러스트 검수'));
        if (pathname === OVERFRAMES_PATH) link.addClass('active').attr('aria-current', 'page');
        const anchor = $(menu).find('a[href="/admin/cards"]');
        if (anchor.length) anchor.after(link);
        else $(menu).append(link);
      });
    }
    if (pathname === '/admin/notices' && noticeDocument) require('./adminNoticeDocument').renderNoticeDocument($, noticeDocument);
    if (logDocument) require('./adminLogDocument').renderLogDocument($, logDocument, pathname);
    if (pathname === '/admin' && homeDocument) require('./adminHomeDocument').renderHomeDocument($, homeDocument);
    $('head > title').text(`${title} · 관리자 · YGO Synapse`);
  } else {
    $('#admin-content').remove();
    if (code === 403) $('body').attr('data-admin-denied', 'true');
    if (code === 503) $('body').attr('data-admin-unavailable', 'true');
    if (expired) $('body').attr('data-admin-expired', 'true');
  }
  return measure('admin.html.serialize', () => $.html());
  });
}
function createAdminPageHandler({ auth, store, template, getErrorSummary, getTrafficSummary, getActionHistory, getServerTaskHistory, notices, membershipCsv, overframeReview, audit = require('./adminActionLog').auditAdminAction, now = Date.now }) {
  function setCookie(req, res, value) {
    const secure = !localHttp(originOf(req));
    // 쿠키 자체는 브라우저 세션 동안만 유지하고 만료는 서버에서 검사한다.
    res.set('Set-Cookie', `__session=${encodeURIComponent(value)}; Path=/admin; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}${value ? '' : '; Max-Age=0'}`);
  }
  async function verifiedSessionIdentity(req) {
    const cookie = cookieOf(req);
    if (!cookie) return null;
    try { return await measure('admin.auth.jwt', () => auth.verifySessionCookie(cookie, false)); }
    catch (error) {
      if (['auth/invalid-session-cookie', 'auth/session-cookie-expired', 'auth/session-cookie-revoked', 'auth/user-disabled', 'auth/user-not-found', 'auth/argument-error', 'auth/invalid-argument'].includes(error.code)) return null;
      throw error;
    }
  }
  async function prepareActivityIdentity(req) {
    const decoded = await verifiedSessionIdentity(req);
    if (!decoded) return null;
    const account = measure('admin.auth.account', () => currentAdminUser(auth, decoded, 'auth/session-cookie-revoked', req));
    // route 실패 시에도 아래 finally가 정리한다. 병렬 시작 중 unhandled rejection은 막는다.
    account.catch(() => {});
    return { decoded, account };
  }
  function validSession(value, uid) {
    const time = now();
    return value && value.uid === uid && value.expiresAt > time && time - value.lastActivity < IDLE_MS;
  }
  async function checkedSession(req, currentClaims = true, { readOnly = false, confirmSession = false, identityOnly = false, sessionObservation, preparedIdentity, preparePublicNotices } = {}) {
    return measure(confirmSession ? 'admin.auth.final' : 'admin.auth.initial', async () => {
    const cookie = cookieOf(req);
    if (!cookie) return null;
    const prepared = preparedIdentity ? await preparedIdentity : null;
    const decoded = preparedIdentity ? prepared?.decoded : await verifiedSessionIdentity(req);
    if (!decoded) return null;
    const key = hash(cookie);
    const session = sessionObservation?.key === key ? Promise.resolve(sessionObservation.observedSession)
      : measure(confirmSession && identityOnly ? 'admin.session.confirm' : 'admin.session.get', () => store.get(key));
    const account = prepared ? prepared.account : identityOnly ? null : measure('admin.auth.account', () => currentAdminUser(auth, decoded,
      'auth/session-cookie-revoked', req, { fresh: confirmSession }));
    // 서명과 서버 세션이 유효할 때만 공개 공지 준비를 계정 조회와 겹친다.
    const [sessionRead, accountRead] = await Promise.allSettled([
      preparePublicNotices ? Promise.resolve(session).then(value => {
        if (validSession(value, decoded.uid)) preparePublicNotices();
        return value;
      }) : session,
      account,
    ]);
    if (sessionRead.status === 'rejected') throw sessionRead.reason;
    const value = sessionRead.value;
    if (!validSession(value, decoded.uid)) {
      if (value && !readOnly) await store.remove(key, value);
      return null;
    }
    // 정적 템플릿 준비 또는 읽기 응답 직전의 세션 확인만 수행한다. 권한을 부여하지 않는다.
    if (identityOnly) return { uid: decoded.uid, key, observedSession: value };
    let user;
    try { if (accountRead.status === 'rejected') throw accountRead.reason; user = accountRead.value; }
    catch (error) {
      if (error.code === 'auth/user-disabled') { if (!readOnly) await store.remove(key, value); return null; }
      if (['auth/session-cookie-revoked', 'auth/user-not-found'].includes(error.code)) return null;
      throw error;
    }
    if (!currentClaims) return { uid: decoded.uid, key };
    const role = roleOf(user);
    if (user.disabled || !role) { if (!readOnly) await store.remove(key, value); return null; }
    if (confirmSession) {
      const latest = await measure('admin.session.confirm', () => store.get(key));
      if (!validSession(latest, decoded.uid)) return null;
    }
    return { uid: decoded.uid, role, key };
    });
  }
  async function render(req, res, pathname, access, code = 200, expired = false) {
    return res.status(code).type('html').send(await renderAdminDocument({ template, pathname, access, code, expired, overframesEnabled: Boolean(overframeReview) }));
  }
  async function loadNoticeDocument(listNotices) {
    const { noticeDocumentState, unavailable } = require('./adminNoticeDocument');
    try {
      if (!notices) throw Error('NOTICE_SERVICE_UNAVAILABLE');
      const data = await listNotices();
      return noticeDocumentState({ version: 1, data }) || unavailable();
    } catch { return unavailable(); }
  }
  async function loadLogDocument(kind, access) {
    const { logDocumentState, unavailable } = require('./adminLogDocument');
    try {
      const read = kind === 'server' ? getServerTaskHistory : getActionHistory;
      if (!read) return unavailable(kind);
      const data = await read(new URLSearchParams(), access);
      return logDocumentState({ version: 1, kind, data }, kind) || unavailable(kind);
    } catch { return unavailable(kind); }
  }
  async function loadHomeDocument() {
    const results = await Promise.allSettled([
      Promise.resolve().then(() => getTrafficSummary({ home: true })),
      Promise.resolve().then(() => getErrorSummary({ home: true })),
    ]);
    const part = result => result.status === 'fulfilled' ? { data: result.value } : { unavailable: true };
    return require('./adminHomeDocument').homeDocumentState({ version: 1, traffic: part(results[0]), errors: part(results[1]) });
  }
  const handler = async function adminPage(req, res) {
    res.set('Cache-Control', 'private, no-store');
    res.set('X-Robots-Tag', 'noindex, nofollow');
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Security-Policy', "frame-ancestors 'none'");
    const pathname = new URL(req.originalUrl || req.url, 'http://localhost').pathname.replace(/\/$/, '') || '/';
    const auditApi = pathname === '/admin/api/admin-logs' || pathname === '/admin/api/server-logs';
    const getHistory = pathname === '/admin/api/server-logs' ? getServerTaskHistory : getActionHistory;
    const errorApi = pathname === '/admin/api/errors' || pathname === '/admin/api/traffic';
    const getSummary = pathname === '/admin/api/traffic' ? getTrafficSummary : getErrorSummary;
    const overframeApi = pathname === '/admin/api/overframes';
    const reviewMedia = pathname.startsWith('/admin/overframe-media/');
    const reviewMonitor = pathname === '/admin/api/overframes/monitor';
    if (reviewMedia || reviewMonitor) {
      if (!overframeReview) return res.status(404).send('');
      if (req.method !== 'GET') return res.status(405).send('');
    }
    if ((overframeApi || pathname === OVERFRAMES_PATH) && !overframeReview) return res.status(404).send('페이지를 찾을 수 없습니다.');
    if (overframeApi && !['GET', 'POST'].includes(req.method)) return res.status(405).json({ success: false });
    const noticeApi = pathname === '/admin/api/notices' || pathname === '/admin/api/notices/preview';
    const noticeWrite = noticeApi && req.method === 'POST';
    const membershipApi = ['/admin/api/membership-csv', '/admin/api/membership-csv/preview', '/admin/api/membership-csv/status'].includes(pathname);
    if (membershipApi && (pathname !== '/admin/api/membership-csv' ? req.method !== 'POST' : !['GET','POST'].includes(req.method))) return res.status(405).json({success:false});
    if (noticeApi && !['GET','POST'].includes(req.method)) return res.status(405).json({success:false});
    if (pathname.endsWith('/preview') && req.method !== 'POST') return res.status(405).json({success:false});
    const endpoint = ['/admin/session', '/admin/session/activity', '/admin/session/logout'].includes(pathname);
    if ((errorApi || auditApi) && req.method !== 'GET') return res.status(405).json({ success: false });
    if (endpoint || noticeWrite || (membershipApi || overframeApi) && req.method === 'POST') {
      if (req.method !== 'POST') return res.status(405).json({ success: false });
      const origin = originOf(req);
      if (req.headers.origin !== origin || !(origin.startsWith('https://') || localHttp(origin))
          || !String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
        return res.status(403).json({ success: false, code: 'ADMIN_REQUEST_REJECTED' });
      }
    } else if (!errorApi && !auditApi && !noticeApi && !membershipApi && !overframeApi && !reviewMedia && !reviewMonitor && !PAGES.has(pathname)) return res.status(404).send('페이지를 찾을 수 없습니다.');
    else if (!['GET', 'HEAD'].includes(req.method)) return res.status(405).send('허용되지 않는 요청입니다.');
    let activityIdentity;
    try {
      // 결과 확인은 만료 처리 쓰기가 있을 수 있어 기존 쓰기 경로에 남긴다.
      const readApi = errorApi || auditApi || overframeApi && req.method === 'GET' || noticeApi && (req.method === 'GET' || pathname.endsWith('/preview'))
        || membershipApi && (req.method === 'GET' || pathname.endsWith('/preview'));
      const readDocument = PAGES.has(pathname) && ['GET', 'HEAD'].includes(req.method)
        && (store.withReadRequest || ['/admin','/admin/notices','/admin/admin-logs','/admin/server-logs'].includes(pathname));
      const noticeDocument = pathname === '/admin/notices';
      const homeDocument = pathname === '/admin';
      const logKind = pathname === '/admin/admin-logs' ? 'admin' : pathname === '/admin/server-logs' ? 'server' : null;
      if ((readApi || readDocument) && cookieOf(req)) {
        const authorize = options => checkedSession(req, true, options);
        let noticeList;
        // 이 요청에서만 공유한다. 저장 직후 읽는 목록에도 새 Storage 버전이 필요하다.
        const listNotices = () => noticeList ??= measure('admin.notices.list', async () => notices.list());
        const read = async access => {
          if (readDocument) {
            // 공개 목록을 제외한 외부 조회 및 문서 구성은 관리자 확인 뒤에만 진행한다.
            const [source, initialNotices, initialLogs, initialHome] = await Promise.all([
              measure('admin.html.template', () => template(PAGES.get(pathname))),
              noticeDocument ? loadNoticeDocument(listNotices) : undefined,
              logKind ? loadLogDocument(logKind, access) : undefined,
              homeDocument ? loadHomeDocument() : undefined,
            ]);
            return { source, noticeDocument: initialNotices, logDocument: initialLogs, homeDocument: initialHome };
          }
          if (!auditApi && new URL(req.originalUrl || req.url, 'http://localhost').search) return { code: 400, body: { success: false } };
          if (overframeApi) return { code: 200, body: { success: true, ...await overframeReview.list() } };
          const service = auditApi ? getHistory : errorApi ? getSummary : noticeApi ? notices : membershipCsv;
          if (!service) return { code: 503, body: { success: false } };
          const result = auditApi ? await getHistory(new URL(req.originalUrl || req.url, 'http://localhost').searchParams, access) : errorApi ? await getSummary()
            : pathname.endsWith('/preview') ? await service.preview(req.body) : await (noticeApi ? listNotices() : service.summary());
          return { code: 200, body: { success: true, ...result } };
        };
        let outcome;
        if (store.withReadRequest) outcome = await store.withReadRequest(req, authorize, read, { document: readDocument && !noticeDocument && !logKind && !homeDocument });
        else {
          const gate = work => store.withRequest ? store.withRequest(req, work) : work();
          const prefetch = store.singleAccountRead === true && notices?.publicList === true && (noticeDocument ||
            (noticeApi && req.method === 'GET' && !new URL(req.originalUrl || req.url, 'http://localhost').search));
          let access;
          try {
            access = await gate(() => authorize(prefetch ? {
              preparePublicNotices: () => { listNotices().catch(() => {}); }
            } : undefined));
          } finally {
            // 인증 거부·장애 시에도 시작한 조회를 회수하고 공지나 조회 오류를 노출하지 않는다.
            if (!access && noticeList) await Promise.allSettled([noticeList]);
          }
          if (access) {
            const result = await read(access);
            // 일반 조회는 요청 시작 시 확인한 역할만 사용한다. 응답 전에는 쿠키와
            // 서버 세션을 다시 검사하고 Firebase 권한 변경은 다음 요청부터 반영한다.
            const identityOnly = store.singleAccountRead === true;
            const confirmed = await gate(() => authorize({ readOnly: true, confirmSession: true, identityOnly }));
            const allowed = confirmed?.uid === access.uid && confirmed.key === access.key
              && (identityOnly || confirmed.role === access.role);
            outcome = allowed ? { access, result } : { access: null };
          }
        }
        if (!outcome?.access) {
          if (readDocument) { setCookie(req, res, ''); return render(req, res, pathname, null, 200, true); }
          return res.status(401).json({ success: false });
        }
        if (readDocument) {
          const denied = pathname === '/admin/settings' && outcome.access.role !== 'owner';
          const code = denied ? 403 : 200;
          return res.status(code).type('html').send(await renderAdminDocument({ template,
            source: outcome.result.source, pathname, access: denied ? null : outcome.access, code,
            noticeDocument: outcome.result.noticeDocument, logDocument: outcome.result.logDocument, homeDocument: outcome.result.homeDocument,
            overframesEnabled: Boolean(overframeReview) }));
        }
        return res.status(outcome.result.code).json(outcome.result.body);
      }
      const processRequest = async () => {
      if (reviewMedia || reviewMonitor) {
        if (!await checkedSession(req)) return res.status(401).send('');
        if (reviewMonitor) return res.json({success:true,monitor:await overframeReview.monitor()});
        const image = await overframeReview.media(pathname);
        return image ? res.type(image.type).send(image.bytes) : res.status(404).send('');
      }
      if (overframeApi) {
        const access = await checkedSession(req);
        if (!access) return res.status(401).json({ success: false });
        if (req.method === 'GET') return res.json({ success: true, ...await overframeReview.list() });
        if (new URL(req.originalUrl || req.url, 'http://localhost').search) return res.status(400).json({ success: false });
        const authorize = async () => {
          const current = await checkedSession(req, true, { readOnly: true, confirmSession: true });
          if (current?.uid !== access.uid || current.role !== access.role)
            throw Object.assign(Error('관리자 세션을 다시 확인해 주세요.'), { status: 401, code: 'OVERFRAME_REVIEW_ERROR' });
        };
        return res.json({ success: true, ...await overframeReview.save(req.body, access, authorize) });
      }
      if (auditApi) {
        const access = await checkedSession(req);
        if (!access) return res.status(401).json({success:false});
        if (!getHistory) return res.status(503).json({success:false});
        return res.json({success:true,...await getHistory(new URL(req.originalUrl || req.url,'http://localhost').searchParams,access)});
      }
      if (membershipApi) {
        const access = await checkedSession(req);
        if (!access) return res.status(401).json({success:false});
        if (!membershipCsv) return res.status(503).json({success:false});
        if (new URL(req.originalUrl || req.url, 'http://localhost').search) return res.status(400).json({success:false});
        const confirmPublication = async () => {
          const current = await checkedSession(req, true, { readOnly:true,confirmSession:true });
          if (current?.uid !== access.uid || current.role !== access.role) {
            throw Object.assign(Error('관리자 권한을 다시 확인해 주세요.'),{code:'MEMBERSHIP_CSV_FORBIDDEN',status:401});
          }
        };
        const result = pathname.endsWith('/preview') ? await membershipCsv.preview(req.body)
          : pathname.endsWith('/status') ? await membershipCsv.status(req.body, access.uid)
          : req.method === 'GET' ? await membershipCsv.summary() : await audit({uid:access.uid,role:access.role,action:'membership.replace'}, () => membershipCsv.apply(req.body, access.uid, confirmPublication));
        return res.json({success:true,...result});
      }
      if (noticeApi) {
        const access = await checkedSession(req);
        if (!access) return res.status(401).json({success:false});
        if (!notices) return res.status(503).json({success:false});
        if (new URL(req.originalUrl || req.url,'http://localhost').search) return res.status(400).json({success:false});
        const result = pathname.endsWith('/preview') ? await notices.preview(req.body)
          : req.method === 'GET' ? await notices.list() : await audit({uid:access.uid,role:access.role,action:require('./adminActionLog').noticeAction(req.body)}, () => notices.mutate(req.body));
        return res.json({success:true,...result});
      }
      if (errorApi) {
        const access = await checkedSession(req);
        if (!access) {
          // 뒤이은 문서 요청이 만료 상태를 식별하여 공유 Firebase 로그인도 종료한다.
          return res.status(401).json({ success: false });
        }
        if (!getSummary || new URL(req.originalUrl || req.url, 'http://localhost').search) {
          return res.status(getSummary ? 400 : 503).json({ success: false });
        }
        return res.json({ success: true, ...(await getSummary()) });
      }
      if (pathname === '/admin/session/logout') {
        const cookie = cookieOf(req); if (cookie) await store.remove(hash(cookie));
        setCookie(req, res, ''); return res.status(204).send('');
      }
      if (pathname === '/admin/session') {
        const header = req.headers.authorization;
        if (typeof header !== 'string' || !header.startsWith('Bearer ')) return res.status(401).json({ success: false });
        let decoded, user;
        try { decoded = await auth.verifyIdToken(header.slice(7), false); }
        catch { return res.status(401).json({ success: false }); }
        try { user = await currentAdminUser(auth, decoded, 'auth/id-token-revoked'); }
        catch (error) {
          if (['auth/id-token-revoked', 'auth/user-disabled', 'auth/user-not-found'].includes(error.code)) return res.status(401).json({ success: false });
          throw error;
        }
        const role = roleOf(user);
        if (user.disabled) return res.status(401).json({ success: false });
        if (!role) return res.status(403).json({ success: false, code: 'ADMIN_ROLE_REQUIRED' });
        const old = cookieOf(req);
        const oldKey = old ? hash(old) : undefined;
        if (!store.replace) {
          if (store.beginLogin) await store.beginLogin(decoded.uid, oldKey);
          if (oldKey) await store.remove(oldKey);
        }
        const cookie = await auth.createSessionCookie(header.slice(7), { expiresIn: ABSOLUTE_MS });
        const time = now();
        require('./authenticationResult').prepareAuthenticationResult({ success: true, role }, () => setCookie(req, res, cookie));
        const key = hash(cookie), value = { uid: decoded.uid, lastActivity: time, expiresAt: time + ABSOLUTE_MS };
        if (store.replace) await store.replace(oldKey, key, value);
        else await store.set(key, value);
        require('./authenticationResult').publishAuthenticationResult();
        setCookie(req, res, cookie); return res.json({ success: true, role });
      }
      if (pathname === '/admin/session/activity') {
        const access = await checkedSession(req, store.requireRoleOnActivity === true, { preparedIdentity: activityIdentity });
        if (!access || !await store.touch(access.key, req.body?.uid, now())) {
          setCookie(req, res, ''); return res.status(401).json({ success: false });
        }
        return res.status(204).send('');
      }
      const access = await checkedSession(req);
      if (!access) {
        const expired = !!cookieOf(req); if (expired) setCookie(req, res, '');
        return render(req, res, pathname, null, 200, expired);
      }
      if (pathname === '/admin/settings' && access.role !== 'owner') return render(req, res, pathname, null, 403);
      return render(req, res, pathname, access);
      };
      // 쿠키가 없는 로그인 문서·거부 응답은 세션 저장소를 조회하거나 변경하지 않는다.
      if (!store.withRequest || !cookieOf(req) && pathname !== '/admin/session') return await processRequest();
      if (pathname === '/admin/session/activity' && req.method === 'POST') {
        // Origin/메서드/JSON 검사 뒤, route와 현재 Auth 읽기만 겹친다.
        // 세션·계정 검사가 모두 끝나기 전에는 admission/native 쓰기를 시작하지 않는다.
        activityIdentity = prepareActivityIdentity(req);
        activityIdentity.catch(() => {});
      }
      const originalResponse = res, replies = [];
      const buffered = require('./authenticationResult').isAuthenticationResultRequest() ? originalResponse : new Proxy(originalResponse, { get(target, property) {
        if (['set', 'status', 'type', 'json', 'send'].includes(property)) return (...args) => { replies.push([property, args]); return buffered; };
        const value = target[property]; return typeof value === 'function' ? value.bind(target) : value;
      } });
      res = buffered;
      try { await store.withRequest(req, processRequest, { reuseJournal: PAGES.has(pathname) || pathname === '/admin/session/activity' && req.method === 'POST',
        activityOnly: pathname === '/admin/session/activity' && req.method === 'POST' }); }
      finally {
        res = originalResponse;
        if (activityIdentity) {
          const [identity] = await Promise.allSettled([activityIdentity]);
          if (identity.status === 'fulfilled' && identity.value) await Promise.allSettled([identity.value.account]);
        }
      }
      for (const [method, args] of replies) originalResponse[method](...args);
      return originalResponse;
    } catch (error) {
      // 오류 원문이나 계정·쿠키·토큰은 출력하지 않는다.
      if (auditApi && error.code === 'ADMIN_LOG_QUERY_INVALID') return res.status(400).json({success:false,code:error.code});
      if (noticeApi && [400,404,409].includes(error.status)) return res.status(error.status).json({success:false,message:error.message});
      if (overframeApi && error.code === 'OVERFRAME_REVIEW_ERROR') return res.status(error.status).json({success:false,message:error.message});
      if (membershipApi && typeof error.code === 'string' && error.code.startsWith('MEMBERSHIP_CSV_')) return res.status(error.status).json({success:false,code:error.code,message:error.message});
      const code = ['WRITER_RESOURCE_BUSY', 'WRITER_DRAINING', 'WRITER_FENCED'].includes(error.code) ? 'ADMIN_SESSION_BUSY'
        : ['WRITER_OUTCOME_UNRESOLVED'].includes(error.code) ? 'ADMIN_SESSION_RECOVERY_REQUIRED' : 'ADMIN_SESSION_UNAVAILABLE';
      return endpoint || errorApi || auditApi || noticeApi || membershipApi || overframeApi ? res.status(503).json({ success: false, ...(endpoint ? { code } : {}) }) : render(req, res, pathname, null, 503);
    }
  };
  return (req, res) => new URL(req.originalUrl || req.url, 'http://localhost').pathname.replace(/\/$/, '') === '/admin/session'
    ? require('./authenticationResult').withAuthenticationResult(req, res, 'admin', response => handler(req, response))
    : handler(req, res);
}
module.exports = { createAdminPageHandler, createMemoryStore, createFirestoreStore, PAGES, IDLE_MS, ABSOLUTE_MS, cookieOf, originOf, localHttp, renderAdminDocument };
