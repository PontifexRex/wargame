#!/usr/bin/env node
// Aethelgard Consolidated Verification & Milestone Evidence Receipt Runner (AT-F02E)
// Reuses existing Node, Vite, Playwright, and legacy Chakra runners without adding dependencies.
// Writes machine-readable JSON + concise Markdown receipts under gitignored test-results/receipts/.
// Never dumps environment variables, secrets, save contents, or source diffs; never performs Git writes.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const RECEIPTS_DIR = path.join(ROOT_DIR, 'test-results', 'receipts');
const LOGS_DIR = path.join(RECEIPTS_DIR, 'logs');

const VALID_MODES = ['fast', 'all', 'parity', 'full', 'synthetic-fail'];

function parseArgs(argv) {
  const opts = {
    mode: 'all',
    summary: false,
    milestone: 'not_recorded',
    primaryModel: 'not_recorded',
    reviewerModel: 'not_recorded',
    reviewerStatus: 'not_recorded',
    ownerAcceptance: 'not_recorded',
    commitStatus: 'not_recorded',
    pendingBypasses: 'not_recorded',
    docsImpact: 'not_recorded',
    nextAction: 'not_recorded'
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--mode' && next) { opts.mode = next; i++; }
    else if (arg === '--summary' || arg === '--quiet') { opts.summary = true; }
    else if (arg === '--milestone' && next) { opts.milestone = next; i++; }
    else if (arg === '--primary-model' && next) { opts.primaryModel = next; i++; }
    else if (arg === '--reviewer-model' && next) { opts.reviewerModel = next; i++; }
    else if (arg === '--reviewer-status' && next) { opts.reviewerStatus = next; i++; }
    else if (arg === '--owner-acceptance' && next) { opts.ownerAcceptance = next; i++; }
    else if (arg === '--commit-status' && next) { opts.commitStatus = next; i++; }
    else if (arg === '--pending-bypasses' && next) { opts.pendingBypasses = next; i++; }
    else if (arg === '--docs-impact' && next) { opts.docsImpact = next; i++; }
    else if (arg === '--next-action' && next) { opts.nextAction = next; i++; }
    else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/verify.mjs --mode <fast|all|parity|full|synthetic-fail> [--summary] [metadata flags]');
      console.log('  --summary / --quiet: compact 1-line-per-step output; dumps failing tail on error.');
      console.log('Optional manual metadata flags (default "not_recorded", never fabricated):');
      console.log('  --milestone, --primary-model, --reviewer-model, --reviewer-status,');
      console.log('  --owner-acceptance, --commit-status, --pending-bypasses, --docs-impact, --next-action');
      process.exit(0);
    } else {
      console.error('Unknown argument: ' + arg);
      process.exit(2);
    }
  }
  if (!VALID_MODES.includes(opts.mode)) {
    console.error('Invalid --mode "' + opts.mode + '". Valid modes: ' + VALID_MODES.join(', '));
    process.exit(2);
  }
  return opts;
}

function getChildEnv() {
  const nodeDir = path.dirname(process.execPath);
  const currentPath = process.env.PATH || process.env.Path || '';
  const hasNodeDir = currentPath.toLowerCase().includes(nodeDir.toLowerCase());
  const nextPath = hasNodeDir ? currentPath : (nodeDir + path.delimiter + currentPath);
  return Object.assign({}, process.env, { PATH: nextPath, Path: nextPath });
}

function readGitMetadata() {
  const runGit = (args) => {
    const res = spawnSync('git', args, { cwd: ROOT_DIR, encoding: 'utf8', windowsHide: true });
    if (res.error || res.status !== 0) return null;
    return String(res.stdout || '').trimEnd();
  };
  const branch = runGit(['rev-parse', '--abbrev-ref', 'HEAD']) || 'unknown';
  const head = runGit(['rev-parse', 'HEAD']) || 'unknown';
  const statusRaw = runGit(['status', '--short']);
  const trackedModified = [];
  const untracked = [];
  if (statusRaw) {
    const lines = statusRaw.split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      if (line.startsWith('?? ')) {
        untracked.push(line.slice(3).trim());
      } else {
        trackedModified.push(line.trim());
      }
    }
  }
  return { branch, head, trackedModified, untracked };
}

