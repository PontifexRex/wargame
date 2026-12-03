import { test, expect, startNewCampaign, foundCity, runDevCommand, closeDevConsole } from './helpers/fixtures.js';

test.describe('Workflow 3: Hero Training, Practice Hall Ability, Slot 1 Integrity & Reload Hygiene', () => {
  test('enrolls Cleave training, launches Practice Hall, uses explicit Cleave control, keeps Slot 1 unchanged, and reloads cleanly', async ({ page }) => {
    await startNewCampaign(page, { houseName: 'House Arena', seedCode: 'STAR-7777' });
    await foundCity(page);

    // Provide resources and recruit a Mage hero via existing Dev Console commands
    await runDevCommand(page, 'resource wood 300');
    await runDevCommand(page, 'resource stone 300');
    await runDevCommand(page, 'resource gold 500');
    await runDevCommand(page, 'recruit mage "Trial Mage"');
    await closeDevConsole(page);

    // Controlled precondition: ensure Fighters Guild Lv1 exists in the founded city (Dev Console has setup-forge, not yet setup-guilds)
    await page.evaluate(() => {
      const w = window.WargameSimHost.state.world;
      const city = w.cities[w.activeCityId];
      if (city) {
        city.buildings.fighters_guild = 1;
        const emptyPlot = (city.plots || []).find((p) => p && !p.buildingId);
        if (emptyPlot) {
          emptyPlot.buildingId = 'fighters_guild';
          emptyPlot.level = 1;
        }
        window.WargameSimHost.save();
        window.WargameApp.syncWargameUI();
      }
    });

    // Open Training Hub via header button
    await page.click('#wgBtnTrainingHub');
    await expect(page.locator('#wgTrainingModal')).toBeVisible();

    // Select Fighters Guild domain / course_cleave
    const cleaveBtn = page.locator('#wgTrainingBody button[data-course-id="course_cleave"]');
    if (!(await cleaveBtn.isVisible())) {
      const fightersTreeBtn = page.locator('#wgTrainingBody button', { hasText: /Fighters Guild/i }).first();
      if (await fightersTreeBtn.isVisible()) {
        await fightersTreeBtn.click();
      }
    }
    await expect(cleaveBtn).toBeVisible();
    await cleaveBtn.click();

    // Start Cleave course via real CTA button
    const startCourseBtn = page.locator('#wgTrainingBody button', { hasText: /Start Course/i }).first();
    await expect(startCourseBtn).toBeVisible();
    await expect(startCourseBtn).toBeEnabled();
    await startCourseBtn.click();

    // Close Training Hub modal before opening Dev Console from header, advance sim clock past 30s, then reopen Training Hub
    await page.locator('#wgTrainingBody button', { hasText: /Close/i }).first().click();
    await expect(page.locator('#wgTrainingModal')).toBeHidden();

    await runDevCommand(page, 'stepclock 35');
    await closeDevConsole(page);

    await page.click('#wgBtnTrainingHub');
    await expect(page.locator('#wgTrainingModal')).toBeVisible();

    // Launch Practice Hall via real UI button in Training Hub
    const launchPracticeBtn = page.locator('#wgTrainingBody button', { hasText: /Launch Practice Hall/i }).first();
    await expect(launchPracticeBtn).toBeVisible();
    await expect(launchPracticeBtn).toBeEnabled();
    await launchPracticeBtn.click();

    // Assert Practice Hall context, banner, explicit Cleave control, detail card, and [Q] Abilities label
    await expect(page.locator('#wgDungeonContextView')).toBeVisible();
    await expect(page.locator('#wgPracticeHallBanner')).toBeVisible();
    await expect(page.locator('#wgPracticeHallBanner')).toContainText('GUILD PRACTICE HALL');

    const trialBtn = page.locator('#wgBtnPracticeTrialAbility');
    await expect(trialBtn).toBeVisible();
    await expect(trialBtn).toContainText('Use Cleave');
    await expect(page.locator('#wgPracticeTrialDetails')).toBeVisible();
    await expect(page.locator('#wgPracticeTrialDetails')).toContainText('Cleave');
    await expect(page.locator('#wgBtnDungeonSkill')).toContainText('[Q] Abilities');

    // Record Quick Slot 1 before using trial Cleave
    const slot1Before = await page.evaluate(() => {
      const h = window.WargameSimHost.state.world.heroes[0];
      const slots = (h && h.quickSlots && h.quickSlots.tactical_dungeon) || [];
      return slots[0] || null;
    });
    const skillCardBefore = (await page.locator('#wgDungeonSkillCard').textContent()) || '';
    expect(skillCardBefore).not.toContain('Cleave');

    // Step east into melee range of the Practice Hall dummies, then click explicit Use Cleave control
    const moveEastBtn = page.locator('button[title="Move East [D]"]');
    for (let step = 0; step < 4; step += 1) {
      await moveEastBtn.click();
    }
    await trialBtn.click();

    // Verify Cleave actually struck Practice Dummies (visible banner progress & chronicle log) AND Slot 1 remained unchanged
    await expect(page.locator('#wgPracticeHallBanner')).toContainText(/\([1-4]\/4\)/);
    await expect(page.locator('#wgDungeonLog')).toContainText(/Cleave hit/i);
    const afterPractice = await page.evaluate(() => {
      const h = window.WargameSimHost.state.world.heroes[0];
      const slots = (h && h.quickSlots && h.quickSlots.tactical_dungeon) || [];
      return { slot1: slots[0] || null };
    });
    expect(afterPractice.slot1).toEqual(slot1Before);

    const skillCardAfter = (await page.locator('#wgDungeonSkillCard').textContent()) || '';
    expect(skillCardAfter).not.toContain('Cleave');

    // Reload hygiene: reload page mid-practice, resume campaign, verify no corrupted state or leaked Cleave
    await page.reload();
    await expect(page.locator('#wgContinueCampaignBox')).toBeVisible();
    await page.click('button[data-action="continue-campaign"]');
    await expect(page.locator('#wgCampaignWorkspace')).toBeVisible();

    const postReload = await page.evaluate(() => {
      const h = window.WargameSimHost.state.world.heroes[0];
      const slots = (h && h.quickSlots && h.quickSlots.tactical_dungeon) || [];
      const permLearned = (h && h.abilityAccess && h.abilityAccess.cleave && h.abilityAccess.cleave.sources) || [];
      return {
        slot1: slots[0] || null,
        hasPermanentCleave: permLearned.includes('learned') || permLearned.includes('class_default')
      };
    });
    expect(postReload.slot1).toEqual(slot1Before);
    expect(postReload.hasPermanentCleave).toBe(false);
  });
});
