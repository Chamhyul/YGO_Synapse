'use strict';
// 배포용 자산 복사만 수행한다. 실행 원본은 public이며 HTML/JS를 변환하지 않는다.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { publicPath, types } = require('./api/public-assets.cjs');
const root = path.resolve(__dirname, '..');
const source = path.join(root, 'public');
const output = process.env.TRANSITION_OUTPUT || path.join(root, 'previews/supabase-transition/site');
async function prepare() {
  const resolved = path.resolve(output);
  if (!resolved.startsWith(path.join(root, 'previews') + path.sep)) throw Error('배포 준비본은 previews 안에서만 생성할 수 있습니다.');
  await fs.mkdir(resolved, { recursive: true });
  if (await fs.realpath(resolved) !== resolved) throw Error('심볼릭 링크 출력 거부');
  for (const name of await fs.readdir(resolved)) await fs.rm(path.join(resolved, name), { recursive: true, force: true });
  const files = [];
  async function copy(directory, prefix = '') {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const name = prefix + entry.name;
      if (name === '_local-card-suggestions') continue;
      if (publicPath('/' + name) === null || entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) { await copy(path.join(directory, entry.name), name + '/'); continue; }
      const type = types[path.extname(name)];
      if (!type || !entry.isFile()) continue;
      const body = await fs.readFile(path.join(directory, entry.name));
      const target = path.join(resolved, name);
      await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, body);
      files.push({ name, type, bytes: body.length, sha256: crypto.createHash('sha256').update(body).digest('hex') });
    }
  }
  await copy(source); files.sort((a, b) => a.name.localeCompare(b.name));
  const manifest = { files };
  await fs.writeFile(path.join(resolved, 'asset-manifest.json'), JSON.stringify(manifest));
  await fs.writeFile(path.join(resolved, '../manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  process.stdout.write(`public 자산 ${files.length}개를 변환 없이 복사했습니다. 배포하지 않았습니다.\n`);
}
if (require.main === module) prepare().catch(error => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });
module.exports = { prepare };
