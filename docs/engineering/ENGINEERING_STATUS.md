# Aethelgard — Engineering Status & Roadmap Tracker (ENG-01F)

> Compact engineering snapshot. **Not** an alternative source of game design truth — authoritative design lives in `Game Design/` (owner-maintained).

## 1. Current Accepted Baseline

- **Accepted Baseline:** `AT-F04.6A` + `AT-F04.6A.1` (owner-accepted checkpoint, migration `0016`, built on prior accepted checkpoint `b24326f320b401f41164e54b106207069a99a2ff`).
- **Accepted Increments:**
  - `AT-F04.1` — PostgreSQL + Fastify + Better Auth authoritative backend foundation
  - `ADM-01A` / `ADM-01A.1` — Local Environment Manager & Windows Launcher (`Aethelgard-Manager.cmd`)
  - `ADM-01B` / `ADM-01B.2` — Administration Console, username-only admin auth, local-dev relaxed credential policy
  - `ADM-01C` — Campaign pause/resume, job inspection, system diagnostics
  - `AT-F04.2A` / `ACC-01` — Authoritative city economy, construction move/demolish, speedup accelerators & 88-item entitlement
  - `AT-F04.2B` — Authoritative Academy RP/study, research queue, Smeltery crafting queue, `GD09-11` atomic military batches
  - `AT-F04.2D` (D1–D4) — D-01 prorated military cancel refund, D-02 consolidated authority-aware Developer Console, D-03 retirement of `devPortal.js` & `remoteCityMode.js` overlay, normal `#wgCampaignWorkspace` integration
  - `AT-F04.2D.1` — Additive reconciliation migration `0009` (preserving immutable `0007`/`0008`)
  - `AT-F04.2D.2` — Authoritative-first default entry on `/wargame.html`, isolated Player (`Path=/`) & Admin (`Path=/api/admin`) cookie channels, `409 ACCOUNT_SESSION_MISMATCH` guard
  - `ENG-01` — Engineering Knowledge Base, deterministic static repository indexer (`repo-index.json`), and read-only `--staged` pre-commit index freshness gate
  - `AT-F04.3A` + `AT-F04.3A.1` — Shared deterministic Overworld (`0010`), 3-tier per-player fog with persisted `last_known_*` snapshots, D-01 world/personal resource caches & late-entrant seeding, authoritative settler movement (`UNIT_MARCH_STEP`), production-allowed read-only support inspection vs. local-dev settler setup, and remote city plot-selection / zero-title-flash fixes
  - `AT-F04.3B` + `AT-F04.3B.1` — Authoritative settler recruitment (`SETTLER_RECRUIT_COMPLETE`), prorated cancellation with atomic overflow accounting (`accounting_log` + `RESOURCE_ACCOUNTING`, 0 pop refund), starter first-city founding (+ one-time ACC-01), scheduled 1h expansion city founding (`CITY_ESTABLISHMENT_COMPLETE`), atomic `world_footprint_tiles` PK overlap guard, 0-city `CMD_RESPAWN_SETTLER`, migration `0011` reconciling all 3 carried `AT-F04.3A` findings, smooth RAF remote march interpolation with targeted hex-boundary sync, operator session/reauth recovery, remote construction placeholders & upgrade continuity, multi-city commitment parity, and exact `has_blocked_queue_head` cleanup
  - `AT-F04.4A` — Authoritative Field Army round trip (`CMD_DEPLOY_ARMY`, `CMD_REDIRECT_ARMY`, `CMD_RETURN_ARMY_HOME`, `CMD_SET_ARMY_RETURN_POLICY` for hex/patrol/return), additive migration `0012_field_armies.sql`, Barracks capacity conservation across deployed armies, durable `UNIT_MARCH_STEP` + `ARMY_OBJECTIVE_COMPLETE` patrol processing, safe-halt on unavailable home city with idempotent rejected receipts, coalesced multi-unit boundary sync with `workspaceEpoch` isolation & error backoff, and read-only admin overworld army diagnostics
  - `AT-F04.4B` — Authoritative Hostile Military Target Combat (`CMD_DEPLOY_ARMY` / `CMD_REDIRECT_ARMY` target engagement), shared `src/wargame/data/troops.js` deterministic timed-round parity, additive migration `0013_military_target_combat.sql` (scoped `battle_reports`, `world_units.last_combat_result`, `world_threats` clear columns & repeat-safe metadata backfill), D-01 campaign-wide one-time clears, D-02 non-exclusive contention with global chronological scheduler ordering & fog-safe hidden-clear reconciliation, planned-outcome redaction, live per-round map/UI feedback, and local-dev `Spawn Test Target (Dev)` affordance
  - `AT-F04.5A` + `AT-F04.5A.1` — Authoritative Heroes, Field Parties, Equipment, 4 Quick Slots, City Vault (`computeCityStorageSlotCapacity` with plot bonus slots), Blacksmith/Lapidary, Apothecary & Explicit Resupply (`to_hero`/`to_city` validation), Merchant buy/sell/lock, additive migration `0014_heroes_equipment_services.sql` (`player_heroes`, `player_parties`, `roster_meta`, `player_stats`, `vault_storage`/`provisions`/`gems`, `hero_party` unit state), D-01 single physical location & party reassignment, D-02 wandering hostile skirmishes & origin/nearest-city/0-city stranded retreat fallback, leader equipment `maxHp` sync without free healing, canonical hero/threat lock ordering, safe Hero dismissal, and live Online Mode UI fixes (live queue countdowns, Hero Sheet ability filters, City grid toggle & Exit to City, upgrade prerequisites, expanded Dev Console Quick Setup)
  - `AT-F04.5B` — Authoritative Guided Tasks (`CMD_CLAIM_TASK_REWARD`, `server/services/taskService.js`) and Overworld Strategic Abilities (`CMD_USE_STRATEGIC_ABILITY`, `server/services/strategicAbilityService.js`), additive migration `0015_tasks_strategic_abilities.sql` (`world_units.forced_pace_until_sim_time_ms` / `forced_pace_speed_bonus` / `camouflaged_until_sim_time_ms`, `player_world_visibility.foraged_hexes`), `player_stats` durable persistence in `persistUnitOfWorkChanges`, D-03 explicit multi-city reward routing & pre-city `realm_stockpile` fallback with Tasks 11–12 explicitly deferred until `AT-F04.6`, D-04 per-player fog-safe Reconnaissance, server-sim-time Forced Pace & Camouflage, per-player per-hex Forage crediting owned `origin_city_id` with overflow accounting & capacity-aware feedback, authorized Tracking clues, exact `targetItemUid` Appraise, training-gated denial (`autoCompleteQualification: false`), and replay-safe field activity evidence persistence
  - `AT-F04.6A` + `AT-F04.6A.1` — Authoritative Hero Training Queue (`CMD_START_HERO_TRAINING`, `CMD_CANCEL_HERO_TRAINING`, `CMD_REMOVE_QUEUED_HERO_TRAINING`, `CMD_REORDER_HERO_TRAINING_QUEUE`), Lore, Durable Field Activity Qualification (`server/services/fieldActivityService.js`, `hero_field_activity_receipts`), and Server-Validated Guild Practice Hall (`CMD_ENTER_PRACTICE_HALL`, `CMD_RESET_PRACTICE_HALL`, `CMD_EXIT_PRACTICE_HALL`, `GET /api/campaigns/:id/practice/sessions`, `POST /api/campaigns/:id/practice/sessions/:sessionId/actions`, `server/services/practiceSessionService.js`), additive migration `0016_hero_training_practice.sql` (`dungeon_sessions` with revised D-02 per-hero / per-party / per-player-dungeon partial unique indexes and zero player-wide session cap, `dungeon_action_receipts`, `hero_field_activity_receipts`), D-04 `ACC-01` exclusion for hero training, explicit positive integer `expectedVersion` enforcement across Practice Hall actions, reset, and exit with ownership-first & idempotent replay before stale-version rejection, live playtest fixes (Overworld owned-city march-in & `March Home`, hidden garrisoned `hero_party` map tokens, Dev Console Warrior/Adventurer RP grants, Online Practice Hall canvas rendering & keyboard controls), and visible-control E2E coverage (`tests/e2e/remote-training-practice.spec.js`)
