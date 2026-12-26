/**
 * pnpm eval:offline [ids]
 * Starts the real server on a new database with no model, so results repeat exactly.
 */
import setup from '../tests/support/template-db.ts';
import { startServer } from '../tests/support/server.ts';
import { run, save } from './run.ts';

const only = process.argv[2]?.split(',');
const teardown = await setup();
const server = await startServer();
try {
  const result = await run({ mode: 'offline', baseUrl: server.url, concurrency: 8, ...(only ? { only } : {}) });
  const passed = save({ ...result, baseUrl: 'started by this script' }, only ? 'offline-partial' : 'offline');
  process.exitCode = passed ? 0 : 1;
} finally {
  await server.stop();
  await teardown();
}
