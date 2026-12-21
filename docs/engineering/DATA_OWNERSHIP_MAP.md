# Aethelgard — Data Ownership & Persistence Map (ENG-01D)

> Maps every major domain entity to its owner, source of truth, persistence location, access boundary, and server-migration status.
> Authoritative schema file: `server/db/schema.js` (24 tables, migrations `server/db/migrations/0001..0012`).

## 1. Server-Authoritative Entities (PostgreSQL)

| Entity | Owner / Scope | Source of Truth | PostgreSQL Table(s) & Key Columns | Access Boundary | Mutation Path |
|---|---|---|---|---|---|
| **Global Accounts & Sessions** | System / Account (`account_id`) | PostgreSQL (Better Auth) | `user`, `session`, `account`, `verification`, `account_controls` | Player cookie (`Path=/`) for self; Admin cookie (`Path=/api/admin`) for management | Better Auth `/api/auth/*`, `server/services/adminService.js`, `server/cli/adminBootstrap.js` |
| **Admin Grants & Audit** | System / Operator | PostgreSQL | `admin_grants`, `admin_audit_log` (append-only), `admin_idempotency_receipts` | Admin cookie (`Path=/api/admin`) only; no audit edit/delete routes | `server/services/adminService.js`, `campaignAdminService.js`, `devToolsService.js` |
| **Campaigns & Game Clock** | Campaign (`campaign_id`) | PostgreSQL | `campaigns` (`world_config`, `clock_wall_anchor_ms`, `clock_sim_anchor_ms`, `clock_high_water_wall_ms`, `clock_speed_multiplier`, `clock_paused`, `version`) | Members read via `/api/me/campaigns`; admins pause/resume via `/api/admin/campaigns/:id/{pause,resume}` | `server/services/clock.js`, `campaignAdminService.js`, `server/fixtures/seed.js` |
| **Campaign Players (Memberships)** | Campaign + Account (`campaign_id`, `player_id`) | PostgreSQL | `campaign_players` (`account_id`, `house_name`, `status`, `construction_queue`, `progression`, `tasks`, `last_accrual_sim_ms`, `next_resource_tick_ms`, `has_blocked_queue_head`, `version`) | Strict recipient-only via verified session cookie + `409 ACCOUNT_SESSION_MISMATCH` guard | `server/services/commandExecutor.js`, `economyReconciler.js`, `adminService.js` |
| **Cities** | Player (`campaign_id`, `city_id`, `owner_player_id`) | PostgreSQL | `cities` (`name`, `x`, `y`, `level`, `civic_instance_id`, `stockpile`, `buildings`, `plots`, `population`, `crafting_queue`, `recruitment_queue`, `troop_training_queue`, `troop_groups`, `accounting_log`, `storage_meta`, `economy_carry`, `version`) | Owner player only (`owner_player_id === actor.playerId`); foreign cities return `403`/`404` | `server/services/commandExecutor.js`, `economyReconciler.js`, `schedulerWorker.js`, `devToolsService.js` |
| **City Resources & Caps** | City (`cities.stockpile`) | PostgreSQL | `cities.stockpile`, `cities.storage_meta`, `cities.economy_carry`, `cities.accounting_log` | Owner player only | `server/services/economyReconciler.js`, `commandExecutor.js`, `devToolsService.js` |
| **Accelerator Inventory & Entitlements** | Player (`campaign_id`, `player_id`) | PostgreSQL | `player_inventory_stacks` (`item_key`, `category`, `duration_sec`, `quantity`), `player_entitlements` (`entitlement_key`, `config_version`) | Owner player read via `GET .../inventory`; admin grant via `POST .../accelerators/grant` | `server/services/commandExecutor.js` (`CMD_USE_ACCELERATOR`), `devToolsService.js` |
| **Research & Academy RP** | Player (`campaign_players.progression`) | PostgreSQL | `campaign_players.progression` JSONB (`rp`, `lastAccrualAtMs`, `researchQueue`, `completedTechs`, `studyCooldowns`) | Owner player via `GET .../progression` | `server/services/economyReconciler.js`, `commandExecutor.js`, `schedulerWorker.js`, `devToolsService.js` |
| **City Troops (Garrison)** | City (`cities.troop_groups`) | PostgreSQL | `cities.troop_groups` JSONB, `cities.troop_training_queue` JSONB | Owner player only; reserved upgrade source troops locked inside batch | `server/services/commandExecutor.js`, `schedulerWorker.js`, `devToolsService.js` |
| **Player Construction Queue** | Player (`campaign_players.construction_queue`) | PostgreSQL | `campaign_players.construction_queue` JSONB + `has_blocked_construction_head` / `has_blocked_queue_head` | Owner player only; spans all owned cities sequentially | `server/services/commandExecutor.js`, `schedulerWorker.js` |
| **City Crafting Queue** | City (`cities.crafting_queue`) | PostgreSQL | `cities.crafting_queue` JSONB | Owner player only | `server/services/commandExecutor.js`, `schedulerWorker.js` |
| **Scheduled Jobs** | Campaign / Player / City (`job_id`) | PostgreSQL | `scheduled_jobs` (`job_type`, `queue_item_id`, `due_sim_time_ms`, `seq`, `status`, `payload`, `completed_at_sim_ms`) | Internal scheduler; read-only admin view via `GET /api/admin/campaigns/:id/jobs` | `server/services/hydration.js`, `schedulerWorker.js` |
| **Command Receipts & Player Events** | Campaign + Player | PostgreSQL | `command_receipts` (idempotency + payload SHA-256), `player_events` (`event_seq`, `topic`, `sim_time_ms`, `payload`) | Recipient-only via `GET .../events?afterSeq=` | `server/services/commandExecutor.js`, `schedulerWorker.js` |
| **Shared Campaign World & Locations** | Campaign (`campaign_id`) | PostgreSQL | `campaign_worlds` (`terrain_grid`, `world_gen_version`), `world_locations` (`world_consumable` / `player_consumable` / `persistent_shared`), `player_location_grants`, `world_threats` | Filtered strictly by player visibility & ownership (`player_consumable` strictly `owner_player_id`) | `server/services/worldService.js`, `overworldMovementService.js` |
| **World Units (Settlers & Field Armies), Recruitment & Footprints** | Player (`campaign_id`, `owner_player_id`) | PostgreSQL | `world_units` (`origin_city_id` = `homeCityId`, `march_plan`, `establishment_plan`, `display_number`, `stay_deployed`, `troop_groups`, `objective`, `reintegrated`), `cities.recruitment_queue`, `world_footprint_claims`, `world_footprint_tiles` (PK `(campaign_id, x, y)`) | Owner sees full unit/plan/troops/queue; rivals see public exterior & active claims strictly under current vision | `server/services/overworldMovementService.js`, `server/services/expansionService.js`, `server/services/armyService.js`, `devToolsService.js` |
| **Per-Player Fog & Last-Known State** | Player (`campaign_id`, `player_id`) | PostgreSQL | `player_world_visibility` (`explored_bitmap` BYTEA, `last_known_cities`, `last_known_locations`, `last_known_threats`, `version`) | Strictly player-scoped; foreign updates outside current vision never leaked | `server/services/worldService.js`, `overworldMovementService.js` |

