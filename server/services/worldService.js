// Authoritative Shared World, Location/Cache, Per-Player Fog of War & 3-Tier Projection Service (AT-F04.3A)
// Separates immutable shared geography (campaign_worlds), independently lockable locations/threats/units,
// and strictly player-scoped fog & last-known snapshots (player_world_visibility).

import {
  OVERWORLD_MAP_W,
  OVERWORLD_MAP_H,
  CITY_VISION_RADIUS
} from '../../src/wargame/constants.js';
import {
  OW_TERRAIN_PLAINS,
  OW_TERRAIN_MOUNTAINS,
  OW_TERRAIN_WATER,
  OVERWORLD_TERRAIN_DEFS
} from '../../src/wargame/data/terrain.js';
import {
  getHexesInRange,
  getHexDistance,
  isInOverworldBounds
} from '../../src/wargame/engine/hexSpatial.js';
import {
  generateOverworldMap,
  isOverworldTilePassable
} from '../../src/wargame/engine/pathfinding.js';
import { createSeededRng, hashSeedString } from '../../src/engine/rng.js';

export const WORLD_GEN_VERSION = 1;
export const PERSONAL_CACHE_GRANT_KEY = 'personal_caches_v1';

// ---------------------------------------------------------------------------
// 1. Compact Bitset Fog Helpers (2,240 hexes = 280 bytes)
// ---------------------------------------------------------------------------
export function createEmptyExploredBitmap(width, height) {
  const byteLen = Math.ceil((width * height) / 8);
  return Buffer.alloc(byteLen, 0);
}

export function isHexExploredInBitmap(bitmap, width, x, y) {
  if (!bitmap || x < 0 || y < 0 || x >= width) return false;
  const idx = y * width + x;
  const byteIdx = idx >> 3;
  if (byteIdx >= bitmap.length) return false;
  return Boolean((bitmap[byteIdx] & (1 << (idx & 7))) !== 0);
}

export function setHexExploredInBitmap(bitmap, width, x, y) {
  if (!bitmap || x < 0 || y < 0 || x >= width) return false;
  const idx = y * width + x;
  const byteIdx = idx >> 3;
  if (byteIdx >= bitmap.length) return false;
  const mask = 1 << (idx & 7);
  if ((bitmap[byteIdx] & mask) !== 0) return false;
  bitmap[byteIdx] |= mask;
  return true;
}

export function countExploredHexesInBitmap(bitmap, width, height) {
  if (!bitmap) return 0;
  let count = 0;
  const total = width * height;
  for (let idx = 0; idx < total; idx++) {
    const byteIdx = idx >> 3;
    if (byteIdx < bitmap.length && (bitmap[byteIdx] & (1 << (idx & 7))) !== 0) {
      count++;
    }
  }
  return count;
}

export function resolveCityVisionRadius(campaignRow) {
  const wc = (campaignRow && campaignRow.world_config) || {};
  const configured = Number(wc.cityVisionRadius);
  if (Number.isInteger(configured) && configured >= 1 && configured <= 12) {
    return configured;
  }
  return CITY_VISION_RADIUS || 5;
}

export function computeCurrentVisibilitySet({ width, height, ownedCities, ownedUnits, cityVisionRadius }) {
  const visSet = new Set();
  const owStub = { width, height };
  const cRad = Number.isInteger(cityVisionRadius) ? cityVisionRadius : (CITY_VISION_RADIUS || 5);

  const cities = Array.isArray(ownedCities) ? ownedCities : [];
  for (let i = 0; i < cities.length; i++) {
    const c = cities[i];
    if (!c) continue;
    const cx = Number(c.x);
    const cy = Number(c.y);
    const hexes = getHexesInRange(cx, cy, cRad, owStub);
    for (let h = 0; h < hexes.length; h++) {
      visSet.add(hexes[h].x + ',' + hexes[h].y);
    }
  }

  const units = Array.isArray(ownedUnits) ? ownedUnits : [];
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (!u || u.alive === false) continue;
    const ux = Number(u.x);
    const uy = Number(u.y);
    const uRad = Number(u.vision_radius !== undefined ? u.vision_radius : (u.visionRadius || 4));
    const hexes = getHexesInRange(ux, uy, uRad, owStub);
    for (let h = 0; h < hexes.length; h++) {
      visSet.add(hexes[h].x + ',' + hexes[h].y);
    }
  }

  return visSet;
}

export async function ensureCityFootprintClaimsBackfilled(client, campaignId) {
  await client.query(
    `INSERT INTO world_footprint_claims (
       campaign_id, claim_id, claim_kind, owner_player_id, city_id,
       center_x, center_y, footprint_radius, city_name, start_sim_time_ms
     )
     SELECT
       c.campaign_id,
       'claim_city_' || c.city_id,
       'city',
       c.owner_player_id,
       c.city_id,
       c.x,
       c.y,
       0,
       c.name,
       COALESCE(c.founded_at_sim_ms, 0)
     FROM cities c
     WHERE c.campaign_id = $1
       AND NOT EXISTS (
         SELECT 1 FROM world_footprint_claims wfc
         WHERE wfc.campaign_id = c.campaign_id
           AND wfc.claim_kind = 'city'
           AND wfc.city_id = c.city_id
       )
     ON CONFLICT DO NOTHING`,
    [campaignId]
  );
  await client.query(
    `INSERT INTO world_footprint_tiles (campaign_id, x, y, claim_id, owner_player_id)
     SELECT
       c.campaign_id,
       c.x,
       c.y,
       wfc.claim_id,
       c.owner_player_id
     FROM cities c
     JOIN world_footprint_claims wfc
       ON wfc.campaign_id = c.campaign_id
      AND wfc.claim_kind = 'city'
      AND wfc.city_id = c.city_id
     WHERE c.campaign_id = $1
     ON CONFLICT (campaign_id, x, y) DO NOTHING`,
    [campaignId]
  );
}

