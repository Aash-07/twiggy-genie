import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    maxWorkers: 6,
    projects: [
      { test: { name: 'unit', include: ['tests/unit/**/*.test.ts'] } },
      {
        test: {
          name: 'integration',
          include: ['tests/integration/**/*.test.ts'],
          globalSetup: ['tests/support/template-db.ts'],
          testTimeout: 8_000,
          hookTimeout: 30_000,
          pool: 'forks',
        },
      },
    ],
  },
});
