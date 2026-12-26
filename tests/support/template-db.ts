import pg from 'pg';
import { connect, readDataset, runMigrations, seedCatalogue } from '@twiggy/commerce';
import { dataDirectory } from '../../scripts/env.ts';
import { TEMPLATE, adminUrl, urlFor } from './db.ts';

/** Migrates and seeds one template. Each test file then clones it in milliseconds. */
export default async function setup(): Promise<() => Promise<void>> {
  const admin = new pg.Client({ connectionString: adminUrl() });
  await admin.connect();
  const drop = async () => {
    const { rows } = await admin.query<{ datname: string }>(
      "select datname from pg_database where datname like 'twiggy\\_test\\_%'",
    );
    for (const { datname } of rows) await admin.query(`drop database if exists "${datname}" with (force)`);
  };
  await drop();
  await admin.query(`create database "${TEMPLATE}"`);
  const { db, close } = connect(urlFor(TEMPLATE));
  await runMigrations(db);
  await seedCatalogue(db, await readDataset(dataDirectory));
  await close();
  return async () => {
    await drop();
    await admin.end();
  };
}