// ---------------------------------------------------------------------------
// 2. Deterministic Shared Campaign World Initialization & Safe Backfill
// ---------------------------------------------------------------------------
export async function ensureCampaignWorldInitialized(client, campaignRow) {
  const campaignId = campaignRow.campaign_id;
  const existing = await client.query('SELECT * FROM campaign_worlds WHERE campaign_id = $1', [campaignId]);
  if (existing.rowCount > 0) {
    return existing.rows[0];
  }

  const width = OVERWORLD_MAP_W || 56;
  const height = OVERWORLD_MAP_H || 40;
  const seedCode = String(campaignRow.seed_code || 'STAR-7777');
  const generated = generateOverworldMap(width, height, seedCode);
  const tiles = generated.tiles;

  // Inspect existing cities in this campaign to preserve 100% of existing player assets
  const existingCitiesRes = await client.query(
    'SELECT city_id, owner_player_id, name, x, y, founded_at_sim_ms FROM cities WHERE campaign_id = $1 ORDER BY city_id ASC',
    [campaignId]
  );
  const occupiedByCity = new Set();
  for (let i = 0; i < existingCitiesRes.rows.length; i++) {
    const c = existingCitiesRes.rows[i];
    const cx = Number(c.x);
    const cy = Number(c.y);
    if (!isInOverworldBounds({ width, height }, cx, cy)) {
      throw new Error(`Existing city ${c.city_id} has out-of-bounds coordinates (${cx}, ${cy}) for ${width}x${height} world.`);
    }
    const key = cx + ',' + cy;
    if (occupiedByCity.has(key)) {
      throw new Error(`Duplicate city coordinates detected at (${cx}, ${cy}) in campaign ${campaignId}.`);
    }
    occupiedByCity.add(key);
    // Safely coerce impassable generated terrain under an existing valid city to passable/buildable plains
    const tId = tiles[cy][cx];
    const tDef = OVERWORLD_TERRAIN_DEFS[tId];
    if (!tDef || !tDef.passable || !tDef.buildable) {
      tiles[cy][cx] = OW_TERRAIN_PLAINS;
    }
  }

  // Insert immutable shared geography (ON CONFLICT DO NOTHING handles concurrent first-access cleanly)
  await client.query(
    `INSERT INTO campaign_worlds (campaign_id, width, height, seed_code, spawn_x, spawn_y, terrain_grid, world_gen_version)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
     ON CONFLICT (campaign_id) DO NOTHING`,
    [campaignId, width, height, seedCode, generated.spawnX, generated.spawnY, JSON.stringify(tiles), WORLD_GEN_VERSION]
  );

  // Register existing cities in world_footprint_claims + world_footprint_tiles (AT-F04.3B foundation)
  for (let i = 0; i < existingCitiesRes.rows.length; i++) {
    const c = existingCitiesRes.rows[i];
    const claimId = 'claim_city_' + c.city_id;
    await client.query(
      `INSERT INTO world_footprint_claims (
         campaign_id, claim_id, claim_kind, owner_player_id, city_id, center_x, center_y, footprint_radius, city_name, start_sim_time_ms
       ) VALUES ($1, $2, 'city', $3, $4, $5, $6, 0, $7, $8)
       ON CONFLICT (campaign_id, claim_id) DO NOTHING`,
      [campaignId, claimId, c.owner_player_id, c.city_id, Number(c.x), Number(c.y), c.name, Number(c.founded_at_sim_ms || 0)]
    );
    await client.query(
      `INSERT INTO world_footprint_tiles (campaign_id, x, y, claim_id, owner_player_id)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (campaign_id, x, y) DO NOTHING`,
      [campaignId, Number(c.x), Number(c.y), claimId, c.owner_player_id]
    );
  }

  // Seed world-level locations (A: world_consumable resource caches + C: persistent_shared POIs)
  const occupiedLocations = new Set(occupiedByCity);
  const pois = Array.isArray(generated.pois) ? generated.pois : [];
  for (let i = 0; i < pois.length; i++) {
    const p = pois[i];
    const pKey = p.x + ',' + p.y;
    if (occupiedLocations.has(pKey)) continue; // Never collide with an existing city
    occupiedLocations.add(pKey);
    const isConsumableCache = p.type === 'resource_cache';
    const scope = isConsumableCache ? 'world_consumable' : 'persistent_shared';
    const rewardSpec = isConsumableCache
      ? { kind: 'resources', resources: p.yield || { wood: 35, stone: 25, food: 20 } }
      : (p.yield ? { kind: 'resources', resources: p.yield } : {});
    const metadata = {
      dungeonId: p.dungeonId || null,
      profileId: p.profileId || null,
      recommendedLevel: p.recommendedLevel || null,
      accentColor: p.accentColor || null
    };
    await client.query(
      `INSERT INTO world_locations (
         campaign_id, location_id, location_scope, location_type, owner_player_id,
         name, x, y, depleted, reward_spec, metadata
       ) VALUES ($1, $2, $3, $4, NULL, $5, $6, $7, FALSE, $8::jsonb, $9::jsonb)
       ON CONFLICT (campaign_id, location_id) DO NOTHING`,
      [campaignId, p.id, scope, p.type, p.name, p.x, p.y, JSON.stringify(rewardSpec), JSON.stringify(metadata)]
    );
  }

  // Seed one additional deterministic shared world_consumable cache near an accessible frontier midpoint
  // (so multi-player campaigns always have a shared cache within reachable distance of existing cities)
  const owView = { width, height, tiles };
  const anchorX = existingCitiesRes.rows.length >= 2
    ? Math.floor((Number(existingCitiesRes.rows[0].x) + Number(existingCitiesRes.rows[1].x)) / 2)
    : Math.max(2, generated.spawnX + 2);
  const anchorY = existingCitiesRes.rows.length >= 2
    ? Math.floor((Number(existingCitiesRes.rows[0].y) + Number(existingCitiesRes.rows[1].y)) / 2)
    : generated.spawnY;
  const sharedPos = _findNearestFreePassableHex(owView, anchorX, anchorY, occupiedLocations, 8);
  if (sharedPos) {
    occupiedLocations.add(sharedPos.x + ',' + sharedPos.y);
    await client.query(
      `INSERT INTO world_locations (
         campaign_id, location_id, location_scope, location_type, owner_player_id,
         name, x, y, depleted, reward_spec, metadata
       ) VALUES ($1, 'world_cache_frontier_1', 'world_consumable', 'resource_cache', NULL,
                 'Shared Frontier Supply Cache', $2, $3, FALSE,
                 '{"kind":"resources","resources":{"wood":40,"stone":30,"food":25}}'::jsonb,
                 '{"provisionalSeed":true}'::jsonb)
       ON CONFLICT (campaign_id, location_id) DO NOTHING`,
      [campaignId, sharedPos.x, sharedPos.y]
    );
  }

  // Seed shared threats (hostiles & military targets) avoiding cities and locations
  const hostiles = Array.isArray(generated.hostiles) ? generated.hostiles : [];
  for (let i = 0; i < hostiles.length; i++) {
    const h = hostiles[i];
    const hKey = h.x + ',' + h.y;
    if (occupiedLocations.has(hKey)) continue;
    occupiedLocations.add(hKey);
    await client.query(
      `INSERT INTO world_threats (
         campaign_id, threat_id, threat_kind, archetype_id, name, x, y, status, alive, metadata
       ) VALUES ($1, $2, 'hostile', $3, $4, $5, $6, 'active', TRUE, $7::jsonb)
       ON CONFLICT (campaign_id, threat_id) DO NOTHING`,
      [
        campaignId,
        h.id,
        h.archetypeId || 'raider_pack',
        h.name,
        h.x,
        h.y,
        JSON.stringify({ icon: h.icon, color: h.color, level: h.level, power: h.power, maxHp: h.maxHp })
      ]
    );
  }

  const mTargets = Array.isArray(generated.militaryTargets) ? generated.militaryTargets : [];
  for (let i = 0; i < mTargets.length; i++) {
    const mt = mTargets[i];
    const mKey = mt.x + ',' + mt.y;
    if (occupiedLocations.has(mKey)) continue;
    occupiedLocations.add(mKey);
    await client.query(
      `INSERT INTO world_threats (
         campaign_id, threat_id, threat_kind, archetype_id, name, x, y, status, alive, metadata
       ) VALUES ($1, $2, 'military_target', $3, $4, $5, $6, 'active', TRUE, $7::jsonb)
       ON CONFLICT (campaign_id, threat_id) DO NOTHING`,
      [
        campaignId,
        mt.id,
        mt.archetypeId || 'raider_blockade',
        mt.name,
        mt.x,
        mt.y,
        JSON.stringify({
          icon: mt.icon || '⚔️',
          accentColor: mt.accentColor || '#ef4444',
          clearedColor: mt.clearedColor || '#34d399',
          enemyPower: mt.enemyPower || 100,
          enemyLabel: mt.enemyLabel || 'Hostile Force',
          desc: mt.desc || '',
          blocksAccess: Array.isArray(mt.blocksAccess) ? mt.blocksAccess : []
        })
      ]
    );
  }

  const finalRes = await client.query('SELECT * FROM campaign_worlds WHERE campaign_id = $1', [campaignId]);
  return finalRes.rows[0];
}

