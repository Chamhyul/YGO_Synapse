'use strict';
// node scripts/build-special-photo-index.cjs <연결 NDJSON> <카드 전체 스캔 디렉터리>
// 카드 식별값·그림의 밝기 변화 방향·상단 테두리의 색상 비율만 기록한다.
const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');
const { fingerprint, frameColor } = require('../card-service/src/services/specialPhotoMatch');
const { isCatalogCid, isCatalogNumber } = require('../card-service/src/services/publicCardContract');

async function build(input, scans) {
  const rows = (await fs.readFile(input,'utf8')).trim().split(/\r?\n/).map(line => JSON.parse(line));
  const outputs = [], seen = new Set();
  for (const row of rows) {
    const { artworkKey, locale, ciid, name:cardName } = row;
    const cid = String(row.cid);
    if (!isCatalogCid(cid) || !isCatalogNumber(ciid) || (row.cid > 0 && ciid > 0)
      || !/^(ko|ja|en|ae|cn|de|es|fr|it|pt)$/.test(locale) || !cardName
      || artworkKey !== [cid,locale,ciid].join(':') || seen.has(artworkKey)) throw Error('잘못된 특수판 키');
    seen.add(artworkKey);
    const file = path.basename(new URL(row.links[0]).pathname);
    if (!/^[A-Za-z0-9_-]+\.(jpe?g|png|webp)$/i.test(file)) throw Error('스캔 파일 이름을 확인하세요.');
    const raw = await sharp(path.join(scans,file),{limitInputPixels:20_000_000})
      .resize(224,224,{fit:'fill'}).toColourspace('srgb').removeAlpha().raw().toBuffer();
    const rgb = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) rgb[(i % 3)*224*224 + Math.floor(i/3)] = raw[i]/127.5 - 1;
    outputs.push({cid,ciid,artworkKey,cardName,frame:frameColor(rgb),pattern:fingerprint(rgb)});
  }
  return '// scripts/build-special-photo-index.cjs로 생성한 특수판 사진 색인.\nmodule.exports = '
    + JSON.stringify(outputs,null,2) + ';\n';
}
build(...process.argv.slice(2)).then(value => process.stdout.write(value)).catch(e => {
  console.error(e.message);
  process.exitCode = 1;
});
