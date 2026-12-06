import { defineConfig } from '@playwright/test';
import baseConfig from './playwright.config.js';

const nodeBin = process.execPath;
const prodPort = Number(process.env.PW_PROD_PORT || 4173);
process.env.PW_PROD_PREVIEW = '1';

export default defineConfig({
  ...baseConfig,
  use: {
    ...baseConfig.use,
    baseURL: `http://127.0.0.1:${prodPort}`
  },
  webServer: {
    command: `"${nodeBin}" ./node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port ${prodPort} --strictPort`,
    url: `http://127.0.0.1:${prodPort}/wargame.html`,
    reuseExistingServer: false,
    timeout: 30_000
  }
});
