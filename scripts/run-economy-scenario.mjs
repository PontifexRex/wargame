#!/usr/bin/env node
// Repeatable Same-Rules Headless Multi-City Economy & Economic Rules CLI (MCF-02A + MCF-02B / MC-035 / SIM-01)
// Usage: node scripts/run-economy-scenario.mjs [--seed 20261207] [--advance-ms 60000]

import {
  runHeadlessMultiCityEconomyScenario,
  runHeadlessEconomicRulesScenario
} from '../src/wargame/engine/headlessEconomyScenario.js';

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
const econ1 = runHeadlessMultiCityEconomyScenario(opts);
const econ2 = runHeadlessMultiCityEconomyScenario(opts);
const econMatch = JSON.stringify(econ1) === JSON.stringify(econ2);

const rules1 = runHeadlessEconomicRulesScenario(opts);
const rules2 = runHeadlessEconomicRulesScenario(opts);
const rulesMatch = JSON.stringify(rules1) === JSON.stringify(rules2);

const output = {
  ok: Boolean(econ1.ok && rules1.ok && econMatch && rulesMatch),
  codeVersion: 'MCF-02B',
  configVersion: 'MC-D1.2',
  deterministicMatch: Boolean(econMatch && rulesMatch),
  economyScenario: Object.assign({}, econ1, { deterministicMatch: econMatch }),
  economicRulesScenario: Object.assign({}, rules1, { deterministicMatch: rulesMatch })
};

console.log(JSON.stringify(output, null, 2));
if (!output.ok) {
  process.exit(1);
}
