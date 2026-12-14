# Aethelgard Administration Guide

**Version 0.2 — 2026-12-13 — Validated Local Operations Guide (`AT-F04.1` + `ADM-01A`)**

---

## Quick Start (Daily Local Play)

1. Open `G:\Projects\wargame` in Windows Explorer and **double-click `Aethelgard-Manager.cmd`** (no Administrator privileges required).
2. Press **`1` (Start Environment & Open Remote Game)**.
   - Starts PostgreSQL 17.12 (`127.0.0.1:5432`) → Fastify Authoritative Backend (`127.0.0.1:3001`) → Vite Frontend (`127.0.0.1:5173`), verifies readiness of all three, and opens `http://127.0.0.1:5173/wargame.html?authority=remote`.
3. Press **`8` (Exit Manager)** at any time to close the menu window **without stopping** the running game services.
4. When finished, reopen `Aethelgard-Manager.cmd` and press **`2` (Stop Environment)** for clean shutdown (Frontend → Backend → PostgreSQL).

**CLI equivalents from repo root (`G:\Projects\wargame`):**
```powershell
npm.cmd run game:start
npm.cmd run game:status
npm.cmd run game:restart
npm.cmd run game:stop
```

---

## 1. Scope and Status

- **Implemented & Validated (`AT-F04.1` + `ADM-01A`):**
  - Authoritative PostgreSQL 17.12 backend (Fastify + Drizzle ORM + Better Auth) with durable server-side construction scheduling and explicit opt-in remote browser mode (`cb75d8f`).
  - Unified local environment manager (`scripts/env-manager.mjs`), Windows Explorer launcher (`Aethelgard-Manager.cmd` + `scripts/launcher-menu.ps1`), and `npm.cmd run game:*` commands (`ADM-01A`).
- **Planned / Not Yet Implemented (clearly marked below):**
  - `ADM-01B`: Independent Admin authorization boundary, secure bootstrap, account CRUD/disable/password reset/session revocation, campaign membership management, and audit log.
  - `ADM-01C`: Owner-facing campaign status dashboard, administrative pause/resume UI, and operational monitoring.
- **Operating Rules:** This is a living local operational guide, not a production deployment runbook. Update it with every engineering increment that changes operational workflows. **Never place passwords, secrets, cookies, or `.env.local` contents into this guide or Git.**

---

## 2. Local Environment & Configuration

