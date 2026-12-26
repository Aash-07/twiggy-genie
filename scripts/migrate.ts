import { connect, runMigrations } from '@twiggy/commerce';
import { databaseUrl } from './env.ts';

const { db, close } = connect(databaseUrl());
try {
  await runMigrations(db);
  console.log('Migrations are up to date.');
} finally {
  await close();
}
