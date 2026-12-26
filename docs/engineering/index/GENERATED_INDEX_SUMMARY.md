# Generated Technical Repository Index Summary

> **Auto-generated — do not edit manually.** Regenerate with `npm.cmd run index:engineering` and verify freshness with `npm.cmd run index:engineering:check`.
> Full structured machine-readable index: [repo-index.json](repo-index.json).

## Inventory Counts

| Category | Count | Source |
|---|---:|---|
| Indexed JS/MJS modules | 190 | `src/`, `server/`, `scripts/`, `tests/` |
| Strategy commands (`COMMAND_TYPES`) | 77 | `src/wargame/constants.js` |
| Server-authoritative HTTP commands | 65 | `REMOTE_HTTP_AUTHORITATIVE_COMMANDS` |
| Dungeon commands (`DUNGEON_COMMAND_TYPES`) | 20 | `src/core/commandContract.js` |
| Privileged local commands (`PRIVILEGED_COMMAND_TYPES`) | 25 | `src/core/commandContract.js` |
| Fastify HTTP routes | 46 | `server/routes/api.js`, `server/routes/adminApi.js` |
| PostgreSQL tables (Drizzle schema) | 30 | `server/db/schema.js` |
| SQL migrations | 16 | `server/db/migrations/*.sql` |
| Registered test/verify npm scripts | 28 | `package.json` |
| Test / runner files | 43 | `tests/`, `server/test/`, `src/**/test/`, `scripts/` |

## Module Distribution by Directory

| Directory Group | Modules |
|---|---:|
| `scripts` | 8 |
| `server` | 2 |
| `server/auth` | 3 |
| `server/cli` | 1 |
| `server/db` | 3 |
| `server/fixtures` | 1 |
| `server/routes` | 2 |
| `server/services` | 17 |
| `server/test` | 13 |
| `src` | 2 |
| `src/admin` | 2 |
| `src/core` | 17 |
| `src/data` | 12 |
| `src/engine` | 14 |
| `src/progression` | 13 |
| `src/test` | 3 |
| `src/ui` | 19 |
| `src/wargame` | 34 |
| `tests/e2e` | 24 |

## Server-Authoritative HTTP Command Allowlist (`REMOTE_HTTP_AUTHORITATIVE_COMMANDS`)

