// Real-Browser Playwright E2E for AT-F04.2A / ACC-01
// Exercises real admin.html accelerator grant + wargame.html?authority=remote economy HUD & accelerator picker
// against live Fastify + real PostgreSQL (aethelgard_test).

import { test, expect } from '@playwright/test';
import { createAethelgardServer } from '../../server/index.js';
import { seedFixtures, SEED_FIXTURE_ACCOUNTS } from '../../server/fixtures/seed.js';
import { bootstrapAdminAccount } from '../../server/cli/adminBootstrap.js';

const ECO_E2E_PORT = 3348;
const E2E_ADMIN_USER = 'admin';
const E2E_ADMIN_PASS = 'dev';

let backendServer = null;
let apiBaseUrl = `http://127.0.0.1:${ECO_E2E_PORT}`;

test.describe('AT-F04.2A / ACC-01 Remote Economy, Construction & Accelerator E2E', () => {
  test.beforeAll(async () => {
    backendServer = await createAethelgardServer({
      useTestDb: true,
      port: ECO_E2E_PORT,
      startScheduler: false,
      logger: false
    });
    apiBaseUrl = await backendServer.start();
    await backendServer.pool.query('DELETE FROM player_inventory_stacks');
    await backendServer.pool.query('DELETE FROM player_entitlements');
    await seedFixtures({ pool: backendServer.pool, auth: backendServer.auth, reset: true });
    await backendServer.pool.query('UPDATE campaign_players SET last_accrual_sim_ms = 0, next_resource_tick_ms = 5000');
    await bootstrapAdminAccount({
      pool: backendServer.pool,
      auth: backendServer.auth,
      username: E2E_ADMIN_USER,
      name: 'E2E Admin',
      password: E2E_ADMIN_PASS,
      recover: true
    });
  });

  test.afterAll(async () => {
    if (backendServer) {
      await backendServer.close();
      backendServer = null;
    }
  });

  test('Admin grants ACC-01 starting package; player inspects economy HUD, applies partial & excess construction acceleration, and persists across reload', async ({ page, context }) => {
    // 1. Admin grants starting package (88 items) via admin.html Memberships tab
    await page.goto(`/admin.html?api=${encodeURIComponent(apiBaseUrl)}`);
    await page.getByTestId('admin-login-username').fill(E2E_ADMIN_USER);
    await page.getByTestId('admin-login-password').fill(E2E_ADMIN_PASS);
    await page.getByTestId('admin-login-submit').click();
    await expect(page.getByTestId('admin-overview-section')).toBeVisible();

    await page.getByTestId('admin-tab-memberships').click();
    await expect(page.getByTestId('admin-acc-grant-card')).toBeVisible();
    await page.getByTestId('admin-acc-target').selectOption('camp_alpha_1::player_a');
    await page.getByTestId('admin-acc-mode').selectOption('starting_package');
    await page.getByTestId('admin-acc-reason').fill('E2E ACC-01 starting package');
    await page.getByTestId('admin-acc-grant-submit').click();
    await expect(page.getByTestId('admin-notice-banner')).toContainText('Granted 88 accelerator item(s)');
    // Sign out admin so player gets a clean unauthenticated cookie jar
    await page.getByTestId('admin-logout-btn').click();
    await expect(page.getByTestId('admin-login-form')).toBeVisible();

    // 2. Player A opens remote wargame and signs in
    const playerPage = page;
    await playerPage.goto(`/wargame.html?authority=remote&api=${encodeURIComponent(apiBaseUrl)}`);
    await playerPage.getByTestId('remote-login-email').fill(SEED_FIXTURE_ACCOUNTS.accountA.email);
    await playerPage.getByTestId('remote-login-password').fill(SEED_FIXTURE_ACCOUNTS.accountA.password);
    await playerPage.getByTestId('remote-login-submit').click();

    await expect(playerPage.getByTestId('remote-active-city-name')).toBeVisible();
    await expect(playerPage.getByTestId('remote-city-pop')).toContainText('Population:');
    await expect(playerPage.getByTestId('remote-inv-stack-acc:construction:300')).toContainText('x20');
    await expect(playerPage.getByTestId('remote-inv-stack-acc:universal:3600')).toContainText('x3');

    // 3. Queue two Huts on distinct empty plots (Hut #1 active, Hut #2 pending)
    await playerPage.getByTestId('remote-building-select').selectOption('hut');
    await playerPage.getByTestId('remote-plot-select').selectOption('1');
    await playerPage.getByTestId('remote-queue-building-btn').click();
    await expect(playerPage.locator('[data-testid^="remote-queue-item-"]')).toHaveCount(1);
    await playerPage.getByTestId('remote-plot-select').selectOption('2');
    await playerPage.getByTestId('remote-queue-building-btn').click();
    await expect(playerPage.locator('[data-testid^="remote-queue-item-"]')).toHaveCount(2);

    // 4. Open Accelerator Picker on active Hut #1 & apply 1x Construction 5m (partial reduction)
    await playerPage.locator('[data-testid^="remote-accelerate-open-"]').first().click();
    await expect(playerPage.getByTestId('remote-acc-picker')).toBeVisible();
    await playerPage.getByTestId('remote-acc-qty-acc:construction:300').fill('1');
    await expect(playerPage.getByTestId('remote-acc-preview')).toContainText('Selected Reduction:');
    await playerPage.getByTestId('remote-acc-apply-btn').click();
    await expect(playerPage.getByTestId('remote-status-notice')).toContainText('Applied acceleration');
    await expect(playerPage.getByTestId('remote-inv-stack-acc:construction:300')).toContainText('x19');

    // 5. Open Accelerator Picker again & apply 1x Universal 1h (excess warning + explicit confirmation -> immediate completion!)
    await playerPage.locator('[data-testid^="remote-accelerate-open-"]').first().click();
    await playerPage.getByTestId('remote-acc-qty-acc:universal:3600').fill('1');
    await expect(playerPage.getByTestId('remote-acc-excess-warning')).toBeVisible();
    await playerPage.getByTestId('remote-acc-allow-excess').check();
    await playerPage.getByTestId('remote-acc-apply-btn').click();
    await expect(playerPage.getByTestId('remote-status-notice')).toContainText('completed immediately');

    // Verify Hut #1 completed, Hut #2 is now the only remaining item in queue, and universal stack is x2
    await expect(playerPage.getByTestId('remote-building-hut')).toContainText('Lv.1');
    await expect(playerPage.locator('[data-testid^="remote-queue-item-"]')).toHaveCount(1);
    await expect(playerPage.getByTestId('remote-inv-stack-acc:universal:3600')).toContainText('x2');

    // 6. Reload page -> verify completed Hut & decremented stacks persist cleanly
    await playerPage.reload();
    await expect(playerPage.getByTestId('remote-building-hut')).toContainText('Lv.1');
    await expect(playerPage.getByTestId('remote-inv-stack-acc:construction:300')).toContainText('x19');
    await expect(playerPage.getByTestId('remote-inv-stack-acc:universal:3600')).toContainText('x2');
  });
});