- **Current Verification Baseline:** `verify:fast` 146/146, `verify:parity` 146/146, `verify:migration` PASS (fresh + pre-`0016` dev backup/restore/upgrade + repeat-safe, backup `G:\aethelgard-pg\backups\aethelgard_dev_pre_0016.sql`), `test:training` 6/6, `test:tasks` 7/7, `test:heroes` 10/10, `test:armies` 10/10, `test:overworld` 5/5, `test:expansion` 7/7, `test:server` 12/12, `test:admin` 15/15, `test:economy` 6/6, `test:progression` 9/9, `test:devtools` 3/3, `test:adm` 9/9 (`verify:backend` 12/12 suites, 99/99 checks), prod-preview Playwright 33/33 (`--retries=0`), `index:engineering:check` OK.

## 2. Active Authoritative Migration Roadmap (Not Started)

| Sequence | Increment | Scope |
|---|---|---|
| 1 | **`AT-F04.6B`** *(Not Started — separate handoff required)* | Authoritative Integrated Dungeon Delving, Server Turn Engine, Return/Banking & Tasks 11–12 |
| 2 | **Offline Retirement Gate** | Separately authorized retirement of `?authority=local` legacy offline Wargame mode (retaining standalone `index.html`) |
| 3 | **`AT-F04.2C`** | 100-player scale & multi-day catch-up performance optimization |
| 4 | **`ADM-02`** | Comprehensive Developer Console overhaul (deferred until after authoritative gameplay migration) |

