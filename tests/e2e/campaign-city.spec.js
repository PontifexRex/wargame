import { test, expect, startNewCampaign, foundCity } from './helpers/fixtures.js';

test.describe('Workflow 1: Campaign Start, City Founding & View Switching', () => {
  test('starts new campaign, founds city, switches overworld/city views, and survives reload', async ({ page }) => {
    await startNewCampaign(page, {
      houseName: 'House Solis',
      worldName: 'Aethelgard Prime',
      seedCode: 'STAR-7777'
    });

    await expect(page.locator('#wgHeaderHouseName')).toHaveText('House Solis');
    await expect(page.locator('#wgHeaderPhaseBadge')).toContainText(/Phase I:/i);

    // Verify overworld canvas has real dimensions
    const owBox = await page.locator('#wgOverworldCanvas').boundingBox();
    expect(owBox).not.toBeNull();
    expect(owBox.width).toBeGreaterThan(200);
    expect(owBox.height).toBeGreaterThan(150);

    // Found city via real UI action button (automatically opens City view)
    await foundCity(page);
    await expect(page.locator('#wgPanelCity')).toBeVisible();
    await expect(page.locator('#wgPanelOverworld')).toBeHidden();
    await expect(page.locator('#wgCityPanelTitle')).toContainText('8x8');

    // Switch back to Overworld via City map dock button
    const toWorldBtn = page.locator('#wgCityMapDock button', { hasText: /World/i });
    await expect(toWorldBtn).toBeVisible();
    await toWorldBtn.click();
    await expect(page.locator('#wgPanelOverworld')).toBeVisible();
    await expect(page.locator('#wgPanelCity')).toBeHidden();

    // Switch back to City via Overworld map dock button
    const toCityBtn = page.locator('#wgOverworldMapDock button', { hasText: /City/i });
    await expect(toCityBtn).toBeVisible();
    await toCityBtn.click();
    await expect(page.locator('#wgPanelCity')).toBeVisible();
    await expect(page.locator('#wgPanelOverworld')).toBeHidden();

    // Read-only invariant assertion on founded city state
    const citySummary = await page.evaluate(() => {
      const w = window.WargameSimHost.state.world;
      const city = w.cities[w.activeCityId];
      return {
        phase: w.phase,
        cityCount: Object.keys(w.cities || {}).length,
        meetingHallLevel: city && city.buildings ? city.buildings.meeting_hall : 0
      };
    });
    expect(citySummary.cityCount).toBe(1);
    expect(citySummary.meetingHallLevel).toBeGreaterThanOrEqual(1);

    // Reload persistence check (isolated disposable localStorage)
    await page.reload();
    await expect(page.locator('#wgTitleScreenOverlay')).toBeVisible();
    await expect(page.locator('#wgContinueCampaignBox')).toBeVisible();
    await expect(page.locator('#wgSavedCampaignSummary')).toContainText('House Solis');

    await page.click('button[data-action="continue-campaign"]');
    await expect(page.locator('#wgTitleScreenOverlay')).toBeHidden();
    await expect(page.locator('#wgCampaignWorkspace')).toBeVisible();
    await expect(page.locator('#wgHeaderHouseName')).toHaveText('House Solis');
    await expect(page.locator('#wgHeaderPhaseBadge')).toContainText(/Phase II/i);
  });
});
