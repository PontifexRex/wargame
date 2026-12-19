# Aethelgard — Engineering Status & Roadmap Tracker (ENG-01F)

> Compact engineering snapshot. **Not** an alternative source of game design truth — authoritative design lives in `Game Design/` (owner-maintained).

## 1. Current Accepted Baseline

- **Git Commit (`origin/main`):** `1540156a5f426fd83febc4913dc33686f0b27136`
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
- **Current Verification Baseline:** `verify:fast` 146/146, `verify:parity` 146/146, `test:overworld` 5/5, `test:server` 12/12, `test:admin` 15/15, `test:economy` 6/6, `test:progression` 9/9, `test:devtools` 2/2, `test:adm` 9/9, prod-preview Playwright 24/24, `index:engineering:check` OK.

## 2. Active Authoritative Migration Roadmap (Not Started)

| Sequence | Increment | Scope |
|---|---|---|
| 1 | **`AT-F04.3B`** | Authoritative Settler Recruitment, Multi-City Expansion & Concurrent City Founding |
| 2 | **`AT-F04.4`** | Authoritative Field Armies, Hostile/Military Targets & Overworld Combat |
| 3 | **`AT-F04.5`** | Authoritative Heroes, Parties, Equipment, Vault, Blacksmith, Apothecary, Merchant & Guided Tasks |
| 4 | **`AT-F04.6`** | Authoritative Hero Training, Practice Hall & Integrated Dungeon Delving |
| 5 | **Offline Retirement Gate** | Separately authorized retirement of `?authority=local` legacy offline Wargame mode (retaining standalone `index.html`) |
| 6 | **`AT-F04.2C`** | 100-player scale & multi-day catch-up performance optimization |
| 7 | **`ADM-02`** | Comprehensive Developer Console overhaul (deferred until after authoritative gameplay migration) |

## 3. Known Technical Debt (Carried Forward)

- **`ADM-TD-01`..`ADM-TD-03`:** Admin console technical debt carried from `ADM-01B`/`ADM-01C` (including admin list pagination and diagnostics query bounds).
- **Clock High-Water Window:** `clock_high_water_wall_ms` monotonicity window refinement for multi-node/clock-skew resilience (deferred to `AT-F04.2C` / production hardening).
- **Large Vite Chunk Warning:** `dist-web/assets/wargame-*.js` exceeds 500 kB minified; code-splitting deferred until post-migration optimization.
- **Legacy `index.html` Line 49 Mojibake Warning:** Pre-existing control-character parse5 warning in standalone `index.html` button label during `vite build`.
- **Carried to `AT-F04.3B` (Minor Low Items from `AT-F04.3A` Review):**
  - Composite FK `(campaign_id, owner_player_id)` on `world_locations` for `player_consumable` cascade on player deletion.
  - Transaction-scoped `pg_advisory_xact_lock` in `_runAuditedDevTx` (`server/services/devToolsService.js`) for concurrent identical idempotency-key replays.
  - Post-initialization city footprint claim registration when new cities are founded in `AT-F04.3B` (and partial unique indexes on `world_footprint_claims` for active city/establishment claims).
  - Visual disabling/labeling of the header `1x / 2x / 5x / ⏸` speed controls in Online Authoritative Mode (deferred to post-migration UI/UX pass).

## 4. Explicitly Deferred Functionality

- **UI/UX Usability Polish (deferred to post-migration UI/UX pass):**
  - Standardized `dd:hh:mm:ss` remaining activity duration presentation.
  - Double-clicking an owned city on the world map to enter its city view.
  - Minor admin console & developer console usability enhancements noted during owner playtesting.
- **Unimplemented Design Domains:** Caravans, Dynamic Quests, NPCs/Diplomacy, Random Narrative World Events, and `CMD_HARVEST_NODE` (stub).
- **Public Account Self-Registration & Campaign Creation UI:** Accounts and playtest campaigns remain admin/CLI-provisioned for now.

## 5. Outstanding Architecture Decisions

- **Overworld State Partitioning (`AT-F04.3` Gate 1):** Schema and lock granularity for shared overworld tiles, per-player fog-of-war bitmaps, and concurrent unit/settler marching without global campaign lock contention.
- **Combat & Dungeon Authority Model (`AT-F04.4` / `AT-F04.6` Gate 1):** Tick vs. event-driven resolution for overworld army combat and turn-by-turn server validation for integrated dungeon delves.

## 6. Relevant Documentation References

- Operations, Environment Manager, Backups & Recovery: [../administration_guide.md](../administration_guide.md) (v0.8)
- Architecture Decision Records: [../adr/README.md](../adr/README.md) (`ADR-0001`–`ADR-0015`)
- Engineering Context & Maps: [ENGINEERING_CONTEXT.md](ENGINEERING_CONTEXT.md), [FEATURE_MAP.md](FEATURE_MAP.md), [ARCHITECTURE_MAP.md](ARCHITECTURE_MAP.md), [DATA_OWNERSHIP_MAP.md](DATA_OWNERSHIP_MAP.md), [COMMAND_REGISTRY.md](COMMAND_REGISTRY.md), [TEST_MAP.md](TEST_MAP.md)
- Machine-Generated Technical Index: [index/GENERATED_INDEX_SUMMARY.md](index/GENERATED_INDEX_SUMMARY.md), [index/repo-index.json](index/repo-index.json)
