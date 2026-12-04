'use strict';
// 폐기한 Firestore·RTDB를 운영 writer로 다시 선택하지 않는다.
// 격리된 에뮬레이터 검사는 별도 합성 대상 등록을 주입한다.
const PRODUCTION_DATABASE_BACKEND = 'supabase';
const PRODUCTION_TARGETS = Object.freeze([]);
module.exports = { PRODUCTION_TARGETS, PRODUCTION_DATABASE_BACKEND };
