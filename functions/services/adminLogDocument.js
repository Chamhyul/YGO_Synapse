'use strict';
// 기록 API가 정제한 첫 페이지만 관리자 문서 안에 포함한다. 로그 원문은 직렬화하지 않는다.
const ADMIN_ACTIONS = {'notice.add':'공지 작성','notice.update':'공지 수정','notice.delete':'공지 삭제','membership.replace':'멤버십 CSV 적용','role.grant':'관리자 지정','role.revoke':'관리자 해제','role.owner':'소유자 지정','overframe.confirm':'오버프레임 확정','overframe.hold':'오버프레임 보류'};
const SERVER_ACTIONS = {'cards.full':'카드 전체 언어 수집','cards.quick':'카드 주요 언어 수집','cards.resume':'카드 수집 후속 회차','cards.manual':'카드 수동 수집','membership.drive':'멤버십 CSV 자동 동기화','storage.history':'내부 기록 정리'};
const ADMIN_OUTCOMES = {succeeded:'성공',rejected:'요청 거절',unconfirmed:'결과 확인 필요'};
const SERVER_OUTCOMES = {completed:'회차 완료',skipped:'건너뜀',stopped:'중단',partial:'일부 실패',failed:'오류'};
const COUNTS = {memberCount:'회원 수',crawled:'수집 카드',skipped:'건너뛴 카드',failed:'오류 카드',newPacks:'발견한 팩',remainingPacks:'남은 팩',moved:'보관한 기록',removedEvents:'정리한 이벤트',nativeMoved:'보관한 부가 기록'};
const REASONS = {no_changes:'변경 대상 없음',no_file:'동기화할 파일 없음',older:'현재 목록보다 이전 자료',unchanged:'이미 확인한 자료',same_content:'동일한 회원 목록',disabled:'자동 동기화 비활성',locked:'다른 수집 작업 실행 중',stale:'종료된 수집 회차',requested_stop:'중단 요청',partial:'일부 항목 처리 오류'};
const ERRORS = {timeout:'처리 시간 초과',network:'외부 연결 오류',configuration:'실행 설정 확인 필요',storage:'저장소 처리 오류',unknown:'분류되지 않은 오류'};
const BOOTSTRAP_ID='log-bootstrap';
const key=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const count=(value,max)=>Number.isSafeInteger(value)&&value>=0&&value<=max;
const date=new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
const kindForPath=path=>path==='/admin/admin-logs'?'admin':path==='/admin/server-logs'?'server':null;
const unavailable=kind=>({version:1,kind,unavailable:true});
function rowOf(value,kind){
  const server=kind==='server',action=server?value?.job:value?.action;
  if(!value||!Object.hasOwn(server?SERVER_ACTIONS:ADMIN_ACTIONS,action)||!Object.hasOwn(server?SERVER_OUTCOMES:ADMIN_OUTCOMES,value.outcome)
    ||typeof value.id!=='string'||!/^[a-f0-9]{32}$/.test(value.id)||typeof value.occurredAt!=='string'||!Number.isFinite(Date.parse(value.occurredAt)))return null;
  if(server?!['schedule','queue','manual'].includes(value.trigger):!key(value.actorKey)||!['admin','owner'].includes(value.actorRole))return null;
  const row={id:value.id,outcome:value.outcome,occurredAt:value.occurredAt};
  if(server){
    row.job=value.job;row.trigger=value.trigger;
    if(['finished','unknown',...Object.keys(REASONS)].includes(value.reason))row.reason=value.reason;
    if(Object.hasOwn(ERRORS,value.errorKind))row.errorKind=value.errorKind;
    for(const name of Object.keys(COUNTS))if(count(value[name],100000000))row[name]=value[name];
  }else{
    row.action=value.action;row.actorKey=value.actorKey;row.actorRole=value.actorRole;
    if(key(value.targetKey))row.targetKey=value.targetKey;
    if(value.action.startsWith('notice.')&&/^\d{4}\.\d{2}\.\d{2}T\d{2}:\d{2}$/.test(value.noticeId||''))row.noticeId=value.noticeId;
    if(value.action==='membership.replace'&&count(value.memberCount,5000))row.memberCount=value.memberCount;
    if(action.startsWith('overframe.')&&/^\d+:[a-z]{2}:\d+$/.test(value.caseId||''))row.caseId=value.caseId;
  }
  if(count(value.durationMs,3600000))row.durationMs=value.durationMs;
  return row;
}
function logDocumentState(value,kind){
  if(!['admin','server'].includes(kind)||!value||value.version!==1||value.kind!==kind)return null;
  if(value.unavailable===true)return unavailable(kind);
  const data=value.data;
  if(!data||!Array.isArray(data.entries)||data.entries.length>30||typeof data.queriedAt!=='string'||!Number.isFinite(Date.parse(data.queriedAt))
    ||kind==='admin'&&!key(data.currentActorKey)||data.nextCursor!==null&&(typeof data.nextCursor!=='string'||!/^[\w-]{1,8192}$/.test(data.nextCursor)))return null;
  const seen=new Set(),entries=data.entries.map(row=>rowOf(row,kind)).filter(row=>row&&!seen.has(row.id)&&seen.add(row.id));
  return {version:1,kind,data:{entries,queriedAt:data.queriedAt,nextCursor:data.nextCursor,...(kind==='admin'?{currentActorKey:data.currentActorKey}:{})}};
}
function renderLogDocument($,value,pathname){
  const kind=kindForPath(pathname),state=logDocumentState(value,kind);if(!state||!$('#admin-content').length)return;
  const server=kind==='server',get=name=>$('#'+(server?'server-logs-':'admin-logs-')+name);
  $('#'+BOOTSTRAP_ID).remove();
  const encoded=JSON.stringify(state).replace(/[<>&\u2028\u2029]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
  $('<script>').attr({id:BOOTSTRAP_ID,type:'application/json'}).text(encoded).appendTo('#admin-content');
  get('list').empty().attr('aria-busy','false');get('more').attr('hidden','');get('updated').text('');get('empty').attr('hidden','');
  if(state.unavailable){get('status').text('작업 기록을 불러오지 못했습니다. 잠시 후 다시 조회해 주세요.');return;}
  const text=(tag,value,className)=>{const node=$('<'+tag+'>').text(value);if(className)node.attr('class',className);return node;};
  for(const row of state.data.entries){
    const li=$('<li>').attr('class','admin-log-row'),details=$('<details>'),summary=$('<summary>').attr('class','color-type004 shape-rounded003');
    const actor=server?{schedule:'예약 실행',queue:'후속 작업',manual:'수동 실행'}[row.trigger]:`${row.actorKey===state.data.currentActorKey?'본인':row.actorRole==='owner'?'소유자':'관리자'} · ${row.actorKey.slice(0,12)}`;
    summary.append(text('time',date.format(new Date(row.occurredAt)),'color-text-001').attr('datetime',row.occurredAt),
      text('strong',(server?SERVER_ACTIONS:ADMIN_ACTIONS)[server?row.job:row.action]),text('span',actor,'color-text-001'),text('span',(server?SERVER_OUTCOMES:ADMIN_OUTCOMES)[row.outcome],row.outcome==='unconfirmed'?'color-text-000':'color-text-001'));
    const info=text('div','','admin-log-detail color-text-001');info.append(text('p','기록 번호: '+row.id));
    if(server){
      for(const [name,label] of Object.entries(COUNTS))if(Number.isSafeInteger(row[name]))info.append(text('p',label+': '+row[name]));
      if(Object.hasOwn(REASONS,row.reason))info.append(text('p',REASONS[row.reason]));
      if(Object.hasOwn(ERRORS,row.errorKind))info.append(text('p',ERRORS[row.errorKind]));
      if(['failed','partial'].includes(row.outcome))info.append(text('p','일부 변경이 반영되었을 수 있습니다. 다시 실행하기 전에 현재 처리 상태를 확인해 주세요.'));
    }else{
      if(row.targetKey)info.append(text('p','대상 계정 식별키: '+row.targetKey.slice(0,12)));
      if(row.noticeId)info.append(text('p','공지 번호: '+row.noticeId));
      if(Number.isSafeInteger(row.memberCount))info.append(text('p','적용 회원 수: '+row.memberCount+'명'));
      if(row.caseId)info.append(text('p','검수 판본: '+row.caseId));
    }
    if(Number.isSafeInteger(row.durationMs))info.append(text('p','처리 시간: '+(row.durationMs/1000).toFixed(2)+'초'));
    if(row.outcome==='unconfirmed')info.append(text('p','같은 작업을 다시 실행하기 전에 공지·회원 목록·대상 계정의 현재 상태를 확인해 주세요.'));
    details.append(summary,info);li.append(details);get('list').append(li);
  }
  const {entries,nextCursor,queriedAt}=state.data;
  get('status').text(`${entries.length}개의 작업을 확인했습니다.${nextCursor?' 더 불러오기로 조회를 이어갈 수 있습니다.':''}`);
  get('updated').text('조회 시각 · '+date.format(new Date(queriedAt))+' (한국 시간)');
  if(nextCursor)get('more').removeAttr('hidden');
  if(!entries.length&&!nextCursor)get('empty').removeAttr('hidden');
}
function readLogDocument($,pathname){
  const kind=kindForPath(pathname);if(!kind)return null;
  const nodes=$('#'+BOOTSTRAP_ID);if(!nodes.length)return null;
  if(nodes.length!==1||nodes.attr('type')!=='application/json'||!nodes.parents('#admin-content').length)return unavailable(kind);
  try{return logDocumentState(JSON.parse(nodes.text()),kind)||unavailable(kind);}catch{return unavailable(kind);}
}
module.exports={kindForPath,logDocumentState,renderLogDocument,readLogDocument,unavailable};
