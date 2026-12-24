# Aethelgard Administration Guide

**Version 0.10 — 2026-12-19 — Validated Local Operations, Authoritative Overworld, Fog of War, Settler Recruitment & City Founding (`AT-F04.1`–`AT-F04.3B` + `ADM-01A/B/C` + `ACC-01`)**

---

## Quick Start (Daily Local Play & Administration)

1. Open `G:\Projects\wargame` in Windows Explorer and **double-click `Aethelgard-Manager.cmd`** (no Administrator privileges required).
2. Press **`1` (Start Environment & Open Game (Authoritative))** to start PostgreSQL (`5432`) → Authoritative Backend (`3001`) → Vite Frontend (`5173`) and open `http://127.0.0.1:5173/wargame.html` (authoritative server sign-in is now the default entry; `?authority=remote` remains a backwards-compatible alias).
3. To open the temporary **Legacy Offline Prototype** (for unconverted local-only features and legacy browser saves), press **`6` (Open Legacy Offline Prototype (Temporary))** or visit `http://127.0.0.1:5173/wargame.html?authority=local`.
4. To open the **Administration Console**, press **`9` (Open Administration Console)** in `Aethelgard-Manager.cmd` (or run `npm.cmd run game:open-admin`, or visit `http://127.0.0.1:5173/admin.html`).
5. **Independent Player vs. Administrator Sessions (`AT-F04.2D.2`):** Player sessions use cookie `better-auth.session_token` (`Path=/`), while Administrator sessions use an isolated cookie `aethelgard-admin.session_token` (`Path=/api/admin`) signed with a domain-separated HMAC secret. Signing in or out as Admin Operator inside the Developer Console or `/admin.html` **never overwrites or disrupts** your active player session (and vice versa). *(Note: Administrators with pre-v0.8 cookies must sign in once to mint the new `/api/admin` cookie.)*
6. **Concurrent Two-Player Testing:** Browser tabs in the same browser profile share one player session cookie (`127.0.0.1:3001`). Switching accounts in one tab invalidates stale tabs via `409 ACCOUNT_SESSION_MISMATCH`. To play two accounts simultaneously on one machine, open a second browser profile or an Incognito/InPrivate window.
7. First-time administrator setup (CLI only — never over HTTP):
   ```powershell
   npm.cmd run server:migrate:dev
   npm.cmd run admin:bootstrap
   ```
8. Press **`8` (Exit Manager)** to close the menu window **without stopping** running game services. Press **`2` (Stop Environment)** for clean shutdown when finished.

**CLI equivalents from repo root (`G:\Projects\wargame`):**
```powershell
npm.cmd run game:start
npm.cmd run game:status
npm.cmd run game:open-admin
npm.cmd run game:restart
npm.cmd run game:stop
```

---

## 1. Scope and Status

