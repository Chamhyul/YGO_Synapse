'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{webcrypto}=require('node:crypto');
const create=require('../public/import-attempt');
function root(memory=new Map()){return {crypto:webcrypto,TextEncoder,location:{hostname:'synthetic.web.app'},sessionStorage:{getItem:k=>memory.get(k)||null,setItem:(k,v)=>memory.set(k,v)},memory};}
const payload={data:[{name:'PRIVATE_CARD',qty:4}]};
function options(send,extra={}){return {uid:'PRIVATE_ACCOUNT',source:'file',payload,send,isCurrent:()=>true,...extra};}
test('POST 응답 유실 뒤 재로딩·재선택은 같은 ID로 결과 조회만 하며 의도적 다음 가져오기는 새 ID다',async()=>{const r=root();let saved=null,posts=0;const ids=[];const send=async(query,body)=>{if(!body){ids.push(query.importRequestId);return{success:true,importRequest:{status:saved?'completed':'missing'},...(saved?{result:saved}:{})};}posts++;saved={success:true,importedQty:4};throw Error('response-lost');};await assert.rejects(create(r).execute(options(send)));const raw=[...r.memory.values()].join();assert(!raw.includes('PRIVATE'));assert.deepEqual(await create(r).execute(options(send)),saved);assert.equal(posts,1);assert.equal(ids[0],ids[1]);saved=null;await assert.rejects(create(r).execute(options(send)));assert.notEqual(ids[1],ids[2]);assert.equal(posts,2);});
test('동시 클릭은 하나로 공유하고 pending/불명확/운영 구버전에는 새 POST를 보내지 않는다',async()=>{const r=root();let posts=0;const api=create(r),send=async(q,b)=>{if(!b)return{success:true,importRequest:{status:'missing'}};posts++;return{success:true};};await Promise.all([api.execute(options(send)),api.execute(options(send))]);assert.equal(posts,1);for(const status of ['pending','unsupported','unknown']){let calls=0;await assert.rejects(create(root()).execute(options(async()=>{calls++;return{success:true,importRequest:{status}};})),{code:'IMPORT_RESULT_UNCONFIRMED'});assert.equal(calls,1);}});
test('확정 취소는 다음 명시 실행에서 새 ID를 쓰고 계정 교체 뒤에는 저장하지 않는다',async()=>{const r=root(),ids=[];const send=async(q,b)=>{assert(!b);ids.push(q.importRequestId);return{success:true,importRequest:{status:'cancelled'}};};for(let i=0;i<2;i++)await assert.rejects(create(r).execute(options(send)),{code:'IMPORT_REQUEST_CANCELLED'});assert.notEqual(ids[0],ids[1]);let current=true,count=0;await assert.rejects(create(root()).execute(options(async()=>{count++;current=false;return{success:true,importRequest:{status:'missing'}};},{isCurrent:()=>current})),{code:'IMPORT_ACCOUNT_CHANGED'});assert.equal(count,1);});
test('브라우저 저장소 차단·손상은 제출 전 거부하고 기본 로컬 저장소는 기존 호출을 유지한다',async()=>{for(const [index,r] of [root(),root()].entries()){let calls=0;r.sessionStorage.getItem=()=>{if(index===0)throw Error('denied');return '{broken';};await assert.rejects(create(r).execute(options(async()=>calls++)),{code:'IMPORT_STORAGE_UNAVAILABLE'});assert.equal(calls,0);}const r=root();r.location.hostname='localhost';let posts=0;assert.deepEqual(await create(r).execute(options(async(q,b)=>{if(!b)return{success:true,importRequest:{status:'unsupported'}};posts++;assert(!b.importRequestId);return{success:true};})),{success:true});assert.equal(posts,1);});
test('상태 조회 네트워크 실패와 저장소 쓰기 거부는 새 POST를 보내지 않는다',async()=>{let posts=0;await assert.rejects(create(root()).execute(options(async(q,b)=>{if(b)posts++;throw Error('network');})));assert.equal(posts,0);const r=root();r.sessionStorage.setItem=()=>{throw Error('denied');};let called=false;await assert.rejects(create(r).execute(options(async()=>called=true)),{code:'IMPORT_STORAGE_UNAVAILABLE'});assert.equal(called,false);});
test('Supabase 재시도는 새 조회의 세대로 바꾸지 않고 처음 저장한 ID·지문·세대를 전송한다',async()=>{
    const r=root(),posts=[];
    let generation='4';
    const send=async(query,body)=>{
        if(!body)return {success:true,importRequest:{status:'missing',generation}};
        assert.equal(query.importRequestId,body.importRequestId);
        assert.match(query.importFingerprint,/^[a-f0-9]{64}$/);
        posts.push(query);
        throw Error('response lost');
    };
    await assert.rejects(create(r).execute(options(send,{bindGeneration:true})));
    generation='5';
    await assert.rejects(create(r).execute(options(send,{bindGeneration:true})));
    assert.equal(posts[0].importGeneration,'4');
    assert.deepEqual(posts[1],posts[0]);
});
test('Supabase는 세대를 제공하지 않는 구버전과 로컬 무영수증 경로에 저장하지 않는다',async()=>{
    for(const status of ['unsupported','missing']){
        const r=root();r.location.hostname='localhost';
        await assert.rejects(create(r).execute(options(async(_,body)=>{
            assert.equal(body,null);
            return {success:true,importRequest:{status}};
        },{bindGeneration:true})),{code:'IMPORT_RESULT_UNCONFIRMED'});
    }
});
