'use strict';

const { regionalGuard } = require('./shape.cjs');
const sharp = require('sharp');

// 서로 다른 두 지역에서 같은 원본과 배포 파일을 사용한 일반판만 근거로 삼는다.
function sharedRelease(job,index) {
  if (!['new','missing'].includes(job.reason) || job.existingHash ||
      ['ja','en'].includes(job.locale) || index[job.key]) return null;
  const keys=['ja','en'].map(locale=>[job.cid,locale,job.ciid].join(':'));
  const [jp,en]=keys.map(k=>index[k]);
  if (![jp,en].every(a=>a && a.overframe===false && a.provider==='hd-arts') ||
      !/^[a-f0-9]{64}$/.test(jp.sha256) || jp.sha256!==en.sha256 ||
      !jp.sourceImageId || jp.sourceImageId!==en.sourceImageId) return null;
  const candidates=job.candidates.filter(c=>c.provider==='hd-arts' && c.id===jp.sourceImageId);
  if (candidates.length!==1) return null;
  return {keys,sha256:jp.sha256,candidate:candidates[0].sha256};
}

// 원본 번호가 같아도 파일이 바뀔 수 있다. 재인코딩 오차만 허용하고 작은 색상 수정도 확인한다.
async function sameArtwork(original,webp) {
  const pixels=bytes=>sharp(bytes,{limitInputPixels:25000000,failOn:'warning'})
    .flatten({background:'#fff'}).toColourspace('srgb').resize(96,96,{fit:'fill'}).raw().toBuffer();
  const [a,b]=await Promise.all([pixels(original),pixels(webp)]);
  let total=0;
  for(let y=0;y<96;y+=8) for(let x=0;x<96;x+=8) {
    let local=0;
    for(let i=0;i<8;i++) for(let j=0;j<24;j++) {
      const k=((y+i)*96+x)*3+j;
      local+=Math.abs(a[k]-b[k]);
    }
    if(local>8*8*3*9) return false;
    total+=local;
  }
  return total<=a.length*4;
}

function supportsReuse(own,pair,guard) {
  return !guard.conflict && !guard.cropConflict && guard.gain<=0 && !guard.regions.length &&
    relaxedDetail(own) && own.corr>=.985 && own.lower>=.80 &&
    pair.score>=.94 && pair.min>=.55 && pair.low>=.68;
}

// 양쪽 발매판을 같은 256×372 좌표계에서 비교한다. 그림 중앙의 작은 편집도
// 검출하도록 원본 대조와 달리 중앙 행을 제외하지 않는다.
function similarity([n,p,q,pp,qq,pq,aa,bb,ab]) {
  const cov=pq-p*q/n;
  const variance=Math.max(0,pp-p*p/n)+Math.max(0,qq-q*q/n);
  const tone=(2*cov+36*n)/(variance+36*n);
  const edge=(2*ab+100*n)/(aa+bb+100*n);
  return Number((.6*tone+.4*edge).toFixed(6));
}

function comparePrints(first,second) {
  if (first.info.sha256===second.info.sha256) return {kind:'duplicate'};
  if (first.info.watermark!==second.info.watermark ||
      Math.abs(first.card.width-second.card.width)>1 || Math.abs(first.card.height-second.card.height)>1)
    return {kind:'incomparable'};
  const a=first.card.data,b=second.card.data;
  const blocks=Array.from({length:144},()=>new Float64Array(9));
  const total=new Float64Array(9);
  for (let y=0;y<180;y++) {
    for (let x=0;x<180;x++) {
      const i=(76+y)*256+38+x,p=a[i],q=b[i];
      const u=a[i+1]-a[i-1],v=a[i+256]-a[i-256];
      const r=b[i+1]-b[i-1],s=b[i+256]-b[i-256];
      const t=blocks[Math.floor(y/15)*12+Math.floor(x/15)];
      t[0]++; t[1]+=p; t[2]+=q; t[3]+=p*p; t[4]+=q*q; t[5]+=p*q;
      t[6]+=u*u+v*v; t[7]+=r*r+s*s; t[8]+=u*r+v*s;
    }
  }
  for (const t of blocks) for(let k=0;k<9;k++) total[k]+=t[k];
  const tiles=blocks.map(similarity).sort((x,y)=>x-y);
  const score=similarity(total),min=tiles[0],low=tiles[2];
  return {score,min,low,kind:score>=.995 && min>=.95 ? 'strong'
    : score>=.99 && min>=.70 && low>=.85 ? 'similar' : 'different'};
}

function relaxedDetail(m) {
  return m.shape==='ordinary' && m.corr>=.970 && m.edge>=.85 && m.local>=.83 &&
    m.lower>=.70 && m.tiles.every(v=>v==null || v>=.30);
}

// 중앙이 가려지지 않은 일반판에서만 전체 상관을 조금 낮추고 국소 일치를 강화한다.
function singleRegionDetail(m) {
  return m.shape==='ordinary' && m.corr>=.980 && m.edge>=.93 && m.local>=.94 &&
    m.lower>=.82 && m.tiles.every(v=>v==null || v>=.80);
}

// 호출 전 후보 간 모호성·가림·부분 불일치 검사는 이미 통과해야 한다.
function regionalDecision(own,peer,pair,strict) {
  const guard=regionalGuard(own,peer);
  const result=reason=>({reason,guard});
  if (guard.cropConflict && guard.conflict) return result('regional_crop_difference');
  if (pair.kind==='strong') return result('unique_match');
  if (guard.conflict) return result('other_region_closer');
  if (pair.kind==='duplicate' || pair.kind==='incomparable' || own.shape!=='ordinary')
    return result(strict?'unique_match':'insufficient_detail');

  // 중앙 표시나 국소 편집 때문에 양쪽 점수가 거의 같은 경우 우세 근거가 필요하다.
  const lead=-guard.gain;
  if (pair.kind==='similar' && (lead>=.0005 || (pair.min>=.90 && pair.score>=.998))) return result('unique_match');
  if (lead>=.01 || (lead>=.005 && !guard.regions.length && regionalGuard(peer,own).regions.length>0))
    return result('unique_match');
  return result('insufficient_detail');
}

module.exports={comparePrints,relaxedDetail,singleRegionDetail,regionalDecision,sharedRelease,sameArtwork,supportsReuse};