### Owner-Approved Design Decisions Recorded for `AT-F04.6A` / `AT-F04.6B`

- **`AT-F04.6` D-01 (Dungeon Floor Persistence):** Persist dungeon floors by `(campaign_id, player_id, dungeon_id)`. Overworld military access gates (`world_threats.metadata.blocksAccess`) remain shared campaign-wide.
- **`AT-F04.6` D-02 Revised (Concurrent Expeditions & Participant Scoping):** Allow concurrent expeditions in different dungeons. Limit active expeditions to one per `(campaign_id, player_id, dungeon_id)` across all floors. Different players may enter the same dungeon independently. No overall player session cap. Each hero and party can participate in only one active expedition/trial at a time (`idx_dungeon_sessions_active_hero`, `idx_dungeon_sessions_active_party`, `idx_dungeon_sessions_active_player_dungeon`). Block simultaneous training or practice for deployed/active heroes; other eligible heroes can train or practice independently. Switching views, disconnecting, or restarting preserves each active session at its last committed turn/version while campaign time continues; release occupancy only on committed exit/extraction/defeat.
- **`AT-F04.6` D-03 (Stairs & Recall Extraction):** Stairs extraction and Recall Scrolls surface the party `idle` at the dungeon entrance with cargo intact. Newly acquired dungeon loot remains unsecured (`isSecured: false`) until physical banking at an owned city.
- **`AT-F04.6` D-04 (Hero Training Accelerators):** Hero training remains excluded from `ACC-01`, including universal accelerators.
- **`AT-F04.6A` Recovery Model (Active Courses & Practice Sessions):** Active formal training courses persist in `campaign_players.progression` with durable `HERO_TRAINING_COMPLETE` jobs in `scheduled_jobs` and `activityLock` on `player_heroes.hero_data`; server restarts and zero-client catch-up reconcile completion/promotion through one path (`advanceSimClockProgression` + `persistUnitOfWorkChanges`). Active Practice Hall trials persist in `dungeon_sessions` (`session_kind = 'practice_hall'`, `status = 'active'`) with `dungeon_action_receipts` (duplicate `idempotencyKey` checked before `expectedVersion`); browser reload/server restart recovers all active sessions via `GET /api/campaigns/:id/practice/sessions` and visible Resume Practice Hall UI without lingering locks on exit.

### Owner-Approved Design Decisions Recorded for Later `AT-F04.5B` Planning (Do Not Implement Until Authorized)

- **`AT-F04.5` D-03 (Guided Tasks):** Initialize demonstrably satisfied tasks as completed and claimable once; preserve prior claims; do not infer unrecorded historical actions; keep dungeon-dependent tasks incomplete until `AT-F04.6`. (`campaign_players.player_stats` in `0014` already preserves `heroesRecruited`, `skirmishesWon`, `totalUnitSteps`, `expeditionsBanked`, and `troopsTrained` evidence.)
- **`AT-F04.5` D-04 (Strategic Abilities):** Track forage depletion per player per campaign and credit the party's originating city with no silent fallback; keep reconnaissance player-specific, forced pace expiry server-authoritative, and camouflage consistent with existing rules; preserve activity evidence for field experience qualification in `AT-F04.6`.

## 3. Known Technical Debt (Carried Forward)

