// Aethelgard Local Environment Manager (ADM-01A)
// Single shared orchestration engine for CLI (`npm run game:*`) and Windows Explorer launcher (`Aethelgard-Manager.cmd`).
// Manages loopback-only PostgreSQL 17.12, Fastify authoritative backend, and Vite frontend with
// strict process ownership verification, atomic lifecycle locking, secret-redacted logs,
// clean shutdown ordering, and safe rollback of newly started services on partial failure.

import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import pg from 'pg';
import { loadLocalEnvFile, getServerConfig } from '../server/config.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const REPO_ROOT = path.resolve(__dirname, '..');

const MAX_LOG_BYTES = 2 * 1024 * 1024; // 2 MB per service log rotation cap
const STALE_LOCK_MS = 120_000;

// ---------------------------------------------------------------------------
// Secret Redaction (never leak credentials, connection strings, or cookies)
// ---------------------------------------------------------------------------
export function redactSecrets(input) {
  let s = String(input === undefined || input === null ? '' : input);
  // PostgreSQL / URI credentials: postgres://user:pass@host -> postgres://user:[REDACTED]@host
  s = s.replace(/(postgres(?:ql)?:\/\/[^:\s/]+:)([^@\s]+)(@)/gi, '$1[REDACTED]$3');
  // Full Authorization header values (Bearer, Basic, Digest, Negotiate)
  s = s.replace(/(Authorization\s*:\s*(?:Bearer|Basic|Digest|Negotiate)\s+)[^\r\n]+/gi, '$1[REDACTED]');
  // Standalone Bearer tokens
  s = s.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]');
  // Full Cookie / Set-Cookie header lines (including multi-pair semicolon values)
  s = s.replace(/((?:Set-)?Cookie\s*[:=]\s*)[^\r\n]+/gi, '$1[REDACTED]');
  // Key=value secrets
  s = s.replace(/((?:password|passwd|secret|token|authorization|better_auth_secret|database_url|database_migration_url|database_test_url)\s*[:=]\s*)(["']?)[^\s"',;}\r\n]+\2/gi, '$1[REDACTED]');
  return s;
}

// ---------------------------------------------------------------------------
// Centralized Configuration Resolution (Loopback-only, safe env overrides)
// ---------------------------------------------------------------------------
export function resolveEnvConfig(overrides = {}) {
  loadLocalEnvFile(path.join(REPO_ROOT, '.env.local'));
  const srv = getServerConfig({
    useTestDb: Boolean(overrides.useTestDb),
    host: overrides.backendHost,
    port: overrides.backendPort
  });

  const pgBin = path.resolve(overrides.pgBin || process.env.AETHELGARD_PG_BIN || 'G:\\aethelgard-pg\\pgsql\\bin');
  const pgData = path.resolve(overrides.pgData || process.env.AETHELGARD_PG_DATA || 'G:\\aethelgard-pg\\data');
  const pgHost = String(overrides.pgHost || process.env.AETHELGARD_PG_HOST || '127.0.0.1').trim();
  const pgPort = Number(overrides.pgPort || process.env.AETHELGARD_PG_PORT || 5432);

  const backendHost = srv.host;
  const backendPort = Number(overrides.backendPort !== undefined ? overrides.backendPort : srv.port);
  const frontendHost = String(overrides.frontendHost || process.env.AETHELGARD_FRONTEND_HOST || '127.0.0.1').trim();
  const frontendPort = Number(overrides.frontendPort !== undefined ? overrides.frontendPort : (process.env.AETHELGARD_FRONTEND_PORT || 5173));

  // Enforce loopback-only safety invariant (including DATABASE_URL hostname)
  for (const [label, h] of [['PostgreSQL', pgHost], ['Backend', backendHost], ['Frontend', frontendHost]]) {
    if (h !== '127.0.0.1' && h !== 'localhost') {
      throw new Error(`Refusing non-loopback host for ${label}: "${h}". Loopback (127.0.0.1 / localhost) only.`);
    }
  }
  if (srv.databaseUrl) {
    try {
      const dbHost = new URL(srv.databaseUrl).hostname;
      if (dbHost !== '127.0.0.1' && dbHost !== 'localhost') {
        throw new Error(`Refusing non-loopback DATABASE_URL host: "${dbHost}". Loopback (127.0.0.1 / localhost) only.`);
      }
    } catch (err) {
      if (err && String(err.message).includes('Refusing non-loopback')) throw err;
    }
  }

  const runtimeDir = path.resolve(overrides.runtimeDir || process.env.AETHELGARD_RUNTIME_DIR || path.join(REPO_ROOT, '.aethelgard-runtime'));
  const logsDir = path.join(runtimeDir, 'logs');
  const stateFile = path.join(runtimeDir, 'state.json');
  const lockFile = path.join(runtimeDir, 'lifecycle.lock');

  const backendUrl = `http://${backendHost}:${backendPort}`;
  const frontendUrl = `http://${frontendHost}:${frontendPort}`;
  const needsApiParam = backendHost !== '127.0.0.1' || backendPort !== 3001;
  const remoteGameUrl = `${frontendUrl}/wargame.html${needsApiParam ? '?api=' + encodeURIComponent(backendUrl) : ''}`;
  const localPrototypeUrl = `${frontendUrl}/wargame.html?authority=local`;
  const adminConsoleUrl = `${frontendUrl}/admin.html${needsApiParam ? '?api=' + encodeURIComponent(backendUrl) : ''}`;

  return {
    repoRoot: REPO_ROOT,
    envName: srv.isTest ? 'test' : 'dev',
    envLocalPath: path.join(REPO_ROOT, '.env.local'),
    databaseUrl: srv.databaseUrl,
    pgBin,
    pgCtlPath: path.join(pgBin, 'pg_ctl.exe'),
    pgIsReadyPath: path.join(pgBin, 'pg_isready.exe'),
    pgData,
    pgHost,
    pgPort,
    backendHost,
    backendPort,
    backendUrl,
    backendEntry: path.join(REPO_ROOT, 'server', 'index.js'),
    frontendHost,
    frontendPort,
    frontendUrl,
    viteBin: path.join(REPO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js'),
    remoteGameUrl,
    localPrototypeUrl,
    adminConsoleUrl,
    runtimeDir,
    logsDir,
    stateFile,
    lockFile,
    logs: {
      manager: path.join(logsDir, 'manager.log'),
      postgres: path.join(logsDir, 'postgres.log'),
      backend: path.join(logsDir, 'backend.log'),
      frontend: path.join(logsDir, 'frontend.log')
    },
    startupTimeoutMs: Math.max(1000, Number(overrides.startupTimeoutMs || process.env.AETHELGARD_STARTUP_TIMEOUT_MS || 15000)),
    shutdownTimeoutMs: Math.max(1000, Number(overrides.shutdownTimeoutMs || process.env.AETHELGARD_SHUTDOWN_TIMEOUT_MS || 10000))
  };
}

// ---------------------------------------------------------------------------
// Runtime Dir, Bounded Log Rotation & Manager Logging
// ---------------------------------------------------------------------------
function ensureRuntimeDirs(cfg) {
  fs.mkdirSync(cfg.logsDir, { recursive: true });
}

function rotateLogIfOversized(logPath) {
  try {
    if (!fs.existsSync(logPath)) return;
    const st = fs.statSync(logPath);
    if (st.size >= MAX_LOG_BYTES) {
      const backup = logPath + '.1';
      try { if (fs.existsSync(backup)) fs.unlinkSync(backup); } catch (_e) {}
      fs.renameSync(logPath, backup);
    }
  } catch (_e) {}
}

function appendManagerLog(cfg, level, message) {
  try {
    ensureRuntimeDirs(cfg);
    rotateLogIfOversized(cfg.logs.manager);
    const line = `[${new Date().toISOString()}] [${level}] ${redactSecrets(message)}\n`;
    fs.appendFileSync(cfg.logs.manager, line, 'utf8');
  } catch (_e) {}
}

// ---------------------------------------------------------------------------
// State Metadata Persistence
// ---------------------------------------------------------------------------
export function readRuntimeState(cfg) {
  try {
    if (!fs.existsSync(cfg.stateFile)) return { services: {} };
    const parsed = JSON.parse(fs.readFileSync(cfg.stateFile, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return { services: {} };
    if (!parsed.services || typeof parsed.services !== 'object') parsed.services = {};
    return parsed;
  } catch (_e) {
    return { services: {} };
  }
}

export function writeRuntimeState(cfg, state) {
  ensureRuntimeDirs(cfg);
  const tmp = cfg.stateFile + '.tmp.' + process.pid;
  const payload = Object.assign({ updatedAt: new Date().toISOString() }, state);
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, cfg.stateFile);
}

// ---------------------------------------------------------------------------
// Windows-Safe Process Inspection & Identity Verification (PID Reuse Guard)
// ---------------------------------------------------------------------------
export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

export function inspectWindowsProcess(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (!isPidAlive(pid)) return null;
  try {
    const cmd = `Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" | Select-Object ProcessId,Name,ExecutablePath,CommandLine,CreationDate | ConvertTo-Json -Compress`;
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000
    }).trim();
    if (!out) return null;
    const obj = JSON.parse(out);
    if (!obj || Number(obj.ProcessId) !== pid) return null;
    return {
      pid: Number(obj.ProcessId),
      name: String(obj.Name || ''),
      executablePath: String(obj.ExecutablePath || ''),
      commandLine: String(obj.CommandLine || ''),
      creationDate: String(obj.CreationDate || '')
    };
  } catch (_err) {
    return null;
  }
}

export function verifyOwnedProcessIdentity(record) {
  if (!record || !Number.isInteger(record.pid) || record.pid <= 0) {
    return { alive: false, verified: false, reason: 'No recorded PID.' };
  }
  const proc = inspectWindowsProcess(record.pid);
  if (!proc) {
    return { alive: false, verified: false, reason: `Recorded PID ${record.pid} is no longer running (stale metadata).` };
  }
  // Fail closed whenever an expected identity attribute is missing or mismatched (protects against elevated/SYSTEM PID reuse)
  if (record.creationDate) {
    if (!proc.creationDate || proc.creationDate !== record.creationDate) {
      return { alive: true, verified: false, pidReused: true, reason: `PID ${record.pid} creation time missing or changed (PID reused by "${proc.name}"). Refusing to touch unrelated process.` };
    }
  }
  if (record.executablePath) {
    if (!proc.executablePath || proc.executablePath.toLowerCase() !== record.executablePath.toLowerCase()) {
      return { alive: true, verified: false, pidReused: true, reason: `PID ${record.pid} executable missing or mismatched ("${proc.executablePath || 'unreadable'}"). Refusing to touch unrelated process.` };
    }
  }
  if (record.commandSignature) {
    if (!proc.commandLine || !proc.commandLine.toLowerCase().includes(record.commandSignature.toLowerCase())) {
      return { alive: true, verified: false, pidReused: true, reason: `PID ${record.pid} command line missing or does not match expected service signature. Refusing to touch unrelated process.` };
    }
  }
  return { alive: true, verified: true, proc };
}

// ---------------------------------------------------------------------------
// Atomic Lifecycle Lock with Stale-Lock Recovery
// ---------------------------------------------------------------------------
export function acquireLifecycleLock(cfg, actionName) {
  ensureRuntimeDirs(cfg);
  const payload = JSON.stringify({
    pid: process.pid,
    action: actionName,
    startedAt: new Date().toISOString(),
    startedMs: Date.now()
  });

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(cfg.lockFile, payload + '\n', { encoding: 'utf8', flag: 'wx' });
      return {
        release() {
          try {
            if (fs.existsSync(cfg.lockFile)) {
              const cur = JSON.parse(fs.readFileSync(cfg.lockFile, 'utf8'));
              if (cur && cur.pid === process.pid) {
                fs.unlinkSync(cfg.lockFile);
              }
            }
          } catch (_e) {}
        }
      };
    } catch (err) {
      if (!err || err.code !== 'EEXIST') throw err;
      let existing = null;
      let fileAgeMs = 0;
      try {
        const st = fs.statSync(cfg.lockFile);
        fileAgeMs = Date.now() - st.mtimeMs;
        existing = JSON.parse(fs.readFileSync(cfg.lockFile, 'utf8'));
      } catch (_e) {}
      const ownerPid = existing && Number(existing.pid);
      const ageMs = existing && existing.startedMs ? (Date.now() - Number(existing.startedMs)) : fileAgeMs;
      const alive = Number.isInteger(ownerPid) && ownerPid > 0 && isPidAlive(ownerPid);
      let isStale = false;
      if (!existing && fileAgeMs > 2000) {
        isStale = true;
      } else if (existing && !alive) {
        isStale = true;
      } else if (existing && alive && ageMs > STALE_LOCK_MS) {
        const proc = inspectWindowsProcess(ownerPid);
        if (!proc || !proc.commandLine || !proc.commandLine.toLowerCase().includes('env-manager.mjs')) {
          isStale = true;
        }
      }
      if (isStale) {
        try { fs.unlinkSync(cfg.lockFile); } catch (_e) {}
        appendManagerLog(cfg, 'WARN', `Recovered stale lifecycle lock from PID ${ownerPid || 'unknown'}.`);
        continue;
      }
      const busyErr = new Error(
        `Another environment lifecycle operation ("${(existing && existing.action) || 'unknown'}", PID ${ownerPid || 'unknown'}) is already in progress. Wait for it to finish and retry.`
      );
      busyErr.code = 'LIFECYCLE_LOCKED';
      throw busyErr;
    }
  }
  const err = new Error('Could not acquire lifecycle lock after stale lock recovery.');
  err.code = 'LIFECYCLE_LOCKED';
  throw err;
}

