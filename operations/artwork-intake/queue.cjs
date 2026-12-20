'use strict';

const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { client, providers, refreshIndex, readJSON, put, sha256 } = require('./sources.cjs');

const keyPattern = /^[1-9]\d{0,9}:(ko|ja|en|ae|cn|de|es|fr|it|pt):[1-9]\d*$/;
const sourceKeyPattern = /^-?[1-9]\d{0,9}:(ko|ja|en|ae|cn|de|es|fr|it|pt):-?[1-9]\d{0,9}$/;
const idPattern = /^[1-9]\d{0,17}$/;
const hashPattern = /^[0-9a-f]{64}$/;
const hour = 3600000;
const int32 = value => Number(value) >= -2147483648 && Number(value) <= 2147483647;
const displayKey = row => [row.cid,row.locale,row.displayCiid ?? row.officialCiid].join(':');

function validateSources(snapshot) {
  const rows = snapshot?.sources;
  if (snapshot?.schemaVersion !== 1 || !rows || Array.isArray(rows) || !Object.keys(rows).length)
    throw Error('INVALID_CATALOG');
  const keys = new Set(), displayKeys = new Set(), official = {};
  for (const [id, row] of Object.entries(rows)) {
    if (!idPattern.test(id) || !sourceKeyPattern.test(row?.key) || typeof row.active !== 'boolean' ||
        !int32(row.cid) || !int32(row.officialCiid) ||
        row.key !== [row.cid,row.locale,row.officialCiid].join(':') || keys.has(row.key))
      throw Error('INVALID_SOURCE_IDENTITY');
    keys.add(row.key);
    // 파일 입력도 DB와 동일하게 공식 조회가 가능한 원천만 남긴다.
    if (row.cid < 0 || row.officialCiid < 0) continue;
    const key = displayKey(row);
    if (!keyPattern.test(key) || !int32(row.displayCiid ?? row.officialCiid) || displayKeys.has(key))
      throw Error('INVALID_SOURCE_IDENTITY');
    displayKeys.add(key);
    official[id] = row;
  }
  return official;
}

// 수집기와 같은 공식 소스·활성 판본만 읽는다. 사용자 스키마와 운영 쓰기 권한은 필요 없다.
async function loadDatabase(connectionString, Client = require('pg').Client) {
  if (!connectionString) throw Error('ARTWORK_CATALOG_DATABASE_URL_REQUIRED');
  const db = new Client({connectionString, connectionTimeoutMillis:10000, statement_timeout:60000});
  try {
    await db.connect();
    await db.query('begin read only');
    const {rows} = await db.query(
      'select s.id::text, s.cid::text, s.locale, s.official_ciid, s.display_ciid, s.artwork_id::text, s.image_ciid, s.image_variant, ' +
      'coalesce(ko.name, local_name.name) as name from catalog.artwork_sources s ' +
      "left join catalog.card_localizations ko on ko.cid=s.cid and ko.locale='ko' " +
      'left join catalog.card_localizations local_name on local_name.cid=s.cid and local_name.locale=s.locale ' +
      'where s.cid > 0 and s.official_ciid > 0 and exists (select 1 from catalog.printing_variants v ' +
      'where v.artwork_source_id=s.id and v.is_active)');
    await db.query('rollback');
    const sources = {};
    for (const r of rows) {
      const row = {cid:r.cid, locale:r.locale, officialCiid:r.official_ciid, artworkId:r.artwork_id,
        key:[r.cid,r.locale,r.official_ciid].join(':'), active:true};
      if (r.display_ciid != null && r.display_ciid !== r.official_ciid) row.displayCiid = r.display_ciid;
      if (r.image_ciid != null && ['base','jp'].includes(r.image_variant))
        row.legacyObject = 'private/illustrations/' + r.cid + '_' + r.image_ciid + (r.image_variant === 'jp' ? '_jp' : '') + '.webp';
      if (r.name) row.name = r.name;
      sources[r.id] = row;
    }
    return {schemaVersion:1, sources};
  } finally { await db.end(); }
}

async function checkFiles(release, manifest) {
  const failed = new Set(), checked = new Set();
  for (const [key, row] of Object.entries(manifest.index)) {
    const object = 'private/illustrations/v2/' + key.split(':')[0] + '/' + row.sha256 + '.webp';
    if (!keyPattern.test(key) || !hashPattern.test(row.sha256) || row.object !== object)
      throw Error('INVALID_RELEASE_OBJECT');
    if (checked.has(object)) continue;
    checked.add(object);
    try {
      if (sha256(await readFile(path.join(release,object))) !== row.sha256) failed.add(object);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      failed.add(object);
    }
  }
  return failed;
}

