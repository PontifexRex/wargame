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

  test('Normal-UI settler recruitment, cancellation, expansion city establishment & cancellation (AT-F04.3B)', async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    try {
      await page.goto(`/wargame.html?api=${encodeURIComponent(apiBaseUrl)}`);

      // Sign in as Bob (1 city: city_b1) and enter Alpha campaign
      await page.getByTestId('remote-login-email').fill(SEED_FIXTURE_ACCOUNTS.accountB.email);
      await page.getByTestId('remote-login-password').fill(SEED_FIXTURE_ACCOUNTS.accountB.password);
      await page.getByTestId('remote-login-submit').click();
      await expect(page.locator('#wgRemoteCampaignPicker')).toBeVisible({ timeout: 15000 });
      await page.getByTestId('remote-campaign-select').selectOption('camp_alpha_1');
      await page.getByTestId('remote-enter-campaign-btn').click();
      await expect(page.locator('#wgCampaignWorkspace')).toBeVisible({ timeout: 15000 });

      // Open Dev Console, sign in as admin operator, and apply Expansion Ready scenario
      await page.click('#wgBtnDevConsole');
      await expect(page.locator('[data-testid="dev-admin-username"]')).toBeVisible({ timeout: 8000 });
      await page.fill('[data-testid="dev-admin-username"]', E2E_ADMIN_USER);
      await page.fill('[data-testid="dev-admin-password"]', E2E_ADMIN_PASS);
      await page.click('[data-testid="dev-admin-login-btn"]');
      await expect(page.locator('[data-testid="dev-remote-scen-expansion"]')).toBeVisible({ timeout: 10000 });
      await page.click('[data-testid="dev-remote-scen-expansion"]');
      await expect(page.locator('[data-testid="dev-remote-notice"]')).toBeVisible({ timeout: 10000 });
      await page.click('#wgBtnDevConsole'); // Close drawer

      // Open Meeting Hall facility screen from selected Meeting Hall plot
      await page.locator('button:has-text("Enter Meeting Hall")').click();
      await expect(page.locator('button[data-action="recruit-settler"]')).toBeVisible({ timeout: 10000 });
      await expect(page.locator('button[data-action="recruit-settler"]')).toBeEnabled();
      await page.click('button[data-action="recruit-settler"]');

      // Verify settler recruitment queue entry appears & cancel it via normal UI
      const cancelRecBtn = page.locator('button[onclick*="handleCancelRecruitment"]').first();
      await expect(cancelRecBtn).toBeVisible({ timeout: 10000 });
      await cancelRecBtn.click();
      await expect(cancelRecBtn).toBeHidden({ timeout: 10000 });
      // Close Meeting Hall interior back to City view
      await page.locator('button:has-text("Exit to City")').click();

      // Spawn an expansion settler on a free buildable hex for Bob and verify Overworld founding UI
      const pool = backendServer.pool;
      const worldRow = (await pool.query('SELECT width, height, terrain_grid FROM campaign_worlds WHERE campaign_id = $1', ['camp_alpha_1'])).rows[0];
      const occRows = (await pool.query(
        `SELECT x, y FROM world_footprint_tiles WHERE campaign_id = $1
         UNION SELECT x, y FROM world_locations WHERE campaign_id = $1
         UNION SELECT x, y FROM world_threats WHERE campaign_id = $1`,
        ['camp_alpha_1']
      )).rows;
      const occSet = new Set(occRows.map((r) => `${r.x},${r.y}`));
      let buildHex = null;
      for (let y = 2; y < Number(worldRow.height) - 2 && !buildHex; y++) {
        for (let x = 2; x < Number(worldRow.width) - 2 && !buildHex; x++) {
          if (occSet.has(`${x},${y}`)) continue;
          const tId = worldRow.terrain_grid[y][x];
          if (tId === 0 || tId === 1) buildHex = { x, y }; // Grasslands or River Vale (buildable)
        }
      }
      expect(buildHex).toBeTruthy();

      const bobPlayerRow = (await pool.query(
        `SELECT cp.player_id FROM campaign_players cp JOIN "user" u ON u.id = cp.account_id
         WHERE cp.campaign_id = $1 AND u.email = $2`,
        ['camp_alpha_1', SEED_FIXTURE_ACCOUNTS.accountB.email]
      )).rows[0];
      await pool.query(
        `INSERT INTO world_units (
           campaign_id, unit_id, owner_player_id, origin_city_id, unit_type, is_expansion_unit,
           name, short_name, x, y, hp, max_hp, vision_radius, speed_multiplier, status, alive
         ) VALUES ($1, 'unit_e2e_exp_bob', $2, 'city_b1', 'settler', TRUE, 'E2E Expansion Settler', 'Settler', $3, $4, 100, 100, 4, 0.5, 'idle', TRUE)`,
        ['camp_alpha_1', bobPlayerRow.player_id, buildHex.x, buildHex.y]
      );

      // Refresh and switch to Overworld view via normal World button
      await page.locator('button:has-text("Refresh")').click();
      await page.click('#wgCityMapDock button:has-text("World")');
      await expect(page.locator('#wgOverworldCanvas')).toBeVisible({ timeout: 10000 });

      // Click Found City button in Overworld unit panel
      const foundBtn = page.locator('button[data-action="found-city"]');
      await expect(foundBtn).toBeVisible({ timeout: 10000 });
      await expect(foundBtn).toBeEnabled();
      await foundBtn.click();

      // Verify Cancel Establishment button appears and works cleanly
      const cancelEstBtn = page.locator('button[onclick*="handleCancelCityEstablishment"]');
      await expect(cancelEstBtn).toBeVisible({ timeout: 10000 });
      await cancelEstBtn.click();
      await expect(cancelEstBtn).toBeHidden({ timeout: 10000 });
      await expect(page.locator('#wgTitleScreenOverlay')).toBeHidden();
    } finally {
      await ctx.close();
    }
  });
});
