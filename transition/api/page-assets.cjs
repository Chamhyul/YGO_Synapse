'use strict';
const { createHash } = require('node:crypto');
const { readFile, readdir, mkdir, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { createPublicAssets } = require('./public-assets.cjs');

const immutable = 'public, max-age=31536000, immutable';
const prefix = '/_page/';
const pageAsset = /^\/_page\/([a-f0-9]{24})\/(?:(?:(?:backend|i18n|styles|demo|landing|palette)\/)?[\w-]+\.(?:js|css)|vendor\/(?:ui\/[a-f0-9]{64}\.(?:js|css)|opencv\.js|ort\.min\.js)|demo\/cards\.json|i18n\/messages\/[a-z]{2}(?:-[A-Za-z]+)?\/(?:common|home|faq|interface)\.json)$/;
const extraManifest = /^\/_page\/([a-f0-9]{24})\/extra\.json$/;
const contentHash = body => createHash('sha256').update(body).digest('hex').slice(0, 24);
const marker = '<script id="page-dictionaries" type="application/json">{}</script>';
const assetLink = /(<(?:script|link)\b[^>]*?\s(?:src|href)=")(?!\/?(?:__\/|styles\/local-preview-))(\/?[\w./-]+\.(?:js|css))(?:\?v=[\w.-]+)?"/g;
const vendor = /^\/vendor\/ui\/[a-f0-9]{64}\.(?:woff2?|ttf|css|js)$/;

// HTML의 src/href 외에 코드에서 직접 여는 파일. 워커와 모듈의 상대 경로는 이동 전에 해석한다.
const dependencies = new Map([
  ['landing/search.js', ['/card-suggestion-index.js']],
  ['backend/supabase.js', ['/demo/session.js']],
  ['onboarding.js', ['/demo/session.js']],
  ['demo/session.js', ['./cards.json']],
  ['photo-card-search.js', ['photo-card-worker.js', 'photo-card-model-worker.js']],
  ['photo-card-worker.js', ['vendor/opencv.js']],
  ['photo-card-model-worker.js', ['vendor/ort.min.js']],
  ['palette/specimen.js', ['./examples.js']],
]);

function pageFiles(find) {
  const urls = new Map(), files = new Map();
  async function rewrite(name, text) {
    const links = new Map();
    const resolve = ref => path.posix.join(path.posix.dirname(name), ref);
    if (name.endsWith('.html')) {
      for (const [, , ref] of text.matchAll(assetLink)) links.set(ref, ref.startsWith('/') ? ref.slice(1) : resolve(ref));
    }
    const dynamic = name.endsWith('.html')
      ? Array.from(text.matchAll(/\.src\s*=\s*['"](\/card-suggestion-(?:usage|index)\.js)\?v=/g), match => match[1])
      : dependencies.get(name) || [];
    for (const ref of dynamic) links.set(ref, ref.startsWith('/') ? ref.slice(1) : resolve(ref));
    const resolved = new Map(await Promise.all([...links].map(async ([ref, file]) => [ref, await url(file)])));
    for (const ref of dynamic) {
      const pattern = new RegExp("(['\"])" + ref.replaceAll('.', '\\.') + "(?:\\?v=[\\w.-]+)?\\1", 'g');
      if (!pattern.test(text)) throw Error('동적 파일 참조가 바뀌었습니다. ' + name + ' → ' + ref);
      text = text.replace(pattern, (_, quote) => quote + resolved.get(ref) + quote);
    }
    if (name.endsWith('.html')) {
      text = text.replace(assetLink, (_, before, ref) => before + resolved.get(ref) + '"');
    }
    return text;
  }

  async function publish(name) {
    const file = await find('/' + name);
    if (!file) throw Error('화면 파일이 없습니다. ' + name);
    let body = await readFile(file.path);
    if (dependencies.has(name)) body = Buffer.from(await rewrite(name, body.toString('utf8')));
    const key = prefix + contentHash(body) + '/' + name;
    if (!pageAsset.test(key)) throw Error('화면 파일 경로를 확인해 주세요. ' + name);
    files.set(key, { ...file, body });
    return key + (file.query || '');
  }
  function url(name) {
    if (!urls.has(name)) urls.set(name, publish(name));
    return urls.get(name);
  }
  return { files, url, rewrite };
}

async function buildPageAssets(html, webRoot, find = createPublicAssets(webRoot), assets = pageFiles(find)) {
  if (!html.includes(marker)) throw Error('번역 사전 삽입 위치가 없습니다.');
  const messages = [];
  const root = 'i18n/messages/';
  for (const language of await readdir(path.join(webRoot, root))) {
    if (!/^[a-z]{2}(?:-[A-Za-z]+)?$/.test(language)) continue;
    for (const group of ['common', 'home', 'faq', 'interface']) {
      if (group === 'interface' && language === 'ko') continue;
      messages.push(language + '/' + group);
    }
  }
  const [markup, entries] = await Promise.all([
    assets.rewrite('index.html', html),
    Promise.all(messages.sort().map(async key => [key, await assets.url(root + key + '.json')])),
  ]);
  const content = markup.replace(marker, marker.replace('{}', JSON.stringify(Object.fromEntries(entries))));
  const build = contentHash(content);
  return { html: content.replace('data-page-build="local"', 'data-page-build="' + build + '"'), files: assets.files };
}

async function stagePageAssets(output) {
  const index = path.join(output, 'index.html');
  const find = createPublicAssets(output);
  const assets = pageFiles(find);
  const result = await buildPageAssets(await readFile(index, 'utf8'), output, find, assets);
  await writeFile(index, result.html);
  const pages = (await readdir(output, { recursive: true })).filter(name => name !== 'index.html' && name.endsWith('.html'));
  await Promise.all(pages.map(async name => {
    const file = path.join(output, name);
    const html = await readFile(file, 'utf8');
    const updated = await assets.rewrite(name.split(path.sep).join('/'), html);
    if (updated !== html) await writeFile(file, updated);
  }));
  // 공통 문서에 없는 별도 페이지와 지연 의존성만 기록한다. 사용자 브라우저에서는 요청하지 않는다.
  const main = new Set(Array.from(result.html.matchAll(/"(\/_page\/[^"]+)"/g), match => match[1]));
  const extra = JSON.stringify([...assets.files.keys()].filter(key => !main.has(key)).sort());
  const manifest = prefix + contentHash(extra) + '/extra.json';
  async function save(url, body) {
    const target = path.join(output, url.slice(1));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, body);
  }
  await save(manifest, extra);
  await Promise.all([...assets.files].map(([url, file]) => save(url, file.body)));
  return new Set(assets.files.keys());
}

// 로컬 편집 시 열린 문서에서 지연 요청하는 직전 버전의 모듈도 유지한다.
function previewPageAssets(webRoot, find, signature) {
  let current, previous;
  async function rewrite(html) {
    if (!html.includes(marker)) return html;
    if (current?.source === html && await signature(current.paths) === current.signature) return current.html;
    const next = await buildPageAssets(html, webRoot, find);
    const paths = [...next.files.values()].map(file => file.path);
    const version = await signature(paths);
    previous = current;
    current = { ...next, paths, signature: version, source: html };
    return next.html;
  }
  return { rewrite, get: url => current?.files.get(url) || previous?.files.get(url) };
}

module.exports = { buildPageAssets, stagePageAssets, previewPageAssets, prefix, immutable, vendor, pageAsset, extraManifest, contentHash };
