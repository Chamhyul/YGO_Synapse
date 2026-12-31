'use strict';
const { performance } = require('node:perf_hooks');
const moduleStart = performance.now();
const { readPublicNotices } = require('./notices.cjs');
const { allowsImageRequest } = require('../../card-service/src/services/illustrationDelivery.js');
const { createImageAccess, route: imageGrantRoute } = require('../../card-service/src/services/illustrationAccess.js');
const { createPackPreviewDatabase } = require('./pack-preview-db.cjs');
const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { promisify } = require('node:util');
const { gzip, brotliCompress, constants } = require('node:zlib');
const { readFile } = require('node:fs/promises');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const gzipJson = promisify(gzip);
const brotliJson = promisify(brotliCompress);
const jsonBrotliOptions = { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } };
function selectJsonEncoding(header = '') {
  const qualities = new Map();
  for (const encoding of header.split(',')) {
    const [name, ...params] = encoding.trim().toLowerCase().split(';');
    const weight = params.find(param => /^\s*q\s*=/.test(param));
    const quality = weight === undefined ? 1 : Number(weight.split('=')[1]);
    qualities.set(name.trim(), quality > 0 && quality <= 1 ? quality : 0);
  }
  const quality = name => qualities.get(name) ?? qualities.get('*') ?? 0;
  const br = quality('br'), gz = quality('gzip');
  if (br > 0 && br >= gz) return 'br';
  return gz > 0 ? 'gzip' : null;
}
const cardDetailTtlMs = 30_000;
const cardDetailMaxEntries = 128;
const cardDetailMaxBytes = 2 * 1024 * 1024;

function createCardDetailCache(readCard, now) {
  const cached = new Map();
  const pending = new Map();
  let cachedBytes = 0;

  return async (cid, locale, timing, phases) => {
    const key = `${cid}:${locale}`;
    const entry = cached.get(key);
    if (entry) {
      cached.delete(key);
      if (now() < entry.expiresAt) {
        cached.set(key, entry);
        phases.catalog_cache_hit = 0;
        return entry.body;
      }
      cachedBytes -= entry.body.length;
    }

    let request = pending.get(key);
    if (request) return timing('catalog_shared',()=>request);
    phases.catalog_cache_miss = 0;
    request = (async () => {
      const card = await readCard(cid, locale, timing);
      const body = Buffer.from(JSON.stringify({ success: true, card }));
      if (body.length <= cardDetailMaxBytes) {
        cached.set(key, { body, expiresAt: now() + cardDetailTtlMs });
        cachedBytes += body.length;
        while (cached.size > cardDetailMaxEntries || cachedBytes > cardDetailMaxBytes) {
          const [oldest, value] = cached.entries().next().value;
          cached.delete(oldest);
          cachedBytes -= value.body.length;
        }
      }
      return body;
    })().finally(() => pending.delete(key));
    pending.set(key, request);
    return request;
  };
}
const { configuration } = require('./config.cjs');
const { createDatabase } = require('./db.cjs');
const { createAuthentication } = require('./auth.cjs');
const { accountView } = require('./account.cjs');
const { createRepository } = require('./repository.cjs');
const { isCatalogCid } = require('../../functions/services/migrationService.js');
const { encodeCatalogRows } = require('./catalog-wire.cjs');
const { MAX_IMPORT_BYTES, validSheetId, readPublicSheet, importIdentity, digestImport, importResultView } = require('./inventory-import.cjs');
const { contentSecurityPolicy } = require('./public-assets.cjs');
const { createDeckSource,validatePhoto,analyzePhoto,photoBodyLimit } = require('./registration-sources.cjs');
const { createMembershipVerification } = require('./membership-verification.cjs');
const { createMembershipProviders } = require('./membership-providers.cjs');
const { createArtworkDelivery, createArtworkObjectReader, loadArtworkAssets, parseArtworkRequest } = require('./artwork-delivery.cjs');
const { createPreviewInventoryDatabase } = require('./preview-inventory-db.cjs');
const { readProductionRegistration } = require('./preview-registration.cjs');
const inventorySourceColumns = require('../../public/backend/inventory-state.js').columns.sources;
const inventoryArtworkFields = ['cid', 'id', 'locale', 'ciid'].map(field => inventorySourceColumns.indexOf(field));
const assets = { '/':['index.html','text/html; charset=utf-8'], '/index.html':['index.html','text/html; charset=utf-8'],
  '/app.js':['app.js','text/javascript; charset=utf-8'],
  '/tokens.css':['tokens.css','text/css; charset=utf-8'], '/favicon.png':['favicon.png','image/png'] };
const { resolveAccountRole } = require('../../functions/services/membershipPolicy');
const errors = new Set(['INQUIRY_RATE_LIMIT','FORBIDDEN','UNAUTHORIZED','ACCOUNT_UNAVAILABLE','NOT_FOUND','INVALID_QUERY','INVALID_COMMAND','INVALID_LOCATION','REGISTRATION_REQUIRED',
  'PREVIEW_PRODUCTION_ACCOUNT_REQUIRED','PREVIEW_PRODUCTION_REGISTRATION_UNAVAILABLE',
  'IDEMPOTENCY_CONFLICT','INSUFFICIENT_QUANTITY','SAME_LOCATION','LOCATION_NOT_FOUND','LOCATION_NAME_EXISTS','VARIANT_UNAVAILABLE','UNRESOLVED_ITEM','DEMO_BUSY',
  'CONSENT_VERSION_CHANGED','IMPORT_REQUEST_INVALID','IMPORT_REQUEST_CONFLICT','IMPORT_RETRY_UNAVAILABLE',
  'IMPORT_REQUEST_CANCELLED','IMPORT_REQUEST_PENDING','INVENTORY_GENERATION_CHANGED','INVENTORY_REVISION_CHANGED','SHEET_CHANGED','QUANTITY_LIMIT',
  'APPCHECK_REQUIRED','APPCHECK_INVALID','INVALID_IMPORT','PACK_UNAVAILABLE','DECK_UNAVAILABLE','INVALID_PHOTO',
  'MEMBERSHIP_PROVIDER_UNAVAILABLE','MEMBERSHIP_TOO_MANY_REQUESTS','MEMBERSHIP_VERIFICATION_EXPIRED','MEMBERSHIP_ROSTER_CHANGED','DISCORD_REDIRECT_INVALID']);
