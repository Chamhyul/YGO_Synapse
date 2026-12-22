'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { primaryContent, primaryFiles } = require('./prepare-production-hosting.cjs');
const read = name => fs.readFileSync(path.join(__dirname, '../public', name), 'utf8');

test('대표 주소 전환은 게시 사본의 SEO와 랜딩 링크에만 적용하고 이전 주소 및 해시 경로를 보존한다', () => {
    const primary = 'https://ygosynapse.com/';
    const legacy = 'https://ygo-synapse.web.app/';
    const output = {};
    for (const file of primaryFiles) {
        const source = read(file);
        const result = primaryContent(file, source);
        assert.ok(source.includes(legacy));
        assert.ok(result.includes(primary) && !result.includes(legacy));
        assert.deepEqual([...source.matchAll(/\.web\.app\/(#[^"'\s]*)/g)].map(m=>m[1]),
            [...result.matchAll(/ygosynapse\.com\/(#[^"'\s]*)/g)].map(m=>m[1]));
        output[file] = result;
    }
    for (const prefix of ['', 'landing/']) {
        const html = output[prefix+'index.html'];
        assert.ok(html.includes('rel="canonical" href="'+primary+prefix+'"'));
        assert.ok(html.includes('property="og:url" content="'+primary+prefix+'"'));
        const data = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
        assert.ok(data['@graph'].some(item=>item['@type']==='WebPage' && item.url===primary+prefix));
    }
    assert.ok(output['index.html'].includes("'ygo-synapse.web.app'"));
    // 소개 페이지의 내부 링크는 접속한 원본과 검증 포트를 유지한다.
    const landing = read('landing/landing.js');
    for (const route of ['/manage?tab=', '/inventory?view=']) {
        assert.ok(landing.includes("'" + route));
        assert.ok(output['landing/index.html'].includes('href="' + route));
    }
    assert.ok(!landing.includes(legacy));
    assert.ok(output['robots.txt'].includes('Sitemap: '+primary+'sitemap.xml'));
    assert.equal(output['sitemap.xml'].split('<loc>'+primary).length-1,4);
    assert.throws(()=>primaryContent('backend/supabase.js',legacy));
});

test('Cloudflare 설정안에는 비밀값과 임의 한도를 넣지 않고 민감한 경로는 캐시 제외 대상으로 둔다',()=>{
    const plan=require('../transition/cloudflare.example.json');
    assert.equal(plan.mode,'review-only');
    assert.equal(plan.ssl,'strict');
    assert.equal(plan.botFightMode,false);
    assert.ok(plan.rules.every(r=>r.enabled===false));
    const rule=phase=>plan.rules.find(r=>r.phase===phase);
    const cache=rule('http_request_cache_settings');
    assert.equal(cache.action_parameters.cache,false);
    for(const route of ['/','/admin','/admin/','/admin.html','/api/','/__/','/discord-popup.html','/.well-known/']){
        assert.ok(cache.expression.includes(JSON.stringify(route)));
    }
    const transform=rule('http_request_late_transform');
    assert.deepEqual(transform.action_parameters.headers['x-ygo-artwork-edge'],{operation:'set',value:null});
    const rate=rule('http_ratelimit');
    assert.equal(plan.rules.filter(r=>r.phase==='http_ratelimit').length,1);
    assert.equal(rate.ratelimit.requests_per_period,null);
    assert.equal(rate.ratelimit.mitigation_timeout,10);
    assert.equal(rate.ratelimit.period,10);
    const block=rule('http_request_firewall_custom');
    for(const prefix of ['/api/v2/artwork-sources/','/api/illustrations/']){
        for(const r of [block,transform,rate])assert.ok(r.expression.includes(JSON.stringify(prefix)));
    }
    assert.ok(!block.expression.includes('artwork-urls'));
    for(const r of [rate,transform])assert.ok(r.expression.includes('"/api/v2/artwork-urls"'));
});