// ---------------------------------------------------------------------------
// Port & Service Identity Probes
// ---------------------------------------------------------------------------
export function isTcpPortOpen(host, port, timeoutMs = 800) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let done = false;
    const finish = (val) => {
      if (done) return;
      done = true;
      try { socket.destroy(); } catch (_e) {}
      resolve(val);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(port, host);
  });
}

export function probePgClusterStatus(cfg) {
  if (!fs.existsSync(cfg.pgCtlPath) || !fs.existsSync(cfg.pgData)) {
    return { running: false, pid: null, missingPrereq: true, detail: 'PostgreSQL binaries or data directory not found.' };
  }
  try {
    const out = execFileSync(cfg.pgCtlPath, ['-D', cfg.pgData, 'status'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000
    });
    const m = /PID:\s*(\d+)/i.exec(out);
    return { running: true, pid: m ? Number(m[1]) : null, detail: out.trim() };
  } catch (err) {
    return { running: false, pid: null, detail: String((err && err.stdout) || (err && err.message) || 'no server running').trim() };
  }
}

export function probePgIsReady(cfg) {
  if (!fs.existsSync(cfg.pgIsReadyPath)) return false;
  try {
    execFileSync(cfg.pgIsReadyPath, ['-h', cfg.pgHost, '-p', String(cfg.pgPort)], {
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 4000
    });
    return true;
  } catch (_e) {
    return false;
  }
}