const importMessages = {
  IMPORT_REQUEST_CANCELLED: '이전 가져오기는 취소되었습니다. 새 시도로 다시 진행해 주세요.',
  IMPORT_REQUEST_PENDING: '이전 가져오기 저장 결과를 확인 중입니다. 새 작업으로 다시 제출하지 마세요.',
  INVENTORY_GENERATION_CHANGED: '보유 카드가 초기화되었습니다. 다시 확인해 주세요.',
  SHEET_CHANGED: '확인한 이후 시트가 변경되었습니다. 시트를 다시 확인해 주세요.',
  INVALID_IMPORT: '가져올 카드 데이터나 시트 ID를 확인해 주세요.',
  PACK_UNAVAILABLE: '수록 목록이 확정된 팩을 찾을 수 없습니다.',
  DECK_UNAVAILABLE: '덱 정보를 가져오지 못했습니다.',
  INVALID_PHOTO: '분석할 카드 사진을 확인해 주세요.',
};
// 기존 가입 API와 같은 공개 문서의 SHA-256을 사용한다.
const consentVersions = Object.freeze({
  terms: 'bf20d5ee95c2896acddda2f17d26871a35624d025f7b965754922262d2315b60',
  privacy: '7a5507b9e99825f6e96ad08d0747ed8a2d24363231cf745b3a6b4a1253608bc1',
});
const prPreviewOrigin = /^https:\/\/ygo-synapse--pr-[1-9]\d*-[a-z0-9]+\.web\.app$/;
const importStatusPaths = new Set(['/api/v2/migrateFromData', '/api/v2/migrateFromSheet']);
function validateBodyHeaders(req, maxBytes) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw Object.assign(Error('INVALID_COMMAND'), { status: 415 });
  if (Number(req.headers['content-length']) > maxBytes) throw Object.assign(Error('INVALID_COMMAND'), { status: 413 });
}
async function readBody(req, maxBytes = 16384) {
  validateBodyHeaders(req, maxBytes);
  const chunks=[];let length=0;
  for await (const chunk of req) { length += chunk.length; if (length > maxBytes) throw Object.assign(Error('INVALID_COMMAND'), { status: 413 }); chunks.push(chunk); }
  try { const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!body||typeof body!=='object'||Array.isArray(body))throw Error();return body; }
  catch (_) { throw Object.assign(Error('INVALID_COMMAND'), { status: 400 }); }
}
function createCatalogDatabase(config) {
  return createDatabase(config.databaseUrl, config.poolMax, config.databaseRole, {prepareCatalog:true});
}

