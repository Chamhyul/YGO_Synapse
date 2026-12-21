'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { suffixCandidate, compatible, letterTail, matchCandidates, bestSuggestion } = require('../public/photo-card-ocr');

test('넓은 띠에서 두 경계 사이의 획과 실제 시작·끝을 찾고 배경만 있는 띠는 버린다',()=>{
    const {framedInk}=require('../public/photo-card-ocr');
    const height=255,data=new Uint8ClampedArray(464*height*4).fill(255);
    assert.deepEqual(framedInk({height,data}),[]);
    for(let y=0;y<height;y++) for(let x=0;x<464;x++){
        const frame=(y>=119&&y<123)||(y>=156&&y<160);
        const stroke=y>=129&&y<150&&x>=136&&x<306&&(x-136)%17<5;
        const v=frame||stroke ? 45 : 180;
        data.set([v+(y%8===0?50:0),v+(x%9===0?45:0),v,255],4*(y*464+x));
    }
    const lines=framedInk({height,data});
    assert.ok(lines.length>0);
    for(const {line,quality} of lines){
        assert.ok(quality>0 && quality<=1);
        assert.ok(Math.abs(line.runs[0].start-136)<=2);
        assert.ok(Math.abs(line.runs.at(-1).end-294)<=2);
    }
});

test('긴 공백 양쪽의 짧은 장식을 번호로 합치지 않는다',()=>{
    const {strokeBounds}=require('../public/photo-card-ocr');
    const ink=new Float32Array(464*40);
    for(let y=10;y<30;y++) for(let x=100;x<360;x++){
        if((x<160||x>295)&&x%8<4) ink[464*y+x]=100;
    }
    assert.equal(strokeBounds(ink),null);
});

test('사진 등록은 상위 세 카드의 수록을 대조하고 충돌이나 중복을 확정하지 않는다', () => {
    const options = [1,2,3,4].map(n=>({index:n-1,cid:String(n),numbers:['TEST-00'+n],blocked:new Set()}));
    assert.deepEqual(matchCandidates(['TEST-003'],options),{index:2,number:'TEST-003'});
    assert.equal(matchCandidates(['TEST-004'],options),null);
    assert.deepEqual(matchCandidates(['TEST-001','TEST-002'],options),{conflict:true});
    options[2].blocked.add('TEST-003');
    assert.deepEqual(matchCandidates(['TEST-003'],options),{index:2,number:null});
    assert.equal(bestSuggestion([{score:.7}]),null);
    assert.equal(bestSuggestion([{score:.83},{score:.81}]),null);
    assert.equal(bestSuggestion([{score:.84,blocked:true},{score:.72}]),null);
    assert.deepEqual(bestSuggestion([{score:.72},{score:.8,index:1,number:'TEST-002'}]),{index:1,number:'TEST-002'});
});

test('글자 모양을 대조할 후보는 길이와 구분선, 혼동 가능한 문자만 허용한다', () => {
    assert.ok(compatible('10C-000','IOC-000'));
    assert.ok(compatible('JMP-EN0OS','JMP-EN005'));
    assert.ok(compatible('TRCL-KROOO','TRC1-KR000'));
    assert.ok(compatible('1OB-KOU1','LOB-K001'));
    assert.ok(compatible('CI13-EN008','CT13-EN008'));
    assert.ok(compatible('BP1-011','BPT-011'));
    assert.equal(compatible('ABC-I001','ABC-T001'),false);
    for (const read of ['JMPEN005','JMP-EN05','JMP-EN006','IMP-EN005','JMP-JP005','JMP-EN00S0']) {
        assert.equal(compatible(read,'JMP-EN005'),false);
    }
    assert.equal(globalThis.PhotoCardOCR.confirmNumber(['10C-000'],['IOC-000']),null);
});

test('끝 세 자리가 전부 영문이면 반복된 전체 판독과 별도 숫자 판독이 모두 필요하다', () => {
    const reads = ['TEST-ENOSO','TEST-ENOSO'];
    assert.equal(letterTail(reads,['080','080','80']),'TEST-EN080');
    assert.equal(letterTail(reads,['050','050']),'TEST-EN050');
    assert.equal(letterTail(reads,['080','050','080']),null);
    assert.equal(letterTail(reads,['081','081']),null);
    assert.equal(letterTail(reads,['080','80']),null);
    assert.equal(letterTail(reads.slice(1),['080','080']),null);
    assert.equal(letterTail([...reads,'OTHER-ENOSO','OTHER-ENOSO'],['080','080']),null);
});

test('사진 번호 끝자리 재판독은 반복된 전체 판독과 좁은 영역의 숫자 둘을 대조한다', () => {
    const readings = ['CSOC-ENU39','CSOC-ENU39'];
    assert.equal(suffixCandidate(readings,['039','39','039']), 'CSOC-EN039');
    assert.equal(suffixCandidate(readings,['039','039','139']), null);
    assert.equal(suffixCandidate(readings,['039','39']), null);
    assert.equal(suffixCandidate(readings.slice(0,1),['039','039']), null);
    assert.equal(suffixCandidate(['LOB-K00S','LOB-K00S'],['005','005']), 'LOB-K005');
    assert.equal(suffixCandidate(['LOB-K00S','LOB-K00S'],['003','003']), null);
    assert.equal(suffixCandidate(['LOB-005','LOB-005'],['006','006']), null);
    assert.equal(suffixCandidate(['15AY-KRAO3','15AY-KRAO3'],['03','03']), '15AY-KRA03');
    assert.equal(suffixCandidate([...readings,'LOB-K00S','LOB-K00S'],['039','039']), null);
});

