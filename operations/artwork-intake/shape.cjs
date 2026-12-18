'use strict';

const sharp = require('sharp');
const side = 120;
const round = x => Math.round(x * 10000) / 10000;

async function gray(bytes, card = false) {
  const img = sharp(bytes,{limitInputPixels:25000000,failOn:'warning'});
  const {width,height,pages,format} = await img.metadata();
  if (!['png','webp','jpeg'].includes(format) || pages > 1 || Math.min(width,height) < (card ? 160 : 128))
    throw Error('INVALID_IMAGE');
  const ratio = width / height;
  if (card && (ratio < .655 || ratio > .72)) throw Error('INVALID_CARD');
  const shape = card ? 'card' : ratio >= .65 && ratio <= .72 ? 'overframe'
    : ratio >= .92 && ratio <= 1.08 ? 'ordinary' : ratio >= 1.15 && ratio <= 1.48 ? 'pendulum' : 'unknown';
  const w = card ? 256 : side, h = card ? 372 : side;
  const data = await img.flatten({background:'#ffffff'}).greyscale().resize(w,h,{fit:'fill'}).raw().toBuffer();
  return {data,shape,width,height};
}

// 카드 좌표를 256×372로 통일한다. 전체 카드 후보는 제목·효과 칸을 비교에서 제외한다.
function grid(shape, watermark) {
  const rows = [];
  const frame = shape === 'overframe';
  for (let y = 3; y < side - 3; y++) {
    const fy = (y + .5) / side;
    if (frame && (fy < .17 || fy > .72)) continue;
    if (watermark && (frame ? fy > .37 && fy < .51 :
      shape === 'pendulum' ? fy > .39 && fy < .74 : fy > .34 && fy < .64)) continue;
    rows.push(y);
  }
  return rows;
}

function pixel(card,x,y) {
  const col = Math.floor(x), row = Math.floor(y), i = row * 256 + col, dx = x-col, dy = y-row;
  return (card[i]*(1-dx) + card[i+1]*dx)*(1-dy) + (card[i+256]*(1-dx) + card[i+257]*dx)*dy;
}

function correlation(n,a,b,aa,bb,ab) {
  const denom = (aa-a*a/n)*(bb-b*b/n);
  return denom > 0 ? (ab-a*b/n)/Math.sqrt(denom) : 0;
}

function fit(card, art, shape, rows) {
  if (shape === 'overframe') return [0,0,256,372];
  const pendulum = shape === 'pendulum';
  let best = -2, box;
  function tryBox(left,top,w,h) {
    let n=0, a=0, b=0, aa=0, bb=0, ab=0;
    for (let j=0; j<rows.length; j+=3) {
      const y=rows[j], cy=top+(y+.5)*h/side-.5;
      for (let x=4; x<side-4; x+=3) {
        const p=art[y*side+x], q=pixel(card,left+(x+.5)*w/side-.5,cy);
        n++; a+=p; b+=q; aa+=p*p; bb+=q*q; ab+=p*q;
      }
    }
    const score=correlation(n,a,b,aa,bb,ab);
    if (score>best) { best=score; box=[left,top,w,h]; }
  }
  for (const w of pendulum ? [210,220,228] : [188,192,196,200,204])
    for (const h of pendulum ? [162,170,176] : [w])
      for (const top of [64,68,72,76]) tryBox((256-w)/2,top,w,h);
  if (best > .42) {
    for (const delta of [2,1,.5]) {
      const [l,t,w,h] = box;
      for (const dx of [-delta,0,delta]) for (const dy of [-delta,0,delta]) tryBox(l+dx,t+dy,w,h);
      const [x,y] = box;
      for (const dw of [-delta,0,delta]) for (const dh of [-delta,0,delta]) tryBox(x-dw/2,y-dh/2,w+dw,h+dh);
    }
  }
  return box;
}

// 각 12px 칸에서 명암 상관과 가로·세로 경사 벡터를 따로 계산한다.
// 영역별 평균 밝기와 대비를 제거하므로 색조·노출 차이가 전체 점수를 좌우하지 않는다.
function compareBlocks(a,b,rows) {
  const accum = Array.from({length:100},()=>new Float64Array(9));
  for (const y of rows) {
    for (let x=3;x<side-3;x++) {
      const i=y*side+x, p=a[i], q=b[i], block=accum[Math.floor(y/12)*10+Math.floor(x/12)];
      const px=a[i+2]-a[i-2], py=a[i+side*2]-a[i-side*2];
      const qx=b[i+2]-b[i-2], qy=b[i+side*2]-b[i-side*2];
      block[0]++; block[1]+=p; block[2]+=q; block[3]+=p*p; block[4]+=q*q; block[5]+=p*q;
      block[6]+=px*px+py*py; block[7]+=qx*qx+qy*qy; block[8]+=px*qx+py*qy;
    }
  }
  const totals = new Float64Array(9);
  const tiles=accum.map(block=>{
    const [n,a,b,aa,bb,ab,u,v,uv]=block;
    if(n<55) return null;
    for(let i=0;i<9;i++) totals[i]+=block[i];
    if(Math.max(u,v)<n*120) return null;
    return round(.55*correlation(n,a,b,aa,bb,ab)+.45*(u*v>0 ? uv/Math.sqrt(u*v) : 0));
  });
  const [n,p,q,pp,qq,pq,u,v,uv]=totals;
  const corr=round(correlation(n,p,q,pp,qq,pq)), edge=round(u*v>0 ? uv/Math.sqrt(u*v) : 0);
  const values=tiles.filter(t=>t!=null).sort((a,b)=>a-b);
  const local=round(values.reduce((n,x)=>n+x,0)/(values.length||1));
  return {corr,edge,local,tiles,coverage:values.length,lower:values[Math.floor(values.length*.1)]||0,
    score:round(.4*corr+.3*edge+.3*local)};
}

