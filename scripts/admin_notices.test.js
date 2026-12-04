const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync('public/admin-notices.js','utf8');const settle=()=>new Promise(r=>setImmediate(r));
function node(){return {value:'',textContent:'',hidden:false,disabled:false,children:[],events:{},attributes:{},addEventListener(k,fn){this.events[k]=fn;},append(...n){this.children.push(...n);},replaceChildren(...n){this.children=n;},setAttribute(k,v){this.attributes[k]=v;},querySelectorAll(){return[];},reportValidity(){return true;},showModal(){this.open=true;},close(){this.open=false;}};}
const notice={id:'2026.10.07T10:00',date:'2026.10.07',title:'기존 공지',content:'<p>본문</p>',isPinned:0};
function fixture({responses,hidden=false,confirm=true,initial}={}) {
 const ids=['form','fields','new','reload','list','empty','search','title','body','pin','editor-title','date','delete','preview-heading','preview-body','environment','status','save','cancel','preview-button','preview-dialog','preview-close'];
 const nodes=new Map(ids.map(id=>['notice-'+id,node()]));const content=node();content.hidden=hidden;nodes.set('admin-content',content);
 const calls=[],events={};let reloads=0;
 if(initial!==undefined){const bootstrap=node();bootstrap.textContent=typeof initial==='string'?initial:JSON.stringify(initial);bootstrap.remove=()=>nodes.delete('notice-bootstrap');nodes.set('notice-bootstrap',bootstrap);}
 const queue=responses||[{success:true,revision:'1',environment:'local',notices:[notice]}];
 vm.runInNewContext(source,{NoticeEditor:{createNoticeEditor:element=>({getHTML:()=>element.value,setContent:html=>{element.value=html;},setEditable:enabled=>{element.editable=enabled;}})},MutationObserver:class{observe(){}},document:{getElementById:id=>nodes.get(id),createElement:node},window:{confirm:()=>confirm,location:{reload(){reloads++;}},addEventListener(k,fn){events[k]=fn;}},AbortController,setTimeout,clearTimeout,
 fetch:async(url,options)=>{calls.push({url,options});const next=queue.shift();const data=typeof next==='function'?await next():next;return{ok:!data.status,status:data.status||200,json:async()=>data};}});
 return{nodes,calls,events,reloads:()=>reloads,queue,get:id=>nodes.get('notice-'+id)};
}
test(' 목록 검색과 선택은 기존 내용을 편집하고 미저장 이동을 보호한다',async()=>{
 const f=fixture({confirm:false});await settle();assert.equal(f.get('fields').disabled,false);assert.match(f.get('environment').textContent,/로컬 테스트/);
 f.get('list').children[0].children[0].events.click();assert.equal(f.get('title').value,'기존 공지');
 f.get('title').value='수정중';f.get('new').events.click();assert.equal(f.get('title').value,'수정중');
 f.get('search').value='없는 제목';f.get('search').events.input();assert.match(f.get('empty').textContent,/검색 결과/);
 let blocked=false;f.events.beforeunload({preventDefault(){blocked=true;}});assert.equal(blocked,true);
});

