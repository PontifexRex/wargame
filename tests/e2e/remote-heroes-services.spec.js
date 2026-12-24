import { test, expect } from '@playwright/test';
import { getServerConfig } from '../../server/config.js';
import { createAethelgardServer } from '../../server/index.js';
import { createServerClock } from '../../server/services/clock.js';
import { createDurableSchedulerWorker } from '../../server/services/schedulerWorker.js';
import { seedFixtures, SEED_FIXTURE_ACCOUNTS, SEED_CAMPAIGNS } from '../../server/fixtures/seed.js';
import { BASE_HERO_RECRUIT_DURATION_MS } from '../../src/wargame/constants.js';
import { loginRemotePlayer } from './helpers/remoteAuth.js';

const HEROES_E2E_PORT = 3359;

let backendServer = null;
let apiBaseUrl = `http://127.0.0.1:${HEROES_E2E_PORT}`;
let wallNow = Date.now() + 60_000;
let testClock = null;
let worker = null;

// Helper: open a city facility strictly via visible UI controls (Exit to City -> Grid toggle -> Plot click -> Enter Facility)
async function enterFacilityViaVisibleUi(page, plotIdx) {
  const exitToCityBtn = page.locator('button:has-text("Exit to City")').first();
  if (await exitToCityBtn.isVisible()) {
    await exitToCityBtn.click();
  }
  const grid = page.locator('#wgCityPlotsGrid');
  if (!(await grid.isVisible())) {
    await page.locator('#wgBtnCityProjectionToggle').click();
    await expect(grid).toBeVisible({ timeout: 10000 });
  }
  await page.locator(`#wgCityPlotsGrid button[data-action="select-plot"][data-plot-index="${plotIdx}"]`).click();
  const enterBtn = page.locator('#wgCityPlotInspector button[data-action="enter-facility"]').first();
  await expect(enterBtn).toBeVisible({ timeout: 10000 });
  await enterBtn.click();
}

