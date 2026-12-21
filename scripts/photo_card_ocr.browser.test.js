'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { isolatedBrowserTest } = require('./fixtures/browser-test.cjs');
const { contentSecurityPolicy, types } = require('../transition/api/public-assets.cjs');
const test = isolatedBrowserTest({ headless: true, args: ['--no-sandbox'] });

test('사진 등록 OCR은 같은 원본에서 일반·펜듈럼·회전 번호를 로컬 모델로 읽는다', async browser => {
    const page = await browser.newPage();
    const unexpected = [];
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin === 'https://ocr.test' && route.request().method() === 'GET') {
            if (url.pathname === '/') return route.fulfill({ contentType:'text/html', body:'<html></html>' });
            if (/^\/vendor\/ocr\/[\w.-]+$/.test(url.pathname)) {
                return route.fulfill({ path: path.join(__dirname,'../public',url.pathname),
                    contentType: types[path.extname(url.pathname)],
                    headers: { 'Content-Security-Policy': contentSecurityPolicy(url.pathname) } });
            }
        }
        unexpected.push(url.href);
        return route.abort();
    });
    await page.goto('https://ocr.test/');
    for (const script of ['photo-card-geometry','photo-card-ocr']) {
        await page.addScriptTag({ path: path.join(__dirname,'../public',script+'.js') });
    }
    const result = await page.evaluate(async () => {
        const canvas = document.createElement('canvas');
        canvas.width = 6000;
        canvas.height = 1460;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ddbc94';
        ctx.fillRect(0,0,canvas.width,canvas.height);
        ctx.fillStyle = '#161616';
        ctx.fillRect(80, 200, 840, 765);
        ctx.fillRect(60, 1024, 880, 4);
        ctx.fillRect(1070, 1192, 860, 4);
        ctx.font = '26px serif';
        ctx.fillText('TEST-KR002', 745, 1010);
        ctx.fillText('TEST-JP003', 1080, 1178);
        // 번호보다 진한 설명문과 ATK 수치가 있어도 구분선 바로 아래 번호를 읽어야 한다.
        ctx.fillText('target one monster on the field', 4070, 1260);
        ctx.fillRect(4070, 1312, 855, 4);
        ctx.fillText('PEVO-EN003', 4070, 1346);
        ctx.fillText('ATK/1500 DEF/1000', 4560, 1346);
        // 상하가 잘려 가로가 2px 긴 영역에서도 방향을 재검사한다.
        ctx.fillText('TEST-KR004', 3745, 791);
        ctx.fillRect(3060, 806, 880, 4);
        // 테두리가 안쪽으로 잡혀 마지막 숫자가 기존 탐색 범위 밖에 있는 경우.
        ctx.textAlign = 'right';
        ctx.fillText('TEST-071', 5936, 1000);
        ctx.fillRect(5060, 1015, 890, 4);
        ctx.textAlign = 'start';
        ctx.translate(3000,1460);
        ctx.rotate(Math.PI);
        ctx.fillText('RA01-EN008', 740, 1082);
        const image = new Image();
        image.src = canvas.toDataURL('image/jpeg', .94);
        await image.decode();
        const polygons = [0,1,2,3,4,5].map(i => [[0,0],[1,0],[1,1],[0,1]].map(([x,y])=>({x:(i+x)/6,y})));
        polygons.push(polygons[3].map(({x,y}) => ({x,y:y*998/1460})));
        const order=[], sources=[];

        const trace = polygons.map((_,i)=>({raw:[],capture(canvas,stage) {
            if(stage==='wide' && (canvas.width!==232 || canvas.height>128)) throw Error('진단 탐색 범위 오류');
            if(stage.startsWith('source')) sources.push([canvas.height,canvas.width,stage]);
        },set ocr(value) {
            this.status=value;
            if(value==='running') order.push(i);
        },get ocr(){return this.status;}}));
        const values = await PhotoCardOCR.recognize(image, polygons, new AbortController().signal,trace);
        if (!trace[0].raw.length || trace[0].ocr!=='read' || trace[0].width!==1000) throw Error(JSON.stringify(trace[0]));
        if (!sources.length || sources.some(([h,w])=>h!==40 || w>464)) throw Error('보정 전 번호 줄 크기 오류');
        if (order.slice(0,7).join()!=='0,1,2,3,4,5,6' || !order.slice(7).includes(3) || order.slice(7).includes(0))
            throw Error('기본 판독·재시도 순서 '+order);
        const sample = document.createElement('canvas');
        sample.width=1000; sample.height=1460;
        const pen=sample.getContext('2d');
        pen.fillStyle='#ddbc94'; pen.fillRect(0,0,1000,1460);
        pen.fillStyle='#161616'; pen.fillRect(60,1024,880,4);
        pen.font='26px serif'; pen.fillText('TESTKR002',745,1010);
        const photo=new Image();
        photo.src=sample.toDataURL();
        await photo.decode();
        const details=[{raw:[]}];
        const [read]=await PhotoCardOCR.recognize(photo,[polygons[0].map(({x,y})=>({x:x*6,y}))],new AbortController().signal,details);
        const match=PhotoCardOCR.matchCandidates(read,[{cid:'1',index:0,numbers:['TEST-KR002','TEST-KR005'],blocked:new Set()}]);
        if (!details[0].raw.includes('TESTKR002') || match?.number!=='TEST-KR002') throw Error(JSON.stringify({read,match,details}));
        pen.fillStyle='#ddbc94'; pen.fillRect(0,0,1000,1460);
        pen.fillStyle='#161616'; pen.fillRect(60,1024,880,4);
        pen.fillText('TEST-KR002',745,1010);
        pen.fillStyle='rgba(45,41,38,.46)';
        for(let y=978;y<1022;y+=8) pen.fillRect(700,y,240,3);
        for(let x=700;x<940;x+=11) pen.fillRect(x,979,3,44);
        photo.src=sample.toDataURL();
        await photo.decode();
        const seen=[];
        const [pattern]=await PhotoCardOCR.recognize(photo,[polygons[0].map(({x,y})=>({x:x*6,y}))],
            new AbortController().signal,[{raw:[],capture(canvas,stage){seen.push(stage);}}]);
        if (!pattern.includes('TEST-KR002') || !['source-pattern','plain','pattern'].every(v=>seen.includes(v)))
            throw Error(JSON.stringify({seen,pattern}));
        return values;
    });
    assert.deepEqual(unexpected, []);
    for (const [index, expected] of ['TEST-KR002','TEST-JP003','RA01-EN008'].entries()) {
        assert.ok(result[index].includes(expected), JSON.stringify(result));
    }
    assert.deepEqual(result[3], []);
    assert.ok(result[4].includes('PEVO-EN003'), JSON.stringify(result));
    assert.ok(result[5].includes('TEST-071'), JSON.stringify(result));
    assert.ok(result[6].includes('TEST-KR004'), JSON.stringify(result));
});

