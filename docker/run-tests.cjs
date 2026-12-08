'use strict';
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const legacy = process.argv[2] === 'legacy';
if (!legacy) {
  const checks = ['scripts/check-card-package.cjs'];
  if (fs.existsSync('card-service/manifest.json')) checks.push('scripts/sync-card-service.cjs');
  for (const check of checks) {
    const result = spawnSync(process.execPath, [check], { stdio: 'inherit' });
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
}
const isTest = legacy
  ? name => name.endsWith('.legacy.js')
  : name => name.endsWith('.test.js') && !name.endsWith('.browser.test.js');
const files = ['functions/test', 'scripts'].flatMap(directory => fs.readdirSync(directory)
  .filter(isTest)
  .sort().map(name => `${directory}/${name}`));
const suite = legacy ? '백업 형식·수동 도구·선택 호환' : '서버·클라이언트·도구';
if (!files.length) {
  console.error(`${suite} 검사 파일이 없습니다.`);
  process.exit(1);
}
console.log(`${suite} 테스트 ${files.length}개 파일을 실행합니다.`);
const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
if (result.error) console.error(result.error.message);
process.exitCode = result.status ?? 1;