function extractSummary(stepId, combinedOutput) {
  if (!combinedOutput) return null;
  if (stepId === 'rules_roguelike' || stepId === 'chakra_roguelike') {
    const m = combinedOutput.match(/Result:\s*(\d+\/\d+\s+Self-Tests[^\r\n]*)/i);
    return m ? m[1].trim() : null;
  }
  if (stepId === 'rules_wargame' || stepId === 'chakra_wargame') {
    const m = combinedOutput.match(/Result:\s*(\d+\/\d+\s+Wargame Self-Tests[^\r\n]*)/i);
    return m ? m[1].trim() : null;
  }
  if (stepId === 'vite_build') {
    const m = combinedOutput.match(/(\d+\s+modules transformed)/i);
    return m ? m[1].trim() : null;
  }
  if (stepId === 'e2e_dev' || stepId === 'e2e_prod') {
    const parts = [];
    const patterns = [
      /(\d+\s+failed)/i,
      /(\d+\s+timed out)/i,
      /(\d+\s+interrupted)/i,
      /(\d+\s+flaky)/i,
      /(\d+\s+skipped)/i,
      /(\d+\s+passed(?:\s+\([^)]+\))?)/i
    ];
    for (const pat of patterns) {
      const m = combinedOutput.match(pat);
      if (m) parts.push(m[1]);
    }
    return parts.length > 0 ? parts.join(', ') : null;
  }
  return null;
}

function buildCanonicalSteps() {
  const viteBin = path.join(ROOT_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
  const pwBin = path.join(ROOT_DIR, 'node_modules', '@playwright', 'test', 'cli.js');
  return [
    {
      id: 'rules_roguelike',
      label: 'Native Node Roguelike Rules, Fuzzer & UI Smoke',
      displayCommand: 'node src/test/cliRunner.js',
      exe: process.execPath,
      args: [path.join(ROOT_DIR, 'src', 'test', 'cliRunner.js')],
      requiredFile: path.join(ROOT_DIR, 'src', 'test', 'cliRunner.js')
    },
    {
      id: 'rules_wargame',
      label: 'Native Node Wargame Rules & UI Smoke',
      displayCommand: 'node src/wargame/test/wargameCliRunner.js',
      exe: process.execPath,
      args: [path.join(ROOT_DIR, 'src', 'wargame', 'test', 'wargameCliRunner.js')],
      requiredFile: path.join(ROOT_DIR, 'src', 'wargame', 'test', 'wargameCliRunner.js')
    },
    {
      id: 'vite_build',
      label: 'Vite Production Build (dist-web/)',
      displayCommand: 'node ./node_modules/vite/bin/vite.js build',
      exe: process.execPath,
      args: [viteBin, 'build'],
      requiredFile: viteBin,
      missingHint: 'Run npm.cmd ci to install local Vite dependency.'
    },
    {
      id: 'e2e_dev',
      label: 'Playwright Chromium E2E (Vite Dev, retries: 0)',
      displayCommand: 'node ./node_modules/@playwright/test/cli.js test',
      exe: process.execPath,
      args: [pwBin, 'test'],
      requiredFile: pwBin,
      missingHint: 'Run npm.cmd ci and npx.cmd playwright install chromium.'
    },
    {
      id: 'e2e_prod',
      label: 'Playwright Chromium E2E (Vite Production Preview, retries: 0)',
      displayCommand: 'node ./node_modules/@playwright/test/cli.js test --config=playwright.prod.config.js',
      exe: process.execPath,
      args: [pwBin, 'test', '--config=playwright.prod.config.js'],
      requiredFile: pwBin,
      missingHint: 'Run npm.cmd ci and npx.cmd playwright install chromium.'
    },
    {
      id: 'chakra_roguelike',
      label: 'Legacy Chakra Roguelike Parity (rebuilds dist/bundle.js)',
      displayCommand: 'powershell -NoProfile -ExecutionPolicy Bypass -File scripts/test.ps1 -Chakra',
      exe: 'powershell.exe',
      args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT_DIR, 'scripts', 'test.ps1'), '-Chakra'],
      windowsOnly: true,
      requiredFile: path.join(ROOT_DIR, 'scripts', 'test.ps1')
    },
    {
      id: 'chakra_wargame',
      label: 'Legacy Chakra Wargame Parity (rebuilds dist/wargame-bundle.js)',
      displayCommand: 'powershell -NoProfile -ExecutionPolicy Bypass -File scripts/test-wargame.ps1',
      exe: 'powershell.exe',
      args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT_DIR, 'scripts', 'test-wargame.ps1')],
      windowsOnly: true,
      requiredFile: path.join(ROOT_DIR, 'scripts', 'test-wargame.ps1')
    }
  ];
}