function _findNearestFreePassableHex(owView, centerX, centerY, occupiedSet, maxRadius) {
  const candidates = getHexesInRange(centerX, centerY, maxRadius || 8, owView).sort((a, b) => {
    const da = getHexDistance(a.x, a.y, centerX, centerY);
    const db = getHexDistance(b.x, b.y, centerX, centerY);
    if (da !== db) return da - db;
    if (a.y !== b.y) return a.y - b.y;
    return a.x - b.x;
  });
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (c.x <= 0 || c.y <= 0 || c.x >= owView.width - 1 || c.y >= owView.height - 1) continue;
    if (occupiedSet.has(c.x + ',' + c.y)) continue;
    if (!isOverworldTilePassable(owView, c.x, c.y)) continue;
    return c;
  }
  return null;
}

// ---------------------------------------------------------------------------
// 3. Per-Player Visibility Initialization & One-Time Personal Cache Seeding (D-01)
// ---------------------------------------------------------------------------
export async function ensurePlayerWorldInitialized(client, { campaignRow, playerId, worldRow, ownedCities, ownedUnits }) {
  const campaignId = campaignRow.campaign_id;
  const width = Number(worldRow.width);
  const height = Number(worldRow.height);
  const cityVisionRadius = resolveCityVisionRadius(campaignRow);

  // 3a. Ensure player_world_visibility row exists
  const visCheck = await client.query(
    'SELECT campaign_id FROM player_world_visibility WHERE campaign_id = $1 AND player_id = $2',
    [campaignId, playerId]
  );
  if (visCheck.rowCount === 0) {
    const bitmap = createEmptyExploredBitmap(width, height);
    const visSet = computeCurrentVisibilitySet({ width, height, ownedCities, ownedUnits, cityVisionRadius });
    if (visSet.size === 0) {
      // 0-city player without units yet: reveal initial radius around world spawn
      const spawnHexes = getHexesInRange(Number(worldRow.spawn_x), Number(worldRow.spawn_y), 4, { width, height });
      for (let i = 0; i < spawnHexes.length; i++) {
        setHexExploredInBitmap(bitmap, width, spawnHexes[i].x, spawnHexes[i].y);
      }
    } else {
      for (const key of visSet) {
        const parts = key.split(',');
        setHexExploredInBitmap(bitmap, width, Number(parts[0]), Number(parts[1]));
      }
    }
    await client.query(
      `INSERT INTO player_world_visibility (campaign_id, player_id, explored_bitmap, last_known_cities, last_known_locations, last_known_threats, version)
       VALUES ($1, $2, $3, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, 1)
       ON CONFLICT (campaign_id, player_id) DO NOTHING`,
      [campaignId, playerId, bitmap]
    );
  }

  // 3b. Deterministic one-time personal resource cache seeding (B: player_consumable)
  // Gated by player_location_grants PK so reconnects, restarts, switches & new cities NEVER duplicate caches.
  const grantInsert = await client.query(
    `INSERT INTO player_location_grants (campaign_id, player_id, grant_key, seed_version, metadata)
     VALUES ($1, $2, $3, 1, '{"provisionalSeed":true}'::jsonb)
     ON CONFLICT (campaign_id, player_id, grant_key) DO NOTHING
     RETURNING grant_key`,
    [campaignId, playerId, PERSONAL_CACHE_GRANT_KEY]
  );

  if (grantInsert.rowCount > 0) {
    const owView = { width, height, tiles: worldRow.terrain_grid };
    const anchorX = ownedCities.length > 0 ? Number(ownedCities[0].x) : Number(worldRow.spawn_x);
    const anchorY = ownedCities.length > 0 ? Number(ownedCities[0].y) : Number(worldRow.spawn_y);

    // Avoid colliding with cities, existing locations (world or other personal), or threats
    const occupied = new Set();
    const allCitiesRes = await client.query('SELECT x, y FROM cities WHERE campaign_id = $1', [campaignId]);
    for (const r of allCitiesRes.rows) occupied.add(Number(r.x) + ',' + Number(r.y));
    const allLocRes = await client.query('SELECT x, y FROM world_locations WHERE campaign_id = $1', [campaignId]);
    for (const r of allLocRes.rows) occupied.add(Number(r.x) + ',' + Number(r.y));
    const allThreatRes = await client.query('SELECT x, y FROM world_threats WHERE campaign_id = $1', [campaignId]);
    for (const r of allThreatRes.rows) occupied.add(Number(r.x) + ',' + Number(r.y));

    const rng = createSeededRng(hashSeedString(`${worldRow.seed_code}:${playerId}:${PERSONAL_CACHE_GRANT_KEY}`, 911));
    const desiredOffsets = [
      { dx: 2, dy: 0 },
      { dx: -2, dy: 1 }
    ];
    for (let idx = 0; idx < desiredOffsets.length; idx++) {
      const jitterX = Math.floor(rng() * 2);
      const desiredX = Math.max(2, Math.min(width - 3, anchorX + desiredOffsets[idx].dx + jitterX));
      const desiredY = Math.max(2, Math.min(height - 3, anchorY + desiredOffsets[idx].dy));
      const pos = _findNearestFreePassableHex(owView, desiredX, desiredY, occupied, 6);
      if (!pos) continue;
      occupied.add(pos.x + ',' + pos.y);
      const locId = `personal_cache_${playerId}_${idx + 1}`;
      const rewardSpec = idx === 0
        ? { kind: 'resources', resources: { wood: 35, stone: 25, food: 20 } }
        : { kind: 'resources', resources: { wood: 25, stone: 20, gold: 20 } };
      await client.query(
        `INSERT INTO world_locations (
           campaign_id, location_id, location_scope, location_type, owner_player_id,
           name, x, y, depleted, reward_spec, metadata
         ) VALUES ($1, $2, 'player_consumable', 'resource_cache', $3, $4, $5, $6, FALSE, $7::jsonb, '{"provisionalSeed":true}'::jsonb)
         ON CONFLICT (campaign_id, location_id) DO NOTHING`,
        [
          campaignId,
          locId,
          playerId,
          idx === 0 ? 'Personal Pioneer Cache' : 'Personal Scout Stash',
          pos.x,
          pos.y,
          JSON.stringify(rewardSpec)
        ]
      );
    }
  }
}

