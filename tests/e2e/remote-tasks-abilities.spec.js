import { test, expect } from '@playwright/test';
import { getServerConfig } from '../../server/config.js';
import { createAethelgardServer } from '../../server/index.js';
import { createServerClock } from '../../server/services/clock.js';
import { createDurableSchedulerWorker } from '../../server/services/schedulerWorker.js';
import { seedFixtures, SEED_FIXTURE_ACCOUNTS, SEED_CAMPAIGNS } from '../../server/fixtures/seed.js';
import { COMMAND_TYPES, BASE_HERO_RECRUIT_DURATION_MS } from '../../src/wargame/constants.js';
import { OW_TERRAIN_FOREST } from '../../src/wargame/data/terrain.js';
import { loginRemotePlayer } from './helpers/remoteAuth.js';

const TASKS_E2E_PORT = 3361;

let backendServer = null;
let apiBaseUrl = `http://127.0.0.1:${TASKS_E2E_PORT}`;
let wallNow = Date.now() + 60_000;
let testClock = null;
let worker = null;

test.describe('AT-F04.5B Authoritative Guided Tasks & Strategic Abilities Browser E2E', () => {
  test.beforeAll(async () => {
    const devPort = Number(process.env.PW_DEV_PORT || 5173);
    wallNow = Date.now() + 60_000;
    testClock = Object.assign(createServerClock(() => wallNow), {
      advanceWallMs(deltaMs) { wallNow += Number(deltaMs || 0); }
    });
    const config = getServerConfig({
      useTestDb: true,
      port: TASKS_E2E_PORT,
      allowedOrigins: `http://127.0.0.1:${devPort},http://127.0.0.1:5173,http://127.0.0.1:4173,http://localhost:${devPort},http://localhost:5173,http://localhost:4173`
    });
    backendServer = await createAethelgardServer({
      config,
      useTestDb: true,
      port: TASKS_E2E_PORT,
      serverClock: testClock,
      startScheduler: false,
      logger: false
    });
    apiBaseUrl = await backendServer.start();
    const { pool, auth } = backendServer;
    worker = createDurableSchedulerWorker({ pool, serverClock: testClock, pollMs: 1000 });
    await seedFixtures({ pool, auth, reset: true });
    await pool.query('UPDATE campaigns SET clock_wall_anchor_ms = $1, clock_high_water_wall_ms = $1', [Math.floor(wallNow)]);
  });

  test.afterAll(async () => {
    if (backendServer) await backendServer.close();
  });

  test('Visible UI: Guided Task recipient preview & claim + Overworld Scout Forage/Tracking + reload persistence', async ({ page }) => {
    const { pool } = backendServer;
    const campId = SEED_CAMPAIGNS.alpha;
    const alice = SEED_FIXTURE_ACCOUNTS.accountA;

    const consoleErrors = [];
    page.on('pageerror', (err) => consoleErrors.push(err.message));

    await loginRemotePlayer(page, apiBaseUrl, alice, campId);

    // Fixture setup only: give City A1 Rangers Lodge + Guild Hall + low stockpile so rewards don't cap out,
    // and recruit a Scout hero (innate Forage & Tracking, no early training-gated unlocks!)
    const playerARow = (await pool.query(
      `SELECT cp.player_id FROM campaign_players cp JOIN "user" u ON u.id = cp.account_id WHERE cp.campaign_id = $1 AND u.email = $2 LIMIT 1`,
      [campId, alice.email]
    )).rows[0];
    const playerAId = playerARow.player_id;
    const primaryCity = (await pool.query(
      `SELECT city_id, name, x, y FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC LIMIT 1`,
      [campId, playerAId]
    )).rows[0];

    await pool.query(
      `UPDATE cities
       SET buildings = buildings || '{"meeting_hall":2,"hut":1,"rangers_lodge":1,"guild_hall":1,"garrison":2}'::jsonb,
           stockpile = '{"wood":80,"stone":80,"food":80,"gold":120,"water":80,"ore":10,"ingots":10}'::jsonb
       WHERE campaign_id = $1 AND city_id = $2`,
      [campId, primaryCity.city_id]
    );

    // Ensure campaign_worlds is initialized before modifying terrain fixture
    const pageOrigin = new URL(page.url()).origin;
    const initOwRes = await page.request.get(`${apiBaseUrl}/api/campaigns/${campId}/overworld`, {
      headers: { origin: pageOrigin }
    });
    expect(initOwRes.status()).toBe(200);

    // Ensure city hex is Forest so the Scout hero party spawned at city gates can immediately Forage!
    const worldRow = (await pool.query('SELECT terrain_grid FROM campaign_worlds WHERE campaign_id = $1', [campId])).rows[0];
    const grid = worldRow.terrain_grid.map((r) => r.slice());
    grid[Number(primaryCity.y)][Number(primaryCity.x)] = OW_TERRAIN_FOREST;
    await pool.query('UPDATE campaign_worlds SET terrain_grid = $2::jsonb WHERE campaign_id = $1', [campId, JSON.stringify(grid)]);

    // Recruit Scout via authenticated API fixture setup so a real hero_party exists on Overworld
    const recruitRes = await page.request.post(`${apiBaseUrl}/api/campaigns/${campId}/commands`, {
      headers: { 'content-type': 'application/json', origin: pageOrigin },
      data: {
        idempotencyKey: 'e2e_rec_scout_' + Date.now(),
        type: COMMAND_TYPES.RECRUIT_HERO,
        scope: { cityId: primaryCity.city_id },
        payload: { classId: 'scout', heroName: 'E2E Pathfinder' }
      }
    });
    expect(recruitRes.status()).toBe(200);
    testClock.advanceWallMs(BASE_HERO_RECRUIT_DURATION_MS + 3000);
    await worker.processDueJobsOnce();

    // Reload browser so visible UI reflects freshly evaluated Guided Tasks & Scout hero party
    await page.reload();
    await expect(page.locator('#wgGuidedTasksList')).toBeVisible({ timeout: 15000 });

    // 1. Verify visible Guided Task shows explicit reward recipient BEFORE claim
    const recipientEl = page.locator('[data-task-recipient="task_found_first_city"]');
    await expect(recipientEl).toBeVisible({ timeout: 10000 });
    await expect(recipientEl).toContainText(primaryCity.name);

    const stockBeforeClaim = (await pool.query('SELECT stockpile FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, primaryCity.city_id])).rows[0].stockpile;

    // 2. Click visible Claim Reward button for task_found_first_city (+60 wood, +60 stone, +50 gold)
    const claimBtn = page.locator('#wgGuidedTasksList button[data-action="claim-task"][data-task-id="task_found_first_city"]');
    await expect(claimBtn).toBeVisible({ timeout: 10000 });
    await claimBtn.click();

    // Claimed task disappears from active tasks list
    await expect(claimBtn).toHaveCount(0, { timeout: 10000 });
    const stockAfterClaim = (await pool.query('SELECT stockpile FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, primaryCity.city_id])).rows[0].stockpile;
    expect(Number(stockAfterClaim.gold)).toBeGreaterThanOrEqual(Number(stockBeforeClaim.gold) + 50);

    // 3. Switch to Overworld view via visible navigation button
    const owBtn = page.getByRole('button', { name: '🗺️ World', exact: true });
    await expect(owBtn).toBeVisible({ timeout: 10000 });
    await owBtn.click();

    // Select the Scout Hero Party unit if another unit (like settler) is currently selected
    const scoutUnitChip = page.locator('button:has-text("E2E Pathfinder")').first();
    if (await scoutUnitChip.isVisible({ timeout: 3000 }).catch(() => false)) {
      await scoutUnitChip.click();
    }

    // 4. Verify visible Overworld Strategic Ability buttons for innate Scout abilities (Forage & Tracking)
    const forageBtn = page.locator('button[data-ability-id="forage"]').first();
    await expect(forageBtn).toBeVisible({ timeout: 10000 });
    await expect(forageBtn).toBeEnabled();

    const foodBeforeForage = Number((await pool.query('SELECT stockpile FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, primaryCity.city_id])).rows[0].stockpile.food);

    // Click visible Forage button
    await forageBtn.click();
    await expect(forageBtn).toBeDisabled({ timeout: 10000 });
    await expect(forageBtn).toContainText('CD');

    const foodAfterForage = Number((await pool.query('SELECT stockpile FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, primaryCity.city_id])).rows[0].stockpile.food);
    expect(foodAfterForage).toBeGreaterThanOrEqual(foodBeforeForage + 18);

    // Click visible Tracking button
    const trackingBtn = page.locator('button[data-ability-id="tracking"]').first();
    await expect(trackingBtn).toBeVisible({ timeout: 10000 });
    await expect(trackingBtn).toBeEnabled();
    await trackingBtn.click();
    await expect(trackingBtn).toBeDisabled({ timeout: 10000 });
    await expect(trackingBtn).toContainText('CD');

    // 5. Reload browser and verify BOTH claimed task and server-authoritative cooldowns persist!
    await page.reload();
    await expect(page.locator('#wgGuidedTasksList')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('#wgGuidedTasksList button[data-action="claim-task"][data-task-id="task_found_first_city"]')).toHaveCount(0);

    const owBtn2 = page.getByRole('button', { name: '🗺️ World', exact: true });
    await owBtn2.click();
    const scoutUnitChip2 = page.locator('button:has-text("E2E Pathfinder")').first();
    if (await scoutUnitChip2.isVisible({ timeout: 3000 }).catch(() => false)) {
      await scoutUnitChip2.click();
    }
    const forageBtnAfterReload = page.locator('button[data-ability-id="forage"]').first();
    await expect(forageBtnAfterReload).toBeVisible({ timeout: 10000 });
    await expect(forageBtnAfterReload).toBeDisabled();

    expect(consoleErrors).toEqual([]);
  });
});
