'use strict';

const { createHash } = require('node:crypto');
const { mkdir, readFile, rename, writeFile } = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');

const repo = 'https://code.moenext.com/api/v4/projects/362/repository';
const mappings = 'https://ygocdb.com/api/v0/cardset';
const mdBase = 'https://mdygo.daominah.uk/';
const mdAlternates = 'https://raw.githubusercontent.com/daominah/yugioh_master_duel_card_art/main/alt_arts.json';
const number = /^[1-9]\d{0,9}$/;
const gitHash = /^[a-f0-9]{40}$/;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const blobHash = bytes => createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function retry(read) {
  for (let attempt = 0; ; attempt++) {
    try { return await read(); }
    catch (error) {
      if (attempt >= 2 || /^(HTTP_4|RATE_LIMIT|FILE_TOO_LARGE)/.test(error.message)) throw error;
      await sleep(500 * (attempt + 1));
    }
  }
}

async function readJSON(file, fallback) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT' && fallback !== undefined) return fallback;
    throw error;
  }
}

async function put(file, data) {
  await writeFile(file + '.pending', data, {mode: 0o600});
  await rename(file + '.pending', file);
}

// 고정 출처만 사용한다. 응답에서 받은 파일명은 형식을 검사하고 이미지 호스트를 고정한다.
function client(fetchImpl = fetch, wait = sleep) {
  const blocked = new Map();
  return async (url, body, region) => {
    const host = new URL(url).hostname;
    if (blocked.get(host) > Date.now()) throw Error('RATE_LIMIT');
    const headers = { 'user-agent': 'YGO Synapse artwork intake', ...(body ? {'content-type':'application/json'} : {}) };
    // 상세 응답에서 받은 지역 설정은 해당 상세의 이미지에만 전달한다.
    if (region) {
      const target=new URL(url);
      if (target.origin!=='https://www.db.yugioh-card.com' || body) throw Error('INVALID_OFFICIAL_REQUEST');
      if (target.pathname==='/yugiohdb/get_image.action') {
        if (!region.cookie || !region.page || new URL(region.page).origin!==target.origin ||
            new URL(region.page).searchParams.get('cid')!==target.searchParams.get('cid'))
          throw Error('INVALID_OFFICIAL_SESSION');
        headers.cookie=region.cookie;
        headers.referer=region.page;
      } else if (target.pathname!=='/yugiohdb/card_search.action' || region.page) throw Error('INVALID_OFFICIAL_REQUEST');
    }
    const response = await fetchImpl(url, {
      redirect: 'error', signal: AbortSignal.timeout(20000),
      headers,
      ...(body ? { method:'POST', body:JSON.stringify(body) } : {}),
    }).catch(() => { throw Error('NETWORK_ERROR'); });
    if (!response.ok) {
      if (response.status === 429) {
        const seconds = Number(response.headers.get('retry-after')) || 60;
        blocked.set(host, Date.now() + Math.max(60, seconds) * 1000);
      }
      await response.body?.cancel();
      throw Error('HTTP_' + response.status);
    }
    const chunks = [];
    let length = 0;
    for await (const part of response.body) {
      length += part.length;
      if (length > 16 * 1024 * 1024) throw Error('FILE_TOO_LARGE');
      chunks.push(part);
    }
    await wait(120);
    if (region && !region.page) {
      const cookies=response.headers.getSetCookie().map(row=>row.split(';')[0]);
      if (!cookies.some(c=>/^CountryCd=.+/.test(c))) throw Error('INVALID_OFFICIAL_SESSION');
      region.cookie=cookies.join('; ');
      region.page=url;
    }
    const buffer = Buffer.concat(chunks);
    if (url.startsWith(repo + '/tree?')) buffer.pages = Number(response.headers.get('x-total-pages'));
    return buffer;
  };
}

function indexByCid(index) {
  const byCid = new Map();
  for (const [id, entry] of Object.entries(index.files)) {
    if (!number.test(id) || !gitHash.test(entry.oid)) throw Error('INVALID_HD_FILE');
    if (!entry.cid) continue;
    if (!number.test(entry.cid)) throw Error('INVALID_HD_CID');
    if (!byCid.has(entry.cid)) byCid.set(entry.cid, []);
    byCid.get(entry.cid).push({ id, oid: entry.oid });
  }
  return byCid;
}