- **Implemented & Validated (`AT-F04.1` + `ADM-01A` + `ADM-01B` + `ADM-01C`):**
  - Authoritative PostgreSQL 17.12 backend (Fastify + Drizzle ORM + Better Auth) with durable server-side construction scheduling and explicit opt-in remote browser mode (`cb75d8f`).
  - Unified local environment manager (`scripts/env-manager.mjs`), Windows Explorer launcher (`Aethelgard-Manager.cmd` + `scripts/launcher-menu.ps1`), and `npm.cmd run game:*` commands (`829d160`).
  - Separate browser Administration Console (`admin.html`), `/api/admin/*` governance endpoints, independent server-side `admin_grants` capability boundary, CLI first-admin bootstrap & recovery (`server/cli/adminBootstrap.js`), username-based admin login with fail-closed credential policy, account lifecycle management, session revocation, campaign membership access management, and role-enforced append-only `admin_audit_log` (`7920b32`).
  - Campaign administration & operational monitoring (`ADM-01C`): paginated/searchable campaign overview & detail, authoritative campaign clock **Pause** / **Resume** controls with restart-persisted pause state, read-only scheduled-job backlog inspection, and sanitized service health / scheduler diagnostics (`Campaigns` & `Monitoring` tabs in `admin.html`).
  - Authoritative City Economy, Construction Lifecycle & `ACC-01` Construction Accelerators (`AT-F04.2A`, `e93190d`).
  - Authoritative Academy Passive RP & Active Study, Player Research Queue, Smeltery Crafting, `GD09-11` Atomic Ordinary Military Batches (recruitment, upgrade, disband, lossless legacy partial-batch migration), and `ACC-01` extension to `research` & `military_training` (`AT-F04.2B`).
  - Normal Game Online Integration, Authoritative-First Entry, Independent Player/Admin Session Channels & Single Consolidated Developer Console (`AT-F04.2D` + `AT-F04.2D.1` + `AT-F04.2D.2`): Bare `/wargame.html` opens authoritative server sign-in by default (temporary Legacy Offline Prototype via `?authority=local`); fresh sign-in always presents account/campaign confirmation; persistent identity header + `Switch Account` / `Switch Campaign` / `Sign Out` with full cache/request invalidation and `409 ACCOUNT_SESSION_MISMATCH` stale-tab protection; cryptographically isolated `/api/admin` session channel (`aethelgard-admin` cookie); normal ACC-01 inventory/pickers, `REORDER_RESEARCH_QUEUE` UI, GD09-11 atomic batch display, single authority-aware Developer Console (`>_ Console` / `` ` ``), retirement of `devPortal.js` & `remoteCityMode.js`, and additive migrations `0008` + `0009`.
  - **Applied-Migration Immutability & Backup Restore Note:** Never edit already-applied SQL migrations (`0001`–`0009`); add repeat-safe additive migrations verified via fresh install, upgrade, and actual `psql` restore. When restoring a `--no-owner --no-privileges` `pg_dump` backup into a clean `public` schema, run `GRANT USAGE ON SCHEMA public TO aethelgard_app;` (followed by `npm.cmd run server:migrate:dev` if needed) so the non-superuser app role can resolve tables.
- **Planned / Deferred (Not Yet Implemented):**
  - `AT-F04.2C`: Multi-day simulation optimization and 100-player scale hardening.
  - Later increments: Field armies, combat resolution, heroes, dungeons, market trading, overworld movement, and live push transport.
  - Campaign creation/reset/deletion, simulation speed modification, and scheduled-job edit/cancel/retry/execute-now controls (explicitly deferred beyond `ADM-01C`).
  - `ADM-TD-01`: Graceful Windows SIGTERM handler drain for Fastify (currently Windows `process.kill` uses `TerminateProcess`; PostgreSQL still stops cleanly via `pg_ctl stop -m fast` and all mutations are ACID transactions).
  - `ADM-TD-02`: Dedicated owner-facing validated backup/restore CLI workflow and retention schedule.
  - `ADM-TD-03`: Ongoing synchronization of `docs/administration_guide.md` with future increments (`AT-F04.2+`).
- **Operating Rules:** This is a living local operational guide, not a production deployment runbook. **Never place passwords, secrets, cookies, session tokens, or `.env.local` contents into this guide or Git.**

---

## 2. Local Environment & Configuration

| Component | Default Path / Endpoint | Notes |
|---|---|---|
| **Repository** | `G:\Projects\wargame` | Tracked code, launcher, scripts, docs |
| **PostgreSQL 17.12 (User-Space)** | Binaries: `G:\aethelgard-pg\pgsql\bin`<br>Cluster: `G:\aethelgard-pg\data`<br>Port: `127.0.0.1:5432` | Portable ZIP install; zero Windows service, zero admin elevation, zero global `PATH` changes |
| **Authoritative Backend (Fastify)** | `http://127.0.0.1:3001`<br>Health: `/api/health`, Readiness: `/api/ready`<br>Admin API: `/api/admin/*` | Loopback-only; uses `aethelgard_dev` by default |
| **Frontend (Vite)** | `http://127.0.0.1:5173`<br>Authoritative Game (Default): `/wargame.html` (or `?authority=remote`)<br>Legacy Offline Prototype: `/wargame.html?authority=local`<br>Admin Console: `/admin.html` | Authoritative server mode is default; admin console uses isolated `/api/admin` session cookie |
| **Databases & Roles** | `aethelgard_dev`, `aethelgard_test`<br>Roles: `aethelgard_migrator` (DDL), `aethelgard_app` (DML) | Credentials stored exclusively in gitignored `.env.local` (template: `.env.example`) |
| **Runtime Metadata & Logs** | `G:\Projects\wargame\.aethelgard-runtime\` | Gitignored (`state.json`, `lifecycle.lock`, `logs/*.log`); never committed |

**Optional Local Environment Overrides:** `AETHELGARD_PG_BIN`, `AETHELGARD_PG_DATA`, `AETHELGARD_PG_HOST`, `AETHELGARD_PG_PORT`, `AETHELGARD_HOST`, `AETHELGARD_PORT`, `AETHELGARD_FRONTEND_HOST`, `AETHELGARD_FRONTEND_PORT`, `AETHELGARD_RUNTIME_DIR`. All hosts (including `DATABASE_URL`) are strictly enforced to loopback (`127.0.0.1` or `localhost`).

---

## 3. Routine Startup

- **Windows Explorer:** Double-click **`Aethelgard-Manager.cmd`** in `G:\Projects\wargame` → **`[1] Start Environment & Open Remote Game`**, or **`[9] Open Administration Console`** once services are running.
- **CLI:**
  ```powershell
  npm.cmd run game:start
  npm.cmd run game:status
  npm.cmd run game:open
  npm.cmd run game:open-admin
  npm.cmd run game:logs
  ```
- `game:start` acquires `.aethelgard-runtime/lifecycle.lock`, validates prerequisites (never auto-migrating, auto-seeding, or auto-installing), starts PostgreSQL → Backend → Frontend in order, verifies service identity and readiness, and rolls back only newly started services on partial failure.
- **Manual Three-Terminal Fallback:** `npm.cmd run pg:start`, `npm.cmd run server:start`, `npm.cmd run dev`.

---

## 4. Routine Shutdown, Restart & Campaign Clock Semantics

- **Shutdown:** Option **`[2] Stop Environment`** (or `npm.cmd run game:stop`) shuts down in reverse order: **Frontend → Backend → Owned/Adopted PostgreSQL (`pg_ctl stop -m fast`)**.
- **Restart:** Option **`[3] Restart Environment`** (or `npm.cmd run game:restart`).
- **Process Ownership & Handoff:** Managed PIDs are re-verified via `Win32_Process` (`ExecutablePath`, `CommandLine`, `CreationDate`, fail-closed) before termination. Externally started services are reported as `externally_managed` and never force-killed; adopt a verified local PostgreSQL cluster explicitly via `node scripts/env-manager.mjs adopt`.
- **Process Stop ≠ Campaign Pause:** Stopping the backend or PostgreSQL does **not** administratively pause a **running** campaign: its authoritative simulation clock continues advancing against wall-clock time during downtime, and any jobs that become due while stopped reconcile when the backend restarts. Conversely, if a campaign is **administratively paused** via `admin.html` (`Campaigns` tab → **Pause Campaign**), its `is_paused = true` flag and frozen `anchor_sim_time_ms` are persisted in PostgreSQL, so the campaign **remains paused across backend and PostgreSQL restarts** until an administrator explicitly clicks **Resume Campaign**. When resumed, wall-clock time elapsed while paused is **never** credited to simulation time.

---

## 5. Initial Provisioning, Migrations, Admin Bootstrap & Recovery

### Database Migrations (`0001_initial.sql` .. `0008_reconcile_progression_cutover.sql`)
```powershell
npm.cmd run server:migrate:dev   # Explicit non-destructive additive migrations on aethelgard_dev (bare server:migrate fails closed)
```
- **Never run migrations or seeding as routine startup steps.** Always back up `aethelgard_dev` before schema changes.
- `0002_admin_console.sql` adds `account_controls`, `admin_grants`, `admin_audit_log`, and `admin_idempotency_receipts`.
- `0003_admin_usernames.sql` adds a case-insensitive unique `username` column on `"user"` and safely backfills usernames for any existing email-based administrator identities (preserving all data, grants, sessions, and audit history).
- `0004_campaign_monitoring_indexes.sql` adds the composite index `idx_scheduled_jobs_campaign_status_due` on `scheduled_jobs(campaign_id, status, due_sim_time_ms ASC, seq ASC)` for efficient read-only scheduled-job backlog queries.
- `0005_economy_and_accelerators.sql` adds durable economy accrual cursors (`campaign_players.last_accrual_sim_ms`, `next_resource_tick_ms`, `has_blocked_construction_head`), per-city fractional carry (`cities.economy_carry`), player-scoped accelerator inventory (`player_inventory_stacks`), and lifetime entitlement markers (`player_entitlements`). Anchors existing `campaign_players` rows to their campaign's current simulation instant without retroactive windfalls or silent entitlements.
- `0006_backfill_blocked_construction_head.sql` backfills `has_blocked_construction_head = TRUE` for any pre-existing active `campaign_players` rows whose `construction_queue` already contained a `blocked` entry, ensuring zero-client scheduler wakeups immediately after upgrade.
- `0007_progression_crafting_military.sql` adds `cities.troop_groups` (persisted ordinary Barracks garrisons), `campaign_players.has_blocked_queue_head` + partial index `idx_campaign_players_blocked_queue` (zero-client scheduler wakeups across construction, crafting, and research blocked heads), and safely anchors existing `progression.lastAccrualAtMsByPlayer` timestamps to the campaign's current simulation instant without retroactive RP windfalls.
- `0008_reconcile_progression_cutover.sql` repeat-safely reconciles `progression.lastAccrualAtMsByPlayer` / `lastAccrualAtMs` guards and blocked-queue-head flags on databases that applied earlier `0007`, without regressing valid advanced cursors or replaying credited intervals.

### First-Administrator CLI Bootstrap (Username-Based, No Email Required, No Default Password)
```powershell
npm.cmd run admin:bootstrap
```
- Prompts interactively for an **Administrator Username** (e.g. `admin` — short usernames allowed; no email address required), optional display name, and hidden password (**passing `--password` on the command line is rejected**).
- **Environment-Configurable Credential Policies (`server/auth/credentialPolicy.js`):**
  - **Local Development (`NODE_ENV !== 'production'`, `AETHELGARD_ENV !== 'production'`, loopback host):** Allows short admin usernames (min 1 char, e.g. `admin`) and any non-empty password (no length/complexity minimum). Optionally configurable via `AETHELGARD_ADMIN_MIN_PASSWORD_LENGTH`, `AETHELGARD_ADMIN_MIN_USERNAME_LENGTH`, and `AETHELGARD_ADMIN_REQUIRE_COMPLEXITY`.
  - **Production / Non-Local Fail-Closed:** Outside local loopback development, relaxed settings are **ignored and fail closed**, strictly enforcing `minPasswordLength >= 12`, uppercase + lowercase + digit + symbol complexity, and `minUsernameLength >= 3`.
  - **Player / Consumer Accounts:** Remain completely independent (`minPasswordLength = 10`, email required).
- Refuses to accidentally promote seeded player fixture accounts unless `--allow-existing` is explicitly supplied. Repeat-safe.

### Lost Administrator Access Recovery
If an administrator forgets their password or is locked out:
```powershell
node server/cli/adminBootstrap.js --recover
```
- Prompts interactively for the administrator **username** (e.g. `admin`) and a new hidden password, hashes via official Better Auth scrypt, reactivates `account_controls` and the `system_admin` grant, revokes all prior sessions, and writes an `admin.bootstrap.recover` audit entry. There is **no** secret backdoor or HTTP recovery bypass.

---

## 6. Testing (Isolated `aethelgard_test` Environment)

All automated suites run against `aethelgard_test` (never `aethelgard_dev` or owner browser `localStorage`):
```powershell
npm.cmd run server:migrate:test   # Apply 0001..0008 migrations to aethelgard_test
npm.cmd run server:seed:test      # Reset & seed disposable player fixtures in aethelgard_test
npm.cmd run test:server           # 12 AT-F04.1 real-PostgreSQL backend authority suites
npm.cmd run test:admin            # 14 ADM-01B + ADM-01C real-PostgreSQL admin & monitoring suites
npm.cmd run test:economy          # 6 AT-F04.2A + ACC-01 real-PostgreSQL economy & accelerator suites
npm.cmd run test:progression      # 8 AT-F04.2B + D1 real-PostgreSQL research, crafting, GD09-11 military, refund & 0008 suites
npm.cmd run test:devtools         # 2 AT-F04.2D bounded local-dev-only Developer Console authority & fail-closed suites
npm.cmd run benchmark:economy     # AT-F04.2A early economy reconciliation & PG burst benchmark
npm.cmd run test:adm              # 9 ADM-01A environment manager & launcher menu suites
npm.cmd run verify:fast           # 146 Node rules tests (44 Roguelike + 102 Wargame)
npm.cmd run verify:parity         # 146 Legacy ChakraCore parity tests
npm.cmd run build                 # Vite production build (index.html, wargame.html, admin.html)
npm.cmd run test:e2e              # Playwright Dev browser E2E workflows (retries: 0)
npm.cmd run test:e2e:prod         # Playwright Prod Preview browser E2E workflows (retries: 0)
```

---

## 7. Administration Console & Account Governance (`ADM-01B`)

Open **`http://127.0.0.1:5173/admin.html`** (or Option **`[9]`** in `Aethelgard-Manager.cmd`).

### Security Boundaries
- **Independent Admin Authorization & Username Login:** Administrator console sign-in uses `POST /api/admin/auth/login` with username + password (delegating scrypt verification and signed HttpOnly 7-day persistent session cookies to Better Auth, supporting browser credential autofill and reload persistence). Every `/api/admin/*` request performs a fresh DB check on Better Auth `"session"`, `account_controls.status = 'active'`, and `admin_grants.status = 'active'`. Normal players, fixture accounts, and dev-console flags are denied (`403 ADMIN_FORBIDDEN`).
- **Disabled Public Auth Routes:** Public `/api/auth/*` is strictly restricted to `POST /api/auth/sign-in/email`, `POST /api/auth/sign-out`, and `GET /api/auth/get-session`. Self-service registration (`/api/auth/sign-up/email`), profile update, password change, and self-delete endpoints return `403 AUTH_ROUTE_DISABLED`.
- **Reauthentication for Sensitive Operations:** Password reset and permanent deletion require either a recently authenticated session (≤ 15 minutes old) or explicit administrator password reauthentication.
- **Last-Admin & Self-Action Protection:** Concurrent disable/delete requests acquire PostgreSQL advisory lock `pg_advisory_xact_lock(hashtext('aethelgard_admin_grants_guard'))` and block disabling or deleting the final active system administrator (`409 LAST_ADMIN_PROTECTED`) as well as self-disable/self-delete (`409 SELF_ACTION_FORBIDDEN`).

### Supported Operations
- **Overview:** Read-only counts (accounts, active admins, active sessions, campaigns, audit entries) and scheduler status.
- **Create Account:** Creates a Better Auth credential identity (`>= 10` char password hashed via Better Auth scrypt), zero default admin grants, zero default campaign memberships.
- **Modify Account:** Updates display name and/or email only (with optimistic `expectedVersion` conflict detection). Email changes mark `emailVerified = false` (no local verification email delivery) and revoke target sessions.
- **Reset Password:** Sets a new password via Better Auth scrypt and immediately revokes **all** target sessions. Existing passwords can never be viewed or retrieved.
- **Disable / Reactivate Account:** Disabling immediately blocks login (`403 ACCOUNT_DISABLED`), revokes all existing sessions, and blocks all player API reads/commands/events/replays. Owned cities and queued server construction jobs are preserved and continue on the scheduler. Reactivating permits fresh login without restoring revoked sessions.
- **Session Management:** Lists safe session metadata (opaque session ID, created/expiry timestamps — **never** raw session tokens) with single-session and revoke-all actions.
- **Permanent Deletion (Eligible Accounts Only):** Allowed **only** when an account has zero campaign memberships, zero command receipts, and zero active admin grants (rechecked transactionally). Accounts with gameplay history/assets are blocked (`409 DELETE_BLOCKED_DEPENDENCIES`) — use **Disable Account** instead. Audit history is retained permanently after deletion.
- **Campaign Memberships:** Lists existing campaign player relationships and allows **Revoke** (`status = 'revoked'`) and **Reactivate** (`status = 'active'`) without deleting cities, stockpiles, or queued jobs. Creating new players/cities in live campaigns is explicitly unsupported in `ADM-01B`.
- **Append-Only Audit Log:** Newest-first paginated view with operation/outcome filters. No edit or delete audit endpoints exist (PostgreSQL revokes `UPDATE` and `DELETE` on `admin_audit_log` from `aethelgard_app`); all sensitive fields (`password`, `token`, `cookie`, `secret`, `hash`) are excluded.

---

## 7B. Campaign Administration & Operational Monitoring (`ADM-01C`)

`ADM-01C` adds two read/control tabs to **`admin.html`** backed by four dedicated capabilities (`admin.campaigns.read`, `admin.campaigns.clock`, `admin.jobs.read`, `admin.diagnostics.read`, granted to `system_admin`):

### Campaigns Tab (`GET /api/admin/campaigns`, `GET /api/admin/campaigns/:id`, `POST .../pause`, `POST .../resume`)
- **Separated Time Presentation:** Campaign views always distinguish **Authoritative Simulation Time** (`simTimeMs`) from **Server Wall Clock** (`wallTimeMs`), alongside clock state (`RUNNING` vs `PAUSED`), `speedMultiplier`, `anchorSimTimeMs`, `anchorWallTimeMs`, optimistic `version`, player/city/job counts, and `lastActivityAt` (`null` / `No activity recorded` when none exists — never `0`).
- **Authoritative Pause & Resume Controls:**
  - `POST /api/admin/campaigns/:campaignId/pause` and `POST /api/admin/campaigns/:campaignId/resume` require fresh admin authorization, recent authentication (or password reauthentication), `X-Idempotency-Key`, optimistic `expectedVersion`, and an optional audit reason.
  - Mutations lock only `campaigns FOR UPDATE` (preserving lock ordering with player commands and scheduler ticks), commit the clock transition and `admin_audit_log` entry (`admin.campaign.pause` / `admin.campaign.resume`) atomically, and return `409 ALREADY_PAUSED`, `409 ALREADY_RUNNING`, or `409 VERSION_CONFLICT` on invalid/stale transitions.
  - While a campaign is paused, its simulation clock does not advance and due jobs do not execute, while **other running campaigns continue unaffected**. Paused state persists across backend and PostgreSQL restarts.
- **Read-Only Scheduled Jobs Inspection (`GET /api/admin/campaigns/:campaignId/jobs`):**
  - Displays per-campaign counts (`pending`, `dueNow`, `pausedDue`, `completed`, `cancelled`), `earliestDueSimTimeMs`, and `overdueLagMs` (only computed for running campaigns so paused jobs are never misclassified as an unhealthy backlog).
  - Lists paginated jobs with **safe allowlisted metadata only** (`id`, `seq`, `jobType`, `status`, `cityId`, `cityName`, `dueSimTimeMs`, `createdAt`, `completedAt`, `overdueState`). Raw `payload` JSONB is never exposed, and no edit, cancel, retry, or execute-now endpoints exist.

### Monitoring Tab (`GET /api/admin/diagnostics`)
- **Service Health & Posture:** Reports overall operational status (`healthy`, `healthy_idle`, `paused`, `degraded`, `unavailable`), PostgreSQL connectivity (`SELECT 1`) with latency, persisted campaign/backlog counts, and process uptime.
- **Process-Local Scheduler Metrics:** Explicitly labeled **`processLocal: true`** (reset on backend restart, unlike PostgreSQL campaign/job counts). Reports `workerState` (`healthy`, `degraded`, `stale`, `stopped`), `running`, `inFlight`, `pollMs`, `ticks`, `jobsCompleted`, `lastPollAt`, `lastSuccessAt`, `lastLagMs`, `maxLagMs`, and a bounded ring buffer of sanitized error classifications (never exposing secrets, connection strings, filesystem paths, or raw logs).
- **Controlled Refresh:** Auto-refreshes every 5 seconds with non-overlapping requests while the `Monitoring` tab is active, and immediately halts polling and clears in-memory caches on tab switch, logout, or `401`/`403` responses.
- **No Shell Control Over HTTP:** Starting, stopping, or restarting local services remains exclusively in `Aethelgard-Manager.cmd` and `npm.cmd run game:*` (`ADM-01A`).

### Progression Accelerator Grants (`AT-F04.2A` / `ACC-01`)
- **Capability & Endpoint:** `POST /api/admin/campaigns/:campaignId/players/:playerId/accelerators/grant` requires capability `admin.accelerators.grant`, fresh admin authorization, CSRF, rate limiting, recent auth or password reauthentication, and `X-Idempotency-Key`.
- **Environment Fail-Closed Policy:** Restricted strictly to local development/test loopback environments (`NODE_ENV !== 'production'` and loopback host); returns `403 ENVIRONMENT_FORBIDDEN` in production.
- **Supported Modes (in `admin.html` → `Memberships` tab):**
  - **Configured Starting Package:** Grants the provisional 88-item / 1,000-minute package (`construction` 60s×20, 300s×20, 900s×10, 3600s×5; `research` 300s×10, 900s×5; `military_training` 300s×10, 900s×5; `universal` 3600s×3).
  - **Custom Single Stack:** Grants any positive integer `durationSec` and `quantity` for `construction`, `research`, `military_training`, or `universal`.
- **Applicability Scope (`AT-F04.2B`):** Accelerators apply strictly to active, unpaused `construction`, `research`, and `military_training` (whole `GD09-11` atomic batch — partial acceleration releases 0 troops; zero remaining completes the full batch once with zero spillover). Smeltery crafting is **never** accelerable (even with `universal`).
- **Pause & Audit Semantics:** Grants are allowed while a campaign is paused and never advance simulation time or economy. Every grant is recorded atomically in `admin_audit_log` (`admin.accelerator.grant`). No public/player grant endpoint exists.

### Bounded Local-Dev Developer Console Operations (`AT-F04.2D` / `D-02`)
- **Single Consolidated Console:** Open via **`>_ Console`** (`#wgBtnDevConsole`) or hotkey `` ` `` in `wargame.html`. Legacy `devPortal.js` (`#wgBtnDevPortal`) and full-screen `remoteCityMode.js` overlay (`#remote-authority-root`) are retired.
- **Authority Separation:** In Online Server Mode (`SERVER`), local `simHost` mutations and CLI commands are disabled. Remote developer actions in the **`Server / ACC`** tab require separate `system_admin` sign-in (`admin.dev.tools` capability), `X-Idempotency-Key`, CSRF, and loopback local-dev environment enforcement (`403 ENVIRONMENT_FORBIDDEN` in production):
  - `POST /api/admin/campaigns/:campaignId/dev/resources` (bounded `0..100000`)
  - `POST /api/admin/campaigns/:campaignId/dev/rp` (bounded `0..10000`)
  - `POST /api/admin/campaigns/:campaignId/dev/building` (catalog-validated `1..10`)
  - `POST /api/admin/campaigns/:campaignId/dev/troops` (catalog & Barracks capacity validated `1..50`)
  - `POST /api/admin/campaigns/:campaignId/dev/scenario` (`remote_acc_ready`, `remote_research_ready`, `remote_smeltery_ready`, `remote_military_ready`)
- Every operation is recorded atomically in append-only `admin_audit_log` (`admin.dev.*`).

---

## 8. Backup, Recovery and Maintenance

- **Current Validation Status:** A disposable `pg_dump.exe` + `psql.exe` backup/restore smoke test is verified in `npm.cmd run test:server`. A dedicated owner-facing backup/restore CLI workflow remains tracked under **`ADM-TD-02`**.
- **Pre-Migration Backup & Binary Rollback Guidance (`AT-F04.2A` / `AT-F04.2B`):** Back up `aethelgard_dev` with `G:\aethelgard-pg\pgsql\bin\pg_dump.exe --no-owner --no-acl` before applying new migrations, and test restores into a disposable database first. Keep `.env.local` backed up separately from SQL dumps. **Do not hot-downgrade an active `AT-F04.2B` database to an older `AT-F04.2A` or `AT-F04.1` backend binary:** older binaries do not advance Academy RP, `RESEARCH_COMPLETE`, `CRAFTING_COMPLETE`, or `GD09-11` `TROOP_TRAIN_BATCH_COMPLETE`/`TROOP_UPGRADE_BATCH_COMPLETE` jobs, nor persist `cities.troop_groups` or `has_blocked_queue_head`—leaving progression/military state stale or orphaned. Recover via **forward fix** or **validated pre-cutover `pg_dump` restore**; never drop populated tables or columns to revert behavior.
- **Log Retention & Cleanup:** `.aethelgard-runtime/logs/*.log` rotates at 2 MB (keeping 1 `.log.1` backup) and redacts credentials, connection strings, and tokens.

---

## 9. Troubleshooting & Recovery

- **Admin Console Login Denied (`403 ADMIN_FORBIDDEN`):** You signed in with a normal player account. Sign in with an account provisioned via `npm.cmd run admin:bootstrap`.
- **Locked Out of Admin Account:** Run `node server/cli/adminBootstrap.js --recover` locally.
- **Reauthentication Required (`403 REAUTH_REQUIRED`):** Enter your current administrator password in the reauthentication field (or sign out and sign in fresh) before resetting a password or deleting an account.
- **Deletion Blocked (`409 DELETE_BLOCKED_DEPENDENCIES`):** The account has campaign memberships or command history. Use **Disable Account** instead.
- **Campaign Pause/Resume Conflict (`409 ALREADY_PAUSED` / `409 ALREADY_RUNNING` / `409 VERSION_CONFLICT`):** Refresh the campaign detail to load the latest version and clock state before retrying.
- **Monitoring Shows `degraded` or `stale` Scheduler Worker:** Confirm the backend process is healthy (`npm.cmd run game:status`), inspect `.aethelgard-runtime/logs/backend.log`, and restart via `Aethelgard-Manager.cmd` Option `[3]` if the worker stopped unexpectedly.
- **Partial Start Failure / Port Conflict / Stale PID / Lock:** See `npm.cmd run game:status` and `.aethelgard-runtime/logs/`. Never force-kill unknown processes or fall back to local mode for remote data.

---

## 10. Documentation Maintenance & Changelog

- **Version 0.7 (2026-12-16, `AT-F04.2D`):** Integrated online server login/campaign selection and ACC-01 Accelerator Inventory/Pickers into normal `wargame.html` (`#wgCampaignWorkspace`), consolidated into a single authority-aware Developer Console (`#wgBtnDevConsole`) with bounded audited local-dev `/api/admin/campaigns/:id/dev/*` endpoints (`test:devtools`), retired `devPortal.js` and `remoteCityMode.js`, and added `0008_reconcile_progression_cutover.sql`.
- **Version 0.6 (2026-12-16, `AT-F04.2B` / `GD09-11` / `ACC-01`):** Added `0007_progression_crafting_military.sql` additive migration (`cities.troop_groups`, `campaign_players.has_blocked_queue_head`, Academy RP accrual cutover), authoritative Academy RP/Study/Research, Smeltery Crafting, `GD09-11` atomic ordinary military batches with lossless legacy partial-batch migration, `ACC-01` extension to `research` and `military_training`, `npm.cmd run test:progression`, and updated no-hot-downgrade rollback guidance.
- **Version 0.5 (2026-12-14, `AT-F04.2A` / `ACC-01`):** Added `0005_economy_and_accelerators.sql` additive migration, `admin.accelerators.grant` capability, fail-closed `POST /api/admin/campaigns/:id/players/:pid/accelerators/grant` endpoint, and **Grant Progression Accelerators** UI in `admin.html` (`Memberships` tab).
- **Version 0.4 (2026-12-14, `ADM-01C`):** Added `Campaigns` and `Monitoring` tabs in `admin.html`, authoritative campaign Pause/Resume controls with restart-persisted pause state, read-only scheduled-job backlog inspection, sanitized service health and process-local scheduler diagnostics, `0004_campaign_monitoring_indexes.sql`, and new admin capabilities (`admin.campaigns.read`, `admin.campaigns.clock`, `admin.jobs.read`, `admin.diagnostics.read`).
- **Version 0.3 (2026-12-13, `ADM-01B`):** Added Administration Console (`admin.html`, Launcher Option 9, `game:open-admin`), CLI first-admin bootstrap & recovery (`admin:bootstrap`, `--recover`), `0002_admin_console.sql` + `0003_admin_usernames.sql` migrations, `/api/admin/*` security boundaries, disabled public auth routes, account/session/membership/audit governance rules, and updated planned backlog (`ADM-01C`, `ADM-TD-01..03`).
- **Version 0.2 (2026-12-13, `ADM-01A`):** Added `Aethelgard-Manager.cmd`, `npm.cmd run game:*`, `.aethelgard-runtime/` ownership/locking/redacted logs, and external process handoff.
- **Maintenance Contract:** Every subsequent engineering increment (`AT-F04.2+`) must update `docs/administration_guide.md`.

---

## 14. Overworld Support Inspection, Test Settler Setup & Migration `0010` (`AT-F04.3A` — v0.9)

- **Read-Only Overworld Support Inspection (`GET /api/admin/campaigns/:campaignId/overworld?playerId=<id>`):** Available in **both development and production** for authenticated administrators holding `CAMPAIGNS_READ` (via the isolated `/api/admin` cookie channel). Displays campaign world seed/dimensions, per-player explored tile counts, units & march status, shared/personal resource caches, and pending `UNIT_MARCH_STEP` jobs.
- **Local-Dev Test Settler Setup (`POST /api/admin/campaigns/:campaignId/dev/settler`):** Strictly restricted to local development/test environments (`403 ENVIRONMENT_FORBIDDEN` in production/staging), audited in `admin_audit_log`, and accessible from the consolidated Developer Console (`#wgBtnDevConsole`, `` ` `` → **Spawn Test Settler (Dev)**).
- **Migration `0010_overworld_visibility_movement.sql`:** Additive, repeat-safe migration preserving applied migrations `0001`–`0009` unchanged. Backfills shared geography and existing city footprint claims deterministically from `campaigns.seed_code` without moving or altering existing cities, stockpiles, progression, or queues. Always take and restore-validate a pre-migration backup in `.aethelgard-runtime/backups/` before applying to `aethelgard_dev`.

---

## 15. Authoritative Field Armies, Migration `0012` & Safe Deployment Disable Procedure (`AT-F04.4A` — v0.10)

- **Migration `0012_field_armies.sql`:** Additive, repeat-safe migration preserving `0001`–`0011` unchanged. Adds `display_number`, `stay_deployed`, `troop_groups`, `objective`, and `reintegrated` columns plus partial index `idx_world_units_active_armies_owner` on `world_units`, and `next_army_seq` on `campaigns`.
- **Actual `0012` Backup & Recovery Position (Sequencing Incident Disclosure):**
  - During `AT-F04.4A` validation, an initial scratch script passed a `pg.Pool` instead of `{ migrationUrl }` to `runMigrations()`, causing `0012` to apply to `aethelgard_dev` before the `pre_0012` dump was taken (zero data loss; all campaigns, players, cities, and units remained intact).
  - To prevent misleading recovery labels, that dump has been renamed (with contents preserved byte-for-byte) to `.aethelgard-runtime/backups/aethelgard_dev_post_0012_snapshot.sql` (`1,703,808` bytes, restore-validated).
  - **True Pre-`0012` Recovery Point:** `.aethelgard-runtime/backups/aethelgard_dev_pre_0011.sql` (`1,413,108` bytes, restore-validated and upgraded cleanly through `0011` → `0012` in an isolated DB).
  - **Mandatory Pre-Migration Target Verification Gate (Effective Immediately):** Before executing any migration against any database, operators/agents **must** explicitly verify the target database name (`SELECT current_database()`), pass an explicit `{ migrationUrl }` or `{ useTestDb: true }` option, and confirm the target is isolated before creating/validating a pre-migration backup and only then applying to `aethelgard_dev`.
- **Read-Only Army Support Inspection:** `GET /api/admin/campaigns/:campaignId/overworld?playerId=<id>` (dev & production, `CAMPAIGNS_READ`) now includes active/retired army diagnostics (`homeCityId`, `displayNumber`, `stayDeployed`, `troopCount`, `objective`, `reintegrated`) and pending `ARMY_OBJECTIVE_COMPLETE` jobs alongside `UNIT_MARCH_STEP`.
- **Safe Procedure to Disable New Field Army Deployments (Without Abandoning Deployed Troops):**
  1. **Never hot-downgrade** an active `AT-F04.4A` database to a pre-`AT-F04.4A` backend binary: older binaries ignore `world_units.troop_groups` during `hydrateScopedUnitOfWork`, allowing players to train past Barracks capacity, and cannot reconcile `ARMY_OBJECTIVE_COMPLETE` or reintegrate returning armies.
  2. To halt new deployments safely in an emergency, deploy a **forward-fix** that rejects only `CMD_DEPLOY_ARMY` (e.g., returning `503 FEATURE_DISABLED`) while keeping `CMD_RETURN_ARMY_HOME`, `CMD_REDIRECT_ARMY`, `CMD_SET_ARMY_RETURN_POLICY`, `UNIT_MARCH_STEP`, `ARMY_OBJECTIVE_COMPLETE`, and `hydrateScopedUnitOfWork`'s `activeArmyRows` capacity accounting active.
  3. Existing deployed armies can then finish patrolling or be recalled and cleanly reintegrated into their home city Barracks with zero troop loss or capacity drift. Full database rollback requires separate owner approval and restore from a validated pre-`0012` `pg_dump` backup (accepting loss of post-backup activity).

---

## 16. Authoritative Military Target Combat, Migration `0013` & Safe Engagement Disable Procedure (`AT-F04.4B` — v0.11)

- **Migration `0013_military_target_combat.sql`:** Additive, repeat-safe migration preserving `0001`–`0012` unchanged. Adds `world_units.last_combat_result`, `world_threats.cleared_at_sim_ms` / `cleared_by_player_id` / `cleared_by_army_id`, repeat-safe `blocksAccess` / `desc` / `clearedColor` metadata backfill on `world_threats` (`threat_kind = 'military_target'`), and recipient-scoped `battle_reports` table + recent-reports index.
- **Validated Pre-`0013` Backup & Upgrade Rehearsal (`MIG-TD-01`):**
  - Fresh pre-`0013` backup created and restore+upgrade-verified via `npm.cmd run verify:migration -- --backup-dev-out .aethelgard-runtime/backups/aethelgard_dev_pre_0013_20261223.sql` before applying `0013` to `aethelgard_dev` (`npm.cmd run server:migrate:dev`).
  - Recovery from a schema/code issue is via **forward fix** or **owner-approved restore** of `.aethelgard-runtime/backups/aethelgard_dev_pre_0013_20261223.sql` into a clean database (never drop populated tables/columns and never hot-downgrade an active `AT-F04.4B` database to a pre-`0013` binary).
- **Safe Procedure to Disable New Military Target Engagements (While Safely Finishing Active Battles):**
  1. **Never hot-downgrade** an active `AT-F04.4B` database to a pre-`AT-F04.4B` binary: older binaries cannot advance in-progress `ENGAGE_TARGET` `ARMY_OBJECTIVE_COMPLETE` round jobs, cannot persist `battle_reports` or `last_combat_result`, and would stall committed armies.
  2. To halt new military target engagements safely in an emergency, deploy a **forward-fix** that rejects only new `targetId` payloads in `CMD_DEPLOY_ARMY` and `CMD_REDIRECT_ARMY` (e.g., returning `503 COMBAT_DISABLED`) while keeping `resolveArmyObjectiveJobInTx`, `handleArmyArrivalInTx`, `CMD_RETURN_ARMY_HOME`, `CMD_SET_ARMY_RETURN_POLICY`, `UNIT_MARCH_STEP`, and `ARMY_OBJECTIVE_COMPLETE` active.
  3. All currently committed or en-route armies then finish their active battles or reconcile cleanly, record their reports, and return surviving troops to their home city Barracks with zero capacity drift or orphaned jobs.

---

## 17. Authoritative Heroes, Equipment, City Services & Migration `0014` Safe Disable Procedure (`AT-F04.5A` — v0.12)

- **Migration `0014_heroes_equipment_services.sql`:** Additive migration preserving `0001`–`0013` unchanged. Adds `player_heroes` and `player_parties` tables, `campaign_players.roster_meta` / `player_stats`, `cities.vault_storage` / `provisions` / `gems` (with backfill from `storage_meta`), and `world_units.leader_hero_id` / `hero_class_id` / `cargo` / `skirmish_stranded` plus partial unique index `idx_world_units_active_hero_party_leader`.
- **Validated Pre-`0014` Backup & Upgrade Rehearsal (`MIG-TD-01`):**
  - Fresh pre-`0014` backup created and restore+upgrade-verified via `npm.cmd run verify:migration -- --backup-dev-out .aethelgard-runtime/backups/aethelgard_dev_pre_0014_20261223.sql` before applying `0014` to `aethelgard_dev` (`npm.cmd run server:migrate:dev`).
  - Recovery from a schema/code issue is via **forward fix** or **owner-approved restore** of `.aethelgard-runtime/backups/aethelgard_dev_pre_0014_20261223.sql` into a clean database (never drop populated tables/columns and never hot-downgrade an active `AT-F04.5A` database to a pre-`0014` binary).
- **Safe Procedure to Disable New Hero Recruitment / Service Spending (Preserving Recalls, Withdrawals & Queued Work):**
  1. **Never hot-downgrade** an active `AT-F04.5A` database to a pre-`0014` binary: older binaries cannot reconcile `HERO_RECRUIT_COMPLETE` jobs in `cities.recruitment_queue`, cannot bank `hero_party` cargo on arrival, and do not read/write `cities.vault_storage` / `provisions` / `gems`.
  2. To halt new Hero recruitment or city service spending safely in an emergency, deploy a **forward-fix** that rejects only new spending entry points (`CMD_RECRUIT_HERO`, `CMD_FORGE_EQUIPMENT`, `CMD_TEMPER_EQUIPMENT`, `CMD_PUNCH_SOCKET`, `CMD_BREW_PROVISION`, `CMD_MARKET_BUY_EQUIPMENT`) with `503 FEATURE_DISABLED`, while keeping `HERO_RECRUIT_COMPLETE` reconciliation, `CMD_CANCEL_RECRUITMENT`, `CMD_ORDER_UNIT_MARCH` (recalls to city & cargo banking), `CMD_WITHDRAW_FROM_CITY_STORAGE`, `CMD_DEPOSIT_TO_CITY_STORAGE`, `CMD_TRANSFER_CITY_PROVISION`, and `CMD_DISMISS_HERO` active.
  3. Queued hero recruitments then finish or cancel cleanly, marching hero parties return safely and bank cargo, and players retain full access to withdraw or safeguard their items.


## 18. Authoritative Guided Tasks, Strategic Abilities & Migration `0015` Safe Disable Procedure (`AT-F04.5B` — v0.13)

- **Migration `0015_tasks_strategic_abilities.sql`:** Additive, repeat-safe migration preserving `0001`–`0014` unchanged. Adds `world_units.forced_pace_until_sim_time_ms` (`BIGINT`), `world_units.forced_pace_speed_bonus` (`DOUBLE PRECISION NOT NULL DEFAULT 0`), `world_units.camouflaged_until_sim_time_ms` (`BIGINT`), and `player_world_visibility.foraged_hexes` (`JSONB NOT NULL DEFAULT '{}'::jsonb`). Reuses `campaign_players.tasks`, `campaign_players.player_stats`, `campaign_players.realm_stockpile`, `player_heroes.hero_data`, `world_threats`, and `battle_reports`.
- **Validated Pre-`0015` Backup & Upgrade Rehearsal (`MIG-TD-01`):**
  - Pre-`0015` dev backup: `.aethelgard-runtime/backups/aethelgard_dev_pre_0015_20261224.sql` (created and verified via `npm.cmd run verify:migration -- --backup-dev-out .aethelgard-runtime/backups/aethelgard_dev_pre_0015_20261224.sql` before touching `aethelgard_dev`).
  - Verified fresh install (`0001..0015`), isolated restore of `aethelgard_dev` dump + upgrade to `0015`, earlier-schema (`0001..0014 -> 0015`) upgrade, and repeat-safe idempotent reruns (`0` re-applied).
- **Safe Disable / Rollback Without Destructive Restore:**
  - Because `0015` is strictly additive with safe defaults (`NULL` / `0` / `'{}'::jsonb`), removing `CMD_CLAIM_TASK_REWARD` and/or `CMD_USE_STRATEGIC_ABILITY` from `REMOTE_HTTP_AUTHORITATIVE_COMMANDS` in `src/core/commandContract.js` cleanly fails closed (`403 PRIVILEGE_DENIED`) for new task claims or ability activations without losing existing claimed tasks, hero field-activity evidence, or in-flight marches. Active Forced Pace / Camouflage buffs expire naturally on server simulation time.
  - Never perform a destructive restore of `aethelgard_dev` unless explicitly authorized by the owner; use the pre-`0015` backup only for verified isolated recovery drills or owner-approved emergency recovery.
