// Repeat-Safe CLI Fixture Seeder (MCF-03 / AT-F04.1)
// NEVER exposed as a player-callable HTTP endpoint. Run via CLI (`npm run server:seed`) or test harness only.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getServerConfig } from '../config.js';
import { createDbPool } from '../db/pool.js';
import { createAuthInstance } from '../auth/auth.js';
import { createDefaultCityPlots } from '../../src/wargame/engine/state.js';
import { DEFAULT_STORAGE_CAPS, WARGAME_SCHEMA_VERSION } from '../../src/wargame/constants.js';

export const SEED_FIXTURE_ACCOUNTS = {
  accountA: {
    email: process.env.SEED_EMAIL_A || 'account_a@aethelgard.local',
    password: process.env.SEED_PASSWORD_A || 'AethelgardLocalA!2026',
    name: 'Commander Aldric (Account A)'
  },
  accountB: {
    email: process.env.SEED_EMAIL_B || 'account_b@aethelgard.local',
    password: process.env.SEED_PASSWORD_B || 'AethelgardLocalB!2026',
    name: 'Commander Lyra (Account B)'
  }
};

export const SEED_CAMPAIGNS = {
  alpha: 'camp_alpha_1',
  beta: 'camp_beta_2'
};

function _buildInitialCityRow(campaignId, cityId, ownerPlayerId, name, x, y, stockpileOverride) {
  const plots = createDefaultCityPlots(cityId);
  const civicInstanceId = 'civic_' + cityId;
  const stockpile = Object.assign(
    {
      wood: 600,
      stone: 500,
      food: 400,
      gold: 800,
      water: 300,
      ore: 120,
      ingots: 40,
      storageCaps: Object.assign({}, DEFAULT_STORAGE_CAPS || {
        wood: 2000, stone: 2000, food: 2000, gold: 5000, water: 2000, ore: 1000, ingots: 500
      })
    },
    stockpileOverride || {}
  );
  const buildings = { meeting_hall: 1 };
  const population = { current: 5, max: 10, growthProgress: 0, starving: false, starveTicks: 0 };
  const storageMeta = {
    storage: { id: 'city_storage_' + cityId, name: name + ' Vault', capacity: 200, items: [] },
    provisions: { potions: 0, recalls: 0 },
    gems: { ruby: 0, emerald: 0, sapphire: 0, topaz: 0, void_diamond: 0 }
  };

  return {
    campaignId,
    cityId,
    ownerPlayerId,
    name,
    x,
    y,
    civicInstanceId,
    stockpile,
    buildings,
    plots,
    population,
    storageMeta
  };
}

async function _ensureAuthUser(pool, auth, acct) {
  const existing = await pool.query('SELECT id, email, name FROM "user" WHERE email = $1', [acct.email]);
  if (existing.rowCount > 0) {
    return existing.rows[0].id;
  }
  const res = await auth.api.signUpEmail({
    body: {
      email: acct.email,
      password: acct.password,
      name: acct.name
    }
  });
  if (res && res.user && res.user.id) {
    return res.user.id;
  }
  const check = await pool.query('SELECT id FROM "user" WHERE email = $1', [acct.email]);
  if (check.rowCount === 0) {
    throw new Error('Failed to seed Better Auth user: ' + acct.email);
  }
  return check.rows[0].id;
}

