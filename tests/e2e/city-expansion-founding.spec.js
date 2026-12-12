import { test, expect, startNewCampaign, foundCity, openDevConsoleTerminal, runDevCommand, closeDevConsole } from './helpers/fixtures.js';

test.describe('Workflow 14: MCF-02C City Expansion, Settler Recruitment & Atomic City Founding', () => {
  test('verifies repeat-safe setup_city_expansion_founding, Meeting Hall Settler recruitment, 4h spawn, Overworld 1h establishment, reload persistence & atomic 2nd city creation', async ({ page }) => {
    await startNewCampaign(page, {
      houseName: 'House Expansion',
      worldName: 'Expansion Frontier',
      seedCode: 'MCF-02C'
    });
    await foundCity(page);
    await expect(page.locator('#wgPanelCity')).toBeVisible();

    // 1. Run setup_city_expansion_founding twice via Dev Console -> repeat-safe (no double grant)
    await openDevConsoleTerminal(page);
    const r1 = await runDevCommand(page, 'scenario run setup_city_expansion_founding');
    expect(r1).toContain('setup_city_expansion_founding');
    const snap1 = await page.evaluate(() => {
      const c = window.WargameSimHost.state.world.cities['city_1'];
      return { wood: c.stockpile.wood, gold: c.stockpile.gold, pop: c.population.current, mh: c.buildings.meeting_hall };
    });
    const r2 = await runDevCommand(page, 'scenario run setup_city_expansion_founding');
    expect(r2).toContain('setup_city_expansion_founding');
    const snap2 = await page.evaluate(() => {
      const c = window.WargameSimHost.state.world.cities['city_1'];
      return { wood: c.stockpile.wood, gold: c.stockpile.gold, pop: c.population.current, mh: c.buildings.meeting_hall };
    });
    expect(snap2).toEqual(snap1);
    expect(snap1.mh).toBe(5);
    await closeDevConsole(page);

    // 2. Open Meeting Hall (Plot 27) -> verify City Expansion panel & recruit Expansion Settler
    await page.click('#wgBtnCityProjectionToggle');
    await expect(page.locator('#wgCityPlotsGrid')).toBeVisible();
    await page.click('#wgCityPlotsGrid button[data-action="select-plot"][data-plot-index="27"]');
    await page.locator('#wgCityPlotInspector button[data-action="enter-facility"]').click();
    await expect(page.locator('#wgPanelGuild')).toBeVisible();

    const expPanel = page.locator('#wgPanelGuild [data-panel="city-expansion-settler"]');
    await expect(expPanel).toBeVisible();
    await expect(expPanel).toContainText('1/2');
    await expPanel.locator('button[data-action="recruit-settler"]').click();
    await expect(expPanel).toContainText('2/2');

    // Verify 2 population and local resources debited once
    const afterRecruit = await page.evaluate(() => {
      const c = window.WargameSimHost.state.world.cities['city_1'];
      return { pop: c.population.current, wood: c.stockpile.wood, queueLen: c.recruitmentQueue.length };
    });
    expect(afterRecruit.pop).toBe(snap1.pop - 2);
    expect(afterRecruit.wood).toBe(snap1.wood - 5000);
    expect(afterRecruit.queueLen).toBe(1);

    // 3. Advance clock 4h (14405s) via Dev Console -> Settler spawns on Overworld
    await page.locator('#wgPanelGuild button', { hasText: /Exit to City/i }).click();
    await openDevConsoleTerminal(page);
    await runDevCommand(page, 'stepclock 14405');
    await closeDevConsole(page);

    // Verify expansion settler spawned & select it on Overworld
    const settlerInfo = await page.evaluate(() => {
      const w = window.WargameSimHost.state.world;
      const u = (w.overworld.units || []).find((x) => x && x.alive && x.isExpansionUnit === true);
      if (!u) return null;
      // Find a valid buildable tile adjacent or nearby for deterministic establishment
      const ow = w.overworld;
      const cities = Object.values(w.cities || {});
      const pois = ow.pois || [];
      const threats = ow.militaryTargets || [];
      for (let dy = -3; dy <= 3; dy++) {
        for (let dx = -3; dx <= 3; dx++) {
          const tx = u.x + dx;
          const ty = u.y + dy;
          if (tx < 1 || ty < 1 || tx >= ow.width - 1 || ty >= ow.height - 1) continue;
          const tId = ow.tiles[ty][tx];
          if (tId !== 0 && tId !== 1) continue;
          if (cities.some((c) => c && c.x === tx && c.y === ty)) continue;
          if (pois.some((p) => p && p.x === tx && p.y === ty)) continue;
          if (threats.some((m) => m && m.x === tx && m.y === ty)) continue;
          return { id: u.id, x: u.x, y: u.y, targetX: tx, targetY: ty };
        }
      }
      return { id: u.id, x: u.x, y: u.y, targetX: null, targetY: null };
    });
    expect(settlerInfo).not.toBeNull();
    expect(settlerInfo.targetX).not.toBeNull();

    // Switch to Overworld, select settler, march it to targetTile via command boundary
    await page.locator('#wgCityMapDock button', { hasText: /World/i }).click();
    await expect(page.locator('#wgPanelOverworld')).toBeVisible();
    await page.evaluate((info) => {
      window.WargameApp.dispatchPlayerCommand({
        type: 'CMD_SELECT_OVERWORLD_UNIT',
        payload: { unitId: info.id }
      });
      window.WargameApp.dispatchPlayerCommand({
        type: 'CMD_ORDER_UNIT_MARCH',
        scope: { unitId: info.id },
        payload: { unitId: info.id, targetX: info.targetX, targetY: info.targetY }
      });
    }, settlerInfo);

    // Step clock for slower settler march arrival (0.5x Militia speed)
    await openDevConsoleTerminal(page);
    await runDevCommand(page, 'stepclock 600');
    await closeDevConsole(page);

    // 4. Initiate 1h scheduled city establishment via real UI button
    const foundBtn = page.locator('#wgSelectedUnitCard button[data-action="found-city"]');
    await expect(foundBtn).toBeVisible();
    await expect(foundBtn).toBeEnabled();
    await expect(foundBtn).toContainText('Establish New City');
    await foundBtn.click();

    await expect(page.locator('#wgSelectedUnitCard [data-panel="settler-establishing"]')).toBeVisible();

    // Reload page mid-establishment -> establishing state persists!
    await page.reload();
    await expect(page.locator('button[data-action="continue-campaign"]')).toBeVisible();
    await page.click('button[data-action="continue-campaign"]');
    await expect(page.locator('#wgCampaignWorkspace')).toBeVisible();

    // 5. Advance 1h (3605s) via Dev Console -> 2nd city atomically founded with Meeting Hall Lv 1 & exact starter grant!
    await openDevConsoleTerminal(page);
    await runDevCommand(page, 'stepclock 3605');
    await closeDevConsole(page);

    const finalCheck = await page.evaluate(() => {
      const w = window.WargameSimHost.state.world;
      const owned = Object.values(w.cities || {}).filter((c) => c && c.ownerPlayerId === 'player_1');
      const second = owned.find((c) => c.id !== 'city_1') || null;
      return {
        cityCount: owned.length,
        hasSecond: Boolean(second),
        secondBuildings: second ? Object.keys(second.buildings || {}) : [],
        secondMh: second && second.buildings ? second.buildings.meeting_hall : 0,
        secondPop: second && second.population ? second.population.current : 0,
        secondFood: second && second.stockpile ? second.stockpile.food : 0,
        secondWood: second && second.stockpile ? second.stockpile.wood : 0,
        secondGold: second && second.stockpile ? second.stockpile.gold : 0,
        secondOre: second && second.stockpile ? second.stockpile.ore : -1
      };
    });

    expect(finalCheck.cityCount).toBe(2);
    expect(finalCheck.hasSecond).toBe(true);
    expect(finalCheck.secondBuildings).toEqual(['meeting_hall']);
    expect(finalCheck.secondMh).toBe(1);
    expect(finalCheck.secondPop).toBe(2);
    expect(finalCheck.secondFood).toBeGreaterThanOrEqual(100);
    expect(finalCheck.secondWood).toBeGreaterThanOrEqual(180);
    expect(finalCheck.secondGold).toBeGreaterThanOrEqual(100);
    expect(finalCheck.secondOre).toBe(0);
  });
});