// ---------------------------------------------------------------------------
// 4. Visibility Refresh & Persisted Last-Known Snapshots (D-02 & D-03)
// ---------------------------------------------------------------------------
export async function refreshPlayerVisibilityInTx(client, {
  campaignRow,
  playerId,
  worldRow,
  ownedCities,
  ownedUnits,
  simTimeMs
}) {
  const campaignId = campaignRow.campaign_id;
  const width = Number(worldRow.width);
  const height = Number(worldRow.height);
  const cityVisionRadius = resolveCityVisionRadius(campaignRow);

  const visRes = await client.query(
    'SELECT * FROM player_world_visibility WHERE campaign_id = $1 AND player_id = $2 FOR UPDATE',
    [campaignId, playerId]
  );
  if (visRes.rowCount === 0) {
    return null;
  }
  const visRow = visRes.rows[0];
  const bitmap = Buffer.from(visRow.explored_bitmap);
  const lastKnownCities = Object.assign({}, visRow.last_known_cities || {});
  const lastKnownLocations = Object.assign({}, visRow.last_known_locations || {});
  const lastKnownThreats = Object.assign({}, visRow.last_known_threats || {});

  const currentVis = computeCurrentVisibilitySet({ width, height, ownedCities, ownedUnits, cityVisionRadius });
  let dirty = false;

  for (const key of currentVis) {
    const parts = key.split(',');
    if (setHexExploredInBitmap(bitmap, width, Number(parts[0]), Number(parts[1]))) {
      dirty = true;
    }
  }

  // Update persisted last-known foreign cities ONLY when their tile is currently visible (D-03)
  const foreignCitiesRes = await client.query(
    'SELECT city_id, owner_player_id, name, x, y, level FROM cities WHERE campaign_id = $1 AND owner_player_id <> $2',
    [campaignId, playerId]
  );
  for (let i = 0; i < foreignCitiesRes.rows.length; i++) {
    const fc = foreignCitiesRes.rows[i];
    const key = Number(fc.x) + ',' + Number(fc.y);
    if (!currentVis.has(key)) continue;
    const snap = {
      id: fc.city_id,
      name: fc.name,
      x: Number(fc.x),
      y: Number(fc.y),
      level: Number(fc.level || 1),
      ownerPlayerId: fc.owner_player_id,
      observedAtSimMs: Number(simTimeMs || 0)
    };
    const prev = lastKnownCities[fc.city_id];
    if (!prev || prev.name !== snap.name || prev.level !== snap.level || prev.ownerPlayerId !== snap.ownerPlayerId || prev.x !== snap.x || prev.y !== snap.y) {
      lastKnownCities[fc.city_id] = snap;
      dirty = true;
    }
  }

  // Update persisted last-known locations ONLY when currently visible (and strictly owned or shared)
  const locsRes = await client.query(
    `SELECT location_id, location_scope, location_type, owner_player_id, name, x, y, depleted, metadata
     FROM world_locations
     WHERE campaign_id = $1 AND (location_scope <> 'player_consumable' OR owner_player_id = $2)`,
    [campaignId, playerId]
  );
  for (let i = 0; i < locsRes.rows.length; i++) {
    const loc = locsRes.rows[i];
    const key = Number(loc.x) + ',' + Number(loc.y);
    if (!currentVis.has(key)) continue;
    const snap = {
      id: loc.location_id,
      scope: loc.location_scope,
      type: loc.location_type,
      name: loc.name,
      x: Number(loc.x),
      y: Number(loc.y),
      depleted: Boolean(loc.depleted),
      dungeonId: (loc.metadata && loc.metadata.dungeonId) || null,
      profileId: (loc.metadata && loc.metadata.profileId) || null,
      observedAtSimMs: Number(simTimeMs || 0)
    };
    const prev = lastKnownLocations[loc.location_id];
    if (!prev || prev.depleted !== snap.depleted || prev.name !== snap.name) {
      lastKnownLocations[loc.location_id] = snap;
      dirty = true;
    }
  }

  // Update persisted last-known military targets ONLY when their tile is currently visible (D-01 / D-02)
  // Never store clearing player/army identity in last_known_threats; only authorized observed state.
  const mThreatsRes = await client.query(
    `SELECT threat_id, threat_kind, archetype_id, name, x, y, status, alive, cleared_at_sim_ms, metadata
     FROM world_threats
     WHERE campaign_id = $1 AND threat_kind = 'military_target'
     ORDER BY threat_id ASC`,
    [campaignId]
  );
  for (let i = 0; i < mThreatsRes.rows.length; i++) {
    const th = mThreatsRes.rows[i];
    const key = Number(th.x) + ',' + Number(th.y);
    if (!currentVis.has(key)) continue;
    const meta = th.metadata || {};
    const blocksAccess = Array.isArray(meta.blocksAccess) ? meta.blocksAccess : [];
    const snap = {
      id: th.threat_id,
      threatKind: 'military_target',
      archetypeId: th.archetype_id,
      name: th.name,
      icon: meta.icon || '⚔️',
      accentColor: meta.accentColor || '#ef4444',
      clearedColor: meta.clearedColor || '#34d399',
      enemyPower: Number(meta.enemyPower || 100),
      enemyLabel: meta.enemyLabel || 'Hostile Force',
      desc: meta.desc || '',
      blocksAccess,
      status: th.status || 'active',
      x: Number(th.x),
      y: Number(th.y),
      clearedAtSimMs: (th.status === 'cleared' && th.cleared_at_sim_ms !== null && th.cleared_at_sim_ms !== undefined)
        ? Number(th.cleared_at_sim_ms)
        : null,
      observedAtSimMs: Number(simTimeMs || 0)
    };
    const prev = lastKnownThreats[th.threat_id];
    const prevBlocksJson = prev ? JSON.stringify(prev.blocksAccess || []) : '';
    const nextBlocksJson = JSON.stringify(blocksAccess);
    if (
      !prev ||
      prev.status !== snap.status ||
      prev.name !== snap.name ||
      prev.enemyPower !== snap.enemyPower ||
      prev.desc !== snap.desc ||
      prevBlocksJson !== nextBlocksJson
    ) {
      lastKnownThreats[th.threat_id] = snap;
      dirty = true;
    }
  }

  let version = Number(visRow.version || 1);
  if (dirty) {
    version += 1;
    await client.query(
      `UPDATE player_world_visibility
       SET explored_bitmap = $3,
           last_known_cities = $4::jsonb,
           last_known_locations = $5::jsonb,
           last_known_threats = $6::jsonb,
           version = $7,
           updated_at = NOW()
       WHERE campaign_id = $1 AND player_id = $2`,
      [campaignId, playerId, bitmap, JSON.stringify(lastKnownCities), JSON.stringify(lastKnownLocations), JSON.stringify(lastKnownThreats), version]
    );
  }

  return {
    bitmap,
    currentVis,
    lastKnownCities,
    lastKnownLocations,
    lastKnownThreats,
    foragedHexes: Object.assign({}, visRow.foraged_hexes || {}),
    version
  };
}

