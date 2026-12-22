'use strict';
const { createHash } = require('node:crypto');
const { readFile, readdir, mkdir, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { createPublicAssets } = require('./public-assets.cjs');

const immutable = 'public, max-age=31536000, immutable';
const prefix = '/_page/';
const pageAsset = /^\/_page\/([a-f0-9]{24})\/(?:(?:(?:backend|i18n|styles)\/)?[\w-]+\.(?:js|css)|i18n\/messages\/[a-z]{2}(?:-[A-Za-z]+)?\/(?:common|home|faq|interface)\.json)$/;
const contentHash = body => createHash('sha256').update(body).digest('hex').slice(0, 24);
const marker = '<script id="page-dictionaries" type="application/json">{}</script>';
// HTML이 직접 지정한 버전 있는 스크립트·스타일만 선택한다. preload와 실제 요청이 같은 주소를 쓴다.
const assetLink = /(<(?:script|link)\b[^>]*?\s(?:src|href)=")\/?((?:(?:backend|i18n|styles)\/)?[\w-]+\.(?:js|css))\?v=[\w.-]+"/g;
const vendor = /^\/vendor\/ui\/[a-f0-9]{64}\.(?:woff2?|ttf|css|js)$/;

// 미리보기와 Hosting 준비본이 동일한 주소를 만든다. 원본 경로와 HTML의 캐시 정책은 유지한다.
async function buildPageAssets(html, webRoot, find = createPublicAssets(webRoot)) {
  if (!html.includes(marker)) throw Error('번역 사전 삽입 위치가 없습니다.');
  const paths = new Set(Array.from(html.matchAll(assetLink), match => match[2]));
  const messages = [];
  const root = 'i18n/messages/';
  for (const language of await readdir(path.join(webRoot, root))) {
    if (!/^[a-z]{2}(?:-[A-Za-z]+)?$/.test(language)) continue;
    for (const group of ['common', 'home', 'faq', 'interface']) {
      if (group === 'interface' && language === 'ko') continue;
      const key = language + '/' + group;
      messages.push(key);
      paths.add(root + key + '.json');
    }
  }
  const urls = new Map(), files = new Map();
  await Promise.all([...paths].map(async name => {
    const file = await find('/' + name);
    if (!file) throw Error('화면 파일이 없습니다. ' + name);
    const body = await readFile(file.path);
    const url = prefix + contentHash(body) + '/' + name;
    if (!pageAsset.test(url)) throw Error('화면 파일 경로를 확인해 주세요. ' + name);
    urls.set(name, url);
    files.set(url, { ...file, body });
  }));
  const dictionaries = Object.fromEntries(messages.sort().map(key => [key, urls.get(root + key + '.json')]));
  const content = html.replace(assetLink, (_, before, name) => before + urls.get(name) + '"')
    .replace(marker, marker.replace('{}', JSON.stringify(dictionaries)));
  // 정적 파일·번역 사전 주소를 포함한 최종 HTML이 바뀌면 공통 문서도 교체한다.
  const build = contentHash(content);
  return { html: content.replace('data-page-build="local"', 'data-page-build="' + build + '"'), files };
}

async function stagePageAssets(output) {
  const index = path.join(output, 'index.html');
  const result = await buildPageAssets(await readFile(index, 'utf8'), output);
  await Promise.all([...result.files].map(async ([url, file]) => {
    const target = path.join(output, url.slice(1));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, file.body);
  }));
  await writeFile(index, result.html);
  return new Set(result.files.keys());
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

module.exports = { buildPageAssets, stagePageAssets, previewPageAssets, prefix, immutable, vendor, pageAsset, contentHash };
