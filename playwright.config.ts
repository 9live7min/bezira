import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  testMatch: ['**/*.spec.ts'],
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  reporter: [['list']],
  use: {
    browserName: 'chromium',
    channel: 'chrome',
    viewport: { width: 1440, height: 900 },
    headless: true,
    actionTimeout: 10_000,
    trace: 'retain-on-failure',
  },
});
