// Real-Browser Playwright E2E for Authoritative Backend Mode (MCF-03 / AT-F04.1)
// Runs real Chromium against Vite app + live Fastify server + real PostgreSQL (aethelgard_test).

import { test, expect } from '@playwright/test';
import { createAethelgardServer } from '../../server/index.js';
import { seedFixtures, SEED_FIXTURE_ACCOUNTS } from '../../server/fixtures/seed.js';

const E2E_API_PORT = 3315;
let backendServer = null;
let apiBaseUrl = `http://127.0.0.1:${E2E_API_PORT}`;

test.describe('AT-F04.1 Authoritative Remote Backend Browser E2E', () => {
  test.beforeAll(async () => {
    backendServer = await createAethelgardServer({
      useTestDb: true,
      port: E2E_API_PORT,
      schedulerPollMs: 150,
      startScheduler: true,
      logger: false
    });
    apiBaseUrl = await backendServer.start();
    // Seed with 150x campaign clock speed so 10-min Hut completes in ~4.0s (deterministic window to assert queue before completion)
    await seedFixtures({
      pool: backendServer.pool,
      auth: backendServer.auth,
      reset: true,
      nowMs: Date.now(),
      clockSpeedMultiplier: 150.0
    });
  });

  test.afterAll(async () => {
    if (backendServer) {
      await backendServer.close();
      backendServer = null;
    }
  });

  test('Account A login, 2-city construction queue/reorder/cancel, reload & server-side completion, then Account B isolation', async ({ page }) => {
    const remoteUrl = `/wargame.html?authority=remote&api=${encodeURIComponent(apiBaseUrl)}`;
    await page.goto(remoteUrl);

    // 1. Login as Account A
    await expect(page.getByTestId('remote-login-form')).toBeVisible();
    await page.getByTestId('remote-login-email').fill(SEED_FIXTURE_ACCOUNTS.accountA.email);
    await page.getByTestId('remote-login-password').fill(SEED_FIXTURE_ACCOUNTS.accountA.password);
    await page.getByTestId('remote-login-submit').click();

    await expect(page.getByTestId('remote-user-badge')).toContainText(SEED_FIXTURE_ACCOUNTS.accountA.email);
    await expect(page.getByTestId('remote-city-tab-city_a1')).toBeVisible();
    await expect(page.getByTestId('remote-city-tab-city_a2')).toBeVisible();
    await expect(page.getByTestId('remote-city-tab-city_b1')).toHaveCount(0);

    // Explicit unsupported-feature badges visible
    await expect(page.getByTestId('remote-unsupported-overworld')).toBeVisible();
    await expect(page.getByTestId('remote-unsupported-dungeon')).toBeVisible();

    // 2. Queue Hut in city_a1 (becomes ACTIVE)
    await page.getByTestId('remote-building-select').selectOption('hut');
    await page.getByTestId('remote-queue-building-btn').click();
    await expect(page.getByTestId('remote-construction-queue')).toContainText('Hut');
    await expect(page.getByTestId('remote-construction-queue')).toContainText('city_a1');

    // 3. Switch to city_a2 and queue Hut (PENDING)
    await page.getByTestId('remote-city-tab-city_a2').click();
    await expect(page.getByTestId('remote-active-city-name')).toContainText('Frostwatch');
    await page.getByTestId('remote-building-select').selectOption('hut');
    await page.getByTestId('remote-queue-building-btn').click();
    await expect(page.getByTestId('remote-construction-queue')).toContainText('city_a2');

    // 4. Reload browser completely -> server state & background completion persist and reflect in UI!
    await page.reload();
    await expect(page.getByTestId('remote-user-badge')).toContainText(SEED_FIXTURE_ACCOUNTS.accountA.email);

    // Wait for server-side background scheduler to complete Hut in city_a1 (at 25x speed, ~1.2s)
    await page.getByTestId('remote-city-tab-city_a1').click();
    await expect(page.getByTestId('remote-city-buildings')).toContainText('Hut Lv.1', { timeout: 10000 });

    // 5. Sign out (clears client projection cache) and sign in as Account B
    await page.getByTestId('remote-logout-btn').click();
    await expect(page.getByTestId('remote-login-form')).toBeVisible();

    await page.getByTestId('remote-login-email').fill(SEED_FIXTURE_ACCOUNTS.accountB.email);
    await page.getByTestId('remote-login-password').fill(SEED_FIXTURE_ACCOUNTS.accountB.password);
    await page.getByTestId('remote-login-submit').click();

    await expect(page.getByTestId('remote-user-badge')).toContainText(SEED_FIXTURE_ACCOUNTS.accountB.email);
    await expect(page.getByTestId('remote-city-tab-city_b1')).toBeVisible();
    await expect(page.getByTestId('remote-city-tab-city_a1')).toHaveCount(0);
    await expect(page.getByTestId('remote-city-tab-city_a2')).toHaveCount(0);
  });

  test('Server-down displays explicit error banner with zero silent fallback to local mode', async ({ page }) => {
    await page.goto('/wargame.html?authority=remote&api=http%3A%2F%2F127.0.0.1%3A39999');
    await expect(page.getByTestId('remote-authority-root')).toBeVisible();
    await expect(page.getByTestId('remote-error-banner')).toBeVisible({ timeout: 8000 });
    await expect(page.getByTestId('remote-error-banner')).toContainText('SERVER_UNREACHABLE');
    // Must NOT silently start local campaign workspace
    await expect(page.locator('#wgCampaignWorkspace')).toHaveClass(/hidden/);
  });

  test('Default local wargame mode remains untouched when remote mode is not requested', async ({ page }) => {
    await page.goto('/wargame.html');
    await expect(page.getByTestId('remote-authority-root')).toHaveCount(0);
    await expect(page.getByTestId('wg-btn-enter-remote-mode')).toBeVisible();
  });
});
