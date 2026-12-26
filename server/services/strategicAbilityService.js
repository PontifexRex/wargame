// Authoritative Overworld Strategic Ability Service (AT-F04.5B / D-04)
// Executes context-eligible Overworld abilities through shared ability definitions,
// server simulation-time cooldowns/buffs, per-player visibility & forage depletion,
// strict owned origin-city accounting, and replay-safe field activity evidence for AT-F04.6.

import { STREAM_TOPICS } from '../../src/wargame/constants.js';
import { COMMAND_ERROR_CODES } from '../../src/core/commandContract.js';
import { getAbilityDefinition } from '../../src/data/abilities.js';
import {
  normalizeActorAbilityState,
  hasAbilityAccess,
  getStrategicAbilityCooldownRemainingMs,
  setStrategicAbilityCooldownMs
} from '../../src/core/abilityEngine.js';
import {
  OW_TERRAIN_PLAINS,
  OW_TERRAIN_FOREST,
  OW_TERRAIN_HILLS,
  OW_TERRAIN_FERTILE_VALE
} from '../../src/wargame/data/terrain.js';
import { getHexesInRange } from '../../src/wargame/engine/hexSpatial.js';
import { creditCityResourcesAccounted } from '../../src/wargame/engine/economicRules.js';
import { FIELD_ACTIVITY_TYPES } from '../../src/progression/fieldExperienceService.js';
import { recordDurableHeroFieldActivityInTx } from './fieldActivityService.js';
import { hydrateHeroRow, dehydrateHeroObj } from './heroService.js';
import {
  ensureCampaignWorldInitialized,
  ensurePlayerWorldInitialized,
  setHexExploredInBitmap
} from './worldService.js';

const FORAGEABLE_TERRAINS = new Set([
  OW_TERRAIN_FERTILE_VALE,
  OW_TERRAIN_FOREST,
  OW_TERRAIN_HILLS,
  OW_TERRAIN_PLAINS
]);

const CAMOUFLAGE_TERRAINS = new Set([
  OW_TERRAIN_FOREST,
  OW_TERRAIN_HILLS,
  OW_TERRAIN_FERTILE_VALE
]);

const FORCED_PACE_DURATION_MS = 30000;
const FORCED_PACE_SPEED_BONUS = 0.25;
const CAMOUFLAGE_DURATION_MS = 25000;
const TRACKING_RADIUS_HEXES = 8;

