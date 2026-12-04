'use strict';
const fs = require('node:fs');
// 실제 이름 정규화·캐시·검색 코드만 추출한다. 네트워크와 계정 데이터는 사용하지 않는다.
function clientSource(source = fs.readFileSync('public/script.js', 'utf8')) {
    const section = (a, b) => source.slice(source.indexOf(a), source.indexOf(b, source.indexOf(a)));
    const search = fs.readFileSync('public/catalog-search.js', 'utf8').split('\nfunction groupCatalogResults')[0];
    const legacyPublish = !section('function updateNormalizedNames(', 'function updatePackNamesCache(').includes('setAllKnownNames');
    return `
        const normalizeStr=value=>String(value).replace(/\\s+/g,'').toLowerCase();
        const CardDataStore={allCardNames:[],allCardNamesNormalized:[],allCardNumbers:[]};
        let normalized=0,indexes=0,lookups=0;
        function refreshLocalLookups(){lookups++;}
        ${section('const HANGUL_CHOSUNG_LIST', '// 디바운스')}
        const originalChosung=getChosung;getChosung=value=>{normalized++;return originalChosung(value);};
        ${section('class ClientCache {', '\nconst cardCacheInstance')}
        const originalRefresh=ClientCache.prototype.refreshIndexes;
        ClientCache.prototype.refreshIndexes=function(...args){indexes++;return originalRefresh.apply(this,args);};
        const cardCacheInstance=new ClientCache();
        ${section('function updateNormalizedNames(', 'function updatePackNamesCache(')}
        ${search}
        function publish(names){CardDataStore.allCardNames=names;updateNormalizedNames();${legacyPublish ? 'cardCacheInstance.setAllKnownNames(names);' : ''}}
        function snapshot(queries){return {global:CardDataStore.allCardNamesNormalized,names:cardCacheInstance.getAllNamesNormalized(),
            rows:cardCacheInstance.getInventory(),amount:cardCacheInstance.getAmount(),locations:cardCacheInstance.getLocationsMap(),
            rarities:cardCacheInstance.getRaritiesMap(),owned:[...cardCacheInstance.getOwnedNamesSet()],
            numbers:cardCacheInstance.getOwnedNumbers(),matches:queries.map(collectCatalogMatches)};}
        window.nameFixture={publish,snapshot,cache:cardCacheInstance,data:CardDataStore,
            counts:()=>({normalized,indexes,lookups}),reset:()=>{normalized=indexes=lookups=0;}};
    `;
}
module.exports = { clientSource };
