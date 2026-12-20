'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const {root,base,low,anchor,json,save,bytes,object,convert}=require('./edition-measure.cjs');
const {hash}=require('./consolidate.cjs');
const part=k=>k.split(':');
const lang=k=>part(k)[1];
const size=r=>r.inputWidth*r.inputHeight;
const quality=(a,b)=>size(b)-size(a);
const val=(x,f=0)=>Number.isFinite(x)?x:f;
const same=(p)=>p?.kind==='duplicate'||(p?.score>=.995&&p.min>=.84&&p.peak<=10);
const fit=s=>s&&s.corr>=.96&&s.s>=.90&&s.local>=.82&&s.edge>=.84;
const exact=s=>fit(s)&&s.corr>=.98&&s.lower>=.8&&s.min>=.55;
const aligned=c=>c&&c.corr>=.97&&c.edge>=.94&&c.offset.every(x=>Math.abs(x)<=2);
const strong=c=>aligned(c)&&c.tint<=30&&c.peak<=22&&c.mean<=7;

function classifyPeer(p){
  if(!p)return 0;
  if(p.kind==='duplicate')return 1;
  if(p.kind==='incomparable')return 0;
  return .6*p.score+.14*p.low+.10*p.min+.10*(1-p.peak/160)+.06*(1-p.mean/70);
}

// 우선순위는 실제 발매 도안, 후보 원화 적합도, 기존 그림이다.
// 같은 CIID는 유사도 동점일 때만 사용한다. 구도가 불명확하면 파일을 바꾸지 않는다.
function rank(key,info,refs,index,old){
  const line=info.result[key];
  return refs.map(ref=>{
    const h=index[ref].sha256,p=line.peers[ref],s=line.scores[h];
    const c=info.comparisons[old.sha256]?.[h];
    const score=val(s?.s),visual=h===old.sha256?1:val(c?.corr);
    const value=.65*classifyPeer(p)+.28*score+.07*visual;
    return {ref,h,p,s,c,value:+value.toFixed(6)};
  }).sort((a,b)=>b.value-a.value||Number(part(b.ref)[2]===part(key)[2])-Number(part(a.ref)[2]===part(key)[2])||a.ref.localeCompare(b.ref));
}

function baseChoice(key,info,index,pool,frames){
  const old=index[key],line=info.result[key],why=[];
  const frame=frames[key];
  if(frame){
    const chosen=Object.keys(info.extra).find(h=>info.extra[h].sha256===frame.original);
    const matches=Object.values(frame.values).filter(v=>v.crop.inliers>=30&&v.crop.tiles>=6&&v.crop.median>=.85);
    const score=line.scores[chosen];
    if(chosen&&matches.length&&score?.s>=.70&&score.corr>=.72){
      if(score.s<.8||score.extension<.35)why.push('OF 가장자리·가림 확인');
      return {h:chosen,why,method:'전용 OF 원화와 실제 발매판·확대 구도 대조'};
    }
    return {h:old.sha256,why:['OF 전용 원화 확인 부족'],method:'기존 OF 연결 유지'};
  }
  if(!low(old))return {h:old.sha256,why,method:'기준판 유지'};
  const list=[];
  // 같은 카드라도 다른 구도는 배제한다. 공식 인쇄본과 기존 파일이 충돌하면
  // 공식 발매판의 국소 일치도가 높은 후보만 임시로 허용한다.
  const historical=[];
  for(const [h,y] of pool){
    const c=info.comparisons[old.sha256]?.[h],s=line.scores[h];
    if(low(y)||y.overframe||!c||!s)continue;
    if(old.selection!=='review-decision'&&s.s>=.955&&s.corr>=.965&&s.edge>=.9&&
       s.local>=.9&&s.lower>=.74&&s.min>=.26&&c.corr>=.80&&c.edge>=.76)
      historical.push({h,y,s,c});
    if(!aligned(c)||!fit(s))continue;
    if(s.s<val(line.scores[old.sha256]?.s)-.035)continue;
    if(!strong(c)&&!(exact(s)&&c.corr>=.98&&c.edge>=.96&&c.peak<36&&c.tint<55))continue;
    list.push({h,y,s,c});
  }
  list.sort((a,b)=>quality(a.y,b.y)||b.s.s-a.s.s);
  historical.sort((a,b)=>b.s.s-a.s.s||quality(a.y,b.y));
  let cand=list[0];
  const top=historical[0];
  if(top&&(!cand||top.s.s>cand.s.s+.012)){
    const candidates=historical.filter(x=>x.s.s>=top.s.s-.003);
    candidates.sort((a,b)=>quality(a.y,b.y)||b.s.s-a.s.s);
    cand=candidates[0];
    why.push('발매판 일치·기존 국소 차이 재검토');
  }
  if(!cand)return {h:old.sha256,why:[old.selection==='review-decision'?'기존 수동 지정 유지':'일치하는 고해상도 원본 부족'],method:'기준판 원본 유지'};
  if(old.selection!=='existing-db-image-mapping')why.push('기존 지정 이미지 교체 검토');
  if(!strong(cand.c)||!exact(cand.s))why.push('기준판 색상·국소 차이 확인');
  if(list.some(x=>x.h!==cand.h&&x.s.s>cand.s.s+.005))why.push('고해상도 후보 경합');
  return {h:cand.h,why,method:'기준판 발매 도안과 원화 정렬 일치'};
}

