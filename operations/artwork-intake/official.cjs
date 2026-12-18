'use strict';

const { load } = require('cheerio');
const origin = 'https://www.db.yugioh-card.com';
const detail = '/yugiohdb/card_search.action';

function officialReference({cid,locale}) {
  return {url:origin+detail+'?ope=2&cid='+cid+'&request_locale='+locale,watermark:true,provider:'konami',regionVersion:1};
}

function matches(url,values) {
  return Object.entries(values).every(([key,value]) =>
    url.searchParams.getAll(key).length===1 && url.searchParams.get(key)===String(value));
}

// 상세 페이지에 표시된 해당 판본의 주소만 사용한다. 임시 이미지 주소는 저장하지 않는다.
function imageLinks(bytes,{cid,locale}) {
  const html=bytes.toString('utf8');
  const $=load(html);
  const page=new URL($('meta[property="og:url"]').attr('content'));
  if (page.origin!==origin || page.pathname!==detail || !matches(page,{cid,ope:2,request_locale:locale}))
    throw Error('INVALID_OFFICIAL_PAGE');
  const links=new Map();
  for (const [,path] of html.matchAll(/['"](\/yugiohdb\/get_image\.action\?[^'"\s]+)['"]/g)) {
    const url=new URL(path.replace(/&amp;/g,'&'),origin);
    const ciid=url.searchParams.get('ciid');
    if (!/^[1-9]\d*$/.test(ciid) || !matches(url,{type:2,cid,ciid}) ||
        (url.searchParams.has('request_locale') && !matches(url,{request_locale:locale}))) continue;
    if (links.has(ciid) && links.get(ciid)!==url.href) throw Error('AMBIGUOUS_OFFICIAL_IMAGE');
    links.set(ciid,url.href);
  }
  return links;
}

async function officialImage(job,{request,pages}) {
  const {url}=officialReference(job);
  if (!pages.has(url)) pages.set(url,(async()=>{
    const region={};
    const links=imageLinks(await request(url,undefined,region),job);
    if (region.page!==url || !region.cookie) throw Error('INVALID_OFFICIAL_SESSION');
    return {links,region};
  })());
  const {links,region}=await pages.get(url);
  const link=links.get(String(job.ciid));
  if (!link) throw Error('OFFICIAL_IMAGE_UNAVAILABLE');
  return request(link,undefined,region);
}

module.exports={officialReference,officialImage};