// ---------------------------------------------------------------------------
// 5. Strict 3-Tier Server-Authoritative Overworld Projection (Zero Fog Leaks)
// ---------------------------------------------------------------------------
export async function buildAuthoritativeOverworldProjection(client, {
  campaignRow,
  playerId,
  simTimeMs
}) {
  const campaignId = campaignRow.campaign_id;
  const worldRow = await ensureCampaignWorldInitialized(client, campaignRow);

  const ownedCitiesRes = await client.query(
    'SELECT city_id, owner_player_id, name, x, y, level FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC',
    [campaignId, playerId]
  );
  const ownedUnitsRes = await client.query(
    'SELECT * FROM world_units WHERE campaign_id = $1 AND owner_player_id = $2 AND alive = TRUE ORDER BY unit_id ASC',
    [campaignId, playerId]
  );

  await ensurePlayerWorldInitialized(client, {
    campaignRow,
    playerId,
    worldRow,
    ownedCities: ownedCitiesRes.rows,
    ownedUnits: ownedUnitsRes.rows
  });

  const visState = await refreshPlayerVisibilityInTx(client, {
    campaignRow,
    playerId,
    worldRow,
    ownedCities: ownedCitiesRes.rows,
    ownedUnits: ownedUnitsRes.rows,
    simTimeMs
  });

  const width = Number(worldRow.width);
  const height = Number(worldRow.height);
  const terrainGrid = worldRow.terrain_grid;
  const { bitmap, currentVis, lastKnownCities, lastKnownLocations, lastKnownThreats, foragedHexes, version: visibilityVersion } = visState;

  // 5a. 3-tier redacted tile grid (unexplored -> terrainId: null)
  const tiles = [];
  let exploredCount = 0;
  let visibleCount = 0;
  for (let y = 0; y < height; y++) {
    const row = [];
    const tRow = terrainGrid[y] || [];
    for (let x = 0; x < width; x++) {
      const isVis = currentVis.has(x + ',' + y);
      const isExp = isVis || isHexExploredInBitmap(bitmap, width, x, y);
      if (isVis) visibleCount++;
      if (isExp) exploredCount++;
      row.push({
        x,
        y,
        visibility: isVis ? 'visible' : (isExp ? 'explored' : 'unexplored'),
        terrainId: isExp ? (tRow[x] !== undefined ? tRow[x] : null) : null
      });
    }
    tiles.push(row);
  }

  // 5b. Cities: owned cities (live) + foreign cities (live ONLY if currently visible; else ONLY persisted last_known_cities!)
  const citiesOut = [];
  for (const oc of ownedCitiesRes.rows) {
    citiesOut.push({
      id: oc.city_id,
      name: oc.name,
      x: Number(oc.x),
      y: Number(oc.y),
      level: Number(oc.level || 1),
      ownerPlayerId: oc.owner_player_id,
      isOwned: true,
      visibility: 'visible'
    });
  }

  const foreignLiveRes = await client.query(
    'SELECT city_id, owner_player_id, name, x, y, level FROM cities WHERE campaign_id = $1 AND owner_player_id <> $2 ORDER BY city_id ASC',
    [campaignId, playerId]
  );
  const emittedForeignCityIds = new Set();
  for (const fc of foreignLiveRes.rows) {
    const key = Number(fc.x) + ',' + Number(fc.y);
    if (currentVis.has(key)) {
      emittedForeignCityIds.add(fc.city_id);
      citiesOut.push({
        id: fc.city_id,
        name: fc.name,
        x: Number(fc.x),
        y: Number(fc.y),
        level: Number(fc.level || 1),
        ownerPlayerId: fc.owner_player_id,
        isOwned: false,
        visibility: 'visible'
      });
    }
  }
  for (const lkId of Object.keys(lastKnownCities)) {
    if (emittedForeignCityIds.has(lkId)) continue;
    const lk = lastKnownCities[lkId];
    if (!lk) continue;
    // Only emit on explored (non-visible) hexes — never live foreign updates!
    if (isHexExploredInBitmap(bitmap, width, Number(lk.x), Number(lk.y))) {
      citiesOut.push({
        id: lk.id,
        name: lk.name,
        x: Number(lk.x),
        y: Number(lk.y),
        level: Number(lk.level || 1),
        ownerPlayerId: lk.ownerPlayerId,
        isOwned: false,
        visibility: 'explored',
        observedAtSimMs: Number(lk.observedAtSimMs || 0)
      });
    }
  }

  // 5c. Locations: strictly owned personal caches + shared locations (live if visible; else persisted last-known!)
  const locsOut = [];
  const liveLocRes = await client.query(
    `SELECT location_id, location_scope, location_type, owner_player_id, name, x, y, depleted, reward_spec, metadata
     FROM world_locations
     WHERE campaign_id = $1 AND (location_scope <> 'player_consumable' OR owner_player_id = $2)
     ORDER BY location_id ASC`,
    [campaignId, playerId]
  );
  const emittedLocIds = new Set();
  for (const loc of liveLocRes.rows) {
    const key = Number(loc.x) + ',' + Number(loc.y);
    if (currentVis.has(key)) {
      emittedLocIds.add(loc.location_id);
      locsOut.push({
        id: loc.location_id,
        scope: loc.location_scope,
        type: loc.location_type,
        isPersonal: loc.location_scope === 'player_consumable',
        name: loc.name,
        x: Number(loc.x),
        y: Number(loc.y),
        depleted: Boolean(loc.depleted),
        visibility: 'visible',
        dungeonId: (loc.metadata && loc.metadata.dungeonId) || null,
        profileId: (loc.metadata && loc.metadata.profileId) || null
      });
    }
  }
  for (const lkId of Object.keys(lastKnownLocations)) {
    if (emittedLocIds.has(lkId)) continue;
    const lk = lastKnownLocations[lkId];
    if (!lk) continue;
    if (isHexExploredInBitmap(bitmap, width, Number(lk.x), Number(lk.y))) {
      locsOut.push({
        id: lk.id,
        scope: lk.scope,
        type: lk.type,
        isPersonal: lk.scope === 'player_consumable',
        name: lk.name,
        x: Number(lk.x),
        y: Number(lk.y),
        depleted: Boolean(lk.depleted),
        visibility: 'explored',
        dungeonId: lk.dungeonId || null,
        profileId: lk.profileId || null,
        observedAtSimMs: Number(lk.observedAtSimMs || 0)
      });
    }
  }

  // 5d. Units: owned alive units (full state) + foreign alive units STRICTLY on currently visible tiles (public exterior ONLY!)
  const unitsOut = [];
  for (const u of ownedUnitsRes.rows) {
    if (u.reintegrated) continue;
    const baseUnit = {
      id: u.unit_id,
      ownerPlayerId: u.owner_player_id,
      isOwned: true,
      originCityId: u.origin_city_id || null,
      homeCityId: u.origin_city_id || null,
      unitType: u.unit_type,
      isExpansionUnit: Boolean(u.is_expansion_unit),
      name: u.name,
      shortName: u.short_name,
      x: Number(u.x),
      y: Number(u.y),
      hp: Number(u.hp),
      maxHp: Number(u.max_hp),
      visionRadius: Number(u.vision_radius),
      speedMultiplier: Number(u.speed_multiplier),
      status: u.status,
      alive: true,
      marchPlan: u.march_plan || null,
      establishmentPlan: u.establishment_plan || null
    };
    if (u.unit_type === 'army') {
      baseUnit.displayNumber = u.display_number !== null && u.display_number !== undefined ? Number(u.display_number) : null;
      baseUnit.stayDeployed = Boolean(u.stay_deployed);
      baseUnit.troopGroups = Array.isArray(u.troop_groups) ? u.troop_groups : [];
      baseUnit.objective = sanitizeArmyObjectiveForClient(u.objective);
      baseUnit.lastCombatResult = u.last_combat_result || null;
      baseUnit.reintegrated = Boolean(u.reintegrated);
    } else if (u.unit_type === 'hero_party') {
      baseUnit.partyId = u.unit_id;
      baseUnit.leaderHeroId = u.leader_hero_id || null;
      baseUnit.heroClassId = u.hero_class_id || null;
      baseUnit.cargo = u.cargo || null;
      baseUnit.skirmishStranded = Boolean(u.skirmish_stranded);
      // AT-F04.5B / D-04: Server simulation-time strategic buffs (owned hero_party only)
      baseUnit.forcedPaceUntilSimTimeMs = (u.forced_pace_until_sim_time_ms !== null && u.forced_pace_until_sim_time_ms !== undefined)
        ? Number(u.forced_pace_until_sim_time_ms)
        : null;
      baseUnit.forcedPaceSpeedBonus = Number(u.forced_pace_speed_bonus || 0);
      baseUnit.camouflagedUntilSimTimeMs = (u.camouflaged_until_sim_time_ms !== null && u.camouflaged_until_sim_time_ms !== undefined)
        ? Number(u.camouflaged_until_sim_time_ms)
        : null;
      // Dungeon entry remains explicitly disabled until AT-F04.6
      baseUnit.canEnterDungeon = false;
    }
    unitsOut.push(baseUnit);
  }
  const foreignUnitsRes = await client.query(
    'SELECT unit_id, owner_player_id, unit_type, name, short_name, x, y, status FROM world_units WHERE campaign_id = $1 AND owner_player_id <> $2 AND alive = TRUE AND reintegrated = FALSE ORDER BY unit_id ASC',
    [campaignId, playerId]
  );
  for (const fu of foreignUnitsRes.rows) {
    if (!currentVis.has(Number(fu.x) + ',' + Number(fu.y))) continue;
    unitsOut.push({
      id: fu.unit_id,
      ownerPlayerId: fu.owner_player_id,
      isOwned: false,
      unitType: fu.unit_type,
      name: fu.name,
      shortName: fu.short_name,
      x: Number(fu.x),
      y: Number(fu.y),
      status: fu.status,
      alive: true
    });
  }

  // 5e. Threats: wandering hostiles (visible & active only) + military targets (visible live OR explored last-known!)
  const threatsRes = await client.query(
    `SELECT threat_id, threat_kind, archetype_id, name, x, y, status, alive, cleared_at_sim_ms, metadata
     FROM world_threats
     WHERE campaign_id = $1
     ORDER BY threat_id ASC`,
    [campaignId]
  );
  const hostilesOut = [];
  const militaryTargetsOut = [];
  const emittedMilitaryTargetIds = new Set();
  for (const th of threatsRes.rows) {
    const key = Number(th.x) + ',' + Number(th.y);
    const meta = th.metadata || {};
    if (th.threat_kind === 'hostile') {
      if (!th.alive || th.status === 'cleared') continue;
      if (!currentVis.has(key)) continue;
      hostilesOut.push({
        id: th.threat_id,
        archetypeId: th.archetype_id,
        name: th.name,
        icon: meta.icon || '☠️',
        color: meta.color || '#f87171',
        level: Number(meta.level || 1),
        power: Number(meta.power || 18),
        x: Number(th.x),
        y: Number(th.y),
        alive: true
      });
    } else if (th.threat_kind === 'military_target') {
      if (!currentVis.has(key)) continue;
      emittedMilitaryTargetIds.add(th.threat_id);
      militaryTargetsOut.push({
        id: th.threat_id,
        archetypeId: th.archetype_id,
        name: th.name,
        icon: meta.icon || '⚔️',
        accentColor: meta.accentColor || '#ef4444',
        clearedColor: meta.clearedColor || '#34d399',
        enemyPower: Number(meta.enemyPower || 100),
        enemyLabel: meta.enemyLabel || 'Hostile Force',
        desc: meta.desc || '',
        blocksAccess: Array.isArray(meta.blocksAccess) ? meta.blocksAccess : [],
        status: th.status || 'active',
        x: Number(th.x),
        y: Number(th.y),
        clearedAtSimMs: (th.status === 'cleared' && th.cleared_at_sim_ms !== null && th.cleared_at_sim_ms !== undefined)
          ? Number(th.cleared_at_sim_ms)
          : null,
        visibility: 'visible',
        discovered: true
      });
    }
  }
  // Emit persisted last-known military targets on explored (non-visible) hexes — NEVER leak live fog clears!
  const lkThreats = lastKnownThreats || {};
  for (const lkId of Object.keys(lkThreats)) {
    if (emittedMilitaryTargetIds.has(lkId)) continue;
    const lk = lkThreats[lkId];
    if (!lk || (lk.threatKind && lk.threatKind !== 'military_target')) continue;
    if (isHexExploredInBitmap(bitmap, width, Number(lk.x), Number(lk.y))) {
      militaryTargetsOut.push({
        id: lk.id,
        archetypeId: lk.archetypeId || 'raider_blockade',
        name: lk.name,
        icon: lk.icon || '⚔️',
        accentColor: lk.accentColor || '#ef4444',
        clearedColor: lk.clearedColor || '#34d399',
        enemyPower: Number(lk.enemyPower || 100),
        enemyLabel: lk.enemyLabel || 'Hostile Force',
        desc: lk.desc || '',
        blocksAccess: Array.isArray(lk.blocksAccess) ? lk.blocksAccess : [],
        status: lk.status || 'active',
        x: Number(lk.x),
        y: Number(lk.y),
        clearedAtSimMs: lk.status === 'cleared' && lk.clearedAtSimMs !== undefined ? lk.clearedAtSimMs : null,
        visibility: 'explored',
        discovered: true,
        observedAtSimMs: Number(lk.observedAtSimMs || 0)
      });
    }
  }
  militaryTargetsOut.sort((a, b) => String(a.id).localeCompare(String(b.id)));

  // 5e-2. Strictly recipient-scoped battle history & last battle report (AT-F04.4B)
  const battleReportsRes = await client.query(
    `SELECT battle_id, report_json
     FROM battle_reports
     WHERE campaign_id = $1 AND owner_player_id = $2
     ORDER BY ended_at_sim_ms DESC, battle_id DESC
     LIMIT 20`,
    [campaignId, playerId]
  );
  const battleHistoryOut = battleReportsRes.rows.map((r) => r.report_json).filter(Boolean);
  const lastMilitaryCombatReportOut = battleHistoryOut.length > 0 ? battleHistoryOut[0] : null;

  // 5f. Active establishment claims: own claims + foreign claims STRICTLY under current vision (D-03)
  const claimsRes = await client.query(
    `SELECT claim_id, owner_player_id, unit_id, center_x, center_y, city_name, due_sim_time_ms
     FROM world_footprint_claims
     WHERE campaign_id = $1 AND claim_kind = 'establishment'
     ORDER BY claim_id ASC`,
    [campaignId]
  );
  const establishmentClaimsOut = [];
  for (const cl of claimsRes.rows) {
    const isOwned = cl.owner_player_id === playerId;
    if (!isOwned && !currentVis.has(Number(cl.center_x) + ',' + Number(cl.center_y))) continue;
    establishmentClaimsOut.push({
      claimId: cl.claim_id,
      ownerPlayerId: cl.owner_player_id,
      isOwned,
      x: Number(cl.center_x),
      y: Number(cl.center_y),
      cityName: cl.city_name || null,
      dueSimTimeMs: isOwned ? Number(cl.due_sim_time_ms || 0) : null
    });
  }

  return {
    campaignId,
    playerId,
    simTimeMs: Number(simTimeMs || 0),
    visibilityVersion,
    width,
    height,
    spawnX: Number(worldRow.spawn_x),
    spawnY: Number(worldRow.spawn_y),
    worldGenVersion: Number(worldRow.world_gen_version || 1),
    cityVisionRadius: resolveCityVisionRadius(campaignRow),
    stats: {
      exploredHexes: exploredCount,
      visibleHexes: visibleCount,
      totalHexes: width * height
    },
    tiles,
    cities: citiesOut,
    pois: locsOut,
    units: unitsOut,
    hostiles: hostilesOut,
    militaryTargets: militaryTargetsOut,
    establishmentClaims: establishmentClaimsOut,
    foragedHexes: Object.assign({}, foragedHexes || {}),
    battleHistory: battleHistoryOut,
    lastMilitaryCombatReport: lastMilitaryCombatReportOut
  };
}