function buildSyntheticSteps() {
  return [
    {
      id: 'synthetic_pass',
      label: 'Synthetic Harness Step 1 (Expected Pass)',
      displayCommand: 'node -e "console.log(\'synthetic_pass_ok\')"',
      exe: process.execPath,
      args: ['-e', "console.log('synthetic_pass_ok')"]
    },
    {
      id: 'synthetic_fail',
      label: 'Synthetic Harness Step 2 (Expected Nonzero Exit 2)',
      displayCommand: 'node -e "console.error(\'synthetic_intentional_failure\'); process.exit(2)"',
      exe: process.execPath,
      args: ['-e', "console.error('synthetic_intentional_failure'); process.exit(2)"]
    },
    {
      id: 'synthetic_after_fail',
      label: 'Synthetic Harness Step 3 (Must Remain NOT_RUN)',
      displayCommand: 'node -e "console.log(\'should_not_execute\')"',
      exe: process.execPath,
      args: ['-e', "console.log('should_not_execute')"]
    }
  ];
}

function getSelectedIds(mode) {
  if (mode === 'fast') return new Set(['rules_roguelike', 'rules_wargame']);
  if (mode === 'all') return new Set(['rules_roguelike', 'rules_wargame', 'vite_build', 'e2e_dev', 'e2e_prod']);
  if (mode === 'parity') return new Set(['chakra_roguelike', 'chakra_wargame']);
  if (mode === 'full') return new Set(['rules_roguelike', 'rules_wargame', 'vite_build', 'e2e_dev', 'e2e_prod', 'chakra_roguelike', 'chakra_wargame']);
  return new Set(['synthetic_pass', 'synthetic_fail', 'synthetic_after_fail']);
}

function renderMarkdownReceipt(receipt) {
  const lines = [];
  lines.push('# Aethelgard Milestone Verification Receipt');
  lines.push('');
  lines.push('- **Generated At:** `' + receipt.generatedAt + '`');
  lines.push('- **Mode:** `' + receipt.mode + '` (`fullAcceptance=' + receipt.isFullAcceptance + '`)');
  lines.push('- **Overall Status:** **' + receipt.overallStatus + '** (exit code `' + receipt.exitCode + '`)');
  lines.push('- **Git Baseline:** `' + receipt.git.branch + ' @ ' + receipt.git.head + '`');
  lines.push('- **Tracked Modified:** ' + (receipt.git.trackedModified.length > 0 ? receipt.git.trackedModified.length + ' files' : 'none'));
  lines.push('- **Untracked Entries:** ' + (receipt.git.untracked.length > 0 ? receipt.git.untracked.join(', ') : 'none'));
  lines.push('');
  lines.push('## Executed Checks');
  lines.push('');
  lines.push('| Check | Status | Exit | Duration | Summary | Log |');
  lines.push('|---|---|---:|---:|---|---|');
  for (const c of receipt.checks) {
    const dur = typeof c.durationMs === 'number' ? (c.durationMs / 1000).toFixed(2) + 's' : '—';
    const exitStr = c.exitCode === null ? '—' : String(c.exitCode);
    const sum = c.parsedSummary || c.note || '—';
    const logRef = c.logPath || '—';
    lines.push('| ' + c.label + ' | **' + c.status + '** | `' + exitStr + '` | ' + dur + ' | ' + sum + ' | `' + logRef + '` |');
  }
  lines.push('');
  lines.push('## Manual Handoff Fields (Operating Model v1.0 — Never Fabricated)');
  lines.push('');
  lines.push('- **Milestone:** ' + receipt.metadata.milestone);
  lines.push('- **Primary Model/Effort:** ' + receipt.metadata.primaryModel);
  lines.push('- **Reviewer Model/Effort:** ' + receipt.metadata.reviewerModel);
  lines.push('- **Reviewer Status:** ' + receipt.metadata.reviewerStatus);
  lines.push('- **Owner Acceptance:** ' + receipt.metadata.ownerAcceptance);
  lines.push('- **Commit Status:** ' + receipt.metadata.commitStatus);
  lines.push('- **Pending Bypasses / Risks:** ' + receipt.metadata.pendingBypasses);
  lines.push('- **Documentation Impact:** ' + receipt.metadata.docsImpact);
  lines.push('- **Next Bounded Action:** ' + receipt.metadata.nextAction);
  lines.push('');
  lines.push('## Limitations & Scope Notes');
  lines.push('');
  for (const lim of receipt.limitations) {
    lines.push('- ' + lim);
  }
  lines.push('');
  return lines.join('\n');
}

function isLocalPortFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => {
      srv.close(() => resolve(true));
    });
    srv.listen(port, '127.0.0.1');
  });
}