| Component | Default Path / Endpoint | Notes |
|---|---|---|
| **Repository** | `G:\Projects\wargame` | Tracked code, launcher, scripts, docs |
| **PostgreSQL 17.12 (User-Space)** | Binaries: `G:\aethelgard-pg\pgsql\bin`<br>Cluster: `G:\aethelgard-pg\data`<br>Port: `127.0.0.1:5432` | Portable ZIP install; zero Windows service, zero admin elevation, zero global `PATH` changes |
| **Authoritative Backend (Fastify)** | `http://127.0.0.1:3001`<br>Health: `/api/health`<br>Readiness: `/api/ready` | Loopback-only; uses `aethelgard_dev` by default |
| **Frontend (Vite)** | `http://127.0.0.1:5173`<br>Remote Mode: `/wargame.html?authority=remote`<br>Local Prototype: `/wargame.html` | Remote mode never silently falls back to local `simHost` or `localStorage` |
| **Databases & Roles** | `aethelgard_dev`, `aethelgard_test`<br>Roles: `aethelgard_migrator` (DDL), `aethelgard_app` (DML) | Credentials stored exclusively in gitignored `.env.local` (template: `.env.example`) |
| **Runtime Metadata & Logs** | `G:\Projects\wargame\.aethelgard-runtime\` | Gitignored (`state.json`, `lifecycle.lock`, `logs/*.log`); never committed |

**Optional Local Environment Overrides (via environment variables or `.env.local`):**
- `AETHELGARD_PG_BIN` — Override portable PostgreSQL `bin` directory (default `G:\aethelgard-pg\pgsql\bin`).
- `AETHELGARD_PG_DATA` — Override PostgreSQL cluster data directory (default `G:\aethelgard-pg\data`).
- `AETHELGARD_PG_HOST` / `AETHELGARD_PG_PORT` — Loopback PostgreSQL host/port (default `127.0.0.1` / `5432`).
- `AETHELGARD_HOST` / `AETHELGARD_PORT` — Loopback backend host/port (default `127.0.0.1` / `3001`).
- `AETHELGARD_FRONTEND_HOST` / `AETHELGARD_FRONTEND_PORT` — Loopback Vite host/port (default `127.0.0.1` / `5173`).
- `AETHELGARD_RUNTIME_DIR` — Override runtime state/log directory (default `<repo>\.aethelgard-runtime`).
- All hosts are strictly enforced to loopback (`127.0.0.1` or `localhost`); non-loopback bindings are rejected.

---

## 3. Routine Startup

### Recommended: Unified Environment Manager (Launcher or CLI)
- **Windows Explorer:** Double-click **`Aethelgard-Manager.cmd`** in `G:\Projects\wargame` and select **`[1] Start Environment & Open Remote Game`**.
- **CLI (from repo root or any working directory via `node G:\Projects\wargame\scripts\env-manager.mjs`):**
  ```powershell
  npm.cmd run game:start          # Start PostgreSQL -> Backend -> Frontend
  npm.cmd run game:status         # Inspect per-service readiness, PIDs, ports & logs
  npm.cmd run game:open           # Open remote authoritative game in default browser
  npm.cmd run game:logs           # Show recent redacted logs for all services
  ```
- **What `game:start` Verifies Automatically:**
  1. Acquires `.aethelgard-runtime/lifecycle.lock` (blocks concurrent lifecycle runs; safely recovers stale locks from dead PIDs).
  2. Verifies prerequisites exist (`.env.local`, `pg_ctl.exe`, `pg_isready.exe`, initialized `PG_VERSION`, `server/index.js`, Vite binary). **Does NOT auto-migrate, auto-seed, reset, or run `npm install`.**
  3. Starts PostgreSQL (if stopped) and verifies `pg_isready` + `SELECT 1` against `aethelgard_dev`.
  4. Starts Fastify backend (if stopped) and verifies `/api/health` (`service === "aethelgard-authoritative-backend"`) and `/api/ready` (`database === "connected"`).
  5. Starts Vite frontend (if stopped) and verifies `GET /wargame.html` returns `200` with Aethelgard content.
  6. If any step fails, rolls back **only** services started by that invocation and leaves pre-existing processes untouched.

### Manual Three-Terminal Fallback
If you prefer manual control, existing commands remain fully supported:
```powershell
# Terminal 1: PostgreSQL
npm.cmd run pg:start

# Terminal 2: Authoritative Backend
npm.cmd run server:start

# Terminal 3: Vite Frontend
npm.cmd run dev
```
- Remote Authoritative UI: `http://127.0.0.1:5173/wargame.html?authority=remote`
- Standalone Local Prototype: `http://127.0.0.1:5173/wargame.html`
- Use seeded dev fixture credentials from your local provisioning record (never stored in this guide).

---

## 4. Routine Shutdown, Restart & Campaign Clock Semantics

- **Recommended Shutdown:** Double-click `Aethelgard-Manager.cmd` → **`[2] Stop Environment`** (or run `npm.cmd run game:stop`).
  - Shuts down strictly in reverse order: **Frontend → Backend (graceful SIGTERM drain of scheduler & PG pool) → Owned/Adopted PostgreSQL (`pg_ctl stop -m fast`)**.
  - If the backend fails to stop cleanly, PostgreSQL shutdown is aborted to prevent corrupting active transactions.
  - Running `stop` when already stopped is harmless (`exit 0`).
- **Recommended Restart:** Option **`[3] Restart Environment`** (or `npm.cmd run game:restart`). Only starts services after clean stop succeeds; preserves all database state and browser data.
- **Process Ownership & External Service Handoff:**
  - Every managed service PID is recorded in `.aethelgard-runtime/state.json` along with its executable path, creation timestamp, and command signature. Before stopping any PID, the manager re-verifies process identity to protect against PID reuse.
  - Services started manually outside the manager are reported as `externally_managed` and are **never** force-killed. To stop an externally started PostgreSQL cluster, run `npm.cmd run pg:stop`, or explicitly hand it off to the manager via:
    ```powershell
    node scripts/env-manager.mjs adopt
    ```
- **Critical Clock Distinction (Process Stop ≠ Campaign Pause):**
  - Closing the browser or exiting `Aethelgard-Manager.cmd` leaves services running.
  - **Stopping the backend or PostgreSQL does NOT administratively pause campaign time.** Continuous simulation time advances during downtime, and overdue construction jobs are reconciled at their true effective `due_sim_time_ms` when the server restarts.
  - Administrative campaign pause/resume controls are planned for **`ADM-01C`**. Do not manually edit `campaigns` clock columns.

---

## 5. Initial Provisioning, Migrations and Fixtures

For an already provisioned development environment:
```powershell
npm.cmd run server:migrate   # Apply versioned SQL migrations to aethelgard_dev
npm.cmd run server:seed      # Repeat-safe dev fixture seed (dev fixtures only!)
```
- **Never run migrations or seeding as routine startup steps.**
- `server:seed` is intended for disposable local development fixtures; do not run `--reset` against campaigns you wish to keep.
- Always back up `aethelgard_dev` before applying new schema migrations. Do not delete or re-initialize `G:\aethelgard-pg\data` to resolve startup issues.

---

## 6. Testing (Isolated `aethelgard_test` Environment)

All automated backend and E2E suites target `aethelgard_test` (never `aethelgard_dev` or owner browser `localStorage`):
```powershell
npm.cmd run server:migrate:test   # Apply migrations to aethelgard_test
npm.cmd run server:seed:test      # Reset & seed disposable test fixtures in aethelgard_test
npm.cmd run test:server           # 12 real-PostgreSQL backend authority integration suites
npm.cmd run test:adm              # ADM-01A environment manager lifecycle & safety suite
npm.cmd run verify:fast           # 146 Node rules tests (44 Roguelike + 102 Wargame)
npm.cmd run verify:parity         # 146 Legacy ChakraCore parity tests
npm.cmd run test:e2e              # 17 Playwright Dev browser E2E workflows (retries: 0)
npm.cmd run test:e2e:prod         # 17 Playwright Prod Preview browser E2E workflows (retries: 0)
```
- `server:seed:test` runs with `--reset`, which wipes and recreates `camp_alpha_1` and `camp_beta_2` **in `aethelgard_test` only**.

---

## 7. Account and Campaign Management *(Planned: `ADM-01B` & `ADM-01C`)*

- **Current (`AT-F04.1` + `ADM-01A`):** CLI fixture seeding (`server:seed`) and standard player email/password login/logout via Better Auth. No owner-facing admin UI or admin HTTP endpoints are exposed. Do not edit `"user"`, `"session"`, or `"account"` tables directly.
- **Planned (`ADM-01B`):** Independent admin authorization boundary, secure bootstrap, account list/create/edit/disable/reactivate, password reset with session revocation (never displaying plaintext passwords), campaign membership management, controlled deletion policy, and audit history.
- **Planned (`ADM-01C`):** Campaign status overview, administrative pause/resume controls, and operational monitoring.

---

## 8. Backup, Recovery and Maintenance

- **Current Validation Status:** A disposable `pg_dump.exe` + `psql.exe` backup/restore smoke test is verified in `npm.cmd run test:server` (Test 7.1). A dedicated owner-facing backup/restore CLI workflow and retention schedule have **not yet been separately validated** and remain a planned operational improvement.
- **Manual Dev Backup Example (using portable PostgreSQL binaries; never paste `.env.local` secrets into logs):**
  - Use `G:\aethelgard-pg\pgsql\bin\pg_dump.exe` with `--no-owner --no-acl` against `aethelgard_dev`, and always test restores into a disposable database before touching live data.
  - Keep `.env.local` backed up securely and separately from SQL dumps.
- **Log Retention & Cleanup:** Logs in `.aethelgard-runtime/logs/` (`manager.log`, `postgres.log`, `backend.log`, `frontend.log`) automatically rotate at 2 MB (keeping 1 backup `.log.1`) and redact connection strings, passwords, cookies, and tokens. To clean logs manually while services are stopped, delete `.aethelgard-runtime\logs\*.log*`.

---

## 9. Troubleshooting & Recovery

- **Partial Start Failure:** `game:start` automatically rolls back only services started during that invocation and reports exact failure diagnostics. Check `.aethelgard-runtime/logs/` (`manager.log`, `backend.log`, `frontend.log`, `postgres.log`).
- **Port Conflict (`port_conflict`):** Another application is bound to `5432`, `3001`, or `5173`. Identify the process (e.g., `Get-NetTCPConnection -LocalPort 3001`) and stop it manually, or override the port via `AETHELGARD_PORT` / `AETHELGARD_FRONTEND_PORT`. The manager will never force-kill unknown processes.
- **Stale PID or Reused PID (`stale_pid`):** If a service crashed or Windows reused its PID, `game:status` reports `stale_pid` and `game:stop` clears the stale metadata without touching the unrelated process.
- **Stale Lifecycle Lock (`LIFECYCLE_LOCKED`):** Wait for any active `start`/`stop`/`restart` command to complete. If a previous manager process crashed, the next run automatically recovers the lock after confirming the owning PID has exited.
- **Backend Unhealthy / DB Down:** `game:status` checks `/api/ready` (`database === "connected"`), not just port reachability. If PostgreSQL stopped unexpectedly, check `postgres.log` before restarting. Never fall back to local mode as a recovery strategy for remote data.
- **Browser Did Not Open Automatically:** Open `http://127.0.0.1:5173/wargame.html?authority=remote` directly in your browser (or run `npm.cmd run game:open`).
- **Login Fails:** Confirm you are on the intended URL (`?authority=remote`) and environment (`dev`), and never paste passwords or session cookies into logs or reports.

---

## 10. Documentation Maintenance & Changelog

- **Version 0.2 (2026-12-13, `ADM-01A`):** Validated all commands on Windows (`G:\Projects\wargame`), added Quick Start, documented `Aethelgard-Manager.cmd`, `npm.cmd run game:*`, `.aethelgard-runtime/` ownership/locking/redacted logs, external process handoff (`adopt`), configuration overrides, partial-failure rollback, and clarified `ADM-01B`/`ADM-01C` planned boundaries.
- **Maintenance Contract:** Every future engineering increment (`ADM-01B`, `ADM-01C`, `AT-F04.2+`) must update `docs/administration_guide.md` whenever startup, configuration, accounts, campaigns, backup/restore, or troubleshooting procedures change.
