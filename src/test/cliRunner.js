// Native Node.js Headless CLI Verification Runner for Aethelgard (Roguelike)
// Execute via: node src/test/cliRunner.js  OR  npm.cmd run test:rules:roguelike
// Mirrors scripts/test.ps1 static gates, 44 named self-tests, chaos fuzzer & UI smoke suite.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStaticContractGates, installBrowserGlobals } from './nodeHarness.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..', '..');

try {
  // Step 1: Static HTML DOM ID, window.Aethelgard API, Golden Rule #7 & ES2017 Gates
  const gateStats = runStaticContractGates({
    htmlPath: path.join(rootDir, 'index.html'),
    domAndApiRoots: [path.join(rootDir, 'src')],
    excludeRegex: /[\\/]wargame[\\/]/,
    mainPath: path.join(rootDir, 'src', 'main.js'),
    apiBlockRegex: /export const AethelgardAPI\s*=\s*\{([\s\S]*?)\};/,
    apiKeyRegex: /\b([a-zA-Z_$][a-zA-Z0-9_$]*)\b/g,
    apiGlobalName: 'Aethelgard'
  });
  console.log(
    'Validated HTML DOM contract (' + gateStats.htmlIdCount + ' element IDs verified, 0 missing references)'
  );
  console.log(
    'Validated window.Aethelgard API contract (' + gateStats.exportedApiCount + ' exports) & Golden Rule/ES2017 static gates'
  );

  // Step 2: Install isolated in-memory browser harness & bootstrap native ES modules
  const env = installBrowserGlobals({ htmlIds: gateStats.htmlIds, mode: 'roguelike' });
  await import('../main.js');

  const api = globalThis.window.Aethelgard;
  if (!api || typeof api.evaluateSelfTests !== 'function') {
    throw new Error('Failed to initialize window.Aethelgard API');
  }

  console.log('=== Aethelgard Automated Verification Suite (Native Node) ===');
  const results = api.evaluateSelfTests();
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

  // Step 3: Chaos Fuzzer & Headless UI Smoke Suite (exact parity with scripts/test.ps1)
  const fuzzer = api.runChaosFuzzer(10);
  const tabs = ['tavern', 'shop', 'assay', 'lapidary', 'research', 'bounties', 'talents', 'codex'];
  for (let ti = 0; ti < tabs.length; ti++) {
    api.switchGuildTab(tabs[ti]);
  }
  api.openExpeditionAtlasModal();
  api.onCharterSizePresetChange();
  api.submitCharterForm(false);
  api.handleSelectDungeonFromAtlas('dng_quarry', true);
  api.openFullMapModal();
  api.closeFullMapModal();
  api.handlePlayerAction(1, 0);
  api.openSaveSyncModal();
  api.closeSaveSyncModal();
  api.openDiagnosticsModal();
  api.closeDiagnosticsModal();
  api.openInventoryModal();
  api.setInventoryFilter('weapon');
  api.closeInventoryModal();

  const uiSmokeOk =
    env.missingRuntimeIds.length === 0 &&
    Object.keys(api.gameState.dungeons).length >= 5 &&
    fuzzer.errorCount === 0;

  if (uiSmokeOk) {
    console.log('[PASS] Headless UI, 6-Tab Guild Hub, Atlas Charter & Canvas Render Smoke Suite (fuzzer errors: 0)');
  } else {
    console.error(
      '[FAIL] Headless UI Smoke Suite (Missing runtime DOM IDs: ' +
        env.missingRuntimeIds.join(', ') +
        ', fuzzer errors: ' +
        fuzzer.errorCount +
        ')'
    );
  }

  console.log('--------------------------------------------------');
  if (allPass && passCount === results.length && uiSmokeOk) {
    console.log('Result: ' + passCount + '/' + results.length + ' Self-Tests + UI Smoke Suite Passed. Build is healthy!');
    process.exit(0);
  } else {
    console.error('Result: ' + passCount + '/' + results.length + ' Tests Passed. REGRESSION DETECTED!');
    process.exit(1);
  }
} catch (err) {
  console.error('\nFATAL ERROR DURING NATIVE NODE ROGUELIKE TEST EXECUTION:');
  console.error(err);
  process.exit(1);
}
