#!/usr/bin/env node
/**
 * Aethelgard Engineering Knowledge Base — Deterministic Static Repository Indexer (ENG-01)
 *
 * Generates searchable, deterministic technical indexes under docs/engineering/index/
 * using pure Node.js built-ins. Never executes arbitrary source modules, never touches
 * databases, and excludes credentials, runtime logs, backups, node_modules, Game Design/,
 * and generated bundles.
 *
 * Usage:
 *   node scripts/generate-engineering-index.mjs                 # regenerate index files
 *   node scripts/generate-engineering-index.mjs --check         # fail (exit 1) if working-tree index is stale or doc refs broken
 *   node scripts/generate-engineering-index.mjs --check --staged # read-only check against exact staged Git commit contents
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const OUT_DIR = path.join(REPO_ROOT, 'docs', 'engineering', 'index');
const OUT_JSON = path.join(OUT_DIR, 'repo-index.json');
const OUT_MD = path.join(OUT_DIR, 'GENERATED_INDEX_SUMMARY.md');

const SCAN_ROOTS = ['src', 'server', 'scripts', 'tests'];
const CODE_EXTENSIONS = new Set(['.js', '.mjs', '.cjs']);
const EXCLUDED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'dist-web',
  'test-results',
  'playwright-report',
  '.aethelgard-runtime',
  'Game Design',
  'backups'
]);

function toPosix(relPath) {
  return relPath.split(path.sep).join('/');
}

function readUtf8(absPath) {
  return fs.readFileSync(absPath, 'utf8').replace(/\r\n/g, '\n');
}

function walkCodeFiles(rootDir) {
  const results = [];
  if (!fs.existsSync(rootDir)) return results;

  function visit(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (EXCLUDED_DIRS.has(entry.name)) continue;
      if (entry.name.startsWith('.env')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(full);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (CODE_EXTENSIONS.has(ext)) {
          results.push(full);
        }
      }
    }
  }

  visit(rootDir);
  return results;
}

/**
 * Strip single-line and multi-line comments while preserving line count.
 * Avoids touching comment-like sequences inside quoted strings.
 */
function stripJsComments(source) {
  let out = '';
  let i = 0;
  const len = source.length;
  let state = 'code'; // code | single | double | template | lineComment | blockComment
  while (i < len) {
    const ch = source[i];
    const next = i + 1 < len ? source[i + 1] : '';
    if (state === 'code') {
      if (ch === '/' && next === '/') {
        state = 'lineComment';
        out += '  ';
        i += 2;
      } else if (ch === '/' && next === '*') {
        state = 'blockComment';
        out += '  ';
        i += 2;
      } else if (ch === '\'') {
        state = 'single';
        out += ch;
        i += 1;
      } else if (ch === '"') {
        state = 'double';
        out += ch;
        i += 1;
      } else if (ch === '`') {
        state = 'template';
        out += ch;
        i += 1;
      } else {
        out += ch;
        i += 1;
      }
    } else if (state === 'lineComment') {
      if (ch === '\n') {
        state = 'code';
        out += '\n';
      } else {
        out += ' ';
      }
      i += 1;
    } else if (state === 'blockComment') {
      if (ch === '*' && next === '/') {
        state = 'code';
        out += '  ';
        i += 2;
      } else if (ch === '\n') {
        out += '\n';
        i += 1;
      } else {
        out += ' ';
        i += 1;
      }
    } else if (state === 'single') {
      out += ch;
      if (ch === '\\' && i + 1 < len) {
        out += next;
        i += 2;
      } else {
        if (ch === '\'') state = 'code';
        i += 1;
      }
    } else if (state === 'double') {
      out += ch;
      if (ch === '\\' && i + 1 < len) {
        out += next;
        i += 2;
      } else {
        if (ch === '"') state = 'code';
        i += 1;
      }
    } else if (state === 'template') {
      out += ch;
      if (ch === '\\' && i + 1 < len) {
        out += next;
        i += 2;
      } else {
        if (ch === '`') state = 'code';
        i += 1;
      }
    }
  }
  return out;
}