export async function seedFixtures({ pool, auth, reset = false, nowMs = Date.now(), clockSpeedMultiplier = 1.0 }) {
  const accountAId = await _ensureAuthUser(pool, auth, SEED_FIXTURE_ACCOUNTS.accountA);
  const accountBId = await _ensureAuthUser(pool, auth, SEED_FIXTURE_ACCOUNTS.accountB);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    if (reset) {
      await client.query(`DELETE FROM player_events WHERE campaign_id IN ($1, $2)`, [SEED_CAMPAIGNS.alpha, SEED_CAMPAIGNS.beta]);
      await client.query(`DELETE FROM scheduled_jobs WHERE campaign_id IN ($1, $2)`, [SEED_CAMPAIGNS.alpha, SEED_CAMPAIGNS.beta]);
      await client.query(`DELETE FROM command_receipts WHERE campaign_id IN ($1, $2)`, [SEED_CAMPAIGNS.alpha, SEED_CAMPAIGNS.beta]);
      await client.query(`DELETE FROM cities WHERE campaign_id IN ($1, $2)`, [SEED_CAMPAIGNS.alpha, SEED_CAMPAIGNS.beta]);
      await client.query(`DELETE FROM campaign_players WHERE campaign_id IN ($1, $2)`, [SEED_CAMPAIGNS.alpha, SEED_CAMPAIGNS.beta]);
      await client.query(`DELETE FROM campaigns WHERE campaign_id IN ($1, $2)`, [SEED_CAMPAIGNS.alpha, SEED_CAMPAIGNS.beta]);
    }

    const worldConfig = JSON.stringify({
      constructionQueueConfig: { maxConcurrency: 1, maxQueueSlots: 3 },
      scopedSettings: { universe: {}, world: {}, player: {}, city: {}, building: {} }
    });

    await client.query(
      `INSERT INTO campaigns (
         campaign_id, name, seed_code, schema_version, world_config,
         clock_wall_anchor_ms, clock_sim_anchor_ms, clock_high_water_wall_ms,
         clock_speed_multiplier, clock_paused, version
       ) VALUES
         ($1, 'Starfall Alpha', 'ALPHA-001', $3, $4::jsonb, $5, 0, $5, $6, FALSE, 1),
         ($2, 'Obsidian Beta',  'BETA-002',  $3, $4::jsonb, $5, 0, $5, $6, FALSE, 1)
       ON CONFLICT (campaign_id) DO NOTHING`,
      [SEED_CAMPAIGNS.alpha, SEED_CAMPAIGNS.beta, WARGAME_SCHEMA_VERSION, worldConfig, nowMs, clockSpeedMultiplier]
    );

    const players = [
      { campaignId: SEED_CAMPAIGNS.alpha, playerId: 'player_a', accountId: accountAId, houseName: 'House Aldric' },
      { campaignId: SEED_CAMPAIGNS.alpha, playerId: 'player_b', accountId: accountBId, houseName: 'House Lyra' },
      { campaignId: SEED_CAMPAIGNS.beta, playerId: 'player_a_beta', accountId: accountAId, houseName: 'House Aldric (Beta)' },
      { campaignId: SEED_CAMPAIGNS.beta, playerId: 'player_b_beta', accountId: accountBId, houseName: 'House Lyra (Beta)' }
    ];

    for (const p of players) {
      await client.query(
        `INSERT INTO campaign_players (
           campaign_id, player_id, account_id, house_name, status,
           construction_queue, progression, tasks, next_event_seq, next_job_seq, version
         ) VALUES ($1, $2, $3, $4, 'active', '[]'::jsonb, '{}'::jsonb, '{}'::jsonb, 1, 1, 1)
         ON CONFLICT (campaign_id, player_id) DO UPDATE
           SET account_id = EXCLUDED.account_id,
               status = 'active'`,
        [p.campaignId, p.playerId, p.accountId, p.houseName]
      );
    }

    const cities = [
      _buildInitialCityRow(SEED_CAMPAIGNS.alpha, 'city_a1', 'player_a', 'Ironhaven', 10, 10, {
        wood: 600, stone: 500, gold: 800, food: 400, water: 300, ore: 120
      }),
      _buildInitialCityRow(SEED_CAMPAIGNS.alpha, 'city_a2', 'player_a', 'Frostwatch', 16, 12, {
        wood: 350, stone: 300, gold: 500, food: 250, water: 200, ore: 80
      }),
      _buildInitialCityRow(SEED_CAMPAIGNS.alpha, 'city_b1', 'player_b', 'Sunspire', 28, 18, {
        wood: 600, stone: 500, gold: 800, food: 400, water: 300, ore: 120
      }),
      _buildInitialCityRow(SEED_CAMPAIGNS.beta, 'city_beta_a1', 'player_a_beta', 'Deepforge', 12, 14, {
        wood: 600, stone: 500, gold: 800, food: 400, water: 300, ore: 120
      }),
      _buildInitialCityRow(SEED_CAMPAIGNS.beta, 'city_beta_b1', 'player_b_beta', 'Cinderkeep', 24, 20, {
        wood: 600, stone: 500, gold: 800, food: 400, water: 300, ore: 120
      })
    ];

    for (const c of cities) {
      await client.query(
        `INSERT INTO cities (
           campaign_id, city_id, owner_player_id, name, x, y, level,
           founded_at_sim_ms, civic_instance_id, stockpile, buildings, plots,
           population, storage_meta, version
         ) VALUES ($1, $2, $3, $4, $5, $6, 1, 0, $7, $8::jsonb, $9::jsonb, $10::jsonb, $11::jsonb, $12::jsonb, 1)
         ON CONFLICT (campaign_id, city_id) DO NOTHING`,
        [
          c.campaignId,
          c.cityId,
          c.ownerPlayerId,
          c.name,
          c.x,
          c.y,
          c.civicInstanceId,
          JSON.stringify(c.stockpile),
          JSON.stringify(c.buildings),
          JSON.stringify(c.plots),
          JSON.stringify(c.population),
          JSON.stringify(c.storageMeta)
        ]
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  return {
    accountAId,
    accountBId,
    campaigns: [SEED_CAMPAIGNS.alpha, SEED_CAMPAIGNS.beta]
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const isTest = process.argv.includes('--test');
  const reset = process.argv.includes('--reset');
  const config = getServerConfig({ useTestDb: isTest });
  const { pool } = createDbPool(config.databaseUrl);
  const auth = createAuthInstance({ pool, config });
  try {
    const res = await seedFixtures({ pool, auth, reset });
    console.log(
      `Seed complete (${isTest ? 'test' : 'dev'}${reset ? ', reset' : ''}): ` +
      `accountA=${SEED_FIXTURE_ACCOUNTS.accountA.email}, accountB=${SEED_FIXTURE_ACCOUNTS.accountB.email}, ` +
      `campaigns=${res.campaigns.join(', ')}`
    );
  } finally {
    await pool.end();
  }
}
