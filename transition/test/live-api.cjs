'use strict';
const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const origin=process.env.TEST_ORIGIN;
assert.equal(origin,'https://ygo-synapse--supabase-transition-k3pcjmzo.web.app');
async function request(path,{token,body,headers={}}={}){
 const r=await fetch(origin+'/api/v2/'+path,{method:body===undefined?'GET':'POST',headers:{...headers,...(token?{Authorization:'Bearer '+token}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});
 return {status:r.status,body:await r.json()};
}
(async()=>{
 const card=(await request('cards/4007')).body.card;
 assert.equal(card.artworks.length,19);assert.equal(card.variants.length,545);
 const numbered=card.printings.find(p=>p.number==='QCAC-KR021'&&p.locale==='ko');assert.ok(numbered);
 const sources=card.artworks.flatMap(a=>a.sources);assert.equal(sources.length,93);
 if(process.env.TEST_DEFAULT_LINKS){
  const linked=sources.filter(s=>s.imageCiid!==null);assert.equal(linked.length,91);assert.ok(linked.every(s=>s.imageCiid===s.ciid&&s.imageVariant==='base'));
  const unique=[...new Map(linked.map(s=>[s.imageCiid,s])).values()];assert.equal(unique.length,17);
  for(const s of unique){const image=await fetch(origin+'/api/v2/artwork-sources/'+s.id+'.webp');assert.equal(image.status,200);assert.equal(image.headers.get('content-type'),'image/webp');assert.ok((await image.arrayBuffer()).byteLength>100);}
 }else assert.ok(sources.every(s=>s.imageCiid===null&&s.imageVariant===null));
 const missing=sources.find(s=>s.imageCiid===null);
 const unconfirmed=await fetch(origin+'/api/v2/artwork-sources/'+missing.id+'.webp');assert.equal(unconfirmed.status,404);assert.equal((await unconfirmed.json()).code,'IMAGE_LINK_UNCONFIRMED');
 const a=(await request('demo/session',{body:{}})).body,b=(await request('demo/session',{body:{}})).body;
 assert.ok(a.token&&b.token);assert.equal(a.summary.quantity,'2');assert.equal(b.summary.quantity,'2');
 const denied=await request('inventory/commands',{token:a.token,body:{requestId:randomUUID(),action:'discard',itemId:b.items[0].id,quantity:1}});assert.equal(denied.status,404);
 const badLocation=await request('inventory/commands',{token:a.token,body:{requestId:randomUUID(),action:'add',variantId:a.items[0].variantId,locationId:b.locations[0].id,quantity:1}});assert.equal(badLocation.status,404);
 assert.equal((await request('bootstrap')).status,401);
 assert.equal((await request('demo/session',{body:{},headers:{Origin:'https://invalid.example'}})).status,403);
 await request('preferences',{token:a.token,body:{theme:'dark',isDetailMode:true}});
 const restored=(await request('bootstrap',{token:a.token})).body;assert.equal(restored.preferences.theme,'dark');assert.equal(restored.preferences.isDetailMode,true);
 assert.equal((await request('bootstrap',{token:b.token})).body.preferences.theme,'light');
 await request('profile',{token:a.token,body:{nickname:'전환 API 검사'}});
 assert.equal((await request('bootstrap',{token:a.token})).body.profile.nickname,'전환 API 검사');
 console.log(JSON.stringify({status:'PASS',checks:['actual catalog 545 variants and 19 artworks',process.env.TEST_DEFAULT_LINKS?'91 initial links, 17 existing images, missing files remain null':'93 manual links remain unconfirmed; no fallback guesses','account item isolation','account location isolation','authentication and Origin','persistent and isolated preferences','profile persistence']}));
})().catch(e=>{console.error(e.message);process.exitCode=1;});
