'use strict';
const { existsSync, readFileSync } = require('node:fs');
const { mkdir, readFile, rename, writeFile } = require('node:fs/promises');
const { createHash } = require('node:crypto');
const cheerio = require('cheerio');
const { createAdminProxy } = require('./admin-services/adminTransport');
const { cookieOf, renderAdminDocument } = require('./admin-services/adminPageSession');
const { keyOf } = require('./admin-services/adminActionLog');
const { collectCases, createLocalReviewStore, createOverframeReview } = require('./admin-services/adminOverframeReview');
const { createIntakeReview, prefix } = require('./local-intake-review.cjs');

const page = '/admin/overframes';
const api = '/admin/api/overframes';
const media = '/admin/overframe-media/';
const uploadMedia = media + 'uploads/';
const monitorApi = api + '/monitor';

// 정기 작업 로그나 연결 문자열은 전달하지 않고 정해진 집계와 오류 분류만 노출한다.
async function readMonitor(directory, now=Date.now()) {
  try {
    const state=JSON.parse(await readFile(directory+'/monitor.json','utf8'));
    const number=n=>Number.isSafeInteger(n) && n>=0 ? n : 0;
    if (state.version!==1 || !number(state.heartbeatAt) || !number(state.nextAt) ||
        !number(state.interval) || !Array.isArray(state.history)) throw Error();
    const history=state.history.slice(0,20).map(row=>{
      const entry={status:['success','warning','failed','skipped'].includes(row.status)?row.status:'failed'};
      for (const key of ['startedAt','finishedAt','scanned','details','failedDetails','pending','lastSweepAt',
        'new','missing','changed','collected','compared','collectionBacklog','matchBacklog','matched','review','waiting','retry'])
        entry[key]=number(row[key]);
      if (row.error) entry.error=/^(HTTP_\d+|NETWORK_ERROR|RATE_LIMIT|INVALID_PUBLIC_CATALOG|INDEX_UNAVAILABLE|CARD_UNAVAILABLE|MAPPING_ERROR|INTERRUPTED|TIMEOUT|INTAKE_ALREADY_RUNNING|ENOENT|ENOSPC|EACCES|EIO|EROFS)$/.test(row.error)
        ? row.error : 'INTAKE_FAILED';
      entry.sourceErrors=Object.fromEntries(Object.entries(row.sourceErrors || {})
        .filter(([key,n])=>/^(hd-arts|master-duel|yugipedia)\/(HTTP_\d+|RATE_LIMIT|SOURCE_UNAVAILABLE|FILE_TOO_LARGE|GIT_OBJECT_MISMATCH|INDEX_UNAVAILABLE|INVALID_IMAGE|UNKNOWN)$/.test(key) && number(n)));
      return entry;
    });
    return {interval:state.interval,heartbeatAt:state.heartbeatAt,nextAt:state.nextAt,
      runningAt:number(state.runningAt),lastSuccessAt:number(state.lastSuccessAt),history,
      stale:now-state.heartbeatAt>300000 || (!state.runningAt && now-state.nextAt>300000)};
  } catch(e) { return {unavailable:e.code==='ENOENT'?'disabled':'invalid'}; }
}

async function saveArtwork(directory, data) {
  const invalid = () => Object.assign(Error('6MB 이하의 정지 이미지(JPEG, PNG, WebP)를 선택해 주세요.'), {
    status: 400, code: 'OVERFRAME_REVIEW_ERROR',
  });
  const prefix = typeof data === 'string' && /^data:image\/(png|jpeg|webp);base64,/.exec(data);
  if (!prefix) throw invalid();
  const encoded = data.slice(prefix[0].length);
  if (!encoded.length || encoded.length > 8 * 1024 * 1024) throw invalid();
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.toString('base64') !== encoded) throw invalid();
  const sharp = require('sharp');
  let webp;
  try {
    const image = sharp(bytes, { limitInputPixels: 20000000, failOn: 'warning' });
    const info = await image.metadata();
    if (info.format !== prefix[1] || info.pages > 1) throw invalid();
    webp = await image.rotate().resize(512, 512, { fit: 'inside' }).webp({ quality: 92 }).toBuffer();
  } catch { throw invalid(); }
  const hash = createHash('sha256').update(webp).digest('hex');
  const path = directory + '/' + hash + '.webp';
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(path + '.pending', webp, { mode: 0o600 });
  await rename(path + '.pending', path);
  return { id: 'upload:' + hash, image: uploadMedia + hash + '.webp', uploaded: true };
}