function createServer({ config, database, authentication, repository, loadNotices = readPublicNotices, readSheet = readPublicSheet,
  deckSource=createDeckSource(), classifyPhoto=analyzePhoto, membershipWriter, cardDetailNow=()=>performance.now(),
  packPreviewDatabase, previewInventoryDatabase, artworkAssets, readArtworkObject, imageAccess,
  readPreviewRegistration = readProductionRegistration,
  logAutocompleteTiming=entry=>process.stdout.write(JSON.stringify(entry)+'\n') } = {}) {
  config ||= configuration();
  imageAccess ||= createImageAccess({ local:config.environment !== 'production', secret:process.env.ARTWORK_SIGNING_KEY, edgeToken:process.env.ARTWORK_EDGE_TOKEN });
  const previewFirebase = config.environment === 'preview' && config.mode === 'firebase';
  const allowPrPreviewOrigins = config.allowPrPreviewOrigins && config.environment === 'preview'
    && config.mode === 'demo' && Boolean(previewInventoryDatabase);
  const allowedOrigins = (process.env.TRANSITION_ALLOWED_ORIGINS || (config.environment === 'production'
    ? 'https://ygosynapse.com,https://ygo-synapse.web.app,https://ygo-synapse.firebaseapp.com'
    : 'http://127.0.0.1:5005,http://localhost:5005')).split(',');
  const acceptsOrigin = origin => allowedOrigins.includes(origin) || (allowPrPreviewOrigins && prPreviewOrigin.test(origin));
  if (previewFirebase && (!previewInventoryDatabase?.ensureUser || membershipWriter)) {
    throw Error('PREVIEW_FIREBASE_REQUIRES_ISOLATED_DATA');
  }
  database ||= createCatalogDatabase(config);
  authentication ||= createAuthentication(config);
  repository ||= createRepository(previewInventoryDatabase ? previewInventoryDatabase.bind(database) : database);
  // 한 응답에 필요한 확정분만 일괄 조회한다. 인스턴스나 카드 상세 캐시에 검수 결정을 남기지 않는다.
  async function published(ids) {
    if (!config.artworkReviewEnabled || !ids.length) return null;
    const { rows } = await database.pool.query(
      `select concat_ws(':',s.cid,s.locale,coalesce(s.display_ciid,s.official_ciid)) as key,
              p.source_id::text as "sourceId",p.sha256,p.overframe
       from artwork.published p join catalog.artwork_sources s on s.id=p.source_id
       where p.source_id=any($1::bigint[])
         and p.key in (concat_ws(':',s.cid,s.locale,s.official_ciid),
                       concat_ws(':',s.cid,s.locale,coalesce(s.display_ciid,s.official_ciid)))`,
      [[...new Set(ids)]]);
    return new Map(rows.map(row=>[row.key,row]));
  }
  const assetFor = ({cid,id,locale,ciid}, overrides) => {
    const key = [cid,locale,ciid].join(':');
    const current = overrides?.get(key);
    if (current && current.sourceId === String(id)) return current;
    const asset = artworkAssets?.[key];
    return asset && (asset.sourceId == null || String(asset.sourceId) === String(id)) ? asset : undefined;
  };
  function withArtworkAssets(card,overrides) {
    if (!card?.artworks) return card;
    return { ...card, artworks: card.artworks.map(art => ({ ...art, sources: art.sources.map(source => {
      const asset = assetFor(source,overrides);
      return asset ? { ...source, imageAssetHash: asset.sha256, ...(asset.overframe ? { overframe:true } : {}) } : source;
    }) })) };
  }
  const cardIds = card => card?.artworks?.flatMap(art=>art.sources.map(s=>s.id)) || [];
  async function artworkCards(cards) {
    if (!artworkAssets && !config.artworkReviewEnabled) return cards;
    const overrides = config.artworkReviewEnabled ? await published(cards.flatMap(cardIds)) : null;
    return cards.map(card=>withArtworkAssets(card,overrides));
  }
  async function artworkBatches(result) {
    if (!artworkAssets && !config.artworkReviewEnabled) return result;
    const overrides = config.artworkReviewEnabled ?
      await published(result.groups.flatMap(group=>group.cards.flatMap(cardIds))) : null;
    return { ...result, groups:result.groups.map(group => ({ ...group,
      cards:group.cards.map(card=>withArtworkAssets(card,overrides)) })) };
  }
  async function projectedArtworkAssets(catalog) {
    if (!artworkAssets && !config.artworkReviewEnabled) return {};
    const overrides = config.artworkReviewEnabled ? await published(catalog.sources.map(row=>row[inventoryArtworkFields[1]])) : null;
    const hashes = Object.create(null);
    const overframeSourceIds = [];
    for (const row of catalog.sources) {
      const [cid, id, locale, ciid] = inventoryArtworkFields.map(index => row[index]);
      const asset = assetFor({ cid, id, locale, ciid },overrides);
      if (asset) {
        hashes[id] = asset.sha256;
        if (asset.overframe) overframeSourceIds.push(id);
      }
    }
    return { imageAssetHashes:hashes, ...(overframeSourceIds.length ? { overframeSourceIds } : {}) };
  }
  const readCardDetail = createCardDetailCache(async (cid,locale,timing) => {
    const card = await repository.card(cid,locale,{timing});
    return config.artworkReviewEnabled ? card : withArtworkAssets(card);
  },cardDetailNow);
  const membershipVerification=membershipWriter ? createMembershipVerification({
    ...membershipWriter, enqueueClaims:authentication.enqueueMembershipClaims,
  }) : null;
  const membershipSelect='select provider,status,level_name,provider_account_id from app.user_memberships where user_id=$1';
  async function readAccount(uid, { registered = false, compact=false, timing=(_name,work)=>work(),onTiming } = {}) {
    if (!registered && !await repository.registrationStatus(uid)) throw Object.assign(Error('REGISTRATION_REQUIRED'), {status:403});
    const row = await timing('membership_read',async()=>membershipWriter ? compact&&typeof membershipWriter.database.readUser==='function'
      ? (await membershipWriter.database.readUser(uid,membershipSelect,{onTiming,timingPrefix:'membership_db'})).rows[0]
      : await membershipWriter.database.withUser(uid, async client =>
      (await timing('membership_db_sql',()=>client.query(membershipSelect,[uid]))).rows[0], {readOnly:true,onTiming,timingPrefix:'membership_db'})
      : (config.mode === 'demo' || previewFirebase) ? await repository.membershipStatus(uid).then(value => value.status === 'unknown' ? undefined :
        {provider:value.provider,status:value.status,level_name:value.levelName})
        : (() => { throw Object.assign(Error('ACCOUNT_UNAVAILABLE'),{status:503}); })());
    // 시험 가입·권한의 원본은 시험 DB다. 운영 Firebase 권한은 사용하지 않는다.
    if (previewFirebase) return accountView({uid,customClaims:{}},row,{demo:true});
    const account = await timing('auth_account',()=>authentication.currentAccount(uid));
    return accountView(account,row,{demo:config.mode === 'demo'});
  }
  const servedAssets={...assets};
  try { const manifest=JSON.parse(readFileSync(path.join(config.webRoot,'asset-manifest.json'),'utf8'));
    for(const file of manifest.files){if(!/^[\w./-]+$/.test(file.name)||file.name.split('/').includes('..'))throw Error('잘못된 자산 경로');servedAssets['/'+file.name]=[file.name,file.type];}
  } catch(error) {if(error.code!=='ENOENT')throw error;}
  let artworkStorage;
  const deliverArtwork = createArtworkDelivery({
    async findSource(sourceId) {
      const { rows } = await database.pool.query('select cid,locale,coalesce(display_ciid,official_ciid) as ciid,image_ciid,image_variant from catalog.artwork_sources where id=$1', [sourceId]);
      return rows[0] && { ...rows[0], id:sourceId };
    },
    lookupAsset: async source=>assetFor(source,await published([source.id])),
    readObject: readArtworkObject ?? createArtworkObjectReader(config),
  });
  const demoRequests = [];
  // 관찰 전용 공개 검증이 키 조회 지연 중 무제한 쌓이지 않도록 제한한다.
  let pendingCatalogChecks = 0;
  const server = http.createServer(async (req, res) => {
    const start = performance.now(), phases=Object.create(null);
    const onTiming=(name,ms)=>{if((/^(db|membership_db)_(acquire|connect|prepare|pool_wait|sql|begin|uid|commit|rollback|read_batch)$/.test(name)||/^db_(first_read|state_pg|items_pg|read_other|catalog_pg|catalog_other|transform)$/.test(name))&&Number.isFinite(ms)&&ms>=0)phases[name]=(phases[name]||0)+ms;};
    const timed=async(name,work)=>{const at=performance.now();try{return await work();}finally{phases[name]=(phases[name]||0)+performance.now()-at;}};
    // 공개 데이터에만 사용한다. 검증 결과는 권한 판단에 쓰지 않고 응답도 기다리지 않는다.
    const observeCatalogProof = () => {
      if (config.mode !== 'firebase') return;
      const token = req.headers['x-firebase-appcheck'];
      if (!token) { phases.appcheck_missing = 0; return; }
      if (token.length > 8192 || pendingCatalogChecks >= 32) { phases.appcheck_skipped = 0; return; }
      pendingCatalogChecks++;
      phases.appcheck_pending = 0;
      const at = performance.now();
      const finish = name => {
        pendingCatalogChecks--;
        delete phases.appcheck_pending;
        phases[name] = performance.now() - at;
      };
      Promise.resolve().then(() => authentication.verifyAppCheck(token))
        .then(() => finish('appcheck'), () => finish('appcheck_failed'));
    };
    const serverTiming=()=>[`api;dur=${(performance.now()-start).toFixed(1)}`,...Object.entries(phases).map(([name,ms])=>`${name};dur=${ms.toFixed(1)}`)].join(',');
    res.setHeader('Cache-Control','no-store'); res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','same-origin');
    res.setHeader('Content-Security-Policy', contentSecurityPolicy('/'));
    const json = (status, value) => { res.writeHead(status, { 'Content-Type':'application/json; charset=utf-8', 'Server-Timing':serverTiming() }); res.end(JSON.stringify(value)); };
    const imageResponse = result => {
      if (result.retry) res.setHeader('Retry-After', result.retry);
      return json(result.status, { success:false, ...result });
    };
    const catalogJson = async (value, { compressSmall = false } = {}) => {
      const jsonStarted=performance.now();
      let body = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value));
      phases.json=performance.now()-jsonStarted;
      res.appendHeader('Vary', 'Accept-Encoding');
      const encoding = (compressSmall || body.length >= 1024) && selectJsonEncoding(req.headers['accept-encoding']);
      if (encoding) body = await timed('compression',()=>encoding === 'br'
        ? brotliJson(body, jsonBrotliOptions)
        : gzipJson(body, { level: 3 }));
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        ...(encoding ? { 'Content-Encoding': encoding } : {}),
        'Content-Length': body.length,
        'Server-Timing': serverTiming(),
      });
      return res.end(body);
    };
    try {
      const url = new URL(req.url, 'http://localhost');
      const endpoint = url.pathname;
      res.setHeader('Content-Security-Policy', contentSecurityPolicy(endpoint));
      if (req.method === 'GET' && endpoint === '/healthz') { await database.ready(); await previewInventoryDatabase?.ready(); return json(200,{success:true,service:'synapse-transition',environment:config.environment,authMode:config.mode}); }
      if(req.method==='GET'&&endpoint==='/api/v2/full-crawl/status'){
        if(!config.artworkBucket)return json(404,{success:false,code:'NOT_FOUND'});
        artworkStorage ||=new(require('@google-cloud/storage').Storage)();let value;
        try{value=JSON.parse((await artworkStorage.bucket(config.artworkBucket).file('system/catalog-crawl/full-20261030/state.json').download())[0]);}
        catch(error){if(error.code===404)return json(404,{success:false,code:'NOT_FOUND'});throw error;}
        const {id,status,phase,catalogCounts,localeIndex,packIndex,currentPack,counts,createdAt,updatedAt,finishedAt,reason}=value;
        const recovery=value.recovery?Object.fromEntries(['id','locale','total','index','resolved','remainingIssues','pendingPacks','finishedAt'].filter(k=>value.recovery[k]!==undefined).map(k=>[k,value.recovery[k]])):undefined;
        return json(200,{success:true,id,status,phase,catalogCounts,localeIndex,packIndex,currentPack,counts,recovery,createdAt,updatedAt,finishedAt,reason});
      }
      const artwork = parseArtworkRequest(endpoint);
      if(req.method==='GET'&&artwork){
        res.setHeader('Vary', 'Origin, Referer');
        if (!allowsImageRequest(req.headers, config.environment === 'production' ? undefined : acceptsOrigin)) {
          return json(403, { success:false, code:'ORIGIN_DENIED' });
        }
        const denied = imageAccess.check(req, endpoint, url.search);
        if (denied) return imageResponse(denied);
        const result = await deliverArtwork(artwork, req.headers['if-none-match']);
        if (result.code) return json(result.status, { success:false, code:result.code });
        res.writeHead(result.status, result.headers);
        return res.end(result.bytes);
      }
      if (req.method === 'GET' && servedAssets[endpoint]) {
        const [file,type] = servedAssets[endpoint];
        const body = await readFile(path.join(config.webRoot,file)); res.writeHead(200,{'Content-Type':type}); return res.end(body);
      }
      const initialLoginRead=endpoint==='/api/v2/registration' && url.searchParams.get('includeUserData')==='true'
        && url.searchParams.get('initialView')==='inventory-v1';
      const card = /^\/api\/v2\/cards\/(-?[1-9]\d{0,9})$/.exec(endpoint);
      const listSearch=endpoint==='/api/v2/search' && !url.searchParams.has('mode')
        && !url.searchParams.has('field') && !url.searchParams.has('view');
      const timedCatalogRead = listSearch || (card && isCatalogCid(card[1]));
      if (req.headers.origin) {
        if (!acceptsOrigin(req.headers.origin)) {
          return json(403,{success:false,code:'ORIGIN_DENIED'});
        }
        res.setHeader('Access-Control-Allow-Origin',req.headers.origin); res.setHeader('Vary','Origin');
        if(initialLoginRead || (timedCatalogRead && req.method==='GET')){
          res.setHeader('Timing-Allow-Origin',req.headers.origin);
          res.setHeader('Access-Control-Expose-Headers','Server-Timing');
        }
      }
      if (req.method === 'OPTIONS') {
        // 같은 URL의 앱 증명 헤더 전송 허가만 재사용한다. 실제 조회와 증명 검증은 매번 수행한다.
        const proofOnly=timedCatalogRead && req.headers.origin && req.headers['access-control-request-method']==='GET'
          && req.headers['access-control-request-headers']?.trim().toLowerCase()==='x-firebase-appcheck';
        if(proofOnly || (initialLoginRead && req.headers['access-control-request-method']==='GET')){
          res.setHeader('Access-Control-Max-Age','600');res.appendHeader('Vary','Access-Control-Request-Method, Access-Control-Request-Headers');
        }
        res.writeHead(204,{
          'Access-Control-Allow-Methods':proofOnly?'GET':'GET,POST,OPTIONS',
          'Access-Control-Allow-Headers':proofOnly?'X-Firebase-AppCheck':'Content-Type,Authorization,X-Firebase-AppCheck',
        });return res.end();
      }
      // 공개 준비 요청에도 기존 허용 Origin 정책을 적용한다. 응답은 인증·DB 접근 권한이 아니다.
      if (req.method === 'POST' && endpoint === imageGrantRoute) {
        if (!allowsImageRequest(req.headers, acceptsOrigin)) return json(403,{success:false,code:'ORIGIN_DENIED'});
        return imageResponse(await imageAccess.issue(req, await readBody(req), authentication.verifyAppCheck));
      }
      if (req.method === 'GET' && endpoint === '/api/v2/environment') return json(200,{success:true,environment:config.environment,authMode:config.mode,nameAutocompleteContinuation:true,cardSuggestionVersion:1,inventoryCsvReferenceVersion:1,inventoryCsvLocationVersion:1,
        ...(config.environment==='production'&&config.mode==='firebase'?{loginReadDirectVersion:1}:{}),
        membershipProviders:Object.keys(membershipWriter?.providers || {})});
      if (endpoint === '/api/v2/notices') return req.method === 'GET' ? json(200, await loadNotices()) : json(405, {success:false,code:'METHOD_NOT_ALLOWED'});
      if (req.method === 'POST' && endpoint === '/api/v2/demo/session' && config.mode === 'demo') {
        const body = await readBody(req); if (Object.keys(body).length) return json(400,{success:false,code:'INVALID_COMMAND'});
        const now=Date.now(); while(demoRequests.length && demoRequests[0]<now-60000) demoRequests.shift();
        if (demoRequests.length >= 20) return json(429,{success:false,code:'DEMO_BUSY'}); demoRequests.push(now);
        const session=authentication.createDemoSession(); const data=await repository.createDemo(session.uid);
        return json(201,{success:true,token:session.token,expiresAt:session.expiresAt,...data});
      }
      if (req.method === 'GET' && endpoint === '/api/v2/catalog') {
        observeCatalogProof();
        return await catalogJson({success:true,cards:await artworkCards(await repository.catalog(url.searchParams.get('q')||'',url.searchParams.get('locale')||'ko'))});
      }
      if (req.method==='POST' && endpoint==='/api/v2/catalog/inventory-batches') {
        await timed('appcheck',()=>authentication.verifyAppCheck(req.headers['x-firebase-appcheck']));
        const body=await readBody(req);
        const result=await timed('catalog_read',()=>repository.inventoryCardBatches(body,{cancelled:()=>req.aborted || res.destroyed,timing:timed}));
        if(req.aborted || res.destroyed)return;
        return await catalogJson({success:true,...await artworkBatches(result)});
      }
      if (req.method === 'POST' && endpoint === '/api/v2/catalog/registration') {
        const body=await readBody(req);
        if(body.includeDetails===true)await authentication.verifyAppCheck(req.headers['x-firebase-appcheck']);
        else observeCatalogProof();
        const result = await repository.registrationCards(body);
        return await catalogJson({success:true,...result,cards:await artworkCards(result.cards)});
      }
      if (req.method === 'GET' && endpoint === '/api/v2/search') {
        observeCatalogProof();
        const autocomplete=url.searchParams.get('mode')==='autocomplete';
        const observed=autocomplete && config.environment==='preview';
        let traceId;
        if(observed){
          const provided=req.headers['x-preview-trace-id'];
          traceId=typeof provided==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(provided)
            ? provided : randomUUID();
          const startedAt=Date.now(),processUptimeMs=performance.now();
          res.setHeader('X-Preview-Trace-Id',traceId);
          res.once('close',()=>{
            try { logAutocompleteTiming({event:'autocomplete_request_timing',traceId,startedAt,
              status:res.statusCode,completed:res.writableFinished,
              totalMs:Number((performance.now()-start).toFixed(3)),processUptimeMs:Number(processUptimeMs.toFixed(3)),
              phases:Object.fromEntries(Object.entries(phases).map(([name,ms])=>[name,Number(ms.toFixed(3))]))}); }
            catch(_) {}
          });
        }
        const continuation = autocomplete && url.searchParams.get('continuation') === '1';
        const view = url.searchParams.get('view') ?? undefined;
        const limit = Number(url.searchParams.get('limit') || (view === 'candidates' ? 10 : 50));
        return await catalogJson({success:true,...await repository.search(url.searchParams.get('q')||'',url.searchParams.get('locale')||'ko',url.searchParams.get('after')||'0',limit,{autocomplete,field:url.searchParams.get('field') ?? undefined,view,continuation,...(observed?{onTiming,traceId}:{})})});
      }
      if (req.method === 'GET' && card) {
        observeCatalogProof();
        const locale = url.searchParams.get('locale') || 'ko';
        const body = await timed('catalog_read', () => readCardDetail(card[1], locale, timed, phases));
        if (req.aborted || res.destroyed) return;
        if (config.artworkReviewEnabled) {
          const data = JSON.parse(body);
          [data.card] = await timed('catalog_artwork',()=>artworkCards([data.card]));
          return await catalogJson(data);
        }
        return await catalogJson(body);
      }
      if (req.method==='GET' && endpoint==='/api/v2/packs') {
        observeCatalogProof();
        return json(200,{success:true,packs:await repository.findPacks(url.searchParams.get('name'))});
      }
      if (req.method==='GET' && endpoint==='/api/v2/packs/suggestions') {
        observeCatalogProof();
        const query = url.searchParams.get('q') || '';
        if (packPreviewDatabase) res.setHeader('X-Pack-Suggestions-Source', 'preview-snapshot');
        const findSuggestions = packPreviewDatabase?.findPackSuggestions || repository.findPackSuggestions;
        const names = await timed('pack_suggestions', () => findSuggestions(query));
        return json(200,{success:true,names});
      }
      const pack=/^\/api\/v2\/packs\/([a-z0-9-]{1,40})\/(cids|cards)$/i.exec(endpoint);
      if (req.method==='GET' && pack) {
        observeCatalogProof();
        const result=await repository.packCards(pack[1],url.searchParams.get('locale')||'ko',{
          offset:Number(url.searchParams.get('offset')||0),summaryOnly:pack[2]==='cids',
        });
        const value = {success:true,...result};
        if (pack[2] === 'cards') return await catalogJson({ ...value, cards:await artworkCards(value.cards) }, { compressSmall: true });
        return json(200,value);
      }
      if (req.method==='GET' && ['/api/v2/searchDeck','/api/v2/getDeckCards'].includes(endpoint)) {
        if(config.mode==='demo')await authentication.verify(req.headers.authorization);
        else await authentication.verifyAppCheck(req.headers['x-firebase-appcheck']);
        const result=endpoint.endsWith('searchDeck')
          ? await deckSource.search(url.searchParams.get('deckCode'),url.searchParams.get('locale')||'ko')
          : await deckSource.cards(url.searchParams.get('url'));
        return json(200,result);
      }
      if (req.method==='POST' && endpoint==='/api/v2/searchCardByImage') {
        await authentication.verifyAppCheck(req.headers['x-firebase-appcheck']);
        const body=validatePhoto(await readBody(req,photoBodyLimit));
        try {
          return json(200,await classifyPhoto(body,req.headers));
        } catch(error) {
          const status=[400,401,403,429].includes(error.status)?error.status:503;
          return json(status,{success:false,message:status===401||status===403?'앱 인증을 확인해 주세요.':'사진 분석을 완료하지 못했습니다.'});
        }
      }
      const membershipAction=/^\/api\/v2\/membership\/(discord|youtube)\/(start|verify)$/.exec(endpoint);
      const locationEdit = /^\/api\/v2\/locations\/(rename|move|merge)$/.exec(endpoint);
      const inquiry = /^\/api\/v2\/inquiries(?:\/(status|confirm))?$/.exec(endpoint);
      if (inquiry && previewFirebase) return json(404,{success:false,code:'NOT_FOUND'});
      const protectedPath = inquiry || locationEdit || ['/api/v2/bootstrap','/api/v2/locations','/api/v2/locations/delete','/api/v2/inventory/commands','/api/v2/preferences',
        '/api/v2/profile','/api/v2/registration','/api/v2/membership','/api/v2/clearUserData','/api/v2/checkSheet','/api/v2/inventory/add-batch'].includes(endpoint) || importStatusPaths.has(endpoint);
      if (!protectedPath && !membershipAction) return json(404,{success:false,code:'NOT_FOUND'});
      const registrationRead=endpoint==='/api/v2/registration' && req.method==='GET';
      const membershipWrite=req.method==='POST' && membershipAction;
      // 두 검증을 모두 통과한 요청만 DB에 접근한다.
      const identityDetails = registrationRead && initialLoginRead ? {} : undefined;
      const [uid]=await Promise.all([timed('identity',()=>authentication.verify(req.headers.authorization,identityDetails)),
        timed('appcheck',()=>authentication.verifyAppCheck(req.headers['x-firebase-appcheck']))]);
      // 시험 Firebase는 기동 시 검증한 시험 전용 쓰기 DB를 사용한다.
      if (!membershipWrite && config.mode === 'firebase' && !previewFirebase && req.method === 'POST' && !await database.writesReady()) {
        return json(503,{success:false,code:'CUTOVER_WRITE_UNAVAILABLE'});
      }
      if (inquiry) {
        if (req.method === 'POST' && !inquiry[1]) {
          await repository.submitInquiry(uid,await readBody(req));
          return json(201,{success:true});
        }
        const action = inquiry[1] || 'list';
        if (req.method !== (action === 'confirm' ? 'POST' : 'GET')) return json(405,{success:false,code:'METHOD_NOT_ALLOWED'});
        const verifyStaff = async () => {
          const account = await authentication.currentAccount(uid);
          if (!['admin','owner'].includes(resolveAccountRole(account.customClaims))) {
            throw Object.assign(Error('FORBIDDEN'),{status:403});
          }
        };
        await verifyStaff();
        const input = action === 'confirm' ? await readBody(req) :
          {before:url.searchParams.get('before'),filter:url.searchParams.get('filter') ?? 'pending'};
        const result = await repository.staffInquiries(uid,action,input,verifyStaff);
        if (action === 'list') await verifyStaff();
        return json(200,{success:true,...result});
      }
      if (membershipWrite) {
        if (previewFirebase) return json(503,{success:false,code:'MEMBERSHIP_PROVIDER_UNAVAILABLE'});
        const gate=await repository.membershipWriteGate(uid);
        if (config.mode==='firebase' && !gate.ready) return json(503,{success:false,code:'CUTOVER_WRITE_UNAVAILABLE'});
        if (!membershipVerification) return json(503,{success:false,code:'MEMBERSHIP_PROVIDER_UNAVAILABLE'});
        if (!gate.registered) return json(403,{success:false,code:'REGISTRATION_REQUIRED'});
        const [,provider,action]=membershipAction;
        const body=await readBody(req);
        if (action === 'start') {
          const {redirectUri,...startBody}=body;
          const result=await membershipVerification.start(uid,provider,startBody,{redirectUri});
          return json(200,{success:true,uid,...result});
        }
        const prepareAccount=config.mode==='demo' ? async()=>async()=>{
          if (await authentication.verify(req.headers.authorization)!==uid) {
            throw Object.assign(Error('UNAUTHORIZED'),{status:401});
          }
          return authentication.currentAccount(uid);
        } : () => authentication.prepareMembershipAccount(req.headers.authorization,uid);
        const payload=({account,membershipRow})=>({success:true,uid,...accountView(account,membershipRow,{demo:config.mode==='demo'})});
        res.appendHeader('Vary','Accept');
        let committedResult;
        const onCommitted=req.headers.accept==='application/x-ndjson' ? result=>{
          if (res.destroyed || res.writableEnded) return;
          committedResult=payload(result);
          res.writeHead(200,{
            'Content-Type':'application/x-ndjson; charset=utf-8',
            'Cache-Control':'private, no-store, no-transform',
            'X-Accel-Buffering':'no',
            'Server-Timing':serverTiming(),
          });
          res.write(JSON.stringify({v:1,type:'result',result:committedResult})+'\n');
        } : undefined;
        const verified=await membershipVerification.verify(uid,provider,body,prepareAccount,{includeSource:true,onCommitted});
        // 응답을 열어 둔 채 권한 작업 접수를 마친다.
        if (committedResult) {
          if (!res.destroyed) res.end(JSON.stringify({v:1,type:'recorded',success:true,result:committedResult})+'\n');
          return;
        }
        return json(200,payload(verified));
      }
      if (req.method === 'GET' && endpoint === '/api/v2/membership') {
        return json(200,{success:true,...await readAccount(uid)});
      }
      if (endpoint === '/api/v2/registration') {
        if (req.method === 'GET') {
          const includeUserData=url.searchParams.get('includeUserData');
          const initialView=url.searchParams.get('initialView');
          if(initialView!==null&&(initialView!=='inventory-v1'||includeUserData!=='true'))throw Object.assign(Error('INVALID_QUERY'),{status:400});
          const includeInventoryCatalog=url.searchParams.get('includeInventoryCatalog');
          const inventoryLocale=url.searchParams.get('inventoryLocale')||'ko';
          const inventoryEncoding=url.searchParams.get('inventoryCatalogEncoding');
          if(inventoryEncoding!==null && inventoryEncoding!=='rows-v1')throw Object.assign(Error('INVALID_QUERY'),{status:400});
          if(!['ko','ja','ae','cn','en','de','fr','it','es','pt'].includes(inventoryLocale))throw Object.assign(Error('INVALID_QUERY'),{status:400});
          if(includeInventoryCatalog!==null && (!['true','false'].includes(includeInventoryCatalog) || includeInventoryCatalog==='true' && includeUserData!=='true'))throw Object.assign(Error('INVALID_QUERY'),{status:400});
          if(includeUserData!==null && !['true','false'].includes(includeUserData))throw Object.assign(Error('INVALID_QUERY'),{status:400});
          if (previewFirebase) {
            const registered = await timed('production_registration',
              () => readPreviewRegistration(req.headers.authorization, req.headers['x-firebase-appcheck']));
            if (!registered) return json(403,{success:false,code:'PREVIEW_PRODUCTION_ACCOUNT_REQUIRED'});
            if (includeUserData !== 'true') return json(200,{success:true,registered:true,consentVersions});
            if (req.aborted || res.destroyed) return;
            if (!await repository.registrationStatus(uid)) await previewInventoryDatabase.ensureUser(uid);
          }
          if(includeUserData==='true'){
            let data;
            try { data=await timed('inventory_read',()=>initialView==='inventory-v1'?repository.loginView(uid,inventoryLocale,{timing:timed,onTiming}):repository.bootstrap(uid,{timing:timed,onTiming})); }
            catch(error){
              if(error.message!=='REGISTRATION_REQUIRED' || error.status!==403)throw error;
              return json(200,{success:true,registered:false,consentVersions});
            }
            if(initialView==='inventory-v1'){
              const account=await readAccount(uid,{registered:true,compact:true,timing:timed,onTiming});
              if(req.aborted||res.destroyed)return;
              for (const name of ['identity_keys','identity_lookup_new','identity_lookup_reused']) {
                const ms = identityDetails[name];
                if (Number.isFinite(ms) && ms >= 0) phases[name] = ms;
              }
              return await catalogJson({success:true,registered:true,consentVersions,initialView:{success:true,practiceOnboarding:true,...data,...account,...await projectedArtworkAssets(data.catalog)}});
            }
            const catalogTask=includeInventoryCatalog==='true' ? timed('login_catalog',async()=>{
              const ids=[...new Set(data.items.map(item=>item.cid).filter(Boolean).map(String))].slice(0,100),groups=[];
              for(let offset=0;offset<ids.length;offset+=25)groups.push({index:groups.length,cids:ids.slice(offset,offset+25)});
              const value=groups.length ? await artworkBatches(await repository.inventoryCardBatches({locale:inventoryLocale,groups,wireFormat:'shared-rarities-v1'},
                {cancelled:()=>req.aborted||res.destroyed,timing:timed})) : {wireVersion:1,groups:[]};
              return inventoryEncoding==='rows-v1' ? {version:1,locale:inventoryLocale,wireVersion:1,rows:encodeCatalogRows(value.groups)} : {version:1,locale:inventoryLocale,...value};
            }) : Promise.resolve(undefined);
            const [account,inventoryCatalog]=await Promise.all([readAccount(uid,{registered:true,timing:timed,onTiming}),catalogTask]);
            if(req.aborted||res.destroyed)return;
            return await catalogJson({success:true,registered:true,consentVersions,initialData:{success:true,practiceOnboarding:true,...data,...account,...(inventoryCatalog?{inventoryCatalog}: {})}});
          }
          const registered = await repository.registrationStatus(uid);
          return json(200, { success: true, registered, consentVersions });
        }
        if (req.method === 'POST') {
          if (previewFirebase) return json(403,{success:false,code:'PREVIEW_PRODUCTION_ACCOUNT_REQUIRED'});
          const body = await readBody(req);
          if (body.agreements?.terms !== true || body.agreements?.privacy !== true) {
            return json(400, { success: false, code: 'INVALID_COMMAND' });
          }
          if (body.consentVersions?.terms !== consentVersions.terms || body.consentVersions?.privacy !== consentVersions.privacy) {
            return json(409, { success: false, code: 'CONSENT_VERSION_CHANGED' });
          }
          await repository.completeRegistration(uid, consentVersions);
          return json(200, { success: true, registered: true });
        }
      }
      if (req.method === 'GET' && importStatusPaths.has(endpoint)) {
        const status = await repository.importStatus(uid, url.searchParams.get('importRequestId'), url.searchParams.get('importFingerprint'));
        if (status.result) status.result=importResultView(status.result);
        return json(200, { success: true, ...status });
      }
      if (req.method === 'GET' && endpoint === '/api/v2/checkSheet') {
        const id = url.searchParams.get('targetId');
        if (!validSheetId(id)) return json(400,{success:false,code:'INVALID_IMPORT',message:'올바른 시트 ID가 필요합니다.'});
        try {
          const preview = await readSheet(id);
          return json(200,{status:'OK',sheetName:'MyCard',rowCount:preview.data.length,totalQty:preview.totalQty,
            skippedZeroCount:preview.skippedZeroCount,legacyQuantity:preview.legacyQuantity,fingerprint:preview.fingerprint});
        } catch (error) {
          if (error.code === 'INVALID_IMPORT') return json(200,{status:'INVALID_DATA',message:error.message});
          if (error.code === 'PUBLIC_SHEET_NO_ACCESS') return json(200,{status:'NO_ACCESS'});
          throw error;
        }
      }
      if (req.method === 'POST' && endpoint === '/api/v2/clearUserData') {
        const body = await readBody(req);
        if (Object.keys(body).some(key=>key!=='requestId')) return json(400,{success:false,code:'INVALID_COMMAND'});
        return json(200,{success:true,...await repository.clearInventory(uid,body.requestId)});
      }
      if (req.method === 'POST' && importStatusPaths.has(endpoint)) {
        const source = endpoint.endsWith('Data') ? 'file' : 'sheet';
        const maxBytes = source === 'file' ? MAX_IMPORT_BYTES : 16384;
        const requestId = url.searchParams.get('importRequestId');
        const identity = importIdentity(uid,requestId,url.searchParams.get('importFingerprint'));
        const generation = url.searchParams.get('importGeneration');
        if (!/^(0|[1-9]\d{0,18})$/.test(generation ?? '') || BigInt(generation)>9223372036854775807n) {
          return json(400,{success:false,code:'IMPORT_REQUEST_INVALID'});
        }
        validateBodyHeaders(req,maxBytes);
        const prior = await repository.reserveImport(uid,identity,generation);
        const body = await readBody(req,maxBytes);
        if (body.importRequestId!==requestId || digestImport(source,body)!==identity.fingerprint) {
          return json(409,{success:false,code:'IMPORT_REQUEST_CONFLICT'});
        }
        const { result, applied } = prior ? {result:prior,applied:false}
          : await repository.importInventory(uid,source,body,identity,generation,readSheet);
        const view=url.searchParams.get('inventoryView');
        return json(200,importResultView(result,{delta:view==='delta'||view==='delta-v2',fullDelta:view==='delta-v2',applied}));
      }
      if(req.method==='POST'&&endpoint==='/api/v2/preferences')return json(200,{success:true,preferences:await repository.preferences(uid,await readBody(req))});
      if(req.method==='POST'&&endpoint==='/api/v2/profile'){const body=await readBody(req);if(Object.keys(body).some(k=>k!=='nickname'))return json(400,{success:false,code:'INVALID_COMMAND'});return json(200,{success:true,profile:await repository.nickname(uid,body.nickname)});}
      if (req.method === 'GET' && endpoint === '/api/v2/bootstrap') {
        const data = await repository.bootstrap(uid).catch(error => {
          // 시험 인스턴스가 바뀌면 이전 샘플 세션을 새 샘플로 갱신한다.
          if (previewInventoryDatabase && error.message === 'REGISTRATION_REQUIRED') {
            throw Object.assign(Error('UNAUTHORIZED'), { status: 401 });
          }
          throw error;
        });
        return await catalogJson({success:true,practiceOnboarding:true,...data,...await readAccount(uid,{registered:true})});
      }
      if (req.method==='POST' && endpoint==='/api/v2/inventory/add-batch') {
        return json(200,{success:true,...await repository.addBatch(uid,await readBody(req,256*1024))});
      }
      if (req.method === 'POST' && endpoint === '/api/v2/locations') {
        const generation=await repository.inventoryGeneration(uid);
        const body=await readBody(req); if(Object.keys(body).some(k=>k!=='name' && k!=='isDeck'))return json(400,{success:false,code:'INVALID_COMMAND'});
        return json(201,{success:true,location:await repository.addLocation(uid,body.name,generation,body.isDeck)});
      }
      if (req.method === 'POST' && endpoint === '/api/v2/locations/delete') {
        return json(200,{success:true,...await repository.deleteLocation(uid,await readBody(req))});
      }
      if (req.method === 'POST' && locationEdit) {
        return json(200,{success:true,...await repository.editLocation(uid,locationEdit[1],await readBody(req))});
      }
      if (req.method === 'POST' && endpoint === '/api/v2/inventory/commands') {
        const generation=await repository.inventoryGeneration(uid);
        return json(200,{success:true,...await repository.command(uid,await readBody(req),generation)});
      }
      return json(405,{success:false,code:'METHOD_NOT_ALLOWED'});
    } catch (error) {
      if(req.aborted || res.destroyed)return;
      if(res.headersSent)return res.destroy();
      if (error.code === 'INVALID_IMPORT') return json(400,{success:false,code:error.code,message:error.message});
      if (error.code === 'PUBLIC_SHEET_NO_ACCESS') return json(403,{success:false,code:error.code,message:'공개·링크 공유 및 다운로드 허용 설정을 확인해 주세요.'});
      if (error.code === 'PUBLIC_SHEET_UNAVAILABLE') return json(503,{success:false,code:error.code,message:'시트를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.'});
      const quantity = error.code === '23514';
      const status = errors.has(error.message) || error.message === 'INVALID_COMMAND' ? error.status || 400 : quantity ? 409 : 503;
      return json(status,{success:false,code:quantity?'QUANTITY_LIMIT':errors.has(error.message)?error.message:'SERVICE_UNAVAILABLE',
        message:importMessages[error.message]});
    }
  });
  server.headersTimeout=15000; server.requestTimeout=20000;
  return { server, database, close: async()=>{ await new Promise(resolve=>server.close(resolve)); await database.close(); } };
}