test('서버 최초 목록을 바로 편집에 사용하고 자동 GET 없이 버전·명시 새로고침을 유지한다',async()=>{
 const f=fixture({initial:{version:1,data:{revision:'42',environment:'production',notices:[notice]}}});await settle();
 assert.equal(f.calls.length,0);assert.equal(f.nodes.has('notice-bootstrap'),false);assert.equal(f.get('fields').disabled,false);
 f.get('list').children[0].children[0].events.click();assert.equal(f.get('body').value,notice.content);
 f.queue.length=0;f.queue.push({status:409,message:'합성 충돌'});f.get('form').events.submit({preventDefault(){}});await settle();
 assert.equal(JSON.parse(f.calls[0].options.body).revision,'42');assert.match(f.get('status').textContent,/다른 작업/);
 f.queue.push({success:true,revision:'43',environment:'production',notices:[]});await f.get('reload').events.click();assert.equal(f.calls[1].options.method||'GET','GET');assert.equal(f.get('list').children.length,0);
});
test('최초 목록 실패·손상은 자동 재요청/편집을 차단하고 숨은 문서는 최초 자료도 사용하지 않는다',async()=>{
 for(const initial of [{version:1,unavailable:true},'{broken', {version:999,data:{}}]){
  const f=fixture({initial});await settle();assert.equal(f.calls.length,0);assert.equal(f.get('fields').disabled,true);assert.equal(f.get('save').disabled,true);assert.match(f.get('status').textContent,/불러오지 못했습니다/);
 }
 const f=fixture({hidden:true,initial:{version:1,data:{revision:'42',environment:'production',notices:[notice]}}});assert.equal(f.calls.length,0);assert.equal(f.get('list').children.length,0);
});
test('저장 충돌은 작성 내용을 유지하고 버전 재조회 전 저장만 차단한다',async()=>{
 const f=fixture();await settle();f.get('title').value='새 제목';f.queue.push({status:409,message:'충돌'});
 f.get('form').events.submit({preventDefault(){}});await settle();assert.equal(f.get('title').value,'새 제목');assert.equal(f.get('save').disabled,true);assert.equal(f.get('fields').disabled,false);assert.match(f.get('status').textContent,/작성 내용은 유지/);
});
test('저장 성공 후 재조회 실패는 저장 완료와 구분하고 재전송을 막는다',async()=>{
 const f=fixture();await settle();f.get('title').value='새 제목';f.queue.push({success:true,notice},{status:503});f.get('form').events.submit({preventDefault(){}});await settle();
 assert.match(f.get('status').textContent,/저장은 완료/);assert.equal(f.get('save').disabled,true);
});
test('미리보기는 저장 API를 호출하지 않고 로그아웃 후 늦은 응답은 반영하지 않는다',async()=>{
 const f=fixture();await settle();f.queue.push({success:true,title:'미리보기',content:'<b>서식</b>'});await f.get('preview-button').events.click();assert.ok(f.calls.at(-1).url.endsWith('/preview'));assert.equal(f.get('preview-body').innerHTML,'<b>서식</b>');assert.equal(f.get('preview-dialog').open,true);f.get('preview-close').events.click();assert.equal(f.get('preview-dialog').open,false);
 let done;const delayed=fixture({responses:[()=>new Promise(r=>{done=r;})]});delayed.nodes.get('admin-content').hidden=true;done({success:true,revision:'1',environment:'local',notices:[notice]});await settle();assert.equal(delayed.get('fields').disabled,true);assert.equal(delayed.get('list').children.length,0);
 assert.equal(fixture({hidden:true}).calls.length,0);
});
test('삭제는 확인을 받은 경우에만 선택된 공지 ID와 버전을 전송한다',async()=>{
 const cancel=fixture({confirm:false});await settle();cancel.get('list').children[0].children[0].events.click();await cancel.get('delete').events.click();assert.equal(cancel.calls.length,1);
 const f=fixture();await settle();f.get('list').children[0].children[0].events.click();f.queue.push({success:true,deletedId:notice.id},{success:true,revision:'2',environment:'local',notices:[]});await f.get('delete').events.click();
 const body=JSON.parse(f.calls[1].options.body);assert.equal(body.action,'delete');assert.equal(body.id,notice.id);assert.equal(body.revision,'1');assert.equal(f.get('delete').hidden,true);assert.match(f.get('status').textContent,/삭제했습니다/);
});

test('환경 안내는 접속 화면 위치와 별개로 서버가 반환한 운영·로컬 저장 범위를 표시한다', async () => {
 for (const environment of ['local','production']) {
  const f=fixture({responses:[{success:true,revision:'1',environment,notices:[notice]}]});await settle();
  const text=f.get('environment').textContent;
  if(environment==='local')assert.match(text,/Storage 에뮬레이터에만 저장하며 운영 공지는 변경하지 않습니다/);
  else {assert.match(text,/저장·삭제하면 실제 서비스에 반영됩니다/);assert.doesNotMatch(text,/로컬 테스트|변경하지 않습니다/);}
  assert.equal(f.calls.length,1);assert.equal(f.calls[0].options.method || 'GET','GET');
 }
});
