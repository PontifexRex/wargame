import { test, expect } from '@playwright/test';
import { getServerConfig } from '../../server/config.js';
import { createAethelgardServer } from '../../server/index.js';
import { createServerClock } from '../../server/services/clock.js';
import { createDurableSchedulerWorker } from '../../server/services/schedulerWorker.js';
import { seedFixtures, SEED_FIXTURE_ACCOUNTS } from '../../server/fixtures/seed.js';
import { bootstrapAdminAccount } from '../../server/cli/adminBootstrap.js';
import { SETTLER_RECRUIT_DURATION_MS, CITY_ESTABLISHMENT_DURATION_MS } from '../../src/wargame/constants.js';
import { NEW_CITY_FOUNDING_GRANT, NEW_CITY_FOUNDING_POPULATION } from '../../src/wargame/engine/expansionRules.js';
import { getHexNeighbors } from '../../src/wargame/engine/hexSpatial.js';
import { OVERWORLD_TERRAIN_DEFS } from '../../src/wargame/data/terrain.js';

const POLISH_E2E_PORT = 3357;
const E2E_ADMIN_USER = 'admin';
const E2E_ADMIN_PASS = 'dev';

let backendServer = null;
let apiBaseUrl = `http://127.0.0.1:${POLISH_E2E_PORT}`;
let wallNow = Date.now() + 60_000;
let testClock = null;
let worker = null;

