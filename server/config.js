// Server Runtime Configuration Loader (MCF-03 / AT-F04.1)
// Loads .env.local (gitignored) if present without requiring external dotenv packages.
// Never logs secrets or credentials.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const REPO_ROOT = path.resolve(__dirname, '..');

let _envLoaded = false;

export function loadLocalEnvFile(envPath) {
  const target = envPath || path.join(REPO_ROOT, '.env.local');
  if (!fs.existsSync(target)) return false;
  const raw = fs.readFileSync(target, 'utf8');
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
  return true;
}

export function getServerConfig(overrides) {
  if (!_envLoaded) {
    loadLocalEnvFile();
    _envLoaded = true;
  }
  const ov = overrides || {};
  const isTest = ov.useTestDb === true || process.env.AETHELGARD_USE_TEST_DB === '1';
  const host = String(ov.host || process.env.AETHELGARD_HOST || '127.0.0.1').trim();
  const port = Number(ov.port !== undefined ? ov.port : (process.env.AETHELGARD_PORT || 3001));
  const allowedOriginsRaw = String(
    ov.allowedOrigins ||
    process.env.AETHELGARD_ALLOWED_ORIGINS ||
    'http://127.0.0.1:5173,http://127.0.0.1:4173,http://localhost:5173,http://localhost:4173'
  );
  const allowedOrigins = allowedOriginsRaw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const databaseUrl = ov.databaseUrl || (isTest ? process.env.DATABASE_TEST_URL : process.env.DATABASE_URL) || '';
  const migrationUrl = ov.migrationUrl || (isTest ? process.env.DATABASE_TEST_MIGRATION_URL : process.env.DATABASE_MIGRATION_URL) || databaseUrl;
  const betterAuthSecret = ov.betterAuthSecret || process.env.BETTER_AUTH_SECRET || '';
  const betterAuthUrl = ov.betterAuthUrl || process.env.BETTER_AUTH_URL || ('http://' + host + ':' + port);
  const schedulerPollMs = Math.max(50, Number(ov.schedulerPollMs || process.env.AETHELGARD_SCHEDULER_POLL_MS || 500));

  return {
    host,
    port,
    isTest,
    allowedOrigins,
    databaseUrl,
    migrationUrl,
    betterAuthSecret,
    betterAuthUrl,
    schedulerPollMs,
    isProduction: process.env.NODE_ENV === 'production'
  };
}
