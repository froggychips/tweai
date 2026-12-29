import { defineConfig } from '@playwright/test';

// E2E selector canary. Each test launches its own persistent Chromium context with
// the unpacked extension from dist/ (built in globalSetup), so `use` stays empty.
//   npm run test:e2e        — saved X snapshots (tests/fixtures/x), no network, no keys
//   npm run test:e2e:live   — real x.com, needs X_STORAGE_STATE_PATH (see docs/TROUBLESHOOTING.md)
export default defineConfig({
  testDir: 'tests/e2e',
  globalSetup: './tests/e2e/global-setup.mjs',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  projects: [
    { name: 'fixtures', testMatch: ['canary.spec.mjs', 'voice.spec.mjs'] },
    { name: 'live', testMatch: 'live.spec.mjs', retries: 0 },
  ],
});
