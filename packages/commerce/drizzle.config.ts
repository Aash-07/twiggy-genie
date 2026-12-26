import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './packages/commerce/src/schema.ts',
  out: './packages/commerce/migrations',
});
