'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('../server.cjs');
const { artworkObjectPath, createArtworkDelivery, loadArtworkAssets, parseArtworkRequest, sha256 } = require('../artwork-delivery.cjs');
const inventory = require('../../../public/backend/inventory-state.js');

const current = { cid:'4842', id:'15834', locale:'ja', ciid:1, image_ciid:1, image_variant:'jp' };
const otherRegion = { ...current, id:'45412', locale:'en', image_variant:'base' };
const webp = Buffer.from('example asset');
const hash = sha256(webp);
const endpoint = source => `/api/v2/artwork-sources/${source}`;

test('운영 매니페스트의 해시와 이미지 경로를 확인하고 지정한 판본만 읽는다', async () => {
  const index = { '4842:ja:1': { sha256:hash, object:artworkObjectPath('4842',hash), overframe:true, sourceId:current.id } };
  const bytes = Buffer.from(JSON.stringify({ schemaVersion:1, imageSpec:{ mimeType:'image/webp', longestSide:512 }, index }));
  const object = `system/illustrations/v2/${sha256(bytes)}.json`;
  const assets = await loadArtworkAssets({ artworkManifestObject:object }, async key => {
    assert.equal(key, object);
    return bytes;
  });
  assert.deepEqual(assets['4842:ja:1'], { sha256:hash, sourceId:current.id, overframe:true });
  await assert.rejects(loadArtworkAssets({ artworkManifestObject:object }, async () => Buffer.concat([bytes, Buffer.from(' ')])),
    /INVALID_ARTWORK_MANIFEST_HASH/);
  const invalid = Buffer.from(bytes.toString().replace('private/illustrations/v2/4842', 'private/illustrations/v2/1234'));
  await assert.rejects(loadArtworkAssets({ artworkManifestObject:`system/illustrations/v2/${sha256(invalid)}.json` }, async () => invalid),
    /INVALID_ARTWORK_MANIFEST_ENTRY/);
});

test('정확히 연결된 지역판만 해시 경로로 제공하고 기존 지역판은 파일명을 유지한다', async () => {
  const objects = [];
  const deliver = createArtworkDelivery({
    findSource: id => [current, otherRegion].find(source => source.id === id),
    lookupAsset: source => source.locale === 'en' ? { sha256:hash } : undefined,
    readObject: async object => { objects.push(object); return webp; },
  });
  const versioned = parseArtworkRequest(`${endpoint(otherRegion.id)}/${hash}.webp`);
  const result = await deliver(versioned);
  assert.equal(result.status, 200);
  assert.equal(result.headers.ETag, `"${hash}"`);
  assert.equal(result.bytes, webp);
  assert.deepEqual(objects, [artworkObjectPath('4842', hash)]);
  assert.equal((await deliver(versioned, `"${hash}"`)).status, 304);
  assert.equal((await deliver({ ...versioned, sourceId:current.id })).code, 'IMAGE_VERSION_NOT_FOUND');
  assert.equal(objects.length, 2);
  assert.equal((await deliver(parseArtworkRequest(`${endpoint(current.id)}.webp`))).status, 200);
  assert.equal(objects.at(-1), 'private/illustrations/4842_1_jp.webp');
  assert.equal((await deliver(parseArtworkRequest(`${endpoint('1')}.webp`))).code, 'IMAGE_LINK_UNCONFIRMED');
});

test('파일이 없거나 해시와 실제 파일이 다르면 이미지를 반환하지 않는다', async () => {
  const options = { findSource: () => current, lookupAsset: () => ({ sha256:hash }) };
  const request = { sourceId:current.id, version:hash };
  assert.equal((await createArtworkDelivery({ ...options, readObject: async () => Buffer.alloc(0) })(request)).status, 503);
  const missing = async () => { throw Object.assign(Error('Missing object'), { code:404 }); };
  assert.equal((await createArtworkDelivery({ ...options, readObject:missing })(request)).status, 404);
});

test('카드 상세·보유 카드 일괄 조회·보유 초기 화면에 동일한 연결을 제공한다', async t => {
  const source = { id:current.id, cid:current.cid, locale:current.locale, ciid:1, groupId:null, imageCiid:1, imageVariant:'jp', released:true };
  const print = { id:'21', cid:current.cid, locale:'ja', number:null, numberStatus:'not_assigned', packName:'테스트' };
  const rarity = { id:'12', labels:{}, displayCodes:{} };
  const item = { id:'1', cid:current.cid, artworkSourceId:source.id, artworkId:'source:'+source.id, variantId:'40633',
    printingId:print.id, rarityId:rarity.id, sourceCiid:1, quantity:'1', name:'테스트', locationId:'1', locationName:'테스트', isActive:true };
  const card = { cid:current.cid, name:'테스트', revision:'1', artworks:inventory.groupSources([source]), variants:[{ id:item.variantId }] };
  const loginView = {
    version:1, rulesVersion:1, complete:true, locale:'ja', profile:{ userId:'test-user', revision:'1' },
    generation:'1', inventoryState:'active', hasProfile:true, preferences:{},
    summary:{ quantity:'1', entries:1, printings:1 }, items:[item], itemCount:1, locations:[{ id:'1', name:'테스트' }],
    catalog:{ cards:inventory.pack('cards',[card]), printings:inventory.pack('printings',[print]),
      sources:inventory.pack('sources',[source]), rarities:inventory.pack('rarities',[rarity]), numbers:[], localizations:[] },
  };
  const app = createServer({
    config:{ environment:'preview', mode:'demo', webRoot:'/missing' },
    database:{ close:async()=>{} },
    authentication:{ verify:async()=>'test-user', verifyAppCheck:async()=>{}, currentAccount:async()=>({}) },
    repository:{
      card:async()=>card,
      inventoryCardBatches:async()=>({ groups:[{ index:0, cards:[card] }] }),
      loginView:async()=>loginView,
      membershipStatus:async()=>({ status:'unknown' }),
    },
    artworkAssets:{ '4842:ja:1':{ sha256:hash, sourceId:source.id, overframe:true } },
  });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const base = 'http://127.0.0.1:'+app.server.address().port;
  async function json(path, options) {
    const response = await fetch(base + path, options);
    assert.equal(response.status, 200);
    return response.json();
  }
  const detail = await json('/api/v2/cards/4842');
  const batch = await json('/api/v2/catalog/inventory-batches', { method:'POST', headers:{ 'Content-Type':'application/json' }, body:'{}' });
  const { initialView } = await json('/api/v2/registration?includeUserData=true&initialView=inventory-v1');
  const projection = inventory.projectedCards(inventory.validate(initialView, 'test-user'))[0];
  for (const result of [detail.card, batch.groups[0].cards[0], projection]) {
    assert.equal(result.artworks[0].sources[0].imageAssetHash, hash);
    assert.equal(result.artworks[0].sources[0].overframe, true);
    assert.equal(result.variants[0].id, '40633');
  }
  assert.equal(source.imageAssetHash, undefined);
  assert.equal(inventory.validate(loginView, 'test-user').decoded.sources[0].imageAssetHash, undefined);
  assert.throws(() => inventory.validate({ ...loginView, imageAssetHashes:{ '1':hash } }, 'test-user'));
  assert.throws(() => inventory.validate({ ...loginView, overframeSourceIds:[source.id] }, 'test-user'));
});