function lineMismatch(info,ref){
  const score=info.result[ref].scores;
  const entry=Object.keys(info.sources).find(h=>info.sources[h].includes(ref));
  return !score[entry]||score[entry].s<.84;
}
function assign(key,info,index,old,issues,frames){
  const ranks=rank(key,info,info.refs,index,old);
  if(key==='22703:cn:2'){
    const i=ranks.findIndex(x=>x.ref==='22703:en:2');
    if(i>=0&&ranks[0].h===ranks[i].h)ranks.unshift(...ranks.splice(i,1));
  }
  const first=ranks[0],other=ranks.find(x=>x.h!==first.h||index[x.ref].overframe!==index[first.ref].overframe);
  const {ref,h,p,s,c}=first;
  const target=index[ref],why=[...(issues[ref]||[])];
  const peerMatch=same(p)||p?.score>=.975&&p.peak<=18&&p.mean<=7;
  const lead=other?first.value-other.value:1;
  const frame=frames[ref]?.values[old.sha256];
  const crop=frame&&frame.crop.inliers>=30&&frame.crop.tiles>=6&&frame.crop.median>=.85;
  const agrees=fit(s)||aligned(c)||h===old.sha256;
  const printWin=peerMatch&&(!other||lead>.012);
  const strongPeer=printWin&&(agrees||crop);
  const restored=printWin&&!aligned(c)&&h!==old.sha256;
  const ordinary=target.overframe===old.overframe;
  const tentative=ordinary&&((peerMatch&&s?.s>=.8)||(s?.s>=.84&&c?.corr>=.88&&c?.edge>=.82));
  const plausible=ordinary?(strongPeer||fit(s)&&(!other||lead>.007)||aligned(c)&&(!other||lead>.01)):crop&&peerMatch;
  if(!info.result[key].sha)why.push('발매 이미지 없음');
  if(!peerMatch&&!strong(c))why.push('발매 도안·기존 그림 근거 약함');
  if(other&&lead<=.012)why.push('두 작품 또는 지역판 점수 근접');
  if(!ordinary&&!crop)why.push('OF·일반판 구도 불일치');
  if(restored&&!crop)why.push('기존 파일과 지역 발매판 불일치');
  if(!plausible)why.push('동일 작품 참조 부족');
  if(low(target))why.push('고해상도 원본 부족');
  if(old.selection!=='existing-db-image-mapping'&&old.sha256!==h)why.push('기존 지정·검수 연결 대조 필요');
  const canSwap=(plausible||tentative)&&low(old)&&size(target)>=size(old)&&!low(target)&&
    (ordinary||crop)&&(!other||lead>.003||strong(c)||tentative)&&
    !(old.selection==='review-decision'&&!strongPeer);
  let selected=canSwap?h:old.sha256;
  if(ordinary&&h!==old.sha256&&c&&c.corr<.85&&selected===h)why.push('기존 구도·판본 정정 확인');
  if(!other&&!frame&&lineMismatch(info,ref))why.push('기준판 발매 이미지와 파일 비교 필요');
  if(info.refs.every(k=>lang(k)===lang(ref)))why.push('다른 기준 지역 미등록');
  if(key==='4989:ko:1'){
    const west='4989:en:1';
    if(ref!==west)throw Error('GRAVE_MARKER');
    selected=h;
    why.push('묘비 대조 일치·인쇄 워터마크 위치 다름');
  }
  if(key==='22703:cn:2'&&(!crop||part(ref)[2]!=='2'))throw Error('FRAME_REFERENCE');
  const visualDetails={
    '15884:ko:1':'투구·팔에 안은 물체와 망토의 구도 일치',
    '16261:ko:1':'총구가 위로 향하고 손과 떨어진 영미판과 일치',
    '7099:ko:1':'머리 위 후광이 없는 영미판과 일치',
    '9201:ko:1':'가로 흰색 띠가 없는 영미판 배경과 일치'
  };
  if(visualDetails[key]){
    if(key!=='15884:ko:1'&&lang(ref)!=='en'||low(target)||!ordinary)throw Error('VISUAL '+key);
    selected=h;
    why.push(visualDetails[key]+' · 워터마크 차이');
  }
  if(selected!==h)why.push('원본 보존·계열만 임시 지정');
  if(key==='22703:cn:2')why.push('영미·일본 2번 발매 구도 일치, 영어 2번 대표');
  const alt=ranks.find(x=>x.ref!==ref);
  return {h:selected,ref,alt:alt?.ref,why,method:crop?'OF 원화의 확대 영역 일치':restored?'실제 지역 발매 도안 우선':
    strongPeer?'발매판 영역·원화 비교':aligned(c)?'구도·윤곽 비교':'가장 가까운 기준판',
    score:first.value,second:alt?.value,peer:p,shape:s?.s,original:c?.corr};
}