- `CMD_ACADEMY_STUDY_SESSION`
- `CMD_ASSIGN_HERO_QUICK_SLOT`
- `CMD_ASSIGN_HERO_TO_PARTY`
- `CMD_AUTO_EQUIP_HERO`
- `CMD_BREW_PROVISION`
- `CMD_CANCEL_BUILDING`
- `CMD_CANCEL_CITY_ESTABLISHMENT`
- `CMD_CANCEL_CRAFTING`
- `CMD_CANCEL_HERO_TRAINING`
- `CMD_CANCEL_RECRUITMENT`
- `CMD_CANCEL_RESEARCH`
- `CMD_CANCEL_TROOP_TRAINING`
- `CMD_CANCEL_TROOP_UPGRADE`
- `CMD_CANCEL_UNIT_MARCH`
- `CMD_CLAIM_TASK_REWARD`
- `CMD_CLEAR_HERO_QUICK_SLOT`
- `CMD_CONFIRM_DEMOLISH_COMPLETION`
- `CMD_DEMOLISH_BUILDING`
- `CMD_DEPLOY_ARMY`
- `CMD_DEPOSIT_TO_CITY_STORAGE`
- `CMD_DISBAND_TROOPS`
- `CMD_DISMISS_HERO`
- `CMD_DUMP_HERO_BAG_TO_CITY`
- `CMD_ENTER_PRACTICE_HALL`
- `CMD_EQUIP_HERO_ITEM`
- `CMD_EXIT_PRACTICE_HALL`
- `CMD_FORGE_EQUIPMENT`
- `CMD_FOUND_CITY`
- `CMD_MARKET_BUY_EQUIPMENT`
- `CMD_MARKET_LIQUIDATE_ITEM`
- `CMD_MOVE_BUILDING`
- `CMD_ORDER_UNIT_MARCH`
- `CMD_PAUSE_RESEARCH`
- `CMD_PUNCH_SOCKET`
- `CMD_QUEUE_BUILDING`
- `CMD_QUEUE_CRAFTING`
- `CMD_RECRUIT_HERO`
- `CMD_RECRUIT_SETTLER`
- `CMD_REDIRECT_ARMY`
- `CMD_REMOVE_QUEUED_HERO_TRAINING`
- `CMD_REORDER_BUILDING_QUEUE`
- `CMD_REORDER_CRAFTING_QUEUE`
- `CMD_REORDER_HERO_TRAINING_QUEUE`
- `CMD_REORDER_RESEARCH_QUEUE`
- `CMD_RESET_PRACTICE_HALL`
- `CMD_RESPAWN_SETTLER`
- `CMD_RESUME_RESEARCH`
- `CMD_RETURN_ARMY_HOME`
- `CMD_SET_ARMY_RETURN_POLICY`
- `CMD_SET_OVERALL_LEADER`
- `CMD_SOCKET_CITY_GEM`
- `CMD_START_HERO_TRAINING`
- `CMD_START_RESEARCH`
- `CMD_STEP_UNIT_ADJACENT`
- `CMD_SWAP_HERO_QUICK_SLOTS`
- `CMD_TEMPER_EQUIPMENT`
- `CMD_TOGGLE_ITEM_LOCK`
- `CMD_TRAIN_TROOPS`
- `CMD_TRANSFER_CITY_PROVISION`
- `CMD_UNEQUIP_HERO_ITEM`
- `CMD_UNSOCKET_CITY_GEM`
- `CMD_UPGRADE_TROOPS`
- `CMD_USE_ACCELERATOR`
- `CMD_USE_STRATEGIC_ABILITY`
- `CMD_WITHDRAW_FROM_CITY_STORAGE`

## Backend HTTP Routes

