'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseRequest, cardIndex, createHandler, createLimiter } = require('../services/illustrationDelivery');
const headers = { referer:'https://ygo-synapse.web.app/' };

test('only exact card routes accepted, no traversal or whole index', () => {
  assert.deepEqual(parseRequest('/api/illustrations/4007_1.webp'), { cid: '4007', ciid: '1' });
  for (const path of ['/api/illustrations/index.json', '/api/illustrations/../secret', '/api/illustrations/0.json', '/api/illustrations/12_0.webp']) assert.equal(parseRequest(path), null);
});
test('metadata excludes other cards and sensitive fields', () => {
  const result = cardIndex({ files: { '12_1': { sourceImageId: '33', storagePath: 'secret', downloadTokens: 'secret' }, '13_1': {} } }, '12');
  assert.deepEqual(Object.keys(result.files), ['12_1']);
  assert(!JSON.stringify(result).includes('secret'));
});
test('burst guard rejects excess requests', () => {
  const allow = createLimiter(1); assert(allow('a')); assert(!allow('a')); assert(allow('b'));
});
function response() { return { headers: {}, statusCode: 200, setHeader(k,v) { this.headers[k]=v; }, status(v) { this.statusCode=v; return this; }, end() {}, send(v) { this.body=v; }, json(v) { this.body=v; } }; }
test('handler reads only private image path and prevents shared caching', async () => {
  let path;
  const handler = createHandler({ download: async p => { path=p; return Buffer.from('image'); }, checkAccess:()=>null });
  const res=response(); await handler({ method:'GET', path:'/api/illustrations/12_1.webp', ip:'a', headers },res);
  assert.equal(path,'private/illustrations/12_1.webp'); assert.equal(res.statusCode,200);
  assert.equal(res.headers['Cache-Control'],'private, no-store');
});
test('invalid, throttled, and missing requests do not expose error details', async () => {
  for (const [method,path,allow,code] of [['POST','/api/illustrations/12.json',true,405],['GET','/api/illustrations/index.json',true,404],['GET','/api/illustrations/12.json',false,429],['GET','/api/illustrations/12.json',true,404]]) {
    const handler=createHandler({ download:async()=>{throw Object.assign(new Error('secret'),{code:404});},checkAccess:()=>allow ? null : {status:429} });
    const res=response();await handler({method,path,ip:'a',headers},res);assert.equal(res.statusCode,code);assert.equal(res.body,undefined);
  }
});
test('구형 이미지와 목록의 외부 요청은 요청량 집계와 Storage 접근 전에 차단한다', async () => {
  let reads = 0, checks = 0;
  const handler = createHandler({ download:async () => { reads++; return Buffer.from('{"files":{}}'); },
    checkAccess:() => { checks++; return null; } });
  for (const path of ['/api/illustrations/12_1.webp', '/api/illustrations/12.json']) {
    for (const requestHeaders of [{}, { referer:'https://elsewhere.example/' }, { origin:'null' },
      { origin:'https://ygo-synapse.web.app', referer:'https://elsewhere.example/' }]) {
      const res=response();
      await handler({ method:'GET', path, ip:'a', headers:requestHeaders },res);
      assert.equal(res.statusCode,403);
      assert.equal(res.headers['Cache-Control'],'private, no-store');
    }
  }
  assert.deepEqual([reads,checks],[0,0]);
  const res=response();
  await handler({ method:'GET', path:'/api/illustrations/12.json', ip:'a', headers },res);
  assert.equal(res.statusCode,200);
  assert.deepEqual([reads,checks],[1,1]);
});

test('Cloud Run과 같은 키로 서명한 구형 경로만 Storage에서 읽고 다른 카드에 재사용하지 않는다',async()=>{
  const {createImageAccess}=require('../services/illustrationAccess');
  const secret=require('node:crypto').randomBytes(32).toString('hex');
  const issuer=createImageAccess({secret}),reader=createImageAccess({secret});
  const paths=['/api/illustrations/4007_1.webp','/api/illustrations/4007.json'];
  const {urls}=await issuer.issue({headers},{paths},async()=>{});
  let reads=0;
  const handler=createHandler({checkAccess:req=>reader.check(req,req.path,req.search),
    download:async()=>{reads++;return Buffer.from('{"files":{}}');}});
  for (const url of urls){
    const {pathname,search}=new URL(url,'https://localhost');
    for(const [path,query,expected] of [[pathname,'',403],[pathname.replace('4007','4008'),search,403],[pathname,search,200]]){
      const res=response();
      await handler({headers:{referer:'https://ygosynapse.com/'},method:'GET',path,search:query},res);
      assert.equal(res.statusCode,expected);
    }
  }
  assert.equal(reads,2);
});
