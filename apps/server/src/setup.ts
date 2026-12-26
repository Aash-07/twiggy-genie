/**
 * Brings a database up to date before the server starts: migrations, then the
 * catalogue. Both are safe to repeat. The build places the files it needs beside it.
 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { connect, readDataset, runMigrations, seedCatalogue } from '@twiggy/commerce';

const beside = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const migrations = beside('./migrations');
const data = process.env.DATA_DIR || beside('./data');
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set.');
if (!existsSync(migrations) || !existsSync(data)) throw new Error('Run this from a build: pnpm build, then node apps/server/dist/setup.js');

const { db, close } = connect(process.env.DATABASE_URL);
try {
  await runMigrations(db, migrations);
  const dataset = await readDataset(data);
  await seedCatalogue(db, dataset);
  process.stdout.write(`${JSON.stringify({ msg: 'database is ready', restaurants: dataset.restaurants.length, dishes: dataset.dishes.length })}\n`);
} finally {
  await close();
}
