'use strict';

const { createAdminPageHandler, createFirestoreStore } = require('./adminPageSession');
const invalid = () => Object.assign(new Error('관리자 세션 저장소 설정이 올바르지 않습니다.'), {
  code: 'USER_STORAGE_CONFIG_INVALID',
});
function backendOf(env = process.env) {
  if (env.USER_PROFILE_WRITER_MODE) throw invalid();
  const backend = env.USER_STORAGE_BACKEND;
  if (backend === 'rtdb') return backend;
  if (backend === undefined || backend === '' || backend === 'storage') return 'storage';
  throw invalid();
}

function validateAdminSessionEnvironment(env = process.env) {
  const backend = backendOf(env);
  if (env !== process.env) {
    if (backendOf() !== backend) throw invalid();
    if (backend === 'rtdb') {
      const { resolveUserStorageConfig, sameConnectionConfig } = require('../config/userStorage');
      if (!sameConnectionConfig(resolveUserStorageConfig(env), resolveUserStorageConfig())) throw invalid();
    }
  }
  return backend;
}

function supabaseConfig(env) {
  if (!env.ADMIN_SESSION_BACKEND && !env.ADMIN_SESSION_SUPABASE_URL) return null;
  return require('../config/adminSessionStorage').resolveSupabaseAdminSessionConfig(env);
}

function getAdminSessionStore({ env = process.env, writerBinding, createSupabase } = {}) {
  const supabase = supabaseConfig(env);
  if (supabase) {
    const store = (createSupabase || require('./supabaseAdminSessions').createSupabaseAdminSessionStore)(supabase);
    return { requireRoleOnActivity: true, singleAccountRead: true,
      ...Object.fromEntries(['get', 'set', 'replace', 'remove', 'touch'].map(method =>
        [method, async (...args) => {
          if (supabaseConfig(env)?.databaseUrl !== supabase.databaseUrl) throw invalid();
          return store[method](...args);
        }])),
    };
  }
  if (env.USER_PROFILE_WRITER_MODE === 'production' || env.USER_STORAGE_MODE === 'production') {
    writerBinding = require('./userWriterSelection').selectProductionWriter({ env, writerBinding });
  }
  if (env.USER_PROFILE_WRITER_MODE && writerBinding) {
    const check = () => {
      if (supabaseConfig(env)) throw invalid();
      const config = require('../config/userProfileWriter').resolveProfileWriterConfig(env);
      if (writerBinding.transition?.runId !== config.runId || !writerBinding.adminSessions) throw invalid();
      return writerBinding.adminSessions;
    };
    check();
    return Object.fromEntries(['get', 'set', 'remove', 'touch', 'withRequest', 'withReadRequest', 'beginLogin'].map(method =>
      [method, async (...args) => check()[method](...args)]));
  }
  const backend = validateAdminSessionEnvironment(env);
  let firestore;
  function selected() {
    if (supabaseConfig(env)) throw invalid();
    if (validateAdminSessionEnvironment(env) !== backend) throw invalid();
    if (backend === 'rtdb') {
      const store = require('./userStorageRuntime').getRtdbUserStorage().adminSessions;
      if (!store) throw invalid();
      return store;
    }
    if (!firestore) firestore = createFirestoreStore(require('../config/firebase').db);
    return firestore;
  }
  // 설정은 handler 생성 시와 캐시된 저장소의 매 메서드 호출에서 검사한다.
  selected();
  return Object.fromEntries(['get', 'set', 'remove', 'touch'].map(method =>
    [method, async (...args) => selected()[method](...args)]));
}

function createConfiguredAdminPageHandler(options, { env = process.env, writerBinding, sessionStore=getAdminSessionStore } = {}) {
  const sessions = supabaseConfig(env);
  const rosterConfig = require('../config/membershipDriveSync').resolveSupabaseRosterConfig(env);
  if (!(sessions && rosterConfig) && (env.USER_PROFILE_WRITER_MODE === 'production' || env.USER_STORAGE_MODE === 'production')) {
    writerBinding = require('./userWriterSelection').selectProductionWriter({ env, writerBinding });
  }
  const store = sessionStore({ env, writerBinding, createSupabase: options.createSupabaseSessionStore });
  // CSV를 포함한 관리 기능은 검증된 실행 환경에서 명시적으로 주입한다.
  let membershipCsv = options.membershipCsv;
  if (rosterConfig) {
    membershipCsv = require('./adminMembershipCsv').createAdminSupabaseMembershipCsv({
      config:rosterConfig,auth:options.auth,now:options.now,createPublisher:options.createRosterPublisher,
    });
  } else if (env.USER_PROFILE_WRITER_MODE && writerBinding) {
    membershipCsv = require('./membershipCsvService').createMembershipCsvService({
      store:require('./membershipCsvRepository').getMembershipCsvStore({env,writerBinding}),now:options.now,
    });
  }
  return createAdminPageHandler({ ...options, store, membershipCsv,
    ...(env.USER_PROFILE_WRITER_MODE && writerBinding?.notices && !supabaseConfig(env)
      ? { notices: writerBinding.notices } : {}) });
}

module.exports = { getAdminSessionStore, createConfiguredAdminPageHandler, validateAdminSessionEnvironment, supabaseConfig };