function score(card, art, watermark=false) {
  const rows=grid(art.shape,watermark);
  const box=fit(card.data,art.data,art.shape,rows);
  const [l,t,w,h]=box, ref=new Float32Array(side*side);
  for(let y=0;y<side;y++) for(let x=0;x<side;x++)
    ref[y*side+x]=pixel(card.data,l+(x+.5)*w/side-.5,t+(y+.5)*h/side-.5);
  const metrics=compareBlocks(art.data,ref,rows);
  const outside=metrics.tiles.filter((v,i)=>v!=null && (i%10===0 || i%10===9));
  const extension=round(outside.reduce((n,v)=>n+v,0)/(outside.length||1));
  return {...metrics,extension,box,shape:art.shape};
}

function comparePair(a,b,watermark) {
  const margin=round(a.score-b.score);
  if(a.shape!==b.shape) return {margin,clear:margin>=.055};
  const cross=compareBlocks(a.art.data,b.art.data,grid(a.shape,false));
  const changed=[];
  for(const [index,value] of cross.tiles.entries()) {
    if(value==null || value>.83) continue;
    const x=a.tiles[index], y=b.tiles[index];
    changed.push({index,similarity:value,advantage:x==null || y==null ? null : round(x-y)});
  }
  changed.sort((a,b)=>a.similarity-b.similarity);
  const visible=changed.filter(p=>p.advantage!=null).slice(0,8);
  const advantage=round(visible.reduce((n,p)=>n+p.advantage,0)/(visible.length||1));
  const obscured=watermark && changed.length>0 && !visible.length;
  const clear=!obscured && (margin>=.055 || (margin>=.0005 && advantage>=.09 && visible.length>=2 &&
    (!watermark || visible.length>=Math.min(4,changed.length))));
  return {margin,clear,advantage,changed:changed.length,regions:changed.slice(0,8)};
}

function choose(scored,watermark) {
  const [first,...rest]=scored.sort((a,b)=>b.score-a.score);
  if(!first) return {reason:'no_comparable_candidate'};
  const frame=first.shape==='overframe';
  const comparisons=rest.map(other=>({hash:other.hash,...comparePair(first,other,watermark)}));
  const rival=rest.some(s=>s.shape===first.shape && s.corr>=.75 && s.score>=first.score-.15);
  const details={best:first.hash,shape:first.shape,comparisons,rival};
  if(first.corr<.8 || first.edge<.58 || first.local<.57 || first.coverage<(frame?22:30) ||
     (frame && first.extension<.35)) return {...details,reason:'weak_shape'};
  if(comparisons.some(r=>!r.clear)) return {...details,reason:'ambiguous'};
  const trouble=first.tiles.flatMap((v,i)=> v!=null && v<.33 && i%10>0 && i%10<9 && i>=10 && i<90 ? [i] : []);
  if(!frame && (trouble.length>=3 || first.lower<.4 || trouble.some(i=>first.tiles[i]<.12)))
    return {...details,reason:'local_difference',regions:trouble};
  // 전혀 다른 구도나 OF 원본이 함께 있을 때도 지역 차이를 대조할 후보가 없는 경우와 같다.
  if(!frame && !rival && (first.corr<.983 || first.edge<.93 || first.local<.91 ||
      first.lower<.82 || first.tiles.some(v=>v!=null && v<.5)))
    return {...details,reason:'insufficient_detail'};
  return {...details,reason:'unique_match'};
}

// 같은 번호라도 다른 구도일 수 있다. 다른 지역의 참조는 자동 선택을 보류하는 데만 쓴다.
function regionalGuard(own, other) {
  const gain=round(other.score-own.score);
  // 확대·이동된 지역판도 정렬한 뒤에는 거의 같은 점수가 나온다. 양쪽의 정렬 전 위치를 비교한다.
  const center = ([l,t,w,h])=>[l+w/2,t+h/2];
  const [x,y]=center(own.box), [u,v]=center(other.box);
  const offset=round(Math.hypot(x-u,y-v));
  const cropConflict=other.score>=.9 && offset>=4;
  const regions=other.tiles.flatMap((v,index)=>{
    const local=own.tiles[index];
    return v!=null && local!=null && v-local>.065 && v>.85 ? [{index,gain:round(v-local)}] : [];
  }).sort((a,b)=>b.gain-a.gain);
  return {gain,offset,cropConflict,regions:regions.slice(0,5),conflict:other.corr>=.8 &&
    (cropConflict || gain>.0005 || (gain>=0 && regions.length>0) || regions.some(r=>r.gain>.18))};
}

module.exports = { gray, score, choose, regionalGuard };
