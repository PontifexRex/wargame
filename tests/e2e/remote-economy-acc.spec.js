// Real-Browser Playwright E2E for AT-F04.2A / ACC-01 in Normal Game Workspace (AT-F04.2D)
// Exercises real admin.html grant + normal wargame.html #wgCampaignWorkspace, #wgBtnAccelerators
// Player Inventory Modal, contextual ⚡ Accelerate picker (partial & excess), and reload persistence.

import { test, expect } from '@playwright/test';
import { createAethelgardServer } from '../../server/index.js';
import { seedFixtures, SEED_FIXTURE_ACCOUNTS } from '../../server/fixtures/seed.js';
import { bootstrapAdminAccount } from '../../server/cli/adminBootstrap.js';

const ECO_E2E_PORT = 3348;
const E2E_ADMIN_USER = 'admin';
const E2E_ADMIN_PASS = 'dev';

let backendServer = null;
let apiBaseUrl = `http://127.0.0.1:${ECO_E2E_PORT}`;

test.describe('AT-F04.2A / ACC-01 Normal Workspace Economy, Construction & Accelerator E2E', () => {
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

  test('Admin grants ACC-01 starting package; player views normal Accelerator Inventory, applies partial & excess construction acceleration in #wgCampaignWorkspace, and persists across reload', async ({ page }) => {
    // 1. Admin grants starting package (88 items) via admin.html
    await page.goto(`/admin.html?api=${encodeURIComponent(apiBaseUrl)}`);
    await page.getByTestId('admin-login-username').fill(E2E_ADMIN_USER);
    await page.getByTestId('admin-login-password').fill(E2E_ADMIN_PASS);
    await page.getByTestId('admin-login-submit').click();
    await expect(page.getByTestId('admin-overview-section')).toBeVisible();

    await page.getByTestId('admin-tab-memberships').click();
    await page.getByTestId('admin-acc-target').selectOption('camp_alpha_1::player_a');
    await page.getByTestId('admin-acc-mode').selectOption('starting_package');
    await page.getByTestId('admin-acc-reason').fill('E2E ACC-01 normal UI package');
    await page.getByTestId('admin-acc-grant-submit').click();
    await expect(page.getByTestId('admin-notice-banner')).toContainText('Granted 88 accelerator item(s)');
    await page.getByTestId('admin-logout-btn').click();

    // 2. Player A signs into normal wargame.html?authority=remote -> enters #wgCampaignWorkspace
    await page.goto(`/wargame.html?authority=remote&api=${encodeURIComponent(apiBaseUrl)}`);
    await expect(page.locator('#remote-authority-root')).toHaveCount(0);
    await page.getByTestId('remote-login-email').fill(SEED_FIXTURE_ACCOUNTS.accountA.email);
    await page.getByTestId('remote-login-password').fill(SEED_FIXTURE_ACCOUNTS.accountA.password);
    await page.getByTestId('remote-login-submit').click();
    await page.getByTestId('remote-campaign-select').selectOption('camp_alpha_1');
    await page.getByTestId('remote-enter-campaign-btn').click();
    await expect(page.locator('#wgCampaignWorkspace')).toBeVisible();

    // 3. Open normal Player Accelerator Inventory modal from header ⚡ Accel (88) button!
    await expect(page.locator('#wgBtnAcceleratorsCount')).toHaveText('88');
    await page.getByTestId('wg-btn-accelerators').click();
    await expect(page.getByTestId('wg-accelerator-modal')).toBeVisible();
    await expect(page.getByTestId('acc-inv-stack-acc:construction:300')).toContainText('x20');
    await expect(page.getByTestId('acc-inv-stack-acc:universal:3600')).toContainText('x3');
    await page.getByTestId('acc-inv-close-btn').click();

    // 4. Queue two Huts -> open contextual ⚡ Accelerate picker from normal Build Queue sidebar
    await page.evaluate(() => { window.WargameApp.handleQueueBuilding(1, 'hut'); });
    await expect(page.locator('[data-testid^="btn-accel-construction-"]')).toHaveCount(1);
    await page.evaluate(() => { window.WargameApp.handleQueueBuilding(2, 'hut'); });
    await expect(page.locator('#wgPlayerBuildQueueSection')).toContainText('(2/3)');

    // Partial acceleration: 1x construction:300
    await page.locator('[data-testid^="btn-accel-construction-"]').first().click();
    await expect(page.getByTestId('acc-picker-modal')).toBeVisible();
    await page.getByTestId('acc-qty-acc:construction:300').fill('1');
    await page.getByTestId('acc-apply-btn').click();
    await expect(page.getByTestId('acc-picker-modal')).toBeHidden();
    await expect(page.locator('#wgBtnAcceleratorsCount')).toHaveText('87');

    // Excess acceleration: 1x universal:3600 -> warning + explicit checkbox -> completes Hut #1 immediately!
    await page.locator('[data-testid^="btn-accel-construction-"]').first().click();
    await page.getByTestId('acc-qty-acc:universal:3600').fill('1');
    await expect(page.getByTestId('acc-excess-warning')).toBeVisible();
    await page.getByTestId('acc-allow-excess').check();
    await page.getByTestId('acc-apply-btn').click();
    await expect(page.getByTestId('acc-picker-modal')).toBeHidden();
    await expect(page.locator('#wgBtnAcceleratorsCount')).toHaveText('86');
    await expect(page.locator('#wgPlayerBuildQueueSection')).toContainText('(1/3)');

    // 5. Reload -> verify persisted 86 stacks and remaining queue item in normal workspace
    await page.reload();
    await expect(page.locator('#wgCampaignWorkspace')).toBeVisible();
    await expect(page.locator('#wgBtnAcceleratorsCount')).toHaveText('86');
  });
});
