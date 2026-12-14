# Aethelgard Administration Guide

**Version 0.3 — 2026-12-13 — Validated Local Operations & Administration Console Guide (`AT-F04.1` + `ADM-01A` + `ADM-01B`)**

---

## Quick Start (Daily Local Play & Administration)

1. Open `G:\Projects\wargame` in Windows Explorer and **double-click `Aethelgard-Manager.cmd`** (no Administrator privileges required).
2. Press **`1` (Start Environment & Open Remote Game)** to start PostgreSQL (`5432`) → Authoritative Backend (`3001`) → Vite Frontend (`5173`) and open `http://127.0.0.1:5173/wargame.html?authority=remote`.
3. To open the **Administration Console**, press **`9` (Open Administration Console)** in `Aethelgard-Manager.cmd` (or run `npm.cmd run game:open-admin`, or visit `http://127.0.0.1:5173/admin.html`).
4. First-time administrator setup (CLI only — never over HTTP):
   ```powershell
   npm.cmd run server:migrate
   npm.cmd run admin:bootstrap
   ```
5. Press **`8` (Exit Manager)** to close the menu window **without stopping** running game services. Press **`2` (Stop Environment)** for clean shutdown when finished.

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

- **Implemented & Validated (`AT-F04.1` + `ADM-01A` + `ADM-01B`):**
  - Authoritative PostgreSQL 17.12 backend (Fastify + Drizzle ORM + Better Auth) with durable server-side construction scheduling and explicit opt-in remote browser mode (`cb75d8f`).
  - Unified local environment manager (`scripts/env-manager.mjs`), Windows Explorer launcher (`Aethelgard-Manager.cmd` + `scripts/launcher-menu.ps1`), and `npm.cmd run game:*` commands (`829d160`).
  - Separate browser Administration Console (`admin.html`), `/api/admin/*` governance endpoints, independent server-side `admin_grants` capability boundary, CLI first-admin bootstrap & recovery (`server/cli/adminBootstrap.js`), account lifecycle management, session revocation, campaign membership access management, and append-only `admin_audit_log` (`ADM-01B`).
- **Planned / Deferred (Not Yet Implemented):**
  - `ADM-01C`: Owner-facing campaign status dashboard, administrative campaign pause/resume UI, and operational monitoring.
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
| **Frontend (Vite)** | `http://127.0.0.1:5173`<br>Remote Mode: `/wargame.html?authority=remote`<br>Local Prototype: `/wargame.html`<br>Admin Console: `/admin.html` | Admin console is completely separate from player UI and local prototype |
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
- **Process Stop ≠ Campaign Pause:** Stopping the backend or PostgreSQL does **not** administratively pause campaign time. Continuous simulation time advances during downtime and overdue jobs reconcile on restart. Administrative pause/resume controls belong to **`ADM-01C`**.

---

## 5. Initial Provisioning, Migrations, Admin Bootstrap & Recovery

### Database Migrations (`0001_initial.sql` + `0002_admin_console.sql` + `0003_admin_usernames.sql`)
```powershell
npm.cmd run server:migrate   # Non-destructive additive migrations on aethelgard_dev
```
- **Never run migrations or seeding as routine startup steps.** Always back up `aethelgard_dev` before schema changes.
- `0002_admin_console.sql` adds `account_controls`, `admin_grants`, `admin_audit_log`, and `admin_idempotency_receipts`.
- `0003_admin_usernames.sql` adds a case-insensitive unique `username` column on `"user"` and safely backfills usernames for any existing email-based administrator identities (preserving all data, grants, sessions, and audit history).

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
npm.cmd run server:migrate:test   # Apply 0001 + 0002 migrations to aethelgard_test
npm.cmd run server:seed:test      # Reset & seed disposable player fixtures in aethelgard_test
npm.cmd run test:server           # 12 AT-F04.1 real-PostgreSQL backend authority suites
npm.cmd run test:admin            # ADM-01B real-PostgreSQL admin governance & security suites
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
- **Append-Only Audit Log:** Newest-first paginated view with operation/outcome filters. No edit or delete audit endpoints exist; all sensitive fields (`password`, `token`, `cookie`, `secret`, `hash`) are excluded.

---

## 8. Backup, Recovery and Maintenance

- **Current Validation Status:** A disposable `pg_dump.exe` + `psql.exe` backup/restore smoke test is verified in `npm.cmd run test:server`. A dedicated owner-facing backup/restore CLI workflow remains tracked under **`ADM-TD-02`**.
- **Pre-Migration Backup Guidance:** Back up `aethelgard_dev` with `G:\aethelgard-pg\pgsql\bin\pg_dump.exe --no-owner --no-acl` before applying new migrations, and test restores into a disposable database first. Keep `.env.local` backed up separately from SQL dumps.
- **Log Retention & Cleanup:** `.aethelgard-runtime/logs/*.log` rotates at 2 MB (keeping 1 `.log.1` backup) and redacts credentials, connection strings, and tokens.

---

## 9. Troubleshooting & Recovery

- **Admin Console Login Denied (`403 ADMIN_FORBIDDEN`):** You signed in with a normal player account. Sign in with an account provisioned via `npm.cmd run admin:bootstrap`.
- **Locked Out of Admin Account:** Run `node server/cli/adminBootstrap.js --recover` locally.
- **Reauthentication Required (`403 REAUTH_REQUIRED`):** Enter your current administrator password in the reauthentication field (or sign out and sign in fresh) before resetting a password or deleting an account.
- **Deletion Blocked (`409 DELETE_BLOCKED_DEPENDENCIES`):** The account has campaign memberships or command history. Use **Disable Account** instead.
- **Partial Start Failure / Port Conflict / Stale PID / Lock:** See `npm.cmd run game:status` and `.aethelgard-runtime/logs/`. Never force-kill unknown processes or fall back to local mode for remote data.

---

## 10. Documentation Maintenance & Changelog

- **Version 0.3 (2026-12-13, `ADM-01B`):** Added Administration Console (`admin.html`, Launcher Option 9, `game:open-admin`), CLI first-admin bootstrap & recovery (`admin:bootstrap`, `--recover`), `0002_admin_console.sql` migration, `/api/admin/*` security boundaries, disabled public auth routes, account/session/membership/audit governance rules, and updated planned backlog (`ADM-01C`, `ADM-TD-01..03`).
- **Version 0.2 (2026-12-13, `ADM-01A`):** Added `Aethelgard-Manager.cmd`, `npm.cmd run game:*`, `.aethelgard-runtime/` ownership/locking/redacted logs, and external process handoff.
- **Maintenance Contract:** Every subsequent engineering increment (`ADM-01C`, `AT-F04.2+`) must update `docs/administration_guide.md`.
