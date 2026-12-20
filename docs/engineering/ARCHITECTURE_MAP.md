# Aethelgard — Architecture & Module Boundary Map (ENG-01C)

> Explains where code belongs, how requests flow across boundaries, and what invariants separate authoritative server execution from temporary legacy offline mode.

## 1. Application Entrypoints & Startup Navigation

| Entrypoint | Vite / Bootstrap Module | Default Authority | Purpose |
|---|---|---|---|
| `wargame.html` | `src/wargame/viteEntry.js` → `src/wargame/main.js` | **Server Authoritative** (HTTP with hostname) | Primary Wargame client. Defaults to server sign-in/campaign picker via `RemoteWorkspaceController` (`src/wargame/ui/remoteWorkspaceController.js`). |
| `wargame.html?authority=local` | Same (`detectRemoteAuthorityMode()` returns `false`) | **Legacy Local Offline** | Temporary local prototype using `simHost` + `localStorage`. Also used when opened via `file://` or headless Node test harness. |
| `index.html` | `src/main.js` | Local Standalone | Standalone turn-based Roguelike (`aethelgard_save_v6`). |
| `admin.html` | `src/admin/main.js` | Server Admin | Administration Console communicating with `/api/admin/*` via `src/admin/adminClientAdapter.js`. |

- **Query parameter guard:** `?api=` accepts only `http:` or `https:` origins; invalid schemes are rejected.
- **Zero silent fallback:** If the server is unreachable on default `/wargame.html`, `RemoteWorkspaceController` displays an explicit error banner and never boots local `simHost`.

## 2. Player Identity & Isolated Session Channels

Implemented in `server/auth/auth.js`, `server/auth/adminAuth.js`, and `server/auth/credentialPolicy.js`:

- **Two cryptographically isolated cookie channels** sharing the same PostgreSQL `user`, `session`, `account_controls`, and `admin_grants` tables:
  1. **Player Channel:** Cookie `better-auth.session_token`, `Path=/`, signed with `config.betterAuthSecret`. Used by `/api/auth/*`, `/api/me/campaigns`, and `/api/campaigns/*`.
  2. **Admin Channel:** Cookie `aethelgard-admin.session_token`, `Path=/api/admin`, signed with `HMAC-SHA256(config.betterAuthSecret, 'aethelgard:admin-session-channel:v1')`. Used by `/api/admin/*` and the Dev Console operator login.
- **Cross-channel rejection:** Presenting a player cookie to `/api/admin/*` fails HMAC verification (`401 UNAUTHENTICATED`). Logging into `POST /api/admin/auth/login` with a non-admin account returns `403 ADMIN_FORBIDDEN` and writes an audit record.
- **Stale-tab protection:** `RemoteClientAdapter` (`src/core/remoteClientAdapter.js`) attaches `X-Aethelgard-Expected-Account` and `X-Aethelgard-Expected-Player` to `/api/campaigns/*` calls. `server/routes/api.js` resolves identity strictly from the verified session cookie and returns `409 ACCOUNT_SESSION_MISMATCH` if another tab switched accounts, prompting `RemoteWorkspaceController` to clear cached projections and return to sign-in.
- **CSRF & Origin Guard:** All mutating routes verify trusted `Origin`/`Referer` headers and enforce strict JSON payload size limits.

## 3. Command Routing & Contract Boundary

```text
UI Action (wargameUiSync / progressionUi / acceleratorUi / cityIsoCanvas)
   │
   ├─[Authoritative Mode]─► RemoteWorkspaceController.dispatchRemoteCommand()
   │                          └─► RemoteClientAdapter.submitCommand()
   │                                └─► POST /api/campaigns/:id/commands
   │                                      └─► server/services/commandExecutor.js
   │                                            ├─ validates REMOTE_HTTP_AUTHORITATIVE_COMMANDS
   │                                            ├─ normalizes via src/core/commandContract.js
   │                                            └─ delegates to shared src/wargame/engine/commandBus.js
   │
   └─[Legacy Local Mode]──► src/core/appCommandRouter.js
                              ├─ STRATEGY   ─► src/wargame/engine/commandBus.js
                              ├─ DUNGEON    ─► src/engine/* (via appCommandRouter)
                              └─ PRIVILEGED ─► src/core/privilegedCommands.js
```

- **Single source of truth for allowlists:** `src/core/commandContract.js` exports `REMOTE_HTTP_AUTHORITATIVE_COMMANDS` (29 commands), `CITY_SCOPED_STRATEGY_COMMANDS`, and `normalizeAndValidateCommand()`. Both server (`server/services/commandExecutor.js`) and client (`src/core/remoteDisplayBridge.js`) import it directly so drift is structurally impossible.
- **Untrusted requests never supply identity:** `normalizeAndValidateCommand()` rejects requests containing forged authority keys (`actor`, `accountId`, `role`, `isAdmin`, etc.).

## 4. Server Authority, Shared Rules & Scheduler

