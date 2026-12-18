'use strict';

const { parseArgs } = require('node:util');
const { mkdir } = require('node:fs/promises');
const path = require('node:path');
const { run } = require('./queue.cjs');
const { matchQueue } = require('./match.cjs');

async function main() {
  const {values,positionals} = parseArgs({allowPositionals:true,options:{
    output:{type:'string'}, release:{type:'string'}, catalog:{type:'string'}, seed:{type:'string'},
    limit:{type:'string',default:'30'}, database:{type:'boolean'}, public:{type:'boolean'}, verify:{type:'boolean'}, refresh:{type:'boolean'},
  }});
  const [mode] = positionals;
  if (positionals.length !== 1 || !['plan','sync','index','match'].includes(mode) || !values.output ||
      (mode !== 'index' && !values.release) ||
      (['plan','sync'].includes(mode) && [values.catalog,values.database,values.public].filter(Boolean).length!==1)) {
    throw Error('사용법: cli.cjs plan|sync|index|match --output DIR [--release DIR] [--catalog FILE | --database | --public] [--seed FILE] [--limit N] [--verify] [--refresh]');
  }
  const directory = path.resolve(values.output);
  if (values.release && directory === path.resolve(values.release)) throw Error('SEPARATE_OUTPUT_REQUIRED');
  await mkdir(directory,{recursive:true,mode:0o700});
  const options = {...values,mode,directory,limit:Number(values.limit)};
  const result = mode === 'match' ? {} : await run(options);
  if (mode === 'sync' || mode === 'match') result.matching = await matchQueue(options);
  console.log(JSON.stringify(result));
  if (result.discovery?.failures || result.index?.error || result.index?.mappingErrors || result.mappingErrors) process.exitCode = 2;
}

main().catch(e => {
  // 연결 문자열, 외부 응답 본문, DB 오류 원문은 출력하지 않는다.
  console.error(e.message.startsWith('사용법') || /^[A-Z_0-9]+$/.test(e.message) ? e.message :
    /^[A-Z_0-9]+$/.test(e.code) ? e.code : 'INTAKE_FAILED');
  process.exitCode = 1;
});