- **`MIG-TD-01` (Hardened pre-`AT-F04.4B`):** `server/db/migrate.js` (`runMigrations`) fails closed on invalid/unrecognized option shapes (including raw `pg.Pool`), requires exactly one mutually exclusive target mode (`{ useTestDb: true }`, `{ allowDevDb: true, expectedDatabase: 'aethelgard_dev' }` via configured dev path only, or `{ migrationUrl, expectedDatabase }` restricted to approved isolated targets), rejects bare/duplicate/conflicting/unknown CLI args (use `server:migrate:dev` or `server:migrate:test`; bare `server:migrate` fails without connecting), redacts credentials from errors, and verifies `SELECT current_database()` + instance port on the same write connection before DDL/grants; verified by `server/test/migrationGuardrails.test.mjs` and collision-safe `scripts/verify-migration.mjs` (`npm.cmd run verify:migration`, covering fresh install, current-schema restore, earlier-schema upgrade, and idempotent rerun). Historical note retained: `aethelgard_dev_post_0012_snapshot.sql` is a post-`0012` snapshot and `aethelgard_dev_pre_0011.sql` is the prior pre-`0012` recovery point; before any `0013` dev application require a fresh pre-change backup, verified isolated restore, and upgrade rehearsal.
- **`ADM-TD-01`..`ADM-TD-03`:** Admin console technical debt carried from `ADM-01B`/`ADM-01C` (including admin list pagination and diagnostics query bounds).
- **Clock High-Water Window:** `clock_high_water_wall_ms` monotonicity window refinement for multi-node/clock-skew resilience (deferred to `AT-F04.2C` / production hardening).
- **Large Vite Chunk Warning:** `dist-web/assets/wargame-*.js` exceeds 500 kB minified; code-splitting deferred until post-migration optimization.
- **Legacy `index.html` Line 49 Mojibake Warning:** Pre-existing control-character parse5 warning in standalone `index.html` button label during `vite build`.
- **Reconciled in `AT-F04.3B`:** Composite FK `fk_world_locations_owner_player` on `world_locations`, `pg_advisory_xact_lock` in `_runAuditedDevTx`, and city footprint claim backfill + partial unique indexes (`0011`).
- **Deferred UI/UX Polish:** Visual disabling/labeling of the header `1x / 2x / 5x / ⏸` speed controls in Online Authoritative Mode (deferred to post-migration UI/UX pass).

## 4. Explicitly Deferred Functionality

- **UI/UX Usability Polish (deferred to post-migration UI/UX pass):**
  - Resource storage capacity visibility in city/resource UI (showing current vs. cap headroom / full-storage state directly on resource displays).
  - Standardized `dd:hh:mm:ss` remaining activity duration presentation.
  - Double-clicking an owned city on the world map to enter its city view.
  - Foreign-army Overworld UI differentiation (distinct map marker styling and hover tooltip labeling for foreign vs. owned armies).
  - Minor admin console & developer console usability enhancements noted during owner playtesting.
- **Deferred Combat & World Design Domains:**
  - Latest round-by-round attrition combat formula (continuing rounds until one side is defeated rather than the existing `src/wargame/data/troops.js` power-ratio planned-round formula migrated in `AT-F04.4B` for functional parity) — deferred to a future combat update.
  - Production military target replenishment / respawning (recorded for Game Design per `AT-F04.4B` D-01; current production rule is one permanent clear per target per campaign).
  - Unimplemented design domains: Caravans, Dynamic Quests, NPCs/Diplomacy, Random Narrative World Events, and `CMD_HARVEST_NODE` (stub).
- **Public Account Self-Registration & Campaign Creation UI:** Accounts and playtest campaigns remain admin/CLI-provisioned for now.

## 5. Outstanding Architecture Decisions

- **Combat & Dungeon Authority Model (`AT-F04.4` / `AT-F04.6` Gate 1):** Tick vs. event-driven resolution for overworld army combat and turn-by-turn server validation for integrated dungeon delves.

## 6. Relevant Documentation References

- Operations, Environment Manager, Backups & Recovery: [../administration_guide.md](../administration_guide.md) (v0.8)
- Architecture Decision Records: [../adr/README.md](../adr/README.md) (`ADR-0001`–`ADR-0015`)
- Engineering Context & Maps: [ENGINEERING_CONTEXT.md](ENGINEERING_CONTEXT.md), [FEATURE_MAP.md](FEATURE_MAP.md), [ARCHITECTURE_MAP.md](ARCHITECTURE_MAP.md), [DATA_OWNERSHIP_MAP.md](DATA_OWNERSHIP_MAP.md), [COMMAND_REGISTRY.md](COMMAND_REGISTRY.md), [TEST_MAP.md](TEST_MAP.md)
- Machine-Generated Technical Index: [index/GENERATED_INDEX_SUMMARY.md](index/GENERATED_INDEX_SUMMARY.md), [index/repo-index.json](index/repo-index.json)
