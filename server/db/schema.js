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
  primaryKey,
  uniqueIndex,
  foreignKey
} from 'drizzle-orm/pg-core';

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
  cityId: text('city_id').notNull(),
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
