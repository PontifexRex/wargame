# Aethelgard — Engineering Context & Agent Orientation

> **Read this document first.** It provides the compact operational baseline for coding agents. Load additional maps under `docs/engineering/` selectively based on your assigned task — do **not** read the entire knowledge base or scan the whole codebase upfront.
> **Source of truth:** Code is authoritative for runtime behavior; `Game Design/` (owner-maintained, never modified by agents) is authoritative for game design.

## 1. Application Purpose & Baseline

**Aethelgard: The Starfall Vaults** is a hybrid real-time macro strategy wargame (`wargame.html`) and turn-based tactical grid dungeon roguelike (`index.html`), paired with a secure web Administration Console (`admin.html`).

- **Accepted Baseline:** `AT-F04.6A` + `AT-F04.6A.1` (Authoritative Hero Training, Lore, Durable Field Qualification & Server-Validated Practice Hall with explicit integer `expectedVersion` enforcement, migration `0016`, built on prior checkpoint `b24326f320b401f41164e54b106207069a99a2ff`).
- **Live Local Ports:** PostgreSQL `127.0.0.1:5432` (`aethelgard_dev`), Fastify API `127.0.0.1:3001`, Vite frontend `127.0.0.1:5173`. Isolated tests use `aethelgard_test`, Playwright prod-preview port `4173`, or `PW_DEV_PORT=5174`.

## 2. Technology Stack

| Layer | Technology |
|---|---|
| Frontend | Vanilla ES6 modules (ES2017 syntax target for ChakraCore parity), HTML5 Canvas 2D + Three.js (`three`), Tailwind CSS + Fontsource fonts (bundled locally, zero external runtime requests), Vite 8 (`vite.config.js`) |
| Backend | Node.js ESM, Fastify 5 (`server/index.js`), Better Auth 1.7 (`server/auth/auth.js`), Drizzle ORM (`server/db/schema.js`) + `pg` pool (`server/db/pool.js`) |
| Database | Local portable PostgreSQL 17.12 (`G:\aethelgard-pg`), 30 tables, 16 additive SQL migrations (`server/db/migrations/0001..0016`) |
| Testing | Native Node self-test runners (44 Roguelike + 102 Wargame), legacy ChakraCore parity (`dist/bundle.js`, `dist/wargame-bundle.js`), PostgreSQL backend/admin/devtools integration suites, Playwright Chromium E2E |

## 3. Major Application Boundaries

