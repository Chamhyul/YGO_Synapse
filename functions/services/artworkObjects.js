'use strict';
const {createHash}=require('node:crypto');
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');

function databaseUrl(value,project,role) {
  const url=new URL(value);
  const direct=url.hostname==='db.'+project+'.supabase.co' && url.username===role;
  const pool=url.hostname.endsWith('.pooler.supabase.com') && url.username===role+'.'+project;
  if (!/^[a-z0-9]{20}$/.test(project) || !['postgres:','postgresql:'].includes(url.protocol) ||
      url.pathname!=='/postgres' || url.hash || !url.password || !(direct||pool) ||
      url.searchParams.size!==1 || url.searchParams.get('sslmode')!=='verify-full')
    throw Error('INVALID_ARTWORK_DATABASE');
  return value;
}

// 해시 객체는 덮어쓰지 않는다. 재실행으로 이미 있는 파일도 실제 바이트를 확인한다.
function objectStore(bucket) {
  async function read(key,expected) {
    const [bytes]=await bucket.file(key).download();
    if (expected && digest(bytes)!==expected) throw Error('ARTWORK_OBJECT_MISMATCH');
    return bytes;
  }
  async function put(key,bytes,type='application/octet-stream') {
    try {
      await bucket.file(key).save(bytes,{resumable:false,validation:'crc32c',
        metadata:{contentType:type,cacheControl:'private, no-store'},preconditionOpts:{ifGenerationMatch:0}});
    } catch(e) { if (Number(e.code)!==412) throw e; }
    await read(key,digest(bytes));
  }
  return {read,put};
}
async function transaction(pool,fn) {
  const connection=await pool.connect();
  try {
    await connection.query('BEGIN');
    const result=await fn(connection);
    await connection.query('COMMIT');
    return result;
  } catch(e) {
    await connection.query('ROLLBACK').catch(()=>{});
    throw e;
  } finally { connection.release(); }
}
module.exports={databaseUrl,digest,objectStore,transaction};
