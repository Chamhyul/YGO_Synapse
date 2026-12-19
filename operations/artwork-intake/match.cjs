'use strict';

const path = require('node:path');
const { mkdir, readFile } = require('node:fs/promises');
const { client, put, readJSON, sha256 } = require('./sources.cjs');
const { gray, score, choose } = require('./shape.cjs');
const { comparePrints, relaxedDetail, singleRegionDetail, regionalDecision,
  sharedRelease, sameArtwork, supportsReuse } = require('./regions.cjs');
const { officialReference, officialImage } = require('./official.cjs');

const version = 3;
const keyPattern = /^[1-9]\d{0,9}:(ja|ko|cn|ae|en|de|fr|it|es|pt):[1-9]\d*$/;
const hashPattern = /^[0-9a-f]{64}$/;
const digest = value => sha256(JSON.stringify(value));

function referenceUrls({cid,locale,ciid,key}) {
  if (!keyPattern.test(key) || [cid,locale,ciid].join(':') !== key) throw Error('INVALID_SOURCE_IDENTITY');
  const region = locale === 'ja' ? 'jp' : locale;
  const suffix = [Math.floor(cid/10000), Math.floor(cid/100)%100, cid%100].join('/') + '_' + ciid + '.png';
  return (['ja','en'].includes(locale) ? ['n','db'] : ['db']).map(kind => ({
    url:'https://artworks-' + region + '-' + kind + '.ygoresources.com/' + suffix,
    watermark:kind === 'db',
  }));
}

async function reference(job, ctx, dbOnly=false) {
  const key = dbOnly ? job.key+':db' : job.key;
  if (ctx.cards.has(key)) return ctx.cards.get(key);
  const result = await loadCard(job,ctx,dbOnly);
  ctx.cards.set(key,result);
  if (result?.info.watermark) ctx.cards.set(job.key+':db',result);
  return result;
}

