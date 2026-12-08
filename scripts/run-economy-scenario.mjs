#!/usr/bin/env node
// Repeatable Same-Rules Headless Multi-City Economy Scenario CLI (MCF-02A / MC-035)
// Usage: node scripts/run-economy-scenario.mjs [--seed 20261207] [--advance-ms 60000]

import { runHeadlessMultiCityEconomyScenario } from '../src/wargame/engine/headlessEconomyScenario.js';

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--seed' && argv[i + 1]) {
      opts.seed = Number(argv[++i]);
    } else if (argv[i] === '--advance-ms' && argv[i + 1]) {
      opts.totalAdvanceMs = Number(argv[++i]);
    }
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const run1 = runHeadlessMultiCityEconomyScenario(opts);
const run2 = runHeadlessMultiCityEconomyScenario(opts);
const deterministicMatch = JSON.stringify(run1) === JSON.stringify(run2);

const output = Object.assign({}, run1, {
  deterministicMatch: deterministicMatch
});

console.log(JSON.stringify(output, null, 2));
if (!run1.ok || !deterministicMatch) {
  process.exit(1);
}
