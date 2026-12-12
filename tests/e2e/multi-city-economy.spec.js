import { test, expect, startNewCampaign, foundCity, openDevConsoleTerminal, runDevCommand, closeDevConsole } from './helpers/fixtures.js';

test.describe('Workflow 12: MCF-02A.1 Visible Console, Equipment Market, Layout Stability, Readable Labels & Shared Queues', () => {
  test('verifies visible Dev Console scenarios, Equipment Market buy/sell in A1/A2, layout stability, readable City labels, shared Research queue, and reload persistence', async ({ page }) => {
    await startNewCampaign(page, {
      houseName: 'House Trade',
      worldName: 'Aethelgard Economy',
      seedCode: 'STAR-2026'
    });
    await foundCity(page);
    await expect(page.locator('#wgPanelCity')).toBeVisible();

    // 1. D01: Verify legacy Dev Portal guides directly to Developer Console, and visible Console exposes scenarios
    await page.click('#wgBtnDevPortal');
    await expect(page.locator('#wgDevPortalModal')).toBeVisible();
    const switchBtn = page.locator('#wgDevPortalBody button[data-action="switch-to-dev-console"]');
    await expect(switchBtn).toBeVisible();
    await switchBtn.click();
    await expect(page.locator('#wgDevPortalModal')).toBeHidden();
    await expect(page.locator('#wgDevConsoleDrawer')).toBeVisible();

    // Check World tab lists setup_multi_city_economy & setup_multi_city_foundation visibly
    await page.locator('#wgDevConsoleTabs button[data-dev-tab="world"]').click();
    await expect(page.locator('#wgDevConsolePanelBody')).toContainText('setup_multi_city_economy');
    await expect(page.locator('#wgDevConsolePanelBody')).toContainText('setup_multi_city_foundation');

    // Use visible Commands tab: scenario list -> scenario run setup_multi_city_economy (twice for repeat-safety!)
    await openDevConsoleTerminal(page);
    await runDevCommand(page, 'scenario list');
    await expect(page.locator('#wgDevConsoleOutput')).toContainText('setup_multi_city_economy');
    await expect(page.locator('#wgDevConsoleOutput')).toContainText('setup_multi_city_foundation');

    const setupFb1 = await runDevCommand(page, 'scenario run setup_multi_city_economy');
    expect(setupFb1).toContain('setup_multi_city_economy');
    const snapAfterRun1 = await page.evaluate(() => ({
      a1Gold: window.WargameSimHost.state.world.cities['city_1'].stockpile.gold,
      a2Gold: window.WargameSimHost.state.world.cities['city_mcf_a2'].stockpile.gold,
      a1VaultLen: window.WargameSimHost.state.world.cities['city_1'].storage.items.length
    }));

    const setupFb2 = await runDevCommand(page, 'scenario run setup_multi_city_economy');
    expect(setupFb2).toContain('setup_multi_city_economy');
    const snapAfterRun2 = await page.evaluate(() => ({
      a1Gold: window.WargameSimHost.state.world.cities['city_1'].stockpile.gold,
      a2Gold: window.WargameSimHost.state.world.cities['city_mcf_a2'].stockpile.gold,
      a1VaultLen: window.WargameSimHost.state.world.cities['city_1'].storage.items.length
    }));
    expect(snapAfterRun2.a1Gold).toBe(snapAfterRun1.a1Gold);
    expect(snapAfterRun2.a2Gold).toBe(snapAfterRun1.a2Gold);
    expect(snapAfterRun2.a1VaultLen).toBe(snapAfterRun1.a1VaultLen);
    await closeDevConsole(page);

    const selectorBar = page.locator('#wgCitySelectorBar');
    await expect(selectorBar).toBeVisible();
    await expect(selectorBar).toContainText('Oakhaven Bastion');
    await expect(selectorBar).toContainText('Ironhold Outpost');
    await expect(selectorBar).not.toContainText('Valkyr Rival Keep');

    // MCF-02A.2: Verify scenario-created Trial Mage has canonical metadata (NO 'undefined') and canonical portrait/badge
    const rosterList = page.locator('#wgHeroesRosterList');
    await expect(rosterList).toContainText('Trial Mage');
    await expect(rosterList).toContainText('Lv 1 Mage');
    await expect(rosterList).not.toContainText('undefined');
    await expect(rosterList.locator('[data-hero-avatar]').first()).toBeVisible();

    const cityA1Btn = selectorBar.locator('button[data-action="select-city"]', { hasText: 'Oakhaven Bastion' });
    const cityA2Btn = selectorBar.locator('button[data-action="select-city"]', { hasText: 'Ironhold Outpost' });

    // 2. D04: Capture real browser screenshots of Isometric Canvas city building labels (A1 back-row Dwarven Smeltery + zoom + A2)
    await cityA1Btn.click();
    const isoCanvas = page.locator('#wgCityIsoCanvas');
    await expect(isoCanvas).toBeVisible();
    // Select back-row Dwarven Smeltery (plot 1) via flat grid then switch back to Isometric view so its label draws over foreground tiles
    await page.click('#wgBtnCityProjectionToggle');
    await expect(page.locator('#wgCityPlotsGrid')).toBeVisible();
    await page.click('#wgCityPlotsGrid button[data-action="select-plot"][data-plot-index="1"]');
    await page.click('#wgBtnCityProjectionToggle');
    await expect(isoCanvas).toBeVisible();
    // Exercise zoom on Isometric Canvas and capture readable unoccluded Dwarven Smeltery Lv 1 & Meeting Hall Lv 1 labels
    const isoBox = await isoCanvas.boundingBox();
    expect(isoBox).not.toBeNull();
    await page.mouse.move(isoBox.x + isoBox.width * 0.5, isoBox.y + isoBox.height * 0.5);
    await page.mouse.wheel(0, -120);
    await page.screenshot({ path: 'test-results/mcf02a1-city-labels-a1.png', fullPage: false });
    // Reset zoom gently and switch to City A2 (Ironhold Outpost)
    await page.mouse.wheel(0, 120);
    await cityA2Btn.click();
    await expect(page.locator('#wgCityPanelTitle')).toContainText('Ironhold Outpost');
    await page.screenshot({ path: 'test-results/mcf02a1-city-labels-a2.png', fullPage: false });

    // Helper: enter a city building strictly via real flat-grid plot selection + inspector Enter button
    async function enterBuildingViaUi(cityId, buildingId) {
      const gridVisible = await page.locator('#wgCityPlotsGrid').isVisible();
      if (!gridVisible) {
        await page.click('#wgBtnCityProjectionToggle');
        await expect(page.locator('#wgCityPlotsGrid')).toBeVisible();
      }
      const plotIdx = await page.evaluate(({ cid, bid }) => {
        const c = window.WargameSimHost.state.world.cities[cid];
        const pl = (c && c.plots || []).find((p) => p && p.buildingId === bid);
        return pl ? pl.plotIndex : -1;
      }, { cid: cityId, bid: buildingId });
      expect(plotIdx).toBeGreaterThanOrEqual(0);
      await page.click(`#wgCityPlotsGrid button[data-action="select-plot"][data-plot-index="${plotIdx}"]`);
      const enterBtn = page.locator('#wgCityPlotInspector button', { hasText: /Enter/i }).first();
      await expect(enterBtn).toBeVisible();
      await enterBtn.click();
      await expect(page.locator('#wgPanelGuild')).toBeVisible();
    }

    // 3. D02 + D03 + MCF-02A.2: Enter A1 Market via real UI, verify rich reusable Merchant UI
    //    (Hero-default inventory, explicit City Vault toggle, sort/filter/inspect/compare, Keep-Lock, layout stability)
    await cityA1Btn.click();
    await enterBuildingViaUi('city_1', 'market_post');
    const facilityStage = page.locator('#wgPanelGuild');
    const marketStageEl = facilityStage.locator('[data-building-stage="market_post"]');
    await expect(marketStageEl).toBeVisible();
    await expect(facilityStage).toContainText('Equipment Market — Oakhaven Bastion (Lv 2)');
    // Default inventory is the physically present hero (Trial Mage), with explicit City Vault toggle beside it
    await expect(facilityStage.locator('button[data-action="merchant-target-hero"]')).toContainText('Trial Mage');
    await expect(facilityStage.locator('button[data-action="merchant-target-vault"]')).toContainText('City Vault');
    // Obsolete bulk resource trade buttons must NOT be present
    await expect(facilityStage).not.toContainText('Sell 20');
    await expect(facilityStage).not.toContainText('Buy 20');

    const boxBefore = await marketStageEl.boundingBox();
    expect(boxBefore).not.toBeNull();

    // Exercise directly accessible Sort (Rarity, Value, Type) & Category Filters (Armor, All)
    await facilityStage.locator('button[data-action="merchant-sort"][data-sort="rarity"]').click();
    const firstByRarity = await facilityStage.locator('[data-merchant-row="buy"]').first().getAttribute('data-item-id');
    expect(['buy_wep_3', 'buy_pick_4']).toContain(firstByRarity);
    await facilityStage.locator('button[data-action="merchant-filter"][data-filter="armor"]').click();
    await expect(facilityStage.locator('[data-merchant-row="buy"]')).toHaveCount(1);
    await facilityStage.locator('button[data-action="merchant-filter"][data-filter="all"]').click();
    await facilityStage.locator('button[data-action="merchant-sort"][data-sort="type"]').click();

    // Open Detailed Item Inspection & Equipped Comparison Drawer on Vespera Runeblade
    await facilityStage.locator('button[data-action="merchant-inspect"][data-mode="buy"][data-ref-id="buy_wep_1"]').click();
    const inspectDrawer = facilityStage.locator('[data-merchant-inspect="1"]');
    await expect(inspectDrawer).toBeVisible();
    await expect(inspectDrawer).toContainText('Attributes & Equipped Comparison');
    await expect(inspectDrawer).toContainText('Attack');
    await expect(inspectDrawer).toContainText('Trial Mage');
    await page.screenshot({ path: 'test-results/mcf02a2-merchant-inspect.png', fullPage: false });

    const beforeA1Mkt = await page.evaluate(() => {
      const c1 = window.WargameSimHost.state.world.cities['city_1'];
      const c2 = window.WargameSimHost.state.world.cities['city_mcf_a2'];
      const h = (window.WargameSimHost.state.world.heroes || [])[0];
      return {
        a1Gold: c1.stockpile.gold,
        a1VaultLen: c1.storage.items.length,
        heroBagLen: h && Array.isArray(h.bagGear) ? h.bagGear.length : 0,
        a2Gold: c2.stockpile.gold,
        a2VaultLen: c2.storage.items.length
      };
    });

    // Buy Vespera Runeblade (115g) right from Inspect Drawer -> delivers to Trial Mage's pack (default Hero inventory!)
    await inspectDrawer.locator('button[data-action="merchant-inspect-buy"][data-item-id="buy_wep_1"]').click();
    await expect(facilityStage.locator('[data-market-feedback="1"]')).toContainText('Purchased Vespera Runeblade');
    await expect(facilityStage.locator('[data-market-feedback="1"]')).toContainText('Trial Mage');
    await facilityStage.locator('button[data-action="merchant-close-inspect"]').click();

    // Switch to Sell tab on Hero pack, verify Keep-Lock disables Sell then unlock
    await facilityStage.locator('button[data-action="merchant-tab"][data-tab="sell"]').click();
    const boughtUidInBag = await page.evaluate(() => {
      const h = (window.WargameSimHost.state.world.heroes || [])[0];
      const it = (h && h.bagGear || []).find((g) => g && g.name === 'Vespera Runeblade');
      return it ? it.uid : null;
    });
    expect(boughtUidInBag).not.toBeNull();
    await facilityStage.locator(`button[data-action="merchant-toggle-lock"][data-item-uid="${boughtUidInBag}"]`).click();
    await expect(facilityStage.locator(`button[data-action="market-sell-equipment"][data-item-uid="${boughtUidInBag}"]`)).toBeDisabled();
    await facilityStage.locator(`button[data-action="merchant-toggle-lock"][data-item-uid="${boughtUidInBag}"]`).click();
    await expect(facilityStage.locator(`button[data-action="market-sell-equipment"][data-item-uid="${boughtUidInBag}"]`)).toBeEnabled();

    // Explicitly switch to City Vault (no silent redirect!) and sell Tarnished Vault Blade (+58g at Lv2)
    await facilityStage.locator('button[data-action="merchant-target-vault"]').click();
    await facilityStage.locator('button[data-action="market-sell-equipment"][data-item-uid="relic_scen_a1_blade"]').click();
    await expect(facilityStage.locator('[data-market-feedback="1"]')).toContainText('Sold Tarnished Vault Blade');

    // Switch back to Buy Stock tab for clean visual screenshot
    await facilityStage.locator('button[data-action="merchant-tab"][data-tab="buy"]').click();
    await page.screenshot({ path: 'test-results/mcf02a1-market-equipment.png', fullPage: false });

    // D03: Verify Market interior did not spontaneously resize across sort/filter/inspect/purchase/sale and sim clock ticks
    const boxAfterActions = await marketStageEl.boundingBox();
    expect(Math.abs(boxAfterActions.height - boxBefore.height)).toBeLessThanOrEqual(1);
    expect(Math.abs(boxAfterActions.width - boxBefore.width)).toBeLessThanOrEqual(1);

    await openDevConsoleTerminal(page);
    await runDevCommand(page, 'stepclock 10');
    await closeDevConsole(page);
    const boxAfterTick = await marketStageEl.boundingBox();
    expect(Math.abs(boxAfterTick.height - boxBefore.height)).toBeLessThanOrEqual(1);
    expect(Math.abs(boxAfterTick.width - boxBefore.width)).toBeLessThanOrEqual(1);

    const afterA1Mkt = await page.evaluate(() => {
      const c1 = window.WargameSimHost.state.world.cities['city_1'];
      const c2 = window.WargameSimHost.state.world.cities['city_mcf_a2'];
      const h = (window.WargameSimHost.state.world.heroes || [])[0];
      return {
        a1Gold: c1.stockpile.gold,
        heroBagNames: (h && h.bagGear || []).map((it) => it.name),
        a1VaultNames: c1.storage.items.map((it) => it.name),
        a2Gold: c2.stockpile.gold,
        a2VaultLen: c2.storage.items.length
      };
    });
    // Account for 10s of Meeting Hall production (+2g in both cities)
    expect(afterA1Mkt.a1Gold).toBeGreaterThanOrEqual(beforeA1Mkt.a1Gold - 115 + 58);
    expect(afterA1Mkt.heroBagNames).toContain('Vespera Runeblade');
    expect(afterA1Mkt.a1VaultNames).not.toContain('Vespera Runeblade');
    expect(afterA1Mkt.a1VaultNames).not.toContain('Tarnished Vault Blade');
    expect(afterA1Mkt.a2VaultLen).toBe(beforeA1Mkt.a2VaultLen);

    // Exit Market back to City via real UI button
    await facilityStage.locator('button', { hasText: /Exit to City/i }).click();
    await expect(page.locator('#wgPanelCity')).toBeVisible();

    // 4. Switch to A2 (Ironhold Outpost): Hero is NOT present -> default Hero inventory shows Hero Away (no silent redirect!)
    //    Explicitly switch to City Vault, sell A2 charm & buy Pickaxe locally, plus Smeltery
    await cityA2Btn.click();
    await enterBuildingViaUi('city_mcf_a2', 'market_post');
    await expect(facilityStage).toContainText('Equipment Market — Ironhold Outpost (Lv 1)');
    await expect(facilityStage.locator('button[data-action="merchant-target-hero"]')).toContainText('No Hero at Ironhold Outpost');
    await expect(facilityStage.locator('button[data-action="market-buy-equipment"][data-item-id="buy_pick_1"]')).toBeDisabled();

    // Explicitly switch to City Vault in A2
    await facilityStage.locator('button[data-action="merchant-target-vault"]').click();
    // A2 has ~42g (< 65g) -> Buy Pickaxe must be disabled; Vespera Runeblade must require Market Lv 2
    await expect(facilityStage.locator('button[data-action="market-buy-equipment"][data-item-id="buy_pick_1"]')).toBeDisabled();
    await expect(facilityStage.locator('button[data-action="market-buy-equipment"][data-item-id="buy_wep_1"]')).toContainText('Market Lv 2');

    // Switch to Sell tab, sell Ironhold Assay Charm (+25g) in A2 Vault -> switch to Buy Stock & buy Dwarven Steel Pickaxe (65g) locally!
    await facilityStage.locator('button[data-action="merchant-tab"][data-tab="sell"]').click();
    await facilityStage.locator('button[data-action="market-sell-equipment"][data-item-uid="relic_scen_a2_charm"]').click();
    await expect(facilityStage.locator('[data-market-feedback="1"]')).toContainText('Sold Ironhold Assay Charm');
    await facilityStage.locator('button[data-action="merchant-tab"][data-tab="buy"]').click();
    const buyPickA2 = facilityStage.locator('button[data-action="market-buy-equipment"][data-item-id="buy_pick_1"]');
    await expect(buyPickA2).toBeEnabled();
    await buyPickA2.click();
    await expect(facilityStage.locator('[data-market-feedback="1"]')).toContainText('Purchased Dwarven Steel Pickaxe');
    await facilityStage.locator('button', { hasText: /Exit to City/i }).click();

    // Smelt 2 Ingots in A2 via real UI
    const beforeA2Smelt = await page.evaluate(() => ({
      a1Ingots: window.WargameSimHost.state.world.cities['city_1'].stockpile.ingots,
      a2Ore: window.WargameSimHost.state.world.cities['city_mcf_a2'].stockpile.ore,
      a2Wood: window.WargameSimHost.state.world.cities['city_mcf_a2'].stockpile.wood,
      a2Ingots: window.WargameSimHost.state.world.cities['city_mcf_a2'].stockpile.ingots
    }));
    await enterBuildingViaUi('city_mcf_a2', 'smeltery');
    await expect(facilityStage).toContainText('Ore Refining Furnace — Ironhold Outpost');
    await facilityStage.locator('button[data-action="queue-crafting"][data-batches="1"]').click();
    // MC-D1.3: Smeltery is scheduled (60s per batch at Lv 1) — advance clock to complete batch
    await openDevConsoleTerminal(page);
    await runDevCommand(page, 'stepclock 65');
    await closeDevConsole(page);
    const afterA2Smelt = await page.evaluate(() => ({
      a1Ingots: window.WargameSimHost.state.world.cities['city_1'].stockpile.ingots,
      a2Ore: window.WargameSimHost.state.world.cities['city_mcf_a2'].stockpile.ore,
      a2Wood: window.WargameSimHost.state.world.cities['city_mcf_a2'].stockpile.wood,
      a2Ingots: window.WargameSimHost.state.world.cities['city_mcf_a2'].stockpile.ingots
    }));
    expect(afterA2Smelt.a2Ore).toBe(beforeA2Smelt.a2Ore - 5);
    expect(afterA2Smelt.a2Wood).toBeLessThanOrEqual(beforeA2Smelt.a2Wood - 5 + 1);
    expect(afterA2Smelt.a2Ingots).toBe(beforeA2Smelt.a2Ingots + 2);
    expect(afterA2Smelt.a1Ingots).toBe(beforeA2Smelt.a1Ingots);
    await facilityStage.locator('button', { hasText: /Exit to City/i }).click();

    // 5. MCF-02A.2: Recruit a Hero through actual visible Fighters Guild UI controls in multi-city mode
    await cityA1Btn.click();
    await enterBuildingViaUi('city_1', 'fighters_guild');
    await facilityStage.locator('button', { hasText: /Recruit/i }).first().click();
    const recruitBruiserBtn = facilityStage.locator('button[data-action="recruit-hero"][data-class-id="bruiser"]');
    await expect(recruitBruiserBtn).toBeVisible();
    await expect(recruitBruiserBtn).toBeEnabled();
    await recruitBruiserBtn.click();
    await expect(facilityStage.locator('[data-recruit-feedback="1"]')).toContainText('Queued');
    await expect(page.locator('#wgActiveQueuesList')).toContainText('Training:');
    await openDevConsoleTerminal(page);
    await runDevCommand(page, 'stepclock 65');
    await closeDevConsole(page);
    // Verify BOTH scenario-created Trial Mage AND normally recruited Bruiser display canonical metadata & portraits
    await expect(rosterList).toContainText('Trial Mage');
    await expect(rosterList).toContainText('Lv 1 Mage');
    await expect(rosterList).toContainText('Lv 1 Bruiser');
    await expect(rosterList).not.toContainText('undefined');
    await expect(rosterList.locator('[data-hero-avatar]')).toHaveCount(2);
    await expect.poll(async () => {
      return rosterList.locator('img[data-hero-avatar="img"]').first().evaluate((img) => Boolean(img && img.complete && img.naturalWidth > 0));
    }).toBe(true);
    await page.screenshot({ path: 'test-results/mcf02a2-guild-recruit-and-heroes.png', fullPage: false });
    await facilityStage.locator('button', { hasText: /Exit to City/i }).click();

    // 6. Shared Player Research Queue via real header button across A1 & A2
    await cityA1Btn.click();
    await page.click('#wgBtnResearchHub');
    const researchModal = page.locator('#wgResearchBody');
    await expect(researchModal).toBeVisible();
    await researchModal.locator('button', { hasText: /General Knowledge/i }).first().click();
    await expect(researchModal).toContainText('Shared Player Research Queue');
    const startResBtn = researchModal.locator('button', { hasText: 'Start Research' });
    await expect(startResBtn).toBeVisible();
    await startResBtn.click();
    await expect(researchModal).toContainText('Foundational Scholarship');
    await expect(researchModal).toContainText('Funded: Oakhaven Bastion');
    await researchModal.locator('button', { hasText: /Close/i }).first().click();

    await cityA2Btn.click();
    await page.click('#wgBtnResearchHub');
    await expect(researchModal).toContainText('Foundational Scholarship');
    await expect(researchModal).toContainText('Funded: Oakhaven Bastion');
    await expect(researchModal).toContainText('Selected Funding City: Ironhold Outpost');
    await researchModal.locator('button', { hasText: /Close/i }).first().click();

    // 6. Denied command boundary checks (obsolete bulk resource trade, foreign city, absent hero at A2)
    const boundaryCheck = await page.evaluate(() => {
      const hero = (window.WargameSimHost.state.world.heroes || [])[0];
      const denyBulk = window.WargameApp.dispatchPlayerCommand({
        type: 'CMD_MARKET_TRADE',
        scope: { cityId: 'city_1' },
        payload: { resourceId: 'wood', side: 'sell' }
      });
      const denyForeignBuy = window.WargameApp.dispatchPlayerCommand({
        type: 'CMD_MARKET_BUY_EQUIPMENT',
        scope: { cityId: 'city_mcf_b1' },
        payload: { itemId: 'buy_pick_1' }
      });
      const denyTrainA2 = window.WargameApp.dispatchPlayerCommand({
        type: 'CMD_START_HERO_TRAINING',
        scope: { cityId: 'city_mcf_a2' },
        payload: { heroId: hero ? hero.id : null, trainingDefinitionId: 'course_lore_weapon' }
      });
      return {
        bulkOk: denyBulk.ok,
        foreignBuyOk: denyForeignBuy.ok,
        trainA2Ok: denyTrainA2.ok
      };
    });
    expect(boundaryCheck.bulkOk).toBe(false);
    expect(boundaryCheck.foreignBuyOk).toBe(false);
    expect(boundaryCheck.trainA2Ok).toBe(false);

    // 7. Save & Reload persistence check
    await page.reload();
    await expect(page.locator('#wgTitleScreenOverlay')).toBeVisible();
    await page.click('button[data-action="continue-campaign"]');
    await expect(page.locator('#wgCampaignWorkspace')).toBeVisible();

    const postReload = await page.evaluate(() => {
      const proj = window.WargameApp.getViewProjection('progression');
      const c2 = window.WargameSimHost.state.world.cities['city_mcf_a2'];
      const h = (window.WargameSimHost.state.world.heroes || [])[0];
      return {
        heroHasBlade: Boolean(h && Array.isArray(h.bagGear) && h.bagGear.some((it) => it.name === 'Vespera Runeblade')),
        a2HasPick: c2.storage.items.some((it) => it.name === 'Dwarven Steel Pickaxe'),
        a2Ingots: c2.stockpile.ingots,
        activeResLen: proj.ok ? proj.data.researchQueue.activeItems.length : -1,
        fundingCityId: proj.ok && proj.data.researchQueue.activeItems[0] ? proj.data.researchQueue.activeItems[0].fundingCityId : null
      };
    });
    expect(postReload.heroHasBlade).toBe(true);
    expect(postReload.a2HasPick).toBe(true);
    expect(postReload.a2Ingots).toBeGreaterThanOrEqual(2);
    expect(postReload.activeResLen).toBe(1);
    expect(postReload.fundingCityId).toBe('city_1');
  });
});
