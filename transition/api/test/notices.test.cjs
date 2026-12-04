'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readPublicNotices,noticeSource}=require('../notices.cjs');
test('공지 조회는 고정된 공개 JSON만 읽고 사용자 인증정보 없이 공개 필드만 제공한다',async()=>{
 const result=await readPublicNotices(async(url,options)=>{
  assert.equal(url.href,noticeSource);assert.deepEqual(options.headers,{Accept:'application/json'});
  assert.equal(options.redirect,'error');assert.equal(options.cache,'no-cache');
  return Response.json({notices:[{id:'2026.11.04T12:00',title:'합성 공지',content:'<p>본문</p>',isPinned:1,privateField:'반환하지 않음'}]});
 });
 assert.deepEqual(result,{success:true,notices:[{id:'2026.11.04T12:00',title:'합성 공지',content:'<p>본문</p>',isPinned:1}]});
});
test('실제 빈 목록은 성공이며 실패·잘못된 자료·과대 본문은 빈 목록으로 위장하지 않는다',async()=>{
 assert.deepEqual(await readPublicNotices(async()=>Response.json({notices:[]})),{success:true,notices:[]});
 for(const load of [async()=>new Response('',{status:404}),async()=>Response.json({}),async()=>Response.json({notices:[{}]}),async()=>new Response('x'.repeat(2*1024*1024+1)),async()=>{throw Error('비공개 오류');}]){
  await assert.rejects(readPublicNotices(load),{message:'NOTICE_UNAVAILABLE',status:503});
 }
});