test.describe('AT-F04.5A Authoritative Heroes, Equipment & City Services Browser E2E', () => {
  test.beforeAll(async () => {
    const devPort = Number(process.env.PW_DEV_PORT || 5173);
    wallNow = Date.now() + 60_000;
    testClock = Object.assign(createServerClock(() => wallNow), {
      advanceWallMs(deltaMs) { wallNow += Number(deltaMs || 0); }
    });
    const config = getServerConfig({
      useTestDb: true,
      port: HEROES_E2E_PORT,
      allowedOrigins: `http://127.0.0.1:${devPort},http://127.0.0.1:5173,http://127.0.0.1:4173,http://localhost:${devPort},http://localhost:5173,http://localhost:4173`
    });
    backendServer = await createAethelgardServer({
      config,
      useTestDb: true,
      port: HEROES_E2E_PORT,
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

  test('Visible UI: recruit hero, forge/withdraw/equip/quick-slots, brew/resupply, merchant buy/lock/sell, dismiss & reload persistence', async ({ page }) => {
    const { pool } = backendServer;
    const campId = SEED_CAMPAIGNS.alpha;
    const alice = SEED_FIXTURE_ACCOUNTS.accountA;

    const consoleErrors = [];
    page.on('pageerror', (err) => consoleErrors.push(err.message));

    await loginRemotePlayer(page, apiBaseUrl, alice, campId);

    // Fixture setup only: place Guild Hall, Blacksmith, Apothecary, Market Post, Garrison & Lapidary on explicit plots
    const playerARow = (await pool.query(
      `SELECT cp.player_id FROM campaign_players cp JOIN "user" u ON u.id = cp.account_id WHERE cp.campaign_id = $1 AND u.email = $2 LIMIT 1`,
      [campId, alice.email]
    )).rows[0];
    const playerAId = playerARow.player_id;
    const primaryCity = (await pool.query(
      `SELECT city_id, plots FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC LIMIT 1`,
      [campId, playerAId]
    )).rows[0];
    const plots = Array.isArray(primaryCity.plots) ? primaryCity.plots.map((p) => Object.assign({}, p)) : [];
    const placeOnPlot = (idx, bId, lvl) => {
      if (plots[idx]) {
        plots[idx].buildingId = bId;
        plots[idx].level = lvl;
        plots[idx].underConstruction = false;
        plots[idx].demolishing = false;
      }
    };
    const GUILD_PLOT = 1;
    const BLACKSMITH_PLOT = 2;
    const APOTHECARY_PLOT = 3;
    const MARKET_PLOT = 4;
    placeOnPlot(GUILD_PLOT, 'guild_hall', 2);
    placeOnPlot(BLACKSMITH_PLOT, 'blacksmith', 2);
    placeOnPlot(APOTHECARY_PLOT, 'apothecary', 1);
    placeOnPlot(MARKET_PLOT, 'market_post', 2);
    placeOnPlot(5, 'garrison', 1);
    placeOnPlot(6, 'lapidary', 1);

    await pool.query(
      `UPDATE cities
       SET buildings = buildings || '{"meeting_hall":3,"guild_hall":2,"garrison":1,"blacksmith":2,"lapidary":1,"apothecary":1,"market_post":2}'::jsonb,
           plots = $3::jsonb,
           stockpile = '{"wood":2000,"stone":2000,"food":2000,"gold":2000,"water":2000,"ore":200,"ingots":200}'::jsonb
       WHERE campaign_id = $1 AND city_id = $2`,
      [campId, primaryCity.city_id, JSON.stringify(plots)]
    );

    // Reload to pick up seeded fixture facilities
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#wgCampaignWorkspace:not(.hidden)', { timeout: 15000 });

    // 1. Open Guild Hall via visible city plot -> Recruit tab -> Recruit Adventurer
    await enterFacilityViaVisibleUi(page, GUILD_PLOT);
    const recruitTabBtn = page.locator('button[onclick*="handleSwitchFacilityTab(\'recruit\')"]').first();
    await expect(recruitTabBtn).toBeVisible({ timeout: 10000 });
    await recruitTabBtn.click();
    const recruitBtn = page.locator('button[data-action="recruit-hero"][data-class-id="adventurer"]').first();
    await expect(recruitBtn).toBeVisible({ timeout: 10000 });
    await recruitBtn.click();

    await expect.poll(async () => {
      const r = await pool.query('SELECT recruitment_queue FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, primaryCity.city_id]);
      return Array.isArray(r.rows[0].recruitment_queue) ? r.rows[0].recruitment_queue.length : 0;
    }, { timeout: 10000 }).toBe(1);

    testClock.advanceWallMs((BASE_HERO_RECRUIT_DURATION_MS || 12000) + 3000);
    await worker.processDueJobsOnce();

    // Reload and verify hero persisted in DB and appears in Sworn Vanguard Heroes sidebar
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#wgCampaignWorkspace:not(.hidden)', { timeout: 15000 });
    const heroRows = (await pool.query('SELECT hero_id, name FROM player_heroes WHERE campaign_id = $1 AND owner_player_id = $2', [campId, playerAId])).rows;
    expect(heroRows.length).toBe(1);
    const heroId = heroRows[0].hero_id;

    // 2. Open Blacksmith via visible city plot -> Forge weapon into City Vault
    await enterFacilityViaVisibleUi(page, BLACKSMITH_PLOT);
    const forgeBtn = page.locator('button[onclick*="handleForgeEquipment"]').first();
    await expect(forgeBtn).toBeVisible({ timeout: 10000 });
    await forgeBtn.click();

    await expect.poll(async () => {
      const r = await pool.query('SELECT vault_storage FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, primaryCity.city_id]);
      return (r.rows[0].vault_storage && Array.isArray(r.rows[0].vault_storage.items)) ? r.rows[0].vault_storage.items.length : 0;
    }, { timeout: 10000 }).toBeGreaterThan(0);

    // 3. Open Hero Sheet via visible sidebar View button -> Withdraw forged item -> Equip -> Quick Slot assign & swap -> Reload persistence
    const openHeroBtn = page.locator(`button[data-action="open-hero-sheet"][data-hero-id="${heroId}"]`).first();
    await expect(openHeroBtn).toBeVisible({ timeout: 10000 });
    await openHeroBtn.click();

    const takeBtn = page.locator('button[onclick*="handleWithdrawFromCityStorage"]').first();
    await expect(takeBtn).toBeVisible({ timeout: 10000 });
    await takeBtn.click();

    const equipBtn = page.locator('button[onclick*="handleEquipHeroItem"][onclick*="forge_"]').first();
    await expect(equipBtn).toBeVisible({ timeout: 10000 });
    await equipBtn.click();

    await expect.poll(async () => {
      const r = await pool.query('SELECT hero_data FROM player_heroes WHERE campaign_id = $1 AND hero_id = $2', [campId, heroId]);
      const wep = r.rows[0].hero_data && r.rows[0].hero_data.equipment && r.rows[0].hero_data.equipment.weapon;
      return Boolean(wep && wep.uid && wep.uid.startsWith('forge_'));
    }, { timeout: 10000 }).toBe(true);

    // Quick slot: assign granted ability (second_wind) to slot 3 via visible spellbook button, then reload and verify persisted quickSlots!
    const assignSlotBtn = page.locator('button[onclick*="handleAssignQuickSlot(\'tactical_dungeon\',3,\'second_wind\')"]').first();
    await expect(assignSlotBtn).toBeVisible({ timeout: 10000 });
    await assignSlotBtn.click();
    await expect.poll(async () => {
      const r = await pool.query('SELECT hero_data FROM player_heroes WHERE campaign_id = $1 AND hero_id = $2', [campId, heroId]);
      const qs = r.rows[0].hero_data && r.rows[0].hero_data.quickSlots && r.rows[0].hero_data.quickSlots.tactical_dungeon;
      const slot3 = Array.isArray(qs) ? qs[3] : null;
      return Boolean(slot3 && (slot3 === 'second_wind' || slot3.id === 'second_wind' || slot3.abilityId === 'second_wind'));
    }, { timeout: 10000 }).toBe(true);

    // Close Hero Sheet via visible Close button
    await page.locator('#wgSheetCloseBtn').click();

    // Reload and verify both equipped forged weapon AND quick slot 3 persisted
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#wgCampaignWorkspace:not(.hidden)', { timeout: 15000 });
    const persistedHeroData = (await pool.query('SELECT hero_data FROM player_heroes WHERE campaign_id = $1 AND hero_id = $2', [campId, heroId])).rows[0].hero_data;
    expect(persistedHeroData.equipment.weapon.uid).toMatch(/^forge_/);
    expect(persistedHeroData.quickSlots.tactical_dungeon[3]).toBeTruthy();

    // 4. Open Apothecary via visible city plot -> Brew Healing Tonic -> Issue 1 to Hero
    await enterFacilityViaVisibleUi(page, APOTHECARY_PLOT);
    const brewBtn = page.locator('button[onclick*="handleBrewProvision(\'potions\')"]').first();
    await expect(brewBtn).toBeVisible({ timeout: 10000 });
    await brewBtn.click();

    await expect.poll(async () => {
      const r = await pool.query('SELECT provisions FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, primaryCity.city_id]);
      return Number((r.rows[0].provisions && r.rows[0].provisions.potions) || 0);
    }, { timeout: 10000 }).toBe(1);

    const issueBtn = page.locator('button[onclick*="handleTransferCityProvision"][onclick*="to_hero"]').first();
    await expect(issueBtn).toBeVisible({ timeout: 10000 });
    await issueBtn.click();

    await expect.poll(async () => {
      const r = await pool.query('SELECT provisions FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, primaryCity.city_id]);
      return Number((r.rows[0].provisions && r.rows[0].provisions.potions) || 0);
    }, { timeout: 10000 }).toBe(0);

    // 5. Open Market via visible city plot -> Buy into Vault -> Sell tab -> Lock -> Unlock -> Sell
    await enterFacilityViaVisibleUi(page, MARKET_PLOT);
    const vaultTargetBtn = page.locator('button[onclick*="handleMerchantSetInventoryTarget(\'vault\')"]').first();
    if (await vaultTargetBtn.isVisible()) {
      await vaultTargetBtn.click();
    }
    const buyBtn = page.locator('button[onclick*="handleMarketBuyEquipment"]:not([disabled])').first();
    await expect(buyBtn).toBeVisible({ timeout: 10000 });
    await buyBtn.click();

    await expect.poll(async () => {
      const r = await pool.query('SELECT vault_storage FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, primaryCity.city_id]);
      return (r.rows[0].vault_storage && Array.isArray(r.rows[0].vault_storage.items)) ? r.rows[0].vault_storage.items.length : 0;
    }, { timeout: 10000 }).toBeGreaterThan(0);

    const sellTabBtn = page.locator('button[onclick*="handleMerchantSetTab(\'sell\')"]').first();
    await expect(sellTabBtn).toBeVisible({ timeout: 10000 });
    await sellTabBtn.click();

    const lockBtn = page.locator('button[onclick*="handleMerchantToggleLock"]').first();
    await expect(lockBtn).toBeVisible({ timeout: 10000 });
    await lockBtn.click();
    await expect.poll(async () => {
      const r = await pool.query('SELECT vault_storage FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, primaryCity.city_id]);
      return (r.rows[0].vault_storage.items || []).some((i) => i && i.locked === true);
    }, { timeout: 10000 }).toBe(true);

    await lockBtn.click();
    await expect.poll(async () => {
      const r = await pool.query('SELECT vault_storage FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, primaryCity.city_id]);
      return (r.rows[0].vault_storage.items || []).every((i) => !i || !i.locked);
    }, { timeout: 10000 }).toBe(true);

    const sellBtn = page.locator('button[onclick*="handleMarketLiquidateItem"]').first();
    await expect(sellBtn).toBeVisible({ timeout: 10000 });
    await sellBtn.click();

    await expect.poll(async () => {
      const r = await pool.query('SELECT vault_storage FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, primaryCity.city_id]);
      return (r.rows[0].vault_storage.items || []).length;
    }, { timeout: 10000 }).toBe(0);

    // 6. Open Hero Sheet via visible sidebar View button -> Dismiss Hero -> Reload & verify post-dismissal persistence
    const openHeroBtn2 = page.locator(`button[data-action="open-hero-sheet"][data-hero-id="${heroId}"]`).first();
    await expect(openHeroBtn2).toBeVisible({ timeout: 10000 });
    await openHeroBtn2.click();

    const retireToggle = page.locator('button[onclick*="handleToggleRetireHeroConfirm"]').first();
    await expect(retireToggle).toBeVisible({ timeout: 10000 });
    await retireToggle.click();

    const dismissBtn = page.locator('button[onclick*="handleDismissHero"]').first();
    await expect(dismissBtn).toBeVisible({ timeout: 10000 });
    await dismissBtn.click();

    await expect.poll(async () => {
      const r = await pool.query('SELECT COUNT(*)::int AS cnt FROM player_heroes WHERE campaign_id = $1 AND owner_player_id = $2', [campId, playerAId]);
      return r.rows[0].cnt;
    }, { timeout: 10000 }).toBe(0);

    // Reload after dismissal and verify hero stays gone while Vault gear & returned potion persist
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#wgCampaignWorkspace:not(.hidden)', { timeout: 15000 });
    await expect(page.locator(`button[data-action="open-hero-sheet"][data-hero-id="${heroId}"]`)).toHaveCount(0);

    const finalCity = (await pool.query('SELECT vault_storage, provisions FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, primaryCity.city_id])).rows[0];
    expect((finalCity.vault_storage.items || []).length).toBeGreaterThan(0);
    expect(Number((finalCity.provisions && finalCity.provisions.potions) || 0)).toBe(1);
    expect(consoleErrors).toEqual([]);
  });
});
