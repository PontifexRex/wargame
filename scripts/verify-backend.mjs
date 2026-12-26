#!/usr/bin/env node
// Sequential Quiet/Summary Runner for All PostgreSQL & Ops Backend Suites
// Prints 1 concise line per suite ([PASS] test:armies 6/6 (1.4s));
// writes full logs under test-results/receipts/logs/ and dumps full output only on failure.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const LOGS_DIR = path.join(ROOT_DIR, 'test-results', 'receipts', 'logs');

const BACKEND_SUITES = [
  { id: 'test:server', file: 'server/test/backendAuthority.test.mjs' },
  { id: 'test:admin', file: 'server/test/adminAuthority.test.mjs' },
  { id: 'test:economy', file: 'server/test/economyAuthority.test.mjs' },
  { id: 'test:progression', file: 'server/test/progressionMilitaryAuthority.test.mjs' },
  { id: 'test:devtools', file: 'server/test/devToolsAuthority.test.mjs' },
  { id: 'test:overworld', file: 'server/test/overworldExpansionAuthority.test.mjs' },
  { id: 'test:expansion', file: 'server/test/expansionFoundingAuthority.test.mjs' },
  { id: 'test:armies', file: 'server/test/fieldArmiesAuthority.test.mjs' },
  { id: 'test:heroes', file: 'server/test/heroesEquipmentAuthority.test.mjs' },
  { id: 'test:tasks', file: 'server/test/tasksAbilitiesAuthority.test.mjs' },
  { id: 'test:training', file: 'server/test/trainingPracticeAuthority.test.mjs' },
  { id: 'test:adm', file: 'scripts/test-env-manager.mjs' }
];

function parseArgs(argv) {
  const opts = { only: null, failFast: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--only' && argv[i + 1]) {
      opts.only = new Set(argv[++i].split(',').map((s) => s.trim()).filter(Boolean));
    } else if (arg === '--fail-fast') {
      opts.failFast = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/verify-backend.mjs [--only test:armies,test:overworld] [--fail-fast]');
      process.exit(0);
    } else {
      console.error('Unknown argument: ' + arg);
      process.exit(2);
    }
  }
  return opts;
}

function extractCounts(output) {
  // Match common patterns: "Result: 6/6 passed", "12/12 passed", "Passed: 9, Failed: 0"
  const mFrac = output.match(/(\d+)\s*\/\s*(\d+)\s*(?:tests?\s*)?passed/i);
  if (mFrac) {
    return { passed: Number(mFrac[1]), total: Number(mFrac[2]) };
  }
  const mSummary = output.match(/passed\s*:\s*(\d+)[^\r\n]*failed\s*:\s*(\d+)/i);
  if (mSummary) {
    const p = Number(mSummary[1]);
    const f = Number(mSummary[2]);
    return { passed: p, total: p + f };
  }
  const passLines = (output.match(/\[PASS\]/g) || []).length;
  const failLines = (output.match(/\[FAIL\]/g) || []).length;
  if (passLines + failLines > 0) {
    return { passed: passLines, total: passLines + failLines };
  }
  return null;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const selected = opts.only
    ? BACKEND_SUITES.filter((s) => opts.only.has(s.id) || opts.only.has(s.id.replace(/^test:/, '')))
    : BACKEND_SUITES;

  if (selected.length === 0) {
    console.error('[verify:backend] No matching suites for --only filter.');
    process.exit(2);
  }

  fs.mkdirSync(LOGS_DIR, { recursive: true });
  const tStart = Date.now();
  let suitesPassed = 0;
  let suitesFailed = 0;
  let totalChecksPassed = 0;
  let totalChecks = 0;

  for (const suite of selected) {
    const absFile = path.join(ROOT_DIR, suite.file);
    const t0 = Date.now();
    const res = spawnSync(process.execPath, [absFile], {
      cwd: ROOT_DIR,
      env: process.env,
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 25 * 1024 * 1024
    });
    const durSec = ((Date.now() - t0) / 1000).toFixed(2);
    const stdout = String(res.stdout || '');
    const stderr = String(res.stderr || '');
    const combined = stdout + (stderr ? '\n' + stderr : '');
    const safeName = suite.id.replace(/[^a-z0-9_-]/gi, '_');
    const logPath = path.join(LOGS_DIR, `backend-${safeName}.log`);
    fs.writeFileSync(logPath, combined, 'utf8');

    const exitCode = res.error ? 1 : (typeof res.status === 'number' ? res.status : 1);
    const ok = !res.error && exitCode === 0;
    const counts = extractCounts(combined);
    const countStr = counts ? `${counts.passed}/${counts.total}` : (ok ? 'ok' : 'err');
    if (counts) {
      totalChecksPassed += counts.passed;
      totalChecks += counts.total;
    }

    if (ok) {
      suitesPassed++;
      console.log(`[PASS] ${suite.id} ${countStr} (${durSec}s)`);
    } else {
      suitesFailed++;
      console.error(`[FAIL] ${suite.id} ${countStr} (exit ${exitCode}, ${durSec}s) — log: test-results/receipts/logs/backend-${safeName}.log`);
      if (combined.trim()) {
        console.error(combined.trim());
      }
      if (opts.failFast) break;
    }
  }

  const totalSec = ((Date.now() - tStart) / 1000).toFixed(2);
  const status = suitesFailed === 0 ? 'PASS' : 'FAIL';
  const checksSummary = totalChecks > 0 ? `, ${totalChecksPassed}/${totalChecks} checks` : '';
  console.log(`[verify:backend] OVERALL: ${status} (${suitesPassed}/${selected.length} suites${checksSummary}, ${totalSec}s)`);
  process.exit(suitesFailed === 0 ? 0 : 1);
}

main();