export async function probeDatabaseConnectivity(cfg) {
  if (!cfg.databaseUrl) return { ok: false, reason: 'DATABASE_URL not configured in .env.local.' };
  const client = new pg.Client({ connectionString: cfg.databaseUrl, connectionTimeoutMillis: 3000 });
  try {
    await client.connect();
    await client.query('SELECT 1');
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: redactSecrets(err && err.message ? err.message : 'Database connection failed.') };
  } finally {
    try { await client.end(); } catch (_e) {}
  }
}

export async function probeBackend(cfg) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const healthRes = await fetch(`${cfg.backendUrl}/api/health`, { signal: controller.signal });
    let healthJson = null;
    try { healthJson = await healthRes.json(); } catch (_e) {}
    if (!healthRes.ok || !healthJson || healthJson.service !== 'aethelgard-authoritative-backend') {
      return { reachable: true, identityMatch: false, ready: false, reason: 'Port responded, but not with Aethelgard authoritative backend identity.' };
    }
    const readyRes = await fetch(`${cfg.backendUrl}/api/ready`, { signal: controller.signal });
    let readyJson = null;
    try { readyJson = await readyRes.json(); } catch (_e) {}
    const dbReady = Boolean(readyRes.ok && readyJson && readyJson.ok && readyJson.database === 'connected');
    return {
      reachable: true,
      identityMatch: true,
      ready: dbReady,
      database: readyJson ? readyJson.database : 'unknown',
      scheduler: readyJson ? readyJson.scheduler : null,
      reason: dbReady ? 'ok' : 'Backend reachable, but database readiness check failed.'
    };
  } catch (_err) {
    const portOpen = await isTcpPortOpen(cfg.backendHost, cfg.backendPort, 600);
    if (portOpen) {
      return { reachable: true, identityMatch: false, ready: false, reason: `Port ${cfg.backendPort} is occupied by a non-Aethelgard process.` };
    }
    return { reachable: false, identityMatch: false, ready: false, reason: 'Not listening.' };
  } finally {
    clearTimeout(timer);
  }
}

