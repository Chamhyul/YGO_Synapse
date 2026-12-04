'use strict';

const { configuration } = require('./config.cjs');
const { createServer } = require('./server.cjs');

async function main() {
  const config = configuration();
  const database = new URL(config.databaseUrl);
  if (config.mode !== 'demo' || config.environment !== 'local' || database.hostname !== 'database'
      || database.pathname !== '/demo_synapse_transition_local') {
    throw Error('격리된 로컬 데모 DB가 필요합니다.');
  }

  const app = createServer({ config, loadNotices: async () => ({ success: true, notices: [] }) });
  try {
    await app.database.ready();
    app.server.listen(config.port, '0.0.0.0');
  } catch (error) {
    await app.database.close();
    throw error;
  }
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => app.close());
  }
}

main().catch(() => {
  process.stderr.write('로컬 데모 DB 또는 스키마를 확인해 주세요.\n');
  process.exitCode = 1;
});
