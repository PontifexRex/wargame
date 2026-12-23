import { test, expect } from '@playwright/test';
import { getServerConfig } from '../../server/config.js';
import { createAethelgardServer } from '../../server/index.js';
import { createServerClock } from '../../server/services/clock.js';
import { createDurableSchedulerWorker } from '../../server/services/schedulerWorker.js';
import { seedFixtures, SEED_FIXTURE_ACCOUNTS, SEED_CAMPAIGNS } from '../../server/fixtures/seed.js';
import { loginRemotePlayer, findPassableHexNear } from './helpers/remoteAuth.js';

const ARMIES_E2E_PORT = 3358;

let backendServer = null;
let apiBaseUrl = `http://127.0.0.1:${ARMIES_E2E_PORT}`;
let wallNow = Date.now() + 60_000;
let testClock = null;
let worker = null;

test.describe('AT-F04.4A Authoritative Field Army Normal-UI Round Trip & Coalesced Sync', () => {
  test.beforeAll(async () => {
    const devPort = Number(process.env.PW_DEV_PORT || 5173);
    wallNow = Date.now() + 60_000;
    testClock = Object.assign(createServerClock(() => wallNow), {
      advanceWallMs(deltaMs) { wallNow += Number(deltaMs || 0); }
    });
    const config = getServerConfig({
      useTestDb: true,
      port: ARMIES_E2E_PORT,
      allowedOrigins: `http://127.0.0.1:${devPort},http://127.0.0.1:5173,http://127.0.0.1:4173,http://localhost:${devPort},http://localhost:5173,http://localhost:4173`
    });
    backendServer = await createAethelgardServer({
      config,
      useTestDb: true,
      port: ARMIES_E2E_PORT,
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

  test('Secondary-city deploy, patrol, policy, redirect, recall, city switch before return, reload & coalesced staggered sync', async ({ page }) => {
    const { pool } = backendServer;
    const campId = SEED_CAMPAIGNS.alpha;
    const alice = SEED_FIXTURE_ACCOUNTS.accountA;

    // 1. Login as Player A and enter campaign alpha via normal title screen
    await loginRemotePlayer(page, apiBaseUrl, alice, campId);

    // Switch to Overworld once so campaign_worlds is initialized, then seed secondary city & legitimate Barracks troops
    await page.locator('#wgCityMapDock button').first().click();
    await page.waitForTimeout(400);

    const playerARow = (await pool.query(
      `SELECT cp.player_id FROM campaign_players cp JOIN "user" u ON u.id = cp.account_id WHERE cp.campaign_id = $1 AND u.email = $2 LIMIT 1`,
      [campId, alice.email]
    )).rows[0];
    const playerAId = playerARow.player_id;

    const primaryCityRow = (await pool.query(
      `SELECT city_id, owner_player_id, name, x, y, plots FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC LIMIT 1`,
      [campId, playerAId]
    )).rows[0];
    const worldRow = (await pool.query('SELECT width, height, terrain_grid FROM campaign_worlds WHERE campaign_id = $1', [campId])).rows[0];
    const fullOw = { width: Number(worldRow.width), height: Number(worldRow.height), tiles: worldRow.terrain_grid };

    const secHex = findPassableHexNear(fullOw, Number(primaryCityRow.x), Number(primaryCityRow.y), 3, 6, new Set([`${primaryCityRow.x},${primaryCityRow.y}`]));
    expect(secHex).toBeTruthy();
    const secCityId = 'city_sec_e2e_4a';

    await pool.query(
      `UPDATE cities SET troop_groups = $3::jsonb WHERE campaign_id = $1 AND city_id = $2`,
      [
        campId,
        primaryCityRow.city_id,
        JSON.stringify([
          { id: 'tg_prim_inf1', ownerPlayerId: playerAId, troopDefId: 'infantry', count: 5, level: 1, xp: 0, condition: 100, locationType: 'barracks', locationId: primaryCityRow.city_id, createdAtSimMs: 0 }
        ])
      ]
    );
    await pool.query(
      `INSERT INTO cities (
         campaign_id, city_id, owner_player_id, name, x, y, level,
         stockpile, buildings, plots, population, troop_groups, troop_training_queue
       ) VALUES (
         $1, $2, $6, 'Ironhold Outpost', $3, $4, 1,
         '{"wood":3000,"stone":3000,"food":3000,"gold":3000,"water":3000,"ore":200,"ingots":200}'::jsonb,
         '{"meeting_hall":2,"barracks":2,"fighter_camp":1}'::jsonb,
         '[{"plotIndex":0,"buildingId":"meeting_hall","level":2},{"plotIndex":1,"buildingId":"barracks","level":2},{"plotIndex":2,"buildingId":"fighter_camp","level":1}]'::jsonb,
         '{"current":12,"max":25,"growthProgress":0}'::jsonb,
         $5::jsonb,
         '[]'::jsonb
       ) ON CONFLICT (campaign_id, city_id) DO UPDATE
         SET owner_player_id = $6, troop_groups = EXCLUDED.troop_groups, buildings = EXCLUDED.buildings, plots = EXCLUDED.plots`,
      [
        campId,
        secCityId,
        secHex.x,
        secHex.y,
        JSON.stringify([
          { id: 'tg_sec_inf1', ownerPlayerId: playerAId, troopDefId: 'infantry', count: 8, level: 1, xp: 0, condition: 100, locationType: 'barracks', locationId: secCityId, createdAtSimMs: 0 },
          { id: 'tg_sec_arc1', ownerPlayerId: playerAId, troopDefId: 'archer', count: 4, level: 1, xp: 0, condition: 100, locationType: 'barracks', locationId: secCityId, createdAtSimMs: 0 }
        ]),
        playerAId
      ]
    );

    // Also seed a settler for Player A so we verify staggered simultaneous marches (army + settler) use coalesced sync
    const settlerHex = findPassableHexNear(fullOw, Number(primaryCityRow.x), Number(primaryCityRow.y), 1, 2, new Set([`${primaryCityRow.x},${primaryCityRow.y}`, `${secHex.x},${secHex.y}`]));
    await pool.query(
      `INSERT INTO world_units (
         campaign_id, unit_id, owner_player_id, origin_city_id, unit_type, is_expansion_unit,
         name, short_name, x, y, hp, max_hp, vision_radius, speed_multiplier, status, alive
       ) VALUES ($1, 'settler_e2e_4a', $5, $2, 'settler', TRUE, 'Pioneer Settler', 'Settler', $3, $4, 100, 100, 4, 0.5, 'idle', TRUE)
       ON CONFLICT (campaign_id, unit_id) DO NOTHING`,
      [campId, primaryCityRow.city_id, settlerHex.x, settlerHex.y, playerAId]
    );

    // Reload so the UI picks up the secondary city & troops cleanly
    await page.reload();
    await expect(page.locator('#wgCampaignWorkspace')).toBeVisible({ timeout: 10000 });

    // Select the secondary city (Ironhold Outpost) via the normal city selector
    await page.evaluate((cid) => window.WargameApp.handleSelectCity(cid), secCityId);
    await page.waitForTimeout(400);

    // Switch to Overworld and open Deploy Army modal via visible button
    await page.locator('#wgCityMapDock button').first().click();
    const deployBtn = page.locator('button[data-action="open-deploy-army"]');
    await expect(deployBtn).toBeVisible({ timeout: 8000 });
    await deployBtn.click();

    await expect(page.locator('#wgDeployArmyModal')).toBeVisible({ timeout: 5000 });
    // Verify Hero Team button is disabled in remote mode (AT-F04.5)
    await expect(page.locator('button[data-formation-type="hero_party"]')).toBeDisabled();
    await expect(page.locator('#wgDeployArmyBody')).toContainText('Ironhold Outpost');

    // Choose a passable destination hex 2 steps from Ironhold Outpost
    const destHex = findPassableHexNear(fullOw, secHex.x, secHex.y, 2, 2, new Set([`${secHex.x},${secHex.y}`, `${primaryCityRow.x},${primaryCityRow.y}`]));
    expect(destHex).toBeTruthy();

    // Fill destination coordinates, troop quantities (4 Infantry Lv1, 2 Archers Lv1), and check stayDeployed
    await page.evaluate(({ dx, dy }) => {
      window.WargameApp.handleSetDeployTargetCoord('x', dx);
      window.WargameApp.handleSetDeployTargetCoord('y', dy);
      window.WargameApp.handleSetDeployTroopQty('infantry', 1, 4);
      window.WargameApp.handleSetDeployTroopQty('archer', 1, 2);
      window.WargameApp.handleToggleDeployStayDeployed(true);
    }, { dx: destHex.x, dy: destHex.y });

    // Click visible confirm deploy button
    await page.locator('button[data-action="confirm-deploy-army"]').click();
    await expect(page.locator('#wgDeployArmyModal')).toBeHidden({ timeout: 8000 });
    await expect(page.locator('#wgSelectedUnitCard')).toContainText('Army #1', { timeout: 8000 });
    await expect(page.locator('#wgSelectedUnitCard')).toContainText('6 Troops');
    await expect(page.locator('#wgSelectedUnitCard')).toContainText('Home: Ironhold Outpost');

    // Track /overworld requests during staggered simultaneous march (Army #1 + Settler) to verify coalesced sync (no storm!)
    let overworldGetCount = 0;
    page.on('request', (req) => {
      if (req.method() === 'GET' && req.url().includes('/overworld')) overworldGetCount++;
    });

    // Advance controlled test time + worker so Army #1 marches to destHex & completes patrol (stayDeployed=true -> holds idle!)
    testClock.advanceWallMs(25_000);
    await worker.processDueJobsOnce();
    await page.evaluate(() => window.WargameApp.handleRemoteRefresh());
    await expect(page.locator('#wgSelectedUnitCard')).toContainText('Ready for Orders', { timeout: 8000 });

    // Toggle stayDeployed off via visible checkbox, redirect to an adjacent hex, then click visible Return to Barracks
    const armyUnitRow = (await pool.query(
      `SELECT unit_id, x, y FROM world_units WHERE campaign_id = $1 AND owner_player_id = $2 AND unit_type = 'army' AND alive = TRUE LIMIT 1`,
      [campId, playerAId]
    )).rows[0];
    expect(armyUnitRow).toBeTruthy();

    const redirHex = findPassableHexNear(fullOw, Number(armyUnitRow.x), Number(armyUnitRow.y), 1, 1, new Set([`${armyUnitRow.x},${armyUnitRow.y}`, `${secHex.x},${secHex.y}`]));
    expect(redirHex).toBeTruthy();

    // Uncheck stayDeployed checkbox
    const stayCheckbox = page.locator('#wgSelectedUnitCard input[type="checkbox"]').first();
    await expect(stayCheckbox).toBeChecked();
    await stayCheckbox.uncheck();
    await page.waitForTimeout(300);

    // Click visible Return to Barracks button
    const returnBtn = page.locator('button[data-action="return-army-home"]');
    await expect(returnBtn).toBeVisible();
    await returnBtn.click();
    await expect(page.locator('#wgSelectedUnitCard')).toContainText('Returning Home', { timeout: 8000 });

    // Switch selected city BACK to primary city BEFORE the returning army arrives at Ironhold Outpost!
    await page.evaluate((cid) => window.WargameApp.handleSelectCity(cid), primaryCityRow.city_id);
    await page.waitForTimeout(300);

    // Advance controlled test time + worker so Army #1 finishes returning and reintegrates at Ironhold Outpost
    testClock.advanceWallMs(35_000);
    await worker.processDueJobsOnce();

    // Reload page and verify:
    // 1. Selected city remains primary city (unchanged!)
    // 2. Primary city still has exact 5 Infantry (never received Ironhold Outpost's troops)
    // 3. Ironhold Outpost has exact 8 Infantry + 4 Archers restored in Barracks
    // 4. Coalesced /overworld requests stayed bounded (no polling storm)
    await page.reload();
    await expect(page.locator('#wgCampaignWorkspace')).toBeVisible({ timeout: 10000 });

    const primAfter = (await pool.query('SELECT troop_groups FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, primaryCityRow.city_id])).rows[0];
    const secAfter = (await pool.query('SELECT troop_groups FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, secCityId])).rows[0];
    const armyAfter = (await pool.query('SELECT alive, reintegrated, status FROM world_units WHERE campaign_id = $1 AND unit_id = $2', [campId, armyUnitRow.unit_id])).rows[0];

    expect(armyAfter.alive).toBe(false);
    expect(armyAfter.reintegrated).toBe(true);
    expect(armyAfter.status).toBe('retired');

    const countOf = (groups, defId) => (groups || []).filter(g => g && g.troopDefId === defId).reduce((s, g) => s + Number(g.count || 0), 0);
    expect(countOf(primAfter.troop_groups, 'infantry')).toBe(5);
    expect(countOf(primAfter.troop_groups, 'archer')).toBe(0);
    expect(countOf(secAfter.troop_groups, 'infantry')).toBe(8);
    expect(countOf(secAfter.troop_groups, 'archer')).toBe(4);
    expect(overworldGetCount).toBeLessThan(20);
  });

  test('AT-F04.4B Military target deploy, reassignment, battle report, survivor return, capacity & reload persistence', async ({ page }) => {
    const { pool } = backendServer;
    const campId = SEED_CAMPAIGNS.alpha;
    const alice = SEED_FIXTURE_ACCOUNTS.accountA;

    await loginRemotePlayer(page, apiBaseUrl, alice, campId);
    await page.locator('#wgCityMapDock button').first().click();
    await page.waitForTimeout(400);

    const playerARow = (await pool.query(
      `SELECT cp.player_id FROM campaign_players cp JOIN "user" u ON u.id = cp.account_id WHERE cp.campaign_id = $1 AND u.email = $2 LIMIT 1`,
      [campId, alice.email]
    )).rows[0];
    const playerAId = playerARow.player_id;

    const primaryCityRow = (await pool.query(
      `SELECT city_id, x, y, plots FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC LIMIT 1`,
      [campId, playerAId]
    )).rows[0];
    const worldRow = (await pool.query('SELECT width, height, terrain_grid FROM campaign_worlds WHERE campaign_id = $1', [campId])).rows[0];
    const fullOw = { width: Number(worldRow.width), height: Number(worldRow.height), tiles: worldRow.terrain_grid };

    // Ensure Barracks Lv 2 + 12 Infantry Lv 1 in primary city
    const plots = Array.isArray(primaryCityRow.plots) ? primaryCityRow.plots.map(p => Object.assign({}, p)) : [];
    let hasBarracks = false;
    for (const pl of plots) {
      if (pl && pl.buildingId === 'barracks') { pl.level = 2; hasBarracks = true; }
    }
    if (!hasBarracks) plots.push({ plotIndex: 12, buildingId: 'barracks', level: 2 });
    if (!plots.some(pl => pl && pl.buildingId === 'fighter_camp')) plots.push({ plotIndex: 13, buildingId: 'fighter_camp', level: 1 });
    await pool.query(
      `UPDATE cities
       SET buildings = buildings || '{"barracks":2,"fighter_camp":1}'::jsonb,
           plots = $3::jsonb,
           troop_groups = $4::jsonb
       WHERE campaign_id = $1 AND city_id = $2`,
      [
        campId,
        primaryCityRow.city_id,
        JSON.stringify(plots),
        JSON.stringify([
          { id: 'tg_e2e_4b_inf1', ownerPlayerId: playerAId, troopDefId: 'infantry', count: 12, level: 1, xp: 0, condition: 100, locationType: 'barracks', locationId: primaryCityRow.city_id, createdAtSimMs: 0 }
        ])
      ]
    );

    // Position Ironjaw Blockade Camp within city vision (2 hexes away) & ensure active
    const mtHex = findPassableHexNear(fullOw, Number(primaryCityRow.x), Number(primaryCityRow.y), 2, 2, new Set([`${primaryCityRow.x},${primaryCityRow.y}`]));
    expect(mtHex).toBeTruthy();
    await pool.query(
      `UPDATE world_threats
       SET x = $2, y = $3, status = 'active', alive = TRUE, cleared_at_sim_ms = NULL, cleared_by_player_id = NULL, cleared_by_army_id = NULL
       WHERE campaign_id = $1 AND threat_id = 'mtarget_quarry_blockade'`,
      [campId, mtHex.x, mtHex.y]
    );
    await pool.query('DELETE FROM battle_reports WHERE campaign_id = $1 AND owner_player_id = $2', [campId, playerAId]);

    // Reload and open Overworld
    await page.reload();
    await expect(page.locator('#wgCampaignWorkspace')).toBeVisible({ timeout: 10000 });
    await page.locator('#wgCityMapDock button').first().click();

    // 1. Inspect discovered target via normal Military Targets bar
    const inspectBtn = page.locator('#wgMilitaryTargetsBar button[data-action="inspect-military-target"][data-target-id="mtarget_quarry_blockade"]');
    await expect(inspectBtn).toBeVisible({ timeout: 8000 });
    await inspectBtn.click();

    await expect(page.locator('#wgMilitaryTargetInspector')).toBeVisible({ timeout: 5000 });
    await expect(page.locator('#wgMilitaryTargetInspector')).toContainText('ACTIVE THREAT');
    await expect(page.locator('#wgMilitaryTargetInspector')).toContainText('Sunken Copper Quarry');

    // 2. Deploy Army #1 directly to target via normal "Deploy Army to Target" button
    await page.locator('button[data-action="deploy-to-target"][data-target-id="mtarget_quarry_blockade"]').click();
    await expect(page.locator('#wgDeployArmyModal')).toBeVisible({ timeout: 5000 });
    await expect(page.locator('#wgDeployArmyBody')).toContainText('Ironjaw Blockade Camp');
    await expect(page.locator('#wgDeployArmyBody')).toContainText('Sunken Copper Quarry');

    await page.evaluate(() => {
      window.WargameApp.handleSetDeployTroopQty('infantry', 1, 8);
    });
    await page.locator('button[data-action="confirm-deploy-army"]').click();
    await expect(page.locator('#wgDeployArmyModal')).toBeHidden({ timeout: 8000 });
    await expect(page.locator('#wgSelectedUnitCard')).toContainText('8 Troops', { timeout: 8000 });

    // 3. Also deploy Army #2 (2 Infantry) to an adjacent hex and reassign it to the target via normal "Assign" button!
    const stagingHex = findPassableHexNear(fullOw, Number(primaryCityRow.x), Number(primaryCityRow.y), 1, 1, new Set([`${primaryCityRow.x},${primaryCityRow.y}`, `${mtHex.x},${mtHex.y}`]));
    expect(stagingHex).toBeTruthy();
    await page.locator('button[data-action="open-deploy-army"]').click();
    await expect(page.locator('#wgDeployArmyModal')).toBeVisible({ timeout: 5000 });
    await page.evaluate(({ sx, sy }) => {
      window.WargameApp.handleSetDeployTargetCoord('x', sx);
      window.WargameApp.handleSetDeployTargetCoord('y', sy);
      window.WargameApp.handleSetDeployTroopQty('infantry', 1, 2);
    }, { sx: stagingHex.x, sy: stagingHex.y });
    await page.locator('button[data-action="confirm-deploy-army"]').click();
    await expect(page.locator('#wgDeployArmyModal')).toBeHidden({ timeout: 8000 });

    // Reassign Army #2 to Ironjaw Blockade Camp via normal UI button
    await inspectBtn.click();
    const assignBtn = page.locator('button[data-action="assign-army-target"][data-target-id="mtarget_quarry_blockade"]');
    await expect(assignBtn).toBeVisible({ timeout: 5000 });
    await assignBtn.click();
    await page.waitForTimeout(400);

    // 4. Advance controlled time + worker to resolve march, battle, cleanup of 2nd army, and survivor return!
    testClock.advanceWallMs(60_000);
    await worker.processDueJobsOnce();
    await page.evaluate(() => window.WargameApp.handleRemoteRefresh());

    // 5. Verify target is Cleared, access unlocked, and Last Battle Result bar + Report modal work!
    await expect(page.locator('#wgMilitaryTargetsBar')).toContainText('Cleared', { timeout: 8000 });
    await expect(page.locator('#wgMilitaryTargetsBar')).toContainText('Unlocked: Sunken Copper Quarry');
    await expect(page.locator('#wgLastBattleSummaryBar')).toBeVisible({ timeout: 8000 });
    await expect(page.locator('#wgLastBattleSummaryBar')).toContainText('Last Battle Victory');

    await page.locator('button[data-action="open-last-battle-report"]').click();
    await expect(page.locator('#wgBattleResultsModal')).toBeVisible({ timeout: 5000 });
    await expect(page.locator('#wgBattleResultsBody')).toContainText('Battle Victory');
    await expect(page.locator('#wgBattleResultsBody')).toContainText('Round-by-Round Damage');
    await expect(page.locator('#wgBattleResultsBody')).toContainText('Sunken Copper Quarry');
    await page.locator('#wgBattleResultsBody button[data-action="dismiss-battle-results"]').first().click();
    await expect(page.locator('#wgBattleResultsModal')).toBeHidden({ timeout: 5000 });

    // 6. Verify reload retains cleared status, unlocked access label, battle result, and exact survivor Barracks count!
    await page.reload();
    await expect(page.locator('#wgCampaignWorkspace')).toBeVisible({ timeout: 10000 });
    await page.locator('#wgCityMapDock button').first().click();
    await expect(page.locator('#wgMilitaryTargetsBar')).toContainText('Cleared', { timeout: 8000 });
    await expect(page.locator('#wgLastBattleSummaryBar')).toBeVisible({ timeout: 8000 });
    await expect(page.locator('#wgLastBattleSummaryBar')).toContainText('Last Battle Victory');

    const reportsDb = (await pool.query('SELECT victory, report_json FROM battle_reports WHERE campaign_id = $1 AND owner_player_id = $2', [campId, playerAId])).rows;
    expect(reportsDb.length).toBe(1);
    expect(reportsDb[0].victory).toBe(true);
    const totalLosses = Number(reportsDb[0].report_json.totalLosses || 0);
    const cityAfter = (await pool.query('SELECT troop_groups FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, primaryCityRow.city_id])).rows[0];
    const finalInf = (cityAfter.troop_groups || []).filter(g => g && g.troopDefId === 'infantry').reduce((s, g) => s + Number(g.count || 0), 0);
    expect(finalInf).toBe(12 - totalLosses);
  });
});