// Sanitize active/completed battle state before projecting to clients:
// NEVER expose planned outcomes (expectedVictory) or future losses (planned*LossesRemaining)
// or pre-computed victory rewards while combat is still in progress.
export function sanitizeBattleForClientProjection(battle) {
  if (!battle || typeof battle !== 'object') return null;
  const isResolved = Boolean(battle.outcome);
  return {
    battleId: battle.battleId || null,
    participants: battle.participants || null,
    location: battle.location || null,
    targetId: battle.targetId || null,
    targetName: battle.targetName || null,
    startedAtSimMs: battle.startedAtSimMs !== undefined ? Number(battle.startedAtSimMs) : null,
    endedAtSimMs: isResolved && battle.endedAtSimMs !== undefined && battle.endedAtSimMs !== null ? Number(battle.endedAtSimMs) : null,
    roundDurationMs: battle.roundDurationMs !== undefined ? Number(battle.roundDurationMs) : null,
    currentRound: Number(battle.currentRound || 0),
    maxRounds: Number(battle.maxRounds || 10),
    plannedRounds: Number(battle.plannedRounds || 1),
    initialStrengths: battle.initialStrengths || null,
    finalStrengths: battle.finalStrengths || null,
    friendlyTotalLosses: Number(battle.friendlyTotalLosses || 0),
    enemyTotalLosses: Number(battle.enemyTotalLosses || 0),
    outcome: isResolved ? battle.outcome : null,
    rounds: Array.isArray(battle.rounds) ? battle.rounds : [],
    casualtyEvents: Array.isArray(battle.casualtyEvents) ? battle.casualtyEvents : [],
    rewards: isResolved ? (battle.rewards || { unlockedLabels: [] }) : null
  };
}