export async function probeFrontend(cfg) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const res = await fetch(`${cfg.frontendUrl}/wargame.html`, { signal: controller.signal });
    const text = await res.text();
    const isAethelgard = res.ok && (text.includes('wgBtnEnterRemoteMode') || text.includes('Aethelgard'));
    if (!isAethelgard) {
      return { reachable: true, identityMatch: false, ready: false, reason: `Port ${cfg.frontendPort} responded, but did not serve Aethelgard wargame.html.` };
    }
    return { reachable: true, identityMatch: true, ready: true, reason: 'ok' };
  } catch (_err) {
    const portOpen = await isTcpPortOpen(cfg.frontendHost, cfg.frontendPort, 600);
    if (portOpen) {
      return { reachable: true, identityMatch: false, ready: false, reason: `Port ${cfg.frontendPort} is occupied by a non-Aethelgard process.` };
    }
    return { reachable: false, identityMatch: false, ready: false, reason: 'Not listening.' };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Status Inspection (Per-Service Independent Status)
// ---------------------------------------------------------------------------
export async function getEnvironmentStatus(cfg) {
  const rtState = readRuntimeState(cfg);
  const pgRecord = rtState.services.postgres || null;
  const beRecord = rtState.services.backend || null;
  const feRecord = rtState.services.frontend || null;

  // 1. PostgreSQL status
  const pgCluster = probePgClusterStatus(cfg);
  const pgPortOpen = await isTcpPortOpen(cfg.pgHost, cfg.pgPort, 600);
  let pgStatus = 'stopped';
  let pgDetail = 'Cluster is stopped.';
  let pgPid = null;
  let pgManaged = Boolean(pgRecord && (!pgRecord.pid || !pgCluster.pid || pgRecord.pid === pgCluster.pid));
  if (pgCluster.running) {
    pgPid = pgCluster.pid;
    const dbConn = await probeDatabaseConnectivity(cfg);
    if (dbConn.ok) {
      pgStatus = pgManaged ? 'running/ready' : 'externally_managed';
      pgDetail = pgManaged
        ? `Cluster ready (DB ${cfg.envName} connected).`
        : `Verified cluster running externally (PID ${pgPid || 'unknown'}). Stop via "npm.cmd run pg:stop" or adopt with "node scripts/env-manager.mjs adopt".`;
    } else {
      pgStatus = 'unhealthy';
      pgDetail = `Cluster running (PID ${pgPid || 'unknown'}), but DB connectivity check failed: ${dbConn.reason}`;
    }
  } else if (pgPortOpen) {
    pgStatus = 'port_conflict';
    pgDetail = `Port ${cfg.pgPort} is occupied by another process (not the configured cluster at ${cfg.pgData}).`;
  } else if (pgRecord) {
    pgStatus = 'stale_pid';
    pgDetail = `Previously recorded PostgreSQL metadata (PID ${pgRecord.pid || 'unknown'}) is no longer running.`;
  }

  // 2. Backend status
  const beProbe = await probeBackend(cfg);
  const beVerify = beRecord ? verifyOwnedProcessIdentity(beRecord) : { alive: false, verified: false };
  let beStatus = 'stopped';
  let beDetail = 'Backend is stopped.';
  let bePid = beVerify.verified ? beRecord.pid : null;
  if (beProbe.identityMatch) {
    if (beProbe.ready) {
      beStatus = beVerify.verified ? 'running/ready' : 'externally_managed';
      beDetail = beVerify.verified ? 'Healthy & DB connected.' : 'Aethelgard backend is running externally (not started by manager).';
    } else {
      beStatus = 'unhealthy';
      beDetail = beProbe.reason;
    }
  } else if (beProbe.reachable) {
    beStatus = 'port_conflict';
    beDetail = beProbe.reason;
  } else if (beRecord) {
    beStatus = beVerify.pidReused ? 'stale_pid' : (beVerify.alive ? 'unhealthy' : 'stale_pid');
    beDetail = beVerify.reason || 'Recorded backend PID is not responding on HTTP.';
  }

  // 3. Frontend status
  const feProbe = await probeFrontend(cfg);
  const feVerify = feRecord ? verifyOwnedProcessIdentity(feRecord) : { alive: false, verified: false };
  let feStatus = 'stopped';
  let feDetail = 'Frontend (Vite) is stopped.';
  let fePid = feVerify.verified ? feRecord.pid : null;
  if (feProbe.identityMatch && feProbe.ready) {
    feStatus = feVerify.verified ? 'running/ready' : 'externally_managed';
    feDetail = feVerify.verified ? 'Serving wargame.html.' : 'Vite frontend is running externally (not started by manager).';
  } else if (feProbe.reachable) {
    feStatus = 'port_conflict';
    feDetail = feProbe.reason;
  } else if (feRecord) {
    feStatus = feVerify.pidReused ? 'stale_pid' : (feVerify.alive ? 'unhealthy' : 'stale_pid');
    feDetail = feVerify.reason || 'Recorded frontend PID is not responding on HTTP.';
  }

  const allReady =
    (pgStatus === 'running/ready' || pgStatus === 'externally_managed') &&
    (beStatus === 'running/ready' || beStatus === 'externally_managed') &&
    (feStatus === 'running/ready' || feStatus === 'externally_managed');

  return {
    environment: cfg.envName,
    allReady,
    urls: {
      remoteGame: cfg.remoteGameUrl,
      localPrototype: cfg.localPrototypeUrl,
      adminConsole: cfg.adminConsoleUrl,
      backendHealth: `${cfg.backendUrl}/api/health`,
      backendReady: `${cfg.backendUrl}/api/ready`
    },
    logsDir: cfg.logsDir,
    services: {
      postgres: {
        status: pgStatus,
        pid: pgPid,
        host: cfg.pgHost,
        port: cfg.pgPort,
        dataDir: cfg.pgData,
        managed: pgManaged,
        logFile: cfg.logs.postgres,
        detail: pgDetail
      },
      backend: {
        status: beStatus,
        pid: bePid,
        host: cfg.backendHost,
        port: cfg.backendPort,
        endpoint: cfg.backendUrl,
        managed: Boolean(beVerify.verified),
        logFile: cfg.logs.backend,
        detail: beDetail
      },
      frontend: {
        status: feStatus,
        pid: fePid,
        host: cfg.frontendHost,
        port: cfg.frontendPort,
        endpoint: cfg.frontendUrl,
        managed: Boolean(feVerify.verified),
        logFile: cfg.logs.frontend,
        detail: feDetail
      }
    }
  };
}

// ---------------------------------------------------------------------------
// Detached Child Spawning with Redacted File Logs (Exact Child PID Ownership)
// ---------------------------------------------------------------------------
function spawnManagedNodeService(cfg, { serviceName, args, envExtra, logPath, commandSignature }) {
  ensureRuntimeDirs(cfg);
  rotateLogIfOversized(logPath);

  // Use a lightweight detached redacting wrapper OR direct log fd?
  // Spawning node.exe directly with detached stdio file descriptors gives us the EXACT child PID
  // with zero wrapper process layer and survives closing the launcher window cleanly.
  // Backend already redacts Pino logs; we also write a timestamped start marker.
  fs.appendFileSync(logPath, `\n=== [${new Date().toISOString()}] Starting ${serviceName} ===\n`, 'utf8');
  const outFd = fs.openSync(logPath, 'a');
  const errFd = fs.openSync(logPath, 'a');

  const child = spawn(process.execPath, args, {
    cwd: cfg.repoRoot,
    env: Object.assign({}, process.env, envExtra || {}),
    detached: true,
    windowsHide: true,
    stdio: ['ignore', outFd, errFd]
  });

  const pid = child.pid;
  child.unref();
  try { fs.closeSync(outFd); } catch (_e) {}
  try { fs.closeSync(errFd); } catch (_e) {}

  const procInfo = inspectWindowsProcess(pid);
  return {
    pid,
    startedAt: new Date().toISOString(),
    executablePath: (procInfo && procInfo.executablePath) || process.execPath,
    creationDate: (procInfo && procInfo.creationDate) || '',
    commandSignature,
    logFile: logPath
  };
}

async function waitUntil(fn, timeoutMs, intervalMs = 250) {
  const deadline = Date.now() + timeoutMs;
  let lastResult = null;
  while (Date.now() < deadline) {
    lastResult = await fn();
    if (lastResult && lastResult.done) return lastResult;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return lastResult || { done: false, reason: 'Timed out.' };
}

async function stopVerifiedNodeService(cfg, serviceName, record, timeoutMs) {
  if (!record) return { ok: true, alreadyStopped: true };
  const check = verifyOwnedProcessIdentity(record);
  if (!check.alive) {
    return { ok: true, alreadyStopped: true, detail: check.reason };
  }
  if (!check.verified) {
    return { ok: false, unsafe: true, detail: check.reason };
  }

  appendManagerLog(cfg, 'INFO', `Stopping ${serviceName} (PID ${record.pid})...`);
  try {
    // Send SIGTERM first (triggers graceful SIGTERM handler in server/index.js)
    process.kill(record.pid, 'SIGTERM');
  } catch (err) {
    if (err && err.code === 'ESRCH') return { ok: true, alreadyStopped: true };
  }

  const res = await waitUntil(async () => {
    return { done: !isPidAlive(record.pid) };
  }, Math.min(timeoutMs, 5000), 200);

  if (res.done) {
    return { ok: true, stoppedPid: record.pid };
  }

  // Re-verify identity before non-force taskkill /T on Windows
  const preTaskkill = verifyOwnedProcessIdentity(record);
  if (!preTaskkill.alive) return { ok: true, stoppedPid: record.pid };
  if (!preTaskkill.verified) return { ok: false, unsafe: true, detail: preTaskkill.reason };
  try {
    execFileSync('taskkill.exe', ['/PID', String(record.pid), '/T'], { stdio: 'ignore', timeout: 4000 });
  } catch (_e) {}
  const res2 = await waitUntil(async () => ({ done: !isPidAlive(record.pid) }), 3000, 200);
  if (res2.done) return { ok: true, stoppedPid: record.pid };

  // Re-verify identity one last time before bounded /F on our exact verified PID
  const recheck = verifyOwnedProcessIdentity(record);
  if (recheck.alive && recheck.verified) {
    try {
      execFileSync('taskkill.exe', ['/PID', String(record.pid), '/T', '/F'], { stdio: 'ignore', timeout: 4000 });
    } catch (_e) {}
    const res3 = await waitUntil(async () => ({ done: !isPidAlive(record.pid) }), 2000, 200);
    if (res3.done) return { ok: true, stoppedPid: record.pid, forcedVerifiedPid: true };
  }
  return { ok: false, detail: `Failed to stop ${serviceName} (PID ${record.pid}) within timeout.` };
}

function stopOwnedPostgres(cfg) {
  const cluster = probePgClusterStatus(cfg);
  if (!cluster.running) {
    return { ok: true, alreadyStopped: true };
  }
  appendManagerLog(cfg, 'INFO', `Stopping PostgreSQL cluster at ${cfg.pgData} via pg_ctl stop -m fast...`);
  try {
    execFileSync(cfg.pgCtlPath, ['-D', cfg.pgData, 'stop', '-m', 'fast'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: Math.max(10000, cfg.shutdownTimeoutMs)
    });
    return { ok: true, stoppedPid: cluster.pid };
  } catch (err) {
    return { ok: false, detail: redactSecrets(`pg_ctl stop failed: ${(err && err.stderr) || (err && err.message) || 'unknown error'}`) };
  }
}

// ---------------------------------------------------------------------------
// Prerequisites Check (Zero auto-migration, zero auto-seed, zero auto-install)
// ---------------------------------------------------------------------------
export function checkPrerequisites(cfg) {
  const missing = [];
  if (!fs.existsSync(cfg.envLocalPath)) {
    missing.push(`Missing .env.local at ${cfg.envLocalPath}. Copy .env.example and configure local PostgreSQL credentials.`);
  }
  if (!fs.existsSync(cfg.pgCtlPath) || !fs.existsSync(cfg.pgIsReadyPath)) {
    missing.push(`Missing PostgreSQL binaries at ${cfg.pgBin}. Set AETHELGARD_PG_BIN or install portable PostgreSQL 17.12.`);
  }
  if (!fs.existsSync(path.join(cfg.pgData, 'PG_VERSION'))) {
    missing.push(`Missing initialized PostgreSQL cluster at ${cfg.pgData}. Set AETHELGARD_PG_DATA or initialize cluster first.`);
  }
  if (!fs.existsSync(cfg.backendEntry)) {
    missing.push(`Missing backend entrypoint at ${cfg.backendEntry}.`);
  }
  if (!fs.existsSync(cfg.viteBin)) {
    missing.push(`Missing Vite binary at ${cfg.viteBin}. Run "npm.cmd install" manually first.`);
  }
  return { ok: missing.length === 0, missing };
}

// ---------------------------------------------------------------------------
// Safe Explicit Adoption of Verified Running Project PostgreSQL Cluster
// ---------------------------------------------------------------------------
export async function adoptVerifiedServices(cfg) {
  const lock = acquireLifecycleLock(cfg, 'adopt');
  try {
    const rtState = readRuntimeState(cfg);
    const adopted = [];
    const pgCluster = probePgClusterStatus(cfg);
    if (pgCluster.running && (!rtState.services.postgres || rtState.services.postgres.pid !== pgCluster.pid)) {
      rtState.services.postgres = {
        pid: pgCluster.pid,
        startedAt: new Date().toISOString(),
        dataDir: cfg.pgData,
        adopted: true,
        logFile: cfg.logs.postgres
      };
      adopted.push(`postgres (PID ${pgCluster.pid})`);
    }
    writeRuntimeState(cfg, rtState);
    appendManagerLog(cfg, 'INFO', `Explicit adopt completed: ${adopted.join(', ') || 'none'}`);
    return { ok: true, adopted };
  } finally {
    lock.release();
  }
}

// ---------------------------------------------------------------------------
// START: PostgreSQL -> Backend -> Frontend (with Partial-Failure Rollback)
// ---------------------------------------------------------------------------
export async function startEnvironment(cfg, options = {}) {
  const lock = acquireLifecycleLock(cfg, 'start');
  const startedThisRun = [];
  const rtState = readRuntimeState(cfg);

  const rollbackNewlyStarted = async (reason) => {
    appendManagerLog(cfg, 'WARN', `Start failed (${reason}); rolling back services started by this invocation: ${startedThisRun.join(', ') || 'none'}`);
    let backendStopFailed = false;
    for (let i = startedThisRun.length - 1; i >= 0; i--) {
      const svc = startedThisRun[i];
      if (svc === 'frontend' && rtState.services.frontend) {
        const fr = await stopVerifiedNodeService(cfg, 'frontend', rtState.services.frontend, cfg.shutdownTimeoutMs);
        if (fr.ok) delete rtState.services.frontend;
      } else if (svc === 'backend' && rtState.services.backend) {
        const br = await stopVerifiedNodeService(cfg, 'backend', rtState.services.backend, cfg.shutdownTimeoutMs);
        if (br.ok) delete rtState.services.backend;
        else backendStopFailed = true;
      } else if (svc === 'postgres' && rtState.services.postgres && !backendStopFailed) {
        const pr = stopOwnedPostgres(cfg);
        if (pr.ok) delete rtState.services.postgres;
      }
    }
    writeRuntimeState(cfg, rtState);
  };

  try {
    const prereq = checkPrerequisites(cfg);
    if (!prereq.ok) {
      return { ok: false, code: 'MISSING_PREREQUISITES', errors: prereq.missing };
    }

    // 1. PostgreSQL
    const pgCluster = probePgClusterStatus(cfg);
    if (pgCluster.running) {
      const dbOk = await probeDatabaseConnectivity(cfg);
      if (!dbOk.ok) {
        return { ok: false, code: 'PG_UNHEALTHY', errors: [`PostgreSQL cluster is running, but database connectivity failed: ${dbOk.reason}`] };
      }
    } else {
      const pgPortBusy = await isTcpPortOpen(cfg.pgHost, cfg.pgPort, 600);
      if (pgPortBusy) {
        return { ok: false, code: 'PORT_CONFLICT', errors: [`Port ${cfg.pgPort} is already occupied by a process outside ${cfg.pgData}. Resolve the port conflict before starting.`] };
      }
      ensureRuntimeDirs(cfg);
      rotateLogIfOversized(cfg.logs.postgres);
      appendManagerLog(cfg, 'INFO', `Starting PostgreSQL cluster at ${cfg.pgData}...`);
      try {
        // stdio: 'ignore' prevents Windows postgres.exe from inheriting pipe handles and hanging pg_ctl start
        execFileSync(cfg.pgCtlPath, ['-D', cfg.pgData, '-l', cfg.logs.postgres, '-w', 'start'], {
          stdio: 'ignore',
          windowsHide: true,
          timeout: cfg.startupTimeoutMs
        });
      } catch (err) {
        // Clean up if postgres.exe actually spawned before pg_ctl timed out
        if (probePgClusterStatus(cfg).running) {
          stopOwnedPostgres(cfg);
        }
        return { ok: false, code: 'PG_START_FAILED', errors: [redactSecrets(`pg_ctl start failed (see ${cfg.logs.postgres}): ${(err && err.message) || 'unknown error'}`)] };
      }

      const pgReady = await waitUntil(async () => {
        if (!probePgIsReady(cfg)) return { done: false, reason: 'Waiting for pg_isready...' };
        const db = await probeDatabaseConnectivity(cfg);
        if (!db.ok) return { done: false, reason: db.reason };
        return { done: true };
      }, cfg.startupTimeoutMs, 300);

      const postCluster = probePgClusterStatus(cfg);
      rtState.services.postgres = {
        pid: postCluster.pid,
        startedAt: new Date().toISOString(),
        dataDir: cfg.pgData,
        adopted: false,
        logFile: cfg.logs.postgres
      };
      startedThisRun.push('postgres');
      writeRuntimeState(cfg, rtState);

      if (!pgReady.done) {
        await rollbackNewlyStarted('PostgreSQL readiness timeout');
        return { ok: false, code: 'PG_TIMEOUT', errors: [`PostgreSQL did not become ready within ${cfg.startupTimeoutMs}ms: ${pgReady.reason}`] };
      }
    }

    // 2. Backend (Fastify)
    if (!options.skipBackend) {
      const beProbe = await probeBackend(cfg);
      if (beProbe.identityMatch && beProbe.ready) {
        // Already running and healthy; do not start duplicate
      } else if (beProbe.reachable && !beProbe.identityMatch) {
        await rollbackNewlyStarted(`Backend port ${cfg.backendPort} conflict`);
        return { ok: false, code: 'PORT_CONFLICT', errors: [beProbe.reason] };
      } else if (beProbe.identityMatch && !beProbe.ready) {
        await rollbackNewlyStarted('Existing backend is unhealthy');
        return { ok: false, code: 'BACKEND_UNHEALTHY', errors: [beProbe.reason] };
      } else {
        appendManagerLog(cfg, 'INFO', `Starting authoritative backend on ${cfg.backendUrl}...`);
        const beArgs = [cfg.backendEntry];
        if (cfg.envName === 'test') beArgs.push('--test');
        const beRec = spawnManagedNodeService(cfg, {
          serviceName: 'backend',
          args: beArgs,
          envExtra: {
            AETHELGARD_HOST: cfg.backendHost,
            AETHELGARD_PORT: String(cfg.backendPort),
            AETHELGARD_USE_TEST_DB: cfg.envName === 'test' ? '1' : '0'
          },
          logPath: cfg.logs.backend,
          commandSignature: 'server\\index.js'
        });
        rtState.services.backend = beRec;
        startedThisRun.push('backend');
        writeRuntimeState(cfg, rtState);

        const beReady = await waitUntil(async () => {
          if (!isPidAlive(beRec.pid)) {
            return { done: false, exitedEarly: true, reason: `Backend process (PID ${beRec.pid}) exited before becoming ready. Check ${cfg.logs.backend}.` };
          }
          const p = await probeBackend(cfg);
          if (p.identityMatch && p.ready) return { done: true };
          return { done: false, reason: p.reason };
        }, cfg.startupTimeoutMs, 250);

        if (!beReady.done) {
          await rollbackNewlyStarted(beReady.reason || 'Backend readiness timeout');
          return { ok: false, code: 'BACKEND_START_FAILED', errors: [`Backend failed to become ready: ${beReady.reason}`] };
        }
      }
    }

    // 3. Frontend (Vite)
    if (!options.skipFrontend) {
      const feProbe = await probeFrontend(cfg);
      if (feProbe.identityMatch && feProbe.ready) {
        // Already running and healthy; do not start duplicate
      } else if (feProbe.reachable && !feProbe.identityMatch) {
        await rollbackNewlyStarted(`Frontend port ${cfg.frontendPort} conflict`);
        return { ok: false, code: 'PORT_CONFLICT', errors: [feProbe.reason] };
      } else {
        appendManagerLog(cfg, 'INFO', `Starting Vite frontend on ${cfg.frontendUrl}...`);
        const feArgs = [cfg.viteBin, '--host', cfg.frontendHost, '--port', String(cfg.frontendPort), '--strictPort'];
        if (cfg.envName === 'test' || cfg.frontendPort !== 5173) {
          feArgs.push('--bypass-lock');
        }
        const feRec = spawnManagedNodeService(cfg, {
          serviceName: 'frontend',
          args: feArgs,
          envExtra: {},
          logPath: cfg.logs.frontend,
          commandSignature: 'vite.js'
        });
        rtState.services.frontend = feRec;
        startedThisRun.push('frontend');
        writeRuntimeState(cfg, rtState);

        const feReady = await waitUntil(async () => {
          if (!isPidAlive(feRec.pid)) {
            return { done: false, exitedEarly: true, reason: `Frontend process (PID ${feRec.pid}) exited before becoming ready. Check ${cfg.logs.frontend}.` };
          }
          const p = await probeFrontend(cfg);
          if (p.identityMatch && p.ready) return { done: true };
          return { done: false, reason: p.reason };
        }, cfg.startupTimeoutMs, 250);

        if (!feReady.done) {
          await rollbackNewlyStarted(feReady.reason || 'Frontend readiness timeout');
          return { ok: false, code: 'FRONTEND_START_FAILED', errors: [`Frontend failed to become ready: ${feReady.reason}`] };
        }
      }
    }

    appendManagerLog(cfg, 'INFO', `Environment start complete (started: ${startedThisRun.join(', ') || 'already running'}).`);
    const status = await getEnvironmentStatus(cfg);
    return { ok: true, started: startedThisRun, status };
  } finally {
    lock.release();
  }
}

// ---------------------------------------------------------------------------
// STOP: Frontend -> Backend -> Owned PostgreSQL (Strict Safe Order)
// ---------------------------------------------------------------------------
export async function stopEnvironment(cfg) {
  const lock = acquireLifecycleLock(cfg, 'stop');
  const rtState = readRuntimeState(cfg);
  const notes = [];
  const errors = [];
  const stopped = [];

  try {
    // 1. Stop Frontend first
    if (rtState.services.frontend) {
      const feRes = await stopVerifiedNodeService(cfg, 'frontend', rtState.services.frontend, cfg.shutdownTimeoutMs);
      if (!feRes.ok) {
        if (feRes.unsafe) {
          notes.push(feRes.detail);
          delete rtState.services.frontend;
        } else {
          errors.push(feRes.detail);
        }
      } else {
        if (feRes.stoppedPid) stopped.push(`frontend (PID ${feRes.stoppedPid})`);
        delete rtState.services.frontend;
      }
    } else {
      const feProbe = await probeFrontend(cfg);
      if (feProbe.identityMatch) {
        notes.push(`Frontend on ${cfg.frontendUrl} is externally managed; stop it in its own terminal.`);
      }
    }

    // 2. Stop Backend gracefully (allow scheduler & PG pool to drain)
    let backendStillLive = false;
    if (rtState.services.backend) {
      const beRes = await stopVerifiedNodeService(cfg, 'backend', rtState.services.backend, cfg.shutdownTimeoutMs);
      if (!beRes.ok) {
        if (beRes.unsafe) {
          notes.push(beRes.detail);
          delete rtState.services.backend;
        } else {
          errors.push(beRes.detail);
          backendStillLive = true;
        }
      } else {
        if (beRes.stoppedPid) stopped.push(`backend (PID ${beRes.stoppedPid})`);
        delete rtState.services.backend;
      }
    } else {
      const beProbe = await probeBackend(cfg);
      if (beProbe.identityMatch) {
        notes.push(`Backend on ${cfg.backendUrl} is externally managed; stop it in its own terminal before stopping PostgreSQL.`);
        backendStillLive = true;
      }
    }

    // Re-check for any externally running Aethelgard backend before stopping PostgreSQL
    if (!backendStillLive) {
      const extBeProbe = await probeBackend(cfg);
      if (extBeProbe.identityMatch) {
        notes.push(`Backend on ${cfg.backendUrl} is externally managed; stop it in its own terminal before stopping PostgreSQL.`);
        backendStillLive = true;
      }
    }

    // 3. Stop Owned/Adopted PostgreSQL ONLY if backend is safely stopped and cluster PID matches
    if (rtState.services.postgres) {
      const livePg = probePgClusterStatus(cfg);
      const pgPidMismatch = Boolean(livePg.running && rtState.services.postgres.pid && livePg.pid && rtState.services.postgres.pid !== livePg.pid);
      if (pgPidMismatch) {
        notes.push(`PostgreSQL cluster PID (${livePg.pid}) differs from recorded PID (${rtState.services.postgres.pid}); treating as externally restarted and leaving untouched.`);
        delete rtState.services.postgres;
      } else if (backendStillLive) {
        errors.push('Refusing to stop PostgreSQL while backend is still running.');
      } else {
        const pgRes = stopOwnedPostgres(cfg);
        if (!pgRes.ok) {
          errors.push(pgRes.detail);
        } else {
          if (pgRes.stoppedPid) stopped.push(`postgres (PID ${pgRes.stoppedPid})`);
          delete rtState.services.postgres;
        }
      }
    } else {
      const pgCluster = probePgClusterStatus(cfg);
      if (pgCluster.running) {
        notes.push(`PostgreSQL cluster (PID ${pgCluster.pid || 'unknown'}) is externally managed; stop via "npm.cmd run pg:stop" or adopt it first.`);
      }
    }

    writeRuntimeState(cfg, rtState);
    appendManagerLog(cfg, errors.length > 0 ? 'WARN' : 'INFO', `Stop completed (stopped: ${stopped.join(', ') || 'none'}, errors: ${errors.length})`);
    const status = await getEnvironmentStatus(cfg);
    return { ok: errors.length === 0, stopped, notes, errors, status };
  } finally {
    lock.release();
  }
}

export async function restartEnvironment(cfg, options = {}) {
  const stopRes = await stopEnvironment(cfg);
  if (!stopRes.ok) {
    return {
      ok: false,
      code: 'RESTART_STOP_FAILED',
      errors: ['Restart aborted because clean stop did not complete:'].concat(stopRes.errors || []),
      notes: stopRes.notes || [],
      status: stopRes.status
    };
  }
  return await startEnvironment(cfg, options);
}

export function openUrlInBrowser(url) {
  try {
    // rundll32 avoids cmd.exe splitting URLs containing '&' (e.g. ?authority=remote&api=...)
    const child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], {
      detached: true,
      windowsHide: true,
      stdio: 'ignore'
    });
    child.unref();
    return { ok: true, url };
  } catch (err) {
    return { ok: false, url, reason: String(err && err.message || 'Browser launch failed.') };
  }
}

