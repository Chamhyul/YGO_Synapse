'use strict';

const { link, mkdir, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { loadArtworkAssets, sha256 } = require('./api/artwork-delivery.cjs');

// 서빙 API와 같은 정규화 규칙으로 일반판과 별도 배포판을 한 번만 직렬화한다.
async function servingManifest(bytes) {
  const index = await loadArtworkAssets({ artworkLocalDirectory:'.' }, async () => bytes);
  const manifest = Buffer.from(JSON.stringify({ schemaVersion:1, imageSpec:{ mimeType:'image/webp', longestSide:512 }, index }) + '\n');
  const hash = sha256(manifest);
  const object = `system/illustrations/v2/${hash}.json`;
  return { index, manifest, hash, object };
}

async function prepareManifest(release) {
  const { index, manifest, hash, object } = await servingManifest(await readFile(path.join(release, 'manifest.json')));
  const file = path.join(release, object);
  await mkdir(path.dirname(file), { recursive:true });
  const temporary = await mkdtemp(path.join(path.dirname(file), '.manifest-'));
  try {
    const prepared = path.join(temporary, 'manifest.json');
    await writeFile(prepared, manifest);
    await link(prepared, file);
  } catch (error) {
    if (error.code !== 'EEXIST' || sha256(await readFile(file)) !== hash) throw error;
  } finally {
    await rm(temporary, { recursive:true, force:true });
  }
  return { object, bytes:manifest.length, entries:Object.keys(index).length };
}

async function main() {
  const [release] = process.argv.slice(2);
  if (!release || process.argv.length !== 3) throw Error('사용법: node transition/prepare-artwork-manifest.cjs <배포 묶음 경로>');
  console.log(JSON.stringify(await prepareManifest(release)));
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { servingManifest, prepareManifest };
