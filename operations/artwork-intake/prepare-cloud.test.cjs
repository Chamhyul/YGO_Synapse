'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, mkdir, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { dirname, join } = require('node:path');
const { sha256, artworkObjectPath } = require('../../transition/api/artwork-delivery.cjs');
const { prepareManifest, servingManifest } = require('../../transition/prepare-artwork-manifest.cjs');
const { prepare, prepareArtifacts } = require('./prepare-cloud.cjs');

const bytes = Buffer.from('new');
const source = (cid, locale, officialCiid, displayCiid) => ({
  cid, locale, officialCiid, displayCiid, key:[cid,locale,officialCiid].join(':'), active:true,
});
function asset(sourceId, cid, data, printKey) {
  const hash = sha256(data);
  return { sourceId, sha256:hash, overframe:false, printKey,
    object:printKey ? 'private/illustrations/special/'+printKey+'/'+hash+'.webp' : artworkObjectPath(cid,hash) };
}
const write = (file, value) => writeFile(file, JSON.stringify(value));

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(),'artifacts-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const release = join(root,'release'), previous = join(root,'previous'), index = join(root,'hd.json');
  await mkdir(release);
  await mkdir(previous);
  const sources = {
    1:source('6100','ja',1,2), 2:source('6100','ja',-1,1), 3:source('6100','en',1),
    4:source('-1','ja',1), 5:source('6044','ja',-1),
  };
  const imageSpec = { mimeType:'image/webp', longestSide:512 };
  const original = { schemaVersion:1, imageSpec, index:{ '6100:ja:1':asset('1',6100,'original') } };
  const manifest = { schemaVersion:1, imageSpec, index:{
    '6100:ja:2':original.index['6100:ja:1'], '6100:ja:1':asset('2',6100,bytes), '6100:en:1':asset('3',6100,bytes),
  }, specialIndex:{
    '-1:ja:1':asset('4',-1,bytes,'special-ja-AAA-JP001'),
    '6044:ja:-1':asset('5',6044,bytes,'special-ja-BBB-JP002'),
  }};
  for (const row of [...Object.values(manifest.index),...Object.values(manifest.specialIndex)]) {
    const file = join(release,row.object);
    await mkdir(dirname(file),{ recursive:true });
    await writeFile(file, row.sourceId === '1' ? 'original' : bytes);
  }
  async function persist() {
    await write(join(previous,'manifest.json'),original);
    await write(join(release,'manifest.json'),manifest);
    await write(join(release,'source-map.json'),{schemaVersion:1,sources});
    return prepareManifest(release);
  }
  await write(index,{version:1,files:{}});
  const prepared = await persist();
  return { inputs:{release,previous,index}, manifest, sources, original, persist, prepared };
}

test('표시 CIID로 이동한 기존 ID와 음수 CID·CIID를 보존하고 동일 경로는 한 번만 준비한다', async t => {
  const { inputs, prepared } = await fixture(t);
  assert.deepEqual(await prepareManifest(inputs.release),prepared);
  const slim = await readFile(join(inputs.release,prepared.object));
  assert.equal((await servingManifest(slim)).object,prepared.object);
  assert.equal(prepared.entries,5);
  const plan = await prepareArtifacts(inputs);
  assert.equal(plan.artwork.manifestHash,sha256(slim));
  const webps = plan.files.filter(row=>row.object.endsWith('.webp'));
  assert.equal(webps.length,3);
  assert.equal(new Set(webps.map(row=>row.object)).size,3);
  assert.equal(webps.filter(row=>row.object.includes('/special/')).length,2);
  const { job, files } = await prepare({...inputs,imageDigest:'a'.repeat(64),secretVersion:'1'});
  assert.deepEqual(files,plan.files);
  const env = job.spec.template.spec.template.spec.containers[0].env;
  for (const [key,value] of Object.entries(plan.inputs)) assert.equal(env.find(row=>row.name===key).value,value);
});

test('소스가 없는 이전 키도 원래 해시를 명시했을 때만 목록에서 제외한다', async t => {
  const { inputs, original, persist } = await fixture(t);
  const row = original.index['7100:en:1'] = asset(null,7100,'unused');
  await persist();
  await assert.rejects(prepareArtifacts(inputs),/INCOMPLETE_RELEASE/);
  const file = join(inputs.release,'retired-keys.json');
  await write(file,{'7100:en:1':sha256('wrong')});
  await assert.rejects(prepareArtifacts(inputs),/INCOMPLETE_RELEASE/);
  await write(file,{'7100:en:1':row.sha256});
  await prepareArtifacts(inputs);
  await write(file,{'7100:en:1':row.sha256,'6100:ja:1':original.index['6100:ja:1'].sha256});
  await assert.rejects(prepareArtifacts(inputs),/INVALID_RETIRED_KEY/);
});

test('최종 키가 같아도 원천 소스 누락, ID 재배정, 잘못된 공식 CIID는 차단한다', async t => {
  const { inputs, manifest, original, sources, persist } = await fixture(t);
  original.index['6100:ja:1'].sourceId = '9';
  manifest.index['6100:ja:2'] = asset('1',6100,'original');
  await persist();
  await assert.rejects(prepareArtifacts(inputs),/PREVIOUS_SOURCE_LOST/);
  original.index['6100:ja:1'].sourceId = '1';
  manifest.index['6100:ja:2'].sourceId = '3';
  await persist();
  await assert.rejects(prepareArtifacts(inputs),/UNMAPPED_ACTIVE_SOURCE/);
  manifest.index['6100:ja:2'].sourceId = '1';
  sources[1] = source('6100','ja',0,2);
  await persist();
  await assert.rejects(prepareArtifacts(inputs),/INVALID_SOURCE_IDENTITY/);
});

test('경로가 맞아도 WebP·서빙 매니페스트의 해시가 다르면 준비를 중단한다', async t => {
  const { inputs, manifest, prepared } = await fixture(t);
  const image = join(inputs.release,manifest.specialIndex['-1:ja:1'].object);
  await writeFile(image,'wrong');
  await assert.rejects(prepareArtifacts(inputs),/INVALID_WEBP/);
  await writeFile(image,bytes);
  await writeFile(join(inputs.release,prepared.object),'{}');
  await assert.rejects(prepareArtifacts(inputs),/MISSING_SERVING_MANIFEST/);
  await assert.rejects(prepareManifest(inputs.release),{code:'EEXIST'});
});
