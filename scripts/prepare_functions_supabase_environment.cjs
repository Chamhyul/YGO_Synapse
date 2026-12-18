'use strict';
const fs = require('node:fs');
const fixed = Object.freeze({
  CARD_CATALOG_BACKEND:'supabase', CARD_API_ACCESS_BACKEND:'supabase', ADMIN_SESSION_BACKEND:'supabase',
  MEMBERSHIP_DRIVE_ROSTER_BACKEND:'supabase', USER_CUTOVER_WRITE_GATE:'required',
  SUPABASE_PROJECT_REF:'xeipznzgzvmybnsxavin', NODE_ENV:'production',
  NODE_EXTRA_CA_CERTS:'/workspace/config/supabase-ca.crt', STORAGE_BUCKET:'ygo-synapse.firebasestorage.app',
});
// 원격 메타데이터에는 시크릿 값이 없다. 예약 작업의 기존 공개 설정만 승계한다.
function prepare(metadata, env = process.env) {
  if (metadata?.name !== 'projects/ygo-synapse/locations/asia-northeast3/functions/syncYoutubeMembershipCsvFromDrive'
      || metadata.state !== 'ACTIVE') throw Error('현재 운영 예약 함수의 설정이 필요합니다.');
  const source=metadata.serviceConfig?.environmentVariables || {};
  const values={...fixed};
  if (env.ARTWORK_REVIEW_ENABLED === '1') {
    values.ARTWORK_REVIEW_ENABLED = '1';
    values.TRANSITION_ARTWORK_BUCKET = 'ygo-synapse-transition-artworks';
  }
  for(const key of ['MEMBERSHIP_DRIVE_SYNC_ENABLED','MEMBERSHIP_DRIVE_FOLDER_ID',
    'MEMBERSHIP_DRIVE_READER_SERVICE_ACCOUNT','MEMBERSHIP_CLAIMS_MODE']) {
    if(source[key]!==undefined) {
      if(typeof source[key]!=='string' || /[\r\n\0]/.test(source[key])) throw Error('운영 설정 형식이 올바르지 않습니다.');
      values[key]=source[key];
    }
  }
  if(!['true','false'].includes(values.MEMBERSHIP_DRIVE_SYNC_ENABLED)) throw Error('예약 작업 활성화 상태가 필요합니다.');
  if(values.MEMBERSHIP_DRIVE_SYNC_ENABLED==='true'
      && (!/^[A-Za-z0-9_-]{10,200}$/.test(values.MEMBERSHIP_DRIVE_FOLDER_ID || '')
        || !/^[a-z][a-z0-9-]+@ygo-synapse\.iam\.gserviceaccount\.com$/.test(values.MEMBERSHIP_DRIVE_READER_SERVICE_ACCOUNT || ''))) {
    throw Error('기존 Drive 예약 작업 설정을 확인해 주세요.');
  }
  return Object.entries(values).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>`${k}=${JSON.stringify(v)}`).join('\n')+'\n';
}
if(require.main===module) {
  const output=process.argv[2];
  if(output!=='functions/.env.ygo-synapse') throw Error('승인된 함수 환경 설정 경로만 허용합니다.');
  fs.writeFileSync(output,prepare(JSON.parse(fs.readFileSync(0,'utf8'))),{mode:0o600,flag:'wx'});
}
module.exports={prepare};