function resolveImportTarget(fromRelPosix, specifier) {
  if (!specifier.startsWith('.')) return specifier;
  const baseDir = path.posix.dirname(fromRelPosix);
  return path.posix.normalize(path.posix.join(baseDir, specifier));
}

function createFsSource() {
  return {
    mode: 'working-tree',
    exists(relPosix) {
      return fs.existsSync(path.join(REPO_ROOT, relPosix));
    },
    read(relPosix) {
      return readUtf8(path.join(REPO_ROOT, relPosix));
    },
    listCodeFiles(rootRel) {
      return walkCodeFiles(path.join(REPO_ROOT, rootRel)).map(abs =>
        toPosix(path.relative(REPO_ROOT, abs))
      );
    },
    listDirFiles(dirRel, extFilter) {
      const absDir = path.join(REPO_ROOT, dirRel);
      if (!fs.existsSync(absDir)) return [];
      return fs.readdirSync(absDir)
        .filter(f => !extFilter || f.endsWith(extFilter))
        .sort()
        .map(f => `${dirRel}/${f}`);
    }
  };
}

function createStagedGitSource() {
  const rawList = execFileSync('git', ['ls-files', '--cached', '-z'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024
  });
  const stagedFiles = rawList.split('\0').filter(Boolean);
  const stagedSet = new Set(stagedFiles);
  const cache = new Map();

  function isExcludedRel(relPosix) {
    const parts = relPosix.split('/');
    for (const part of parts) {
      if (EXCLUDED_DIRS.has(part)) return true;
      if (part.startsWith('.env')) return true;
    }
    return false;
  }

  return {
    mode: 'staged',
    exists(relPosix) {
      return stagedSet.has(relPosix);
    },
    read(relPosix) {
      if (cache.has(relPosix)) return cache.get(relPosix);
      const content = execFileSync('git', ['show', `:${relPosix}`], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024
      }).replace(/\r\n/g, '\n');
      cache.set(relPosix, content);
      return content;
    },
    listCodeFiles(rootRel) {
      const prefix = `${rootRel}/`;
      return stagedFiles
        .filter(rel => rel.startsWith(prefix) && !isExcludedRel(rel) && CODE_EXTENSIONS.has(path.posix.extname(rel).toLowerCase()))
        .sort();
    },
    listDirFiles(dirRel, extFilter) {
      const prefix = `${dirRel}/`;
      return stagedFiles
        .filter(rel => {
          if (!rel.startsWith(prefix)) return false;
          const rest = rel.slice(prefix.length);
          if (rest.includes('/')) return false;
          return !extFilter || rest.endsWith(extFilter);
        })
        .sort();
    }
  };
}

function extractModuleMetadata(source, rel) {
  const raw = source.read(rel);
  const clean = stripJsComments(raw);
  const lines = raw.split('\n').length;
  const bytes = Buffer.byteLength(raw, 'utf8');

  const importsSet = new Set();
  const reImportFrom = /(?:^|[\n;])\s*import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  let m;
  while ((m = reImportFrom.exec(clean)) !== null) {
    importsSet.add(resolveImportTarget(rel, m[1]));
  }
  const reReExportFrom = /(?:^|[\n;])\s*export\s+(?:\*|\{[\s\S]*?\})\s+from\s+['"]([^'"]+)['"]/g;
  while ((m = reReExportFrom.exec(clean)) !== null) {
    importsSet.add(resolveImportTarget(rel, m[1]));
  }

  const exportsSet = new Set();
  const reExportDecl = /(?:^|\n)\s*export\s+(?:async\s+)?(?:function\*?|class|const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g;
  while ((m = reExportDecl.exec(clean)) !== null) {
    exportsSet.add(m[1]);
  }
  const reExportList = /(?:^|\n)\s*export\s*\{([^}]+)\}/g;
  while ((m = reExportList.exec(clean)) !== null) {
    const parts = m[1].split(',');
    for (const part of parts) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const asMatch = trimmed.match(/^[A-Za-z_$][A-Za-z0-9_$]*\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)$/);
      exportsSet.add(asMatch ? asMatch[1] : trimmed);
    }
  }
  if (/(?:^|\n)\s*export\s+default\b/.test(clean)) {
    exportsSet.add('default');
  }

  return {
    path: rel,
    lines,
    bytes,
    imports: Array.from(importsSet).sort(),
    exports: Array.from(exportsSet).sort()
  };
}

