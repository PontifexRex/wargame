import fs from 'node:fs';
import { test, expect, startNewCampaign, foundCity, runDevCommand, closeDevConsole } from './helpers/fixtures.js';

test.describe('Workflow 4: Real Dungeon Adventure Round-Trip', () => {
  test('uses controlled scenario setup to enter real dungeon via UI, performs tactical actions, returns to strategy, and preserves hero state across reload', async ({ page }) => {
    fs.mkdirSync('test-results/at-f02-1', { recursive: true });

    await startNewCampaign(page, { houseName: 'House Delver', seedCode: 'STAR-7777' });
    await foundCity(page);

    // Controlled scenario setup via Dev Console (zero direct page.evaluate state writes)
    const scenFeedback = await runDevCommand(page, 'scenario run prepare_dungeon_entry');
    expect(scenFeedback).toContain('prepare_dungeon_entry');
    await closeDevConsole(page);

    // Switch to Overworld and click the actual UI Enter Dungeon button
    await page.locator('#wgCityMapDock button', { hasText: /World/i }).click();
    await expect(page.locator('#wgPanelOverworld')).toBeVisible();

    const enterBtn = page.locator('#wgSelectedUnitCard button[data-action="enter-dungeon"]').first();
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

    // Execute real tactical dungeon controls routed through dungeonCommandBus (incl. Shift+D corridor run)
    await page.locator('button[title="Move East [D]"]').click();
    await page.locator('button[title="Move South [S]"]').click();
    await page.locator('button[title="Wait Turn [Space]"]').click();
    await page.keyboard.press('Shift+KeyD');

    // AT-F02.2: Verify read-only dungeon projection inside active dungeon & immutability
    const dngProjCheck = await page.evaluate(() => {
      const p = window.WargameApp.getViewProjection('dungeon');
      const liveName = window.WargameApp.appContext ? window.WargameSimHost.state.world.heroes[0].name : null;
      if (p && p.ok && p.data && p.data.hero) {
        p.data.hero.name = 'TAMPERED_HERO';
      }
      return {
        ok: Boolean(p && p.ok && p.data && p.data.hero && Array.isArray(p.data.tiles)),
        isPracticeHall: Boolean(p && p.data && p.data.isPracticeHall),
        liveUnchanged: window.WargameSimHost.state.world.heroes[0].name === liveName
      };
    });
    expect(dngProjCheck.ok).toBe(true);
    expect(dngProjCheck.isPracticeHall).toBe(false);
    expect(dngProjCheck.liveUnchanged).toBe(true);

    const turnText = (await page.locator('#wgDungeonTurnText').textContent()) || '';
    const turnNum = parseInt(turnText.replace(/[^0-9]/g, ''), 10) || 0;
    expect(turnNum).toBeGreaterThanOrEqual(1);

    await page.screenshot({ path: 'test-results/at-f02-1/dungeon-roundtrip-active.png' });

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

    // Read-only invariant verification: hero state persisted & Recall Scroll legitimately consumed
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
