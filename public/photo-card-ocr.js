(function (root) {
    'use strict';

    // 카드 좌표계에서 일반판 그림 아래 오른쪽, 펜듈럼 공격력 표시 왼쪽.
    const strips = [
        { x: .58, y: .635, width: .36, height: .18 },
        { x: .04, y: .755, width: .36, height: .215, pendulum: true },
    ];
    const shiftedStrip = { ...strips[0], x:.615, y:.61 };

    function numberFromText(text) {
        const value = text.toUpperCase().replace(/\s/g, '').replace(/[‐‑–—]/g, '-');
        return /^[A-Z0-9]{1,10}-[A-Z0-9]{1,10}$/.test(value) && /\d/.test(value) ? value : null;
    }

    // 464px 기준으로 정규화한 띠에서 글자 한 줄(기본 32px, 양쪽 여백 각 4px)의 기울기와 중앙을 찾는다.
    const WIDTH = 464, ROW_HEIGHT = 40;
    function findRow({ data, height }, pendulum, channel, retry = false, refine = false, cleaned = null) {
        const gray = cleaned || new Float32Array(WIDTH * height);
        if (!cleaned) for (let i = 0; i < gray.length; i++) {
            gray[i] = channel === undefined ? (data[4*i] + 2*data[4*i+1] + data[4*i+2]) / 4
                : Math.min(255, Math.max(0, data[4*i+channel]*1.6-12));
        }
        const center = refine ? height*.5 : pendulum ? height - 94 : 168;
        const pivot = pendulum ? WIDTH - 260 : 260;
        const scores = new Float32Array(height);
        let best = refine ? 900 : retry ? 3000 : 9000, row, slope;
        const threshold = refine ? 3 : retry ? 8 : 16;
        for (let step = -3; step <= 3; step++) {
            const tilt = step * .03;
            // 설명 문장과 달리 번호는 한쪽에만 짧게 모인다.
            for (let y = 26; y < height-26; y++) {
                let text = 0, outside = 0;
                for (let x = 16; x < WIDTH-30; x += 2) {
                    const col = pendulum ? WIDTH-1-x : x;
                    const i = col + WIDTH*Math.round(y + tilt*(col-pivot));
                    const edge = Math.min(90, Math.max(0, Math.abs(gray[i+3]-gray[i-3])-threshold));
                    if (x < (refine ? 82 : 108)) outside += edge;
                    else if (x < 408) text += edge;
                }
                scores[y] = retry ? Math.max(0,text-3*outside) : text-1.9*outside;
            }
            for (let y = retry ? 54 : pendulum ? 50 : 68; y < height-(retry ? 73 : 50); y += 2) {
                let score = 0;
                for (let dy = -22; dy <= 22; dy++) {
                    score += scores[y+dy] * (Math.abs(dy)<14 ? 1 : -1.1);
                }
                if (score <= 0) continue;
                // 일반판은 번호 아래 효과란 윗선, 펜듈럼은 번호 위의 구분선을 우선한다.
                let border = 0;
                for (let d = 14; d <= 42; d += 3) {
                    let contrast = 0;
                    for (let x = 16; x < 312; x += 12) {
                        const col = pendulum ? WIDTH-1-x : x;
                        const r = Math.round(y + (pendulum ? -d : d) + tilt*(col-pivot));
                        if (r < 6 || r >= height-6) continue;
                        const i = col + WIDTH*r;
                        contrast += gray[i+6*WIDTH] + gray[i-6*WIDTH] - 2*gray[i];
                    }
                    border = Math.max(border, contrast/25);
                }
                const distance = (y-center)/(refine ? 52 : retry ? 185 : pendulum ? 156 : 124);
                score *= Math.exp(-distance*distance) * (1 + Math.min(120,border)/(refine ? 18 : 40));
                if (score > best) { best = score; row = y; slope = tilt; }
            }
        }
        if (row === undefined) return null;
        const pixels = new Float32Array(WIDTH*ROW_HEIGHT);
        for (let x = 0; x < WIDTH; x++) {
            const top = Math.round(row + slope*(x-pivot)) - ROW_HEIGHT/2;
            for (let y = 0; y < ROW_HEIGHT; y++) pixels[y*WIDTH+x] = gray[(top+y)*WIDTH+x];
        }
        pixels.alignment = {row,slope,pivot};
        return pixels;
    }

    // 카드 좌표로 바로잡은 색상 줄만 남긴다. 명암, 무늬, 이진화 처리는 이 단계 이후다.
    function colorLine(band,pixels,line) {
        const canvas=document.createElement('canvas');
        const {row,slope,pivot}=pixels.alignment;
        const left=Math.max(0,line.left-8);
        canvas.width=Math.min(WIDTH-left,line.width+16);
        canvas.height=ROW_HEIGHT;
        const ctx=canvas.getContext('2d');
        const out=ctx.createImageData(canvas.width,ROW_HEIGHT);
        for (let x=0;x<canvas.width;x++) {
            const col=left+x;
            const top=Math.round(row+slope*(col-pivot))-ROW_HEIGHT/2;
            for (let y=0;y<ROW_HEIGHT;y++) {
                const offset=4*(WIDTH*(top+y)+col);
                out.data.set(band.data.subarray(offset,offset+4),4*(y*canvas.width+x));
            }
        }
        ctx.putImageData(out,0,0);
        return canvas;
    }

    // 행과 열의 밝은 부분으로 가공 무늬의 바탕을 추정한다. 어두운 문자 획은 통계에서 제외한다.
    function suppressPattern(pixels) {
        const rows=pixels.length/WIDTH;
        const normalized=new Float32Array(pixels.length);
        for (let y=0;y<rows;y++) {
            const row=pixels.slice(y*WIDTH+124,(y+1)*WIDTH-80).sort();
            const background=Math.max(12,row[Math.floor(row.length*.85)]);
            for (let i=y*WIDTH;i<(y+1)*WIDTH;i++) normalized[i]=pixels[i]/background;
        }
        const out=new Float32Array(pixels.length);
        const samples=new Float32Array(rows);
        for (let x=0;x<WIDTH;x++) {
            for (let y=0;y<rows;y++) samples[y]=normalized[y*WIDTH+x];
            samples.sort();
            const column=Math.max(.25,samples[Math.floor(rows*.8)]);
            for (let y=0;y<rows;y++) {
                const i=y*WIDTH+x;
                out[i]=Math.min(255,215*normalized[i]/column);
            }
        }
        return out;
    }

    // 번호 띠의 2차원 주파수에서 주변보다 강한 좁은 봉우리만 감쇠한다.
    function fftAxis(real,imag,length,stride,groups,step,inverse) {
        for (let group=0;group<groups;group++) {
            const base=group*step;
            for (let i=1,j=0;i<length;i++) {
                let bit=length>>1;
                while (j&bit) { j^=bit; bit>>=1; }
                j^=bit;
                if (i>=j) continue;
                const a=base+i*stride,b=base+j*stride;
                [real[a],real[b]]=[real[b],real[a]];
                [imag[a],imag[b]]=[imag[b],imag[a]];
            }
            for (let size=2;size<=length;size*=2) {
                const theta=(inverse?2:-2)*Math.PI/size, cos=Math.cos(theta), sin=Math.sin(theta);
                for (let offset=0;offset<length;offset+=size) {
                    let u=1,v=0;
                    for (let j=0;j<size/2;j++) {
                        const a=base+(offset+j)*stride,b=a+size/2*stride;
                        const r=u*real[b]-v*imag[b],s=v*real[b]+u*imag[b];
                        real[b]=real[a]-r; imag[b]=imag[a]-s;
                        real[a]+=r; imag[a]+=s;
                        const next=u*cos-v*sin;
                        v=u*sin+v*cos; u=next;
                    }
                }
            }
        }
    }

    function filterGrid(values,width,height) {
        const w=2**Math.ceil(Math.log2(width)),h=2**Math.ceil(Math.log2(height));
        const real=new Float32Array(w*h),imag=new Float32Array(w*h);
        const transform=inverse=>{
            fftAxis(real,imag,w,1,h,w,inverse);
            fftAxis(real,imag,h,w,w,1,inverse);
        };
        for (let y=0;y<h;y++) for (let x=0;x<w;x++) {
            const col=x<width?x:2*width-x-1, row=y<height?y:2*height-y-1;
            real[y*w+x]=values[row*width+col];
        }
        transform(false);
        const at=(x,y)=>(y&(h-1))*w+(x&(w-1));
        const power=real.map((r,i)=>r*r+imag[i]*imag[i]);
        const peaks=[];
        for (let y=0;y<h/2;y++) for (let x=1-w/2;x<w/2;x++) {
            if (!y && x<=0) continue;
            const freq=Math.hypot(x/w,y/h);
            if (freq<1/34 || freq>1/4) continue;
            const value=power[at(x,y)];
            if (value<(w*h*1.35)**2) continue;
            let around=0,maximum=0;
            for(let j=-4;j<=4;j++) for(let i=-4;i<=4;i++) {
                const d=i*i+j*j;
                if (d>=9 && d<=16) around+=power[at(x+i,y+j)];
                if (d && d<=4) maximum=Math.max(maximum,power[at(x+i,y+j)]);
            }
            if (value<maximum || value<around*.8) continue;
            peaks.push({x,y,value,period:+(1/freq).toFixed(2),
                angle:+(Math.atan2(y/h,x/w)*180/Math.PI-90).toFixed(1)});
        }
        peaks.sort((a,b)=>b.value-a.value);
        const selected=peaks.slice(0,10);
        if (!selected.length) return {pixels:values,peaks:[]};
        for (const {x,y} of selected) {
            for(let j=-3;j<=3;j++) for(let i=-3;i<=3;i++) {
                const weight=1-.98*Math.exp(-(i*i+j*j)/3.5);
                for (const k of [at(x+i,y+j),at(-x-i,-y-j)]) {
                    real[k]*=weight; imag[k]*=weight;
                }
            }
        }
        transform(true);
        const pixels=values.map((_,i)=>Math.max(0,Math.min(255,real[Math.floor(i/width)*w+i%width]/(w*h))));
        return {pixels,peaks:selected.map(({period,angle})=>({period,angle}))};
    }

    const wideStrip={x:.545,y:.627,width:.44,height:.166};
    const extraLines=new WeakMap();
    const segmentReads=new WeakMap();

    function widePreview(band) {
        const full=document.createElement('canvas');
        full.width=WIDTH; full.height=band.height;
        full.getContext('2d').putImageData(new ImageData(band.data,WIDTH,band.height),0,0);
        const small=document.createElement('canvas');
        small.width=232; small.height=Math.round(band.height/2);
        small.getContext('2d').drawImage(full,0,0,small.width,small.height);
        return small;
    }

    // 넓은 컬러 띠에서 그림 하단과 설명란 상단이 함께 지지하는 줄을 찾는다.
    function framedInk(band) {
        const {data,height}=band;
        const gray=new Float32Array(WIDTH*height);
        const bright=new Float32Array(gray.length);
        for(let i=0;i<gray.length;i++){
            const r=data[4*i],g=data[4*i+1],b=data[4*i+2];
            gray[i]=(r+2*g+b)/4;
            // 유색 반사는 적어도 한 채널이 밝고 검정 인쇄는 세 채널이 함께 어둡다.
            bright[i]=Math.max(r,g,b);
        }
        let best=0,center,tilt;
        for(let step=-4;step<=4;step++){
            const slope=step*.015;
            const edge=new Float32Array(height);
            const strokes=new Float32Array(height);
            for(let y=32;y<height-32;y++){
                let contrast=0,texture=0;
                for(let x=36;x<364;x+=4){
                    const i=WIDTH*Math.round(y+slope*(x-270))+x;
                    contrast+=Math.max(-50,Math.min(50,gray[i+4*WIDTH]-gray[i-4*WIDTH]));
                    if(x>=170) texture+=Math.min(50,Math.abs(bright[i+3]-bright[i-3]));
                }
                edge[y]=Math.abs(contrast)/82;
                strokes[y]=texture/49;
            }
            for(let y=65;y<height-65;y++){
                let top=0,bottom=0,inside=0;
                for(let d=13;d<=26;d++){
                    const weight=1-Math.abs(d-18)*.06;
                    top=Math.max(top,weight*edge[y-d]);
                    bottom=Math.max(bottom,weight*edge[y+d]);
                }
                for(let d=-10;d<=10;d++) inside+=strokes[y+d]/21;
                if(Math.min(top,bottom)<4 || inside<4) continue;
                const score=(Math.min(top,bottom)+.3*(top+bottom)+inside)*Math.exp(-(((y-height*.55)/40)**2));
                if(score>best){best=score;center=y;tilt=slope;}
            }
        }
        if(!best) return [];
        // 수평선이 여러 겹이면 위아래 배경에 없는 세로획이 모이는 중심으로 옮긴다.
        const signal=new Float32Array(WIDTH*80);
        for(let x=60;x<400;x++){
            for(let y=0;y<80;y++){
                const i=WIDTH*Math.round(center+y-40+tilt*(x-270))+x;
                signal[y*WIDTH+x]=Math.max(0,Math.min(bright[i-5],bright[i+5])-bright[i]);
            }
        }
        let offset=0,peak=0;
        for(let d=-17;d<=17;d++){
            let mass=0;
            for(let x=90;x<355;x++){
                let inside=0,outside=0;
                for(let y=-19;y<=19;y++){
                    const v=signal[(40+y+d)*WIDTH+x];
                    if(Math.abs(y)<=9) inside+=v;
                    else outside+=v;
                }
                mass+=Math.max(0,inside-outside)**2;
            }
            mass*=Math.exp(-((d/23)**2));
            if(mass>peak){peak=mass;offset=d;}
        }
        center+=offset;
        const original=new Float32Array(WIDTH*ROW_HEIGHT);
        const clean=new Float32Array(original.length);
        // 가로·세로 방향으로 길게 이어지는 밝기 변화를 따로 측정한다.
        const rows=new Float32Array(ROW_HEIGHT),cols=new Float32Array(WIDTH);
        for(let y=0;y<ROW_HEIGHT;y++) for(let x=60;x<400;x++){
            const i=WIDTH*Math.round(center+y-20+tilt*(x-270))+x;
            rows[y]+=bright[i]/340;
            cols[x]+=bright[i]/ROW_HEIGHT;
        }
        const contrast=(values,from,to)=>{
            let sum=0;
            for(let i=from;i<to;i++) sum+=Math.abs(values[i]-(values[i-3]+values[i+3])/2);
            return sum/(to-from);
        };
        const horizontal=contrast(rows,7,33);
        const verticalContrast=contrast(cols,65,395);
        // 각 가로줄의 근처 배경을 기준으로 밝기 변화를 제거한다.
        const local=new Float32Array(7);
        for(let y=0;y<ROW_HEIGHT;y++){
            const row=new Float32Array(WIDTH);
            for(let x=0;x<WIDTH;x++){
                const i=WIDTH*Math.round(center+y-20+tilt*(x-270))+x;
                for(let d=-3;d<=3;d++) local[d+3]=bright[i+d*WIDTH];
                row[x]=local.sort()[horizontal>6 ? 1 : 2];
            }
            for(let x=16;x<WIDTH-16;x++){
                const i=y*WIDTH+x;
                const bg=row.slice(x-12,x+13).sort()[19];
                original[i]=Math.max(0,bg-row[x]-6)*160/Math.max(60,bg);
            }
        }
        // 번호 위아래까지 이어지는 세로 격자를 빼고 짧은 반사점은 세로 방향으로 완화한다.
        for(let x=16;x<WIDTH-16;x++){
            let vertical=0;
            for(let y=3;y<9;y++) vertical+=(original[y*WIDTH+x]+original[(39-y)*WIDTH+x])/12;
            for(let y=2;y<38;y++){
                const i=y*WIDTH+x;
                const smooth=(original[i-2*WIDTH]+2*original[i-WIDTH]+3*original[i]+2*original[i+WIDTH]+original[i+2*WIDTH])/9;
                clean[i]=Math.max(0,(horizontal>6?smooth:(smooth+original[i])/2)-vertical*(verticalContrast > 6 ? .8 : .4));
            }
        }
        const variants=[];
        for(const ink of [original,clean]){
            const line=strokeBounds(ink);
            if(!line) continue;
            let retained=0,total=0,noise=0;
            for(let x=line.left;x<line.left+line.width;x++) for(let y=3;y<37;y++){
                const i=y*WIDTH+x;
                if(y<9||y>30) noise+=ink[i];
                else {
                    const stroke=Math.min(original[i],original[i-WIDTH],original[i+WIDTH]);
                    retained+=Math.min(ink[i],stroke);
                    total+=stroke;
                }
            }
            const quality=retained/(total+noise+1);
            if(quality>.23) {
                const clipped=ink.map((value,i)=>Math.abs(Math.floor(i/WIDTH)-19.5)>11 ? 0 : value);
                variants.push({line:{...line,ink:clipped},quality,peaks:[],source:ink===original?'ink':'directional'});
            }
        }
        return variants.sort((a,b)=>b.quality-a.quality);
    }

    function strokeBounds(ink) {
        const projection=new Float32Array(WIDTH);
        for(let x=40;x<440;x++) for(let y=9;y<=30;y++) projection[x]+=ink[y*WIDTH+x]/22;
        const sorted=projection.slice(64,410).sort();
        const threshold=sorted[86]+(sorted[320]-sorted[86])*.3;
        if(sorted[320]-sorted[86]<6) return null;
        const runs=[];
        for(let x=64;x<414;x++) {
            if(projection[x]<threshold) continue;
            const start=x;
            while(x<414 && projection[x]>=threshold) x++;
            if(x-start>=2) runs.push({start,end:x});
        }
        let best=0,left,right;
        for(let i=0;i<runs.length;i++){
            let mass=0;
            for(let j=i;j<runs.length;j++){
                const a=runs[i].start,b=runs[j].end;
                if(b-a>250 || (j>i && runs[j].start-runs[j-1].end>17)) break;
                for(let x=runs[j].start;x<b;x++) mass+=projection[x]-threshold;
                if(b-a<115 || b<225 || j-i<5) continue;
                const score=mass*Math.exp(-(((b-316)/100)**2)-(((b-a-168)/47)**2));
                if(score>best){best=score;left=a;right=b;}
            }
        }
        if(!best) return null;
        const levels=[];
        for(let x=left;x<right;x++) for(let y=9;y<=30;y++) levels.push(ink[y*WIDTH+x]);
        levels.sort((a,b)=>a-b);
        const high=levels[Math.floor(levels.length*.91)];
        if(high<10) return null;
        return {ink,high,left:left-6,width:right-left+12,runs:runs.filter(r=>r.start>=left&&r.end<=right)};
    }

    function gridLines(band) {
        const lines=[];
        const gray=new Float32Array(WIDTH*band.height);
        for (const channel of [-1,0,1,2]) {
            for(let i=0;i<gray.length;i++){
                const j=i*4;
                gray[i]=channel<0?(band.data[j]+2*band.data[j+1]+band.data[j+2])/4:band.data[j+channel];
            }
            const {pixels,peaks}=filterGrid(gray,WIDTH,band.height);
            const row=findRow(band,false,undefined,true,true,pixels);
            if (!row) continue;
            const line=isolateNumber(suppressPattern(row),false,true);
            if (!line || line.width<120) continue;
            lines.push({line,source:['spectral','red','green','blue'][channel+1],peaks});
        }
        return [...framedInk(band),...lines];
    }

    function segmentCanvas(line,part) {
        const {ink,high,left,width}=line;
        const projection=new Float32Array(WIDTH);
        for (let x=left;x<left+width;x++) {
            for (let y=8;y<32;y++) projection[x]+=Math.max(0,Math.min(1,ink[y*WIDTH+x]/high)-.28);
        }
        // 양끝의 반사점은 제외하고 실제 세로획 사이의 빈 열을 고른다.
        const edge=Math.max(...projection)*.22;
        let start=left+4,end=left+width-4;
        while (start<end-80 && projection[start]<edge) start++;
        while (end>start+80 && projection[end-1]<edge) end--;
        const runs=line.runs;
        if(runs?.length){
            start=runs[0].start;
            end=runs.at(-1).end;
        }
        const span=end-start;
        const gap=(ratio)=>{
            let best=Infinity,result=0;
            const center=start+Math.round(span*ratio),radius=Math.max(3,Math.round(span*.038));
            if(runs){
                for(let i=1;i<runs.length;i++){
                    const a=runs[i-1].end,b=runs[i].start;
                    const mid=Math.round((a+b)/2);
                    if(Math.abs(mid-center)>span*.075) continue;
                    const cost=Math.abs(mid-center)-Math.min(7,b-a)*.7;
                    if(cost<best){best=cost;result=mid;}
                }
                if(result) return result;
            }
            for(let dx=-radius;dx<=radius;dx++){
                const x=center+dx;
                const mass=Math.abs(dx)*.42+projection[x]+projection[x-1];
                if(mass<best){best=mass;result=x;}
            }
            return result;
        };
        // 일반적인 4글자 팩 코드 기준. 신뢰가 낮은 구간은 추천 근거로 쓰지 않는다.
        const serial=gap(.715);
        const language=gap(.505);
        const pack=gap(.435);
        const [l,r]=part==='serial'?[serial,end+3]:part==='language'?[language,serial]:[start-3,pack];
        return numberCanvas({...line,left:l,width:r-l},1,false);
    }

    async function readGrid(band,reader,stopped,setStage,diagnostic) {
        const variants=gridLines(band);
        const parts={pack:[],language:[],serial:[]};
        if (diagnostic) {
            diagnostic.channels=[];
            diagnostic.segments=parts;
        }
        const votes=new Map();
        for(const variant of variants) {
            setStage(variant.source);
            const result=await Promise.race([reader.recognize(numberCanvas(variant.line,1,false,true)),stopped]);
            if (!result) return null;
            const text=result.data.text.replace(/\s/g,'');
            const number=numberFromText(text);
            variant.confidence=result.data.confidence || 0;
            if (number && /^[A-Z0-9]{2,10}-[A-Z]{2}\d{3}$/.test(number)) {
                // 같은 잉크 영상의 보정 전후 결과는 한 표로 센다.
                if(!votes.has(number)) votes.set(number,new Set());
                votes.get(number).add(variant.quality ? 'ink' : variant.source);
            }
            if (diagnostic) diagnostic.channels.push({source:variant.source,peaks:variant.peaks.slice(0,4),
                text:/^[A-Z0-9-]{1,24}$/.test(text)?text:null,confidence:variant.confidence});
        }
        variants.sort((a,b)=>(b.confidence+20*(b.quality||0))-(a.confidence+20*(a.quality||0)));
        // 구간별 문자열은 직접 이어 붙여 자동 입력하지 않는다.
        if (variants.length) {
            try {
                for(const [part,allowed,valid] of [
                    ['pack',alphabet.slice(0,-1),/^[A-Z0-9]{2,10}$/],
                    ['language','ABCDEFGHIJKLMNOPQRSTUVWXYZ',/^[A-Z]{2}$/],
                    ['serial','0123456789',/^\d{3}$/]
                ]) {
                    setStage(part);
                    if (!await Promise.race([reader.setParameters({tessedit_char_whitelist:allowed}),stopped])) return null;
                    for(const {line} of variants.slice(0,2)) {
                        const result=await Promise.race([reader.recognize(segmentCanvas(line,part)),stopped]);
                        if (!result) return null;
                        const value=result.data.text.replace(/\s/g,'');
                        if (valid.test(value)) parts[part].push(value);
                    }
                }
            } finally {
                await Promise.race([reader.setParameters({tessedit_char_whitelist:alphabet}),stopped]);
            }
        }
        const number=votes.size===1 && [...votes.values()][0].size>=2 ? [...votes.keys()][0] : null;
        return {variants,parts,number};
    }

    function weighSegments(candidates,parts) {
        if (!parts) return;
        const confirmed=['pack','language','serial'].filter(key=>parts[key].length>=2 && new Set(parts[key]).size===1);
        if (confirmed.length<2) return;
        const supported=candidates.filter(c=>c.parts && !c.blocked && c.score>=.71 &&
            confirmed.every(key=>c[key]===parts[key][0]));
        if (supported.length!==1) return;
        const best=supported[0];
        for (const c of candidates) {
            if(c.index!==best.index || !c.parts || c.blocked || c.score>best.score+.03) continue;
            if(confirmed.some(key=>c[key]!==best[key])) c.score*=.92;
        }
    }

    function isolateNumber(pixels, pendulum, retry = false) {
        const ink = new Float32Array(pixels.length);
        const columns = new Float32Array(WIDTH);
        // 주변 배경보다 어두운 획만 남겨 카드 바탕색과 조명 차이를 줄인다.
        for (let x = 0; x < WIDTH; x++) {
            for (let y = 0; y < ROW_HEIGHT; y++) {
                let background = 0;
                for (let k = -14; k <= 14; k += 2) {
                    const col = Math.max(0, Math.min(WIDTH-1,x+k));
                    background = Math.max(background, pixels[y*WIDTH+col]);
                }
                const i = y*WIDTH+x;
                ink[i] = Math.max(0, background-pixels[i]-6);
                if (y >= 8 && y < ROW_HEIGHT-8) columns[pendulum ? WIDTH-1-x : x] += ink[i];
            }
        }
        // 양끝의 여백이 뚜렷한 구간을 선택한다. 누적합으로 각 구간을 상수 시간에 검사한다.
        const sums = new Float64Array(WIDTH+1);
        for (let x = 0; x < WIDTH; x++) sums[x+1] = sums[x]+columns[x];
        let best = 0, left, right;
        for (let start = 52; start < 325; start += 2) {
            for (let end = Math.max(242,start+88); end < Math.min(433,start+310); end++) {
                const margin = sums[start]-sums[start-17] + sums[end+18]-sums[end+1];
                const score = (sums[end+1]-sums[start])/Math.pow(end-start,.75) - margin/32;
                if (score > best) { best = score; left = start; right = end; }
            }
        }
        if (left === undefined) return null;
        const mean = (sums[right+1]-sums[left])/(right-left+1);
        const threshold = mean*(retry ? .27 : .6);
        while (right-left > 80 && columns[left] < threshold) left++;
        while (right-left > 80 && columns[right] < threshold) right--;
        if (retry) {
            // C의 왼쪽 곡선이나 끝의 가느다란 1이 분리된 경우 한 글자 폭만 더 탐색한다.
            const short = right-left < 160;
            const extend = (start,dir) => {
                const gap = short && dir < 0 ? 14 : 19;
                const level = mean*(short && dir < 0 ? .5 : .34);
                let end = start;
                for (let d = 1; d <= 34; d++) {
                    const x = start+d*dir;
                    if (Math.abs(x-end)>gap || x<9 || x>=WIDTH-9) break;
                    if (columns[x]>level) end = x;
                }
                return end;
            };
            left = extend(left,-1);
            right = extend(right,1);
        }
        if (pendulum) [left,right] = [WIDTH-1-right,WIDTH-1-left];
        const levels = new Uint32Array(256);
        for (let y = 4; y < ROW_HEIGHT-4; y++) {
            for (let x = left; x <= right; x++) levels[Math.round(ink[y*WIDTH+x])]++;
        }
        let limit = .94*(ROW_HEIGHT-8)*(right-left+1), high = 0;
        while (high < 255 && (limit -= levels[high]) >= 0) high++;
        if (high < 10) return null;
        return { ink, high, left:left-6, width:right-left+13 };
    }

    function numberCanvas({ink, high, left, width}, scale, sharpen, extended = false) {
        const canvas = document.createElement('canvas');
        canvas.width = width+32;
        const inset = extended ? 0 : 4;
        const height = ROW_HEIGHT-2*inset;
        canvas.height = height+32;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = 'white';
        ctx.fillRect(0,0,canvas.width,canvas.height);
        const image = ctx.createImageData(width,height);
        const tone = i => Math.min(1,ink[i]/high);
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const i = (y+inset)*WIDTH+left+x, j = 4*(y*width+x);
                let value = tone(i);
                if (sharpen && y >= 2 && y < height-2) {
                    value = value*2.5-.375*(tone(i-2)+tone(i+2)+tone(i-2*WIDTH)+tone(i+2*WIDTH));
                }
                image.data[j] = image.data[j+1] = image.data[j+2] = 255*(1-(value-.18)*1.2);
                image.data[j+3] = 255;
            }
        }
        ctx.putImageData(image,16,16);
        if (scale === 1) return canvas;
        const resized = document.createElement('canvas');
        resized.width = canvas.width;
        resized.height = canvas.height*scale;
        resized.getContext('2d').drawImage(canvas,0,0,resized.width,resized.height);
        return resized;
    }

    // 전체 원본을 복제하지 않고 번호 띠를 포함하는 사각형만 읽는다.
    function extractNumber(image, map, strip, inverted, ratio = 86/59) {
        const { x, y, width, height } = strip;
        const corners = [[x,y], [x+width,y], [x+width,y+height], [x,y+height]]
            .map(([u,v]) => inverted ? map(1-u, 1-v) : map(u,v));
        const xs = corners.map(p => p.x), ys = corners.map(p => p.y);
        const left = Math.floor(Math.min(...xs)), top = Math.floor(Math.min(...ys));
        const w = Math.ceil(Math.max(...xs)) - left, h = Math.ceil(Math.max(...ys)) - top;
        if (!w || !h || w*h > 6000000) return null;
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(image, left, top, w, h, 0, 0, w, h);
        const source = ctx.getImageData(0, 0, w, h);
        const quad = corners.map(p => ({ x: p.x-left, y: p.y-top }));
        return root.PhotoCardGeometry.sampleQuad(source, quad, WIDTH, Math.round(WIDTH*height*ratio/width));
    }

    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-';

    // 영역별 판독 근거는 선택 화면에서만 사용한다. 배열을 복사하거나 직렬화하면 전달되지 않는다.
    const evidence = new WeakMap();
    const partialReads = new WeakMap();

    function compatible(read, number) {
        if (read.length !== number.length || !/^[A-Z0-9]{2,10}-[A-Z]{0,2}\d{3}$/.test(number)) return false;
        const similar = { '1':'ILT', '0':'O', L:'1', I:'1T', O:'0', U:'0', S:'5', B:'8', Z:'2' };
        let changes = 0;
        for (let i = 0; i < read.length; i++) {
            if (read[i] === number[i]) continue;
            if (!similar[read[i]]?.includes(number[i])) return false;
            if (number[i] === 'T' && i > number.indexOf('-')) return false;
            changes++;
        }
        return changes <= 4 && read.length-1-changes >= 4;
    }

    // 같은 글자 수와 하이픈 위치가 확인된 후보만 사진 속 획과 대조한다.
    function matchesShape(number, {ink, high, left, width}) {
        const canvas = document.createElement('canvas');
        canvas.width = 540;
        canvas.height = 50;
        const ctx = canvas.getContext('2d');
        ctx.font = '40px "Times New Roman", serif';
        const metrics = ctx.measureText(number);
        const w = Math.ceil(metrics.actualBoundingBoxLeft+metrics.actualBoundingBoxRight);
        const span = width-13;
        if (w/span < .72 || w/span > 1.48) return false;
        ctx.fillText(number,metrics.actualBoundingBoxLeft,40);
        const data = ctx.getImageData(0,0,w,50).data;
        const tone = i => Math.min(1,ink[i]/high);
        // 기준선 상하 2px, 좌우 잘림 6px까지 허용하고 정규화한 내적으로 비교한다.
        for (const offset of [0,-2,2,-1,1]) {
            for (let a = -6; a <= 6; a += 2) for (let b = -6; b <= 6; b += 2) {
                let aa = 0, ab = 0, bb = 0;
                for (let x = 0; x < w; x += 2) {
                    const col = Math.round(left+6+a+(span+b-a)*x/w);
                    for (let y = 14; y < 41; y += 3) {
                        const i = (y-8+offset)*WIDTH+col, j = (y*w+x)*4+3;
                        const v = tone(i)+(tone(i-1)+tone(i+1))*.5;
                        const z = data[j]+(data[j-4]+data[j+4])*.5;
                        aa += v*v;
                        ab += v*z;
                        bb += z*z;
                    }
                }
                if (aa && bb && ab/Math.sqrt(aa*bb) >= .71) return true;
            }
        }
        return false;
    }

    function confirmNumber(readings, numbers) {
        const lines = evidence.get(readings);
        if (!lines) return null;
        const candidates = [...new Set(numbers)].filter(number =>
            lines.some(({texts}) => texts.some(text => compatible(text,number))));
        if (candidates.length !== 1) return null;
        const [number] = candidates;
        return lines.some(({texts,line}) => texts.some(text => compatible(text,number))
            && matchesShape(number,line)) ? number : null;
    }

    // 하이픈을 임의로 삽입하지 않고 실제 수록 번호의 접두어·언어·자릿수로 제한한다.
    function compactFits(text, number) {
        const parts = /^([A-Z0-9]{2,10})-([A-Z]{2})(\d{3})$/.exec(number);
        if (!parts || !/^[A-Z0-9]+$/.test(text) || text.length !== number.length-1) return false;
        if (!text.startsWith(parts[1]+parts[2])) return false;
        const digits = text.slice(-3);
        const similar = { O:'0', U:'0', I:'1', L:'1', S:'5', B:'8', Z:'2' };
        let unknown = 0;
        for (let i=0;i<3;i++) {
            if ((similar[digits[i]] || digits[i]) === parts[3][i]) continue;
            if (/\d/.test(digits[i]) || similar[digits[i]] || ++unknown>1) return false;
        }
        return /\d/.test(digits);
    }

    function compactMatch(readings,choices) {
        const lines = (evidence.get(readings) || []).filter(entry=>entry.compact);
        if (!lines.length) return [];
        const candidates = choices.flatMap(option=>option.numbers
            .filter(number=>lines.some(line=>line.texts.some(text=>compactFits(text,number))))
            .map(number=>({option,number})));
        if (candidates.length!==1) return [];
        const {number} = candidates[0];
        const full = number.replace('-','');
        return lines.some(({line,texts})=>texts.some(text=>compactFits(text,number)) &&
            (texts.filter(text=>text===full).length>=2 || matchesShape(number,line))) ? candidates : [];
    }

    // 먼저 세 후보 전체에서 정확한 판독을 찾는다. 보정값은 정확한 판독보다 우선하지 않는다.
    function matchCandidates(readings, options) {
        const choices = options.slice(0,3);
        const exact = choices.flatMap(option => option.numbers.filter(n => readings.includes(n))
            .map(number => ({option,number})));
        let matches = exact.length ? exact : choices.map(option => ({
            option, number:confirmNumber(readings,option.numbers),
        })).filter(match => match.number);
        if (!matches.length) matches = compactMatch(readings,choices);
        if (!matches.length) return null;
        const [first] = matches;
        if (matches.some(m => m.option.cid !== first.option.cid || m.number !== first.number)) return {conflict:true};
        const usable = matches.filter(m => !m.option.blocked.has(m.number));
        // 같은 번호의 수록이나 원화가 여러 개면 자동 입력을 보류한다.
        if (usable.length !== 1) return {index:first.option.index,number:null};
        return {index:usable[0].option.index,number:first.number};
    }

    // 번호 한 줄에서 같은 간격으로 80열, 9행의 획을 비교한다.
    const sampleColumns = 80;
    function normalizeVector(vector) {
        let sum = 0;
        for (const value of vector) sum += value*value;
        if (!sum) return;
        const norm = Math.sqrt(sum);
        for (let i = 0; i < vector.length; i++) vector[i] /= norm;
    }

    function numberTemplate(ctx, number) {
        const metrics = ctx.measureText(number);
        const width = Math.ceil(metrics.actualBoundingBoxLeft+metrics.actualBoundingBoxRight);
        if (!width || width > ctx.canvas.width) return null;
        ctx.clearRect(0,0,ctx.canvas.width,50);
        ctx.fillText(number,metrics.actualBoundingBoxLeft,40);
        const data = ctx.getImageData(0,0,width,50).data;
        const vector = new Float32Array(sampleColumns*9);
        for (let x = 0, k = 0; x < sampleColumns; x++) {
            const col = Math.round(x*(width-1)/(sampleColumns-1));
            for (let y = 14; y < 41; y += 3) {
                const i = (y*width+col)*4+3;
                vector[k++] = data[i]+.5*((col ? data[i-4] : 0)+(col<width-1 ? data[i+4] : 0));
            }
        }
        normalizeVector(vector);
        const parts = /^([A-Z0-9]{2,10})-([A-Z]{2})(\d{3})$/.exec(number);
        if (!parts) return {width,vector};
        const [,pack,language,serial] = parts;
        const boundary = text => 9*Math.round(sampleColumns*ctx.measureText(text).width/metrics.width);
        return {width,vector,pack,language,serial,
            cuts:[boundary(pack),boundary(pack+'-'),boundary(pack+'-'+language)]};
    }

    function segmentScore(template,sample,from,to) {
        let aa=0, bb=0, ab=0;
        for (let i=from;i<to;i++) {
            aa+=template[i]*template[i];
            bb+=sample[i]*sample[i];
            ab+=template[i]*sample[i];
        }
        return aa && bb ? Math.min(1,ab/Math.sqrt(aa*bb)) : 0;
    }

    function compareLine({ink,high,left,width}, candidates, source='standard') {
        const span = width-13;
        // 같은 카드에서 넓게 뽑은 띠의 글자는 일반 띠보다 작다.
        const framed=source==='ink'||source==='directional';
        const scale=framed ? strips[0].width/wideStrip.width : 1;
        const possible = candidates.filter(c => c.width*scale/span >= .72 && c.width*scale/span <= 1.48);
        if (!possible.length) return;
        const tone = i => Math.min(1,ink[i]/high);
        const vector = new Float32Array(sampleColumns*9);
        const offsets=framed ? [-6,-3,0,3,6] : [-4,0,4];
        for (const dy of [0,-2,2]) for (const a of offsets) for (const b of offsets) {
            for (let x = 0, k = 0; x < sampleColumns; x++) {
                const col = Math.round(left+6+a+(span+b-a)*x/(sampleColumns-1));
                for (let y = 6; y < 33; y += 3) {
                    const i = (Math.round(19+(y-19)*scale)+dy)*WIDTH+col;
                    vector[k++] = tone(i)+.5*(tone(i-1)+tone(i+1));
                }
            }
            normalizeVector(vector);
            for (const candidate of possible) {
                let dot = 0;
                for (let k = 0; k < vector.length; k++) dot += candidate.vector[k]*vector[k];
                if (dot<=candidate.score) continue;
                candidate.score = Math.min(1,dot);
                candidate.source = source;
                if (candidate.cuts) {
                    const [a,b,c]=candidate.cuts;
                    candidate.parts = [
                        segmentScore(candidate.vector,vector,0,a),
                        segmentScore(candidate.vector,vector,b,c),
                        segmentScore(candidate.vector,vector,c,vector.length)
                    ];
                }
            }
        }
    }

    // 반복된 팩·언어 단서가 있고 같은 카드의 같은 일련번호끼리 경합할 때만 언어를 구분한다.
    // 전체 모양 점수는 올리지 않는다. 다른 카드, 중복 수록, 낮은 점수는 그대로 보류한다.
    function combineEvidence(candidates,reads) {
        const texts=[...new Set(reads.map(s=>s.replace(/-/g,'')))];
        for (const c of candidates) {
            c.shapeScore=c.score;
            if (!c.parts) continue;
            const local=.4*c.parts[0]+.25*c.parts[1]+.35*c.parts[2];
            c.score=Math.min(c.score,.75*c.score+.25*local);
            const prefix=c.pack+c.language;
            c.votes=texts.filter(t=>t.startsWith(prefix) && t.length>prefix.length && t.length<=prefix.length+4).length;
        }
        const supported=candidates.filter(c=>c.votes>=2);
        if (new Set(supported.map(c=>c.pack+'-'+c.language)).size!==1) return;
        const best=Math.max(0,...candidates.map(c=>c.score));
        const strong=supported.filter(c=>!c.blocked && c.score>=.71 && best-c.score<.03 &&
            c.parts[0]>=.62 && c.parts[1]>=.45 && c.parts[2]>=.60);
        if (strong.length!==1) return;
        const target=strong[0];
        for (const c of candidates) {
            if (c.index===target.index && c.pack===target.pack && c.serial===target.serial &&
                c.language!==target.language && !c.votes && !c.blocked) c.score*=.9;
        }
    }

    function bestSuggestion(candidates, diagnostic) {
        const [first,second] = candidates.sort((a,b) => b.score-a.score);
        const gap = second ? first.score-second.score : null;
        const reason = !first ? 'no-template' : !first.score ? 'no-line' : first.blocked ? 'blocked'
            : first.score < .71 ? 'low-score' : second && gap < .03 ? 'close' : 'suggested';
        if (diagnostic) {
            const scores = [];
            for (let index=0;index<3;index++) {
                for (const c of candidates.filter(c=>c.index===index).slice(0,5)) {
                    scores.push({rank:index+1,number:c.number,score:+c.score.toFixed(6),blocked:!!c.blocked,
                        source:c.source,shapeScore:c.shapeScore,pack:c.parts?.[0],language:c.parts?.[1],
                        serial:c.parts?.[2],votes:c.votes});
                }
            }
            diagnostic.comparison = {reason,gap:gap===null ? null : +gap.toFixed(6),scores:scores.sort((a,b)=>b.score-a.score)};
        }
        if (reason!=='suggested') return null;
        return {index:first.index,number:first.number};
    }

    async function suggestNumber(image, polygon, options, signal, diagnostic, readings=[]) {
        const {cardQuad,projectiveMap} = root.PhotoCardGeometry;
        const map = projectiveMap(cardQuad(polygon,image.naturalWidth,image.naturalHeight));
        const ctx = document.createElement('canvas').getContext('2d',{willReadFrequently:true});
        ctx.canvas.width = 580;
        ctx.canvas.height = 50;
        ctx.font = '40px "Times New Roman", serif';
        const candidates = [];
        let start = performance.now();
        const yieldFrame = async () => {
            await new Promise(resolve => setTimeout(resolve,0));
            start = performance.now();
        };
        for (const option of options.slice(0,3)) {
            for (const number of option.numbers) {
                if (performance.now()-start > 12) await yieldFrame();
                if (signal.aborted) return null;
                const template = numberTemplate(ctx,number);
                if (template) candidates.push({...template,index:option.index,number,score:0,blocked:option.blocked.has(number)});
            }
        }
        if (!candidates.length) return bestSuggestion(candidates,diagnostic);
        for (const inverted of [false,true]) {
            for (const strip of [...strips,shiftedStrip]) {
                const band = extractNumber(image,map,strip,inverted);
                if (!band) continue;
                for (const channel of strip.pendulum ? [undefined] : [undefined,0,2]) {
                    if (performance.now()-start > 12) await yieldFrame();
                    if (signal.aborted) return null;
                    const row = findRow(band,strip.pendulum,channel,strip===shiftedStrip);
                    const line = row && isolateNumber(row,strip.pendulum,strip===shiftedStrip);
                    if (line) compareLine(line,candidates);
                }
            }
        }
        if (signal.aborted) return null;
        const refined = refinedLine(image,map);
        if (refined) {
            compareLine(refined,candidates,'refined');
            compareLine({...refined,high:refined.high*.75},candidates,'refined');
        }
        const region=patternLine(image,map);
        if (region) {
            const {row,line}=region;
            const sorted=row.slice().sort();
            const white=sorted[Math.floor(sorted.length*.9)];
            const high=white-sorted[Math.floor(sorted.length*.1)];
            if (high>8) compareLine({...line,ink:row.map(value=>Math.max(0,white-value)),high},candidates,'plain');
            compareLine(line,candidates,'pattern');
        }
        for (const {line,source} of extraLines.get(readings) || []) {
            if (signal.aborted) return null;
            compareLine(line,candidates,source);
        }
        combineEvidence(candidates,partialReads.get(readings) || readings);
        weighSegments(candidates,segmentReads.get(readings));
        return bestSuggestion(candidates,diagnostic);
    }

    // 번호 끝의 숫자와 닮은 문자는 좁은 영역에서 실제로 재판독된 경우에만 대조한다.
    function suffixCandidate(readings, digits) {
        const similar = { O:'0', U:'0', I:'1', L:'1', S:'5', B:'8', Z:'2' };
        const votes = new Map();
        for (const number of readings) {
            if (!/^[A-Z0-9]{2,10}-[A-Z]{0,2}[A-Z0-9]{3}$/.test(number)) continue;
            // 예: KRA03처럼 영문 세 글자 뒤에 두 자리 숫자가 오는 판본.
            const tail = number.split('-')[1];
            const size = tail.length === 5 && /^[A-Z]{3}/.test(tail) && !similar[tail[2]] ? 2 : 3;
            const suffix = number.slice(-size);
            if (!/\d/.test(suffix) || !/[A-Z]/.test(suffix)) continue;
            const expected = Array.from(suffix, c => similar[c] || c).join('');
            if (!/^\d+$/.test(expected)) continue;
            const candidate = number.slice(0,-size) + expected;
            votes.set(candidate,(votes.get(candidate) || 0)+1);
        }
        const candidates = [...votes].filter(([,count]) => count >= 2);
        if (candidates.length !== 1) return null;
        const candidate = candidates[0][0];
        if (digits === undefined) return candidate;
        const size = /-[A-Z]{3}\d{2}$/.test(candidate) ? 2 : 3;
        const valid = digits.filter(value => value.length === size && /^\d+$/.test(value));
        return valid.length >= 2 && valid.every(value => candidate.endsWith(value)) ? candidate : null;
    }

    // 끝 세 자리가 전부 문자로 읽히면 치환만으로 확정하지 않는다.
    function letterTail(readings, digits) {
        const repeated = [...new Set(readings.filter((text,i) =>
            /^[A-Z]{2,10}-[A-Z]{2}[OUILSBZ]{3}$/.test(text) && readings.indexOf(text) < i))];
        if (repeated.length !== 1) return null;
        const [text] = repeated;
        if (!digits) return text;
        const valid = digits.filter(d => /^\d{3}$/.test(d));
        if (valid.length < 2 || new Set(valid).size !== 1) return null;
        const similar = { O:'0', U:'0', I:'1', L:'1', S:'58', B:'8', Z:'2' };
        return [...text.slice(-3)].every((c,i) => similar[c].includes(valid[0][i]))
            ? text.slice(0,-3)+valid[0] : null;
    }

    function keepCompact(lines,line,texts) {
        const compact = texts.map(s=>s.replace(/\s/g,'')).filter(s=>/^[A-Z0-9]{7,15}$/.test(s) && /[A-Z]/.test(s) && /\d/.test(s));
        if (compact.length) lines.push({line,texts:compact,compact:true});
    }

    async function readNumber(worker, line, stopped, lines, retry = false, fullHeight = false) {
        const readings = [];
        const letters = [];
        const normal = numberCanvas(line,1,false,fullHeight);
        const attempts = fullHeight ? [[1,false],[1.1,false],[.9,false]] : retry ? [[1,false],[.77,false],[1.3,false]]
            : [[1,false],[.85,false],[1.25,false],[1,true],[1.5,false]];
        for (const [scale, sharpen] of attempts) {
            const input = scale === 1 && !sharpen ? normal : numberCanvas(line,scale,sharpen,fullHeight);
            const result = await Promise.race([worker.recognize(input), stopped]);
            if (!result) return null;
            const number = numberFromText(result.data.text);
            if (!number) {
                letters.push(result.data.text.trim());
                continue;
            }
            const repeat = readings.includes(number);
            readings.push(number);
            if (repeat && /-[A-Z]{0,2}\d{3}$/.test(number)) break;
        }
        keepCompact(lines,line,letters);
        if (!retry && !suffixCandidate(readings) && readings.some(value => /-[A-Z]{0,2}[A-Z0-9]{3}$/.test(value))
            && !readings.some(value => /-[A-Z]{0,2}\d{3}$/.test(value))) {
            const result = await Promise.race([worker.recognize(numberCanvas(line,.79,false)), stopped]);
            if (!result) return null;
            const number = numberFromText(result.data.text);
            if (number) readings.push(number);
        }
        // I와 J는 기준선 아래 획이 잘리면 구분하기 어렵다.
        if (!retry && readings.some(value => /^[A-Z0-9]*[IJ][A-Z0-9]*-/.test(value))) {
            for (const scale of [.79,.93]) {
                const extended = numberCanvas(line,scale,false,true);
                const result = await Promise.race([worker.recognize(extended), stopped]);
                if (!result) return null;
                const number = numberFromText(result.data.text);
                if (number) readings.push(number);
            }
        }
        const candidate = readings.length ? suffixCandidate(readings) : letterTail(letters);
        if (candidate && !readings.includes(candidate)) {
            const digits = [];
            try {
                if (!await Promise.race([worker.setParameters({ tessedit_char_whitelist:'0123456789' }), stopped])) return null;
                const widths = /-[A-Z]{3}\d{2}$/.test(candidate) ? [38,42,46] : [58,62,66];
                for (const width of widths) {
                    const input = document.createElement('canvas');
                    input.width = width+32;
                    input.height = normal.height*1.15;
                    const ctx = input.getContext('2d');
                    ctx.fillStyle = 'white';
                    ctx.fillRect(0,0,input.width,input.height);
                    ctx.drawImage(normal,normal.width-22-width,0,width+4,normal.height,16,0,width+4,input.height);
                    const result = await Promise.race([worker.recognize(input), stopped]);
                    if (!result) return null;
                    digits.push(result.data.text.trim());
                }
                const confirmed = readings.length ? suffixCandidate(readings,digits) : letterTail(letters,digits);
                if (confirmed) readings.push(confirmed);
            } finally {
                await Promise.race([worker.setParameters({ tessedit_char_whitelist:alphabet }), stopped]);
            }
        }
        return [...new Set(readings)];
    }

    // 설명문이나 테두리가 더 진한 사진은 그림과 효과란 사이의 좁은 띠를 다시 정렬한다.
    function refinedLine(image,map) {
        const strip = {x:.59, y:.64, width:.36, height:.16};
        const band = extractNumber(image,map,strip,false);
        if (!band) return null;
        const pixels = findRow(band,false,undefined,true,true);
        if (!pixels) return null;
        const line = isolateNumber(pixels,false,true);
        if (!line || line.width < 115) return null;
        // 각 행의 밝은 바탕을 기준으로 명암을 펴서 가는 획과 양끝 문자를 살린다.
        const {left,width,ink}=line;
        const shades=[];
        for (let y=0;y<ROW_HEIGHT;y++) {
            const start=y*WIDTH+left;
            const row=pixels.slice(start,start+width).sort();
            const base=row[Math.floor(width*.85)];
            for (let i=start;i<start+width;i++) {
                ink[i]=Math.max(0,base-pixels[i]);
                if (y>=8 && y<32) shades.push(ink[i]);
            }
        }
        shades.sort((a,b)=>a-b);
        line.high=Math.max(6,shades[Math.floor(shades.length*.95)]);
        return line;
    }

    function patternLine(image,map) {
        const band=extractNumber(image,map,{x:.59,y:.64,width:.36,height:.16},false);
        if (!band) return null;
        const pixels=new Float32Array(WIDTH*band.height);
        for (let i=0;i<pixels.length;i++) {
            pixels[i]=(band.data[4*i]+2*band.data[4*i+1]+band.data[4*i+2])/4;
        }
        // 번호 줄을 고르기 전에 가공 무늬를 제거해 격자선을 글자 중심으로 잡지 않도록 한다.
        const clean=findRow(band,false,undefined,true,true,suppressPattern(pixels));
        if (!clean) return null;
        function align(center) {
            const row=new Float32Array(clean.length);
            row.alignment={...clean.alignment,row:center};
            const {slope,pivot}=row.alignment;
            for (let x=0;x<WIDTH;x++) {
                const top=Math.round(center+slope*(x-pivot))-ROW_HEIGHT/2;
                for (let y=0;y<ROW_HEIGHT;y++) row[y*WIDTH+x]=pixels[(top+y)*WIDTH+x];
            }
            return row;
        }
        // 가공 폭이 짧을 때는 정렬된 줄 안에서 배경을 다시 추정하고 글자 획의 중심을 맞춘다.
        let row=align(clean.alignment.row);
        let line=isolateNumber(suppressPattern(row),false,true);
        if (!line || line.width<115) return null;
        let sum=0, moment=0;
        for (let y=0;y<ROW_HEIGHT;y++) {
            for (let x=line.left+6;x<line.left+line.width-6;x++) {
                const value=Math.max(0,Math.min(1,line.ink[y*WIDTH+x]/line.high)-.35);
                sum+=value;
                moment+=value*y;
            }
        }
        const offset=sum ? Math.round(moment/sum-19.5) : 0;
        if (Math.abs(offset)>=2 && Math.abs(offset)<=10) {
            const next=align(clean.alignment.row+offset);
            const centered=isolateNumber(suppressPattern(next),false,true);
            if (centered && centered.width>=115) {row=next;line=centered;}
        }
        return {band,row,line};
    }

    function plainLine(row,line) {
        const canvas=document.createElement('canvas');
        canvas.width=line.width+32;
        canvas.height=ROW_HEIGHT+32;
        const ctx=canvas.getContext('2d');
        ctx.fillStyle='white';
        ctx.fillRect(0,0,canvas.width,canvas.height);
        const pixels=ctx.createImageData(line.width,ROW_HEIGHT);
        for(let y=0;y<ROW_HEIGHT;y++) for(let x=0;x<line.width;x++) {
            const i=(y*line.width+x)*4;
            pixels.data[i]=pixels.data[i+1]=pixels.data[i+2]=row[y*WIDTH+line.left+x];
            pixels.data[i+3]=255;
        }
        ctx.putImageData(pixels,16,16);
        return canvas;
    }

    async function retryNumber(image, map, worker, stopped, lines) {
        // 우측 끝 번호와 위쪽으로 치우친 번호가 잘리지 않도록 탐색 띠를 옮긴다.
        const band = extractNumber(image,map,shiftedStrip,false);
        if (!band) return [];
        const row = findRow(band,false,undefined,true);
        const line = row && isolateNumber(row,false,true);
        if (!line) return [];
        const numbers = await readNumber(worker,line,stopped,lines,true);
        if (!numbers) return null;
        if (numbers.length) lines.push({line,texts:numbers});
        // 매우 짧은 설명문 조각만 잡혔다면 윗부분에서 다시 찾는다.
        if (!numbers.length && (line.width < 140 || line.left > WIDTH/2)) {
            const upper = findRow({...band,height:244},false,0,true);
            const alt = upper && isolateNumber(upper,false,true);
            if (alt) {
                const extra = await readNumber(worker,alt,stopped,lines,true);
                if (!extra) return null;
                if (extra.length) lines.push({line:alt,texts:extra});
                return extra;
            }
        }
        return numbers;
    }

    function batchTimeout(count) {
        return Math.min(120000, 20000 + Math.max(0,count-1)*8000);
    }

    // 첫 순회에서는 한 줄만 두 배율로 읽는다. 실패 영역의 방향·색상 재시도는 다음 순회로 넘긴다.
    async function basicRead(image,map,reader,stopped,values,lines) {
        for (const strip of strips) {
            const band = extractNumber(image,map,strip,false);
            if (!band) continue;
            const row = findRow(band,strip.pendulum);
            const line = row && isolateNumber(row,strip.pendulum);
            if (!line) continue;
            reader.before(band,row,line,'source');
            const texts = [];
            for (const scale of [1,.85]) {
                const result = await Promise.race([reader.recognize(numberCanvas(line,scale,false)),stopped]);
                if (!result) return false;
                const text = result.data.text;
                texts.push(text);
                const number = numberFromText(text);
                if (number && !values.includes(number)) values.push(number);
            }
            keepCompact(lines,line,texts);
            if (values.length) lines.push({line,texts:[...values]});
            const first = numberFromText(texts[0]);
            return Boolean(first && first===numberFromText(texts[1]) &&
                /^[A-Z0-9]*[A-Z]{2}[A-Z0-9]*-[A-Z]{0,2}\d{3}$/.test(first) && !/[1IJ]-/.test(first));
        }
        return false;
    }

    async function recognize(image, polygons, signal, diagnostics) {
        const results = polygons.map(() => []);
        const fragments = polygons.map(()=>new Set());
        if (!root.Worker || !root.WebAssembly || !root.PhotoCardGeometry || signal.aborted) return results;
        const base = location.origin + '/vendor/ocr';
        let worker, timer, stop;
        const stopped = new Promise(resolve => { stop = () => resolve(null); });
        signal.addEventListener('abort', stop, { once: true });
        let failure = 'error';
        timer = setTimeout(() => { failure = 'timeout'; stop(); }, batchTimeout(polygons.length));
        let closed = false;
        if (diagnostics) for (const item of diagnostics) item.ocr = 'pending';
        try {
            // 업로드한 사진은 브라우저 안에서만 OCR 처리한다.
            const ready = import('/vendor/ocr/tesseract.min.js').then(async () => {
                if (closed) return null;
                const engine = await root.Tesseract.createWorker('eng', 1, {
                    workerPath: base + '/worker.min.js', workerBlobURL: false,
                    corePath: base + '/tesseract-core-lstm.wasm.js',
                    langPath: base, gzip: false, cacheMethod: 'none', errorHandler: stop,
                });
                if (closed) { await engine.terminate(); return null; }
                worker = engine;
                await engine.setParameters({ tessedit_pageseg_mode: '7',
                    tessedit_char_whitelist: alphabet });
                return engine;
            });
            if (!await Promise.race([ready, stopped])) return results;
            const { cardQuad, projectiveMap } = root.PhotoCardGeometry;
            // 실패한 영역만 대기열 뒤에 한 번 추가해 뒤쪽 카드의 첫 판독을 보장한다.
            const queue = polygons.map((polygon,index)=>({polygon,index,basic:polygons.length>1}));
            for (const {polygon,index,basic} of queue) {
                if (signal.aborted || failure==='timeout') return results;
                const quad = cardQuad(polygon, image.naturalWidth, image.naturalHeight);
                const distance = (a,b) => Math.hypot(a.x-b.x, a.y-b.y);
                const width = Math.min(distance(quad[0],quad[1]), distance(quad[2],quad[3]));
                const item = diagnostics?.[index];
                if (item) {
                    item.width = Math.round(width);
                    item.ocr = width < 280 ? 'small' : 'running';
                }
                if (width < 280) continue;
                let wide;
                if (item?.capture && !item.inputs?.some(input=>input.stage==='wide')) {
                    try {
                        wide=extractNumber(image,projectiveMap(quad),wideStrip,false);
                        if (wide) item.capture(widePreview(wide),'wide');
                    } catch { /* 진단 캡처 실패 시 판독은 유지한다. */ }
                }
                let stage = basic ? 'basic' : 'normal';
                const reader = {
                    before(band,row,line,kind) {
                        if (item?.capture && !item.inputs?.some(input=>input.stage===kind)) {
                            item.capture(colorLine(band,row,line),kind);
                        }
                    },
                    setParameters: params => worker.setParameters(params),
                    async recognize(input) {
                        const capture = item?.capture?.(input,stage);
                        const result = await worker.recognize(input);
                        const text = result.data.text.replace(/\s/g,'');
                        if (stage!=='pack' && /^[A-Z0-9-]{5,20}$/.test(text)) fragments[index].add(text);
                        if (capture && /^[A-Z0-9-]{1,24}$/.test(text)) capture.text = text;
                        if (/^[A-Z0-9-]{1,24}$/.test(text) && item && item.raw.length < 32 && !item.raw.includes(text)) item.raw.push(text);
                        return result;
                    },
                };
                try {
                    const ratio = distance(quad[1],quad[2])/distance(quad[0],quad[1]);
                    const views = [{ map:projectiveMap(quad), regions:strips }];
                    // 위아래가 잘려 정사각형에 가까우면 장축만으로 방향을 정할 수 없다.
                    if (ratio < 1.12) {
                        const regions = [{ ...strips[0], y:.57, height:.32 }];
                        views.push({ map:projectiveMap([quad[3],...quad.slice(0,3)]), regions, ratio:1/ratio },
                            { map:projectiveMap(quad), regions, ratio });
                    }
                    const lines = [];
                    if (basic) {
                        evidence.set(results[index],lines);
                        if (await basicRead(image,views[0].map,reader,stopped,results[index],lines)) {
                            if (item) item.ocr = 'read';
                        } else queue.push({polygon,index,basic:false});
                        continue;
                    }
                    // 재판독이 중단돼도 첫 순회에서 얻은 단서는 남긴다.
                    const initial = results[index];
                    const detailed = initial.length ? [] : initial;
                    evidence.set(detailed,lines);
                    scan: for (const view of views) for (const inverted of [false, true]) {
                        for (const strip of view.regions) {
                            const band = extractNumber(image, view.map, strip, inverted, view.ratio);
                            if (!band) continue;
                            const row = findRow(band,strip.pendulum);
                            const line = row && isolateNumber(row,strip.pendulum);
                            if (!line) continue;
                            stage = inverted ? 'inverted' : strip.pendulum ? 'pendulum' : 'normal';
                            if (!inverted) reader.before(band,row,line,strip.pendulum?'source-left':'source');
                            const numbers = await readNumber(reader,line,stopped,lines);
                            if (!numbers) return results;
                            if (numbers.length) lines.push({line,texts:numbers});
                            for (const number of numbers) {
                                if (!detailed.includes(number)) detailed.push(number);
                            }
                            const complete = numbers.some(value => /-[A-Z]{0,2}\d{3}$/.test(value));
                            if (!strip.pendulum && numbers.length) {
                                const passes = complete ? (numbers.some(n => /[1I]-/.test(n)) ? [[0,1.1]] : [])
                                    : [[2,.75],[2,.77],[2,1.25],[0,1.12]];
                                const channels = new Map();
                                for (const [channel,scale] of passes) {
                                    if (!channels.has(channel)) {
                                        const pixels = findRow(band,false,channel);
                                        channels.set(channel,pixels && isolateNumber(pixels,false));
                                    }
                                    const alt = channels.get(channel);
                                    if (!alt) continue;
                                    const result = await Promise.race([reader.recognize(numberCanvas(alt,scale,false)),stopped]);
                                    if (!result) return results;
                                    const text = result.data.text.replace(/\s/g,'');
                                    if (/^[A-Z0-9]{2,10}-[A-Z0-9]{3,5}$/.test(text)) lines.push({line:alt,texts:[text]});
                                }
                            }
                            if (complete) break;
                        }
                        if (detailed.length) break scan;
                    }
                    // 접두 문자가 잘리면 숫자 부분만으로도 형식 검사를 통과할 수 있다.
                    const complete = n => /^[A-Z0-9]*[A-Z]{2}[A-Z0-9]*-[A-Z]{0,2}\d{3}$/.test(n);
                    if (!detailed.some(complete)) {
                        stage = 'shifted';
                        const extra = await retryNumber(image,views[0].map,reader,stopped,lines);
                        if (!extra) return results;
                        for (const n of extra) if (!detailed.includes(n)) detailed.push(n);
                    }
                    if (!detailed.some(complete)) {
                        const line = refinedLine(image,views[0].map);
                        for (const factor of [1,.75]) {
                            if (!line) break;
                            stage = factor===1 ? 'refined' : 'contrast';
                            const variant = {...line,high:line.high*factor};
                            const extra = await readNumber(reader,variant,stopped,lines,true,true);
                            if (!extra) return results;
                            if (extra.length) lines.push({line:variant,texts:extra});
                            for (const n of extra) if (!detailed.includes(n)) detailed.push(n);
                            if (extra.some(complete)) break;
                        }
                    }
                    if (!detailed.some(complete)) {
                        const region=patternLine(image,views[0].map);
                        if (region) {
                            const {band,row,line}=region;
                            reader.before(band,row,line,'source-pattern');
                            stage='plain';
                            const plain=await Promise.race([reader.recognize(plainLine(row,line)),stopped]);
                            if (!plain) return results;
                            const number=numberFromText(plain.data.text);
                            if (number && !detailed.includes(number)) detailed.push(number);
                            stage='pattern';
                            const extra=await readNumber(reader,line,stopped,lines,true,true);
                            if (!extra) return results;
                            if (extra.length) lines.push({line,texts:extra});
                            for (const n of extra) if (!detailed.includes(n)) detailed.push(n);
                        }
                    }
                    if (detailed.length) results[index] = detailed;
                    if (!results[index].some(complete)) {
                        const band=wide || extractNumber(image,views[0].map,wideStrip,false);
                        if (band) {
                            const grid=await readGrid(band,reader,stopped,value=>{stage=value;},item);
                            if (!grid) return results;
                            extraLines.set(results[index],grid.variants);
                            segmentReads.set(results[index],grid.parts);
                            if (grid.number && !results[index].includes(grid.number)) results[index].push(grid.number);
                        }
                    }
                    if (item) item.ocr = results[index].length ? 'read' : 'empty';
                } catch {
                    if (basic) queue.push({polygon,index,basic:false});
                    if (item) item.ocr = 'error';
                }
            }
        } catch { /* OCR을 사용할 수 없어도 기존 사진 등록은 계속한다. */ }
        finally {
            closed = true;
            results.forEach((values,i)=>partialReads.set(values,[...fragments[i]]));
            if (diagnostics) for (const item of diagnostics) {
                if (item.ocr === 'running' || item.ocr === 'pending') item.ocr = failure;
            }
            clearTimeout(timer);
            signal.removeEventListener('abort', stop);
            await worker?.terminate();
        }
        return results;
    }

    root.PhotoCardOCR = { recognize, numberFromText, confirmNumber, matchCandidates, suggestNumber };
    if (typeof module === 'object' && module.exports) module.exports = { framedInk, strokeBounds, weighSegments, filterGrid, combineEvidence, suppressPattern, batchTimeout, compactFits, suffixCandidate, compatible, letterTail, matchCandidates, bestSuggestion };
})(typeof window !== 'undefined' ? window : globalThis);