function extractObjectMap(source, exportName) {
  const re = new RegExp(`export\\s+const\\s+${exportName}\\s*=\\s*\\{([\\s\\S]*?)\\n\\};`);
  const match = source.match(re);
  if (!match) return [];
  const entries = [];
  const lineRe = /^\s*([A-Z0-9_]+)\s*:\s*['"]([^'"]+)['"]/gm;
  let m;
  while ((m = lineRe.exec(match[1])) !== null) {
    entries.push({ key: m[1], value: m[2] });
  }
  return entries;
}

function extractCommandSet(source, exportName, commandKeyToValue) {
  const re = new RegExp(`export\\s+const\\s+${exportName}\\s*=\\s*new\\s+Set\\(\\[([\\s\\S]*?)\\]\\);`);
  const match = source.match(re);
  if (!match) return new Set();
  const result = new Set();
  const itemRe = /COMMAND_TYPES\.([A-Z0-9_]+)/g;
  let m;
  while ((m = itemRe.exec(match[1])) !== null) {
    const val = commandKeyToValue.get(m[1]);
    if (val) result.add(val);
  }
  return result;
}

function extractHandlerCases(source, rel, keyToValueMap, prefixName) {
  const lines = source.read(rel).split('\n');
  const map = new Map();
  const reCaseKey = new RegExp(`case\\s+${prefixName}\\.([A-Z0-9_]+)\\s*:`);
  const reIfKey = new RegExp(`if\\s*\\(\\s*cmdType\\s*===\\s*${prefixName}\\.([A-Z0-9_]+)\\b`);
  const reStr = /case\s+['"]([A-Z0-9_]+)['"]\s*:/;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const mk = line.match(reCaseKey) || line.match(reIfKey);
    if (mk && keyToValueMap.has(mk[1])) {
      const cmd = keyToValueMap.get(mk[1]);
      if (!map.has(cmd)) map.set(cmd, `${rel}:${i + 1}`);
      continue;
    }
    const ms = line.match(reStr);
    if (ms) {
      if (!map.has(ms[1])) map.set(ms[1], `${rel}:${i + 1}`);
    }
  }
  return map;
}