| Method | Path | Channel | Source |
|---|---|---|---|
| `GET` | `/api/admin/accounts` | admin | `server/routes/adminApi.js:264` |
| `POST` | `/api/admin/accounts` | admin | `server/routes/adminApi.js:287` |
| `GET` | `/api/admin/accounts/:accountId` | admin | `server/routes/adminApi.js:278` |
| `PATCH` | `/api/admin/accounts/:accountId` | admin | `server/routes/adminApi.js:306` |
| `POST` | `/api/admin/accounts/:accountId/delete` | admin | `server/routes/adminApi.js:408` |
| `POST` | `/api/admin/accounts/:accountId/disable` | admin | `server/routes/adminApi.js:340` |
| `POST` | `/api/admin/accounts/:accountId/reactivate` | admin | `server/routes/adminApi.js:357` |
| `POST` | `/api/admin/accounts/:accountId/reset-password` | admin | `server/routes/adminApi.js:320` |
| `GET` | `/api/admin/accounts/:accountId/sessions` | admin | `server/routes/adminApi.js:372` |
| `POST` | `/api/admin/accounts/:accountId/sessions/:sessionId/revoke` | admin | `server/routes/adminApi.js:380` |
| `POST` | `/api/admin/accounts/:accountId/sessions/revoke-all` | admin | `server/routes/adminApi.js:394` |
| `GET` | `/api/admin/audit` | admin | `server/routes/adminApi.js:473` |
| `POST` | `/api/admin/auth/login` | admin | `server/routes/adminApi.js:100` |
| `POST` | `/api/admin/auth/logout` | admin | `server/routes/adminApi.js:191` |
| `GET` | `/api/admin/campaigns` | admin | `server/routes/adminApi.js:491` |
| `GET` | `/api/admin/campaigns/:campaignId` | admin | `server/routes/adminApi.js:505` |
| `POST` | `/api/admin/campaigns/:campaignId/dev/building` | admin | `server/routes/adminApi.js:664` |
| `POST` | `/api/admin/campaigns/:campaignId/dev/military-target` | admin | `server/routes/adminApi.js:767` |
| `POST` | `/api/admin/campaigns/:campaignId/dev/resources` | admin | `server/routes/adminApi.js:622` |
| `POST` | `/api/admin/campaigns/:campaignId/dev/rp` | admin | `server/routes/adminApi.js:643` |
| `POST` | `/api/admin/campaigns/:campaignId/dev/scenario` | admin | `server/routes/adminApi.js:708` |
| `POST` | `/api/admin/campaigns/:campaignId/dev/settler` | admin | `server/routes/adminApi.js:744` |
| `POST` | `/api/admin/campaigns/:campaignId/dev/troops` | admin | `server/routes/adminApi.js:686` |
| `GET` | `/api/admin/campaigns/:campaignId/jobs` | admin | `server/routes/adminApi.js:570` |
| `GET` | `/api/admin/campaigns/:campaignId/overworld` | admin | `server/routes/adminApi.js:729` |
| `POST` | `/api/admin/campaigns/:campaignId/pause` | admin | `server/routes/adminApi.js:516` |
| `POST` | `/api/admin/campaigns/:campaignId/players/:playerId/accelerators/grant` | admin | `server/routes/adminApi.js:591` |
| `POST` | `/api/admin/campaigns/:campaignId/resume` | admin | `server/routes/adminApi.js:543` |
| `GET` | `/api/admin/diagnostics` | admin | `server/routes/adminApi.js:585` |
| `GET` | `/api/admin/me` | admin | `server/routes/adminApi.js:226` |
| `GET` | `/api/admin/memberships` | admin | `server/routes/adminApi.js:427` |
| `POST` | `/api/admin/memberships/:campaignId/:playerId/reactivate` | admin | `server/routes/adminApi.js:457` |
| `POST` | `/api/admin/memberships/:campaignId/:playerId/revoke` | admin | `server/routes/adminApi.js:441` |
| `GET` | `/api/admin/overview` | admin | `server/routes/adminApi.js:257` |
| `GET` | `/api/campaigns/:campaignId/cities` | player_or_public | `server/routes/api.js:555` |
| `GET` | `/api/campaigns/:campaignId/cities/:cityId` | player_or_public | `server/routes/api.js:742` |
| `POST` | `/api/campaigns/:campaignId/commands` | player_or_public | `server/routes/api.js:943` |
| `GET` | `/api/campaigns/:campaignId/events` | player_or_public | `server/routes/api.js:980` |
| `GET` | `/api/campaigns/:campaignId/inventory` | player_or_public | `server/routes/api.js:608` |
| `GET` | `/api/campaigns/:campaignId/overworld` | player_or_public | `server/routes/api.js:806` |
| `GET` | `/api/campaigns/:campaignId/practice/sessions` | player_or_public | `server/routes/api.js:702` |
| `POST` | `/api/campaigns/:campaignId/practice/sessions/:sessionId/actions` | player_or_public | `server/routes/api.js:722` |
| `GET` | `/api/campaigns/:campaignId/progression` | player_or_public | `server/routes/api.js:648` |
| `GET` | `/api/health` | player_or_public | `server/routes/api.js:489` |
| `GET` | `/api/me/campaigns` | player_or_public | `server/routes/api.js:523` |
| `GET` | `/api/ready` | player_or_public | `server/routes/api.js:498` |

## Database Tables (`server/db/schema.js`)