## 2. Legacy Local-Only Entities (NOT Yet Migrated to Server)

> Persisted **only** in browser `localStorage` (`aethelgard_wargame_campaign_v1` for Wargame `?authority=local`, `aethelgard_save_v6` for Standalone Roguelike `index.html`). In authoritative server mode, these entities have **no** server persistence and their mutating controls are disabled.

| Entity | Owner (Local) | Local State Location | Target Migration |
|---|---|---|---|
| **Hostile Military Target Combat & Battle History** | Player / World | `world.overworld.militaryTargets`, `world.battleHistory` *(Field Army deployment/patrol/return migrated in `AT-F04.4A`)* | **`AT-F04.4B`** |
| **Heroes & Hero Roster** | Player | `world.heroes`, `world.heroRecruitmentQueue` | **`AT-F04.5`** |
| **Parties & Overworld Party Deployment** | Player | `world.parties` | **`AT-F04.5`** |
| **Hero Equipment, City Vault Storage, Blacksmith & Apothecary** | Hero / City | `hero.equipment`, `hero.carriedBag`, `city.storage`, `city.provisions` | **`AT-F04.5`** |
| **Merchant Market & Guided Tasks** | City / Player | `city.merchant`, `world.tasks` (`campaign_players.tasks` column exists as placeholder JSONB) | **`AT-F04.5`** |
| **Hero Training Queue, Practice Hall & Field XP** | Player / Hero | `world.progression.trainingQueue`, `hero.abilities`, `hero.training` | **`AT-F04.6`** |
| **Integrated Dungeon State & Return Envelopes** | Active Party | `sessionStorage` bridge + `src/engine/state.js` (`gameState`) | **`AT-F04.6`** |
| **Standalone Roguelike Save** | Local Browser User | `localStorage` (`aethelgard_save_v6`) | Retained Local |

## 3. Data Boundary Rules

1. **No cross-authority leakage:** Authoritative mode (`wargame.html`) never reads or writes `localStorage` campaign saves as gameplay authority.
2. **Scoped hydration only:** `server/services/hydration.js` loads only the acting player's `campaign_players` row, owned `cities`, `player_inventory_stacks`, `player_entitlements`, and pending `scheduled_jobs` — never other players' private state.
3. **Immutable migrations:** Existing SQL files `0001`–`0012` in `server/db/migrations/` are immutable once applied; all future entity migrations (`AT-F04.4B`+) must be additive (`0013+`) and mirrored in `server/db/schema.js`.