function extractCommands(source) {
  const wargameConstants = source.read('src/wargame/constants.js');
  const commandContract = source.read('src/core/commandContract.js');

  const strategyEntries = extractObjectMap(wargameConstants, 'COMMAND_TYPES');
  const dungeonEntries = extractObjectMap(commandContract, 'DUNGEON_COMMAND_TYPES');
  const privilegedEntries = extractObjectMap(commandContract, 'PRIVILEGED_COMMAND_TYPES');

  const strategyKeyToVal = new Map(strategyEntries.map(e => [e.key, e.value]));
  const dungeonKeyToVal = new Map(dungeonEntries.map(e => [e.key, e.value]));
  const privKeyToVal = new Map(privilegedEntries.map(e => [e.key, e.value]));

  const cityScoped = extractCommandSet(commandContract, 'CITY_SCOPED_STRATEGY_COMMANDS', strategyKeyToVal);
  const remoteHttpAuth = extractCommandSet(commandContract, 'REMOTE_HTTP_AUTHORITATIVE_COMMANDS', strategyKeyToVal);
  const remoteSafe = extractCommandSet(commandContract, 'REMOTE_SAFE_STRATEGY_COMMANDS', strategyKeyToVal);

  const strategyHandlers = extractHandlerCases(
    source,
    'src/wargame/engine/commandBus.js',
    strategyKeyToVal,
    'COMMAND_TYPES'
  );
  const dungeonHandlers = extractHandlerCases(
    source,
    'src/core/appCommandRouter.js',
    dungeonKeyToVal,
    'DUNGEON_COMMAND_TYPES'
  );
  const privHandlers = extractHandlerCases(
    source,
    'src/core/privilegedCommands.js',
    privKeyToVal,
    'PRIVILEGED_COMMAND_TYPES'
  );

  const strategy = strategyEntries.map(e => ({
    id: e.value,
    constant: `COMMAND_TYPES.${e.key}`,
    domain: 'strategy',
    cityScoped: cityScoped.has(e.value),
    serverAuthoritative: remoteHttpAuth.has(e.value),
    remoteSafeFlagged: remoteSafe.has(e.value),
    localHandler: strategyHandlers.get(e.value) || 'unmapped_in_static_scan'
  })).sort((a, b) => a.id.localeCompare(b.id));

  const dungeon = dungeonEntries.map(e => ({
    id: e.value,
    constant: `DUNGEON_COMMAND_TYPES.${e.key}`,
    domain: 'dungeon',
    serverAuthoritative: false,
    localHandler: dungeonHandlers.get(e.value) || 'unmapped_in_static_scan'
  })).sort((a, b) => a.id.localeCompare(b.id));

  const privileged = privilegedEntries.map(e => ({
    id: e.value,
    constant: `PRIVILEGED_COMMAND_TYPES.${e.key}`,
    domain: 'privileged',
    serverAuthoritative: false,
    localHandler: privHandlers.get(e.value) || 'unmapped_in_static_scan'
  })).sort((a, b) => a.id.localeCompare(b.id));

  return {
    summary: {
      strategyTotal: strategy.length,
      strategyServerAuthoritative: strategy.filter(c => c.serverAuthoritative).length,
      strategyRemoteSafeFlagged: strategy.filter(c => c.remoteSafeFlagged).length,
      dungeonTotal: dungeon.length,
      privilegedTotal: privileged.length
    },
    allowlists: {
      REMOTE_HTTP_AUTHORITATIVE_COMMANDS: Array.from(remoteHttpAuth).sort(),
      REMOTE_SAFE_STRATEGY_COMMANDS: Array.from(remoteSafe).sort(),
      CITY_SCOPED_STRATEGY_COMMANDS: Array.from(cityScoped).sort()
    },
    strategy,
    dungeon,
    privileged
  };
}

function extractRoutes(source) {
  const routeFiles = [
    'server/routes/api.js',
    'server/routes/adminApi.js'
  ];
  const routes = [];
  const re = /fastify\.(get|post|patch|put|delete)\(\s*['"]([^'"]+)['"]/;
  for (const rel of routeFiles) {
    const lines = source.read(rel).split('\n');
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(re);
      if (m) {
        routes.push({
          method: m[1].toUpperCase(),
          path: m[2],
          file: rel,
          line: i + 1,
          channel: rel.endsWith('adminApi.js') ? 'admin' : 'player_or_public'
        });
      }
    }
  }
  return routes.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
}

function extractDatabase(source) {
  const schemaText = source.read('server/db/schema.js');
  const schemaLines = schemaText.split('\n');

  const tables = [];
  const tableRe = /^export\s+const\s+([A-Za-z0-9_]+)\s*=\s*pgTable\(\s*['"]([^'"]+)['"]/;
  for (let i = 0; i < schemaLines.length; i++) {
    const m = schemaLines[i].match(tableRe);
    if (!m) continue;
    const exportName = m[1];
    const tableName = m[2];
    const columns = [];
    for (let j = i + 1; j < schemaLines.length; j++) {
      if (/^\}\s*(?:,|\))/.test(schemaLines[j])) break;
      const cm = schemaLines[j].match(/^\s+([A-Za-z0-9_]+)\s*:\s*[A-Za-z0-9_]+\(\s*['"]([^'"]+)['"]/);
      if (cm) columns.push(cm[2]);
    }
    tables.push({
      table: tableName,
      drizzleExport: exportName,
      schemaLine: i + 1,
      columnCount: columns.length,
      columns
    });
  }
  tables.sort((a, b) => a.table.localeCompare(b.table));

  const migrations = [];
  const migFiles = source.listDirFiles('server/db/migrations', '.sql');
  for (const relMig of migFiles) {
    const sql = source.read(relMig);
    const createdTables = [];
    const alteredTables = [];
    let m;
    const reCreate = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"([^"]+)"|([a-zA-Z0-9_]+))/gi;
    while ((m = reCreate.exec(sql)) !== null) {
      createdTables.push(m[1] || m[2]);
    }
    const reAlter = /ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:"([^"]+)"|([a-zA-Z0-9_]+))/gi;
    while ((m = reAlter.exec(sql)) !== null) {
      const name = m[1] || m[2];
      if (!alteredTables.includes(name)) alteredTables.push(name);
    }
    migrations.push({
      file: relMig,
      lines: sql.split('\n').length,
      createdTables: Array.from(new Set(createdTables)).sort(),
      alteredTables: alteredTables.sort()
    });
  }

  return {
    schemaFile: 'server/db/schema.js',
    tableCount: tables.length,
    tables,
    migrationCount: migrations.length,
    migrations
  };
}

