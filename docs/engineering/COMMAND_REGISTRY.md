# Aethelgard — Command Registry (ENG-01E)

> Searchable summary of all **121** application commands across 3 domains (**76** Strategy, **20** Dungeon, **25** Privileged Local), plus the **6** server-side admin/dev action endpoints.
> **Auto-extracted line numbers & exact allowlists:** [index/repo-index.json](index/repo-index.json) (`commands` section) and [index/GENERATED_INDEX_SUMMARY.md](index/GENERATED_INDEX_SUMMARY.md). Regenerate with `npm.cmd run index:engineering`.

## 1. Server-Authoritative Strategy Commands (33 of 76)

Defined in `src/wargame/constants.js` (`COMMAND_TYPES`), allowlisted in `src/core/commandContract.js` (`REMOTE_HTTP_AUTHORITATIVE_COMMANDS`), dispatched via `POST /api/campaigns/:campaignId/commands` → `server/services/commandExecutor.js` → `src/wargame/engine/commandBus.js` or `server/services/overworldMovementService.js`.

**Common Authorization:** Verified Player session cookie (`better-auth.session_token`), active `account_controls` & `campaign_players` membership, valid `Origin`/CSRF, `X-Aethelgard-Expected-Account`/`Player` match, and owned `cityId` check (when city-scoped).

