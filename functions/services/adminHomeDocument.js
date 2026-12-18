'use strict';
// 최초 대시보드에는 집계값과 고정 오류 분류만 포함한다. 외부 응답 원문은 포함하지 않는다.
const METRICS=['activeUsers','sessions','screenPageViews'],UNITS=['명','회','회'];
const DESCRIPTIONS=['처리 시간 초과','외부 서비스 연결 실패','요청 한도 초과','분류되지 않은 오류'];
const FEATURES=['외부 연동','이미지 처리','공지 관리','카드 데이터 처리','서버 처리'];
const { HOSTNAMES } = require('./adminTrafficSummary');
const BOOTSTRAP_ID='home-bootstrap';
const count=n=>Number.isSafeInteger(n)&&n>=0;
const instant=s=>typeof s==='string'&&Number.isFinite(Date.parse(s));
const day=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
const shift=(s,n)=>new Date(Date.parse(s+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const unavailable=()=>({unavailable:true});
const formatTime=value=>value?new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(value)):'시각 확인 불가';
function trafficData(value){
  const combined = value?.hostname===HOSTNAMES[0] && Array.isArray(value.hostnames)
    && value.hostnames.length===HOSTNAMES.length && HOSTNAMES.every((host,i)=>value.hostnames[i]===host);
  const legacy = value?.hostname==='ygo-synapse.web.app' && value.hostnames===undefined;
  if(!value||!day(value.today)||!day(value.yesterday)||value.yesterday!==shift(value.today,-1)||value.timeZone!=='Asia/Seoul'
    ||!(combined||legacy)||!instant(value.queriedAt)||typeof value.limited!=='boolean'
    ||!METRICS.every(m=>count(value.current?.[m])&&count(value.previous?.[m]))||!Array.isArray(value.daily)||value.daily.length!==30
    ||!value.daily.every((entry,i)=>entry&&day(entry.date)&&entry.date===shift(value.today,i-29)&&count(entry.value)))return null;
  return {today:value.today,yesterday:value.yesterday,timeZone:'Asia/Seoul',hostname:value.hostname,...(combined?{hostnames:HOSTNAMES}:{}),queriedAt:value.queriedAt,limited:value.limited,
    current:Object.fromEntries(METRICS.map(m=>[m,value.current[m]])),previous:Object.fromEntries(METRICS.map(m=>[m,value.previous[m]])),daily:value.daily.map(({date,value})=>({date,value}))};
}
function errorData(value){
  if(!value||!count(value.occurrenceCount)||!count(value.groupCount)||!instant(value.periodStart)||!instant(value.queriedAt)
    ||value.partial!==undefined&&typeof value.partial!=='boolean'||!Array.isArray(value.topErrors)||value.topErrors.length>5
    ||value.topErrors.some(e=>!e||!DESCRIPTIONS.includes(e.description)||!FEATURES.includes(e.feature)||!count(e.count)||e.lastSeen!==null&&!instant(e.lastSeen)))return null;
  return {occurrenceCount:value.occurrenceCount,groupCount:value.groupCount,periodStart:value.periodStart,queriedAt:value.queriedAt,partial:!!value.partial,
    topErrors:value.topErrors.map(({description,feature,count,lastSeen})=>({description,feature,count,lastSeen}))};
}
function homeDocumentState(value){
  if(!value||value.version!==1)return null;
  const part=(name,project)=>{
    if(value[name]?.unavailable===true)return unavailable();
    const data=project(value[name]?.data);return data?{data}:unavailable();
  };
  return {version:1,traffic:part('traffic',trafficData),errors:part('errors',errorData)};
}
function trafficChart(data,days=7){
  const selected=data.daily.slice(-days),maximum=Math.max(2,...selected.map(entry=>entry.value));
  const step=10**Math.floor(Math.log10(maximum)),upper=Math.ceil(maximum/(2*step))*(2*step);
  const x=index=>52+index*630/(days-1),y=value=>168-value*140/upper;
  const grid=[0,upper/2,upper].map(value=>`<line class="admin-home-chart-grid" x1="52" y1="${y(value)}" x2="682" y2="${y(value)}"/><text class="admin-home-chart-label" x="42" y="${y(value)+4}" text-anchor="end">${value.toLocaleString('ko-KR')}</text>`).join('');
  const points=selected.map((entry,index)=>`${x(index)},${y(entry.value)}`).join(' ');
  const marks=selected.map((entry,index)=>`<circle class="admin-home-chart-point" cx="${x(index)}" cy="${y(entry.value)}" r="3"><title>${entry.date}: ${entry.value.toLocaleString('ko-KR')}명</title></circle>`).join('');
  const indices=days===7?[0,3,6]:[0,7,14,21,29];
  const labels=indices.map(index=>`<text class="admin-home-chart-label" x="${x(index)}" y="200" text-anchor="${index===0?'start':index===days-1?'end':'middle'}">${selected[index].date.slice(5).replace('-','/')}</text>`).join('');
  return `<title id="chart-title">최근 ${days}일 활성 방문자</title><desc id="chart-description">${selected[0].date}부터 ${selected.at(-1).date}까지의 GA4 수집 결과입니다. 오늘 수치는 집계 중이며 정확한 값은 아래 데이터 표에서 확인하세요.</desc>${grid}<polyline class="admin-home-chart-line" points="${points}"/>${marks}${labels}`;
}
function renderHomeDocument($,value){
  const state=homeDocumentState(value);if(!state||!$('#admin-content').length)return;
  $('#'+BOOTSTRAP_ID).remove();
  const encoded=JSON.stringify(state).replace(/[<>&\u2028\u2029]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
  $('<script>').attr({id:BOOTSTRAP_ID,type:'application/json'}).text(encoded).appendTo('#admin-content');
  $('#admin-traffic-chart').attr('aria-busy','false');$('#admin-errors-list').empty().attr('aria-busy','false');
  const traffic=state.traffic.data;
  if(traffic){
    METRICS.forEach((m,i)=>{$('#admin-traffic-'+m).text(traffic.current[m].toLocaleString('ko-KR'));$('#admin-previous-'+m).text(`어제 ${traffic.previous[m].toLocaleString('ko-KR')}${UNITS[i]}`);});
    $('#admin-traffic-chart').html(trafficChart(traffic));
    $('#admin-traffic-rows').empty();for(const entry of traffic.daily.slice(-7))$('<tr>').append($('<th>').attr('scope','row').text(entry.date),$('<td>').text(entry.value.toLocaleString('ko-KR')+'명')).appendTo('#admin-traffic-rows');
    $('#trend-range').text(`기간: ${traffic.daily.at(-7).date}–${traffic.today} · 오늘 집계 중`);
    $('#admin-traffic-source').text(`GA4 · ${traffic.hostnames ? '운영 도메인 3개' : traffic.hostname} 일반 페이지 · 조회 ${formatTime(traffic.queriedAt)} (한국 시간)`);
    $('#admin-traffic-status').text(traffic.limited?'GA4의 데이터 제한 또는 표본 추출이 적용된 결과입니다. 오늘 수치는 집계 중입니다.':'GA4 수집 결과입니다. 수집되지 않은 날짜는 0으로 표시하며 집계 지연이 있을 수 있습니다.');
    $('[data-trend-days]').removeAttr('disabled');
  }else{
    METRICS.forEach(m=>{$('#admin-traffic-'+m).text('—');$('#admin-previous-'+m).text('어제 —');});
    $('#admin-traffic-chart').empty();$('#admin-traffic-rows').empty();$('#admin-traffic-source').text('');$('#trend-range').text('조회 실패');
    $('#admin-traffic-status').text('방문 통계를 불러오지 못했습니다. 잠시 후 방문 통계 새로고침을 눌러 주세요.');$('[data-trend-days]').attr('disabled','');
  }
  const errors=state.errors.data;
  if(errors){
    $('#admin-error-count').text((errors.partial?'≥ ':'')+errors.occurrenceCount.toLocaleString('ko-KR'));
    $('#admin-error-groups').text((errors.partial?'≥ ':'')+errors.groupCount.toLocaleString('ko-KR'));
    $('#admin-errors-status').text(errors.partial?'조회 범위를 초과해 일부 결과만 표시합니다. 건수는 확인된 항목의 합계입니다.':errors.groupCount===0?'최근 24시간에 수집된 Cloud Run 오류가 없습니다.':'최근 24시간에 수집된 주요 오류입니다.');
    errors.topErrors.forEach((error,index)=>{
      const row=$('<li>'),detail=$('<div>');detail.append($('<h3>').text(error.description),$('<p>').attr('class','color-text-001').text(`${error.feature} · 최근 발생 ${formatTime(error.lastSeen)} (한국 시간)`));
      row.append($('<span>').attr('class','admin-home-error-rank color-text-001').text(String(index+1).padStart(2,'0')),detail,$('<span>').attr('class','ui-chip color-tint-theme shape-capsule').text(error.count.toLocaleString('ko-KR')+'건')).appendTo('#admin-errors-list');
    });
    $('#admin-errors-source').text(`Cloud Run · Error Reporting · ${formatTime(errors.periodStart)}부터 · 조회 ${formatTime(errors.queriedAt)} (한국 시간)`);
  }else{
    $('#admin-error-count, #admin-error-groups').text('—');$('#admin-errors-source').text('');
    $('#admin-errors-status').text('오류 데이터를 불러오지 못했습니다. 잠시 후 오류 새로고침을 눌러 주세요.');
  }
}
function readHomeDocument($){
  const nodes=$('#'+BOOTSTRAP_ID);if(!nodes.length)return null;
  const failed=()=>homeDocumentState({version:1});
  if(nodes.length!==1||nodes.attr('type')!=='application/json'||!nodes.parents('#admin-content').length)return failed();
  try{return homeDocumentState(JSON.parse(nodes.text()))||failed();}catch{return failed();}
}
module.exports={trafficData,errorData,homeDocumentState,renderHomeDocument,readHomeDocument};
