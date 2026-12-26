/**
 * pnpm eval:live [--url http://localhost:8787] [--only 1,2,H03] [--concurrency 1]
 * Talks to a running server that has a real model. It refuses to run without one.
 */
import { parseArgs } from 'node:util';
import { run, save } from './run.ts';

const { values } = parseArgs({
  // pnpm may pass its own separator through.
  args: process.argv.slice(2).filter((arg) => arg !== '--'),
  options: {
    url: { type: 'string', default: process.env.EVAL_BASE_URL ?? 'http://localhost:8787' },
    only: { type: 'string' },
    concurrency: { type: 'string', default: '1' },
    note: { type: 'string' },
  },
});
try {
  const only = values.only?.split(',');
  const result = await run({
    mode: 'live', baseUrl: values.url, concurrency: Number(values.concurrency), ...(only ? { only } : {}),
    ...(values.note ? { settings: { note: values.note } } : {}),
  });
  process.exitCode = save(result, only ? 'live-partial' : 'live') ? 0 : 1;
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 2;
}