async function loadCard(job, ctx, dbOnly) {
  const {directory, request, refresh, now} = ctx;
  const previous = job.match?.reference;
  const urls = [...referenceUrls(job),officialReference(job)].filter(entry=>!dbOnly || entry.watermark);
  const cacheName = hash => path.join(directory,'references',hash+'.png');
  if (!refresh && previous && hashPattern.test(previous.sha256) && previous.key === job.key &&
      urls.some(row=>row.url === previous.url && row.watermark === previous.watermark &&
        row.regionVersion===previous.regionVersion)) {
    try {
      const bytes = await readFile(cacheName(previous.sha256));
      if (sha256(bytes) === previous.sha256) return {card:await gray(bytes,true),info:previous};
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  for (const entry of urls) {
    let bytes,card;
    try {
      bytes = entry.provider==='konami' ? await officialImage(job,ctx) : await request(entry.url);
      card = await gray(bytes,true);
    } catch { continue; }
    const hash = sha256(bytes);
    await mkdir(path.join(directory,'references'),{recursive:true});
    await put(cacheName(hash),bytes);
    return {card,info:{key:job.key,...entry,sha256:hash,width:card.width,height:card.height,checkedAt:now}};
  }
  return null;
}

async function readCandidate(directory,candidate) {
  const {object,sha256:hash} = candidate;
  if (!hashPattern.test(hash) || !['png','jpg','webp'].some(ext=>object==='originals/'+hash+'.'+ext))
    throw Error('INVALID_CANDIDATE_PATH');
  const bytes = await readFile(path.join(directory,object));
  if (sha256(bytes) !== hash) throw Error('ORIGINAL_HASH_MISMATCH');
  return bytes;
}

function inputHash(job,bindings,shared) {
  return digest([version,job.key,job.fingerprint,job.reason,job.singleRegion===true,job.candidates.map(c=>c.sha256).sort(),
    job.errors,bindings.map(b=>[b.key,b.sha256,b.overframe,b.provider]),...(shared?[shared]:[])]);
}

async function verifyShared(job,shared,ctx) {
  const candidate=job.candidates.find(c=>c.sha256===shared.candidate);
  const original=await readCandidate(ctx.directory,candidate);
  const file=path.join(ctx.release,'private/illustrations/v2',job.cid,shared.sha256+'.webp');
  try {
    const bytes=ctx.readRelease ? await ctx.readRelease(job.cid,shared.sha256) : await readFile(file);
    return sha256(bytes)===shared.sha256 && await sameArtwork(original,bytes);
  } catch (e) {
    if (e.code==='ENOENT' || Number(e.code)===404) return false;
    throw e;
  }
}

async function evaluate(job, input, ctx) {
  const base = {version,input,checkedAt:ctx.now,status:'review'};
  const ref = await reference(job,ctx);
  if (!ref) return {...base,status:'waiting',reason:'reference_unavailable',retryAt:ctx.now+3600000};
  base.reference = ref.info;
  const ranked = [], skipped = [];
  for (const candidate of job.candidates) {
    const hash = candidate.sha256;
    if (ranked.some(c=>c.hash===hash)) continue;
    if (!ctx.arts.has(hash)) {
      let art;
      try { art = await gray(await readCandidate(ctx.directory,candidate)); }
      catch (e) {
        if (e.code && e.code !== 'ENOENT') throw e;
        return {...base,reason:'invalid_original',invalidHash:hash,retryAt:ctx.now+3600000};
      }
      ctx.arts.set(hash,art);
    }
    const art = ctx.arts.get(hash);
    if (art.shape === 'unknown') { skipped.push(hash); continue; }
    ranked.push({hash,art,...score(ref.card,art,ref.info.watermark)});
  }
  const result = choose(ranked,ref.info.watermark);
  const scores = ranked.map(({art,tiles,...row})=>row);
  const match = {...base,...result,scores,skipped};
  if (job.reason === 'changed') return {...match,reason:'protected_mapping_changed'};
  const strict=result.reason==='unique_match';
  if (!strict && !(result.reason==='insufficient_detail' && relaxedDetail(ranked[0]))) return match;
  const assigned = ctx.bindings.get(job.cid+':'+job.locale).find(b=>b.key===job.key);
  if (assigned && (assigned.sha256!==job.existingHash || assigned.provider==='user-supplied' ||
      (assigned.overframe && result.shape!=='overframe')))
    return {...match,reason:'protected_mapping_changed'};
  if (skipped.length || job.errors.some(e=>e.provider==='hd-arts' && e.code!=='INDEX_UNAVAILABLE'))
    return {...match,reason:'incomplete_candidates'};
  if (result.shape === 'overframe') return {...match,reason:'compare_ordinary'};
  if (!result.rival) {
    const locale = job.locale==='ja' ? 'en' : 'ja';
    const key = [job.cid,locale,job.ciid].join(':');
    const peer=ctx.jobs.find(j=>j.key===key) || {cid:job.cid,locale,ciid:job.ciid,key};
    const other = await reference(peer,ctx);
    if (other) {
      const art = ranked[0].art;
      const mask = ref.info.watermark || other.info.watermark;
      // 발매판끼리는 같은 형식으로 대조하고, 원본 비교용 Neuron 자료는 유지한다.
      const paired=ref.info.watermark && !other.info.watermark && result.shape==='ordinary'
        ? await reference(peer,ctx,true) : other;
      const pair=paired && result.shape==='ordinary' ? comparePrints(ref,paired) : {kind:'incomparable'};
      const own=mask===ref.info.watermark ? ranked[0] : score(ref.card,art,mask);
      const {reason,guard}=regionalDecision(own,score(other.card,art,mask),pair,strict);
      match.control = {...guard,reference:other.info,pair,pairedReference:paired!==other?paired?.info:undefined};
      match.reason=reason;
      // 기존 판정을 뒤집는 범위는 세부 근거가 부족했던 일반판에 한정한다.
      const shared=ctx.shared.get(job.key);
      if (reason==='insufficient_detail' && shared && shared.candidate===result.best &&
          !job.errors.length && supportsReuse(own,pair,guard) && await verifyShared(job,shared,ctx)) {
        match.control.sharedRelease=shared;
        match.reason='unique_match';
      }
      if (match.reason!=='unique_match') return match;
    } else {
      match.control = {key,unavailable:true};
      if (!strict) {
        // 타 지역 참조 실패만으로는 단일 지역 발매로 볼 수 없다.
        if (job.singleRegion!==true || ref.info.watermark!==false || !singleRegionDetail(ranked[0])) return match;
        match.reason='unique_match';
        match.control.singleRegion=true;
      }
    }
  }
  return {...match,status:'matched',display:{kind:'original',sha256:result.best}};
}

// OF 원본은 카드 전체 비율이다. 표시용 파일은 동일 지역의 확인된 일반판에서만 고른다.
async function matchOverframe(job, siblings, bindings, ctx) {
  const match = job.match;
  const choices = new Map();
  function add(key,hash,bytes) {
    if (sha256(bytes)!==hash) throw Error('IMAGE_HASH_MISMATCH');
    if (!choices.has(hash)) choices.set(hash,{key,hash,bytes});
  }
  for (const item of bindings) {
    if (item.overframe || item.key===job.key || !hashPattern.test(item.sha256) ||
      siblings.some(other=>other.key===item.key)) continue;
    const file = path.join(ctx.release,'private/illustrations/v2',job.cid,item.sha256+'.webp');
    try { add(item.key,item.sha256,ctx.readRelease
      ? await ctx.readRelease(job.cid,item.sha256) : await readFile(file)); }
    catch (e) {
      if (e.code==='ENOENT' || e.message==='IMAGE_HASH_MISMATCH') {
        match.reason='ordinary_unavailable';
        return;
      }
      throw e;
    }
  }
  for (const other of siblings) {
    if (other.match?.status!=='matched' || other.match.display.kind!=='original') continue;
    const candidate = other.candidates.find(c=>c.sha256===other.match.best);
    add(other.key,candidate.sha256,await readCandidate(ctx.directory,candidate));
  }
  if (!choices.size) { match.reason='no_ordinary'; return; }
  const original = await readCandidate(ctx.directory,job.candidates.find(c=>c.sha256===match.best));
  const { compareOverframe } = require('../wifi-preview/match-overframes.cjs');
  const ordinary = [...choices.values()];
  const results = await compareOverframe(original,ordinary.map(p=>p.bytes));
  match.ordinary = results.map((metrics,i)=>({key:ordinary[i].key,sha256:ordinary[i].hash,...metrics}));
  const strong = match.ordinary.filter(r=>r.inliers>=20 && r.inliers/r.total>=.3 && r.tiles>=4 && r.median>=.85);
  if (strong.length!==1) {
    match.reason=strong.length ? 'ambiguous_ordinary' : 'dedicated_possible';
    return;
  }
  const [best] = strong;
  match.reason='shared_ordinary';
  match.status='matched';
  match.display={kind:'ordinary',key:best.key,sha256:best.sha256};
}

function annotateRegions(jobs) {
  for (const job of jobs) {
    const m = job.match;
    if (!m) continue;
    delete m.regionsCompared;
    if (m.status !== 'matched' || m.display.kind !== 'original') continue;
    const peers = jobs.filter(p=>p.locale!==job.locale && p.ciid===job.ciid &&
      p.match?.status==='matched' && p.match.display.kind==='original');
    if (!peers.length) continue;
    m.regionsCompared = peers.map(p=>{
      const other = m.scores.find(s=>s.hash===p.match.best);
      const relation = m.best === p.match.best ? 'same_file' :
        !other ? 'unverified' : other.corr>=.75 ? 'regional_variant' : 'different_composition';
      return {key:p.key,relation};
    });
  }
}

async function matchQueue({directory,release,readRelease,request=client(),limit=30,refresh=false,now=Date.now()}) {
  const file = path.join(directory,'queue.json');
  const queue = await readJSON(file);
  if (queue.version!==1 || !queue.jobs || !Number.isSafeInteger(limit) || limit<1) throw Error('INVALID_QUEUE');
  const groups = new Map(), bindings = new Map(), shared = new Map();
  for (const [key,job] of Object.entries(queue.jobs)) {
    if (job.key!==key) throw Error('INVALID_QUEUE_KEY');
    referenceUrls(job);
    if (!groups.has(job.cid)) groups.set(job.cid,[]);
    groups.get(job.cid).push(job);
    bindings.set(job.cid+':'+job.locale,[]);
  }
  if (groups.size) {
    const manifest = await readJSON(path.join(release,'manifest.json'));
    for (const job of Object.values(queue.jobs)) {
      const prior=sharedRelease(job,manifest.index);
      if (prior) shared.set(job.key,prior);
    }
    for (const [key,asset] of Object.entries(manifest.index)) {
      const scope = key.slice(0,key.lastIndexOf(':'));
      if (bindings.has(scope) && keyPattern.test(key)) bindings.get(scope).push({
        key,sha256:asset.sha256,overframe:asset.overframe,provider:asset.provider,
      });
    }
  }
  const local = job=>bindings.get(job.cid+':'+job.locale);
  const work = [];
  let invalidated=false;
  for (const jobs of groups.values()) {
    const signature = digest(jobs.map(j=>inputHash(j,local(j),shared.get(j.key))));
    // 일반판이 바뀌면 이를 참조한 OF 선택도 무효다. 처리 상한 밖에 남은 항목도 대기로 돌린다.
    for (const job of jobs) {
      if (job.match && (!job.candidates.length || job.match.input!==signature)) {
        delete job.match;
        invalidated=true;
      }
    }
    if (jobs.some(j=>j.candidates.length && (refresh || j.match?.input!==signature || j.match.retryAt<=now)))
      work.push({jobs,signature});
  }
  if (invalidated) await put(file,JSON.stringify(queue));
  work.sort((a,b)=>Math.min(...a.jobs.map(j=>j.match?.checkedAt||0))-Math.min(...b.jobs.map(j=>j.match?.checkedAt||0)));
  let processed=0;
  for (const {jobs,signature} of work.slice(0,limit)) {
    const ctx={directory,release,readRelease,request,refresh,now,jobs,bindings,shared,arts:new Map(),cards:new Map(),pages:new Map()};
    for (const job of jobs) {
      if (!job.candidates.length) { delete job.match; continue; }
      job.match=await evaluate(job,signature,ctx);
    }
    for (const job of jobs) {
      if (job.match?.reason==='compare_ordinary')
        await matchOverframe(job,jobs.filter(s=>s.locale===job.locale),local(job),ctx);
    }
    annotateRegions(jobs);
    processed++;
    await put(file,JSON.stringify(queue));
  }
  const counts={matched:0,review:0,waiting:0};
  for (const job of Object.values(queue.jobs)) counts[job.match?.status || 'waiting']++;
  return {processed,remaining:work.length-processed,...counts};
}

module.exports={matchQueue,referenceUrls};