| Table | Drizzle Export | Columns |
|---|---|---:|
| `account` | `authAccount` | 13 |
| `account_controls` | `accountControls` | 7 |
| `admin_audit_log` | `adminAuditLog` | 11 |
| `admin_grants` | `adminGrants` | 8 |
| `admin_idempotency_receipts` | `adminIdempotencyReceipts` | 7 |
| `battle_reports` | `battleReports` | 17 |
| `campaign_players` | `campaignPlayers` | 20 |
| `campaign_worlds` | `campaignWorlds` | 9 |
| `campaigns` | `campaigns` | 14 |
| `cities` | `cities` | 25 |
| `command_receipts` | `commandReceipts` | 11 |
| `dungeon_action_receipts` | `dungeonActionReceipts` | 12 |
| `dungeon_sessions` | `dungeonSessions` | 18 |
| `hero_field_activity_receipts` | `heroFieldActivityReceipts` | 6 |
| `player_entitlements` | `playerEntitlements` | 6 |
| `player_events` | `playerEvents` | 7 |
| `player_heroes` | `playerHeroes` | 13 |
| `player_inventory_stacks` | `playerInventoryStacks` | 8 |
| `player_location_grants` | `playerLocationGrants` | 6 |
| `player_parties` | `playerParties` | 8 |
| `player_world_visibility` | `playerWorldVisibility` | 9 |
| `scheduled_jobs` | `scheduledJobs` | 12 |
| `session` | `authSession` | 8 |
| `user` | `authUser` | 8 |
| `verification` | `authVerification` | 6 |
| `world_footprint_claims` | `worldFootprintClaims` | 14 |
| `world_footprint_tiles` | `worldFootprintTiles` | 5 |
| `world_locations` | `worldLocations` | 15 |
| `world_threats` | `worldThreats` | 15 |
| `world_units` | `worldUnits` | 33 |

## SQL Migrations (`server/db/migrations/`)

| Migration | Lines | Created Tables | Altered Tables |
|---|---:|---|---|
| `server/db/migrations/0001_initial.sql` | 173 | `account`, `campaign_players`, `campaigns`, `cities`, `command_receipts`, `player_events`, `scheduled_jobs`, `schema_migrations`, `session`, `user`, `verification` | — |
| `server/db/migrations/0002_admin_console.sql` | 68 | `account_controls`, `admin_audit_log`, `admin_grants`, `admin_idempotency_receipts` | — |
| `server/db/migrations/0003_admin_usernames.sql` | 33 | — | `user` |
| `server/db/migrations/0004_campaign_monitoring_indexes.sql` | 6 | — | — |
| `server/db/migrations/0005_economy_and_accelerators.sql` | 102 | `player_entitlements`, `player_inventory_stacks` | `campaign_players`, `cities` |
| `server/db/migrations/0006_backfill_blocked_construction_head.sql` | 17 | — | — |
| `server/db/migrations/0007_progression_crafting_military.sql` | 78 | — | `campaign_players`, `cities` |
| `server/db/migrations/0008_reconcile_progression_cutover.sql` | 112 | — | — |
| `server/db/migrations/0009_reconcile_progression_cutover_post_review.sql` | 114 | — | — |
| `server/db/migrations/0010_overworld_visibility_movement.sql` | 189 | `campaign_worlds`, `player_location_grants`, `player_world_visibility`, `world_footprint_claims`, `world_footprint_tiles`, `world_locations`, `world_threats`, `world_units` | `campaign_players`, `scheduled_jobs` |
| `server/db/migrations/0011_settler_expansion_founding.sql` | 79 | — | `campaigns`, `world_locations` |
| `server/db/migrations/0012_field_armies.sql` | 21 | — | `campaigns`, `world_units` |
| `server/db/migrations/0013_military_target_combat.sql` | 90 | `battle_reports` | `world_threats`, `world_units` |
| `server/db/migrations/0014_heroes_equipment_services.sql` | 93 | `player_heroes`, `player_parties` | `campaign_players`, `cities`, `world_units` |
| `server/db/migrations/0015_tasks_strategic_abilities.sql` | 13 | — | `player_world_visibility`, `world_units` |
| `server/db/migrations/0016_hero_training_practice.sql` | 88 | `dungeon_action_receipts`, `dungeon_sessions`, `hero_field_activity_receipts` | — |

## Static Extraction Limitations

- Import/export graphs and route/table/command listings are extracted statically without executing source modules.
- Dynamic `import(...)` calls, runtime-constructed routes, and dynamically registered test cases (marked `not_reliably_inferred`) are not executed or inferred.
- Excluded roots: `node_modules/`, `.git/`, `dist/`, `dist-web/`, `test-results/`, `playwright-report/`, `.aethelgard-runtime/`, `Game Design/`, `.env*`, and `debug.log`.
