'use strict';
const {createIntakeReview}=require('./artworkIntakeReview');
const {createOverframeReview}=require('./adminOverframeReview');
const {databaseUrl,digest,objectStore,transaction}=require('./artworkObjects');
const {keyOf}=require('./adminActionLog');
const uploadPrefix='/admin/overframe-media/uploads/';
const issue=(status,message)=>Object.assign(Error(message),{status,code:'OVERFRAME_REVIEW_ERROR'});
const stale=()=>issue(409,'판본 또는 검수 자료가 바뀌었습니다. 다시 조회해 주세요.');
const type='image/webp';

async function webp(bytes,format) {
  const sharp=require('sharp');
  const image=sharp(bytes,{limitInputPixels:format?20000000:25000000,failOn:'warning'});
  const info=await image.metadata();
  if (info.pages>1 || !['jpeg','png','webp'].includes(info.format) || (format && info.format!==format)) throw Error('INVALID_IMAGE');
  return image.rotate().resize(512,512,{fit:'inside'}).webp({quality:92}).toBuffer();
}

function createArtworkReview({pool,objects,now=Date.now}) {
  async function monitor() {
    const {rows}=await pool.query('select started_at,finished_at,summary from artwork.runs order by started_at desc limit 20');
    if(!rows.length)return {unavailable:'disabled'};
    const history=rows.filter(r=>r.finished_at).map(r=>({...r.summary,startedAt:+r.started_at,finishedAt:+r.finished_at}));
    const interval=21600000;
    // 한국 시간 00·06·12·18시. 수집 직후 수동으로 시작된 회차는 정기 시각을 밀지 않는다.
    const nextAt=Math.ceil((+rows[0].started_at+32400000+1)/interval)*interval-32400000;
    return {cloud:true,history,interval,nextAt,heartbeatAt:+(rows[0].finished_at||rows[0].started_at),
      runningAt:rows[0].finished_at?0:+rows[0].started_at,
      stale:now()>(rows[0].finished_at?nextAt+300000:+rows[0].started_at+5400000),
      lastSuccessAt:history.find(r=>r.status==='success')?.finishedAt||null};
  }
  async function snapshot() {
    const {rows:[{generation,jobs,decisions}]}=await pool.query(
      'select generation, (select jsonb_object_agg(key,payload) from artwork.tasks) jobs, '+
      '(select jsonb_object_agg(key,decision) from artwork.decisions) decisions from artwork.state where singleton');
    const state={decisions:decisions||{},history:[]};
    const store={read:async()=>state,async update(change){
      const result=await change(state);
      const event=state.history[0],{caseId:key,previous,decision}=event;
      if(!decision.publication && !jobs?.[key] && (previous.publication||previous.archivedSource)){
        const {sourceId,overframe}=previous.publication||previous.archivedSource;
        decision.archivedSource={sourceId,overframe};
        decision.cardName=previous.cardName;
      }
      await transaction(pool,async db=>{
        // 최종 쓰기 동안만 수집 작업의 목록 교체와 직렬화한다.
        await db.query('select pg_advisory_xact_lock(1704, 512)');
        const {rows:[current]}=await db.query('select generation from artwork.state where singleton');
        if(current.generation!==generation)throw stale();
        const {rows:[old]}=await db.query('select revision from artwork.decisions where key=$1',[key]);
        if((old?.revision||0)!==previous.revision)throw stale();
        const asset=decision.publication;
        if(asset){
          const {rowCount}=await db.query(
            "select 1 from catalog.artwork_sources s where s.id=$1 and concat_ws(':',s.cid,s.locale,s.official_ciid)=$2 "+
            'and exists(select 1 from catalog.printing_variants v where v.artwork_source_id=s.id and v.is_active)',[asset.sourceId,key]);
          if(!rowCount)throw stale();
          await db.query('insert into artwork.published(key,source_id,sha256,overframe) values($1,$2,$3,$4) '+
            'on conflict(key) do update set source_id=excluded.source_id,sha256=excluded.sha256,overframe=excluded.overframe',
            [key,asset.sourceId,asset.sha256,asset.overframe]);
        } else await db.query('delete from artwork.published where key=$1',[key]);
        await db.query('insert into artwork.decisions(key,revision,decision) values($1,$2,$3) '+
          'on conflict(key) do update set revision=excluded.revision,decision=excluded.decision',[key,decision.revision,decision]);
        await db.query('insert into artwork.history(key,revision,event) values($1,$2,$3)',[key,decision.revision,event]);
      });
      return result;
    }};
    const review=createIntakeReview({store,legacy:[],names:new Map(),directory:'private/intake',
      release:'private/illustrations/v2',loadJobs:async()=>jobs||{},readMedia:objects.read});
    const view=await review.snapshot();
    async function media(url) {
      if(url.startsWith(uploadPrefix)){
        const file=url.slice(uploadPrefix.length);
        if(!/^[0-9a-f]{64}\.webp$/.test(file)||!Object.values(state.decisions).some(d=>d.upload?.image===url))return null;
        return {bytes:await objects.read('private/intake/uploads/'+file,file.slice(0,64)),type};
      }
      return review.read(view.files,url);
    }
    const service=createOverframeReview({cases:view.cases,store,
      async storeArtwork(data){
        const match=typeof data==='string' && data.length<=8388632 && /^data:image\/(jpeg|png|webp);base64,(.+)$/.exec(data);
        let bytes;
        try {
          if(!match)throw Error();
          const source=Buffer.from(match[2],'base64');
          if(source.length>6291456||source.toString('base64')!==match[2])throw Error();
          bytes=await webp(source,match[1]);
        }catch{throw issue(400,'6MB 이하의 정지 이미지(JPEG, PNG, WebP)를 선택해 주세요.');}
        const hash=digest(bytes),file=hash+'.webp';
        await objects.put('private/intake/uploads/'+file,bytes,type);
        return {id:'upload:'+hash,image:uploadPrefix+file,uploaded:true};
      },
      async preparePublication(item,target){
        if(!/^[1-9]\d{0,17}$/.test(item.sourceId))throw stale();
        let bytes;
        if(target.uploaded) {
          const hash=target.id.slice(7);
          if(!/^[a-f0-9]{64}$/.test(hash))throw stale();
          bytes=await objects.read('private/intake/uploads/'+hash+'.webp',hash);
        }else{
          if(!['originals','release'].includes(target.asset?.kind))throw stale();
          const saved=await media(target.image);
          if(!saved)throw stale();
          bytes=target.asset.kind==='release'?saved.bytes:await webp(saved.bytes);
        }
        const sha256=digest(bytes);
        await objects.put('private/illustrations/v2/'+item.cid+'/'+sha256+'.webp',bytes,type);
        return {sha256,sourceId:item.sourceId,overframe:Boolean(item.of)};
      }});
    return {media,service};
  }
  const applied=item=>({...item,applied:!!item.decision.publication});
  return {monitor,async media(url){return (await snapshot()).media(url);},
    async list(){
      const {cases}=await (await snapshot()).service.list();
      return {cases:cases.map(applied),monitor:await monitor(),canUpload:true,canPublish:true,environment:'production'};
    },
    async save(input,access,authorize){
      const {service}=await snapshot();
      const result=await service.save(input,{uid:keyOf(access.uid),role:access.role},authorize);
      return {item:applied(result.item)};
    }};
}
function configuredReview(admin,env=process.env){
  if(env.ADMIN_SESSION_BACKEND!=='supabase' || !env.K_SERVICE || !env.K_REVISION ||
     env.GOOGLE_APPLICATION_CREDENTIALS || Object.entries(env).some(([k,v])=>k.includes('EMULATOR')&&v))
    throw Error('INVALID_ARTWORK_RUNTIME');
  const connectionString=databaseUrl(env.ARTWORK_REVIEW_DATABASE_URL,env.SUPABASE_PROJECT_REF,'synapse_artwork_review');
  if(!env.TRANSITION_ARTWORK_BUCKET)throw Error('MISSING_ARTWORK_BUCKET');
  const pool=new (require('pg').Pool)({connectionString,max:2,connectionTimeoutMillis:5000,statement_timeout:12000});
  return createArtworkReview({pool,objects:objectStore(admin.storage().bucket(env.TRANSITION_ARTWORK_BUCKET))});
}
module.exports={createArtworkReview,configuredReview};
