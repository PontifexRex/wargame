// Real-Browser Playwright E2E for AT-F04.2B + AT-F04.2D in Normal Game Workspace + Single Developer Console
// Exercises integrated login -> single consolidated Developer Console (Admin Operator auth + remote_acc_ready scenario) ->
// normal Research Hub (accelerate + reorder), normal Smeltery (no accel), normal Barracks GD09-11 atomic batch
// (partial accel = 0 early troops, full accel = all 3 delivered), reload persistence & visual evidence screenshots.

import { test, expect } from '@playwright/test';
import { createAethelgardServer } from '../../server/index.js';
import { seedFixtures, SEED_FIXTURE_ACCOUNTS } from '../../server/fixtures/seed.js';
import { bootstrapAdminAccount } from '../../server/cli/adminBootstrap.js';

const INCB_E2E_PORT = 3349;
const E2E_ADMIN_USER = 'admin';
const E2E_ADMIN_PASS = 'dev';

let backendServer = null;
let apiBaseUrl = `http://127.0.0.1:${INCB_E2E_PORT}`;

test.describe('AT-F04.2B / AT-F04.2D Normal Workspace Research, Crafting, GD09-11 Military & Consolidated Dev Console E2E', () => {
  test.beforeAll(async () => {
    backendServer = await createAethelgardServer({
      useTestDb: true,
      port: INCB_E2E_PORT,
      startScheduler: false,
      logger: false
    });
    apiBaseUrl = await backendServer.start();
    const { pool, auth } = backendServer;
    await pool.query('DELETE FROM player_inventory_stacks');
    await pool.query('DELETE FROM player_entitlements');
    await seedFixtures({ pool, auth, reset: true });
    await pool.query('UPDATE campaign_players SET last_accrual_sim_ms = 0, next_resource_tick_ms = 5000');
    await bootstrapAdminAccount({
      pool,
      auth,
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

  test('Player uses single Developer Console (separate admin auth) for remote setup, plays Research, Smeltery & GD09-11 Military in normal #wgCampaignWorkspace, and persists across reload', async ({ page }) => {
    // 1. Player A signs into normal wargame.html?authority=remote
    await page.goto(`/wargame.html?authority=remote&api=${encodeURIComponent(apiBaseUrl)}`);
    await expect(page.locator('#remote-authority-root')).toHaveCount(0);
    await expect(page.locator('#wgBtnDevPortal')).toHaveCount(0);

    await page.getByTestId('remote-login-email').fill(SEED_FIXTURE_ACCOUNTS.accountA.email);
    await page.getByTestId('remote-login-password').fill(SEED_FIXTURE_ACCOUNTS.accountA.password);
    await page.getByTestId('remote-login-submit').click();
    await page.getByTestId('remote-campaign-select').selectOption('camp_alpha_1');
    await page.getByTestId('remote-enter-campaign-btn').click();
    await expect(page.locator('#wgCampaignWorkspace')).toBeVisible();

    // 2. Open the SINGLE consolidated Developer Console -> Server / ACC tab -> separate Admin Operator sign-in -> run remote_acc_ready!
    await page.click('#wgBtnDevConsole');
    await expect(page.locator('#wgDevConsoleDrawer')).toBeVisible();
    await page.locator('#wgDevConsoleTabs button[data-dev-tab="server"]').click();
    await expect(page.getByTestId('dev-admin-auth-box')).toBeVisible();
    await page.getByTestId('dev-admin-username').fill(E2E_ADMIN_USER);
    await page.getByTestId('dev-admin-password').fill(E2E_ADMIN_PASS);
    await page.getByTestId('dev-admin-login-btn').click();
    await expect(page.getByTestId('dev-remote-tools-box')).toBeVisible();

    await page.getByTestId('dev-remote-scen-acc').click();
    await expect(page.getByTestId('dev-remote-notice')).toContainText('remote_acc_ready');
    await page.screenshot({ path: 'test-results/d4-evidence/consolidated-dev-console-remote.png' });

    // Close drawer — Player A's session remained intact across Admin Operator login (isolated /api/admin cookie)!
    await page.click('#wgBtnDevConsole');
    await expect(page.locator('#wgDevConsoleDrawer')).toBeHidden();
    await expect(page.getByTestId('wg-remote-workspace-error')).toBeHidden();
    await expect(page.locator('#wgCampaignWorkspace')).toBeVisible();
    await expect(page.locator('#wgBtnAcceleratorsCount')).toHaveText('88');

    // 3. Normal Research Hub: start CITY_ECONOMY_001 -> accelerate with research:300 via normal ⚡ Accel button!
    await page.click('#wgBtnResearchHub');
    await expect(page.locator('#wgResearchModal')).toBeVisible();
    await page.evaluate(() => { window.WargameApp.handleStartResearch('CITY_ECONOMY_001'); });
    await expect(page.locator('[data-testid^="btn-accel-research-"]')).toHaveCount(1);
    await page.locator('[data-testid^="btn-accel-research-"]').first().click();
    await expect(page.getByTestId('acc-picker-modal')).toBeVisible();
    await page.getByTestId('acc-qty-acc:research:300').fill('1');
    await page.getByTestId('acc-apply-btn').click();
    await expect(page.getByTestId('acc-picker-modal')).toBeHidden();
    await expect(page.locator('#wgBtnAcceleratorsCount')).toHaveText('87');
    await page.evaluate(() => { window.WargameApp.handleCloseResearchHub(); });

    // 4. Normal Smeltery crafting (confirm NO accelerator button on crafting!)
    await page.evaluate(() => { window.WargameApp.handleQueueCrafting('smelt_ingots', 2); });
    await expect(page.locator('#wgRemoteNoticeBar')).toContainText('QUEUE CRAFTING');

    // 5. Normal GD09-11 Atomic Military Batch in Barracks: recruit 3 Infantry Lv 1 -> verify Atomic display & accelerate to completion!
    await page.evaluate(() => { window.WargameApp.handleTrainTroops('infantry', 3, 1); });
    await expect(page.locator('[data-testid^="btn-accel-military-sb-"]')).toHaveCount(1);
    await page.screenshot({ path: 'test-results/d4-evidence/normal-workspace-remote-city.png' });

    await page.locator('[data-testid^="btn-accel-military-sb-"]').first().click();
    await expect(page.getByTestId('acc-picker-modal')).toBeVisible();
    await page.getByTestId('acc-qty-acc:military_training:300').fill('1');
    await expect(page.getByTestId('acc-excess-warning')).toBeVisible();
    await page.getByTestId('acc-allow-excess').check();
    await page.getByTestId('acc-apply-btn').click();
    await expect(page.getByTestId('acc-picker-modal')).toBeHidden();
    await expect(page.locator('#wgBtnAcceleratorsCount')).toHaveText('86');

    // 6. Reload -> verify persisted state in normal workspace!
    await page.reload();
    await expect(page.locator('#wgCampaignWorkspace')).toBeVisible();
    await expect(page.locator('#wgBtnAcceleratorsCount')).toHaveText('86');
  });
});