test('묶음 시간은 1장 20초, 5장 52초, 최대 120초로 제한한다',()=>{
    const {batchTimeout}=require('../public/photo-card-ocr');
    assert.deepEqual([1,2,5,100].map(batchTimeout),[20000,28000,52000,120000]);
});

test('하이픈 누락 시 실제 팩·언어와 숫자 단서를 대조하고 다른 판본과 패스코드를 제외한다',()=>{
    const {compactFits}=require('../public/photo-card-ocr');
    assert.equal(compactFits('PACKKR024','PACK-KR024'),true);
    assert.equal(compactFits('PACKKROY4','PACK-KR024'),true);
    assert.equal(compactFits('PACKKROY4','PACK-KR025'),false);
    assert.equal(compactFits('PACKKROY4','PACK-JP024'),false);
    assert.equal(compactFits('PACKKRAT','PACK-KR024'),false);
    assert.equal(compactFits('12345678','PACK-KR024'),false);
    assert.equal(compactFits('PACKKRXY4','PACK-KR024'),false);
});

test('글자 비교 진단은 카드별 번호 순위와 추천을 보류한 이유를 보존한다',()=>{
    const trace={};
    const candidates=[{index:0,number:'TEST-KR001',score:.8},{index:1,number:'TEST-KR002',score:.81}];
    assert.equal(bestSuggestion(candidates,trace),null);
    assert.equal(trace.comparison.reason,'close');
    assert.equal(trace.comparison.gap,.01);
    assert.equal(trace.comparison.scores[0].rank,2);
    for (const [value,reason] of [[[],'no-template'],[[{score:0}],'no-line'],[[{score:.6}],'low-score'],[[{score:.9,blocked:true}],'blocked']]) {
        bestSuggestion(value,trace);
        assert.equal(trace.comparison.reason,reason);
    }
});

test('반복 무늬 억제는 가로·세로 공통 성분을 줄이고 짧은 문자 획은 보존한다',()=>{
    const {suppressPattern}=require('../public/photo-card-ocr');
    const raw=Float32Array.from({length:464*40},(_,i)=>{
        const x=i%464, y=Math.floor(i/464);
        return 175-(y%6<2?45:0)-(x%12<2?25:0)-(x>=205&&x<=209&&y>=8&&y<=31?65:0);
    });
    const out=suppressPattern(raw);
    const variance=(pixels)=>Math.max(...pixels.slice(0,464*6))-Math.min(...pixels.slice(0,464*6));
    assert.ok(variance(out)<variance(raw)*.4);
    assert.ok(out[17*464+215]-out[17*464+207]>65);
});

test('팩·언어 반복 단서는 같은 카드와 일련번호의 근접 후보에만 적용한다',()=>{
    const {combineEvidence}=require('../public/photo-card-ocr');
    const sample=()=>['FR','KR','DE'].map((language,i)=>({index:1,pack:'TEST',language,serial:'041',
        number:'TEST-'+language+'041',parts:[.8,.69,.78],score:[.735,.724,.714][i]}));
    const observations=['TESTKRAT','TESTKROE','TESTKROE'];
    const rows=sample();combineEvidence(rows,observations);
    assert.deepEqual(bestSuggestion(rows),{index:1,number:'TEST-KR041'});
    for(const change of [r=>r[0].index=2,r=>r[0].serial='042',r=>r[1].blocked=true,r=>r[1].score=.62]) {
        const variants=sample();change(variants);
        combineEvidence(variants,observations);
        assert.notEqual(bestSuggestion(variants)?.number,'TEST-KR041');
    }
    for(const reads of [['TESTKRAT','TESTKRAT'],[...observations,'TESTFRAT','TESTFROE'],[]]){
        const variants=sample();combineEvidence(variants,reads);
        assert.equal(bestSuggestion(variants),null);
    }
});

test('주파수 필터는 기울어진 반복 무늬의 각도·간격을 찾고 단색 배경을 유지한다',()=>{
    const {filterGrid}=require('../public/photo-card-ocr');
    const w=256,h=128;
    const background=new Float32Array(w*h).fill(130);
    assert.deepEqual(filterGrid(background,w,h).peaks,[]);
    const input=background.map((v,i)=>v+45*Math.cos(2*Math.PI*((i%w)*16/w+Math.floor(i/w)*6/h)));
    const {pixels,peaks}=filterGrid(input,w,h);
    assert.ok(peaks.some(p=>Math.abs(p.period-12.8)<.1 && Math.abs(p.angle+53.13)<.1));
    const energy=a=>a.reduce((sum,v)=>sum+(v-130)**2,0);
    assert.ok(energy(pixels)<energy(input)*.01);
});

test('두 구간이 반복 확인되어도 다른 카드와 낮은 점수는 구간별 판독으로 확정하지 않는다',()=>{
    const {weighSegments}=require('../public/photo-card-ocr');
    const candidates=()=>['FR','KR'].map((language,i)=>({index:0,pack:'TEST',serial:'024',language,score:i?.732:.74,parts:[.77,.8,.72]}));
    const parts={pack:['TEST','TEST'],language:['KR','KR'],serial:[]};
    const list=candidates(); weighSegments(list,parts);
    assert.equal(list[1].score,.732);
    assert.ok(list[0].score<.7);
    for(const edit of [r=>r[0].index=1,r=>r[1].blocked=true,r=>r[1].score=.6]) {
        const pair=candidates();edit(pair);weighSegments(pair,parts);assert.equal(pair[0].score,.74);
    }
    const noisy=candidates();
    weighSegments(noisy,{...parts,language:['KR','FR']});
    assert.equal(noisy[0].score,.74);
});
