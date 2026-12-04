'use strict';
// 공개 카드 자료만 변환한다. 운영 문서·사용자 데이터·DB에는 쓰지 않는다.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const locales=['ko','ja','ae','cn','en','de','fr','it','es','pt'];
const normalize=s=>String(s).normalize('NFC').replace(/\s+/gu,' ').trim();
function prepare(directory){
 const load=name=>JSON.parse(fs.readFileSync(path.join(directory,name),'utf8'));
 const source=load('blue-eyes-firestore-source.json');
 if(source.name!=='projects/ygo-synapse/databases/(default)/documents/cards/4007'||source.data.schemaVersion!==2)throw Error('CID 4007 운영 문서만 허용합니다.');
 const metadata=load('blue-eyes-pack-catalog-source.json'),details=load('blue-eyes-pack-resolution-source.json');
 const mapping=load('blue-eyes-rarity-mapping-source.json').langs;
 const info=source.data.info,packs=new Map(),rarities=new Map(),printings=[],issues=[],sources=[];
 const stat=value=>value==null||value===''?null:value==='?'?-1:Number.isInteger(value)&&value>=-1?value:(()=>{throw Error('알 수 없는 능력치');})();
 const card={cid:4007,card_type:info.card_type,properties:info.properties??null,lv:info.lv??null,attribute:info.attribute??null,race:info.race??null,atk:stat(info.atk),def:stat(info.def),pendulum_scale:stat(info.pendulum_scale),updated_at:new Date(source.data.updatedAt).toISOString()};
 const localizations=[];
 for(const [locale,loc]of locales.map(l=>[l,info[l]]).filter(([,v])=>v)){
  localizations.push({cid:4007,locale,name:loc.name,card_text:loc.text??null,pendulum_text:loc.text_pen??null});
  if(loc.ciid!==null&&!Array.isArray(loc.ciid))throw Error('CIID 목록 형식 오류');
  for(const ciid of loc.ciid||[]){if(!Number.isInteger(ciid)||ciid<1)throw Error('CIID 값 오류');sources.push({cid:4007,locale,official_ciid:ciid});}
  for(const [rawNumber,values]of Object.entries(loc.packs||{})){
   const [packName,...labels]=values;
   let candidates=Object.entries(metadata).filter(([key,p])=>key.endsWith('_'+locale)&&normalize(p.name)===normalize(packName));
   if(candidates.length>1)candidates=candidates.filter(([key])=>details[key]?.cids?.map(String).includes('4007'));
   if(candidates.length!==1)throw Error(`팩 PID 미확정: ${locale}/${rawNumber}`);
   const [key,pack]=candidates[0],pid=key.slice(0,-locale.length-1);
   packs.set(key,{pid,locale,name:pack.name,reported_card_count:pack.totalCards??null,updated_at:pack.updatedAt?new Date(pack.updatedAt).toISOString():null});
   const detail=details[key],position=detail?.cids?.map(String).indexOf('4007');
   const numberStatus=rawNumber==='(번호 없음)'?'not_assigned':'known';
   const number=numberStatus==='known'?rawNumber.normalize('NFC').trim().toUpperCase():null;
   const rarityKeys=[];
   for(const label of labels){
    const matched=mapping[String(locales.indexOf(locale))].flatMap((x,i)=>x&&x===label?[i]:[]);
    if(matched.length>1)throw Error(`레어도 대응 중복: ${locale}/${label}`);
    const row=matched[0],rkey=row===undefined?`unmapped:${locale}:${label}`:`row:${row}`;
    if(!rarities.has(rkey)){
     const aliases=row===undefined?[{locale,label}]:locales.flatMap((l,i)=>mapping[String(i)][row]?[{locale:l,label:mapping[String(i)][row]}]:[]);
     rarities.set(rkey,{key:rkey,display_code:row===undefined?null:mapping['10'][row]||null,sort_order:row??1000+locales.indexOf(locale),labels:aliases});
    }
    if(row===undefined)issues.push({type:'rarity_display_code_unmapped',locale,number,label});
    rarityKeys.push(rkey);
   }
   printings.push({cid:4007,pid,locale,number,number_status:numberStatus,position:position>=0?position+1:null,rarity_keys:[...new Set(rarityKeys)]});
  }
 }
 const payload={card,localizations,packs:[...packs.values()],printings,rarities:[...rarities.values()],artwork_sources:sources};
 const report={source:source.name,source_update_time:source.updateTime,counts:{cards:1,localizations:localizations.length,packs:packs.size,printings:printings.length,unnumbered:printings.filter(p=>p.number_status==='not_assigned').length,rarities:rarities.size,variants:printings.reduce((n,p)=>n+p.rarity_keys.length,0),artwork_sources:sources.length,confirmed_artworks:0,position_known:printings.filter(p=>p.position!==null).length},unresolved:{printing_artwork:'원본에 번호별 그림 정보 없음. 전체 artwork_id NULL',cross_locale_artwork:'CIID 숫자만으로 공통 그림을 묶지 않음. artwork_sources.artwork_id NULL',rarity_display_codes:issues},source_names_not_in_localizations:source.data.names.filter(n=>!localizations.some(l=>l.name===n)),source_numbers_not_in_printings:source.data.numbers.filter(n=>n!=='(번호 없음)'&&!printings.some(p=>p.number===n)),payload_sha256:crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex')};
 return {payload,report};
}
if(require.main===module){const directory=process.argv[2];if(!directory)throw Error('증거 디렉터리 필요');const {payload,report}=prepare(directory);fs.writeFileSync(path.join(directory,'blue-eyes-import-payload.json'),JSON.stringify(payload,null,2)+'\n');fs.writeFileSync(path.join(directory,'blue-eyes-import-report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));}
module.exports={prepare};