- **Shared Rules Layer (zero DB/HTTP imports):** `src/wargame/engine/economicRules.js`, `src/wargame/engine/expansionRules.js`, `src/wargame/engine/queues.js`, `src/wargame/engine/commandBus.js`, `src/progression/queueService.js`, `src/progression/researchCatalog.js`, `src/wargame/data/{buildings,troops,accelerators}.js`.
- **Overworld & Expansion Authority (`server/services/worldService.js`, `server/services/overworldMovementService.js`, `server/services/expansionService.js`):** Handles shared deterministic geography, 3-tier per-player fog of war, D-01 shared/personal resource caches, authoritative settler movement (`UNIT_MARCH_STEP`), settler recruitment (`SETTLER_RECRUIT_COMPLETE`), and atomic territory-claimed city founding (`CITY_ESTABLISHMENT_COMPLETE`, `world_footprint_claims` + `world_footprint_tiles` PK).
- **Hydration & Scoped Persistence (`server/services/hydration.js`):** Hydrates a minimal, player-scoped synthetic world object from PostgreSQL rows (`campaigns`, `campaign_players`, `cities`, `player_inventory_stacks`, `player_entitlements`, `scheduled_jobs`), runs shared engine logic inside a PostgreSQL transaction, and writes back only modified aggregates with version bumps.
- **Deterministic Lock Order:** Transactions lock rows in canonical order (`campaigns` → `campaign_players` → `cities` ordered by `city_id` → `player_inventory_stacks` / `scheduled_jobs`) to prevent deadlocks under concurrent API + scheduler load.
- **Game Clock (`server/services/clock.js`):** Continuous server time anchored by `clock_wall_anchor_ms`, `clock_sim_anchor_ms`, `clock_speed_multiplier`, `clock_paused`, and a monotonic `clock_high_water_wall_ms` backward-clock guard.
- **Economy & RP Reconciler (`server/services/economyReconciler.js`):** Advances city stockpiles, population, storage caps, and multi-Academy passive RP from `last_accrual_sim_ms` to effective sim time, matching 5-second tick parity bit-for-bit.
- **Durable Scheduler (`server/services/schedulerWorker.js`):** Polls `scheduled_jobs` (`status = 'pending'`) and `campaign_players` (`has_blocked_queue_head = true`), executing due jobs and waking blocked queue heads with zero connected clients. Uses transactional row locking so duplicate workers cannot double-complete.

## 5. State Projection & Client Synchronization

- **Server Projections:** `GET /api/campaigns/:id/cities`, `.../cities/:cityId`, `.../progression`, `.../inventory`, `.../overworld` (`server/services/worldService.js`), and cursor-based `GET .../events` return strictly recipient-scoped snapshots (`server/routes/api.js`). Overworld projections enforce 3-tier visibility (`unexplored` / `explored` with persisted `last_known_*` snapshots / `visible`).
- **Display Bridge (`src/core/remoteDisplayBridge.js`):** Adapts server JSON snapshots (including 3-tier `overworld` tiles/fog, locations, units, threats) into the read-only display shape expected by `wargameUiSync.js`, `cityIsoCanvas.js`, `overworldView.js`, `progressionUi.js`, and `acceleratorUi.js` — **without** running local `simHost` ticks, advancing clocks, or writing `localStorage`.
- **Overworld Canvas Event-Handler Entry Points:** `src/wargame/main.js` wires `attachOverworldHexControls(canvas, { onHoverOffset, onTapOffset, onRepaint })` from `src/wargame/ui/overworldView.js` and routes remote hex taps, `handleStepOverworld`, and `handleCancelMarch` through `remoteController.dispatchRemoteCommand(...)`.
- **Projection Cache (`src/core/stateProjection.js`):** Read-only, redacted state projection helpers shared across local/remote views; cache resets cleanly on logout, campaign switch, or `409 ACCOUNT_SESSION_MISMATCH`.

## 6. Developer Console & Administration Console

- **Administration Console (`admin.html`):** Standalone UI (`src/admin/main.js`) calling `/api/admin/*` (`server/routes/adminApi.js` → `server/services/adminService.js`, `campaignAdminService.js`). Always uses the isolated admin cookie channel.
- **Consolidated Developer Console (`wargame.html`):** Opened via `#wgBtnDevConsole` or `` ` ``.
  - In **Legacy Local Mode**, `src/core/devConsole.js` + `src/wargame/ui/devConsolePanel.js` dispatch the 25 `PRIV_*` commands through `src/core/privilegedCommands.js` and `src/core/scenarioService.js`.
  - In **Authoritative Mode**, `src/wargame/ui/remoteDevConsoleTab.js` detects or establishes an independent Admin Operator session (`POST /api/admin/auth/login`) and invokes the 5 audited local-dev endpoints (`server/services/devToolsService.js`) plus `POST /api/admin/.../accelerators/grant`. Non-authoritative local tools are disabled and never touch hidden local `simHost`.

## 7. Strategy ↔ Dungeon Integration & Legacy Offline Boundary

- **Dungeon Integration (Legacy Local Only until `AT-F04.6`):** `src/wargame/main.js` and `src/core/entitySyncAdapter.js` hand off party hero stats, equipment, abilities, and consumables into `src/engine/*` and reconcile return/defeat envelopes on exit.
- **Temporary Legacy Offline Boundary:** `src/wargame/engine/simHost.js` and `src/wargame/engine/scheduler.js` remain active **only** under `?authority=local` (and headless rule tests). Any new authoritative increment (`AT-F04.3`–`AT-F04.6`) must move rules into shared pure modules, add server persistence/routes/commands, and wire `RemoteWorkspaceController` + `remoteDisplayBridge.js` rather than expanding local-only state.
