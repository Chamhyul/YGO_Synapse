'use strict';

const { existsSync, mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { prepare } = require('/scripts/prepare-card-suggestion-hosting.cjs');

const marker = /<script id="published-card-suggestion-index" type="application\/json">[^<]*<\/script>/;

// 배포와 같은 생성기를 사용하되 편집 중인 public 원본은 변경하지 않는다.
function generate(webRoot, snapshot) {
  const output = mkdtempSync('/tmp/5005-suggestions-');
  try {
    const { files, headers } = prepare(snapshot, webRoot, output);
    const published = readFileSync(output + '/index.html', 'utf8').match(marker)[0];
    const assets = new Map();
    for (const path of files) {
      if (path === '/index.html') continue;
      const attributes = {};
      for (const rule of headers) {
        if (rule.glob.endsWith('*') ? path.startsWith(rule.glob.split('*')[0]) : path === rule.glob) {
          Object.assign(attributes, rule.headers);
        }
      }
      const type = attributes['Content-Type'] || (path.endsWith('.js') ? 'text/javascript; charset=utf-8'
        : path.endsWith('.json') ? 'application/json; charset=utf-8'
          : path.endsWith('.txt') ? 'text/plain; charset=utf-8' : 'application/octet-stream');
      assets.set(path, { body: readFileSync(output + path), type, attributes });
    }
    return { published, assets };
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
}

async function prepareSuggestions(webRoot, workerSources, assetSignature) {
  const snapshot = webRoot + '/_local-card-suggestions';
  if (!existsSync(snapshot + '/manifest.json')) return;
  const paths = [...workerSources.map(file => webRoot + file), snapshot + '/manifest.json', snapshot + '/priority-gzip.txt'];
  let signature = await assetSignature(paths);
  let current = generate(webRoot, snapshot);
  return {
    async rewrite(html) {
      const latest = await assetSignature(paths);
      if (signature !== latest) {
        current = generate(webRoot, snapshot);
        signature = latest;
      }
      return html.replace(marker, () => current.published);
    },
    find: path => current.assets.get(path),
  };
}

module.exports = { prepareSuggestions };
