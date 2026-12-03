// Native Node.js Headless CLI Verification Runner for Aethelgard Wargame
// Execute via: node src/wargame/test/wargameCliRunner.js  OR  npm.cmd run test:rules:wargame
// Mirrors scripts/test-wargame.ps1 static gates, 74 named self-tests & full UI smoke suite.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStaticContractGates, installBrowserGlobals } from '../../test/nodeHarness.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..', '..', '..');

try {
  // Step 1: Static HTML DOM ID, window.WargameApp API, Golden Rule #7 & ES2017 Gates
  const gateStats = runStaticContractGates({
    htmlPath: path.join(rootDir, 'wargame.html'),
    domAndApiRoots: [path.join(rootDir, 'src', 'wargame')],
    extraStaticRoots: [
      path.join(rootDir, 'src', 'core'),
      path.join(rootDir, 'src', 'progression')
    ],
    mainPath: path.join(rootDir, 'src', 'wargame', 'main.js'),
    apiBlockRegex: /const WargameApp\s*=\s*\{([\s\S]*?)\n\};/,
    apiKeyRegex: /^\s*([a-zA-Z_$][a-zA-Z0-9_$]*)\s*:/gm,
    apiRefPattern: '[a-zA-Z_][a-zA-Z0-9_]*',
    apiGlobalName: 'WargameApp'
  });
  console.log(
    'Validated Wargame HTML DOM contract (' + gateStats.htmlIdCount + ' element IDs verified, 0 missing references)'
  );
  console.log(
    'Validated window.WargameApp API contract (' + gateStats.exportedApiCount + ' exports) & Golden Rule/ES2017 static gates'
  );

  // Step 2: Install isolated in-memory browser harness & bootstrap native ES modules
  const env = installBrowserGlobals({ htmlIds: gateStats.htmlIds, mode: 'wargame' });
  await import('../main.js');

  const app = globalThis.window.WargameApp;
  if (!app || typeof app.evaluateWargameSelfTests !== 'function') {
    throw new Error('Failed to initialize window.WargameApp API');
  }

  console.log('=== Aethelgard Wargame Automated Verification Suite (Native Node) ===');
  const results = app.evaluateWargameSelfTests();

  // Step 3: Full Headless UI Smoke Suite (exact parity with scripts/test-wargame.ps1)
  app.handleStartNewCampaignSubmit();
  app.handleSwitchView('overworld');
  app.handleStepOverworld(1, 0);
  app.handleSetSimSpeed(5);
  app.handleFoundCity();
  app.handleSwitchView('city');
  app.handleQueueBuilding(1, 'sawmill');

  const smokeCity = app.simHost.state.world && app.simHost.state.world.cities[app.simHost.state.world.activeCityId];
  if (smokeCity) {
    smokeCity.stockpile.gold = 500;
    smokeCity.stockpile.food = 500;
    smokeCity.stockpile.ore = 100;
    smokeCity.buildings.rangers_lodge = 1;
    smokeCity.buildings.apothecary = 1;
    app.simHost.dispatch({ type: 'CMD_RECRUIT_HERO', payload: { classId: 'scout', heroName: 'Smoke Pathfinder' } });
    app.simHost.stepClock(70000);
  }
  app.handleSwitchView('overworld');
  app.syncWargameUI();

  const smokeHero = (app.simHost.state.world && app.simHost.state.world.heroes && app.simHost.state.world.heroes[0]) || null;
  const smokeCdBefore = smokeHero ? JSON.stringify(smokeHero.abilityCooldownUntilSimMs || {}) : '{}';
  globalThis.window.dispatchEvent({ type: 'keydown', key: 'q', preventDefault: function() {}, target: { tagName: 'BODY', id: '' } });
  const sheetOpenedByQ = Boolean(app.simHost.state._openHeroSheetId);
  const sheetHtmlRendered = Boolean(globalThis.document.getElementById('wgSheetStatsGrid').innerHTML.indexOf('Abilities') !== -1);
  const smokeCdAfterOpen = smokeHero ? JSON.stringify(smokeHero.abilityCooldownUntilSimMs || {}) : '{}';
  globalThis.window.dispatchEvent({ type: 'keydown', key: 'q', preventDefault: function() {}, target: { tagName: 'BODY', id: '' } });
  const sheetClosedByQ = !app.simHost.state._openHeroSheetId;
  if (!sheetOpenedByQ || !sheetHtmlRendered || !sheetClosedByQ || smokeCdBefore !== smokeCdAfterOpen) {
    throw new Error('Smoke Hero Sheet / Overworld [Q] toggle failed (open=' + sheetOpenedByQ + ', html=' + sheetHtmlRendered + ', close=' + sheetClosedByQ + ')');
  }

  const smokeUnit = app.simHost.state.world && app.simHost.state.world.overworld && app.simHost.state.world.overworld.units.find(function(u) { return u && u.leaderHeroId === smokeHero.id; });
  const smokePoi = app.simHost.state.world && app.simHost.state.world.overworld && app.simHost.state.world.overworld.pois.find(function(p) { return p && p.type === 'dungeon_entrance'; });
  if (app.simHost.state.world && app.simHost.state.world.overworld && Array.isArray(app.simHost.state.world.overworld.militaryTargets)) {
    app.simHost.state.world.overworld.militaryTargets.forEach(function(mt) { if (mt) mt.status = 'cleared'; });
  }
  if (smokeHero && smokeUnit && smokePoi) {
    app.handleBrewProvision('recalls');
    app.handleTransferCityProvision(smokeHero.id, 'recalls', 2, 'to_hero');
    app.handleTransferCityProvision(smokeHero.id, 'potions', 1, 'to_hero');
    smokeHero.equipment.helm = { uid: 'smoke_crown_1', name: 'Smoke Crown', slot: 'helm', rarity: 'rare', def: 6, maxSockets: 1, sockets: ['topaz'], value: 80, isSecured: true };
    smokeUnit.x = smokePoi.x;
    smokeUnit.y = smokePoi.y;
    app.handleTransferCityProvision(smokeHero.id, 'potions', 1, 'to_hero');
    const smokeRemoteRejected = Boolean(app.simHost.state._provisionFeedback && app.simHost.state._provisionFeedback.ok === false);
    app.simHost.state.world.overworld.selectedUnitId = smokeUnit.id;
    app.handleEnterDungeon(smokePoi.id);
    app.handleDungeonUnequipItem('helm');
    app.handleToggleDungeonInventory(true);
    const dngInvHasCrown = globalThis.document.getElementById('wgDungeonInventoryBody').innerHTML.indexOf('Smoke Crown') !== -1;
    app.handleToggleDungeonInventory(false);
    app.handleDungeonRecall();
    const recallsAfterFirst = smokeHero.consumables ? smokeHero.consumables.recalls : -1;
    app.handleOpenHeroSheet(smokeHero.id);
    const owSheetHasCrown = globalThis.document.getElementById('wgSheetBagList').innerHTML.indexOf('Smoke Crown') !== -1;
    const owSheetHasResupply = globalThis.document.getElementById('wgSheetCityStorageList').innerHTML.indexOf('City Provisions Resupply') !== -1;
    app.handleCloseHeroSheet();
    app.handleEnterDungeon(smokePoi.id);
    app.handleDungeonEquipItem('smoke_crown_1');
    app.handleDungeonRecall();
    const recallsAfterSecond = smokeHero.consumables ? smokeHero.consumables.recalls : -1;
    const reEquippedOnHero = Boolean(smokeHero.equipment.helm && smokeHero.equipment.helm.uid === 'smoke_crown_1' && !smokeHero.bagGear.some(function(g) { return g && g.uid === 'smoke_crown_1'; }));
    if (!dngInvHasCrown || !owSheetHasCrown || !owSheetHasResupply || !reEquippedOnHero || !smokeRemoteRejected || recallsAfterFirst !== 1 || recallsAfterSecond !== 0) {
      throw new Error('Smoke AR-02.1/02.3 UI inventory & consumable round-trip failed');
    }

    smokeCity.buildings.fighters_guild = 1;
    smokeCity.stockpile.gold = 500;
    smokeUnit.x = smokeCity.x;
    smokeUnit.y = smokeCity.y;
    smokeUnit.status = 'idle';
    app.handleOpenTrainingHub({ domain: 'fighters', sourceFacilityId: 'fighters_guild', heroId: smokeHero.id });
    const trModalHasQueue = globalThis.document.getElementById('wgTrainingBody').innerHTML.indexOf('Combined Hero Development Queue') !== -1;
    const trModalNoDeprecated = globalThis.document.getElementById('wgTrainingBody').innerHTML.indexOf('train_shield_wall') === -1;
    app.handleSetTrainingFilter('category', 'lore');
    const trLoreFilterRendered = globalThis.document.getElementById('wgTrainingBody').innerHTML.indexOf('Lore') !== -1;
    app.handleClearTrainingSourceFilter();
    app.handleCloseTrainingHub();

    app.handleOpenHeroSheet(smokeHero.id);
    const sheetHasProfLore = globalThis.document.getElementById('wgSheetStatsGrid').innerHTML.indexOf('Proficiency, Lore') !== -1;
    app.handleCloseHeroSheet();

    app.handleOpenDevTrainingTab();
    const devTrTabRendered = globalThis.document.getElementById('wgDevConsolePanelBody').innerHTML.indexOf('Guild Practice Hall') !== -1;
    app.handleToggleDevConsole(false);

    app.handleStartHeroTraining(smokeHero.id, 'course_cleave');
    app.handleDevStepClock(35);
    app.handleEnterTrainingPractice(smokeHero.id, 'course_cleave');
    const practiceBannerHtml = globalThis.document.getElementById('wgPracticeHallBanner').innerHTML;
    const practiceBannerRendered = practiceBannerHtml.indexOf('GUILD PRACTICE HALL') !== -1 && practiceBannerHtml.indexOf('wgBtnPracticeTrialAbility') === -1;
    const trialBtnEl = globalThis.document.getElementById('wgBtnPracticeTrialAbility');
    const skillBtnEl = globalThis.document.getElementById('wgBtnDungeonSkill');
    const trialDetEl = globalThis.document.getElementById('wgPracticeTrialDetails');
    const tr022UiOk = Boolean(
      trialBtnEl && trialBtnEl.textContent.indexOf('Use Cleave') !== -1 &&
      skillBtnEl && skillBtnEl.textContent.indexOf('[Q] Abilities') !== -1 &&
      trialDetEl && trialDetEl.innerHTML.indexOf('Cleave') !== -1
    );
    app.handleResetPracticeHall();
    app.handleExitPracticeHall();
    if (!trModalHasQueue || !trModalNoDeprecated || !trLoreFilterRendered || !sheetHasProfLore || !devTrTabRendered || !practiceBannerRendered || !tr022UiOk) {
      throw new Error('Smoke TR-02/TR-02.2 Training/Practice UI check failed');
    }
  }

  let passCount = 0;
  let allPass = true;
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    if (r.pass) {
      passCount += 1;
      console.log('[PASS] ' + r.name);
    } else {
      allPass = false;
      console.error('[FAIL] ' + r.name);
      console.error('       Detail: ' + r.detail);
    }
  }

  if (env.missingRuntimeIds.length > 0) {
    console.error('[FAIL] Headless UI Smoke Suite: Missing runtime DOM IDs: ' + env.missingRuntimeIds.join(', '));
    process.exit(1);
  } else {
    console.log('[PASS] Headless UI Smoke Suite (All DOM controls and view transitions verified)');
  }

  console.log('--------------------------------------------------');
  if (allPass && passCount === results.length) {
    console.log('Result: ' + passCount + '/' + results.length + ' Wargame Self-Tests + UI Smoke Suite Passed. Standalone build is healthy!');
    process.exit(0);
  } else {
    console.error('Result: ' + passCount + '/' + results.length + ' Wargame Tests Passed. REGRESSION DETECTED!');
    process.exit(1);
  }
} catch (err) {
  console.error('\nFATAL ERROR DURING NATIVE NODE WARGAME TEST EXECUTION:');
  console.error(err);
  process.exit(1);
}
