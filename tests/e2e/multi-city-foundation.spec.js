import { test, expect, startNewCampaign, foundCity, openDevConsoleTerminal, runDevCommand, closeDevConsole } from './helpers/fixtures.js';

test.describe('Workflow 11: MCF-01 Multi-City Ownership, Local Stockpiles & Player Construction Queue', () => {
  test('sets up two owned cities + foreign fixture, enforces single sequential queue with blocked-head/reorder, local isolation, and reload persistence', async ({ page }) => {
    await startNewCampaign(page, {
      houseName: 'House MultiCity',
      worldName: 'Aethelgard MCF',
      seedCode: 'STAR-7777'
    });
    await foundCity(page);
    await expect(page.locator('#wgPanelCity')).toBeVisible();

    // 1. Setup repeat-safe MCF-01 fixture via Dev Console (verify repeat-safety explicitly)
    await openDevConsoleTerminal(page);
    const feedback = await runDevCommand(page, 'scenario run setup_multi_city_foundation');
    expect(feedback).toContain('setup_multi_city_foundation');
    const firstSnap = await page.evaluate(() => ({
      cityCount: Object.keys(window.WargameSimHost.state.world.cities || {}).length,
      a1Wood: window.WargameSimHost.state.world.cities['city_1'].stockpile.wood,
      a2Wood: window.WargameSimHost.state.world.cities['city_mcf_a2'].stockpile.wood
    }));
    const feedbackRepeat = await runDevCommand(page, 'scenario run setup_multi_city_foundation');
    expect(feedbackRepeat).toContain('setup_multi_city_foundation');
    const secondSnap = await page.evaluate(() => ({
      cityCount: Object.keys(window.WargameSimHost.state.world.cities || {}).length,
      a1Wood: window.WargameSimHost.state.world.cities['city_1'].stockpile.wood,
      a2Wood: window.WargameSimHost.state.world.cities['city_mcf_a2'].stockpile.wood
    }));
    expect(secondSnap).toEqual(firstSnap);
    await closeDevConsole(page);

    // Owned city selector shows A1 & A2, never foreign B1
    const selectorBar = page.locator('#wgCitySelectorBar');
    await expect(selectorBar).toBeVisible();
    await expect(selectorBar).toContainText('Oakhaven Bastion');
    await expect(selectorBar).toContainText('Ironhold Outpost');
    await expect(selectorBar).not.toContainText('Valkyr Rival Keep');
    await expect(selectorBar).toContainText('Empire Total (Read-Only)');

    // 2. Select City A1, queue Hut on Plot 1 (starts immediately, debits A1 only)
    const cityA1Btn = selectorBar.locator('button[data-action="select-city"]', { hasText: 'Oakhaven Bastion' });
    const cityA2Btn = selectorBar.locator('button[data-action="select-city"]', { hasText: 'Ironhold Outpost' });
    await cityA1Btn.click();

    // Switch to flat grid for deterministic plot clicks
    await page.click('#wgBtnCityProjectionToggle');
    await expect(page.locator('#wgCityPlotsGrid')).toBeVisible();

    const a2WoodInitial = await page.evaluate(() => window.WargameSimHost.state.world.cities['city_mcf_a2'].stockpile.wood);
    await page.click('#wgCityPlotsGrid button[data-action="select-plot"][data-plot-index="1"]');
    await page.click('#wgCityPlotInspector button[data-action="queue-building"][data-building-id="hut"]');

    const queuePanel = page.locator('#wgPlayerBuildQueueSection');
    await expect(queuePanel).toBeVisible();
    await expect(queuePanel).toContainText('Build Queue (1/3)');
    await expect(queuePanel).toContainText('Oakhaven Bastion');

    // 3. Switch to City A2 (low wood: 5 < 15), queue Hut on Plot 1 -> pending, zero debit in A2
    await cityA2Btn.click();
    await expect(page.locator('#wgCityPanelTitle')).toContainText('Ironhold Outpost');
    await page.click('#wgCityPlotsGrid button[data-action="select-plot"][data-plot-index="1"]');
    await page.click('#wgCityPlotInspector button[data-action="queue-building"][data-building-id="hut"]');

    await expect(queuePanel).toContainText('Build Queue (2/3)');
    await expect(queuePanel).toContainText('Ironhold Outpost');
    const a2WoodWhilePending = await page.evaluate(() => window.WargameSimHost.state.world.cities['city_mcf_a2'].stockpile.wood);
    expect(a2WoodWhilePending).toBe(a2WoodInitial);

    // 4. Switch back to City A1, queue 2nd Hut on Plot 2 behind A2
    await cityA1Btn.click();
    await page.click('#wgCityPlotsGrid button[data-action="select-plot"][data-plot-index="2"]');
    await page.click('#wgCityPlotInspector button[data-action="queue-building"][data-building-id="hut"]');
    await expect(queuePanel).toContainText('Build Queue (3/3)');

    // 5. Advance clock 605s (MC-D1.3 Hut = 10m) via Dev Console -> A1 #1 finishes, A2 reaches head & is BLOCKED (insufficient local wood)
    await openDevConsoleTerminal(page);
    await runDevCommand(page, 'stepclock 605');
    await closeDevConsole(page);
    await expect(queuePanel).toContainText('[BLOCKED]');
    await expect(queuePanel).toContainText('Insufficient local stockpiles in Ironhold Outpost');

    // 6. Reorder funded A1 #2 ahead of blocked A2 -> A1 #2 starts immediately!
    const moveUpBtn = queuePanel.locator('button[data-action="reorder-building-queue"][data-direction="up"]').first();
    await expect(moveUpBtn).toBeVisible();
    await moveUpBtn.click();
    await expect(queuePanel.locator('[data-queue-status="building"]')).toContainText('Oakhaven Bastion');

    // 7. Advance clock 8h (28800s) -> A1 #2 finishes and A2 produces enough local wood (5/hr subsistence -> 40W/20S) to auto-start & complete Hut Lv1
    await openDevConsoleTerminal(page);
    await runDevCommand(page, 'stepclock 28800');
    await closeDevConsole(page);

    // Negative command boundary check: foreign city mutation rejected without side effects
    const boundaryCheck = await page.evaluate(() => {
      const b1Before = window.WargameSimHost.state.world.cities['city_mcf_b1'].stockpile.wood;
      const foreignRes = window.WargameApp.dispatchPlayerCommand({
        type: 'CMD_QUEUE_BUILDING',
        scope: { cityId: 'city_mcf_b1' },
        payload: { plotIndex: 1, buildingId: 'hut' }
      });
      const ambiguousRes = window.WargameApp.dispatchPlayerCommand({
        type: 'CMD_QUEUE_BUILDING',
        payload: { plotIndex: 3, buildingId: 'hut' }
      });
      const b1After = window.WargameSimHost.state.world.cities['city_mcf_b1'].stockpile.wood;
      const proj = window.WargameApp.getViewProjection('owned_cities');
      const projA1 = window.WargameApp.getViewProjection('city', 'city_1');
      const projA2 = window.WargameApp.getViewProjection('city', 'city_mcf_a2');
      const a1Plot1 = projA1.ok ? projA1.data.city.plots.find((p) => p.plotIndex === 1) : null;
      const a2Plot1 = projA2.ok ? projA2.data.city.plots.find((p) => p.plotIndex === 1) : null;
      return {
        foreignOk: foreignRes.ok,
        foreignCode: foreignRes.code,
        ambiguousOk: ambiguousRes.ok,
        ambiguousCode: ambiguousRes.code,
        b1Unchanged: b1Before === b1After,
        a1HutLvl: window.WargameSimHost.state.world.cities['city_1'].buildings.hut || 0,
        a2HutLvl: window.WargameSimHost.state.world.cities['city_mcf_a2'].buildings.hut || 0,
        projOwnedCount: proj.ok ? proj.data.ownedCities.length : -1,
        projSpendable: proj.ok ? proj.data.empireAggregateStockpile.spendable : true,
        a1Plot1Clean: Boolean(a1Plot1 && a1Plot1.state === 'built' && a1Plot1.queueStatus === null),
        a2Plot1Clean: Boolean(a2Plot1 && a2Plot1.state === 'built' && a2Plot1.queueStatus === null),
        a2StaleUnderConst: projA2.ok ? projA2.data.city.plots.filter((p) => p.state === 'under_construction').length : -1
      };
    });
    expect(boundaryCheck.foreignOk).toBe(false);
    expect(boundaryCheck.foreignCode).toBe('OWNERSHIP_MISMATCH');
    expect(boundaryCheck.ambiguousOk).toBe(false);
    expect(boundaryCheck.ambiguousCode).toBe('INVALID_SCOPE');
    expect(boundaryCheck.b1Unchanged).toBe(true);
    expect(boundaryCheck.a1HutLvl).toBeGreaterThanOrEqual(1);
    expect(boundaryCheck.a2HutLvl).toBeGreaterThanOrEqual(1);
    expect(boundaryCheck.projOwnedCount).toBe(2);
    expect(boundaryCheck.projSpendable).toBe(false);
    expect(boundaryCheck.a1Plot1Clean).toBe(true);
    expect(boundaryCheck.a2Plot1Clean).toBe(true);
    expect(boundaryCheck.a2StaleUnderConst).toBe(0);

    // 8. Reload persistence check
    await page.reload();
    await expect(page.locator('#wgTitleScreenOverlay')).toBeVisible();
    await page.click('button[data-action="continue-campaign"]');
    await expect(page.locator('#wgCampaignWorkspace')).toBeVisible();

    const postReload = await page.evaluate(() => {
      const w = window.WargameSimHost.state.world;
      return {
        cityCount: Object.keys(w.cities || {}).length,
        a1Hut: w.cities['city_1'].buildings.hut || 0,
        a2Hut: w.cities['city_mcf_a2'].buildings.hut || 0
      };
    });
    expect(postReload.cityCount).toBe(3);
    expect(postReload.a1Hut).toBeGreaterThanOrEqual(1);
    expect(postReload.a2Hut).toBeGreaterThanOrEqual(1);
  });
});
