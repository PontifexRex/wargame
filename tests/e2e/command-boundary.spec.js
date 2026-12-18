import fs from 'node:fs';
import { test, expect, startNewCampaign, foundCity, runDevCommand, closeDevConsole } from './helpers/fixtures.js';

test.describe('Workflow 5 (AT-F02.1): Command Boundary, Privileged Denial, Dev Portal & Repeat-Safe Scenarios', () => {
  test('verifies scenario list/repeat-safety, Dev Portal privileged commands, and fail-closed player denial with zero state mutation', async ({ page }) => {
    fs.mkdirSync('test-results/at-f02-1', { recursive: true });

    await startNewCampaign(page, { houseName: 'House Authority', seedCode: 'STAR-7777' });
    await foundCity(page);

    // 1. Inspect scenario list and run setup_research_ready twice via Dev Console to verify repeat-safety
    const listFb = await runDevCommand(page, 'scenario list');
    expect(listFb).toContain('setup_training_guild');

    const run1Fb = await runDevCommand(page, 'scenario run setup_research_ready');
    expect(run1Fb).toContain('setup_research_ready');
    const afterRun1 = await page.evaluate(() => {
      const w = window.WargameSimHost.state.world;
      const city = w.cities[w.activeCityId];
      const txs = (w.progression && w.progression.currencyLedger && Array.isArray(w.progression.currencyLedger.transactions))
        ? w.progression.currencyLedger.transactions
        : [];
      const scenTxCount = txs.filter((tx) => tx && tx.source === 'scenario_setup_research_ready').length;
      return { gold: city.stockpile.gold, scenTxCount };
    });
    expect(afterRun1.gold).toBeGreaterThanOrEqual(200);
    expect(afterRun1.scenTxCount).toBe(1);

    const run2Fb = await runDevCommand(page, 'scenario run setup_research_ready');
    expect(run2Fb).toContain('setup_research_ready');
    const afterRun2 = await page.evaluate(() => {
      const w = window.WargameSimHost.state.world;
      const city = w.cities[w.activeCityId];
      const txs = (w.progression && w.progression.currencyLedger && Array.isArray(w.progression.currencyLedger.transactions))
        ? w.progression.currencyLedger.transactions
        : [];
      const scenTxCount = txs.filter((tx) => tx && tx.source === 'scenario_setup_research_ready').length;
      return { gold: city.stockpile.gold, scenTxCount };
    });
    expect(afterRun2.gold).toBe(afterRun1.gold);
    expect(afterRun2.scenTxCount).toBe(afterRun1.scenTxCount);
    await closeDevConsole(page);

    // 2. Verify legacy Dev Portal is retired and single consolidated Developer Console handles stockpiles & configs via PRIV_*
    await expect(page.locator('#wgBtnDevPortal')).toHaveCount(0);
    await expect(page.locator('#wgDevPortalModal')).toHaveCount(0);
    const woodBeforePortal = await page.evaluate(() => {
      const w = window.WargameSimHost.state.world;
      return w.cities[w.activeCityId].stockpile.wood;
    });
    await page.click('#wgBtnDevConsole');
    await expect(page.locator('#wgDevConsoleDrawer')).toBeVisible();
    await page.locator('#wgDevConsoleTabs button[data-dev-tab="world"]').click();
    const addWoodBtn = page.locator('#wgDevConsolePanelBody button[data-dev-act="resource-delta"][data-key="wood"][data-val="100"]').first();
    await expect(addWoodBtn).toBeVisible();
    await addWoodBtn.click();

    const woodAfterPortal = await page.evaluate(() => {
      const w = window.WargameSimHost.state.world;
      return w.cities[w.activeCityId].stockpile.wood;
    });
    expect(woodAfterPortal).toBe(woodBeforePortal + 100);
    // Also confirm migrated Config & Audit tab is present in the single consolidated console
    await page.locator('#wgDevConsoleTabs button[data-dev-tab="config"]').click();
    await expect(page.locator('#wgDevConsolePanelBody')).toContainText('Live Config Registry');
    await closeDevConsole(page);

    // 3. Representative fail-closed denials through player command boundary with exact before/after state equality
    const denialResults = await page.evaluate(() => {
      const snapBefore = JSON.stringify(window.WargameSimHost.state);
      const rPriv = window.WargameApp.dispatchPlayerCommand({
        type: 'PRIV_ADJUST_RESOURCE',
        payload: { resourceId: 'gold', delta: 5000 }
      });
      const rForged = window.WargameApp.dispatchPlayerCommand({
        type: 'PRIV_GRANT_RP',
        role: 'dev_operator',
        allowPrivilegedCommands: true,
        payload: { currencyId: 'rp_general', amount: 999 }
      });
      const rUnknown = window.WargameApp.dispatchPlayerCommand({
        type: 'CMD_SPOOFED_UNKNOWN',
        payload: {}
      });
      const rMismatch = window.WargameApp.dispatchPlayerCommand({
        type: 'CMD_SWITCH_VIEW',
        domain: 'privileged',
        payload: { view: 'city' }
      });
      const snapAfter = JSON.stringify(window.WargameSimHost.state);
      return {
        rPriv,
        rForged,
        rUnknown,
        rMismatch,
        stateIdentical: snapBefore === snapAfter
      };
    });

    expect(denialResults.rPriv.ok).toBe(false);
    expect(denialResults.rPriv.code).toBe('PRIVILEGE_DENIED');
    expect(denialResults.rForged.ok).toBe(false);
    expect(denialResults.rForged.code).toBe('FORGED_AUTHORITY_IN_REQUEST');
    expect(denialResults.rUnknown.ok).toBe(false);
    expect(denialResults.rUnknown.code).toBe('UNKNOWN_COMMAND_TYPE');
    expect(denialResults.rMismatch.ok).toBe(false);
    expect(denialResults.rMismatch.code).toBe('DOMAIN_TYPE_MISMATCH');
    expect(denialResults.stateIdentical).toBe(true);

    // 4. AT-F02.2: Read-only projection invariants, immutability, feature flags & no raw router leak
    const projAndFlags = await page.evaluate(() => {
      const cityProj = window.WargameApp.getViewProjection('city');
      const owProj = window.WargameApp.getViewProjection('overworld');
      const flags = window.WargameApp.getFeatureFlags();
      const goldBeforeMut = window.WargameSimHost.state.world.cities[window.WargameSimHost.state.world.activeCityId].stockpile.gold;
      if (cityProj && cityProj.ok && cityProj.data && cityProj.data.city && cityProj.data.city.stockpile) {
        cityProj.data.city.stockpile.gold = 9999999;
      }
      const goldAfterMut = window.WargameSimHost.state.world.cities[window.WargameSimHost.state.world.activeCityId].stockpile.gold;
      return {
        cityOk: Boolean(cityProj && cityProj.ok && cityProj.data && cityProj.data.city && Array.isArray(cityProj.data.city.plots)),
        owOk: Boolean(owProj && owProj.ok && owProj.data && Array.isArray(owProj.data.tiles)),
        mutatedLive: goldAfterMut !== goldBeforeMut,
        hasRawRouter: window.WargameApp.appCommandRouter !== undefined,
        hasDispatchCmd: window.WargameApp.dispatchCommand !== undefined,
        flagsHasDevTools: typeof flags.dev_tools_enabled === 'boolean',
        flagsNoFogBypass: flags.projection_strict_fog === undefined
      };
    });
    expect(projAndFlags.cityOk).toBe(true);
    expect(projAndFlags.owOk).toBe(true);
    expect(projAndFlags.mutatedLive).toBe(false);
    expect(projAndFlags.hasRawRouter).toBe(false);
    expect(projAndFlags.hasDispatchCmd).toBe(false);
    expect(projAndFlags.flagsHasDevTools).toBe(true);
    expect(projAndFlags.flagsNoFogBypass).toBe(true);
  });
});
