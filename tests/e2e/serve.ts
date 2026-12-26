/** Starts the real server entry point on a new, seeded database. Basic mode keeps the replies the same every time. */
import { existsSync } from 'node:fs';
import pg from 'pg';
import { connect, readDataset, runMigrations, seedCatalogue } from '@twiggy/commerce';
import { dataDirectory } from '../../scripts/env.ts';
import { adminUrl, urlFor } from '../support/db.ts';

if (!existsSync('apps/web/dist/index.html')) throw new Error('Build the web app first: pnpm build:web');
const port = process.argv[2] ?? '8799';
const name = 'twiggy_e2e';
const admin = new pg.Client({ connectionString: adminUrl() });
await admin.connect();
await admin.query(`drop database if exists "${name}" with (force)`);
await admin.query(`create database "${name}"`);
await admin.end();
const { db, close } = connect(urlFor(name));
await runMigrations(db);
await seedCatalogue(db, await readDataset(dataDirectory));
await close();

Object.assign(process.env, {
  NODE_ENV: 'test', DATABASE_URL: urlFor(name), PORT: port, HOST: '127.0.0.1', PUBLIC_URL: `http://127.0.0.1:${port}`, AGENT_MCP_URL: '',
  WEB_DIR: 'apps/web/dist', LLM_PROVIDER: '', SIM_SECONDS_PER_MINUTE: '0.15', LOG_LEVEL: 'warn',
});
await import('../../apps/server/src/index.ts');
