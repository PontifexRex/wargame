# Aethelgard — Automated Test & Verification Map (ENG-01E)

> Maps every test suite to its execution command, covered features, boundaries, environment requirements, and known limitations.
> Auto-extracted script list & static file counts: [index/repo-index.json](index/repo-index.json) (`tests` section).

## 1. Fast & Parity Verification Gates (No PostgreSQL Required)

| Suite | Command | Count | Covered Features & Boundaries | Files | Notes / Limitations |
|---|---|---|---|---|---|
| **Fast Rules + Static Gates** | `npm.cmd run verify:fast` (supports `-- --summary`) | 146 (44 RL + 102 WG) | Roguelike & Wargame engine rules, ES2017 syntax, DOM ID contracts, `window.Aethelgard`/`WargameApp` export contracts, command boundary, local economy/queues/expansion/abilities/quick-slots | `scripts/verify.mjs`, `src/test/selfTest.js`, `src/wargame/test/wargameSelfTest.js` | Fast (~10s). Runs in sandbox; does not exercise PostgreSQL or real browser DOM rendering. |
| **Legacy ChakraCore Parity** | `npm.cmd run verify:parity` (supports `-- --summary`) | 146 (44 RL + 102 WG) | Rebuilds `dist/bundle.js` and `dist/wargame-bundle.js` and runs both self-test suites under ChakraCore (`file://` fallback parity) | `scripts/build.ps1`, `scripts/verify.mjs` | Required whenever `src/` ES6 modules change; catches ES2017/bundler issues. |
| **Production Vite Build** | `npm.cmd run build` | — | Verifies Vite 8 bundling of `wargame.html`, `index.html`, `admin.html` into `dist-web/` and asset exclusion guards | `vite.config.js` | Required before `test:e2e:prod`. |
| **Engineering Index Freshness** | `npm.cmd run index:engineering:check` | — | Verifies `docs/engineering/index/*` is deterministic/up-to-date and zero backticked file refs in `docs/engineering/*.md` are broken | `scripts/generate-engineering-index.mjs` | Pure static read-only check (<1s); no DB or network required. |

## 2. Backend & Operations Integration Suites (Real PostgreSQL Required)

> **Environment:** Require local PostgreSQL 17.12 (`127.0.0.1:5432`) and run against isolated `aethelgard_test` (never `aethelgard_dev`). Run **sequentially** to avoid `aethelgard_test` lock/reset contention.
> **Summary & Migration Runners:** Use `npm.cmd run verify:backend` (supports `-- --only test:armies,test:overworld`) to run all 9 backend/ops suites sequentially with 1-line-per-suite summary output (full logs saved under `test-results/receipts/logs/` and printed only on failure). Use `npm.cmd run verify:migration` (`scripts/verify-migration.mjs` + `server/test/migrationGuardrails.test.mjs`) to validate fail-closed `runMigrations()` option/CLI/identity guardrails, scratch-DB collision safety, fresh install, current-schema restore, earlier-schema upgrade, and idempotent rerun on isolated scratch DBs. Shared backend harness lives in `server/test/helpers/authorityTestHarness.mjs`.

