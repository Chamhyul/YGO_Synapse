'use strict';
const fs=require('node:fs/promises');
const {randomUUID}=require('node:crypto');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {databaseUrl,objectStore,transaction,digest}=require('../../functions/services/artworkObjects');
const {run,loadDatabase}=require('./queue.cjs');
const {matchQueue}=require('./match.cjs');
const {readJSON}=require('./sources.cjs');

async function claim(pool,id) {
  return transaction(pool,async db=>{
    const {rows}=await db.query("update artwork.state set run_id=$1,lease_until=now()+interval '90 minutes' "+
      'where singleton and (run_id is null or lease_until<now()) returning index_hash',[id]);
    if(!rows.length)return null;
    await db.query("update artwork.runs set finished_at=now(),summary=$1 where finished_at is null",
      [{status:'failed',error:'INTERRUPTED'}]);
    await db.query('insert into artwork.runs(id) values($1)',[id]);
    return rows[0];
  });
}

async function finish(pool,id,summary,jobs,indexHash){
  await transaction(pool,async db=>{
    await db.query('select pg_advisory_xact_lock(1704, 512)');
    const {rowCount}=await db.query('update artwork.state set run_id=null,lease_until=null,'+
      'generation=generation+$2,index_hash=coalesce($3,index_hash) where singleton and run_id=$1',
      [id,jobs?1:0,indexHash]);
    if(!rowCount)throw Error('INTAKE_LEASE_LOST');
    if(jobs){
      await db.query('delete from artwork.tasks where not (key=any($1::text[]))',[Object.keys(jobs)]);
      await db.query('insert into artwork.tasks(key,payload) select key,value from jsonb_each($1::jsonb) '+
        'on conflict(key) do update set payload=excluded.payload where artwork.tasks.payload is distinct from excluded.payload',[jobs]);
    }
    await db.query('update artwork.runs set finished_at=now(),summary=$2 where id=$1',[id,summary]);
  });
}

function mediaFiles(jobs){
  const files=new Map();
  for(const job of Object.values(jobs)){
    for(const c of job.candidates){
      if(!/^originals\/[a-f0-9]{64}\.(jpg|png|webp)$/.test(c.object)||c.object.slice(10,74)!==c.sha256)
        throw Error('INVALID_CANDIDATE');
      files.set(c.object,c.sha256);
    }
    const hash=job.match?.reference?.sha256;
    if(hash){
      if(!/^[0-9a-f]{64}$/.test(hash))throw Error('INVALID_REFERENCE');
      files.set('references/'+hash+'.png',hash);
    }
  }
  return files;
}
async function execute({pool,objects,loadCatalog,baseHash,sourceHash,seedHash,request,limit=30}){
  const id=randomUUID(),lease=await claim(pool,id);
  if(!lease)return {status:'skipped',error:'INTAKE_ALREADY_RUNNING'};
  let directory;
  try{
    directory=await fs.mkdtemp(join(tmpdir(),'artwork-'));
    const release=directory+'/base';
    for(const name of ['base','references','originals'])await fs.mkdir(join(directory,name));
    const readJson=async hash=>{
      if(!/^[0-9a-f]{64}$/.test(hash))throw Error('INVALID_INPUT_HASH');
      return objects.read('private/intake/config/'+hash+'.json',hash);
    };
    const manifest=JSON.parse(await readJson(baseHash));
    const {rows:published}=await pool.query('select key,source_id::text as "sourceId",sha256,overframe from artwork.published');
    for(const row of published)manifest.index[row.key]={...row,provider:'user-supplied'};
    await fs.writeFile(release+'/manifest.json',JSON.stringify(manifest));
    await fs.writeFile(release+'/source-map.json',await readJson(sourceHash));
    const catalog=directory+'/catalog.json';
    await fs.writeFile(catalog,JSON.stringify(await loadCatalog()));
    const index=lease.index_hash||seedHash;
    if(index)await fs.writeFile(directory+'/hd-index.json',await readJson(index));
    const {rows}=await pool.query('select key,payload from artwork.tasks');
    const jobs=Object.fromEntries(rows.map(r=>[r.key,r.payload]));
    const file=directory+'/queue.json';
    const existing=mediaFiles(jobs);
    for(const [key,hash] of existing){
      try{await fs.writeFile(directory+'/'+key,await objects.read('private/intake/'+key,hash));}
      catch(e){if(Number(e.code)!==404)throw e;existing.delete(key);}
    }
    for(const job of Object.values(jobs)){
      const hash=job.match?.reference?.sha256;
      if(hash&&!existing.has('references/'+hash+'.png'))delete job.match;
    }
    await fs.writeFile(file,JSON.stringify({version:1,jobs}));
    const result=await run({directory,release,catalog,mode:'sync',limit,request,reserveComparisons:true});
    const matching=await matchQueue({directory,release,limit,request,
      readRelease:(cid,hash)=>objects.read('private/illustrations/v2/'+cid+'/'+hash+'.webp',hash)});
    const next=(await readJSON(file)).jobs;
    for(const [key,hash] of mediaFiles(next)){
      if(existing.has(key))continue;
      const bytes=await fs.readFile(directory+'/'+key);
      if(digest(bytes)!==hash)throw Error('ARTWORK_OBJECT_MISMATCH');
      await objects.put('private/intake/'+key,bytes);
    }
    const cached=await fs.readFile(directory+'/hd-index.json').catch(e=>{if(e.code!=='ENOENT')throw e;});
    const indexHash=cached&&digest(cached);
    if(indexHash && indexHash!==index)await objects.put('private/intake/config/'+indexHash+'.json',cached,'application/json');
    const summary={status:result.index?.error||result.index?.mappingErrors?'warning':'success',
      scanned:result.active,new:result.new,changed:result.changed,missing:result.missing,collected:result.processed,
      compared:matching.processed,matched:matching.matched,review:matching.review,waiting:matching.waiting,
      retry:result.retryScheduled,sourceErrors:result.sourceErrors,collectionBacklog:result.remaining,matchBacklog:matching.remaining};
    await finish(pool,id,summary,next,indexHash);
    return summary;
  }catch(e){
    await finish(pool,id,{status:'failed',error:'INTAKE_FAILED'}).catch(()=>{});
    throw e;
  }finally{if(directory)await fs.rm(directory,{recursive:true,force:true});}
}

async function main(env){
  const connectionString=databaseUrl(env.ARTWORK_CATALOG_DATABASE_URL,env.SUPABASE_PROJECT_REF,'synapse_artwork_job');
  if(!env.TRANSITION_ARTWORK_BUCKET||!env.CLOUD_RUN_JOB)throw Error('INVALID_JOB_CONFIG');
  const pool=new (require('pg').Pool)({connectionString,max:2,connectionTimeoutMillis:10000,statement_timeout:60000});
  try{
    const bucket=new (require('@google-cloud/storage').Storage)().bucket(env.TRANSITION_ARTWORK_BUCKET);
    const result=await execute({pool,objects:objectStore(bucket),loadCatalog:()=>loadDatabase(connectionString),
      baseHash:env.ARTWORK_BASE_HASH,sourceHash:env.ARTWORK_SOURCE_HASH,seedHash:env.ARTWORK_HD_INDEX_HASH});
    console.log(JSON.stringify(result));
  }finally{await pool.end();}
}
if(require.main===module)main(process.env).catch(()=>{console.error('INTAKE_FAILED');process.exitCode=1;});
module.exports={execute};
