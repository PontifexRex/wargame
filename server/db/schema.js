// Drizzle ORM PostgreSQL Schema (MCF-03 / AT-F04.1)
// Hybrid relational identity/ownership/version/lock metadata + scoped JSONB aggregates.
// Includes Better Auth core tables (user, session, account, verification) plus
// campaigns, campaign_players, cities, command_receipts, scheduled_jobs, and player_events.

import {
  pgTable,
  text,
  integer,
  bigint,
  boolean,
  doublePrecision,
  timestamp,
  jsonb,
  customType,
  primaryKey,
  uniqueIndex,
  foreignKey
} from 'drizzle-orm/pg-core';

const bytea = customType({
  dataType() {
    return 'bytea';
  }
});

// ---------------------------------------------------------------------------
// 1. Better Auth Core Tables (PostgreSQL)
// ---------------------------------------------------------------------------
export const authUser = pgTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  username: text('username'),
  emailVerified: boolean('emailVerified').notNull().default(false),
  image: text('image'),
  createdAt: timestamp('createdAt', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updatedAt', { withTimezone: true }).notNull().defaultNow()
});

export const authSession = pgTable('session', {
  id: text('id').primaryKey(),
  expiresAt: timestamp('expiresAt', { withTimezone: true }).notNull(),
  token: text('token').notNull().unique(),
  createdAt: timestamp('createdAt', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updatedAt', { withTimezone: true }).notNull().defaultNow(),
  ipAddress: text('ipAddress'),
  userAgent: text('userAgent'),
  userId: text('userId').notNull().references(() => authUser.id, { onDelete: 'cascade' })
});

export const authAccount = pgTable('account', {
  id: text('id').primaryKey(),
  accountId: text('accountId').notNull(),
  providerId: text('providerId').notNull(),
  userId: text('userId').notNull().references(() => authUser.id, { onDelete: 'cascade' }),
  accessToken: text('accessToken'),
  refreshToken: text('refreshToken'),
  idToken: text('idToken'),
  accessTokenExpiresAt: timestamp('accessTokenExpiresAt', { withTimezone: true }),
  refreshTokenExpiresAt: timestamp('refreshTokenExpiresAt', { withTimezone: true }),
  scope: text('scope'),
  password: text('password'),
  createdAt: timestamp('createdAt', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updatedAt', { withTimezone: true }).notNull().defaultNow()
});

export const authVerification = pgTable('verification', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: timestamp('expiresAt', { withTimezone: true }).notNull(),
  createdAt: timestamp('createdAt', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updatedAt', { withTimezone: true }).notNull().defaultNow()
});

// ---------------------------------------------------------------------------
// 2. Domain Aggregates & Operational Tables (MCF-03 / AT-F04.1)
// ---------------------------------------------------------------------------
export const campaigns = pgTable('campaigns', {
  campaignId: text('campaign_id').primaryKey(),
  name: text('name').notNull(),
  seedCode: text('seed_code').notNull(),
  schemaVersion: text('schema_version').notNull().default('v1.0.0-wargame-sim'),
  worldConfig: jsonb('world_config').notNull().default({}),
  clockWallAnchorMs: bigint('clock_wall_anchor_ms', { mode: 'number' }).notNull(),
  clockSimAnchorMs: bigint('clock_sim_anchor_ms', { mode: 'number' }).notNull().default(0),
  clockHighWaterWallMs: bigint('clock_high_water_wall_ms', { mode: 'number' }).notNull(),
  clockSpeedMultiplier: doublePrecision('clock_speed_multiplier').notNull().default(1.0),
  clockPaused: boolean('clock_paused').notNull().default(false),
  nextCitySeq: bigint('next_city_seq', { mode: 'number' }).notNull().default(1),
  nextArmySeq: bigint('next_army_seq', { mode: 'number' }).notNull().default(1),
  version: bigint('version', { mode: 'number' }).notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
});

export const campaignPlayers = pgTable('campaign_players', {
  campaignId: text('campaign_id').notNull().references(() => campaigns.campaignId, { onDelete: 'cascade' }),
  playerId: text('player_id').notNull(),
  accountId: text('account_id').notNull().references(() => authUser.id, { onDelete: 'cascade' }),
  houseName: text('house_name').notNull(),
  status: text('status').notNull().default('active'),
  constructionQueue: jsonb('construction_queue').notNull().default([]),
  progression: jsonb('progression').notNull().default({}),
  tasks: jsonb('tasks').notNull().default({}),
  nextEventSeq: bigint('next_event_seq', { mode: 'number' }).notNull().default(1),
  nextJobSeq: bigint('next_job_seq', { mode: 'number' }).notNull().default(1),
  lastAccrualSimMs: bigint('last_accrual_sim_ms', { mode: 'number' }).notNull().default(0),
  nextResourceTickMs: bigint('next_resource_tick_ms', { mode: 'number' }).notNull().default(5000),
  hasBlockedConstructionHead: boolean('has_blocked_construction_head').notNull().default(false),
  hasBlockedQueueHead: boolean('has_blocked_queue_head').notNull().default(false),
  realmStockpile: jsonb('realm_stockpile').notNull().default({ wood: 50, stone: 50, food: 100, gold: 50, water: 30, ore: 0, ingots: 0 }),
  rosterMeta: jsonb('roster_meta').notNull().default({ maxHeroes: 3, overallLeaderHeroId: null }),
  playerStats: jsonb('player_stats').notNull().default({ skirmishesWon: 0, expeditionsBanked: 0, troopsTrained: 0, heroesRecruited: 0, totalUnitSteps: 0 }),
  nextUnitSeq: bigint('next_unit_seq', { mode: 'number' }).notNull().default(1),
  version: bigint('version', { mode: 'number' }).notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  primaryKey({ columns: [t.campaignId, t.playerId] }),
  uniqueIndex('idx_campaign_players_account_unique').on(t.campaignId, t.accountId)
]);

export const cities = pgTable('cities', {
  campaignId: text('campaign_id').notNull(),
  cityId: text('city_id').notNull(),
  ownerPlayerId: text('owner_player_id').notNull(),
  name: text('name').notNull(),
  x: integer('x').notNull(),
  y: integer('y').notNull(),
  level: integer('level').notNull().default(1),
  foundedAtSimMs: bigint('founded_at_sim_ms', { mode: 'number' }).notNull().default(0),
  civicInstanceId: text('civic_instance_id'),
  stockpile: jsonb('stockpile').notNull(),
  buildings: jsonb('buildings').notNull(),
  plots: jsonb('plots').notNull(),
  population: jsonb('population').notNull(),
  craftingQueue: jsonb('crafting_queue').notNull().default([]),
  recruitmentQueue: jsonb('recruitment_queue').notNull().default([]),
  troopTrainingQueue: jsonb('troop_training_queue').notNull().default([]),
  troopGroups: jsonb('troop_groups').notNull().default([]),
  accountingLog: jsonb('accounting_log').notNull().default([]),
  storageMeta: jsonb('storage_meta').notNull().default({}),
  vaultStorage: jsonb('vault_storage'),
  provisions: jsonb('provisions').notNull().default({ potions: 0, recalls: 0 }),
  gems: jsonb('gems').notNull().default({ ruby: 0, emerald: 0, sapphire: 0, topaz: 0, void_diamond: 0 }),
  economyCarry: jsonb('economy_carry').notNull().default({ productionCarry: {}, sustenanceCarry: {} }),
  version: bigint('version', { mode: 'number' }).notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  primaryKey({ columns: [t.campaignId, t.cityId] }),
  foreignKey({
    columns: [t.campaignId, t.ownerPlayerId],
    foreignColumns: [campaignPlayers.campaignId, campaignPlayers.playerId],
    name: 'fk_cities_owner_player'
  }).onDelete('cascade')
]);

export const commandReceipts = pgTable('command_receipts', {
  campaignId: text('campaign_id').notNull().references(() => campaigns.campaignId, { onDelete: 'cascade' }),
  accountId: text('account_id').notNull(),
  playerId: text('player_id').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  commandId: text('command_id').notNull().unique(),
  commandType: text('command_type').notNull(),
  payloadSha256: text('payload_sha256').notNull(),
  status: text('status').notNull(),
  outcomeCode: text('outcome_code').notNull(),
  responseJson: jsonb('response_json').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  primaryKey({ columns: [t.campaignId, t.accountId, t.playerId, t.idempotencyKey] })
]);

export const scheduledJobs = pgTable('scheduled_jobs', {
  jobId: text('job_id').primaryKey(),
  campaignId: text('campaign_id').notNull().references(() => campaigns.campaignId, { onDelete: 'cascade' }),
  ownerPlayerId: text('owner_player_id').notNull(),
  cityId: text('city_id').notNull().default(''),
  jobType: text('job_type').notNull(),
  queueItemId: text('queue_item_id'),
  dueSimTimeMs: bigint('due_sim_time_ms', { mode: 'number' }).notNull(),
  seq: bigint('seq', { mode: 'number' }).notNull(),
  status: text('status').notNull().default('pending'),
  payload: jsonb('payload').notNull(),
  completedAtSimMs: bigint('completed_at_sim_ms', { mode: 'number' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
});

export const playerEvents = pgTable('player_events', {
  campaignId: text('campaign_id').notNull(),
  recipientPlayerId: text('recipient_player_id').notNull(),
  eventSeq: bigint('event_seq', { mode: 'number' }).notNull(),
  topic: text('topic').notNull(),
  simTimeMs: bigint('sim_time_ms', { mode: 'number' }).notNull(),
  payload: jsonb('payload').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  primaryKey({ columns: [t.campaignId, t.recipientPlayerId, t.eventSeq] }),
  foreignKey({
    columns: [t.campaignId, t.recipientPlayerId],
    foreignColumns: [campaignPlayers.campaignId, campaignPlayers.playerId],
    name: 'fk_player_events_recipient'
  }).onDelete('cascade')
]);

// ---------------------------------------------------------------------------
// 6. ADM-01B Administration Governance Tables
// ---------------------------------------------------------------------------
export const accountControls = pgTable('account_controls', {
  accountId: text('account_id').primaryKey().references(() => authUser.id, { onDelete: 'cascade' }),
  status: text('status').notNull().default('active'),
  disabledAt: timestamp('disabled_at', { withTimezone: true }),
  disabledByAccountId: text('disabled_by_account_id'),
  disabledReason: text('disabled_reason'),
  version: bigint('version', { mode: 'number' }).notNull().default(1),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
});

export const adminGrants = pgTable('admin_grants', {
  grantId: text('grant_id').primaryKey(),
  accountId: text('account_id').notNull().references(() => authUser.id, { onDelete: 'cascade' }),
  capabilitySet: text('capability_set').notNull().default('system_admin'),
  status: text('status').notNull().default('active'),
  grantedBy: text('granted_by').notNull(),
  grantedAt: timestamp('granted_at', { withTimezone: true }).notNull().defaultNow(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  version: bigint('version', { mode: 'number' }).notNull().default(1)
});

export const adminAuditLog = pgTable('admin_audit_log', {
  auditSeq: bigint('audit_seq', { mode: 'number' }).primaryKey(),
  actionId: text('action_id').notNull().unique(),
  correlationId: text('correlation_id').notNull(),
  actorAccountId: text('actor_account_id'),
  actorEmail: text('actor_email'),
  targetType: text('target_type').notNull(),
  targetId: text('target_id').notNull(),
  operation: text('operation').notNull(),
  outcome: text('outcome').notNull(),
  summaryJson: jsonb('summary_json').notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
});

export const adminIdempotencyReceipts = pgTable('admin_idempotency_receipts', {
  actorAccountId: text('actor_account_id').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  operation: text('operation').notNull(),
  payloadSha256: text('payload_sha256').notNull(),
  httpStatus: integer('http_status').notNull(),
  responseJson: jsonb('response_json').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  primaryKey({ columns: [t.actorAccountId, t.idempotencyKey] })
]);

// AT-F04.2A / ACC-01: Player-Scoped Inventory Stacks & Lifetime Entitlements (0005)
export const playerInventoryStacks = pgTable('player_inventory_stacks', {
  campaignId: text('campaign_id').notNull(),
  playerId: text('player_id').notNull(),
  itemKey: text('item_key').notNull(),
  itemType: text('item_type').notNull().default('accelerator'),
  category: text('category').notNull(),
  durationSec: integer('duration_sec').notNull(),
  quantity: integer('quantity').notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  primaryKey({ columns: [t.campaignId, t.playerId, t.itemKey] }),
  foreignKey({
    columns: [t.campaignId, t.playerId],
    foreignColumns: [campaignPlayers.campaignId, campaignPlayers.playerId],
    name: 'fk_player_inventory_stacks_player'
  }).onDelete('cascade')
]);

export const playerEntitlements = pgTable('player_entitlements', {
  campaignId: text('campaign_id').notNull(),
  playerId: text('player_id').notNull(),
  entitlementKey: text('entitlement_key').notNull(),
  configVersion: text('config_version').notNull(),
  grantedAt: timestamp('granted_at', { withTimezone: true }).notNull().defaultNow(),
  metadata: jsonb('metadata').notNull().default({})
}, (t) => [
  primaryKey({ columns: [t.campaignId, t.playerId, t.entitlementKey] }),
  foreignKey({
    columns: [t.campaignId, t.playerId],
    foreignColumns: [campaignPlayers.campaignId, campaignPlayers.playerId],
    name: 'fk_player_entitlements_player'
  }).onDelete('cascade')
]);

// ---------------------------------------------------------------------------
// 7. AT-F04.3A Shared World, Locations, Units, Footprint Claims & Per-Player Visibility (0010)
// ---------------------------------------------------------------------------
export const campaignWorlds = pgTable('campaign_worlds', {
  campaignId: text('campaign_id').primaryKey().references(() => campaigns.campaignId, { onDelete: 'cascade' }),
  width: integer('width').notNull().default(56),
  height: integer('height').notNull().default(40),
  seedCode: text('seed_code').notNull(),
  spawnX: integer('spawn_x').notNull(),
  spawnY: integer('spawn_y').notNull(),
  terrainGrid: jsonb('terrain_grid').notNull(),
  worldGenVersion: integer('world_gen_version').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
});

export const worldLocations = pgTable('world_locations', {
  campaignId: text('campaign_id').notNull().references(() => campaigns.campaignId, { onDelete: 'cascade' }),
  locationId: text('location_id').notNull(),
  locationScope: text('location_scope').notNull(),
  locationType: text('location_type').notNull(),
  ownerPlayerId: text('owner_player_id'),
  name: text('name').notNull(),
  x: integer('x').notNull(),
  y: integer('y').notNull(),
  depleted: boolean('depleted').notNull().default(false),
  depletedByPlayerId: text('depleted_by_player_id'),
  depletedAtSimMs: bigint('depleted_at_sim_ms', { mode: 'number' }),
  rewardSpec: jsonb('reward_spec').notNull().default({}),
  metadata: jsonb('metadata').notNull().default({}),
  version: bigint('version', { mode: 'number' }).notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  primaryKey({ columns: [t.campaignId, t.locationId] }),
  foreignKey({
    columns: [t.campaignId, t.ownerPlayerId],
    foreignColumns: [campaignPlayers.campaignId, campaignPlayers.playerId],
    name: 'fk_world_locations_owner_player'
  }).onDelete('cascade')
]);

export const playerLocationGrants = pgTable('player_location_grants', {
  campaignId: text('campaign_id').notNull(),
  playerId: text('player_id').notNull(),
  grantKey: text('grant_key').notNull(),
  seedVersion: integer('seed_version').notNull().default(1),
  metadata: jsonb('metadata').notNull().default({}),
  grantedAt: timestamp('granted_at', { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  primaryKey({ columns: [t.campaignId, t.playerId, t.grantKey] }),
  foreignKey({
    columns: [t.campaignId, t.playerId],
    foreignColumns: [campaignPlayers.campaignId, campaignPlayers.playerId],
    name: 'fk_player_location_grants_player'
  }).onDelete('cascade')
]);

export const worldThreats = pgTable('world_threats', {
  campaignId: text('campaign_id').notNull().references(() => campaigns.campaignId, { onDelete: 'cascade' }),
  threatId: text('threat_id').notNull(),
  threatKind: text('threat_kind').notNull(),
  archetypeId: text('archetype_id').notNull(),
  name: text('name').notNull(),
  x: integer('x').notNull(),
  y: integer('y').notNull(),
  status: text('status').notNull().default('active'),
  alive: boolean('alive').notNull().default(true),
  clearedAtSimMs: bigint('cleared_at_sim_ms', { mode: 'number' }),
  clearedByPlayerId: text('cleared_by_player_id'),
  clearedByArmyId: text('cleared_by_army_id'),
  metadata: jsonb('metadata').notNull().default({}),
  version: bigint('version', { mode: 'number' }).notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  primaryKey({ columns: [t.campaignId, t.threatId] })
]);

export const worldUnits = pgTable('world_units', {
  campaignId: text('campaign_id').notNull(),
  unitId: text('unit_id').notNull(),
  ownerPlayerId: text('owner_player_id').notNull(),
  originCityId: text('origin_city_id'),
  unitType: text('unit_type').notNull(),
  isExpansionUnit: boolean('is_expansion_unit').notNull().default(false),
  name: text('name').notNull(),
  shortName: text('short_name').notNull(),
  x: integer('x').notNull(),
  y: integer('y').notNull(),
  hp: integer('hp').notNull().default(100),
  maxHp: integer('max_hp').notNull().default(100),
  visionRadius: integer('vision_radius').notNull().default(4),
  speedMultiplier: doublePrecision('speed_multiplier').notNull().default(1.0),
  status: text('status').notNull().default('idle'),
  alive: boolean('alive').notNull().default(true),
  marchPlan: jsonb('march_plan'),
  establishmentPlan: jsonb('establishment_plan'),
  displayNumber: integer('display_number'),
  stayDeployed: boolean('stay_deployed').notNull().default(false),
  troopGroups: jsonb('troop_groups').notNull().default([]),
  objective: jsonb('objective'),
  lastCombatResult: jsonb('last_combat_result'),
  leaderHeroId: text('leader_hero_id'),
  heroClassId: text('hero_class_id'),
  cargo: jsonb('cargo'),
  skirmishStranded: boolean('skirmish_stranded').notNull().default(false),
  forcedPaceUntilSimTimeMs: bigint('forced_pace_until_sim_time_ms', { mode: 'number' }),
  forcedPaceSpeedBonus: doublePrecision('forced_pace_speed_bonus').notNull().default(0),
  camouflagedUntilSimTimeMs: bigint('camouflaged_until_sim_time_ms', { mode: 'number' }),
  reintegrated: boolean('reintegrated').notNull().default(false),
  version: bigint('version', { mode: 'number' }).notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  primaryKey({ columns: [t.campaignId, t.unitId] }),
  foreignKey({
    columns: [t.campaignId, t.ownerPlayerId],
    foreignColumns: [campaignPlayers.campaignId, campaignPlayers.playerId],
    name: 'fk_world_units_owner_player'
  }).onDelete('cascade')
]);

export const worldFootprintClaims = pgTable('world_footprint_claims', {
  campaignId: text('campaign_id').notNull().references(() => campaigns.campaignId, { onDelete: 'cascade' }),
  claimId: text('claim_id').notNull(),
  claimKind: text('claim_kind').notNull(),
  ownerPlayerId: text('owner_player_id').notNull(),
  cityId: text('city_id'),
  unitId: text('unit_id'),
  centerX: integer('center_x').notNull(),
  centerY: integer('center_y').notNull(),
  footprintRadius: integer('footprint_radius').notNull().default(0),
  cityName: text('city_name'),
  jobId: text('job_id'),
  startSimTimeMs: bigint('start_sim_time_ms', { mode: 'number' }).notNull().default(0),
  dueSimTimeMs: bigint('due_sim_time_ms', { mode: 'number' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  primaryKey({ columns: [t.campaignId, t.claimId] }),
  foreignKey({
    columns: [t.campaignId, t.ownerPlayerId],
    foreignColumns: [campaignPlayers.campaignId, campaignPlayers.playerId],
    name: 'fk_world_footprint_claims_owner'
  }).onDelete('cascade')
]);

export const worldFootprintTiles = pgTable('world_footprint_tiles', {
  campaignId: text('campaign_id').notNull(),
  x: integer('x').notNull(),
  y: integer('y').notNull(),
  claimId: text('claim_id').notNull(),
  ownerPlayerId: text('owner_player_id').notNull()
}, (t) => [
  primaryKey({ columns: [t.campaignId, t.x, t.y] }),
  foreignKey({
    columns: [t.campaignId, t.claimId],
    foreignColumns: [worldFootprintClaims.campaignId, worldFootprintClaims.claimId],
    name: 'fk_world_footprint_tiles_claim'
  }).onDelete('cascade')
]);

export const playerWorldVisibility = pgTable('player_world_visibility', {
  campaignId: text('campaign_id').notNull(),
  playerId: text('player_id').notNull(),
  exploredBitmap: bytea('explored_bitmap').notNull(),
  lastKnownCities: jsonb('last_known_cities').notNull().default({}),
  lastKnownLocations: jsonb('last_known_locations').notNull().default({}),
  lastKnownThreats: jsonb('last_known_threats').notNull().default({}),
  foragedHexes: jsonb('foraged_hexes').notNull().default({}),
  version: bigint('version', { mode: 'number' }).notNull().default(1),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  primaryKey({ columns: [t.campaignId, t.playerId] }),
  foreignKey({
    columns: [t.campaignId, t.playerId],
    foreignColumns: [campaignPlayers.campaignId, campaignPlayers.playerId],
    name: 'fk_player_world_visibility_player'
  }).onDelete('cascade')
]);

// AT-F04.4B: Scoped Military Target Battle Reports (0013)
export const battleReports = pgTable('battle_reports', {
  campaignId: text('campaign_id').notNull(),
  battleId: text('battle_id').notNull(),
  ownerPlayerId: text('owner_player_id').notNull(),
  armyId: text('army_id').notNull(),
  armyName: text('army_name').notNull(),
  homeCityId: text('home_city_id'),
  targetId: text('target_id').notNull(),
  targetName: text('target_name').notNull(),
  targetX: integer('target_x').notNull(),
  targetY: integer('target_y').notNull(),
  outcome: text('outcome').notNull(),
  victory: boolean('victory').notNull(),
  roundCount: integer('round_count').notNull(),
  startedAtSimMs: bigint('started_at_sim_ms', { mode: 'number' }).notNull(),
  endedAtSimMs: bigint('ended_at_sim_ms', { mode: 'number' }).notNull(),
  reportJson: jsonb('report_json').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  primaryKey({ columns: [t.campaignId, t.battleId] }),
  foreignKey({
    columns: [t.campaignId, t.ownerPlayerId],
    foreignColumns: [campaignPlayers.campaignId, campaignPlayers.playerId],
    name: 'fk_battle_reports_owner_player'
  }).onDelete('cascade')
]);

// AT-F04.5A: Authoritative Player Heroes & Parties (0014)
export const playerHeroes = pgTable('player_heroes', {
  campaignId: text('campaign_id').notNull(),
  heroId: text('hero_id').notNull(),
  ownerPlayerId: text('owner_player_id').notNull(),
  homeCityId: text('home_city_id'),
  partyId: text('party_id'),
  classId: text('class_id').notNull(),
  name: text('name').notNull(),
  level: integer('level').notNull().default(1),
  xp: integer('xp').notNull().default(0),
  bagCapacity: integer('bag_capacity').notNull().default(16),
  heroData: jsonb('hero_data').notNull().default({}),
  version: bigint('version', { mode: 'number' }).notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  primaryKey({ columns: [t.campaignId, t.heroId] }),
  foreignKey({
    columns: [t.campaignId, t.ownerPlayerId],
    foreignColumns: [campaignPlayers.campaignId, campaignPlayers.playerId],
    name: 'fk_player_heroes_owner_player'
  }).onDelete('cascade')
]);

export const playerParties = pgTable('player_parties', {
  campaignId: text('campaign_id').notNull(),
  partyId: text('party_id').notNull(),
  ownerPlayerId: text('owner_player_id').notNull(),
  leaderHeroId: text('leader_hero_id').notNull(),
  memberHeroIds: jsonb('member_hero_ids').notNull().default([]),
  cityId: text('city_id'),
  version: bigint('version', { mode: 'number' }).notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  primaryKey({ columns: [t.campaignId, t.partyId] }),
  foreignKey({
    columns: [t.campaignId, t.ownerPlayerId],
    foreignColumns: [campaignPlayers.campaignId, campaignPlayers.playerId],
    name: 'fk_player_parties_owner_player'
  }).onDelete('cascade')
]);

// AT-F04.6A: Durable Tactical Sessions (Practice Hall & 4.6B Dungeon Readiness), Receipts & Field Activity Dedupe (0016)
export const dungeonSessions = pgTable('dungeon_sessions', {
  sessionId: text('session_id').primaryKey(),
  campaignId: text('campaign_id').notNull().references(() => campaigns.campaignId, { onDelete: 'cascade' }),
  ownerPlayerId: text('owner_player_id').notNull(),
  sessionKind: text('session_kind').notNull(),
  heroId: text('hero_id').notNull(),
  partyUnitId: text('party_unit_id'),
  cityId: text('city_id'),
  dungeonId: text('dungeon_id'),
  courseId: text('course_id'),
  status: text('status').notNull().default('active'),
  turn: integer('turn').notNull().default(0),
  version: bigint('version', { mode: 'number' }).notNull().default(1),
  rngState: jsonb('rng_state'),
  sessionState: jsonb('session_state').notNull().default({}),
  outcomeJson: jsonb('outcome_json'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  closedAt: timestamp('closed_at', { withTimezone: true })
}, (t) => [
  foreignKey({
    columns: [t.campaignId, t.ownerPlayerId],
    foreignColumns: [campaignPlayers.campaignId, campaignPlayers.playerId],
    name: 'fk_dungeon_sessions_owner_player'
  }).onDelete('cascade'),
  foreignKey({
    columns: [t.campaignId, t.heroId],
    foreignColumns: [playerHeroes.campaignId, playerHeroes.heroId],
    name: 'fk_dungeon_sessions_hero'
  }).onDelete('cascade')
]);

export const dungeonActionReceipts = pgTable('dungeon_action_receipts', {
  campaignId: text('campaign_id').notNull().references(() => campaigns.campaignId, { onDelete: 'cascade' }),
  sessionId: text('session_id').notNull().references(() => dungeonSessions.sessionId, { onDelete: 'cascade' }),
  accountId: text('account_id').notNull(),
  playerId: text('player_id').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  commandId: text('command_id').notNull().unique(),
  actionType: text('action_type').notNull(),
  payloadSha256: text('payload_sha256').notNull(),
  status: text('status').notNull(),
  outcomeCode: text('outcome_code').notNull(),
  responseJson: jsonb('response_json').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  primaryKey({ columns: [t.campaignId, t.sessionId, t.accountId, t.playerId, t.idempotencyKey] })
]);

export const heroFieldActivityReceipts = pgTable('hero_field_activity_receipts', {
  campaignId: text('campaign_id').notNull().references(() => campaigns.campaignId, { onDelete: 'cascade' }),
  heroId: text('hero_id').notNull(),
  sourceKey: text('source_key').notNull(),
  activityType: text('activity_type').notNull(),
  simTimeMs: bigint('sim_time_ms', { mode: 'number' }).notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  primaryKey({ columns: [t.campaignId, t.heroId, t.sourceKey] }),
  foreignKey({
    columns: [t.campaignId, t.heroId],
    foreignColumns: [playerHeroes.campaignId, playerHeroes.heroId],
    name: 'fk_hero_field_activity_hero'
  }).onDelete('cascade')
]);
