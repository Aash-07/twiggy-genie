import { defineConfig, devices } from '@playwright/test';

const port = 8799;
/** Set CHROMIUM_PATH to use an installed Chromium instead of the one Playwright downloads. */
const launchOptions = process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {};

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  workers: 4,
  timeout: 30_000,
  expect: { timeout: 8_000 },
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: { baseURL: `http://127.0.0.1:${port}`, launchOptions, trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] }, testIgnore: /mobile/ },
    { name: 'mobile', use: { ...devices['Pixel 7'] }, testMatch: /mobile/ },
  ],
  // Serves the production build of the web app from the real server, in basic mode, on its own database.
  webServer: { command: `tsx tests/e2e/serve.ts ${port}`, url: `http://127.0.0.1:${port}/readyz`, timeout: 60_000, reuseExistingServer: false },
});
