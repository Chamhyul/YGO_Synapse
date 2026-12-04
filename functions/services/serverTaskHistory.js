'use strict';
const {EVENT,JOBS,OUTCOMES,REASONS,COUNTS}=require('../utils/serverTaskLog');
const {queryOf,historyPage}=require('./adminActionHistory');
const SOURCES=Object.freeze({
  'cards.full':['autocrawlfull'],'cards.quick':['autocrawlquick'],'cards.resume':['autocrawltask'],
  'cards.manual':['triggerautocrawl','adminhandleoperationrequest'],
  'membership.drive':['syncyoutubemembershipcsvfromdrive'],'storage.history':['compactuserwriterhistory']
});
function normalize(entry,q){
 const p=entry?.jsonPayload,time=Date.parse(p?.occurredAt);
 if(entry?.resource?.type!=='cloud_run_revision'||p?.event!==EVENT||!Object.hasOwn(JOBS,p.job)||!SOURCES[p.job].includes(entry.resource.labels?.service_name)
   ||!/^[a-f0-9]{32}$/.test(p.id||'')||!OUTCOMES.includes(p.outcome)||!REASONS.includes(p.reason)||!['schedule','queue','manual'].includes(p.trigger)
   ||!Number.isFinite(time)||time<q.since||time>q.until||q.type!=='all'&&JOBS[p.job]!==q.type||q.outcome!=='all'&&p.outcome!==q.outcome)return null;
 const row={id:p.id,job:p.job,trigger:p.trigger,outcome:p.outcome,reason:p.reason,occurredAt:new Date(time).toISOString()};
 if(Number.isSafeInteger(p.durationMs)&&p.durationMs>=0&&p.durationMs<=3600000)row.durationMs=p.durationMs;
 for(const key of COUNTS)if(Number.isSafeInteger(p[key])&&p[key]>=0&&p[key]<=100000000)row[key]=p[key];
 if(['timeout','network','configuration','storage','unknown'].includes(p.errorKind))row.errorKind=p.errorKind;
 return row;
}
function createServerTaskHistory({list,now=Date.now}){
 return async params=>{
  const q=queryOf(params,now(),{types:['all','cards','membership','maintenance'],outcomes:['all',...OUTCOMES],scope:'server'});
  const services=[...new Set(Object.values(SOURCES).flat())];
  const filter=['resource.type="cloud_run_revision"',`resource.labels.service_name=~"^(${services.join('|')})$"`,
   `jsonPayload.event="${EVENT}"`,`timestamp >= "${new Date(q.since).toISOString()}"`,`timestamp <= "${new Date(q.until).toISOString()}"`,
   ...(q.type==='all'?[]:['('+Object.keys(JOBS).filter(job=>JOBS[job]===q.type).map(job=>`jsonPayload.job="${job}"`).join(' OR ')+')']),
   ...(q.outcome==='all'?[]:[`jsonPayload.outcome="${q.outcome}"`])].join(' AND ');
  return historyPage({list,q,filter,normalize,now});
 };
}
module.exports={createServerTaskHistory,normalize,SOURCES};
