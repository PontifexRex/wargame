import { defineConfig, devices } from '@playwright/test';

const nodeBin = process.execPath;
const devPort = Number(process.env.PW_DEV_PORT || 5173);

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 45_000,
  expect: {
    timeout: 10_000
  },
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: 'playwright-report' }]
  ],
  outputDir: 'test-results',
  use: {
    baseURL: `http://127.0.0.1:${devPort}`,
    viewport: { width: 1366, height: 900 },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    video: 'off'
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] }
    }
  ],
  webServer: {
    command: `"${nodeBin}" ./node_modules/vite/bin/vite.js --host 127.0.0.1 --port ${devPort} --strictPort --bypass-lock`,
    url: `http://127.0.0.1:${devPort}/wargame.html`,
    reuseExistingServer: false,
    timeout: 30_000
  }
});