async function verifyMembershipWriter(writer) {
  const {rows:[role]}=await writer.pool.query(`select rolsuper,rolbypassrls,
    pg_has_role(current_user,'synapse_membership_writer','usage') as writer,
    has_table_privilege(current_user,'app.inventory_items','SELECT,INSERT,UPDATE,DELETE') as inventory
    from pg_roles where rolname=current_user`);
  if(!role?.writer || role.rolsuper || role.rolbypassrls || role.inventory)throw Error('멤버십 DB 계정 권한을 확인해 주세요.');
}

// 기동 시 한 번만 실행한다. 다른 작업이 실패해도 진행 중인 연결과 검증이 끝난 뒤 정리한다.
async function prepareStartup({database,writer,packPreviewDatabase,previewInventoryDatabase,loadArtwork,prepareAuth,prepareCredential,preparePublicKeys}, phases) {
  async function run(name, work) {
    const start = performance.now();
    const phase = {startMs:Math.round(start)};
    phases[name] = phase;
    try {
      return await work();
    } catch (error) {
      phase.failed = true;
      throw error;
    } finally {
      phase.durationMs = Math.round(performance.now()-start);
    }
  }
  // Storage 모듈의 동기 로딩 전에 DB 연결부터 시작한다.
  const checks = [run('catalog', () => database.ready())];
  if (writer) checks.push(run('membership', () => verifyMembershipWriter(writer)));
  if (packPreviewDatabase) checks.push(run('packs', () => packPreviewDatabase.ready()));
  if (previewInventoryDatabase) checks.push(run('inventory', () => previewInventoryDatabase.ready()));
  const artwork=run('artwork',loadArtwork);
  if(prepareAuth)checks.push(run('auth',prepareAuth));
  // 선택적 준비가 느리거나 실패해도 기동을 막지 않는다. 요청 시 SDK의 정상 인증 절차를 거친다.
  if (prepareCredential) void run('authCredential',prepareCredential).catch(()=>{});
  if (preparePublicKeys) void run('authPublicKeys',preparePublicKeys).catch(()=>{});
  const results = await Promise.allSettled([artwork,...checks]);
  const failure = results.find(result => result.status === 'rejected');
  if (failure) throw failure.reason;
  return results[0].value;
}