async function build(name){
  if(!/^release(-\d+)?$/.test(name))throw Error('OUTPUT');
  const dir=root+'/'+name;
  const raw=await fs.readFile(base+'/manifest.json'),manifest=JSON.parse(raw),index=manifest.index;
  const before={...index},frames=await json(root+'/frame.json');
  const add=(await json(base+'/additional-objects.json')).objects;
  const extras={},decisions={},proof={};
  const cards=new Map();
  for(const k of Object.keys(index)){
    const cid=part(k)[0];
    if(!cards.has(cid))cards.set(cid,[]);
    cards.get(cid).push(k);
  }
  await fs.mkdir(dir);
  async function store(h,r,b){
    if(hash(b)!==h)throw Error('OBJECT');
    await fs.mkdir(path.dirname(dir+'/'+r.object),{recursive:true});
    await fs.writeFile(dir+'/'+r.object,b,{flag:'wx'});
    extras[r.object]={width:r.width,height:r.height,sha256:h,bytes:b.length};
  }
  const common=await json(root+'/common.json');
  const overlap=new Set(await fs.readdir(root+'/overlap-metrics'));
  const additional=new Set(await fs.readdir(root+'/additional-metrics'));
  const supplemental=new Set(await fs.readdir(root+'/supplemental-metrics'));
  for(const [cid,keys] of cards){
    const refs=keys.filter(anchor);
    const refHashes=new Set(refs.map(k=>before[k].sha256));
    const targets=keys.filter(k=>low(before[k])||!refHashes.has(before[k].sha256));
    if(!refs.length)throw Error('NO_BASE '+cid);
    if(!targets.length)continue;
    const rawInfo=await fs.readFile(root+(overlap.has(cid+'.json')?'/overlap-metrics/':additional.has(cid+'.json')?'/additional-metrics/':supplemental.has(cid+'.json')?'/supplemental-metrics/':'/measurements/')+cid+'.json'),info=JSON.parse(rawInfo);
    if(JSON.stringify(info.targets)!==JSON.stringify(targets))throw Error('STALE '+cid);
    proof[cid]=hash(rawInfo);
    const pool=new Map(),newFiles=new Map(),issues={};
    for(const k of [...refs,...targets]){
      const r=before[k];
      if(!pool.has(r.sha256)||!r.overframe)pool.set(r.sha256,r);
    }
    for(const [h,c] of Object.entries(info.extra)){
      const x=await convert(cid,c);
      if(x.row.sha256!==h)throw Error('CONVERSION '+cid);
      pool.set(h,x.row);newFiles.set(h,x.data);
    }
    async function change(key,d){
      const old=before[key],r=pool.get(d.h);
      if(!r||r.object!==object(cid,d.h))throw Error('CID '+key);
      if(d.h!==old.sha256){
        if(newFiles.has(d.h)&&!extras[r.object])await store(d.h,r,newFiles.get(d.h));
        const next={...r,sourceId:old.sourceId,overframe:old.overframe,selection:'regional-artwork-match'};
        for(const field of ['sameArtworkAs','decisionId','referenceUrl','sourceIdOverride'])delete next[field];
        index[key]=next;
      }
      decisions[key]={...d,why:[...new Set(d.why)],from:old.sha256};
    }
    for(const k of refs){
      if(!low(before[k])&&!frames[k])continue;
      const d=baseChoice(k,info,before,pool,frames);
      issues[k]=d.why;
      await change(k,{...d,ref:k,alt:rank(k,info,refs.filter(x=>x!==k),before,before[k])[0]?.ref});
    }
    // 실물 발매판과 원화 모두 대조한 두 기준 지역 사이에서만 공통 원화를 선택한다.
    for(const pair of common.filter(p=>p.ja.startsWith(cid+':')&&p.same&&p.corrected)){
      const {ja,en}=pair;
      const preferred=[ja,en].sort((a,b)=>quality(index[a],index[b])||
        Number(index[b].selection==='review-decision')-Number(index[a].selection==='review-decision'))[0];
      const h=index[preferred].sha256;
      for(const key of [ja,en]){
        if(index[key].sha256===h)continue;
        if(refs.some(z=>lang(z)===lang(key)&&index[z].sha256===h))continue;
        const why=before[key].selection==='review-decision'?['기존 수동 지정과 공통 원화 대조']:[];
        await change(key,{h,ref:key,alt:preferred,why,method:'양쪽 인쇄판과 고화질 원화 이중 일치',peer:pair.print});
      }
    }
    const visual={
      '15031:en:1':['15031:cn:2','허리·의상 테두리가 중국 2번과 같음'],
      '12441:en:1':['12441:cn:2','녹색 리본과 붉은 의상 일치'],
      '6831:en:1':['6831:de:1','기계 날개·구도 일치, 인쇄 대비 차이'],
      '6831:ja:1':['6831:de:1','기계 날개·구도 일치, 인쇄 대비 차이']
    };
    for(const k of refs)if(visual[k]){
      const [other,method]=visual[k],h=before[other].sha256;
      if(info.result[k].scores[h].s<.93)throw Error(k);
      const why=['기존 기준 이미지와 발매판 불일치 재검토'];
      issues[k]=why;
      await change(k,{h,ref:k,alt:refs.find(x=>lang(x)!==lang(k)),why,method,shape:info.result[k].scores[h].s});
    }
    for(const k of targets)if(!anchor(k))await change(k,assign(k,info,index,before[k],issues,frames));
    for(const key of keys){
      if(anchor(key)||decisions[key]||before[key].overframe)continue;
      if(cid==='15031'){
        const line=info.result[key],jp='15031:ja:1',en='15031:en:1';
        const known=val(line.scores[index[en].sha256]?.s)>.95;
        const ref=known?en:jp;
        await change(key,{ref,alt:known?jp:en,h:index[ref].sha256,peer:line.peers[ref],
          why:known?['영미판 의상 정정에 따른 재연결']:line.scores[index[jp].sha256]?.s>.95?[]:['발매 이미지 미공개·기존 검수 파일 유지'],
          method:'지역별 의상·배경 대조'});
        continue;
      }
      const original=refs.find(k=>before[k].sha256===before[key].sha256&&!before[k].overframe);
      if(original&&index[original].sha256!==before[key].sha256&&!refs.some(k=>index[k].sha256===before[key].sha256&&!index[k].overframe)){
        const verified=info.result[key]?.scores[index[original].sha256];
        const why=verified?.s>=.93?[]:['기존 공유 판본의 공통 원화 재검토'];
        await change(key,{ref:original,h:index[original].sha256,why,shape:verified?.s,peer:info.result[key]?.peers[original],method:'기존 공유 기준판 추적'});
      }
    }
    // 기준 OF가 일반 그림에서 전용 원화로 교체되면 기존에 같은 OF를 공유하던 연결도 추적한다.
    for(const key of keys){
      const r=before[key];
      if(anchor(key)||decisions[key]||!r.overframe)continue;
      const matches=refs.filter(k=>before[k].overframe&&before[k].sha256===r.sha256);
      if(!matches.some(k=>index[k].sha256!==r.sha256))continue;
      const first=rank(key,info,matches,index,r)[0];
      const match=same(first.p)||first.p?.score>=.98&&first.p.peak<18;
      const verified=match&&first.s?.s>=.7;
      await change(key,{h:verified?first.h:r.sha256,ref:first.ref,alt:matches.find(k=>k!==first.ref),
        peer:first.p,shape:first.s?.s,score:first.value,method:'기존 OF 연결과 전용 발매판 비교',
        why:verified?(issues[first.ref]||[]):['OF 발매판 근거 부족·기존 이미지 유지']});
    }
  }
  const mapping={},used=new Set();
  for(const [cid,keys] of cards){
    const refs=keys.filter(anchor);
    for(const key of keys){
      const r=index[key],d=decisions[key];
      const ref=d?.ref||(anchor(key)?key:refs.find(k=>index[k].sha256===r.sha256&&index[k].overframe===r.overframe));
      if(!ref)throw Error('UNASSIGNED '+key);
      const matches=refs.filter(k=>index[k].sha256===index[ref].sha256&&index[k].overframe===index[ref].overframe);
      const family=new Set(matches.map(lang)).size===2?'common':lang(ref);
      if(d&&d.why.length===0&&d.ref!==key&&d.h!==d.from&&d.original!=null&&d.original<.86)
        d.why.push('원본 구도 변경 확인');
      const status=d?(d.why.length?'provisional':'verified'):'inherited';
      mapping[key]={family,ref,status,sha256:r.sha256,overframe:r.overframe};
      used.add(r.object);
      if(add[r.object]&&!extras[r.object])await store(r.sha256,r,await bytes(base+'/'+r.object,r.sha256));
    }
  }
  await save(dir+'/manifest.json',manifest);
  await save(dir+'/families.json',mapping);
  await save(dir+'/audit.json',{parent:hash(raw),proof,decisions});
  await save(dir+'/additional-objects.json',{schemaVersion:1,objects:extras});
  console.log({keys:Object.keys(mapping).length,decisions:Object.keys(decisions).length,files:used.size,extras:Object.keys(extras).length});
}
module.exports={assign,baseChoice,rank};
if(require.main===module)build(process.argv[2]).catch(e=>{console.error(e);process.exitCode=1;});