export function sanitizeArmyObjectiveForClient(objective) {
  if (!objective || typeof objective !== 'object') return null;
  const copy = Object.assign({}, objective);
  if (copy.battle) {
    copy.battle = sanitizeBattleForClientProjection(copy.battle);
  }
  return copy;
}

// ---------------------------------------------------------------------------
// 6. Atomic Resource Cache Collection (D-01: World-Consumable & Player-Consumable)
// ---------------------------------------------------------------------------
export async function collectResourceCacheAtUnitHexInTx(client, {
  campaignId,
  playerId,
  x,
  y,
  simTimeMs
}) {
  // Lock matching non-depleted resource_cache location(s) at (x, y) so concurrent players serialize cleanly
  const locRes = await client.query(
    `SELECT * FROM world_locations
     WHERE campaign_id = $1
       AND x = $2 AND y = $3
       AND location_type = 'resource_cache'
       AND depleted = FALSE
       AND (location_scope = 'world_consumable' OR (location_scope = 'player_consumable' AND owner_player_id = $4))
     ORDER BY location_id ASC
     FOR UPDATE`,
    [campaignId, x, y, playerId]
  );

  const collected = [];
  for (let i = 0; i < locRes.rows.length; i++) {
    const loc = locRes.rows[i];
    await client.query(
      `UPDATE world_locations
       SET depleted = TRUE,
           depleted_by_player_id = $3,
           depleted_at_sim_ms = $4,
           version = version + 1
       WHERE campaign_id = $1 AND location_id = $2`,
      [campaignId, loc.location_id, playerId, Math.floor(simTimeMs)]
    );
    const rewardSpec = loc.reward_spec || {};
    const resources = (rewardSpec.kind === 'resources' && rewardSpec.resources) ? rewardSpec.resources : (rewardSpec || {});
    collected.push({
      locationId: loc.location_id,
      locationScope: loc.location_scope,
      name: loc.name,
      x: Number(loc.x),
      y: Number(loc.y),
      resources
    });
  }
  return collected;
}