async function resolvePort(preferredPort) {
  for (let p = preferredPort; p <= preferredPort + 10; p++) {
    if (await isLocalPortFree(p)) return p;
  }
  return preferredPort;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  fs.mkdirSync(LOGS_DIR, { recursive: true });

  const isSynthetic = opts.mode === 'synthetic-fail';
  const steps = isSynthetic ? buildSyntheticSteps() : buildCanonicalSteps();
  const selectedIds = getSelectedIds(opts.mode);
  const childEnv = getChildEnv();
  const gitBefore = readGitMetadata();

  const checkResults = [];
  const stepLogs = [];
  let haltedByFailure = false;
  let finalExitCode = 0;

  for (const step of steps) {
    if (!selectedIds.has(step.id)) {
      checkResults.push({
        id: step.id,
        label: step.label,
        command: step.displayCommand,
        status: 'NOT_RUN',
        exitCode: null,
        durationMs: null,
        parsedSummary: null,
        note: 'not_in_mode (' + opts.mode + ')',
        logPath: null
      });
      continue;
    }

    if (haltedByFailure) {
      checkResults.push({
        id: step.id,
        label: step.label,
        command: step.displayCommand,
        status: 'NOT_RUN',
        exitCode: null,
        durationMs: null,
        parsedSummary: null,
        note: 'halted_after_previous_failure',
        logPath: null
      });
      continue;
    }

    if (step.windowsOnly && process.platform !== 'win32') {
      haltedByFailure = true;
      finalExitCode = 1;
      checkResults.push({
        id: step.id,
        label: step.label,
        command: step.displayCommand,
        status: 'FAILED',
        exitCode: 1,
        durationMs: 0,
        parsedSummary: null,
        note: 'Legacy Chakra parity requires Windows PowerShell (chakra.dll).',
        logPath: null
      });
      continue;
    }

    if (step.requiredFile && !fs.existsSync(step.requiredFile)) {
      haltedByFailure = true;
      finalExitCode = 1;
      checkResults.push({
        id: step.id,
        label: step.label,
        command: step.displayCommand,
        status: 'FAILED',
        exitCode: 1,
        durationMs: 0,
        parsedSummary: null,
        note: 'Missing required tool/file: ' + path.relative(ROOT_DIR, step.requiredFile) + (step.missingHint ? ' (' + step.missingHint + ')' : ''),
        logPath: null
      });
      continue;
    }

    let stepEnv = childEnv;
    let portNote = null;
    if (step.id === 'e2e_dev' || step.id === 'e2e_prod') {
      const preferred = step.id === 'e2e_dev' ? 5173 : 4173;
      const envKey = step.id === 'e2e_dev' ? 'PW_DEV_PORT' : 'PW_PROD_PORT';
      const chosenPort = await resolvePort(preferred);
      stepEnv = Object.assign({}, childEnv, { [envKey]: String(chosenPort) });
      if (chosenPort !== preferred) {
        portNote = 'Port ' + preferred + ' in use; ran isolated Playwright server on 127.0.0.1:' + chosenPort;
      }
    }

    if (!opts.summary) {
      console.log('\n[verify:' + opts.mode + '] Running ' + step.label + (portNote ? ' (' + portNote + ')' : '') + '...');
    }
    const stepArgs = (opts.summary && (step.id === 'e2e_dev' || step.id === 'e2e_prod'))
      ? step.args.concat(['--reporter=line'])
      : step.args;
    const startedAt = Date.now();
    const res = spawnSync(step.exe, stepArgs, {
      cwd: ROOT_DIR,
      env: stepEnv,
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 25 * 1024 * 1024
    });
    const durationMs = Date.now() - startedAt;
    const stdout = String(res.stdout || '');
    const stderr = String(res.stderr || '');
    const combined = stdout + (stderr ? '\n' + stderr : '');
    const relLogPath = path.posix.join('test-results', 'receipts', 'logs', step.id + '.log');
    stepLogs.push({ filePath: path.join(LOGS_DIR, step.id + '.log'), content: combined });
    fs.mkdirSync(LOGS_DIR, { recursive: true });
    fs.writeFileSync(path.join(LOGS_DIR, step.id + '.log'), combined, 'utf8');

    const exitCode = res.error ? 1 : (typeof res.status === 'number' ? res.status : 1);
    const passed = !res.error && exitCode === 0;
    const summary = extractSummary(step.id, combined);

    if (passed) {
      console.log('[verify:' + opts.mode + '] PASS ' + step.id + ' (' + (durationMs / 1000).toFixed(2) + 's)' + (summary ? ' — ' + summary : ''));
    } else {
      console.error('[verify:' + opts.mode + '] FAIL ' + step.id + ' (exit ' + exitCode + ', ' + (durationMs / 1000).toFixed(2) + 's) — see ' + relLogPath);
      if (opts.summary && combined.trim()) {
        const tail = combined.trim().split(/\r?\n/).slice(-40).join('\n');
        console.error(tail);
      }
      haltedByFailure = true;
      finalExitCode = exitCode !== 0 ? exitCode : 1;
    }

    checkResults.push({
      id: step.id,
      label: step.label,
      command: step.displayCommand,
      status: passed ? 'PASSED' : 'FAILED',
      exitCode: exitCode,
      durationMs: durationMs,
      parsedSummary: summary,
      note: res.error ? String(res.error.message || res.error) : portNote,
      logPath: relLogPath
    });
  }

  const gitAfter = readGitMetadata();
  const limitations = [
    'Automated checks verify deterministic rules, build hygiene, and real-browser workflows (retries: 0); they do not establish subjective visual polish or server-side security (AT-F04+).',
    'Playwright runs in fresh isolated Chromium contexts; existing owner browser saves are untouched.'
  ];
  if (opts.mode === 'fast') {
    limitations.push('Mode "fast" runs Native Node rules only; build, Playwright E2E, and legacy Chakra parity were NOT_RUN (not full acceptance).');
  } else if (opts.mode === 'all') {
    limitations.push('Mode "all" validates modern Node + Vite + Playwright Dev/Prod without modifying tracked dist/*.js; legacy Chakra parity was NOT_RUN (use verify:parity or verify:full when required).');
  } else if (opts.mode === 'parity' || opts.mode === 'full') {
    limitations.push('Legacy Chakra parity runners regenerate tracked dist/bundle.js and dist/wargame-bundle.js; inspect git diff --stat dist/ before committing.');
  } else if (opts.mode === 'synthetic-fail') {
    limitations.push('Synthetic failure-propagation check only; no game suites executed.');
  }

  const receipt = {
    schemaVersion: '1.0.0',
    generatedAt: new Date().toISOString(),
    mode: opts.mode,
    isFullAcceptance: opts.mode === 'full',
    overallStatus: haltedByFailure ? 'FAILED' : 'PASSED',
    exitCode: finalExitCode,
    git: {
      branch: gitAfter.branch,
      head: gitAfter.head,
      trackedModified: gitAfter.trackedModified,
      untracked: gitAfter.untracked,
      trackedModifiedBeforeRun: gitBefore.trackedModified
    },
    checks: checkResults,
    metadata: {
      milestone: opts.milestone,
      primaryModel: opts.primaryModel,
      reviewerModel: opts.reviewerModel,
      reviewerStatus: opts.reviewerStatus,
      ownerAcceptance: opts.ownerAcceptance,
      commitStatus: opts.commitStatus,
      pendingBypasses: opts.pendingBypasses,
      docsImpact: opts.docsImpact,
      nextAction: opts.nextAction
    },
    limitations: limitations
  };

  // Re-ensure receipts/logs directory exists after Playwright cleans test-results/
  fs.mkdirSync(LOGS_DIR, { recursive: true });
  for (const logEntry of stepLogs) {
    fs.writeFileSync(logEntry.filePath, logEntry.content, 'utf8');
  }

  const baseName = isSynthetic ? 'synthetic-fail-receipt' : 'latest-receipt';
  const jsonPath = path.join(RECEIPTS_DIR, baseName + '.json');
  const mdPath = path.join(RECEIPTS_DIR, baseName + '.md');
  fs.writeFileSync(jsonPath, JSON.stringify(receipt, null, 2) + '\n', 'utf8');
  fs.writeFileSync(mdPath, renderMarkdownReceipt(receipt), 'utf8');

  const relJson = path.posix.join('test-results', 'receipts', baseName + '.json');
  const relMd = path.posix.join('test-results', 'receipts', baseName + '.md');
  if (opts.summary) {
    console.log('[verify:' + opts.mode + '] Overall: ' + receipt.overallStatus + ' (exit ' + finalExitCode + ') | receipt: ' + relMd);
  } else {
    console.log('\n[verify:' + opts.mode + '] Receipt written: ' + relJson + ' & ' + relMd);
    console.log('[verify:' + opts.mode + '] Overall: ' + receipt.overallStatus + ' (exit ' + finalExitCode + ')');
  }
  process.exit(finalExitCode);
}

main();