function reconcile({catalog, baseline, manifest, previous, failed, now}) {
  const current = validateSources(catalog), before = validateSources(baseline);
  if (manifest?.schemaVersion !== 1 || !manifest.index || !Object.keys(manifest.index).length)
    throw Error('INVALID_RELEASE');
  if (previous && (previous.version !== 1 || !previous.jobs)) throw Error('INVALID_QUEUE');
  const priorKeys = new Set(Object.values(before).map(row => row.key));
  // 대기열에서 빠지는 기존 연결과 다른 CIID도 발매 지역 집계에 포함한다.
  const singleLocale = new Map();
  for (const row of Object.values(current)) {
    if (!row.active) continue;
    const cid = String(row.cid);
    if (!singleLocale.has(cid)) singleLocale.set(cid,row.locale);
    else if (singleLocale.get(cid)!==row.locale) singleLocale.set(cid,null);
  }
  const jobs = {};
  const counts = {active:0, protected:0, new:0, missing:0, changed:0};
  for (const [id, row] of Object.entries(current)) {
    if (!row.active) continue;
    counts.active++;
    const key = row.key, old = before[id];
    // 검수 이력과 공식 이미지 조회는 원천 키를 유지한다. 구판에 재사용된 번호는
    // 소스 ID가 일치할 때만 이전 배포·관리자 확정분으로 인정한다.
    const original = manifest.index[key];
    const priorAsset = String(original?.sourceId) === id ? original : undefined;
    const assigned = priorAsset?.provider === 'user-supplied' ? priorAsset :
      manifest.index[displayKey(row)] ?? priorAsset;
    if (assigned && (!hashPattern.test(assigned.sha256) || (assigned.sourceId != null && !idPattern.test(assigned.sourceId))))
      throw Error('INVALID_RELEASE_ENTRY');
    const drift = (assigned?.sourceId != null && String(assigned.sourceId) !== id) ||
      (old && (old.key !== key || String(old.artworkId ?? '') !== String(row.artworkId ?? '') ||
        old.legacyObject !== row.legacyObject)) || (!old && priorKeys.has(key));
    let reason;
    if (drift) reason = 'changed';
    else if (!assigned) reason = priorKeys.has(key) ? 'missing' : 'new';
    else if (failed?.has(assigned.object) || (!failed && previous?.jobs[key]?.reason === 'missing' &&
        previous.jobs[key].existingHash === assigned.sha256)) reason = 'missing';
    else { counts.protected++; continue; }
    counts[reason]++;
    const fingerprint = sha256(JSON.stringify([id,key,reason,row.artworkId,row.legacyObject,assigned?.sha256]));
    const prior = previous?.jobs[key];
    jobs[key] = prior?.fingerprint === fingerprint ? prior : {
      key, cid:String(row.cid), locale:row.locale, ciid:Number(row.officialCiid), sourceId:id,
      reason, fingerprint, existingHash:assigned?.sha256 ?? null, createdAt:now,
      state:'pending', attempts:0, nextAttemptAt:now, candidates:[], errors:[],
    };
    const singleRegion = singleLocale.get(String(row.cid)) === row.locale;
    if ((jobs[key].singleRegion === true) !== singleRegion) delete jobs[key].match;
    jobs[key].singleRegion = singleRegion;
    if (row.displayCiid != null) jobs[key].displayCiid = Number(row.displayCiid);
    else delete jobs[key].displayCiid;
    if (typeof row.name==='string' && row.name.trim()) jobs[key].name = row.name.trim();
  }
  if (!counts.active) throw Error('EMPTY_ACTIVE_CATALOG');
  // 전체 스냅샷의 활성 항목만 실행한다. 해결되거나 비활성화된 항목의 원본은 지우지 않는다.
  return {version:1, updatedAt:now, counts, jobs};
}

