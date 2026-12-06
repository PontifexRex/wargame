import { test, expect, startNewCampaign, foundCity, runDevCommand, closeDevConsole } from './helpers/fixtures.js';

test.describe('Workflow 7 (AE-01): Unified Ability & Item Quick Slots + Generalized Use Item Picker', () => {
  test('verifies Use Item picker, cancel without cost, mixed ability+item quick slots [1-4], depletion/replenishment, clear/reload & 3D compatibility', async ({ page }) => {
    await startNewCampaign(page, { houseName: 'House Quickslot', seedCode: 'STAR-7777' });
    await foundCity(page);

    // Prepare dungeon entry via controlled scenario preset
    await runDevCommand(page, 'scenario run prepare_dungeon_entry');
    await closeDevConsole(page);

    // Enter real dungeon
    await page.evaluate(() => {
      const ow = window.WargameSimHost.state.world.overworld;
      const party = ow.units.find((u) => u && u.alive && u.unitType === 'hero_party');
      const poi = ow.pois.find((p) => p && p.type === 'dungeon_entrance');
      window.WargameApp.appContext.enterDungeon({ unitId: party.id, poiId: poi.id });
    });
    await expect(page.locator('#wgDungeonContextView')).toBeVisible();

    // Grant 2 Healing Tonics and 1 Recall Scroll via canonical Dev Console grant command
    await runDevCommand(page, 'grant buy_heal');
    await runDevCommand(page, 'grant buy_heal');
    await runDevCommand(page, 'grant buy_recall');
    await closeDevConsole(page);

    // 1. Open Use Item picker via button click -> verify carried items listed -> Cancel via Escape with zero turn/item cost
    const turnBeforePicker = await page.evaluate(() => window.WargameApp.getViewProjection('dungeon').data.turn);
    await page.click('#wgBtnDungeonTonic');
    await expect(page.locator('#wgDungeonUseItemPanel')).toBeVisible();
    await expect(page.locator('#wgDungeonUseItemPanel')).toContainText('Healing Tonic');
    await expect(page.locator('#wgDungeonUseItemPanel')).toContainText('Astral Recall Scroll');

    await page.keyboard.press('Escape');
    await expect(page.locator('#wgDungeonUseItemPanel')).toBeHidden();
    const turnAfterCancel = await page.evaluate(() => window.WargameApp.getViewProjection('dungeon').data.turn);
    expect(turnAfterCancel).toBe(turnBeforePicker);

    // 2. Re-open Use Item picker via [H], assign Healing Tonic to Slot 3 (S3), close picker
    await page.keyboard.press('h');
    await expect(page.locator('#wgDungeonUseItemPanel')).toBeVisible();
    const s3Btn = page.locator('#wgDungeonUseItemPanel button', { hasText: 'S3' }).first();
    await s3Btn.click();
    await page.keyboard.press('Escape');

    // Verify Slot 3 displays Healing Tonic ×2 in Quick Slots [1-4]
    const slot3El = page.locator('#wgDungeonSkillCard button[data-quick-slot="2"]');
    await expect(slot3El).toContainText('Healing Tonic');
    await expect(slot3El).toContainText('×2');

    // 3. Lower hero HP via canonical Dev Console vitals helper, then activate Slot 3 via keyboard key '3'
    await page.evaluate(() => {
      window.WargameApp.devConsole.adjustHeroVitals('hp', 0, 40);
    });
    const beforeKey3 = await page.evaluate(() => {
      const p = window.WargameApp.getViewProjection('dungeon').data;
      return { hp: p.hero.hp, turn: p.turn };
    });
    await page.keyboard.press('3');
    const afterKey3 = await page.evaluate(() => {
      const p = window.WargameApp.getViewProjection('dungeon').data;
      return { hp: p.hero.hp, turn: p.turn };
    });
    expect(afterKey3.hp).toBeGreaterThan(beforeKey3.hp);
    expect(afterKey3.turn).toBe(beforeKey3.turn + 1);
    await expect(slot3El).toContainText('×1');

    // 4. Lower HP again, open Use Item picker via [H], click Use on Healing Tonic -> depletes to ×0
    await page.evaluate(() => {
      window.WargameApp.devConsole.adjustHeroVitals('hp', 0, 40);
    });
    await page.keyboard.press('h');
    await expect(page.locator('#wgDungeonUseItemPanel')).toBeVisible();
    await page.click('#wgDungeonUseItemPanel button[data-action="use-item-healing_tonic"]');
    await expect(page.locator('#wgDungeonUseItemPanel')).toBeHidden();

    // Slot 3 MUST persist at ×0 / Depleted! Pressing '3' while depleted must NOT advance turn or heal
    await expect(slot3El).toContainText('Healing Tonic');
    await expect(slot3El).toContainText('×0');
    await expect(slot3El).toContainText('Depleted');

    await page.evaluate(() => {
      window.WargameApp.devConsole.adjustHeroVitals('hp', 0, 40);
    });
    const beforeDepletedKey3 = await page.evaluate(() => {
      const p = window.WargameApp.getViewProjection('dungeon').data;
      return { hp: p.hero.hp, turn: p.turn };
    });
    await page.keyboard.press('3');
    const afterDepletedKey3 = await page.evaluate(() => {
      const p = window.WargameApp.getViewProjection('dungeon').data;
      return { hp: p.hero.hp, turn: p.turn };
    });
    expect(afterDepletedKey3.hp).toBe(beforeDepletedKey3.hp);
    expect(afterDepletedKey3.turn).toBe(beforeDepletedKey3.turn);

    // 5. Replenish 1 Healing Tonic -> Slot 3 automatically restores ×1 / Ready!
    await runDevCommand(page, 'grant buy_heal');
    await closeDevConsole(page);
    await expect(slot3El).toContainText('×1');
    await expect(slot3El).toContainText('Ready');

    // 6. Activate an assigned Ability via keyboard key '2' (Brace) alongside item slot
    const turnBeforeAb = await page.evaluate(() => window.WargameApp.getViewProjection('dungeon').data.turn);
    await page.keyboard.press('2');
    const turnAfterAb = await page.evaluate(() => window.WargameApp.getViewProjection('dungeon').data.turn);
    expect(turnAfterAb).toBeGreaterThan(turnBeforeAb);

    // 7. Verify renderer-independent compatibility with experimental Three.js 3D seam
    const threeOk = await page.evaluate(async () => {
      window.WargameApp.handleSetExperimentalRendererSeam(true);
      const res = await window.WargameApp.handleSetExperimentalRendererMode('three_3d');
      await new Promise((r) => setTimeout(r, 200));
      return Boolean(res && res.ok);
    });
    expect(threeOk).toBe(true);
    await expect(slot3El).toContainText('Healing Tonic');
    await expect(slot3El).toContainText('×1');
    await page.evaluate(() => {
      window.WargameApp.handleSetExperimentalRendererSeam(false);
    });

    // 8. Reload persistence: return to overworld/save, reload page, continue campaign, verify Slot 3 item assignment survived!
    await page.evaluate(() => {
      window.WargameSimHost.save();
    });
    await page.reload();
    await expect(page.locator('#wgContinueCampaignBox')).toBeVisible();
    await page.click('button[data-action="continue-campaign"]');
    await expect(page.locator('#wgDungeonContextView')).toBeVisible();
    await expect(page.locator('#wgDungeonSkillCard button[data-quick-slot="2"]')).toContainText('Healing Tonic');
  });
});