async function start() {
  const phases = {modules:{startMs:Math.round(moduleStart),durationMs:Math.round(performance.now()-moduleStart)}};
  const report = success => process.stdout.write(JSON.stringify({
    event:'api_startup_timing', success, totalMs:Math.round(performance.now()), phases,
  })+'\n');
  let database, writer, packPreviewDatabase, previewInventoryDatabase, app;
  async function close() {
    // 진행 중인 요청을 먼저 마친 뒤 보조 연결을 닫는다.
    try {
      if (app) await app.close();
      else await database?.close();
    } finally {
      await Promise.allSettled([writer?.close(), packPreviewDatabase?.close(), previewInventoryDatabase?.close()]);
    }
  }
  try {
    const config=configuration();
    const readArtworkObject=createArtworkObjectReader(config);
    database=createCatalogDatabase(config);
    writer=config.membershipDatabaseUrl ? createDatabase(config.membershipDatabaseUrl,2,undefined,{prepareMembership:true}) : null;
    packPreviewDatabase=createPackPreviewDatabase(config.environment,process.env.TRANSITION_PACK_PREVIEW_DB);
    previewInventoryDatabase=createPreviewInventoryDatabase(config,process.env.TRANSITION_PREVIEW_INVENTORY_DB);
    const authentication=createAuthentication(config);
    const artworkAssets=await prepareStartup({
      prepareAuth:config.mode==='firebase'?authentication.prepare:undefined,
      prepareCredential:config.mode==='firebase' && config.environment==='production'
        ? authentication.prepareCredential : undefined,
      preparePublicKeys:config.mode==='firebase' && config.environment==='production'
        ? authentication.preparePublicKeys : undefined,
      database, writer, packPreviewDatabase, previewInventoryDatabase,
      loadArtwork:()=>loadArtworkAssets(config,async object=>{
        const start=performance.now();
        try { return await readArtworkObject(object); }
        finally { phases.artworkRead={startMs:Math.round(start),durationMs:Math.round(performance.now()-start)}; }
      }),
    }, phases);
    if (config.artworkReviewEnabled) {
      await database.pool.query('select key,source_id,sha256,overframe from artwork.published limit 0');
    }
    const startServer=performance.now();
    const membershipWriter=writer ? {database:writer,providers:createMembershipProviders({database:writer,discord:config.discord})} : undefined;
    app=createServer({config,database,authentication,membershipWriter,packPreviewDatabase,previewInventoryDatabase,artworkAssets,readArtworkObject});
    app.server.listen(config.port,'0.0.0.0');
    await once(app.server,'listening');
    phases.listen={startMs:Math.round(startServer),durationMs:Math.round(performance.now()-startServer)};
    for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>close().then(()=>process.exit(0)));
    process.stdout.write('전환 API 준비 완료\n');
    report(true);
  } catch {
    report(false);
    process.stderr.write('전환 API 설정, 일러스트 매니페스트, DB 연결 및 권한을 확인해 주세요.\n');
    process.exitCode=1;
    await close();
  }
}
if (require.main === module) void start();
module.exports={createServer,prepareStartup};