async function _appendPlayerEvent(client, { campaignId, playerId, nextEventSeqRef, topic, simTimeMs, payload }) {
  const seq = nextEventSeqRef.value;
  nextEventSeqRef.value += 1;
  await client.query(
    `INSERT INTO player_events (campaign_id, recipient_player_id, event_seq, topic, sim_time_ms, payload)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [campaignId, playerId, seq, topic, Math.floor(simTimeMs || 0), JSON.stringify(payload || {})]
  );
  return { eventSeq: seq, topic, simTimeMs: Math.floor(simTimeMs || 0), payload: payload || {} };
}

async function _recordFieldActivityEvidenceInTx(client, {
  campaignId,
  playerId,
  nextEventSeqRef,
  events,
  hero,
  simTimeMs,
  sourceKey,
  fieldSpec
}) {
  if (!hero || !fieldSpec) return null;
  const fRes = await recordDurableHeroFieldActivityInTx(client, {
    campaignId,
    hero,
    sourceKey,
    simTimeMs,
    campaignPhase: 'city_founded',
    fieldSpec
  });
  if (fRes && Array.isArray(fRes.events) && fRes.events.length > 0) {
    for (let i = 0; i < fRes.events.length; i++) {
      const ev = fRes.events[i];
      events.push(await _appendPlayerEvent(client, {
        campaignId,
        playerId,
        nextEventSeqRef,
        topic: ev.topic,
        simTimeMs: ev.simTimeMs || simTimeMs,
        payload: ev.payload
      }));
    }
  }
  return fRes;
}

async function _persistHeroRow(client, campaignId, heroRow, heroObj) {
  const dehydrated = dehydrateHeroObj(heroObj);
  const heroData = dehydrated.hero_data;
  await client.query(
    `UPDATE player_heroes
     SET level = $3, xp = $4, bag_capacity = $5, hero_data = $6::jsonb, version = version + 1
     WHERE campaign_id = $1 AND hero_id = $2`,
    [
      campaignId,
      heroRow.hero_id,
      dehydrated.level,
      dehydrated.xp,
      dehydrated.bag_capacity,
      JSON.stringify(heroData)
    ]
  );
  heroRow.hero_data = heroData;
  heroRow.level = dehydrated.level;
  heroRow.xp = dehydrated.xp;
}

/**
 * Executes CMD_USE_STRATEGIC_ABILITY inside a locked transaction following canonical lock order:
 * campaigns -> campaign_players -> cities -> player_heroes -> world_units -> player_world_visibility -> world_threats.
 */
export async function executeStrategicAbilityCommandInTx(client, {
  campaignRow,
  playerRow,
  cityRows,
  payload = {},
  simTimeMs = 0,
  idempotencyKey = null
}) {
  const campaignId = campaignRow.campaign_id;
  const playerId = playerRow.player_id;
  const nowMs = Math.floor(Number(simTimeMs || 0));

  const abilityId = typeof payload.abilityId === 'string' ? payload.abilityId.trim() : '';
  const unitId = typeof payload.unitId === 'string' ? payload.unitId.trim() : '';
  const targetItemUid = typeof payload.targetItemUid === 'string' && payload.targetItemUid.trim()
    ? payload.targetItemUid.trim()
    : null;

  if (!abilityId) {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.INVALID_PAYLOAD,
      reason: 'payload.abilityId is required for CMD_USE_STRATEGIC_ABILITY.'
    };
  }
  if (!unitId) {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.INVALID_PAYLOAD,
      reason: 'payload.unitId is required for CMD_USE_STRATEGIC_ABILITY.'
    };
  }

  const def = getAbilityDefinition(abilityId);
  if (!def) {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.INVALID_PAYLOAD,
      reason: 'Unknown ability ID: ' + abilityId
    };
  }
  if (!Array.isArray(def.contexts) || def.contexts.indexOf('overworld') === -1) {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
      reason: 'Ability "' + abilityId + '" is not eligible for Overworld execution.'
    };
  }

  // Canonical lock order: lock owned player_heroes BEFORE world_units!
  const heroLockRes = await client.query(
    `SELECT * FROM player_heroes
     WHERE campaign_id = $1 AND owner_player_id = $2
     ORDER BY hero_id ASC
     FOR UPDATE`,
    [campaignId, playerId]
  );
  const heroesById = new Map();
  for (let i = 0; i < heroLockRes.rows.length; i++) {
    heroesById.set(heroLockRes.rows[i].hero_id, heroLockRes.rows[i]);
  }

  // Lock ONLY an owned unit row (never FOR UPDATE a foreign player's unit!)
  const unitLockRes = await client.query(
    `SELECT * FROM world_units
     WHERE campaign_id = $1 AND unit_id = $2 AND owner_player_id = $3
     FOR UPDATE`,
    [campaignId, unitId, playerId]
  );
  if (unitLockRes.rowCount === 0) {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH,
      reason: 'Unit "' + unitId + '" was not found or is not owned by this player.'
    };
  }
  const unitRow = unitLockRes.rows[0];
  if (!unitRow.alive || unitRow.reintegrated) {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
      reason: 'Unit "' + unitId + '" is not active on the Overworld.'
    };
  }
  if (unitRow.unit_type !== 'hero_party' || !unitRow.leader_hero_id) {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
      reason: 'Only an active Hero Party can execute Overworld strategic abilities.'
    };
  }

  const heroRow = heroesById.get(unitRow.leader_hero_id);
  if (!heroRow) {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
      reason: 'Leader hero for party "' + unitId + '" was not found.'
    };
  }

  const hero = hydrateHeroRow(heroRow);
  normalizeActorAbilityState(hero);

  if (hero.development && hero.development.activityLock) {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
      reason: hero.name + ' is committed to active training or practice and cannot use Overworld strategic abilities.'
    };
  }
  const activeSessRes = await client.query(
    `SELECT session_id, session_kind FROM dungeon_sessions
     WHERE campaign_id = $1 AND hero_id = $2 AND status = 'active'
     LIMIT 1`,
    [campaignId, hero.id]
  );
  if (activeSessRes.rowCount > 0) {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
      reason: hero.name + ' is currently in an active ' + activeSessRes.rows[0].session_kind + ' session.'
    };
  }

  const fieldSourceKey = 'strategic_ability:' + (idempotencyKey || (def.id + ':' + hero.id + ':' + nowMs));

  if (!hasAbilityAccess(hero, def.id)) {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
      reason: hero.name + ' does not have access to "' + def.name + '" (training or class eligibility required).'
    };
  }

  const remCdMs = getStrategicAbilityCooldownRemainingMs(hero, def.id, nowMs);
  if (remCdMs > 0) {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
      reason: def.name + ' is on cooldown (' + Math.ceil(remCdMs / 1000) + 's remaining).'
    };
  }

  const worldRow = await ensureCampaignWorldInitialized(client, campaignRow);
  const width = Number(worldRow.width);
  const height = Number(worldRow.height);
  const tiles = worldRow.terrain_grid;
  const ux = Number(unitRow.x);
  const uy = Number(unitRow.y);
  const terrain = (tiles && tiles[uy]) ? tiles[uy][ux] : null;
  const cdMs = typeof def.strategicCooldownMs === 'number' ? def.strategicCooldownMs : 20000;
  const nextEventSeqRef = { value: Number(playerRow.next_event_seq || 1) };
  const events = [];
  let mutatedCityId = null;

  // 1. RECONNAISSANCE — Player-specific vision reveal + POI/threat discovery
  if (def.id === 'reconnaissance') {
    const ownedUnitsRes = await client.query(
      'SELECT * FROM world_units WHERE campaign_id = $1 AND owner_player_id = $2 AND alive = TRUE',
      [campaignId, playerId]
    );
    await ensurePlayerWorldInitialized(client, {
      campaignRow,
      playerId,
      worldRow,
      ownedCities: cityRows || [],
      ownedUnits: ownedUnitsRes.rows
    });

    const visRes = await client.query(
      'SELECT * FROM player_world_visibility WHERE campaign_id = $1 AND player_id = $2 FOR UPDATE',
      [campaignId, playerId]
    );
    const visRow = visRes.rows[0];
    const bitmap = Buffer.from(visRow.explored_bitmap);
    const lastKnownLocations = Object.assign({}, visRow.last_known_locations || {});
    const lastKnownThreats = Object.assign({}, visRow.last_known_threats || {});
    const lastKnownCities = Object.assign({}, visRow.last_known_cities || {});

    const baseVis = Number(unitRow.vision_radius || 3);
    const surveyRadius = baseVis + 3;
    const surveyedHexes = getHexesInRange(ux, uy, surveyRadius, { width, height });
    const surveySet = new Set();
    let newlyExploredHexes = 0;

    for (let i = 0; i < surveyedHexes.length; i++) {
      const hx = surveyedHexes[i].x;
      const hy = surveyedHexes[i].y;
      surveySet.add(hx + ',' + hy);
      if (setHexExploredInBitmap(bitmap, width, hx, hy)) {
        newlyExploredHexes += 1;
      }
    }

    // Update THIS player's last-known snapshots for locations, foreign cities, and military targets within surveyRadius
    const locsRes = await client.query(
      `SELECT location_id, location_scope, location_type, owner_player_id, name, x, y, depleted, metadata
       FROM world_locations
       WHERE campaign_id = $1 AND (location_scope <> 'player_consumable' OR owner_player_id = $2)`,
      [campaignId, playerId]
    );
    let newlyDiscoveredPois = 0;
    for (let i = 0; i < locsRes.rows.length; i++) {
      const loc = locsRes.rows[i];
      if (!surveySet.has(Number(loc.x) + ',' + Number(loc.y))) continue;
      if (!lastKnownLocations[loc.location_id]) newlyDiscoveredPois += 1;
      lastKnownLocations[loc.location_id] = {
        id: loc.location_id,
        scope: loc.location_scope,
        type: loc.location_type,
        name: loc.name,
        x: Number(loc.x),
        y: Number(loc.y),
        depleted: Boolean(loc.depleted),
        dungeonId: (loc.metadata && loc.metadata.dungeonId) || null,
        profileId: (loc.metadata && loc.metadata.profileId) || null,
        observedAtSimMs: nowMs
      };
    }

    const foreignCitiesRes = await client.query(
      'SELECT city_id, owner_player_id, name, x, y, level FROM cities WHERE campaign_id = $1 AND owner_player_id <> $2',
      [campaignId, playerId]
    );
    for (let i = 0; i < foreignCitiesRes.rows.length; i++) {
      const fc = foreignCitiesRes.rows[i];
      if (!surveySet.has(Number(fc.x) + ',' + Number(fc.y))) continue;
      lastKnownCities[fc.city_id] = {
        id: fc.city_id,
        ownerPlayerId: fc.owner_player_id,
        name: fc.name,
        x: Number(fc.x),
        y: Number(fc.y),
        level: Number(fc.level || 1),
        observedAtSimMs: nowMs
      };
    }

    const threatsRes = await client.query(
      `SELECT threat_id, threat_kind, archetype_id, name, x, y, status, alive, cleared_at_sim_ms, metadata
       FROM world_threats
       WHERE campaign_id = $1`,
      [campaignId]
    );
    let hostilesSpotted = 0;
    let targetsSpotted = 0;
    for (let i = 0; i < threatsRes.rows.length; i++) {
      const th = threatsRes.rows[i];
      const thKey = Number(th.x) + ',' + Number(th.y);
      if (!surveySet.has(thKey)) continue;
      if (th.threat_kind === 'hostile' && th.alive && th.status !== 'cleared') {
        hostilesSpotted += 1;
      } else if (th.threat_kind === 'military_target') {
        if (th.status !== 'cleared') targetsSpotted += 1;
        const meta = th.metadata || {};
        lastKnownThreats[th.threat_id] = {
          id: th.threat_id,
          threatKind: 'military_target',
          archetypeId: th.archetype_id,
          name: th.name,
          x: Number(th.x),
          y: Number(th.y),
          status: th.status || 'active',
          clearedAtSimMs: th.status === 'cleared' && th.cleared_at_sim_ms !== null ? Number(th.cleared_at_sim_ms) : null,
          icon: meta.icon || '⚔️',
          accentColor: meta.accentColor || '#ef4444',
          clearedColor: meta.clearedColor || '#34d399',
          enemyPower: Number(meta.enemyPower || 100),
          enemyLabel: meta.enemyLabel || 'Hostile Force',
          desc: meta.desc || '',
          blocksAccess: Array.isArray(meta.blocksAccess) ? meta.blocksAccess : [],
          observedAtSimMs: nowMs
        };
      }
    }

    await client.query(
      `UPDATE player_world_visibility
       SET explored_bitmap = $3,
           last_known_cities = $4::jsonb,
           last_known_locations = $5::jsonb,
           last_known_threats = $6::jsonb,
           version = version + 1,
           updated_at = NOW()
       WHERE campaign_id = $1 AND player_id = $2`,
      [
        campaignId,
        playerId,
        bitmap,
        JSON.stringify(lastKnownCities),
        JSON.stringify(lastKnownLocations),
        JSON.stringify(lastKnownThreats)
      ]
    );

    setStrategicAbilityCooldownMs(hero, def.id, nowMs, cdMs);
    await _recordFieldActivityEvidenceInTx(client, {
      campaignId,
      playerId,
      nextEventSeqRef,
      events,
      hero,
      simTimeMs: nowMs,
      sourceKey: fieldSourceKey,
      fieldSpec: {
        actionType: FIELD_ACTIVITY_TYPES.OVERWORLD_RECON,
        activityKey: 'overworld_recon',
        abilityId: def.id
      }
    });
    await _persistHeroRow(client, campaignId, heroRow, hero);

    const feedback = 'Reconnaissance surveyed ' + surveyRadius + ' hexes: ' +
      newlyDiscoveredPois + ' new POI(s), ' + hostilesSpotted + ' hostile(s), ' + targetsSpotted + ' camp(s).';
    events.push(await _appendPlayerEvent(client, {
      campaignId,
      playerId,
      nextEventSeqRef,
      topic: STREAM_TOPICS.STRATEGIC_ABILITY_EXECUTED,
      simTimeMs: nowMs,
      payload: {
        heroId: hero.id,
        heroName: hero.name,
        abilityId: def.id,
        abilityName: def.name,
        unitId: unitRow.unit_id,
        surveyRadius,
        newlyExploredHexes,
        discoveredPois: newlyDiscoveredPois,
        hostilesSpotted,
        targetsSpotted,
        feedback
      }
    }));

    playerRow.next_event_seq = nextEventSeqRef.value;
    await client.query(
      'UPDATE campaign_players SET next_event_seq = $3, version = version + 1 WHERE campaign_id = $1 AND player_id = $2',
      [campaignId, playerId, nextEventSeqRef.value]
    );

    return {
      ok: true,
      code: COMMAND_ERROR_CODES.OK,
      data: {
        abilityId: def.id,
        unitId: unitRow.unit_id,
        heroId: hero.id,
        surveyRadius,
        newlyExploredHexes,
        discoveredPois: newlyDiscoveredPois,
        hostilesSpotted,
        targetsSpotted,
        cooldownUntilSimTimeMs: nowMs + cdMs,
        feedback
      },
      events,
      mutatedCityId: null
    };
  }

  // 2. FORCED PACE — Server simulation-time individual hero-party march boost (+25% for 30s)
  if (def.id === 'forced_pace') {
    const expiresAtSimTimeMs = nowMs + FORCED_PACE_DURATION_MS;
    await client.query(
      `UPDATE world_units
       SET forced_pace_until_sim_time_ms = $3,
           forced_pace_speed_bonus = $4,
           version = version + 1
       WHERE campaign_id = $1 AND unit_id = $2`,
      [campaignId, unitRow.unit_id, expiresAtSimTimeMs, FORCED_PACE_SPEED_BONUS]
    );

    setStrategicAbilityCooldownMs(hero, def.id, nowMs, cdMs);
    await _recordFieldActivityEvidenceInTx(client, {
      campaignId,
      playerId,
      nextEventSeqRef,
      events,
      hero,
      simTimeMs: nowMs,
      sourceKey: fieldSourceKey,
      fieldSpec: {
        actionType: FIELD_ACTIVITY_TYPES.OVERWORLD_FORCED_PACE,
        activityKey: 'overworld_forced_pace',
        abilityId: def.id
      }
    });
    await _persistHeroRow(client, campaignId, heroRow, hero);

    const feedback = 'Forced Pace active for ' + unitRow.short_name + ' (+25% individual march speed for 30s).';
    events.push(await _appendPlayerEvent(client, {
      campaignId,
      playerId,
      nextEventSeqRef,
      topic: STREAM_TOPICS.STRATEGIC_ABILITY_EXECUTED,
      simTimeMs: nowMs,
      payload: {
        heroId: hero.id,
        heroName: hero.name,
        abilityId: def.id,
        abilityName: def.name,
        unitId: unitRow.unit_id,
        speedBonusRatio: FORCED_PACE_SPEED_BONUS,
        expiresAtSimTimeMs,
        feedback
      }
    }));

    playerRow.next_event_seq = nextEventSeqRef.value;
    await client.query(
      'UPDATE campaign_players SET next_event_seq = $3, version = version + 1 WHERE campaign_id = $1 AND player_id = $2',
      [campaignId, playerId, nextEventSeqRef.value]
    );

    return {
      ok: true,
      code: COMMAND_ERROR_CODES.OK,
      data: {
        abilityId: def.id,
        unitId: unitRow.unit_id,
        heroId: hero.id,
        speedBonusRatio: FORCED_PACE_SPEED_BONUS,
        expiresAtSimTimeMs,
        cooldownUntilSimTimeMs: nowMs + cdMs,
        feedback
      },
      events,
      mutatedCityId: null
    };
  }

  // 3. CAMOUFLAGE — Server simulation-time natural cover concealment (25s on Forest/Hills/Fertile Vale)
  if (def.id === 'camouflage') {
    if (!CAMOUFLAGE_TERRAINS.has(terrain)) {
      return {
        ok: false,
        code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
        reason: 'Camouflage requires Forest, Hills, or Fertile Vale terrain.'
      };
    }
    const expiresAtSimTimeMs = nowMs + CAMOUFLAGE_DURATION_MS;
    await client.query(
      `UPDATE world_units
       SET camouflaged_until_sim_time_ms = $3,
           version = version + 1
       WHERE campaign_id = $1 AND unit_id = $2`,
      [campaignId, unitRow.unit_id, expiresAtSimTimeMs]
    );

    setStrategicAbilityCooldownMs(hero, def.id, nowMs, cdMs);
    await _recordFieldActivityEvidenceInTx(client, {
      campaignId,
      playerId,
      nextEventSeqRef,
      events,
      hero,
      simTimeMs: nowMs,
      sourceKey: fieldSourceKey,
      fieldSpec: {
        actionType: FIELD_ACTIVITY_TYPES.ABILITY_CAST,
        activityKey: 'camouflage',
        abilityId: def.id
      }
    });
    await _persistHeroRow(client, campaignId, heroRow, hero);

    const feedback = unitRow.short_name + ' is Camouflaged in natural cover for 25s.';
    events.push(await _appendPlayerEvent(client, {
      campaignId,
      playerId,
      nextEventSeqRef,
      topic: STREAM_TOPICS.STRATEGIC_ABILITY_EXECUTED,
      simTimeMs: nowMs,
      payload: {
        heroId: hero.id,
        heroName: hero.name,
        abilityId: def.id,
        abilityName: def.name,
        unitId: unitRow.unit_id,
        terrain,
        expiresAtSimTimeMs,
        feedback
      }
    }));

    playerRow.next_event_seq = nextEventSeqRef.value;
    await client.query(
      'UPDATE campaign_players SET next_event_seq = $3, version = version + 1 WHERE campaign_id = $1 AND player_id = $2',
      [campaignId, playerId, nextEventSeqRef.value]
    );

    return {
      ok: true,
      code: COMMAND_ERROR_CODES.OK,
      data: {
        abilityId: def.id,
        unitId: unitRow.unit_id,
        heroId: hero.id,
        terrain,
        expiresAtSimTimeMs,
        cooldownUntilSimTimeMs: nowMs + cdMs,
        feedback
      },
      events,
      mutatedCityId: null
    };
  }

  // 4. FORAGE — Per-player per-campaign per-hex depletion; atomic credit ONLY to owned origin_city_id
  if (def.id === 'forage') {
    if (!FORAGEABLE_TERRAINS.has(terrain)) {
      return {
        ok: false,
        code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
        reason: 'This terrain cannot be foraged.'
      };
    }

    // Strict origin city validation BEFORE consuming the hex or setting cooldown (zero fallback!)
    const originCityId = unitRow.origin_city_id;
    if (!originCityId) {
      return {
        ok: false,
        code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
        reason: 'Foraging requires a valid owned origin city for this hero party.'
      };
    }
    const originCity = (cityRows || []).find((c) => c.city_id === originCityId && c.owner_player_id === playerId);
    if (!originCity) {
      return {
        ok: false,
        code: COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH,
        reason: 'Party origin city "' + originCityId + '" is missing or not owned by this player.'
      };
    }

    const ownedUnitsRes = await client.query(
      'SELECT * FROM world_units WHERE campaign_id = $1 AND owner_player_id = $2 AND alive = TRUE',
      [campaignId, playerId]
    );
    await ensurePlayerWorldInitialized(client, {
      campaignRow,
      playerId,
      worldRow,
      ownedCities: cityRows || [],
      ownedUnits: ownedUnitsRes.rows
    });

    const visRes = await client.query(
      'SELECT * FROM player_world_visibility WHERE campaign_id = $1 AND player_id = $2 FOR UPDATE',
      [campaignId, playerId]
    );
    const visRow = visRes.rows[0];
    const foragedHexes = Object.assign({}, visRow.foraged_hexes || {});
    const hKey = ux + ',' + uy;
    if (foragedHexes[hKey]) {
      return {
        ok: false,
        code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
        reason: 'This hex (' + hKey + ') has already been foraged.'
      };
    }

    // Mark hex depleted for THIS player in THIS campaign only
    foragedHexes[hKey] = nowMs || 1;
    await client.query(
      `UPDATE player_world_visibility
       SET foraged_hexes = $3::jsonb, version = version + 1, updated_at = NOW()
       WHERE campaign_id = $1 AND player_id = $2`,
      [campaignId, playerId, JSON.stringify(foragedHexes)]
    );

    const foodGain = (terrain === OW_TERRAIN_FERTILE_VALE || terrain === OW_TERRAIN_FOREST) ? 18 : 10;
    const woodGain = (terrain === OW_TERRAIN_FOREST) ? 8 : 0;
    const gains = { food: foodGain };
    if (woodGain > 0) gains.wood = woodGain;

    const cityShim = {
      id: originCity.city_id,
      name: originCity.name,
      stockpile: Object.assign({}, originCity.stockpile || {}),
      buildings: originCity.buildings || {},
      plots: Array.isArray(originCity.plots) ? originCity.plots : [],
      accountingLog: Array.isArray(originCity.accounting_log) ? originCity.accounting_log.slice() : []
    };
    const capturedAccountingEvents = [];
    const miniStream = {
      publish(topic, evPayload, evSimTime) {
        capturedAccountingEvents.push({ topic, payload: evPayload, simTimeMs: evSimTime });
      }
    };
    const creditRes = creditCityResourcesAccounted(cityShim, gains, {
      respectCaps: true,
      reason: 'strategic_forage',
      jobId: 'forage_' + hKey,
      simTimeMs: nowMs,
      eventStream: miniStream
    });

    originCity.stockpile = cityShim.stockpile;
    originCity.accounting_log = cityShim.accountingLog;
    mutatedCityId = originCity.city_id;
    await client.query(
      `UPDATE cities
       SET stockpile = $3::jsonb, accounting_log = $4::jsonb, version = version + 1
       WHERE campaign_id = $1 AND city_id = $2`,
      [campaignId, originCity.city_id, JSON.stringify(cityShim.stockpile), JSON.stringify(cityShim.accountingLog)]
    );

    for (let i = 0; i < capturedAccountingEvents.length; i++) {
      const aEv = capturedAccountingEvents[i];
      events.push(await _appendPlayerEvent(client, {
        campaignId,
        playerId,
        nextEventSeqRef,
        topic: aEv.topic,
        simTimeMs: aEv.simTimeMs || nowMs,
        payload: aEv.payload
      }));
    }

    setStrategicAbilityCooldownMs(hero, def.id, nowMs, cdMs);
    await _recordFieldActivityEvidenceInTx(client, {
      campaignId,
      playerId,
      nextEventSeqRef,
      events,
      hero,
      simTimeMs: nowMs,
      sourceKey: fieldSourceKey,
      fieldSpec: {
        actionType: FIELD_ACTIVITY_TYPES.FORAGE,
        activityKey: 'forage',
        abilityId: def.id
      }
    });
    await _persistHeroRow(client, campaignId, heroRow, hero);

    const crFood = Number((creditRes.credited && creditRes.credited.food) || 0);
    const lostFood = Number((creditRes.discarded && creditRes.discarded.food) || 0);
    const crWood = Number((creditRes.credited && creditRes.credited.wood) || 0);
    const lostWood = Number((creditRes.discarded && creditRes.discarded.wood) || 0);
    const parts = [];
    parts.push('+' + crFood + ' Food' + (lostFood > 0 ? (' (+' + lostFood + ' lost: storage full)') : ''));
    if (woodGain > 0) {
      parts.push('+' + crWood + ' Wood' + (lostWood > 0 ? (' (+' + lostWood + ' lost: storage full)') : ''));
    }
    const feedback = 'Foraged ' + parts.join(' and ') + ' for ' + originCity.name + '.';
    events.push(await _appendPlayerEvent(client, {
      campaignId,
      playerId,
      nextEventSeqRef,
      topic: STREAM_TOPICS.STRATEGIC_ABILITY_EXECUTED,
      simTimeMs: nowMs,
      payload: {
        heroId: hero.id,
        heroName: hero.name,
        abilityId: def.id,
        abilityName: def.name,
        unitId: unitRow.unit_id,
        hexKey: hKey,
        originCityId: originCity.city_id,
        originCityName: originCity.name,
        foodGained: foodGain,
        woodGained: woodGain,
        credited: creditRes.credited || {},
        lost: creditRes.discarded || {},
        feedback
      }
    }));

    playerRow.next_event_seq = nextEventSeqRef.value;
    await client.query(
      'UPDATE campaign_players SET next_event_seq = $3, version = version + 1 WHERE campaign_id = $1 AND player_id = $2',
      [campaignId, playerId, nextEventSeqRef.value]
    );

    return {
      ok: true,
      code: COMMAND_ERROR_CODES.OK,
      data: {
        abilityId: def.id,
        unitId: unitRow.unit_id,
        heroId: hero.id,
        hexKey: hKey,
        terrain,
        originCityId: originCity.city_id,
        originCityName: originCity.name,
        foodGained: foodGain,
        woodGained: woodGain,
        credited: creditRes.credited || {},
        lost: creditRes.discarded || {},
        cooldownUntilSimTimeMs: nowMs + cdMs,
        feedback
      },
      events,
      mutatedCityId
    };
  }

  // 5. TRACKING — Authorized directional clues for active wandering hostiles within 8 hexes (no private/cleared leaks)
  if (def.id === 'tracking') {
    const hostilesRes = await client.query(
      `SELECT threat_id, x, y
       FROM world_threats
       WHERE campaign_id = $1 AND threat_kind = 'hostile' AND alive = TRUE AND status <> 'cleared'
       ORDER BY threat_id ASC`,
      [campaignId]
    );
    const clues = [];
    for (let i = 0; i < hostilesRes.rows.length; i++) {
      const hst = hostilesRes.rows[i];
      const hx = Number(hst.x);
      const hy = Number(hst.y);
      const dist = Math.hypot(hx - ux, hy - uy);
      if (dist > TRACKING_RADIUS_HEXES) continue;
      const ns = (hy - uy) < -1 ? 'N' : ((hy - uy) > 1 ? 'S' : '');
      const ew = (hx - ux) > 1 ? 'E' : ((hx - ux) < -1 ? 'W' : '');
      clues.push({
        bearing: (ns + ew) || 'NEAR',
        kind: 'hostile',
        distBand: dist <= 3 ? 'close' : 'distant'
      });
    }

    setStrategicAbilityCooldownMs(hero, def.id, nowMs, cdMs);
    await _recordFieldActivityEvidenceInTx(client, {
      campaignId,
      playerId,
      nextEventSeqRef,
      events,
      hero,
      simTimeMs: nowMs,
      sourceKey: fieldSourceKey,
      fieldSpec: {
        actionType: FIELD_ACTIVITY_TYPES.TRACK,
        activityKey: 'tracking',
        abilityId: def.id
      }
    });
    await _persistHeroRow(client, campaignId, heroRow, hero);

    const feedback = clues.length > 0
      ? ('Tracking clues: ' + clues.length + ' trail(s) detected (' + clues.slice(0, 3).map((c) => c.bearing + ' ' + c.distBand).join(', ') + ').')
      : 'Tracking found no fresh hostile trails within 8 hexes.';

    events.push(await _appendPlayerEvent(client, {
      campaignId,
      playerId,
      nextEventSeqRef,
      topic: STREAM_TOPICS.STRATEGIC_ABILITY_EXECUTED,
      simTimeMs: nowMs,
      payload: {
        heroId: hero.id,
        heroName: hero.name,
        abilityId: def.id,
        abilityName: def.name,
        unitId: unitRow.unit_id,
        clueCount: clues.length,
        clues,
        feedback
      }
    }));

    playerRow.next_event_seq = nextEventSeqRef.value;
    await client.query(
      'UPDATE campaign_players SET next_event_seq = $3, version = version + 1 WHERE campaign_id = $1 AND player_id = $2',
      [campaignId, playerId, nextEventSeqRef.value]
    );

    return {
      ok: true,
      code: COMMAND_ERROR_CODES.OK,
      data: {
        abilityId: def.id,
        unitId: unitRow.unit_id,
        heroId: hero.id,
        clues,
        cooldownUntilSimTimeMs: nowMs + cdMs,
        feedback
      },
      events,
      mutatedCityId: null
    };
  }

  // 6. APPRAISE — Exact item identity appraisal on the party leader hero's bag or equipped gear
  if (def.id === 'appraise') {
    const eqSlots = ['weapon', 'armor', 'helm', 'boots', 'accessory', 'pickaxe'];
    const pool = [];
    if (Array.isArray(hero.bagGear)) {
      for (let i = 0; i < hero.bagGear.length; i++) {
        if (hero.bagGear[i]) pool.push(hero.bagGear[i]);
      }
    }
    if (hero.equipment) {
      for (let i = 0; i < eqSlots.length; i++) {
        if (hero.equipment[eqSlots[i]]) pool.push(hero.equipment[eqSlots[i]]);
      }
    }

    let targetItem = null;
    if (targetItemUid) {
      const exact = pool.find((it) => it && it.uid === targetItemUid);
      if (!exact) {
        return {
          ok: false,
          code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
          reason: 'Target item "' + targetItemUid + '" was not found on ' + hero.name + '.'
        };
      }
      if (exact.appraised) {
        return {
          ok: false,
          code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
          reason: exact.name + ' has already been appraised.'
        };
      }
      targetItem = exact;
    } else {
      targetItem = pool.find((it) => it && !it.appraised) || null;
      if (!targetItem) {
        return {
          ok: false,
          code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
          reason: 'No unappraised items found on ' + hero.name + '.'
        };
      }
    }

    targetItem.appraised = true;
    const affList = Array.isArray(targetItem.affixes)
      ? targetItem.affixes.map((a) => a.label || a.stat).join(', ')
      : '';
    const props = [];
    if (targetItem.rarity) props.push(String(targetItem.rarity).toUpperCase());
    props.push('Est. ' + (targetItem.value || 15) + 'g');
    if (targetItem.weaponFamily) props.push('Family: ' + targetItem.weaponFamily);
    if (targetItem.armorClass) props.push('Armor: ' + targetItem.armorClass);
    if (targetItem.magicPower) props.push('Arcane/Divine +' + targetItem.magicPower);
    if (targetItem.isRanged || targetItem.weaponClass === 'ranged') props.push('Ranged');
    if ((targetItem.maxSockets || 0) > 0) props.push(targetItem.maxSockets + ' Socket(s)');
    if (affList) props.push('Affixes: ' + affList);
    targetItem.appraisalNotes = props.join(' • ');

    setStrategicAbilityCooldownMs(hero, def.id, nowMs, cdMs);
    await _recordFieldActivityEvidenceInTx(client, {
      campaignId,
      playerId,
      nextEventSeqRef,
      events,
      hero,
      simTimeMs: nowMs,
      sourceKey: fieldSourceKey,
      fieldSpec: {
        actionType: FIELD_ACTIVITY_TYPES.APPRAISE,
        abilityId: def.id,
        itemSlot: targetItem.slot,
        itemKey: targetItem.uid || targetItem.archetypeId || targetItem.name
      }
    });
    await _persistHeroRow(client, campaignId, heroRow, hero);

    const feedback = 'Appraised ' + targetItem.name + ': ' + targetItem.appraisalNotes;
    events.push(await _appendPlayerEvent(client, {
      campaignId,
      playerId,
      nextEventSeqRef,
      topic: STREAM_TOPICS.STRATEGIC_ABILITY_EXECUTED,
      simTimeMs: nowMs,
      payload: {
        heroId: hero.id,
        heroName: hero.name,
        abilityId: def.id,
        abilityName: def.name,
        unitId: unitRow.unit_id,
        itemUid: targetItem.uid,
        itemName: targetItem.name,
        appraisalNotes: targetItem.appraisalNotes,
        feedback
      }
    }));

    playerRow.next_event_seq = nextEventSeqRef.value;
    await client.query(
      'UPDATE campaign_players SET next_event_seq = $3, version = version + 1 WHERE campaign_id = $1 AND player_id = $2',
      [campaignId, playerId, nextEventSeqRef.value]
    );

    return {
      ok: true,
      code: COMMAND_ERROR_CODES.OK,
      data: {
        abilityId: def.id,
        unitId: unitRow.unit_id,
        heroId: hero.id,
        appraisedItem: {
          uid: targetItem.uid,
          name: targetItem.name,
          appraised: true,
          appraisalNotes: targetItem.appraisalNotes
        },
        cooldownUntilSimTimeMs: nowMs + cdMs,
        feedback
      },
      events,
      mutatedCityId: null
    };
  }

  return {
    ok: false,
    code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
    reason: 'Unsupported Overworld strategic ability: ' + def.id
  };
}
