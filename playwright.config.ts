import { defineConfig, devices } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

dotenv.config();

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const STORAGE_STATE = path.join(ROOT, 'e2e', '.auth', 'admin.json');
const HAS_CREDS = !!(process.env.E2E_EMAIL && process.env.E2E_PASSWORD);

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : 3,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [
    ['list'],
    ['html', { open: 'never' }],
    ['json', { outputFile: 'test-results/results.json' }],
  ],
  use: {
    baseURL: 'http://localhost:8080',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
  },
  projects: [
    // Runs first; writes e2e/.auth/admin.json. Skips itself without credentials.
    {
      name: 'setup',
      testMatch: /auth\.setup\.ts/,
      use: { ...devices['Desktop Chrome'] },
    },

    // Anonymous specs — no credentials required.
    {
      name: 'unauth',
      testMatch: /00-unauth\.spec\.ts/,
      use: { ...devices['Desktop Chrome'] },
    },

    // Everything behind the login wall.
    ...(HAS_CREDS
      ? [
          {
            name: 'authed',
            testIgnore: /(00-unauth|auth\.setup)/,
            use: { ...devices['Desktop Chrome'], storageState: STORAGE_STATE },
            dependencies: ['setup'],
          },
        ]
      : []),

    // Cross-browser check of the public surface only — keeps the run tractable.
    {
      name: 'firefox-smoke',
      testMatch: /00-unauth\.spec\.ts/,
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit-smoke',
      testMatch: /00-unauth\.spec\.ts/,
      use: { ...devices['Desktop Safari'] },
    },
  ],
  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:8080',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