| Suite | Command | Count | Covered Features & Boundaries | File |
|---|---|---|---|---|
| **Backend Authority** | `npm.cmd run test:server` | 12 | Health/readiness, auth/session rejection, CSRF/payload limits, foreign-city isolation, construction parity, durable scheduler, real child-process restart, idempotency, worker race, `pg_dump`/restore smoke, 20-req concurrency burst | `server/test/backendAuthority.test.mjs` |
| **Admin Authority & Session Isolation** | `npm.cmd run test:admin` | 15 | CLI admin bootstrap, admin RBAC/CSRF, account CRUD/versioning, password reset/reauth/revoke, disable/reactivate, last-admin guard, membership revoke, atomic audit rollback, username-only dev policy + prod fail-closed, campaign pause/resume/jobs/diagnostics, **Test #15: isolated player/admin cookies + `409 ACCOUNT_SESSION_MISMATCH`** | `server/test/adminAuthority.test.mjs` |
| **Economy & ACC-01 Authority** | `npm.cmd run test:economy` | 6 | 8h/24h/72h fast-forward vs 5s tick bit-for-bit parity, remote move/demolish + confirm, zero-client blocked-head wake, ACC-01 one-time 88-item entitlement, partial/excess/stale-409 acceleration, concurrent stack race & rollback | `server/test/economyAuthority.test.mjs` |
| **Progression, Crafting, Military & Migrations** | `npm.cmd run test:progression` | 9 | Academy passive RP/study/research lifecycle, Smeltery crafting & ACC-01 denial, GD09-11 atomic military batches, legacy partial-batch 2x idempotent migration, ACC-01 research/military, 8h multi-domain catch-up, D-01 prorated cancel & race, **migrations `0008` & `0009` reconciliation** | `server/test/progressionMilitaryAuthority.test.mjs` |
| **Remote Dev Tools Authority** | `npm.cmd run test:devtools` | 2 | Anonymous/player/prod-env (`403 ENVIRONMENT_FORBIDDEN`) denial, invalid/cross-city denial, authorized local-dev resources/RP/building/troops/scenario, idempotency & append-only audit | `server/test/devToolsAuthority.test.mjs` |
| **Overworld, Fog, Caches & Settler Movement** | `npm.cmd run test:overworld` | 5 | Shared deterministic world + backfill, 3-tier per-player fog & persisted last-known foreign cities, D-01 shared/personal caches & 0-city credit, settler march/cancel/redirect/pause/catch-up/ambush, support inspection (dev+prod) vs dev-only settler setup | `server/test/overworldExpansionAuthority.test.mjs` |
| **Settler Expansion & City Founding** | `npm.cmd run test:expansion` | 7 | Reconciled 3A findings (`0011` FK/claims/advisory lock), 0-city respawn & starter first-city + one-time ACC-01, settler recruit/escalating cost/prorated cancel/0 pop refund, offline completion & restart recovery, concurrent overlapping founding contention & cross-player isolation, capped refund overflow accounting + idempotent retry, multi-city commitment parity & exact `has_blocked_queue_head` cleanup | `server/test/expansionFoundingAuthority.test.mjs` |
| **Field Army Round Trip** | `npm.cmd run test:armies` | 6 | Two accounts & multi-city deploy/redirect/return/policy, forged/combat-deferred/invalid stack rejection, simultaneous last-stack race, Barracks capacity conservation vs `CMD_TRAIN_TROOPS`, pause/resume, offline catch-up & worker restart mid-march/patrol/return, fog/event privacy, read-only admin army diagnostics, unavailable home city safe-halt + idempotent rejected receipt, zero cache/target side effects | `server/test/fieldArmiesAuthority.test.mjs` |
| **Environment Manager & Launcher** | `npm.cmd run test:adm` | 9 | Secret redaction, prerequisite diagnostics, atomic lifecycle lock, stale PID safety, `PORT_CONFLICT` rollback, full start/restart/stop lifecycle, external PG adoption, arbitrary CWD, PowerShell menu Option 4 status output | `scripts/test-env-manager.mjs` |

## 3. Browser E2E Suites (Playwright Chromium)

> **Commands:**
> - Full Production-Preview (isolated port `4173`, **29 tests**): `npx playwright test --config=playwright.prod.config.js --retries=0 --reporter=line`
> - Targeted Dev-Mode (isolated port `PW_DEV_PORT=5174`, preserves live `5173`): `PW_DEV_PORT=5174 npx playwright test <spec> --retries=0 --reporter=line`
> - Shared remote auth helper: `tests/e2e/helpers/remoteAuth.js` (`loginRemotePlayer`, `findPassableHexNear`)

