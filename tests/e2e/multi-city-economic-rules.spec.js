import { test, expect, startNewCampaign, foundCity, openDevConsoleTerminal, runDevCommand, closeDevConsole } from './helpers/fixtures.js';

test.describe('Workflow 13: MCF-02B Economic Rules, Capacity Demolition, Crafting Queue & Civic Continuity', () => {
  test('verifies repeat-safe setup_multi_city_economic_rules, Silo demolition preview/cancel/confirm, Smeltery crafting queue overflow accounting, and civic upgrade continuity/cancel/reload', async ({ page }) => {
    await startNewCampaign(page, {
      houseName: 'House Rules',
      worldName: 'Economic Rules Realm',
      seedCode: 'MCF-02B'
    });
    await foundCity(page);
    await expect(page.locator('#wgPanelCity')).toBeVisible();

    // 1. Run setup_multi_city_economic_rules twice via visible Dev Console to verify repeat-safety
    await openDevConsoleTerminal(page);
    const run1 = await runDevCommand(page, 'scenario run setup_multi_city_economic_rules');
    expect(run1).toContain('setup_multi_city_economic_rules');
    const snap1 = await page.evaluate(() => {
      const c = window.WargameSimHost.state.world.cities['city_1'];
      return { food: c.stockpile.food, ingots: c.stockpile.ingots, ore: c.stockpile.ore };
    });
    const run2 = await runDevCommand(page, 'scenario run setup_multi_city_economic_rules');
    expect(run2).toContain('setup_multi_city_economic_rules');
    const snap2 = await page.evaluate(() => {
      const c = window.WargameSimHost.state.world.cities['city_1'];
      return { food: c.stockpile.food, ingots: c.stockpile.ingots, ore: c.stockpile.ore };
    });
    expect(snap2).toEqual(snap1);
    expect(snap1.food).toBe(320);
    expect(snap1.ingots).toBe(346);
    await closeDevConsole(page);

    // Switch to Flat Grid view so plots are directly clickable by plotIndex
    await page.click('#wgBtnCityProjectionToggle');
    await expect(page.locator('#wgCityPlotsGrid')).toBeVisible();

    async function selectBuildingPlot(buildingId) {
      const idx = await page.evaluate((bid) => {
        const c = window.WargameSimHost.state.world.cities['city_1'];
        const pl = (c && c.plots || []).find((p) => p && p.buildingId === bid);
        return pl ? pl.plotIndex : -1;
      }, buildingId);
      expect(idx).toBeGreaterThanOrEqual(0);
      await page.click(`#wgCityPlotsGrid button[data-action="select-plot"][data-plot-index="${idx}"]`);
      return idx;
    }

    // 2. WP-B: Silo demolition preview -> Cancel (zero loss) -> Confirm -> exact excess food loss
    await selectBuildingPlot('silo');
    await page.locator('#wgCityPlotInspector button[data-action="demolish-building"]').click();
    const previewPanel = page.locator('#wgCityPlotInspector [data-panel="demolish-preview"]');
    await expect(previewPanel).toBeVisible();
    await expect(previewPanel).toContainText('DEMOLITION PREVIEW');
    await expect(previewPanel).toContainText('-120');
    await page.screenshot({ path: 'test-results/mcf02b-demolition-preview.png', fullPage: false });

    // Cancel demolition preview -> Silo and Food 320 remain completely intact
    await previewPanel.locator('button[data-action="cancel-demolish-preview"]').click();
    await expect(previewPanel).toBeHidden();
    const foodAfterCancel = await page.evaluate(() => window.WargameSimHost.state.world.cities['city_1'].stockpile.food);
    expect(foodAfterCancel).toBe(320);

    // Confirm demolition -> advance clock via Dev Console -> Silo removed & Food clamped <= 200
    await page.locator('#wgCityPlotInspector button[data-action="demolish-building"]').click();
    await expect(previewPanel).toBeVisible();
    await previewPanel.locator('button[data-action="confirm-demolish-building"]').click();
    await openDevConsoleTerminal(page);
    await runDevCommand(page, 'stepclock 700');
    await closeDevConsole(page);

    const postDemoState = await page.evaluate(() => {
      const c = window.WargameSimHost.state.world.cities['city_1'];
      return { food: c.stockpile.food, hasSilo: Boolean(c.buildings && c.buildings.silo) };
    });
    expect(postDemoState.hasSilo).toBe(false);
    expect(postDemoState.food).toBeLessThanOrEqual(200);

    // 3. WP-C: Enter Dwarven Smeltery -> queue 3x batch (partial room +4/-2) & 1x batch (zero room +0/-2)
    await selectBuildingPlot('smeltery');
    await page.locator('#wgCityPlotInspector button[data-action="enter-facility"]').click();
    await expect(page.locator('#wgPanelGuild')).toBeVisible();
    await expect(page.locator('#wgPanelGuild')).toContainText('Ingots: 346/350');

    await page.locator('#wgPanelGuild button[data-action="queue-crafting"][data-batches="3"]').click();
    await page.locator('#wgPanelGuild button[data-action="queue-crafting"][data-batches="1"]').click();
    const craftPanel = page.locator('#wgPanelGuild [data-panel="city-crafting-queue"]');
    await expect(craftPanel).toBeVisible();
    await expect(craftPanel).toContainText('[ACTIVE');
    await expect(craftPanel).toContainText('[QUEUED]');
    await page.screenshot({ path: 'test-results/mcf02b-crafting-queue.png', fullPage: false });

    // Advance clock 25s (3*5s + 1*5s = 20s) -> verify cap 200/200 & overflow accounting lines
    await openDevConsoleTerminal(page);
    await runDevCommand(page, 'stepclock 25');
    await closeDevConsole(page);

    await expect(page.locator('#wgPanelGuild')).toContainText('Ingots: 350/350');
    await expect(craftPanel).toContainText('discarded at storage cap');

    // Return to City View via visible Exit to City button
    await page.locator('#wgPanelGuild button', { hasText: /Exit to City/i }).click();
    await expect(page.locator('#wgPanelCity')).toBeVisible();
    if (!(await page.locator('#wgCityPlotsGrid').isVisible())) {
      await page.click('#wgBtnCityProjectionToggle');
      await expect(page.locator('#wgCityPlotsGrid')).toBeVisible();
    }

    // 4. WP-D: Civic Meeting Hall upgrade continuity -> cancel preserves Lv 1 -> re-upgrade to Lv 2 -> reload persistence
    const mhOrigId = await page.evaluate(() => {
      const c = window.WargameSimHost.state.world.cities['city_1'];
      const p = c.plots.find((pl) => pl && pl.buildingId === 'meeting_hall');
      return p ? p.instanceId : null;
    });
    expect(mhOrigId).toBeTruthy();

    await selectBuildingPlot('meeting_hall');
    await expect(page.locator('#wgCityPlotInspector')).toContainText('Meeting Hall (Seat)');
    await expect(page.locator('#wgCityPlotInspector button[data-action="demolish-building"]')).toHaveCount(0);

    await page.locator('#wgCityPlotInspector button[data-action="queue-building"][data-building-id="meeting_hall"]').click();
    const continuityBanner = page.locator('#wgCityPlotInspector [data-civic-continuity="true"]');
    await expect(continuityBanner).toBeVisible();
    await expect(continuityBanner).toContainText('Meeting Hall Lv 1 Operational');
    await page.screenshot({ path: 'test-results/mcf02b-civic-upgrade.png', fullPage: false });

    // Cancel upgrade -> advance cleanup -> Lv 1 & same instanceId intact
    await page.locator('#wgCityPlotInspector button[data-action="cancel-building"]').click();
    await openDevConsoleTerminal(page);
    await runDevCommand(page, 'stepclock 10');
    await closeDevConsole(page);

    const afterCancelCivic = await page.evaluate(() => {
      const c = window.WargameSimHost.state.world.cities['city_1'];
      const p = c.plots.find((pl) => pl && pl.buildingId === 'meeting_hall');
      return { level: p ? p.level : 0, instanceId: p ? p.instanceId : null, mapLvl: c.buildings.meeting_hall };
    });
    expect(afterCancelCivic.level).toBe(1);
    expect(afterCancelCivic.mapLvl).toBe(1);
    expect(afterCancelCivic.instanceId).toBe(mhOrigId);

    // Re-upgrade to Lv 2 (40 min MC-D1.3) -> complete -> reload page -> persists with unchanged instanceId
    await selectBuildingPlot('meeting_hall');
    await page.locator('#wgCityPlotInspector button[data-action="queue-building"][data-building-id="meeting_hall"]').click();
    await openDevConsoleTerminal(page);
    await runDevCommand(page, 'stepclock 2410');
    await closeDevConsole(page);

    await page.reload();
    await expect(page.locator('#wgTitleScreenOverlay')).toBeVisible();
    await page.click('button[data-action="continue-campaign"]');
    await expect(page.locator('#wgCampaignWorkspace')).toBeVisible();

    const afterReloadCivic = await page.evaluate(() => {
      const c = window.WargameSimHost.state.world.cities['city_1'];
      const p = c.plots.find((pl) => pl && pl.buildingId === 'meeting_hall');
      return { level: p ? p.level : 0, instanceId: p ? p.instanceId : null, mapLvl: c.buildings.meeting_hall };
    });
    expect(afterReloadCivic.level).toBe(2);
    expect(afterReloadCivic.mapLvl).toBe(2);
    expect(afterReloadCivic.instanceId).toBe(mhOrigId);
  });
});