// 같은 리비전이면 트리를 재사용한다. 변경 시 한 커밋으로 고정해 추가·수정·삭제를 대조한다.
async function refreshIndex({ directory, request, seed, now = Date.now() }) {
  const file = path.join(directory, 'hd-index.json');
  const old = await readJSON(file, {files:{}});
  const [latest] = JSON.parse(await retry(() => request(repo + '/commits?per_page=1')));
  const revision = latest?.id;
  if (!gitHash.test(revision)) throw Error('INVALID_HD_REVISION');
  const files = {};
  const changes = { added:0, modified:0, removed:0 };
  if (old.revision === revision) {
    Object.assign(files, old.files);
  } else {
    const known = new Map();
    if (!old.revision && seed) {
      for (const [cid, rows] of Object.entries((await readJSON(seed)).hd)) {
        for (const row of rows) known.set(row.id, {cid, oid:row.oid});
      }
    }
    const cache = path.join(directory,'trees',revision);
    await mkdir(cache,{recursive:true});
    async function fetchPage(page) {
      const target = path.join(cache,page + '.json');
      const cached = await readJSON(target,null);
      if (cached) return cached;
      const url = repo + '/tree?path=arts&per_page=100&page=' + page + '&ref=' + revision;
      const bytes = await retry(() => request(url));
      const rows = JSON.parse(bytes);
      if (!Array.isArray(rows) || rows.length > 100) throw Error('INVALID_HD_PAGE');
      const data = {rows,pages:bytes.pages || null};
      await put(target,JSON.stringify(data));
      return data;
    }
    const first = await fetchPage(1);
    if (first.pages && (!Number.isSafeInteger(first.pages) || first.pages < 1 || first.pages > 1000))
      throw Error('INVALID_HD_PAGE_COUNT');
    const batches = [first.rows];
    if (first.pages) {
      let next = 2;
      const workers = await Promise.allSettled(Array.from({length:4},async () => {
        while (next <= first.pages) {
          const page = next++;
          batches[page - 1] = (await fetchPage(page)).rows;
        }
      }));
      for (const worker of workers) if (worker.status === 'rejected') throw worker.reason;
    } else {
      while (batches.at(-1).length === 100) {
        if (batches.length >= 1000) throw Error('INVALID_HD_PAGE_COUNT');
        batches.push((await fetchPage(batches.length + 1)).rows);
      }
    }
    for (const rows of batches) {
      if (first.pages && rows.length === 0) throw Error('INCOMPLETE_HD_TREE');
      for (const row of rows) {
        const id = /^arts\/([1-9]\d{0,9})\.jpg$/.exec(row.path)?.[1];
        if (!id || row.type !== 'blob') continue;
        if (!gitHash.test(row.id) || files[id]) throw Error('INVALID_HD_TREE');
        const before = old.files[id] || known.get(id);
        if (!old.files[id]) changes.added++;
        else if (old.files[id].oid !== row.id) changes.modified++;
        files[id] = { oid:row.id, ...(before?.oid === row.id && before.cid ? {cid:before.cid} : {}) };
      }
    }
    if (!Object.keys(files).length) throw Error('EMPTY_HD_TREE');
    changes.removed = Object.keys(old.files).filter(id => !files[id]).length;
  }
  const unknown = Object.keys(files).filter(id => !files[id].cid);
  let mappingErrors = 0;
  for (let i = 0; i < unknown.length; i += 100) {
    const batch = unknown.slice(i, i + 100);
    try {
      const rows = JSON.parse(await request(mappings, {ids:batch.map(Number)}));
      for (const id of batch) {
        const cid = String(rows[id]?.cid);
        if (number.test(cid)) files[id].cid = cid;
      }
    } catch (error) {
      mappingErrors++;
      if (error.message === 'HTTP_429' || error.message === 'RATE_LIMIT') break;
    }
  }
  const index = {version:1, revision, files, checkedAt:new Date(now).toISOString()};
  const byCid = indexByCid(index);
  await put(file, JSON.stringify(index));
  return { revision, byCid, summary:{ revision, ...changes, files:Object.keys(files).length,
    unresolved:Object.values(files).filter(row => !row.cid).length, mappingErrors } };
}

async function inspect(bytes) {
  const input = sharp(bytes, {limitInputPixels: 25000000, failOn:'warning'});
  const {width, height, format, pages} = await input.metadata();
  if (!['jpeg','png','webp'].includes(format) || pages > 1 || Math.min(width, height) < 128)
    throw Error('INVALID_IMAGE');
  await input.stats();
  return { width, height, format };
}

