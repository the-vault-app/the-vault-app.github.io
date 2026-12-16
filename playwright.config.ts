import { defineConfig } from '@playwright/test';

// The built app, at the size of a Samsung S24+, in the Edge that's already on the PC.
export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  workers: 4,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: 'list',
  use: {
    baseURL: 'http://localhost:4173',
    channel: 'msedge',
    viewport: { width: 384, height: 832 },
    isMobile: true,
    hasTouch: true,
    locale: 'en-CA',
    timezoneId: 'America/Toronto',
    actionTimeout: 10_000,
  },
  webServer: { command: 'npm run build && npm run preview', url: 'http://localhost:4173', timeout: 120_000 },
});
