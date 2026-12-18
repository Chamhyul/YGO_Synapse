'use strict';

const path = require('node:path');
const { readJSON, put } = require('./sources.cjs');

// 5005 카드 상세와 동일한 공개 조회만 사용한다. 관리자·사용자·DB 인증은 전달하지 않는다.
const api = 'https://firebase-login---ygo-supabase-transition-e4pt3uwcya-du.a.run.app/api/v2/';
const cidPattern = /^[1-9]\d{0,9}$/;
const idPattern = /^[1-9]\d{0,17}$/;
const locales = new Set(['ko','ja','en','ae','cn','de','es','fr','it','pt']);
const invalid = () => Error('INVALID_PUBLIC_CATALOG');

function sourcesFor(card, cid) {
  if (String(card?.cid)!==cid || !Array.isArray(card.artworks) || !Array.isArray(card.variants)) throw invalid();
  const active = new Set(card.variants.map(v=>String(v.artworkSourceId)));
  const keys = new Set(), sources = {};
  for (const group of card.artworks) {
    if (!Array.isArray(group.sources)) throw invalid();
    for (const s of group.sources) {
      const id = String(s.id), key = [cid,s.locale,s.ciid].join(':');
      if (!idPattern.test(id) || String(s.cid)!==cid || !locales.has(s.locale) ||
          !Number.isSafeInteger(s.ciid) || s.ciid<1 || keys.has(key) || sources[id] ||
          typeof s.released!=='boolean' || s.released!==active.has(id)) throw invalid();
      keys.add(key);
      const row = {cid,key,locale:s.locale,officialCiid:s.ciid,active:s.released,artworkId:s.groupId ?? null};
      if (s.imageCiid!=null && ['base','jp'].includes(s.imageVariant)) {
        if (!Number.isSafeInteger(s.imageCiid) || s.imageCiid<1) throw invalid();
        row.legacyObject='private/illustrations/'+cid+'_'+s.imageCiid+(s.imageVariant==='jp'?'_jp':'')+'.webp';
      }
      if (typeof card.name==='string') row.name=card.name;
      sources[id]=row;
    }
  }
  if ([...active].some(id=>!sources[id])) throw invalid();
  return sources;
}

async function discover({baseline, directory, request, limit, pages=40, now=Date.now()}) {
  const filename=path.join(directory,'discovery.json');
  const base=new Map();
  let highest=0;
  for (const [id,row] of Object.entries(baseline.sources)) {
    const cid=String(row.cid);
    if (!base.has(cid)) base.set(cid,[]);
    base.get(cid).push(id);
    highest=Math.max(highest,Number(cid));
  }
  const state=await readJSON(filename,null) || {
    version:1, high:highest, cursor:0, revisions:{}, pending:{}, updates:{}, audit:0,
  };
  if (state.version!==1 || ![state.high,state.cursor,state.audit].every(n=>Number.isSafeInteger(n) && n>=0))
    throw invalid();
  const seen=new Set();
  async function fetchJSON(route) {
    const bytes=await request(api+route);
    let data;
    try { data=JSON.parse(bytes); } catch { throw invalid(); }
    if (data?.success!==true) throw invalid();
    return data;
  }
  async function scan(after) {
    const data=await fetchJSON('search?locale=ko&limit=100&after='+after);
    if (!Array.isArray(data.cards) || data.cards.length>100 || (!after && !data.cards.length)) throw invalid();
    let last=Number(after);
    for (const row of data.cards) {
      const cid=String(row.cid), revision=String(row.revision);
      if (!cidPattern.test(cid) || Number(cid)<=last || !/^\d+$/.test(revision)) throw invalid();
      seen.add(cid);
      last=Number(cid);
      const prior=state.revisions[cid];
      if (prior!==revision && (!base.has(cid) || prior!=null)) {
        state.pending[cid]={revision, reason:base.has(cid)||prior!=null?'change':'new',
          since:state.pending[cid]?.since ?? now};
      }
      state.revisions[cid]=revision;
    }
    if (data.next!==null && (!data.cards.length || String(data.next)!==String(last))) throw invalid();
    return {last,next:data.next===null?0:last};
  }
  // 큰 CID를 매 회차 먼저 읽고, 중간 번호 신규 발급과 기존 카드의 개정도 순환 조회한다.
  state.high=(await scan(Math.max(highest,state.high))).last;
  for (let i=0;i<pages;i++) {
    state.cursor=(await scan(state.cursor)).next;
    if (!state.cursor) { state.lastSweepAt=now; break; }
  }
  const order=Object.keys(state.pending);
  if (order.some(cid=>!cidPattern.test(cid))) throw invalid();
  order.sort((a,b)=>state.pending[a].since-state.pending[b].since || Number(b)-Number(a));
  const work=order.slice(0,limit);
  // 최초 관측 이전의 변경이나 개정 번호가 유지된 수록 변경도 조금씩 재확인한다.
  const audit=[...new Set([...base.keys(),...Object.keys(state.revisions)])].sort((a,b)=>Number(b)-Number(a));
  if (audit.some(cid=>!cidPattern.test(cid))) throw invalid();
  for (let i=0;i<audit.length && work.length<limit;i++) {
    const cid=audit[state.audit%audit.length];
    state.audit=(state.audit+1)%audit.length;
    if (!state.pending[cid]) work.push(cid);
  }
  let failures=0, firstError, details=0;
  for (const cid of work) {
    details++;
    try {
      const {card}=await fetchJSON('cards/'+cid+'?locale=ko');
      const sources=sourcesFor(card,cid);
      if (base.has(cid) && !Object.keys(sources).length) throw invalid();
      for (const id of Object.keys(sources)) {
        if (baseline.sources[id] && String(baseline.sources[id].cid)!==cid) throw invalid();
      }
      const old=base.get(cid) || [];
      const different=old.length!==Object.keys(sources).length || old.some(id=>{
        const a=baseline.sources[id], b=sources[id];
        return !b || a.key!==b.key || a.active!==b.active || a.legacyObject!==b.legacyObject ||
          String(a.artworkId??'')!==String(b.artworkId??'');
      });
      if (different) state.updates[cid]=sources;
      else delete state.updates[cid];
      delete state.pending[cid];
    } catch (error) {
      failures++;
      firstError ||= /^(HTTP_\d+|RATE_LIMIT|NETWORK_ERROR|INVALID_PUBLIC_CATALOG)$/.test(error.message)
        ? error.message : 'CARD_UNAVAILABLE';
      state.pending[cid]={since:now+1,reason:'retry',revision:state.revisions[cid]};
      if (['RATE_LIMIT','HTTP_429','NETWORK_ERROR'].includes(error.message)) break;
    }
  }
  // 조회하지 않은 카드는 기준 묶음과 마지막으로 검증한 전체 카드 상세를 유지한다.
  const sources={...baseline.sources};
  for (const [cid,rows] of Object.entries(state.updates)) {
    for (const id of base.get(cid)||[]) delete sources[id];
    for (const [id,row] of Object.entries(rows)) {
      if (!idPattern.test(id) || String(row.cid)!==cid || sources[id]) throw invalid();
      sources[id]=row;
    }
  }
  const summary={scanned:seen.size, details, pending:Object.keys(state.pending).length,
    failures, firstError, lastSweepAt:state.lastSweepAt, discovered:Object.keys(state.updates).filter(cid=>!base.has(cid)).length};
  return {catalog:{schemaVersion:1,sources},summary,commit:()=>put(filename,JSON.stringify(state))};
}
module.exports={discover,sourcesFor};
