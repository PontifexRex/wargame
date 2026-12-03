import { test, expect, startNewCampaign, foundCity, runDevCommand, closeDevConsole } from './helpers/fixtures.js';

test.describe('Workflow 4: Real Dungeon Adventure Round-Trip', () => {
  test('enters real dungeon with eligible hero, performs tactical actions, returns to strategy, and preserves hero state across reload', async ({ page }) => {
    await startNewCampaign(page, { houseName: 'House Delver', seedCode: 'STAR-7777' });
    await foundCity(page);

    // Controlled setup via existing Dev Console command: recruit eligible Bruiser hero
    await runDevCommand(page, 'recruit bruiser "Aldric"');
    await closeDevConsole(page);

    // Switch to Overworld and position recruited hero party at the nearest dungeon entrance POI (clear any blocking guard for deterministic test access)
    await page.locator('#wgCityMapDock button', { hasText: /World/i }).click();
    await expect(page.locator('#wgPanelOverworld')).toBeVisible();

    const targetPoiId = await page.evaluate(() => {
      const w = window.WargameSimHost.state.world;
      const ow = w.overworld;
      const hero = w.heroes[0];
      const unit = ow.units.find((u) => u && u.leaderHeroId === hero.id);
      const poi = ow.pois.find((p) => p && p.type === 'dungeon_entrance');
      if (Array.isArray(ow.militaryTargets)) {
        ow.militaryTargets.forEach((mt) => { if (mt) mt.status = 'cleared'; });
      }
      if (unit && poi) {
        unit.x = poi.x;
        unit.y = poi.y;
        ow.selectedUnitId = unit.id;
        window.WargameApp.syncWargameUI();
        return poi.id;
      }
      return null;
    });
    expect(targetPoiId).not.toBeNull();

    // Enter real dungeon via actual UI Enter Dungeon button
    const enterBtn = page.locator(`#wgSelectedUnitCard button[data-action="enter-dungeon"][data-poi-id="${targetPoiId}"]`);
    await expect(enterBtn).toBeVisible();
    await enterBtn.click();

    // Verify real integrated dungeon view & canvas opened
    await expect(page.locator('#wgDungeonContextView')).toBeVisible();
    await expect(page.locator('#dungeonCanvas')).toBeVisible();
    const dngBox = await page.locator('#dungeonCanvas').boundingBox();
    expect(dngBox).not.toBeNull();
    expect(dngBox.width).toBeGreaterThan(200);
    expect(dngBox.height).toBeGreaterThan(150);

    // Grant Recall Scroll & test gear in dungeon context via legitimate Dev Console commands
    const recallGrantFb = await runDevCommand(page, 'grant buy_recall');
    expect(recallGrantFb.toLowerCase()).toContain('granted');
    const wepGrantFb = await runDevCommand(page, 'grant buy_wep_1');
    expect(wepGrantFb.toLowerCase()).toContain('granted');
    await closeDevConsole(page);

    const recallBtnTextBefore = (await page.locator('#wgBtnDungeonRecall').textContent()) || '';
    const recallMatchBefore = recallBtnTextBefore.match(/\((\d+)\)/);
    const recallsBefore = recallMatchBefore ? parseInt(recallMatchBefore[1], 10) : 0;
    expect(recallsBefore).toBeGreaterThanOrEqual(1);

    // Execute real tactical dungeon controls (move attempts + wait turn)
    await page.locator('button[title="Move East [D]"]').click();
    await page.locator('button[title="Move South [S]"]').click();
    await page.locator('button[title="Wait Turn [Space]"]').click();

    // Verify turn counter advanced and dungeon chronicle populated
    const turnText = (await page.locator('#wgDungeonTurnText').textContent()) || '';
    const turnNum = parseInt(turnText.replace(/[^0-9]/g, ''), 10) || 0;
    expect(turnNum).toBeGreaterThanOrEqual(1);

    // Open and close Dungeon Inventory modal via real button to verify gear/pack projection
    await page.click('#wgBtnDungeonInventory');
    await expect(page.locator('#wgDungeonInventoryModal')).toBeVisible();
    await expect(page.locator('#wgDungeonInventoryBody')).not.toBeEmpty();
    await page.locator('#wgDungeonInventoryModal button', { hasText: /Close/i }).click();
    await expect(page.locator('#wgDungeonInventoryModal')).toBeHidden();

    // Return to Strategy Overworld via real Recall button
    await page.click('#wgBtnDungeonRecall');
    await expect(page.locator('#wgDungeonContextView')).toBeHidden();
    await expect(page.locator('#wgCampaignWorkspace')).toBeVisible();
    await expect(page.locator('#wgHeroesRosterList')).toContainText('Aldric');

    // Verify hero state persisted cleanly and Recall Scroll was legitimately consumed
    const afterReturn = await page.evaluate(() => {
      const h = window.WargameSimHost.state.world.heroes[0];
      return {
        name: h ? h.name : null,
        recalls: h && h.consumables ? h.consumables.recalls : -1,
        hasActiveDungeon: Boolean(window.WargameSimHost.state.activeDungeonSession),
        bagCount: h && Array.isArray(h.bagGear) ? h.bagGear.length : 0,
        hasWeapon: Boolean(h && h.equipment && h.equipment.weapon)
      };
    });
    expect(afterReturn.name).toBe('Aldric');
    expect(afterReturn.hasActiveDungeon).toBe(false);
    expect(afterReturn.recalls).toBe(recallsBefore - 1);
    expect(afterReturn.bagCount > 0 || afterReturn.hasWeapon).toBe(true);

    // Reload persistence verification
    await page.reload();
    await expect(page.locator('#wgContinueCampaignBox')).toBeVisible();
    await page.click('button[data-action="continue-campaign"]');
    await expect(page.locator('#wgHeroesRosterList')).toContainText('Aldric');
    const recallsAfterReload = await page.evaluate(() => {
      const h = window.WargameSimHost.state.world.heroes[0];
      return h && h.consumables ? h.consumables.recalls : -1;
    });
    expect(recallsAfterReload).toBe(afterReturn.recalls);
  });
});