export function readRecentLogs(cfg, service = 'all', maxLines = 30) {
  const targets = service === 'all'
    ? ['manager', 'postgres', 'backend', 'frontend']
    : [service];
  const out = {};
  for (const name of targets) {
    const p = cfg.logs[name];
    if (!p || !fs.existsSync(p)) {
      out[name] = '(no log file yet)';
      continue;
    }
    const raw = fs.readFileSync(p, 'utf8');
    const lines = raw.split(/\r?\n/).slice(-maxLines);
    out[name] = redactSecrets(lines.join('\n'));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Pretty Console Formatter
// ---------------------------------------------------------------------------
function printStatusSummary(st) {
  console.log(`\n=== Aethelgard Local Environment Status (${st.environment}) ===`);
  console.log(`Overall Ready : ${st.allReady ? 'YES (All services ready)' : 'NO'}`);
  for (const key of ['postgres', 'backend', 'frontend']) {
    const s = st.services[key];
    const pidStr = s.pid ? `PID ${s.pid}` : 'PID -';
    console.log(`  - ${key.padEnd(9)} : ${s.status.padEnd(19)} | ${s.host}:${s.port} | ${pidStr} | ${s.detail}`);
  }
  console.log(`Remote Game   : ${st.urls.remoteGame}`);
  console.log(`Local Proto   : ${st.urls.localPrototype}`);
  console.log(`Admin Console : ${st.urls.adminConsole}`);
  console.log(`Logs Dir      : ${st.logsDir}\n`);
}

// ---------------------------------------------------------------------------
// CLI Entrypoint
// ---------------------------------------------------------------------------
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = process.argv.slice(2);
  const cmd = (args[0] || 'status').toLowerCase();
  const asJson = args.includes('--json');
  const shouldOpen = args.includes('--open');
  const openLocal = args.includes('--local');
  const useTestDb = args.includes('--test');

  const cfg = resolveEnvConfig({ useTestDb });

  try {
    if (cmd === 'status') {
      const st = await getEnvironmentStatus(cfg);
      if (asJson) {
        console.log(JSON.stringify(st, null, 2));
      } else {
        printStatusSummary(st);
      }
      process.exit(st.allReady ? 0 : 1);
    } else if (cmd === 'start') {
      const res = await startEnvironment(cfg);
      if (asJson) {
        console.log(JSON.stringify(res, null, 2));
      } else if (!res.ok) {
        console.error(`\n[START FAILED] (${res.code || 'ERROR'})`);
        for (const e of (res.errors || [])) console.error(`  - ${e}`);
      } else {
        console.log(`\n[START OK] Started: ${res.started.length > 0 ? res.started.join(', ') : 'all services were already healthy'}`);
        printStatusSummary(res.status);
        if (shouldOpen) {
          const targetUrl = openLocal ? cfg.localPrototypeUrl : cfg.remoteGameUrl;
          const opened = openUrlInBrowser(targetUrl);
          if (!opened.ok) {
            console.log(`Browser launch failed; open manually: ${targetUrl}`);
          } else {
            console.log(`Opened browser to: ${targetUrl}`);
          }
        }
      }
      process.exit(res.ok ? 0 : (res.code === 'PORT_CONFLICT' ? 2 : 1));
    } else if (cmd === 'stop') {
      if (!asJson) {
        console.log('Note: Stopping local processes does NOT administratively pause campaign time; continuous game time advances during downtime.');
      }
      const res = await stopEnvironment(cfg);
      if (asJson) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(`\n[STOP ${res.ok ? 'OK' : 'INCOMPLETE'}] Stopped: ${res.stopped.length > 0 ? res.stopped.join(', ') : 'none (already stopped or external)'}`);
        for (const n of (res.notes || [])) console.log(`  Note: ${n}`);
        for (const e of (res.errors || [])) console.error(`  Error: ${e}`);
        printStatusSummary(res.status);
      }
      process.exit(res.ok ? 0 : 1);
    } else if (cmd === 'restart') {
      if (!asJson) {
        console.log('Note: Restarting local processes does NOT administratively pause campaign time; overdue construction is reconciled on startup.');
      }
      const res = await restartEnvironment(cfg);
      if (asJson) {
        console.log(JSON.stringify(res, null, 2));
      } else if (!res.ok) {
        console.error(`\n[RESTART FAILED] (${res.code || 'ERROR'})`);
        for (const e of (res.errors || [])) console.error(`  - ${e}`);
        for (const n of (res.notes || [])) console.log(`  Note: ${n}`);
      } else {
        console.log('\n[RESTART OK]');
        printStatusSummary(res.status);
      }
      process.exit(res.ok ? 0 : 1);
    } else if (cmd === 'adopt') {
      const res = await adoptVerifiedServices(cfg);
      if (asJson) console.log(JSON.stringify(res, null, 2));
      else console.log(`[ADOPT OK] Adopted: ${res.adopted.length > 0 ? res.adopted.join(', ') : 'none'}`);
      process.exit(0);
    } else if (cmd === 'open') {
      const targetUrl = openLocal ? cfg.localPrototypeUrl : cfg.remoteGameUrl;
      const opened = openUrlInBrowser(targetUrl);
      if (asJson) console.log(JSON.stringify(opened));
      else console.log(opened.ok ? `Opened: ${targetUrl}` : `Could not open browser automatically. Open manually: ${targetUrl}`);
      process.exit(0);
    } else if (cmd === 'open-admin') {
      const targetUrl = cfg.adminConsoleUrl;
      const opened = openUrlInBrowser(targetUrl);
      if (asJson) console.log(JSON.stringify(opened));
      else console.log(opened.ok ? `Opened Administration Console: ${targetUrl}` : `Could not open browser automatically. Open manually: ${targetUrl}`);
      process.exit(0);
    } else if (cmd === 'logs') {
      const svc = args[1] && !args[1].startsWith('--') ? args[1] : 'all';
      const logs = readRecentLogs(cfg, svc, 30);
      if (asJson) {
        console.log(JSON.stringify(logs, null, 2));
      } else {
        for (const [k, v] of Object.entries(logs)) {
          console.log(`\n--- ${k.toUpperCase()} (${cfg.logs[k]}) ---`);
          console.log(v);
        }
      }
      process.exit(0);
    } else {
      console.error(`Unknown command "${cmd}". Usage: node scripts/env-manager.mjs <start|stop|restart|status|open|logs|adopt> [--open] [--local] [--json]`);
      process.exit(1);
    }
  } catch (err) {
    const code = (err && err.code) || 'ERROR';
    const msg = redactSecrets(err && err.message ? err.message : String(err));
    if (asJson) {
      console.log(JSON.stringify({ ok: false, code, errors: [msg] }, null, 2));
    } else {
      console.error(`[ERROR] (${code}): ${msg}`);
    }
    process.exit(code === 'LIFECYCLE_LOCKED' ? 2 : 1);
  }
}