function createLocalReview({ template, fetchImpl, publisher, input = '/review-input', state = '/review-state',
  intake = '/review-intake', release = '/artwork/private/illustrations/v2' }) {
  const hasCatalog = existsSync(input + '/catalog.json');
  if (!hasCatalog && !existsSync(intake + '/queue.json') && !(publisher && existsSync(state+'/decisions.json'))) return null;
  const { rows, current } = hasCatalog ? JSON.parse(readFileSync(input + '/catalog.json', 'utf8')) : { rows:[] };
  const files = new Map();
  for (const row of rows) {
    const id = [row.cid, row.locale, row.ciid].join(':');
    if (row.verifiedOverframe && current?.[id]) row.currentImage = media + current[id];
    for (const url of [row.image, row.currentImage].filter(Boolean)) {
      const filename = url.slice(media.length);
      if (!url.startsWith(media) || !/^(?:[a-f0-9]{40}\.jpg|[a-f0-9]{64}\.webp)$/.test(filename))
        throw Error('검수 이미지 경로 오류');
      files.set(url, input + '/' + filename);
    }
  }
  const results = input + '/matches.json';
  const matches = existsSync(results) ? JSON.parse(readFileSync(results, 'utf8')) : null;
  const store = createLocalReviewStore(state + '/decisions.json',publisher?.apply);
  const uploads = state + '/uploads';
  const review = createIntakeReview({ directory:intake, release, store,
    names:new Map(rows.map(r => [String(r.cid),r.name])),
    legacy:collectCases(rows, matches?.version === 1 ? matches.scores : undefined) });

  // 저장 대상은 검수자가 선택한 서버 측 후보로 한정한다. 발매 참조와 OF 원본은 대상이 아니다.
  async function preparePublication(snapshot, item, target) {
    if (target.asset) {
      const image = await review.read(snapshot.files,target.image);
      if (image) return publisher.prepare(item,image.bytes,target.asset.kind === 'release');
    } else {
      const base = target.uploaded ? uploadMedia : media;
      const file = target.image.slice(base.length);
      if (target.image.startsWith(base) && /^[a-f0-9]{64}\.webp$/.test(file)) {
        const filename = target.uploaded ? uploads+'/'+file : files.get(target.image);
        if (filename) {
          const bytes = await readFile(filename);
          if (createHash('sha256').update(bytes).digest('hex')+'.webp' === file)
            return publisher.prepare(item,bytes,true);
        }
      }
    }
    throw Object.assign(Error('확정할 이미지가 변경됐습니다. 다시 조회해 주세요.'), {
      status:409,code:'OVERFRAME_REVIEW_ERROR',
    });
  }

  // 고정 운영 중계의 카드 관리 문서에서만 현재 세션을 판정한다.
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
    const upload = path.startsWith(uploadMedia) && /^[a-f0-9]{64}\.webp$/.test(path.slice(uploadMedia.length));
    const queued = path.startsWith(prefix);
    if (path !== page && path !== api && path !== monitorApi && !files.has(path) && !upload && !queued) return reject(404);
    if (req.method !== 'GET' && !(path === api && req.method === 'POST')) return reject(405);
    if (req.method === 'POST' && url.search) return reject(400);
    const { code, access, expired } = await check(req);
    if (path === page) {
      return res.status(code).type('html').send(await renderAdminDocument({
        template, pathname: page, code, access, expired, overframesEnabled: true,
      }));
    }
    if (!access) return reject(code === 200 ? 401 : code);
    if (path === monitorApi) return res.json({success:true,monitor:await readMonitor(intake)});
    if (upload) {
      const { decisions } = await store.read();
      if (!Object.values(decisions).some(d => d.upload?.image === path)) return reject(404);
      try {
        const bytes = await readFile(uploads + '/' + path.slice(uploadMedia.length));
        return res.set('X-Content-Type-Options', 'nosniff').type('image/webp').send(bytes);
      } catch (e) { return reject(e.code === 'ENOENT' ? 404 : 503); }
    }
    if (files.has(path)) return res.type(path.endsWith('.jpg') ? 'image/jpeg' : 'image/webp').send(await readFile(files.get(path)));
    try {
      const snapshot = await review.snapshot();
      if (queued) {
        const image = await review.read(snapshot.files, path);
        if (!image) return reject(404);
        return res.set('X-Content-Type-Options','nosniff').type(image.type).send(image.bytes);
      }
      const service = createOverframeReview({ cases:snapshot.cases, store, storeArtwork:data => saveArtwork(uploads,data),
        preparePublication:publisher && ((item,target)=>preparePublication(snapshot,item,target)) });
      if (req.method === 'GET') {
        const { cases } = await service.list();
        if (publisher) for (const item of cases) item.applied = publisher.has(item.id);
        return res.json({ success:true, canUpload:true, canPublish:!!publisher, cases, monitor:await readMonitor(intake) });
      }
      const saved = await service.save(req.body, { uid: keyOf(access.uid), role: access.role }, async (item, target) => {
        const latest = await check(req);
        if (latest.access?.uid !== access.uid || latest.access.role !== access.role)
          throw Object.assign(Error('관리자 세션을 다시 확인해 주세요.'), {
            code: 'OVERFRAME_REVIEW_ERROR', status: latest.code === 503 ? 503 : 401,
          });
        await review.verify(item, target);
      });
      if (publisher) saved.item.applied = publisher.has(saved.item.id);
      return res.json({ success: true, ...saved });
    } catch (error) {
      if (error.code !== 'OVERFRAME_REVIEW_ERROR') return reject(503);
      return res.status(error.status).json({ success: false, message: error.message });
    }
  };
}

module.exports = { createLocalReview };