| Command ID | Domain | Handler | Persistence Affected | Primary Tests |
|---|---|---|---|---|
| `CMD_QUEUE_BUILDING` | Construction | `commandExecutor.js` → `commandBus.js` / `queues.js` | `campaign_players.construction_queue`, `cities.stockpile`, `scheduled_jobs` | `test:server`, `test:economy`, `remote-economy-acc.spec.js` |
| `CMD_CANCEL_BUILDING` | Construction | `commandExecutor.js` → `commandBus.js` / `queues.js` | `campaign_players.construction_queue`, `cities.stockpile`, `scheduled_jobs` | `test:server`, `test:economy` |
| `CMD_REORDER_BUILDING_QUEUE` | Construction | `commandExecutor.js` → `commandBus.js` / `queues.js` | `campaign_players.construction_queue`, `scheduled_jobs` | `test:server`, `multi-city-foundation.spec.js` |
| `CMD_MOVE_BUILDING` | Construction | `commandExecutor.js` → `commandBus.js` / `queues.js` | `cities.buildings`, `cities.plots`, `scheduled_jobs` | `test:economy` (#2) |
| `CMD_DEMOLISH_BUILDING` | Construction | `commandExecutor.js` → `commandBus.js` / `queues.js` | `cities.buildings`, `cities.plots`, `cities.stockpile`, `scheduled_jobs` | `test:economy` (#2), `multi-city-economic-rules.spec.js` |
| `CMD_CONFIRM_DEMOLISH_COMPLETION` | Construction | `commandExecutor.js` → `commandBus.js` / `queues.js` | `cities.buildings`, `cities.plots`, `cities.stockpile` | `test:economy` (#2), `multi-city-economic-rules.spec.js` |
| `CMD_USE_ACCELERATOR` | Accelerators (`ACC-01`) | `commandExecutor.js` → `commandBus.js` / `queues.js` | `player_inventory_stacks`, `scheduled_jobs`, target queue (`construction`/`research`/`military`) | `test:economy` (#5–6), `test:progression` (#5), `remote-economy-acc.spec.js` |
| `CMD_ACADEMY_STUDY_SESSION` | Research (`PROG-01`) | `commandExecutor.js` → `commandBus.js` | `campaign_players.progression`, `cities.stockpile` | `test:progression` (#1), `remote-progression-military.spec.js` |
| `CMD_START_RESEARCH` | Research (`PROG-01`) | `commandExecutor.js` → `commandBus.js` / `queueService.js` | `campaign_players.progression`, `cities.stockpile`, `scheduled_jobs` | `test:progression` (#1), `remote-progression-military.spec.js` |
| `CMD_PAUSE_RESEARCH` | Research (`PROG-01`) | `commandExecutor.js` → `commandBus.js` / `queueService.js` | `campaign_players.progression`, `scheduled_jobs` | `test:progression` (#1) |
| `CMD_RESUME_RESEARCH` | Research (`PROG-01`) | `commandExecutor.js` → `commandBus.js` / `queueService.js` | `campaign_players.progression`, `scheduled_jobs` | `test:progression` (#1) |
| `CMD_CANCEL_RESEARCH` | Research (`PROG-01`) | `commandExecutor.js` → `commandBus.js` / `queueService.js` | `campaign_players.progression`, `cities.stockpile`, `scheduled_jobs` | `test:progression` (#1) |
| `CMD_REORDER_RESEARCH_QUEUE` | Research (`PROG-01`) | `commandExecutor.js` → `commandBus.js` / `queueService.js` | `campaign_players.progression`, `scheduled_jobs` | `test:progression` (#1), `remote-progression-military.spec.js` |
| `CMD_QUEUE_CRAFTING` | Crafting (`CRAFT-01`) | `commandExecutor.js` → `commandBus.js` / `queues.js` | `cities.crafting_queue`, `cities.stockpile`, `scheduled_jobs` | `test:progression` (#2), `remote-progression-military.spec.js` |
| `CMD_CANCEL_CRAFTING` | Crafting (`CRAFT-01`) | `commandExecutor.js` → `commandBus.js` / `queues.js` | `cities.crafting_queue`, `cities.stockpile`, `scheduled_jobs` | `test:progression` (#2) |
| `CMD_REORDER_CRAFTING_QUEUE` | Crafting (`CRAFT-01`) | `commandExecutor.js` → `commandBus.js` / `queues.js` | `cities.crafting_queue`, `scheduled_jobs` | `test:progression` (#2) |
| `CMD_TRAIN_TROOPS` | Military (`MIL-01`) | `commandExecutor.js` → `commandBus.js` / `queues.js` | `cities.troop_training_queue`, `cities.stockpile`, `scheduled_jobs` | `test:progression` (#3–5), `remote-progression-military.spec.js` |
| `CMD_CANCEL_TROOP_TRAINING` | Military (`MIL-01`) | `commandExecutor.js` → `commandBus.js` / `queues.js` | `cities.troop_training_queue`, `cities.stockpile` (D-01 prorated), `scheduled_jobs` | `test:progression` (#3, #7) |
| `CMD_UPGRADE_TROOPS` | Military (`MIL-01`) | `commandExecutor.js` → `commandBus.js` / `queues.js` | `cities.troop_training_queue`, `cities.troop_groups` (reserve source), `cities.stockpile`, `scheduled_jobs` | `test:progression` (#3–4) |
| `CMD_CANCEL_TROOP_UPGRADE` | Military (`MIL-01`) | `commandExecutor.js` → `commandBus.js` / `queues.js` | `cities.troop_training_queue`, `cities.troop_groups` (100% restore), `cities.stockpile` (D-01 prorated), `scheduled_jobs` | `test:progression` (#3–4, #7) |
| `CMD_DISBAND_TROOPS` | Military (`MIL-01`) | `commandExecutor.js` → `commandBus.js` | `cities.troop_groups` | `test:progression` (#3), `remote-progression-military.spec.js` |
| `CMD_ORDER_UNIT_MARCH` | Overworld (`OVW-01`, Settlers) | `commandExecutor.js` → `overworldMovementService.js` | `world_units`, `scheduled_jobs` (`UNIT_MARCH_STEP`), `player_world_visibility`, `world_locations` | `test:overworld`, `remote-overworld-expansion.spec.js` |
| `CMD_STEP_UNIT_ADJACENT` | Overworld (`OVW-01`, Settlers) | `commandExecutor.js` → `overworldMovementService.js` | `world_units`, `scheduled_jobs` (`UNIT_MARCH_STEP`), `player_world_visibility` | `test:overworld`, `remote-overworld-expansion.spec.js` |
| `CMD_CANCEL_UNIT_MARCH` | Overworld (`OVW-01`, Settlers) | `commandExecutor.js` → `overworldMovementService.js` | `world_units`, `scheduled_jobs` | `test:overworld`, `remote-overworld-expansion.spec.js` |
| `CMD_RECRUIT_SETTLER` | Expansion (`OVW-01`, Settlers) | `commandExecutor.js` → `expansionService.js` / `expansionRules.js` | `cities.recruitment_queue`, `cities.stockpile`, `cities.population`, `scheduled_jobs` (`SETTLER_RECRUIT_COMPLETE`) | `test:expansion`, `remote-overworld-expansion.spec.js` |
| `CMD_CANCEL_RECRUITMENT` | Expansion (`OVW-01`, Settlers) | `commandExecutor.js` → `expansionService.js` | `cities.recruitment_queue`, `cities.stockpile` (prorated, 0 pop refund), `scheduled_jobs` | `test:expansion`, `remote-overworld-expansion.spec.js` |
| `CMD_FOUND_CITY` | Expansion (`OVW-01`, Founding) | `commandExecutor.js` → `expansionService.js` / `expansionRules.js` | `cities`, `world_units`, `world_footprint_claims`, `world_footprint_tiles`, `scheduled_jobs` (`CITY_ESTABLISHMENT_COMPLETE`), `player_entitlements`, `player_world_visibility` | `test:expansion`, `remote-overworld-expansion.spec.js` |
| `CMD_CANCEL_CITY_ESTABLISHMENT` | Expansion (`OVW-01`, Founding) | `commandExecutor.js` → `expansionService.js` | `world_units`, `world_footprint_claims`, `world_footprint_tiles`, `scheduled_jobs` | `test:expansion`, `remote-overworld-expansion.spec.js` |
| `CMD_RESPAWN_SETTLER` | Expansion (`OVW-01`, Recovery) | `commandExecutor.js` → `expansionService.js` | `world_units`, `player_world_visibility` | `test:expansion` |
| `CMD_DEPLOY_ARMY` | Field Armies (`ARMY-01`, Hex/Patrol) | `commandExecutor.js` → `armyService.js` | `cities.troop_groups`, `world_units`, `scheduled_jobs` (`UNIT_MARCH_STEP`), `player_world_visibility` | `test:armies`, `remote-field-armies.spec.js` |
| `CMD_REDIRECT_ARMY` | Field Armies (`ARMY-01`, Hex/Home) | `commandExecutor.js` → `armyService.js` | `world_units`, `scheduled_jobs` (`UNIT_MARCH_STEP` / `ARMY_OBJECTIVE_COMPLETE`) | `test:armies`, `remote-field-armies.spec.js` |
| `CMD_RETURN_ARMY_HOME` | Field Armies (`ARMY-01`, Return/Reintegrate) | `commandExecutor.js` → `armyService.js` | `world_units`, `cities.troop_groups`, `scheduled_jobs` | `test:armies`, `remote-field-armies.spec.js` |
| `CMD_SET_ARMY_RETURN_POLICY` | Field Armies (`ARMY-01`, Policy) | `commandExecutor.js` → `armyService.js` | `world_units.stay_deployed` | `test:armies`, `remote-field-armies.spec.js` |

## 2. Legacy Local-Only Strategy Commands (43 of 76)

Handled exclusively in `src/wargame/engine/commandBus.js` via `src/core/appCommandRouter.js` (`?authority=local`). Rejected (`403` / `COMMAND_NOT_ALLOWED_REMOTE`) if sent to the HTTP server. Exact line locations are indexed in `docs/engineering/index/repo-index.json`.

| Target Increment | Command Group | Commands |
|---|---|---|
| **Local Client / View Controls** | Local View & Sim Controls | `CMD_START_NEW_CAMPAIGN`, `CMD_SELECT_CITY`, `CMD_SELECT_CITY_PLOT`, `CMD_SET_CITY_VIEW`, `CMD_SWITCH_VIEW`, `CMD_SET_CLOCK_SPEED`, `CMD_TOGGLE_PAUSE`, `CMD_TOGGLE_AUTOSAVE` |
| **`AT-F04.4B`** (Military Target Combat) | Target Engagement *(deferred payload mode)* | `targetId` combat assignments on `CMD_DEPLOY_ARMY` / `CMD_REDIRECT_ARMY` remain rejected (`400 COMBAT_DEFERRED`) until `AT-F04.4B` |
| **`AT-F04.5`** (Heroes, Forge, Market, Vault, Tasks) | Heroes & Parties | `CMD_RECRUIT_HERO`, `CMD_DISMISS_HERO`, `CMD_SET_PARTY_LEADER`, `CMD_FORM_PARTY`, `CMD_DISBAND_PARTY`, `CMD_DEPLOY_PARTY`, `CMD_RECALL_PARTY`, `CMD_USE_STRATEGIC_ABILITY` |
| **`AT-F04.5`** | Equipment, Vault, Forge, Apothecary, Market, Tasks | `CMD_EQUIP_HERO_ITEM`, `CMD_UNEQUIP_HERO_ITEM`, `CMD_AUTO_EQUIP_HERO`, `CMD_DEPOSIT_TO_CITY_STORAGE`, `CMD_WITHDRAW_FROM_CITY_STORAGE`, `CMD_DUMP_HERO_BAG_TO_CITY`, `CMD_SMELT_INGOTS` (legacy alias), `CMD_FORGE_EQUIPMENT`, `CMD_TEMPER_EQUIPMENT`, `CMD_PUNCH_SOCKET`, `CMD_SOCKET_CITY_GEM`, `CMD_UNSOCKET_CITY_GEM`, `CMD_BREW_PROVISION`, `CMD_TRANSFER_CITY_PROVISION`, `CMD_MARKET_TRADE`, `CMD_MARKET_BUY_EQUIPMENT`, `CMD_MARKET_LIQUIDATE_ITEM`, `CMD_TOGGLE_ITEM_LOCK`, `CMD_CLAIM_TASK` |
| **`AT-F04.6`** (Training & Dungeon) | Hero Training & Dungeon Bridge | `CMD_START_HERO_TRAINING`, `CMD_PAUSE_HERO_TRAINING`, `CMD_RESUME_HERO_TRAINING`, `CMD_CANCEL_HERO_TRAINING`, `CMD_REORDER_TRAINING_QUEUE`, `CMD_ENTER_PRACTICE_HALL`, `CMD_ENTER_DUNGEON`, `CMD_RESOLVE_DUNGEON_RETURN` |
| Unimplemented Stub | Node Harvest | `CMD_HARVEST_NODE` (no handler in `commandBus.js`) |

## 3. Tactical Dungeon Commands (`DUNGEON_COMMAND_TYPES` — 20 Commands)

Defined in `src/core/commandContract.js`, routed in `src/core/appCommandRouter.js` → `src/engine/{combat,actions,equipment,consumables}.js`. **Authority:** Legacy Local Only (`AT-F04.6` migration target). Covered by `verify:fast` (#77, #83–85), `dungeon-roundtrip.spec.js`, `quick-slots-and-use-item.spec.js`.

- Movement & Exploration: `DNG_MOVE`, `DNG_WAIT`, `DNG_RUN_CORRIDOR`, `DNG_USE_STAIRS`, `DNG_USE_RECALL`, `DNG_SURFACE_EXIT`
- Combat & Abilities: `DNG_USE_ABILITY`, `DNG_RANGED_ATTACK`, `DNG_USE_PRACTICE_TRIAL_ABILITY`, `DNG_SPEND_STAT`
- Equipment & Quick Slots: `DNG_EQUIP_ITEM`, `DNG_UNEQUIP_ITEM`, `DNG_AUTO_EQUIP`, `DNG_DROP_ITEM`, `DNG_USE_ITEM`, `DNG_USE_TONIC`, `DNG_USE_QUICK_SLOT`, `DNG_ASSIGN_QUICK_SLOT`, `DNG_CLEAR_QUICK_SLOT`, `DNG_SWAP_QUICK_SLOTS`

## 4. Privileged Developer Commands & Audited Remote Dev Endpoints

- **Local Privileged (`PRIVILEGED_COMMAND_TYPES` — 25 commands):** Defined in `src/core/commandContract.js`, handled in `src/core/privilegedCommands.js`. Requires `role === 'dev_operator'` and `allowPrivilegedCommands === true` (fail-closed in `verify:fast` #76 & `command-boundary.spec.js`). Never executable over player HTTP `/api/campaigns/:id/commands`.
- **Server-Authoritative Local-Dev Endpoints (6 endpoints):** Defined in `server/routes/adminApi.js`, implemented in `server/services/devToolsService.js`. Require isolated Admin cookie (`aethelgard-admin.session_token`), active `admin_grants`, CSRF check, and local-dev environment (fail-closed `403 ENVIRONMENT_FORBIDDEN` in prod/staging), with append-only `admin_audit_log` + idempotency:
  - `POST /api/admin/campaigns/:campaignId/players/:playerId/accelerators/grant`
  - `POST /api/admin/campaigns/:campaignId/dev/resources`
  - `POST /api/admin/campaigns/:campaignId/dev/rp`
  - `POST /api/admin/campaigns/:campaignId/dev/building`
  - `POST /api/admin/campaigns/:campaignId/dev/troops`
  - `POST /api/admin/campaigns/:campaignId/dev/scenario`
  - `POST /api/admin/campaigns/:campaignId/dev/settler` *(local-dev/test only; spawns test settler for `AT-F04.3A` playtesting)*
- **Read-Only Support Inspection Endpoint (Dev & Production):**
  - `GET /api/admin/campaigns/:campaignId/overworld` *(requires independent admin session + `CAMPAIGNS_READ` capability; allowed in both dev and production)*