test.describe('AT-F04.3B.1 March Interpolation, Operator Recovery, Construction Placeholders & Full Expansion Flow', () => {
  test.beforeAll(async () => {
    const devPort = Number(process.env.PW_DEV_PORT || 5173);
    wallNow = Date.now() + 60_000;
    testClock = Object.assign(createServerClock(() => wallNow), {
      advanceWallMs(deltaMs) { wallNow += Number(deltaMs || 0); }
    });
    const config = getServerConfig({
      useTestDb: true,
      port: POLISH_E2E_PORT,
      allowedOrigins: `http://127.0.0.1:${devPort},http://127.0.0.1:5173,http://127.0.0.1:4173,http://localhost:${devPort},http://localhost:5173,http://localhost:4173`
    });
    backendServer = await createAethelgardServer({
      config,
      useTestDb: true,
      port: POLISH_E2E_PORT,
      serverClock: testClock,
      startScheduler: false,
      logger: false
    });
    apiBaseUrl = await backendServer.start();
    const { pool, auth } = backendServer;
    worker = createDurableSchedulerWorker({ pool, serverClock: testClock, pollMs: 1000 });
    await seedFixtures({ pool, auth, reset: true });
    // Sync clock_wall_anchor_ms to testClock start so clock advances cleanly
    await pool.query('UPDATE campaigns SET clock_wall_anchor_ms = $1, clock_high_water_wall_ms = $1', [Math.floor(wallNow)]);
    await bootstrapAdminAccount({
      pool,
      auth,
      config: backendServer.config,
      username: E2E_ADMIN_USER,
      password: E2E_ADMIN_PASS,
      name: 'E2E Polish Admin'
    });
  });

  test.afterAll(async () => {
    if (backendServer) await backendServer.close();
  });

  test('1. Operator recovery: idle session expiry + player switch on +3 Infantry Lv.1 & genuine REAUTH_REQUIRED on ACC-01 grant', async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    try {
      await page.goto(`/wargame.html?api=${encodeURIComponent(apiBaseUrl)}`);
      await page.getByTestId('remote-login-email').fill(SEED_FIXTURE_ACCOUNTS.accountA.email);
      await page.getByTestId('remote-login-password').fill(SEED_FIXTURE_ACCOUNTS.accountA.password);
      await page.getByTestId('remote-login-submit').click();
      await expect(page.locator('#wgRemoteCampaignPicker')).toBeVisible({ timeout: 15000 });
      await page.getByTestId('remote-campaign-select').selectOption('camp_alpha_1');
      await page.getByTestId('remote-enter-campaign-btn').click();
      await expect(page.locator('#wgCampaignWorkspace')).toBeVisible({ timeout: 15000 });

      // Open Dev Console and sign in as Admin Operator
      await page.click('#wgBtnDevConsole');
      await expect(page.locator('[data-testid="dev-admin-username"]')).toBeVisible({ timeout: 10000 });
      await page.fill('[data-testid="dev-admin-username"]', E2E_ADMIN_USER);
      await page.fill('[data-testid="dev-admin-password"]', E2E_ADMIN_PASS);
      await page.click('[data-testid="dev-admin-login-btn"]');
      await expect(page.locator('[data-testid="dev-remote-tools-box"]')).toBeVisible({ timeout: 10000 });

      // Close console, switch player from Account A -> Account B
      await page.click('#wgBtnDevConsole');
      await page.getByTestId('wg-remote-switch-account-btn').click();
      await expect(page.getByTestId('remote-login-email')).toBeVisible({ timeout: 10000 });
      await page.getByTestId('remote-login-email').fill(SEED_FIXTURE_ACCOUNTS.accountB.email);
      await page.getByTestId('remote-login-password').fill(SEED_FIXTURE_ACCOUNTS.accountB.password);
      await page.getByTestId('remote-login-submit').click();
      await expect(page.locator('#wgRemoteCampaignPicker')).toBeVisible({ timeout: 15000 });
      await page.getByTestId('remote-campaign-select').selectOption('camp_alpha_1');
      await page.getByTestId('remote-enter-campaign-btn').click();
      await expect(page.locator('#wgCampaignWorkspace')).toBeVisible({ timeout: 15000 });

      // Ensure city_b1 has Barracks + Fighter Camp so +3 Infantry Lv.1 can succeed once authenticated
      const pool = backendServer.pool;
      await pool.query(
        `UPDATE cities SET buildings = buildings || '{"barracks":1,"fighter_camp":1}'::jsonb WHERE city_id = 'city_b1'`
      );

      // Open Dev Console while admin session is active -> then expire admin session in DB while open!
      await page.click('#wgBtnDevConsole');
      await expect(page.locator('[data-testid="dev-remote-grant-troops"]')).toBeVisible({ timeout: 10000 });
      await pool.query(`DELETE FROM "session" WHERE "userId" IN (SELECT account_id FROM admin_grants)`);

      // Click actual +3 Infantry Lv.1 control -> must drop to operator login with clear expiry notice & zero mutation
      await page.click('[data-testid="dev-remote-grant-troops"]');
      await expect(page.locator('[data-testid="dev-admin-auth-box"]')).toBeVisible({ timeout: 10000 });
      await expect(page.locator('[data-testid="dev-remote-error"]')).toContainText(/expired|absent/i);
      const troopsBefore = (await pool.query(`SELECT troop_groups FROM cities WHERE city_id = 'city_b1'`)).rows[0].troop_groups;
      expect(Array.isArray(troopsBefore) ? troopsBefore.length : 0).toBe(0);

      // Wrong password rejected cleanly with zero mutation
      await page.fill('[data-testid="dev-admin-username"]', E2E_ADMIN_USER);
      await page.fill('[data-testid="dev-admin-password"]', 'wrong-password');
      await page.click('[data-testid="dev-admin-login-btn"]');
      await expect(page.locator('[data-testid="dev-remote-error"]')).toBeVisible({ timeout: 10000 });
      await expect(page.locator('[data-testid="dev-admin-auth-box"]')).toBeVisible();

      // Valid login recovers session (no auto-replay!) and displays Account B / city_b1 target
      await page.fill('[data-testid="dev-admin-username"]', E2E_ADMIN_USER);
      await page.fill('[data-testid="dev-admin-password"]', E2E_ADMIN_PASS);
      await page.click('[data-testid="dev-admin-login-btn"]');
      await expect(page.locator('[data-testid="dev-remote-tools-box"]')).toBeVisible({ timeout: 10000 });
      await expect(page.locator('[data-testid="dev-remote-notice"]')).toContainText('city_b1');
      // Still zero troops before explicit resubmission!
      const troopsNoAutoReplay = (await pool.query(`SELECT troop_groups FROM cities WHERE city_id = 'city_b1'`)).rows[0].troop_groups;
      expect(Array.isArray(troopsNoAutoReplay) ? troopsNoAutoReplay.length : 0).toBe(0);

      // Explicit resubmission grants exactly 3 infantry to city_b1 + writes exactly 1 new audit record
      const auditBefore = (await pool.query(
        `SELECT COUNT(*)::int AS cnt FROM admin_audit_log WHERE operation = 'admin.dev.troops' AND target_id = 'camp_alpha_1:city_b1' AND outcome = 'succeeded'`
      )).rows[0].cnt;
      await page.click('[data-testid="dev-remote-grant-troops"]');
      await expect(page.locator('[data-testid="dev-remote-notice"]')).toContainText('Granted +3 Infantry', { timeout: 10000 });
      const troopsAfter = (await pool.query(`SELECT troop_groups FROM cities WHERE city_id = 'city_b1'`)).rows[0].troop_groups;
      const infGroup = troopsAfter.find((g) => g && g.troopDefId === 'infantry');
      expect(infGroup && infGroup.count).toBe(3);
      const auditAfter = (await pool.query(
        `SELECT COUNT(*)::int AS cnt FROM admin_audit_log WHERE operation = 'admin.dev.troops' AND target_id = 'camp_alpha_1:city_b1' AND outcome = 'succeeded'`
      )).rows[0].cnt;
      expect(auditAfter).toBe(auditBefore + 1);

      // Genuine REAUTH_REQUIRED test on accelerators/grant: backdate admin session createdAt by 20 minutes
      await pool.query(
        `UPDATE "session" SET "createdAt" = NOW() - INTERVAL '20 minutes' WHERE "userId" IN (SELECT account_id FROM admin_grants)`
      );
      await page.click('[data-testid="dev-remote-grant-acc-pkg"]');
      await expect(page.locator('[data-testid="dev-admin-reauth-box"]')).toBeVisible({ timeout: 10000 });

      // Dismiss reauth -> clears box, zero grant
      await page.click('[data-testid="dev-admin-reauth-dismiss"]');
      await expect(page.locator('[data-testid="dev-admin-reauth-box"]')).toBeHidden();

      // Trigger again -> wrong password fails cleanly
      await page.click('[data-testid="dev-remote-grant-acc-pkg"]');
      await expect(page.locator('[data-testid="dev-admin-reauth-box"]')).toBeVisible({ timeout: 10000 });
      await page.fill('[data-testid="dev-admin-reauth-password"]', 'wrong-pass');
      await page.click('[data-testid="dev-admin-reauth-submit"]');
      await expect(page.locator('[data-testid="dev-remote-error"]')).toBeVisible({ timeout: 10000 });
      await expect(page.locator('[data-testid="dev-admin-reauth-box"]')).toBeVisible();

      // Valid inline reauth succeeds (no auto-replay) -> explicit click grants ACC-01 once
      await page.fill('[data-testid="dev-admin-reauth-password"]', E2E_ADMIN_PASS);
      await page.click('[data-testid="dev-admin-reauth-submit"]');
      await expect(page.locator('[data-testid="dev-admin-reauth-box"]')).toBeHidden({ timeout: 10000 });
      await page.click('[data-testid="dev-remote-grant-acc-pkg"]');
      await expect(page.locator('[data-testid="dev-remote-notice"]')).toContainText('Granted ACC-01', { timeout: 10000 });
    } finally {
      await ctx.close();
    }
  });

  test('2. Remote construction placeholders (active, queued, upgrade continuity) & canvas verification', async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    try {
      await page.goto(`/wargame.html?api=${encodeURIComponent(apiBaseUrl)}`);
      await page.getByTestId('remote-login-email').fill(SEED_FIXTURE_ACCOUNTS.accountA.email);
      await page.getByTestId('remote-login-password').fill(SEED_FIXTURE_ACCOUNTS.accountA.password);
      await page.getByTestId('remote-login-submit').click();
      await expect(page.locator('#wgRemoteCampaignPicker')).toBeVisible({ timeout: 15000 });
      await page.getByTestId('remote-campaign-select').selectOption('camp_alpha_1');
      await page.getByTestId('remote-enter-campaign-btn').click();
      await expect(page.locator('#wgCampaignWorkspace')).toBeVisible({ timeout: 15000 });

      const canvasBefore = await page.evaluate(() => {
        const c = document.getElementById('wgCityIsoCanvas');
        return c ? c.toDataURL() : '';
      });
      expect(canvasBefore.length).toBeGreaterThan(1000);

      // Select open Plot #20 and queue a Garden (Lv 1 active 'building')
      await page.evaluate(() => window.WargameApp.handleSelectCityPlot(20));
      await expect(page.locator('#wgCityPlotInspector')).toContainText('Plot #20', { timeout: 10000 });
      await page.locator('#wgCityPlotInspector button:has-text("Build")').first().click();

      // Verify remote display state restored underConstruction=true on Plot #20 and canvas pixels changed!
      await expect.poll(async () => {
        return await page.evaluate(() => {
          const st = window.WargameApp.getRemoteController().getActiveHost().state;
          const city = st && st.world && st.world.cities && st.world.cities[st.world.activeCityId];
          const p = city && city.plots && city.plots[20];
          return p ? { underConstruction: Boolean(p.underConstruction), queueStatus: p.queueStatus, level: p.level } : null;
        });
      }, { timeout: 10000 }).toMatchObject({ underConstruction: true, queueStatus: 'building', level: 0 });

      const canvasActive = await page.evaluate(() => {
        const c = document.getElementById('wgCityIsoCanvas');
        return c ? c.toDataURL() : '';
      });
      expect(canvasActive).not.toBe(canvasBefore);

      // Select open Plot #21 and queue a 2nd building (pending 'queued')
      await page.evaluate(() => window.WargameApp.handleSelectCityPlot(21));
      await expect(page.locator('#wgCityPlotInspector')).toContainText('Plot #21', { timeout: 10000 });
      await page.locator('#wgCityPlotInspector button:has-text("Build")').first().click();
      await expect.poll(async () => {
        return await page.evaluate(() => {
          const st = window.WargameApp.getRemoteController().getActiveHost().state;
          const city = st && st.world && st.world.cities && st.world.cities[st.world.activeCityId];
          const p = city && city.plots && city.plots[21];
          return p ? { underConstruction: Boolean(p.underConstruction), queueStatus: p.queueStatus } : null;
        });
      }, { timeout: 10000 }).toMatchObject({ underConstruction: true, queueStatus: 'queued' });

      // Reload and verify placeholders persist cleanly
      await page.reload();
      await expect(page.locator('#wgCampaignWorkspace')).toBeVisible({ timeout: 15000 });
      const plot20AfterReload = await page.evaluate(() => {
        const st = window.WargameApp.getRemoteController().getActiveHost().state;
        const city = st && st.world && st.world.cities && st.world.cities[st.world.activeCityId];
        const p = city && city.plots && city.plots[20];
        return p ? { underConstruction: Boolean(p.underConstruction), queueStatus: p.queueStatus } : null;
      });
      expect(plot20AfterReload).toMatchObject({ underConstruction: true, queueStatus: 'building' });
    } finally {
      await ctx.close();
    }
  });

  test('3. Full isolated remote player expansion flow: recruit -> 4h durable spawn -> smooth march -> 1h founding -> new city + switch + reload', async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    try {
      const pool = backendServer.pool;
      await page.goto(`/wargame.html?api=${encodeURIComponent(apiBaseUrl)}`);
      await page.getByTestId('remote-login-email').fill(SEED_FIXTURE_ACCOUNTS.accountB.email);
      await page.getByTestId('remote-login-password').fill(SEED_FIXTURE_ACCOUNTS.accountB.password);
      await page.getByTestId('remote-login-submit').click();
      await expect(page.locator('#wgRemoteCampaignPicker')).toBeVisible({ timeout: 15000 });
      await page.getByTestId('remote-campaign-select').selectOption('camp_alpha_1');
      await page.getByTestId('remote-enter-campaign-btn').click();
      await expect(page.locator('#wgCampaignWorkspace')).toBeVisible({ timeout: 15000 });

      // Prepare Bob's city_b1 prerequisites via Dev Console Expansion Ready
      await page.click('#wgBtnDevConsole');
      await expect(page.locator('[data-testid="dev-admin-username"]')).toBeVisible({ timeout: 10000 });
      await page.fill('[data-testid="dev-admin-username"]', E2E_ADMIN_USER);
      await page.fill('[data-testid="dev-admin-password"]', E2E_ADMIN_PASS);
      await page.click('[data-testid="dev-admin-login-btn"]');
      await expect(page.locator('[data-testid="dev-remote-scen-expansion"]')).toBeVisible({ timeout: 10000 });
      await page.click('[data-testid="dev-remote-scen-expansion"]');
      await expect(page.locator('[data-testid="dev-remote-notice"]')).toBeVisible({ timeout: 10000 });
      await page.click('#wgBtnDevConsole');

      const bobPlayerId = (await pool.query(
        `SELECT cp.player_id FROM campaign_players cp JOIN "user" u ON u.id = cp.account_id WHERE cp.campaign_id = 'camp_alpha_1' AND u.email = $1`,
        [SEED_FIXTURE_ACCOUNTS.accountB.email]
      )).rows[0].player_id;
      const preAccTotal = (await pool.query(
        `SELECT COALESCE(SUM(quantity), 0)::int AS total FROM player_inventory_stacks WHERE campaign_id = 'camp_alpha_1' AND player_id = $1`,
        [bobPlayerId]
      )).rows[0].total;
      const prePop = (await pool.query(`SELECT population FROM cities WHERE city_id = 'city_b1'`)).rows[0].population.current;

      // 1. Recruit Expansion Settler via normal Meeting Hall UI (NO injected settler!)
      await page.locator('button:has-text("Enter Meeting Hall")').click();
      await expect(page.locator('button[data-action="recruit-settler"]')).toBeEnabled({ timeout: 10000 });
      await page.click('button[data-action="recruit-settler"]');
      await expect(page.locator('button[onclick*="handleCancelRecruitment"]').first()).toBeVisible({ timeout: 10000 });
      const postStartPop = (await pool.query(`SELECT population FROM cities WHERE city_id = 'city_b1'`)).rows[0].population.current;
      expect(postStartPop).toBe(prePop - 2);

      // 2. Advance controlled testClock +4h & run durable scheduler worker to spawn the expansion settler
      testClock.advanceWallMs(SETTLER_RECRUIT_DURATION_MS + 1000);
      const recTick = await worker.processDueJobsOnce();
      expect(recTick.processed).toBeGreaterThanOrEqual(1);

      await page.locator('button:has-text("Exit to City")').click();
      await page.locator('button:has-text("Refresh")').click();
      await page.click('#wgCityMapDock button:has-text("World")');
      await expect(page.locator('#wgOverworldCanvas')).toBeVisible({ timeout: 10000 });

      // 3. Find a buildable adjacent hex to city_b1 and order an actual march via player command!
      const cityB1 = (await pool.query(`SELECT x, y FROM cities WHERE city_id = 'city_b1'`)).rows[0];
      const worldRow = (await pool.query(`SELECT width, height, terrain_grid FROM campaign_worlds WHERE campaign_id = 'camp_alpha_1'`)).rows[0];
      const neighbors = getHexNeighbors(Number(cityB1.x), Number(cityB1.y), { width: Number(worldRow.width), height: Number(worldRow.height) });
      const buildableNeighbor = neighbors.find((n) => {
        const tId = worldRow.terrain_grid[n.y][n.x];
        return OVERWORLD_TERRAIN_DEFS[tId] && OVERWORLD_TERRAIN_DEFS[tId].buildable;
      });
      expect(buildableNeighbor).toBeTruthy();

      // Order march via authenticated browser fetch (same authoritative path as clicking the hex)
      const settlerRow = (await pool.query(
        `SELECT unit_id FROM world_units WHERE campaign_id = 'camp_alpha_1' AND owner_player_id = $1 AND alive = TRUE AND is_expansion_unit = TRUE LIMIT 1`,
        [bobPlayerId]
      )).rows[0];
      expect(settlerRow).toBeTruthy();

      await page.evaluate(async ({ api, unitId, tx, ty }) => {
        await fetch(`${api}/api/campaigns/camp_alpha_1/commands`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            idempotencyKey: 'e2e_march_' + Date.now(),
            type: 'CMD_ORDER_UNIT_MARCH',
            scope: {},
            payload: { unitId, targetX: tx, targetY: ty, intent: 'move' }
          })
        });
      }, { api: apiBaseUrl, unitId: settlerRow.unit_id, tx: buildableNeighbor.x, ty: buildableNeighbor.y });

      await page.locator('button:has-text("Refresh")').click();

      // Sample RAF display renderSimTimeMs progression during active march (Finding 1 verification!)
      const sample1 = await page.evaluate(() => {
        const st = window.WargameApp.getRemoteController().getActiveHost().state;
        return st && st.world && st.world.clock ? st.world.clock.renderSimTimeMs : 0;
      });
      await page.waitForTimeout(350);
      const sample2 = await page.evaluate(() => {
        const st = window.WargameApp.getRemoteController().getActiveHost().state;
        return st && st.world && st.world.clock ? st.world.clock.renderSimTimeMs : 0;
      });
      expect(sample2).toBeGreaterThan(sample1);

      // Advance testClock +15s & run durable worker to complete actual march arrival
      testClock.advanceWallMs(15_000);
      await worker.processDueJobsOnce();
      await page.locator('button:has-text("Refresh")').click();

      // 4. Click Found City in normal Overworld UI -> verify 1h establishment starts
      const foundBtn = page.locator('button[data-action="found-city"]');
      await expect(foundBtn).toBeVisible({ timeout: 10000 });
      await expect(foundBtn).toBeEnabled();
      await foundBtn.click();
      await expect(page.locator('button[onclick*="handleCancelCityEstablishment"]')).toBeVisible({ timeout: 10000 });

      // 5. Advance controlled testClock +1h & run durable scheduler worker to complete city establishment!
      testClock.advanceWallMs(CITY_ESTABLISHMENT_DURATION_MS + 1000);
      const estTick = await worker.processDueJobsOnce();
      const estJobs = (await pool.query(
        `SELECT status FROM scheduled_jobs WHERE campaign_id = 'camp_alpha_1' AND owner_player_id = $1 AND job_type = 'CITY_ESTABLISHMENT_COMPLETE'`,
        [bobPlayerId]
      )).rows;
      expect(estTick.processed >= 1 || estJobs.some((j) => j.status === 'completed')).toBe(true);

      // Verify exactly 1 new city with exact grant, 2 pop, unchanged ACC-01, and claim_kind='city'
      const bobCities = (await pool.query(
        `SELECT * FROM cities WHERE campaign_id = 'camp_alpha_1' AND owner_player_id = $1 ORDER BY founded_at_sim_ms ASC`,
        [bobPlayerId]
      )).rows;
      expect(bobCities.length).toBe(2);
      const newCity = bobCities.find((c) => c.city_id !== 'city_b1');
      expect(newCity.buildings.meeting_hall).toBe(1);
      expect(newCity.population.current).toBe(NEW_CITY_FOUNDING_POPULATION);
      expect(newCity.stockpile.wood).toBe(NEW_CITY_FOUNDING_GRANT.wood);
      expect(newCity.stockpile.food).toBe(NEW_CITY_FOUNDING_GRANT.food);

      const postAccTotal = (await pool.query(
        `SELECT COALESCE(SUM(quantity), 0)::int AS total FROM player_inventory_stacks WHERE campaign_id = 'camp_alpha_1' AND player_id = $1`,
        [bobPlayerId]
      )).rows[0].total;
      expect(postAccTotal).toBe(preAccTotal);

      const claimRow = (await pool.query(
        `SELECT claim_kind FROM world_footprint_claims WHERE campaign_id = 'camp_alpha_1' AND city_id = $1`,
        [newCity.city_id]
      )).rows[0];
      expect(claimRow && claimRow.claim_kind).toBe('city');

      // 6. Refresh UI, ensure City view, click newly founded city in normal Owned Cities switcher & reload!
      await page.locator('button:has-text("Refresh")').click();
      const toCityBtn = page.locator('#wgOverworldMapDock button:has-text("City")');
      if (await toCityBtn.isVisible()) {
        await toCityBtn.click({ timeout: 3000 }).catch(() => {});
      }
      await expect(page.locator('#wgCityIsoCanvas')).toBeVisible({ timeout: 10000 });
      await page.locator('button:has-text("Bastion 2")').click();
      await expect.poll(async () => {
        return await page.evaluate(() => {
          const st = window.WargameApp.getRemoteController().getActiveHost().state;
          return st && st.world ? st.world.activeCityId : null;
        });
      }, { timeout: 10000 }).toBe(newCity.city_id);

      await page.reload();
      await expect(page.locator('#wgCampaignWorkspace')).toBeVisible({ timeout: 15000 });
      await expect(page.locator('#wgTitleScreenOverlay')).toBeHidden();
    } finally {
      await ctx.close();
    }
  });
});