1. **Authoritative Wargame (`wargame.html`, default):** Entry on bare `/wargame.html` defaults to **Server Authoritative Mode**. Players authenticate via Better Auth (`better-auth.session_token`, `Path=/`), select a campaign membership, and play authoritative city economy, construction, Academy/research, Smeltery crafting, atomic `GD09-11` military batches, `ACC-01` accelerators, shared Overworld with per-player fog, and settler recruitment/movement/city founding in `#wgCampaignWorkspace`.
2. **Legacy Offline Prototype (`wargame.html?authority=local`):** Explicit opt-in only. Runs the local in-browser simulation host (`src/wargame/engine/simHost.js`) with `localStorage` persistence for domains not yet migrated to the server (overworld, armies, heroes, dungeons).
3. **Standalone Roguelike (`index.html`):** Shares 50+ engine/data/UI modules with Wargame; remains independently playable and verified.
4. **Administration Console (`admin.html`):** Username-based admin auth on an isolated cookie channel (`aethelgard-admin.session_token`, `Path=/api/admin`, domain-separated HMAC secret). Manages accounts, memberships, campaign pause/resume, jobs, diagnostics, and append-only audit logs.
5. **Single Consolidated Developer Console (`#wgBtnDevConsole`, `` ` ``):** Authority-aware panel (`src/wargame/ui/devConsolePanel.js`, `src/wargame/ui/remoteDevConsoleTab.js`). Uses local privileged commands in offline mode and 5 audited local-dev-only admin endpoints in authoritative mode.

## 4. Authoritative Server Architecture & Legacy Migration Status

- **Shared Rules, Server Authority:** Core deterministic rules live in shared ES6 modules (`src/wargame/engine/queues.js`, `src/wargame/engine/commandBus.js`, `src/wargame/engine/economicRules.js`, `src/progression/queueService.js`). The server hydrates scoped PostgreSQL aggregates (`server/services/hydration.js`), advances authoritative economy/RP (`server/services/economyReconciler.js`), executes allowlisted commands inside locked transactions (`server/services/commandExecutor.js`), and persists durable due-time jobs (`server/services/schedulerWorker.js`).
- **Migrated to Server Authority (65 of 77 strategy commands):** City construction (queue/cancel/reorder/move/demolish/confirm), `ACC-01` accelerators (construction/research/military; excluded from hero training per D-04), Academy passive RP & study, player research queue, Smeltery crafting queue, `GD09-11` atomic ordinary military recruitment/upgrade/disband, shared Overworld settler & hero-party movement (march/step/cancel), multi-city expansion (settler recruit/cancel, starter & scheduled expansion city founding/cancel, zero-city respawn), `AT-F04.4A` Field Army round trip, `AT-F04.4B` Authoritative Military Target Combat, `AT-F04.5A` / `AT-F04.5A.1` Heroes, Vanguard parties, Equipment, 4 Quick Slots, City Vault, Blacksmith/Lapidary, Apothecary/explicit resupply, Merchant buy/sell/lock, D-01 single-location party reassignment, D-02 wandering hostile skirmishes & retreat fallback, safe Hero dismissal, `AT-F04.5B` Authoritative Guided Tasks (`CMD_CLAIM_TASK_REWARD`) & Overworld Strategic Abilities (`CMD_USE_STRATEGIC_ABILITY`), and `AT-F04.6A` / `AT-F04.6A.1` Hero Training Queue, Lore, Durable Field Qualification & Server-Validated Practice Hall.
- **Remaining Authoritative Migration Roadmap (not yet started):**
  - `AT-F04.6B`: Authoritative Integrated Dungeon Delving, Server Turn Engine, Return/Banking & Tasks 11–12
  - Later: Offline Mode Retirement Gate → `AT-F04.2C` (100-player scale) → `ADM-02` (Dev Console overhaul).

## 5. Essential Engineering Rules

- **ES2017 & Static Contract Gates:** All `src/` modules must avoid optional chaining (`?.`), nullish coalescing (`??`), `export default`, cross-file top-level helper name collisions, and unreferenced DOM IDs. Never use `window.alert`/`confirm`/`prompt`.
- **Immutable Applied Migrations & Mandatory Target Verification:** Never edit `server/db/migrations/0001..0016`. Always add repeat-safe additive migrations and keep `server/db/schema.js` synchronized. `server/db/migrate.js` (`runMigrations`) enforces mutually exclusive target modes (`{ useTestDb: true }`, `{ allowDevDb: true, expectedDatabase: 'aethelgard_dev' }` via configured dev path only, or approved isolated `{ migrationUrl, expectedDatabase }`), fail-closed CLI flags (`server:migrate:dev` / `server:migrate:test`; bare `server:migrate` exits non-zero), and same-connection `SELECT current_database()` + port verification before DDL; run `npm.cmd run verify:migration` (and `--backup-dev-out <path>` before touching `aethelgard_dev`) for every new migration.
- **No Silent Authority Fallback:** Remote mode must fail closed on server errors or `401`/`409 ACCOUNT_SESSION_MISMATCH` and never fall back to local simulation or `localStorage`.
- **Test Isolation:** Never mutate live `gameState` in self-tests; never reset `aethelgard_dev` or disrupt live ports `5432`/`3001`/`5173`. Use `aethelgard_test` and isolated Playwright ports (`4173` / `PW_DEV_PORT=5174`).
- **No Unapproved Edits to `Game Design/`:** Owner-maintained design documents are read-only for engineering agents.

## 6. Key Verification Commands

| Purpose | Command |
|---|---|
| Fast rules + static contracts (146 tests) | `npm.cmd run verify:fast -- --summary` |
| Legacy ChakraCore bundle parity (146 tests) | `npm.cmd run verify:parity -- --summary` |
| Vite production build | `npm.cmd run build` |
| All 12 Backend PostgreSQL & ops suites (summary) | `npm.cmd run verify:backend` (or `-- --only test:training`) |
| Migration guardrails + backup/restore validation | `npm.cmd run verify:migration` |
| Full prod-preview E2E (33 tests) | `npx playwright test --config=playwright.prod.config.js --retries=0 --reporter=line` |
| Regenerate / check engineering index | `npm.cmd run index:engineering` / `npm.cmd run index:engineering:check` |
| Live dev environment status | `npm.cmd run game:status` |

## 7. Knowledge Base Navigation (Selective Loading)

Load **only** the document(s) relevant to your task:

- **Find where a gameplay or ops feature lives:** [FEATURE_MAP.md](FEATURE_MAP.md)
- **Understand module boundaries, auth channels, or data flow:** [ARCHITECTURE_MAP.md](ARCHITECTURE_MAP.md)
- **Check entity ownership, PostgreSQL tables vs. local state:** [DATA_OWNERSHIP_MAP.md](DATA_OWNERSHIP_MAP.md)
- **Look up a command ID, allowlist, or handler:** [COMMAND_REGISTRY.md](COMMAND_REGISTRY.md)
- **Choose which tests to run or extend:** [TEST_MAP.md](TEST_MAP.md)
- **Check current baseline, technical debt, or deferred scope:** [ENGINEERING_STATUS.md](ENGINEERING_STATUS.md)
- **Machine-searchable symbol/import/route/table index:** [index/GENERATED_INDEX_SUMMARY.md](index/GENERATED_INDEX_SUMMARY.md) and [index/repo-index.json](index/repo-index.json)
- **Operations, startup, backups, and admin setup:** [../administration_guide.md](../administration_guide.md)

## 8. Selective Context-Loading Procedure

1. Read this file (`ENGINEERING_CONTEXT.md`).
2. Identify the affected feature ID in `FEATURE_MAP.md` or entity in `DATA_OWNERSHIP_MAP.md`.
3. Look up exact file paths/symbols in `COMMAND_REGISTRY.md`, `ARCHITECTURE_MAP.md`, or `index/repo-index.json`.
4. Read **only** the targeted source and test files before planning or editing.
5. Before task completion, update any affected map in `docs/engineering/` and run `npm.cmd run index:engineering` + `npm.cmd run index:engineering:check`.