| Spec File (`tests/e2e/`) | Tests | Mode / Authority | Covered Workflows |
|---|---:|---|---|
| `admin-console.spec.js` | 3 | Server Admin (`admin.html`) | Player denial, admin account lifecycle + audit, ADM-01C pause/resume/diagnostics, backend-down banner |
| `build-smoke.spec.js` | 3 | Prod Assets | `wargame.html` & `index.html` local-only CSS/fonts (0 external requests), sensitive file non-exposure |
| `remote-authority.spec.js` | 4 | Server Default + Local | Default `/wargame.html` sign-in, A→B→A Switch Account, reload, concurrent contexts, independent Player+Admin sessions in same context, server-down fail-closed, `?authority=local` entry |
| `remote-economy-acc.spec.js` | 1 | Server Normal Workspace | Admin ACC-01 grant, normal Accelerator Inventory, partial & excess construction acceleration in `#wgCampaignWorkspace`, reload |
| `remote-progression-military.spec.js` | 1 | Server Normal Workspace | Consolidated Dev Console (separate admin auth) remote setup, Research, Smeltery & GD09-11 Military in `#wgCampaignWorkspace`, reload |
| `remote-overworld-expansion.spec.js` | 2 | Server Normal Workspace | Two-account shared world, independent 3-tier fog, Dev Console Overworld inspection/settler setup, normal Overworld march & reload + normal-UI settler recruitment/cancel & expansion city establishment/cancel |
| `remote-expansion-polish.spec.js` | 3 | Server Normal Workspace | Operator idle expiry + player switch recovery on `+3 Infantry Lv.1` & genuine `REAUTH_REQUIRED` inline recovery, remote construction placeholders & upgrade continuity on canvas, full isolated player flow (recruit → 4h spawn → smooth RAF march → 1h founding → new city switch & reload) |
| `remote-field-armies.spec.js` | 1 | Server Normal Workspace | Secondary-city Barracks deploy, Hero Team/combat deferral UI guards, patrol & policy toggle, recall, city switch before return without selection hijack, reload verification of exact home-city restoration & coalesced staggered sync |
| `campaign-city.spec.js` | 1 | Legacy Local (`?authority=local`) | New campaign, city founding, view switching, reload |
| `city-expansion-founding.spec.js` | 1 | Legacy Local | Settler recruitment, 4h spawn, 1h overworld founding, atomic 2nd city |
| `command-boundary.spec.js` | 1 | Legacy Local | Dev Console scenarios, privileged commands, fail-closed player denial |
| `dungeon-roundtrip.spec.js` | 1 | Legacy Local | Overworld → Dungeon tactical actions → return + reload |
| `multi-city-economic-rules.spec.js` | 1 | Legacy Local | Silo demolition confirm, Smeltery overflow, civic upgrade continuity |
| `multi-city-economy.spec.js` | 1 | Legacy Local | Dev Console scenarios, Equipment Market, city labels, shared research queue |
| `multi-city-foundation.spec.js` | 1 | Legacy Local | Two owned cities + foreign fixture, sequential construction queue, blocked-head/reorder |
| `quick-slots-and-use-item.spec.js` | 1 | Legacy Local | AE-01 Use Item picker, mixed ability+item quick slots `[1–4]`, depletion, 3D compat |
| `renderer-feasibility.spec.js` | 1 | Legacy Local / Prod | `/__proto_assets__` exclusion, 3D/2.5D city+dungeon fidelity, benchmark |
| `research.spec.js` | 1 | Legacy Local | Dev Console RP grant, Research Hub start, reload |
| `training-practice.spec.js` | 1 | Legacy Local | Cleave training, Practice Hall trial, Slot 1 integrity, reload |

## 4. Known Testing Limitations

- **Live Dev Isolation:** Never point destructive tests at `aethelgard_dev` or ports `5173`/`3001`.
- **Sequential DB Execution:** Running multiple `test:*` PostgreSQL suites concurrently will collide on `aethelgard_test`.
- **Pre-Commit Hook:** `scripts/pre-commit.ps1` runs static contracts, 146 native Node self-tests, and `npm.cmd run index:engineering:check -- --staged` automatically on `git commit`, but does **not** run PostgreSQL or Playwright suites — run those explicitly before committing.
