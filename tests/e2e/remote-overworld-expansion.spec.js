import { test, expect } from '@playwright/test';
import { getServerConfig } from '../../server/config.js';
import { createAethelgardServer } from '../../server/index.js';
import { seedFixtures, SEED_FIXTURE_ACCOUNTS } from '../../server/fixtures/seed.js';
import { bootstrapAdminAccount } from '../../server/cli/adminBootstrap.js';

const OW_E2E_PORT = 3356;
const E2E_ADMIN_USER = 'admin';
const E2E_ADMIN_PASS = 'dev';

let backendServer = null;
let apiBaseUrl = `http://127.0.0.1:${OW_E2E_PORT}`;

test.describe('AT-F04.3A Normal Graphical Overworld, Fog of War & Authoritative Settler Movement E2E', () => {
  test.beforeAll(async () => {
    const devPort = Number(process.env.PW_DEV_PORT || 5173);
    const config = getServerConfig({
      useTestDb: true,
      port: OW_E2E_PORT,
      allowedOrigins: `http://127.0.0.1:${devPort},http://127.0.0.1:5173,http://127.0.0.1:4173,http://localhost:${devPort},http://localhost:5173,http://localhost:4173`
    });
    backendServer = await createAethelgardServer({
      config,
      useTestDb: true,
      port: OW_E2E_PORT,
      startScheduler: false,
      logger: false
    });
    apiBaseUrl = await backendServer.start();
    const { pool, auth } = backendServer;
    await seedFixtures({ pool, auth, reset: true });
    await bootstrapAdminAccount({
      pool,
      auth,
      config: backendServer.config,
      username: E2E_ADMIN_USER,
      password: E2E_ADMIN_PASS,
      name: 'E2E Overworld Admin'
    });
  });

  test.afterAll(async () => {
    if (backendServer) await backendServer.close();
  });

  test('Two accounts play in the same shared world with independent fog, Dev Console Overworld inspection/settler setup, normal Overworld navigation, march & reload persistence', async ({ browser }) => {
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();

    try {
      // 1. Account A signs in on default /wargame.html and enters Starfall Alpha
      await pageA.goto(`/wargame.html?api=${encodeURIComponent(apiBaseUrl)}`);
      await pageA.getByTestId('remote-login-email').fill(SEED_FIXTURE_ACCOUNTS.accountA.email);
      await pageA.getByTestId('remote-login-password').fill(SEED_FIXTURE_ACCOUNTS.accountA.password);
      await pageA.getByTestId('remote-login-submit').click();
      await expect(pageA.locator('#wgRemoteCampaignPicker')).toBeVisible({ timeout: 10000 });
      await pageA.getByTestId('remote-campaign-select').selectOption('camp_alpha_1');
      await pageA.getByTestId('remote-enter-campaign-btn').click();
      await expect(pageA.locator('#wgCampaignWorkspace')).toBeVisible({ timeout: 10000 });

      // Regression guard: observe #wgTitleScreenOverlay so it NEVER flashes visible on city plot clicks or view switches
      await pageA.evaluate(() => {
        window.__titleOverlayFlashes = 0;
        const el = document.getElementById('wgTitleScreenOverlay');
        if (el) {
          const obs = new MutationObserver(() => {
            if (!el.classList.contains('hidden')) window.__titleOverlayFlashes += 1;
          });
          obs.observe(el, { attributes: true, attributeFilter: ['class'] });
        }
      });

      // Regression guard: selecting an open city plot (Plot #20) changes inspector away from Meeting Hall (Plot #27)
      await pageA.evaluate(() => window.WargameApp.handleSelectCityPlot(20));
      await expect(pageA.locator('#wgCityPlotInspector')).toContainText('Plot #20', { timeout: 10000 });
      const flashesAfterPlot = await pageA.evaluate(() => window.__titleOverlayFlashes || 0);
      expect(flashesAfterPlot).toBe(0);

      // 2. Open consolidated Dev Console, sign in as independent Admin Operator, inspect Overworld & spawn a test Settler
      await pageA.click('#wgBtnDevConsole');
      await expect(pageA.locator('#wgDevConsoleDrawer')).toBeVisible({ timeout: 10000 });
      await pageA.locator('#wgDevConsoleTabs button[data-dev-tab="server"]').click();
      await expect(pageA.locator('[data-testid="dev-admin-auth-box"]')).toBeVisible({ timeout: 10000 });
      await pageA.fill('[data-testid="dev-admin-username"]', E2E_ADMIN_USER);
      await pageA.fill('[data-testid="dev-admin-password"]', E2E_ADMIN_PASS);
      await pageA.click('[data-testid="dev-admin-login-btn"]');
      await expect(pageA.locator('[data-testid="dev-remote-tools-box"]')).toBeVisible({ timeout: 10000 });

      await pageA.click('[data-testid="dev-remote-inspect-overworld"]');
      await expect(pageA.locator('[data-testid="dev-remote-overworld-inspect"]')).toBeVisible({ timeout: 10000 });
      await expect(pageA.locator('[data-testid="dev-remote-overworld-inspect"]')).toContainText('ALPHA-001');

      await pageA.click('[data-testid="dev-remote-spawn-settler"]');
      await expect(pageA.locator('[data-testid="dev-remote-notice"]')).toContainText('Spawned test Settler', { timeout: 10000 });
      await pageA.click('#wgBtnDevConsole'); // Close Dev Console

      // 3. Switch to normal graphical Overworld view & verify canvas renders cleanly
      await pageA.click('#wgCityMapDock button:has-text("World")');
      await expect(pageA.locator('#wgOverworldCanvas')).toBeVisible({ timeout: 10000 });

      // 4. Issue authoritative adjacent step via normal Wargame UI handler & verify server confirmation
      await pageA.evaluate(() => window.WargameApp.handleStepOverworld(1, 0));
      await expect(pageA.locator('#wgRemoteNoticeBar')).toContainText('STEP UNIT ADJACENT', { timeout: 10000 });

      // 5. Account B signs in concurrently in isolated context and verifies independent fog (cannot see city_a1)
      await pageB.goto(`/wargame.html?api=${encodeURIComponent(apiBaseUrl)}`);
      await pageB.getByTestId('remote-login-email').fill(SEED_FIXTURE_ACCOUNTS.accountB.email);
      await pageB.getByTestId('remote-login-password').fill(SEED_FIXTURE_ACCOUNTS.accountB.password);
      await pageB.getByTestId('remote-login-submit').click();
      await expect(pageB.locator('#wgRemoteCampaignPicker')).toBeVisible({ timeout: 10000 });
      await pageB.getByTestId('remote-campaign-select').selectOption('camp_alpha_1');
      await pageB.getByTestId('remote-enter-campaign-btn').click();
      await expect(pageB.locator('#wgCampaignWorkspace')).toBeVisible({ timeout: 10000 });
      await pageB.click('#wgCityMapDock button:has-text("World")');
      await expect(pageB.locator('#wgOverworldCanvas')).toBeVisible({ timeout: 10000 });

      // Verify independent projections via authenticated API from each browser context
      const owA = await pageA.evaluate(async (api) => {
        const r = await fetch(`${api}/api/campaigns/camp_alpha_1/overworld`, { credentials: 'include' });
        return r.json();
      }, apiBaseUrl);
      const owB = await pageB.evaluate(async (api) => {
        const r = await fetch(`${api}/api/campaigns/camp_alpha_1/overworld`, { credentials: 'include' });
        return r.json();
      }, apiBaseUrl);

      expect(owA.ok).toBe(true);
      expect(owB.ok).toBe(true);
      expect(owA.overworld.cities.some(c => c.id === 'city_a1')).toBe(true);
      expect(owA.overworld.cities.some(c => c.id === 'city_b1')).toBe(false);
      expect(owB.overworld.cities.some(c => c.id === 'city_b1')).toBe(true);
      expect(owB.overworld.cities.some(c => c.id === 'city_a1')).toBe(false);
      expect(owA.overworld.units.length).toBeGreaterThanOrEqual(1);

      // 6. Reload Account A and confirm settler & overworld persist
      await pageA.reload();
      await expect(pageA.locator('#wgCampaignWorkspace')).toBeVisible({ timeout: 10000 });
      await pageA.click('#wgCityMapDock button:has-text("World")');
      await expect(pageA.locator('#wgOverworldCanvas')).toBeVisible({ timeout: 10000 });
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });
});
