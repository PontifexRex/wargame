import { defineConfig } from '@playwright/test';
import baseConfig from './playwright.config.js';

const nodeBin = process.execPath;

export default defineConfig({
  ...baseConfig,
  use: {
    ...baseConfig.use,
    baseURL: 'http://127.0.0.1:4173'
  },
  webServer: {
    command: `"${nodeBin}" ./node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 4173 --strictPort`,
    url: 'http://127.0.0.1:4173/wargame.html',
    reuseExistingServer: false,
    timeout: 30_000
  }
});