function extractTests(source) {
  const pkg = JSON.parse(source.read('package.json'));
  const scripts = Object.entries(pkg.scripts || {})
    .filter(([k]) => /^(test|verify|benchmark)/.test(k))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, command]) => ({ name, command }));

  const testFiles = [];
  const candidateFiles = [
    ...source.listCodeFiles('tests/e2e'),
    ...source.listCodeFiles('server/test'),
    ...source.listCodeFiles('src/test'),
    ...source.listCodeFiles('src/wargame/test'),
    ...(source.exists('scripts/test-env-manager.mjs') ? ['scripts/test-env-manager.mjs'] : [])
  ];

  const uniqueFiles = Array.from(new Set(candidateFiles)).sort();

  for (const rel of uniqueFiles) {
    const raw = source.read(rel);
    let kind = 'helper_or_runner';
    let staticCaseCount = null;
    if (rel.startsWith('tests/e2e/') && rel.endsWith('.spec.js')) {
      kind = 'playwright_e2e';
      staticCaseCount = (raw.match(/\btest\(\s*['"`]/g) || []).length;
    } else if (rel.startsWith('server/test/') && rel.endsWith('.test.mjs')) {
      kind = 'backend_integration';
      staticCaseCount = (raw.match(/\brunTest\(\s*['"`]/g) || []).length;
    } else if (rel === 'scripts/test-env-manager.mjs') {
      kind = 'ops_integration';
      staticCaseCount = (raw.match(/\brunTest\(\s*['"`]/g) || []).length;
    } else if (rel.endsWith('selfTest.js') || rel.endsWith('wargameSelfTest.js')) {
      kind = 'engine_selftest';
      staticCaseCount = (raw.match(/\brun\(/g) || []).length || null;
    }

    testFiles.push({
      path: rel,
      kind,
      lines: raw.split('\n').length,
      staticCaseCount: staticCaseCount !== null ? staticCaseCount : 'not_reliably_inferred'
    });
  }

  return {
    registeredScripts: scripts,
    files: testFiles
  };
}

function buildMarkdownSummary(indexData) {
  const lines = [];
  lines.push('# Generated Technical Repository Index Summary');
  lines.push('');
  lines.push('> **Auto-generated — do not edit manually.** Regenerate with `npm.cmd run index:engineering` and verify freshness with `npm.cmd run index:engineering:check`.');
  lines.push('> Full structured machine-readable index: [repo-index.json](repo-index.json).');
  lines.push('');
  lines.push('## Inventory Counts');
  lines.push('');
  lines.push('| Category | Count | Source |');
  lines.push('|---|---:|---|');
  lines.push(`| Indexed JS/MJS modules | ${indexData.meta.counts.modules} | \`src/\`, \`server/\`, \`scripts/\`, \`tests/\` |`);
  lines.push(`| Strategy commands (\`COMMAND_TYPES\`) | ${indexData.commands.summary.strategyTotal} | \`src/wargame/constants.js\` |`);
  lines.push(`| Server-authoritative HTTP commands | ${indexData.commands.summary.strategyServerAuthoritative} | \`REMOTE_HTTP_AUTHORITATIVE_COMMANDS\` |`);
  lines.push(`| Dungeon commands (\`DUNGEON_COMMAND_TYPES\`) | ${indexData.commands.summary.dungeonTotal} | \`src/core/commandContract.js\` |`);
  lines.push(`| Privileged local commands (\`PRIVILEGED_COMMAND_TYPES\`) | ${indexData.commands.summary.privilegedTotal} | \`src/core/commandContract.js\` |`);
  lines.push(`| Fastify HTTP routes | ${indexData.routes.length} | \`server/routes/api.js\`, \`server/routes/adminApi.js\` |`);
  lines.push(`| PostgreSQL tables (Drizzle schema) | ${indexData.database.tableCount} | \`server/db/schema.js\` |`);
  lines.push(`| SQL migrations | ${indexData.database.migrationCount} | \`server/db/migrations/*.sql\` |`);
  lines.push(`| Registered test/verify npm scripts | ${indexData.tests.registeredScripts.length} | \`package.json\` |`);
  lines.push(`| Test / runner files | ${indexData.tests.files.length} | \`tests/\`, \`server/test/\`, \`src/**/test/\`, \`scripts/\` |`);
  lines.push('');

  lines.push('## Module Distribution by Directory');
  lines.push('');
  const dirCounts = new Map();
  for (const mod of indexData.modules) {
    const parts = mod.path.split('/');
    const group = parts.length >= 3 ? `${parts[0]}/${parts[1]}` : parts[0];
    dirCounts.set(group, (dirCounts.get(group) || 0) + 1);
  }
  lines.push('| Directory Group | Modules |');
  lines.push('|---|---:|');
  for (const [group, count] of Array.from(dirCounts.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
    lines.push(`| \`${group}\` | ${count} |`);
  }
  lines.push('');

  lines.push('## Server-Authoritative HTTP Command Allowlist (`REMOTE_HTTP_AUTHORITATIVE_COMMANDS`)');
  lines.push('');
  for (const cmd of indexData.commands.allowlists.REMOTE_HTTP_AUTHORITATIVE_COMMANDS) {
    lines.push(`- \`${cmd}\``);
  }
  lines.push('');

  lines.push('## Backend HTTP Routes');
  lines.push('');
  lines.push('| Method | Path | Channel | Source |');
  lines.push('|---|---|---|---|');
  for (const r of indexData.routes) {
    lines.push(`| \`${r.method}\` | \`${r.path}\` | ${r.channel} | \`${r.file}:${r.line}\` |`);
  }
  lines.push('');

  lines.push('## Database Tables (`server/db/schema.js`)');
  lines.push('');
  lines.push('| Table | Drizzle Export | Columns |');
  lines.push('|---|---|---:|');
  for (const t of indexData.database.tables) {
    lines.push(`| \`${t.table}\` | \`${t.drizzleExport}\` | ${t.columnCount} |`);
  }
  lines.push('');

  lines.push('## SQL Migrations (`server/db/migrations/`)');
  lines.push('');
  lines.push('| Migration | Lines | Created Tables | Altered Tables |');
  lines.push('|---|---:|---|---|');
  for (const mig of indexData.database.migrations) {
    const created = mig.createdTables.length ? mig.createdTables.map(x => `\`${x}\``).join(', ') : '—';
    const altered = mig.alteredTables.length ? mig.alteredTables.map(x => `\`${x}\``).join(', ') : '—';
    lines.push(`| \`${mig.file}\` | ${mig.lines} | ${created} | ${altered} |`);
  }
  lines.push('');

  lines.push('## Static Extraction Limitations');
  lines.push('');
  lines.push('- Import/export graphs and route/table/command listings are extracted statically without executing source modules.');
  lines.push('- Dynamic `import(...)` calls, runtime-constructed routes, and dynamically registered test cases (marked `not_reliably_inferred`) are not executed or inferred.');
  lines.push('- Excluded roots: `node_modules/`, `.git/`, `dist/`, `dist-web/`, `test-results/`, `playwright-report/`, `.aethelgard-runtime/`, `Game Design/`, `.env*`, and `debug.log`.');
  lines.push('');
  return lines.join('\n');
}

function validateEngineeringDocReferences(source) {
  const broken = [];
  const docFiles = source.listDirFiles('docs/engineering', '.md');
  const pathTokenRe = /`((?:src|server|scripts|tests|docs)\/[A-Za-z0-9_.\-/]+\.(?:js|mjs|cjs|sql|md|ps1|html|json))`/g;
  for (const relDoc of docFiles) {
    const content = source.read(relDoc);
    let m;
    while ((m = pathTokenRe.exec(content)) !== null) {
      const refPath = m[1];
      if (refPath.includes('*')) continue;
      if (!source.exists(refPath)) {
        broken.push({ doc: relDoc, missingPath: refPath });
      }
    }
  }
  return broken;
}

function main() {
  const checkOnly = process.argv.includes('--check');
  const useStaged = process.argv.includes('--staged');
  if (useStaged && !checkOnly) {
    console.error('[index:engineering] --staged is read-only and may only be combined with --check.');
    process.exit(1);
  }
  const source = useStaged ? createStagedGitSource() : createFsSource();

  const allFiles = [];
  for (const root of SCAN_ROOTS) {
    allFiles.push(...source.listCodeFiles(root));
  }
  allFiles.sort();

  const modules = allFiles.map(rel => extractModuleMetadata(source, rel));
  const commands = extractCommands(source);
  const routes = extractRoutes(source);
  const database = extractDatabase(source);
  const tests = extractTests(source);

  const indexData = {
    meta: {
      generator: 'scripts/generate-engineering-index.mjs',
      schemaVersion: '1.0.0',
      extractionMethod: 'static_read_only_ast_free',
      excludedPaths: Array.from(EXCLUDED_DIRS).sort(),
      counts: {
        modules: modules.length,
        strategyCommands: commands.summary.strategyTotal,
        serverAuthoritativeCommands: commands.summary.strategyServerAuthoritative,
        dungeonCommands: commands.summary.dungeonTotal,
        privilegedCommands: commands.summary.privilegedTotal,
        routes: routes.length,
        tables: database.tableCount,
        migrations: database.migrationCount,
        testFiles: tests.files.length
      }
    },
    commands,
    routes,
    database,
    tests,
    modules
  };

  const jsonContent = JSON.stringify(indexData, null, 2) + '\n';
  const mdContent = buildMarkdownSummary(indexData);

  if (checkOnly) {
    const relJson = 'docs/engineering/index/repo-index.json';
    const relMd = 'docs/engineering/index/GENERATED_INDEX_SUMMARY.md';
    let ok = true;
    if (!source.exists(relJson) || source.read(relJson) !== jsonContent) {
      console.error(`[index:check:${source.mode}] STALE: ${relJson} differs from ${source.mode} repository state.`);
      ok = false;
    }
    if (!source.exists(relMd) || source.read(relMd) !== mdContent) {
      console.error(`[index:check:${source.mode}] STALE: ${relMd} differs from ${source.mode} repository state.`);
      ok = false;
    }
    const brokenRefs = validateEngineeringDocReferences(source);
    if (brokenRefs.length > 0) {
      for (const b of brokenRefs) {
        console.error(`[index:check:${source.mode}] BROKEN REF in ${b.doc}: ${b.missingPath}`);
      }
      ok = false;
    }
    if (!ok) {
      console.error('[index:check] Run `npm.cmd run index:engineering` to regenerate stale indexes and stage updated files.');
      process.exit(1);
    }
    console.log(`[index:check:${source.mode}] OK — ${modules.length} modules, ${routes.length} routes, ${database.tableCount} tables, ${database.migrationCount} migrations, 0 broken doc refs.`);
    return;
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(OUT_JSON, jsonContent, 'utf8');
  fs.writeFileSync(OUT_MD, mdContent, 'utf8');
  console.log(`[index:engineering] Generated ${toPosix(path.relative(REPO_ROOT, OUT_JSON))} (${Buffer.byteLength(jsonContent, 'utf8')} bytes)`);
  console.log(`[index:engineering] Generated ${toPosix(path.relative(REPO_ROOT, OUT_MD))} (${Buffer.byteLength(mdContent, 'utf8')} bytes)`);
  console.log(`[index:engineering] Indexed ${modules.length} modules, ${commands.summary.strategyTotal}/${commands.summary.dungeonTotal}/${commands.summary.privilegedTotal} commands, ${routes.length} routes, ${database.tableCount} tables, ${database.migrationCount} migrations.`);
}

main();
