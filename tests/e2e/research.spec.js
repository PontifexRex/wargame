import { test, expect, startNewCampaign, foundCity, runDevCommand, closeDevConsole } from './helpers/fixtures.js';

test.describe('Workflow 2: Dev Console RP Grant & Research Start', () => {
  test('grants RP via Dev Console, starts research via Research Hub, verifies active state & reload persistence', async ({ page }) => {
    await startNewCampaign(page, { houseName: 'House Scholaria', seedCode: 'STAR-7777' });
    await foundCity(page);

    // Use real Dev Console terminal to grant General RP & Gold
    const rpFeedback = await runDevCommand(page, 'rp grant rp_general 10');
    expect(rpFeedback).toContain('rp_general');
    const goldFeedback = await runDevCommand(page, 'resource gold 200');
    expect(goldFeedback.toLowerCase()).toContain('gold');
    await closeDevConsole(page);

    const beforeState = await page.evaluate(() => {
      const s = window.WargameSimHost.state;
      const city = s.world.cities[s.world.activeCityId];
      const ledger = s.world.progression && s.world.progression.currencyLedger;
      return {
        gold: city.stockpile.gold,
        ledgerEntries: ledger && Array.isArray(ledger.transactions) ? ledger.transactions.length : 0
      };
    });
    expect(beforeState.gold).toBeGreaterThanOrEqual(200);
    expect(beforeState.ledgerEntries).toBeGreaterThan(0);

    // Open Research Hub via header button
    await page.click('#wgBtnResearchHub');
    await expect(page.locator('#wgResearchModal')).toBeVisible();

    // Select General Knowledge tree card
    const generalTreeBtn = page.locator('#wgResearchBody button', { hasText: /General Knowledge/i }).first();
    await expect(generalTreeBtn).toBeVisible();
    await generalTreeBtn.click();

    // Start Tier 1 research item (GEN_SCHOLAR_001 is selected by default or selectable)
    const startBtn = page.locator('#wgResearchBody button', { hasText: /Start Research/i }).first();
    await expect(startBtn).toBeVisible();
    await expect(startBtn).toBeEnabled();
    await startBtn.click();

    // Verify UI reflects active research & read-only engine state confirms active queue + gold deduction
    await expect(page.locator('#wgResearchBody')).toContainText(/In Progress|Active|Cancel/i);

    const afterState = await page.evaluate(() => {
      const s = window.WargameSimHost.state;
      const city = s.world.cities[s.world.activeCityId];
      const rq = (s.world.progression && s.world.progression.researchQueue) || { activeItems: [] };
      const activeJobs = Array.isArray(rq.activeItems) ? rq.activeItems : [];
      return {
        gold: city.stockpile.gold,
        activeJobCount: activeJobs.length,
        activeItemId: activeJobs[0] ? activeJobs[0].researchItemId : null
      };
    });
    expect(afterState.activeJobCount).toBe(1);
    expect(afterState.activeItemId).toBe('GEN_SCHOLAR_001');
    expect(afterState.gold).toBeLessThan(beforeState.gold);

    // Reload and verify active research persists
    await page.reload();
    await page.click('button[data-action="continue-campaign"]');
    await expect(page.locator('#wgCampaignWorkspace')).toBeVisible();
    await page.click('#wgBtnResearchHub');
    await expect(page.locator('#wgResearchModal')).toBeVisible();
    const persistedActive = await page.evaluate(() => {
      const rq = (window.WargameSimHost.state.world.progression && window.WargameSimHost.state.world.progression.researchQueue) || { activeItems: [] };
      return (rq.activeItems || []).some((a) => a && a.researchItemId === 'GEN_SCHOLAR_001');
    });
    expect(persistedActive).toBe(true);
  });
});