test('등록 취소 또는 OCR 모듈 로드 실패 시 수동 입력을 유지한다', async browser => {
    const page = await browser.newPage();
    const requests = [];
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.pathname === '/') return route.fulfill({ contentType:'text/html', body:'<html></html>' });
        requests.push(url.pathname);
        return route.abort();
    });
    await page.goto('https://ocr.test/');
    for (const script of ['geometry','ocr']) {
        await page.addScriptTag({ path: path.join(__dirname,'../public','photo-card-'+script+'.js') });
    }
    const results = await page.evaluate(async () => {
        const cancelled = new AbortController();
        cancelled.abort();
        const read = signal => PhotoCardOCR.recognize({}, [[],[]], signal);
        return [await read(cancelled.signal), await read(new AbortController().signal)];
    });
    assert.deepEqual(results, [[[],[]],[[],[]]]);
    assert.deepEqual(requests, ['/vendor/ocr/tesseract.min.js']);
});

for (const mobile of [false,true]) test(`사진 등록 ${mobile?'모바일':'데스크톱'}은 3순위 자동 선택과 추천 수락·취소를 구분한다`, async browser => {
    const page = await browser.newPage({viewport:{width:mobile?390:1050,height:850}});
    const errors = [];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<main id="photo-registration-root"></main>'}));
    await page.goto(mobile?'https://example.test/':'https://localhost:5005/');
    const dir = path.join(__dirname,'../public');
    for (const file of ['photo-analysis','photo-card-ui']) {
        await page.addStyleTag({path:path.join(dir,'styles',file+'.css')});
    }
    for (const file of ['photo-card-geometry','photo-card-ocr','photo-card-ui']) {
        await page.addScriptTag({path:path.join(dir,file+'.js')});
    }
    const source = require('node:fs').readFileSync(path.join(dir,'photo-card-search.js'),'utf8');
    await page.addScriptTag({content:source.replace('root.PhotoCardSearch = { init,',
        'root.PhotoCardSearch = { startDiagnostics,analyze,finishRegistration,states,init,')});
    const result = await page.evaluate(async mobile=>{
        document.documentElement.classList.toggle('is-mobile-device',mobile);
        const device = mobile?'mobile':'desktop';
        document.body.insertAdjacentHTML('beforeend','<div id="'+device+'-cards-list-general"><div class="'+device+'-info-card" data-index="0"><input data-field="name"></div></div>');
        window.getDesktopCardGeometry = node=>node.style;
        window.releaseDesktopCardGeometry = ()=>{};
        window.escapeHTML = s=>s;
        window.getActiveContainer = input=>input.parentNode;
        const calls=[];
        window.fetchCardByName = async (input,_,cid,flag,number)=>calls.push([cid,number]);
        const matches=[1,2,3,4].map(i=>({cid:String(i),cardName:'카드 '+i,passcode:String(i),ciid:1}));
        window.callApi = async ()=>({success:true,regions:[{matches}]});
        const logs=[];
        window.fetch=async (url,options)=>{
            if(url==='/__local/photo-ocr') logs.push(JSON.parse(options.body));
            return {status:204};
        };
        window.UserStore={user:null};
        window.checkAuthBeforeAction=()=>Boolean(UserStore.user);
        window.AppBackend = {
            capabilities:{photoRegistration:true,photoOcrDiagnostics:true},
            lookupPhotoCardNames:async()=>new Map(),
            photoNumberOptions:async items=>items.map(({cid},index)=>({cid,index,blocked:new Set(),numbers:['PACK-00'+cid]})),
            photoPrintingNumber:async (item,numbers)=>numbers[0],
        };
        const api=PhotoCardSearch, host=document.querySelector('main');
        api.openRegistrationSheet();
        api.openInlineRegistration(host,()=>{});
        api.openPicker('register',host);
        if (api.states.register.root || document.querySelector('#photo-registration-sheet')) throw Error('비로그인 진입');
        api.openPicker('search',document.createElement('div'));
        if (!api.states.search.root) throw Error('사진 검색 차단');
        UserStore.user={uid:'test'};
        AppBackend.capabilities.photoRegistration=false;
        if (api.requireRegistrationLogin()) throw Error('데모 진입');
        AppBackend.capabilities.photoRegistration=true;
        const diagnostic=api.startDiagnostics({purpose:'register'},Array(5).fill(null));
        if (mobile && diagnostic) throw Error('운영 주소에서 진단 기록 활성화');
        if (diagnostic) {
            const item=diagnostic.items[0];
            const dummy=size=>({width:180,height:40,toDataURL:()=>('data:image/png;base64,'+'a'.repeat(size))});
            for (const stage of ['basic','normal','shifted','pendulum','inverted','refined','contrast']) item.capture(dummy(40000),stage);
            for (const stage of ['wide','source','source-pattern','pattern','spectral']) item.capture(dummy(45000),stage);
            if (!['wide','source','source-pattern','pattern','spectral'].every(stage=>item.inputs.some(v=>v.stage===stage))
                || item.inputs.reduce((n,v)=>n+v.png.length,0)>300000) throw Error('진단 기록 우선순위 또는 용량 오류');
        }
        window.IllustrationImages={preload:async()=>({url:image.src})};
        let opened=false;
        window.openManagedSheet=()=>{opened=true;};
        window.closeManagedSheet=()=>{opened=false;};
        api.openRegistrationSheet();
        if (!opened) throw Error('로그인 후 시트 진입 실패');
        UserStore.user={uid:'next'};
        api.endRegistrationSession();
        if (opened || api.states.register.accountId) throw Error('계정 전환 후 시트 잔존');
        const image=new Image();
        image.src=document.createElement('canvas').toDataURL();
        await image.decode();
        let comparisons=0;
        PhotoCardOCR.suggestNumber=async()=>{comparisons++;return {index:1,number:'PACK-002'};};
        async function start(values) {
            host.innerHTML='';
            document.querySelector('[data-field=name]').value='';
            PhotoCardOCR.recognize=async(_,polys,signal,items)=>{
                if (mobile && items) throw Error('외부 주소에 진단 활성화');
                if (items) {
                    const sample=document.createElement('canvas');
                    sample.width=180; sample.height=64;
                    items[0].capture(sample,'refined');
                    sample.width=900;
                    items[0].capture(sample,'normal');
                }
                return [values];
            };
            api.openInlineRegistration(host,()=>{});
            Object.assign(api.states.register,{image,objectUrl:image.src,regions:[{id:'a',x:0,y:0,width:1,height:1,manualName:''}]});
            await api.analyze();
            await new Promise(resolve=>requestAnimationFrame(resolve));
        }
        await start(['PACK-003']);
        if (!mobile) {
            for (const option of host.querySelectorAll('button[data-candidate]')) {
                const img=option.querySelector('img').getBoundingClientRect();
                if (Math.abs(img.height-option.clientHeight)>1 || Math.abs(img.width-img.height)>1 || img.height<46)
                    throw Error('선택지 '+option.clientHeight+' 이미지 '+img.width+'x'+img.height);
            }
        }
        const auto=host.querySelector('[data-candidate="2"]').classList.contains('selected');
        const order=()=>Array.from(host.querySelectorAll('[data-candidate]'),b=>b.dataset.candidate).join('');
        if (order()!=='201') throw Error('번호 일치 카드 순서 오류');
        await api.finishRegistration();
        await start([]);
        if (order()!=='102' || !host.querySelector('[data-candidate="1"].selected')) throw Error('추천 기본 선택 오류');
        const button=()=>host.querySelector('[data-photo-number]');
        const fits=button().getBoundingClientRect().width>0 && button().scrollWidth<=button().clientWidth+1;
        await api.finishRegistration();
        await start([]);
        button().click();
        const pressed=button().getAttribute('aria-pressed');
        await api.finishRegistration();
        await start([]);
        button().click();
        button().click();
        await api.finishRegistration();
        await start(['PACK-003']);
        host.querySelector('[data-candidate="0"]').click();
        await api.finishRegistration();
        await start(['PACK-001','PACK-002']);
        await api.finishRegistration();
        await start([]);
        button().click();
        host.querySelector('[data-candidate="2"]').click();
        await api.finishRegistration();
        AppBackend.capabilities.photoOcrDiagnostics=false;
        let finishSuggestion;
        PhotoCardOCR.suggestNumber=()=>new Promise(resolve=>{finishSuggestion=resolve;});
        await start([]);
        host.querySelector('[data-candidate="2"]').click();
        finishSuggestion({index:1,number:'PACK-002'});
        await new Promise(resolve=>requestAnimationFrame(resolve));
        if (order()!=='102' || !host.querySelector('[data-candidate="2"].selected')) throw Error('늦은 추천이 직접 선택을 덮어썼습니다.');
        await start([]);
        host.querySelector('[data-previous]').click();
        finishSuggestion({index:0,number:'PACK-001'});
        await new Promise(resolve=>requestAnimationFrame(resolve));
        if (button()) throw Error('이전 분석의 추천이 남았습니다.');
        if (!mobile && (logs[0].cards[0].inputs.length!==1 || !logs[0].cards[0].inputs[0].png.startsWith('iVBOR')
            || logs[0].cards[0].inputs[0].stage!=='refined')) throw Error('번호 줄 이미지 누락');
        const done=logs.filter(l=>l.stage==='finished');
        if (mobile ? logs.length : (done.length!==7 || done[0].cards[0].inputs || done[0].cards[0].match.rank!==3 ||
            done[2].cards[0].suggestion.number!=='PACK-002' || done[2].cards[0].selected.cid!=='2' ||
            done[3].cards[0].selected.number || JSON.stringify(logs).includes('data:image'))) throw Error('진단 분리 또는 선택 결과 불일치');
        UserStore.user=null;
        api.endRegistrationSession();
        if (api.states.register.image || api.states.register.root) throw Error('로그아웃 후 사진 잔존');
        return {auto,pressed,calls,comparisons,fits};
    },mobile);
    assert.deepEqual(errors,[]);
    assert.deepEqual(result,{auto:true,pressed:'true',comparisons:4,fits:true,
        calls:[['3','PACK-003'],['2',null],['2','PACK-002'],['2',null],['1',null],['1',null],['3',null]]});
});

test('하이픈 없는 OCR 결과는 상위 세 후보에서 유일할 때만 사용한다', async browser=>{
    const page=await browser.newPage();
    const source=require('node:fs').readFileSync(path.join(__dirname,'../public/photo-card-ocr.js'),'utf8');
    await page.addScriptTag({content:source.replace('root.PhotoCardOCR = { recognize,','root.PhotoCardOCR = { evidence, recognize,')});
    const result=await page.evaluate(()=>{
        const reads=[];
        const options=['CARD-EN024','CARD-KR024','CARD-KR027'].map((n,index)=>({cid:String(index),index,numbers:[n],blocked:new Set()}));
        PhotoCardOCR.evidence.set(reads,[{compact:true,texts:['CARDKR024','CARDKR024']}]);
        const check=()=>PhotoCardOCR.matchCandidates(reads,options);
        const unique=check();
        options[1].blocked.add('CARD-KR024');
        const duplicate=check();
        options[2].numbers.push('CARD-KR024');
        const ambiguous=check();
        reads.push('CARD-EN024');
        return [unique,duplicate,ambiguous,check()];
    });
    assert.deepEqual(result,[{index:1,number:'CARD-KR024'},{index:1,number:null},null,{index:0,number:'CARD-EN024'}]);
});