// 카드명에서 찾은 파일은 발매판 일치가 보장되지 않는다. 카드 전체 스캔과 아이콘은 제외한다.
async function wikiArt(cid, request) {
  const record = JSON.parse(await request('https://db.ygoresources.com/data/card/' + cid));
  const name = record.cardData?.en?.name?.replace(/[^a-z0-9]/gi,'');
  if (!name || name.length > 160) return [];
  const prefix = name + '-MADU-';
  const query = new URLSearchParams({action:'query', generator:'allimages', gaiprefix:prefix,
    gailimit:'50', prop:'imageinfo', iiprop:'url', format:'json'});
  const result = JSON.parse(await request('https://yugipedia.com/api.php?' + query));
  if (result.error) throw Error('WIKI_QUERY_FAILED');
  const files = [];
  for (const page of Object.values(result.query?.pages || {})) {
    const title = page.title?.slice(5);
    if (!title?.startsWith(prefix) || !/^[A-Z]{2}-VG-artwork(?:-\d+)?\.png$/.test(title.slice(prefix.length))) continue;
    const url = page.imageinfo?.[0]?.url;
    if (typeof url !== 'string' || !/^https:\/\/img\.yugipedia\.com\/[a-f0-9]\/[a-f0-9]{2}\/[A-Za-z0-9-]+\.png$/.test(url)
        || !url.endsWith('/' + title)) continue;
    files.push({url, title});
  }
  return files;
}

function providers({ directory, request, hd }) {
  let alternatives;
  const downloads = new Map();
  async function acquire(provider, id, url, info = {}) {
    if (!number.test(id)) throw Error('INVALID_IMAGE_ID');
    if (!downloads.has(url)) downloads.set(url, (async () => {
      const bytes = await request(url);
      if (info.oid && blobHash(bytes) !== info.oid) throw Error('GIT_OBJECT_MISMATCH');
      const meta = await inspect(bytes);
      const hash = sha256(bytes);
      const object = 'originals/' + hash + '.' + (meta.format === 'jpeg' ? 'jpg' : meta.format);
      await mkdir(path.join(directory, 'originals'), {recursive:true});
      await put(path.join(directory, object), bytes);
      return {provider, id, url, ...info, ...meta, sha256:hash, object, bytes:bytes.length};
    })());
    return downloads.get(url);
  }
  async function masterDuelIds(cid) {
    alternatives ||= request(mdAlternates).then(bytes => {
      const list = JSON.parse(bytes);
      return new Map(list.map(row => [String(row.OriginalCardID), row.AltArtIDs]));
    });
    const extra = (await alternatives).get(cid) || [];
    return extra.map(String).filter(id => number.test(id));
  }
  return async (cid, cached = []) => {
    if (!number.test(cid)) throw Error('INVALID_CID');
    const candidates = [], errors = [];
    const failure = (provider, id, error) => {
      if (['ENOSPC','EACCES','EROFS','EDQUOT','EIO'].includes(error.code)) throw error;
      const code = /^(HTTP_\d+|RATE_LIMIT|GIT_OBJECT_MISMATCH|FILE_TOO_LARGE|INVALID_IMAGE)$/.test(error.message)
        ? error.message : 'SOURCE_UNAVAILABLE';
      errors.push({provider, id, code});
    };
    if (!hd) errors.push({provider:'hd-arts', code:'INDEX_UNAVAILABLE'});
    const rows = hd?.byCid.get(cid) || [];
    for (const {id,oid} of rows) {
      const prior = cached.find(p => p.provider === 'hd-arts' && p.id === id && p.oid === oid);
      const url = repo + '/files/arts%2F' + id + '.jpg/raw?ref=' + hd.revision;
      const info = {oid,revision:hd.revision};
      try { candidates.push(prior || await acquire('hd-arts', id, url, info)); }
      catch (error) {
        if (!/^(NETWORK_ERROR|HTTP_5\d+|HTTP_404|GIT_OBJECT_MISMATCH)$/.test(error.message)) {
          failure('hd-arts', id, error);
          continue;
        }
        try { candidates.push(await acquire('hd-arts', id, repo + '/blobs/' + oid + '/raw', info)); }
        catch (alternate) { failure('hd-arts', id, alternate); }
      }
    }
    if (!candidates.length || errors.length) {
      const ids = new Set([cid]);
      try { for (const id of await masterDuelIds(cid)) ids.add(id); }
      catch (error) { failure('master-duel', cid, error); }
      for (const id of ids) {
        const prior = cached.find(p => p.provider === 'master-duel' && p.id === id);
        try { candidates.push(prior || await acquire('master-duel', id, mdBase + id + '.png')); }
        catch (error) { failure('master-duel', id, error); }
      }
    }
    if (!candidates.length) {
      let files = [];
      try { files = await wikiArt(cid,request); }
      catch (error) { failure('yugipedia',cid,error); }
      for (const {url,title} of files) {
        const prior = cached.find(p => p.provider === 'yugipedia' && p.url === url);
        try { candidates.push(prior || await acquire('yugipedia',cid,url,{title})); }
        catch (error) { failure('yugipedia',cid,error); }
      }
    }
    return {candidates, errors};
  };
}

module.exports = { client, providers, refreshIndex, readJSON, put, sha256 };