async function validCandidate(directory, candidate) {
  if (!hashPattern.test(candidate.sha256) ||
      !['jpg','png','webp'].some(ext => candidate.object === 'originals/' + candidate.sha256 + '.' + ext)) return false;
  try { return sha256(await readFile(path.join(directory,candidate.object))) === candidate.sha256; }
  catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function collect({queue, directory, seed, limit, now, request, save, refresh = refreshIndex, reserveComparisons=false}) {
  const groups = new Map(), valid = new Map();
  for (const job of Object.values(queue.jobs)) {
    if (!groups.has(job.cid)) groups.set(job.cid, []);
    groups.get(job.cid).push(job);
    const kept = [];
    for (const candidate of job.candidates) {
      if (!valid.has(candidate.object)) valid.set(candidate.object, await validCandidate(directory, candidate));
      if (valid.get(candidate.object)) kept.push(candidate);
    }
    if (kept.length !== job.candidates.length) {
      delete job.match;
      job.candidates = kept;
      job.nextAttemptAt = now;
      job.state = 'pending';
    }
  }
  if (!groups.size) return {processed:0};
  let hd, index;
  try {
    hd = await refresh({directory,request,seed,now});
    index = hd.summary;
  } catch (error) {
    if (error.code && typeof error.code === 'string' && error.code.startsWith('E')) throw error;
    index = {error:/^HTTP_\d+$/.test(error.message) ? error.message : 'INDEX_UNAVAILABLE'};
  }
  const fetchCandidates = providers({directory,request,hd});
  const work = [];
  for (const [cid, jobs] of groups) {
    const signature = hd && sha256(JSON.stringify(hd.byCid.get(cid) || []));
    const changed = signature && jobs.some(job => job.hdSignature !== signature);
    const due = Math.min(...jobs.map(job => job.nextAttemptAt ?? Infinity));
    if (changed || due <= now) work.push({cid,jobs,signature,due:Math.min(due,now)});
  }
  work.sort((a,b) => a.due - b.due || Number(a.cid) - Number(b.cid));
  // 원본이 있는데 판정이 없는 CID부터 비교한다. 매번 같은 양을 신규 수집하면 밀린 비교가 줄지 않는다.
  const reserved=reserveComparisons ? [...groups.values()].filter(jobs=>
    jobs.some(job=>job.candidates.length && !job.match)).length : 0;
  let processed = 0;
  for (const {cid,jobs,signature} of work.slice(0,Math.max(0,limit-reserved))) {
    const prior = new Map(jobs.flatMap(job => job.candidates).map(p => [p.url,p]));
    if (hd) {
      const current = hd.byCid.get(cid) || [];
      for (const [url, item] of prior) {
        if (item.provider === 'hd-arts' && !current.some(p => p.id === item.id && p.oid === item.oid)) prior.delete(url);
      }
    }
    const {candidates,errors} = await fetchCandidates(cid,[...prior.values()]);
    // 같은 파일은 한 번만 보관하고, HD 원본이 나중에 올라와도 기존 보조 후보는 남긴다.
    for (const item of candidates) prior.set(item.url,item);
    const ready = candidates.some(p => p.provider === 'hd-arts') && !errors.length;
    for (const job of jobs) {
      if (JSON.stringify(job.candidates)!==JSON.stringify([...prior.values()]) ||
          JSON.stringify(job.errors)!==JSON.stringify(errors)) delete job.match;
      job.attempts++;
      job.lastAttemptAt = now;
      job.candidates = [...prior.values()];
      job.errors = errors;
      job.state = prior.size ? 'candidates' : 'retry';
      if (signature) job.hdSignature = signature;
      job.nextAttemptAt = ready ? null : now + hour * Math.min(24, 2 ** Math.min(5,job.attempts - 1));
    }
    processed++;
    await save();
  }
  return {index, processed, remaining:work.length - processed};
}

async function run({directory, release, catalog, database, public:publicApi, seed, mode, verify = false,
  limit = 30, now = Date.now(), request = client(), reserveComparisons=false}) {
  if (!['index','plan','sync'].includes(mode) || !Number.isSafeInteger(limit) || limit < 1)
    throw Error('INVALID_OPTIONS');
  if (mode === 'index') return (await refreshIndex({directory,request,seed,now})).summary;
  const file = path.join(directory,'queue.json');
  const baseline = await readJSON(path.join(release,'source-map.json'));
  const manifest = await readJSON(path.join(release,'manifest.json'));
  const discovery = publicApi ? await require('./public-catalog.cjs').discover({baseline,directory,request,limit,now}) : null;
  const snapshot = discovery?.catalog ?? (database ? await loadDatabase(process.env.ARTWORK_CATALOG_DATABASE_URL) : await readJSON(catalog));
  const failed = verify ? await checkFiles(release,manifest) : null;
  const queue = reconcile({catalog:snapshot,baseline,manifest,previous:await readJSON(file,null),failed,now});
  const save = () => put(file,JSON.stringify(queue));
  await discovery?.commit();
  await save();
  const result = mode === 'sync' ? await collect({queue,directory,seed,limit,now,request,save,reserveComparisons}) : {};
  if (mode === 'sync') await save();
  const jobs = Object.values(queue.jobs);
  const errors = {};
  for (const job of jobs) {
    for (const {provider,code} of job.errors) {
      if (!['hd-arts','master-duel','yugipedia'].includes(provider)) continue;
      const key=provider+'/'+(/^(HTTP_\d+|RATE_LIMIT|SOURCE_UNAVAILABLE|FILE_TOO_LARGE|GIT_OBJECT_MISMATCH|INDEX_UNAVAILABLE|INVALID_IMAGE)$/.test(code)?code:'UNKNOWN');
      errors[key]=(errors[key]||0)+1;
    }
  }
  return { ...queue.counts, ...result, discovery:discovery?.summary, jobs:jobs.length,
    sourceErrors:errors,
    states:Object.fromEntries(['pending','candidates','retry'].map(s => [s,jobs.filter(job => job.state === s).length])),
    retryScheduled:jobs.filter(j => j.attempts && j.nextAttemptAt != null).length };
}

module.exports = { reconcile, collect, run, loadDatabase };
