// Authoritative Field Army Deployment, Patrol, Military Target Combat, Redirect, Return & Reintegration Service (AT-F04.4A / AT-F04.4B)
// Preserves exact shared troop conservation, speed, pathfinding, patrol duration, deterministic round combat, and idempotent reintegration rules.
// Canonical Lock Order (deadlock-free across concurrent players & duplicate workers):
//   1. campaign_players (single actor row FOR UPDATE)
//   2. campaigns (FOR SHARE)
//   3. cities (actor's owned cities ORDER BY city_id ASC FOR UPDATE)
//   4. world_units (actor's alive units ORDER BY unit_id ASC FOR UPDATE)
//   5. scheduled_jobs (actor's pending jobs ORDER BY due_sim_time_ms ASC, seq ASC FOR UPDATE)
//   6. player_world_visibility (actor's row FOR UPDATE)
//   7. world_threats (leaf lock: shared target row(s) ORDER BY threat_id ASC FOR UPDATE)
// No transaction ever locks or writes another player's rows.

import crypto from 'node:crypto';
import {
  COMMAND_TYPES,
  STREAM_TOPICS,
  ARMY_PATROL_DURATION_MS,
  ARMY_COMBAT_ROUND_DURATION_MS,
  ARMY_COMBAT_DURATION_MS
} from '../../src/wargame/constants.js';
import { UNIT_ARCHETYPES } from '../../src/wargame/data/terrain.js';
import {
  TROOP_LOCATION_TYPES,
  ARMY_OBJECTIVE_TYPES,
  ARMY_OBJECTIVE_STATUS,
  MILITARY_TARGET_STATUS,
  getTroopDefinition,
  allocateLowestArmyDisplayNumber,
  computeTroopListCombatPower,
  createMilitaryBattleState,
  computeNextBattleRoundStep
} from '../../src/wargame/data/troops.js';
import { isInOverworldBounds } from '../../src/wargame/engine/hexSpatial.js';
import {
  isOverworldTilePassable,
  findOverworldPath
} from '../../src/wargame/engine/pathfinding.js';
import { computeUnitStrategicSpeedMultiplier } from '../../src/wargame/engine/expansionRules.js';
import {
  ensureCampaignWorldInitialized,
  ensurePlayerWorldInitialized,
  refreshPlayerVisibilityInTx,
  isHexExploredInBitmap,
  computeCurrentVisibilitySet,
  resolveCityVisionRadius
} from './worldService.js';

function _buildOverworldViewFromWorldRow(worldRow) {
  return {
    width: Number(worldRow.width),
    height: Number(worldRow.height),
    tiles: worldRow.terrain_grid
  };
}

export const UNIT_MARCH_STEP_JOB_TYPE = 'UNIT_MARCH_STEP';
export const ARMY_OBJECTIVE_JOB_TYPE = 'ARMY_OBJECTIVE_COMPLETE';

export const ARMY_COMMAND_TYPES = new Set([
  COMMAND_TYPES.DEPLOY_ARMY,
  COMMAND_TYPES.REDIRECT_ARMY,
  COMMAND_TYPES.RETURN_ARMY_HOME,
  COMMAND_TYPES.SET_ARMY_RETURN_POLICY
]);

function _computeStepDurationMs(baseDurationMs, speedMult) {
  const raw = Math.max(250, Number(baseDurationMs || 3000));
  const mult = (typeof speedMult === 'number' && isFinite(speedMult) && speedMult > 0) ? speedMult : 1.0;
  return Math.max(250, Math.round(raw / mult));
}

function _formatArmyRowForSpeed(unitRow) {
  return {
    unitType: unitRow.unit_type,
    isExpansionUnit: Boolean(unitRow.is_expansion_unit),
    speedMultiplier: Number(unitRow.speed_multiplier || 1.0)
  };
}

async function _appendPlayerEvent(client, { campaignId, playerId, nextEventSeqRef, topic, simTimeMs, payload }) {
  const seq = nextEventSeqRef.value;
  nextEventSeqRef.value += 1;
  await client.query(
    `INSERT INTO player_events (campaign_id, recipient_player_id, event_seq, topic, sim_time_ms, payload)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [campaignId, playerId, seq, topic, Math.floor(Number(simTimeMs || 0)), JSON.stringify(payload || {})]
  );
  return { eventSeq: seq, topic, simTimeMs: Math.floor(Number(simTimeMs || 0)), payload: payload || {} };
}

function _getCityBarracksCountAtLevel(cityRow, troopDefId, level) {
  const groups = Array.isArray(cityRow.troop_groups) ? cityRow.troop_groups : [];
  let total = 0;
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    if (!g) continue;
    const locType = g.locationType || TROOP_LOCATION_TYPES.BARRACKS;
    const locId = g.locationId || cityRow.city_id;
    if (locType === TROOP_LOCATION_TYPES.BARRACKS && locId === cityRow.city_id &&
        g.troopDefId === troopDefId && Math.floor(Number(g.level || 1)) === level) {
      total += Math.max(0, Math.floor(Number(g.count || 0)));
    }
  }
  return total;
}

function _deductCityBarracksAtLevel(cityRow, troopDefId, level, qty) {
  const groups = Array.isArray(cityRow.troop_groups) ? cityRow.troop_groups.map(g => Object.assign({}, g)) : [];
  let remaining = Math.floor(Number(qty || 0));
  const next = [];
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    if (!g) continue;
    const locType = g.locationType || TROOP_LOCATION_TYPES.BARRACKS;
    const locId = g.locationId || cityRow.city_id;
    if (remaining > 0 && locType === TROOP_LOCATION_TYPES.BARRACKS && locId === cityRow.city_id &&
        g.troopDefId === troopDefId && Math.floor(Number(g.level || 1)) === level) {
      const cnt = Math.max(0, Math.floor(Number(g.count || 0)));
      const take = Math.min(cnt, remaining);
      g.count = cnt - take;
      remaining -= take;
      if (g.count > 0) next.push(g);
    } else if (Math.floor(Number(g.count || 0)) > 0) {
      next.push(g);
    }
  }
  cityRow.troop_groups = next;
  return remaining === 0;
}

function _addCityBarracksAtLevel(cityRow, ownerId, troopDefId, level, qty, simTimeMs) {
  const addQty = Math.max(0, Math.floor(Number(qty || 0)));
  if (addQty <= 0) return;
  const lvl = Math.max(1, Math.floor(Number(level || 1)));
  const groups = Array.isArray(cityRow.troop_groups) ? cityRow.troop_groups.map(g => Object.assign({}, g)) : [];
  let merged = false;
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    if (!g) continue;
    const locType = g.locationType || TROOP_LOCATION_TYPES.BARRACKS;
    const locId = g.locationId || cityRow.city_id;
    if (locType === TROOP_LOCATION_TYPES.BARRACKS && locId === cityRow.city_id &&
        g.troopDefId === troopDefId && Math.floor(Number(g.level || 1)) === lvl) {
      g.count = Math.max(0, Math.floor(Number(g.count || 0))) + addQty;
      merged = true;
      break;
    }
  }
  if (!merged) {
    groups.push({
      id: 'tg_' + cityRow.city_id + '_' + troopDefId + '_lv' + lvl + '_' + crypto.randomBytes(4).toString('hex'),
      ownerPlayerId: ownerId,
      troopDefId: troopDefId,
      count: addQty,
      level: lvl,
      xp: 0,
      condition: 100,
      locationType: TROOP_LOCATION_TYPES.BARRACKS,
      locationId: cityRow.city_id,
      createdAtSimMs: Math.floor(Number(simTimeMs || 0))
    });
  }
  cityRow.troop_groups = groups;
}

export async function cancelPendingArmyJobsInTx(client, campaignId, unitId) {
  await client.query(
    `UPDATE scheduled_jobs
     SET status = 'cancelled'
     WHERE campaign_id = $1 AND queue_item_id = $2
       AND job_type IN ($3, $4)
       AND status = 'pending'`,
    [campaignId, unitId, UNIT_MARCH_STEP_JOB_TYPE, ARMY_OBJECTIVE_JOB_TYPE]
  );
}

function _formatWorldThreatAsTarget(thRow) {
  if (!thRow) return null;
  const meta = thRow.metadata || {};
  return {
    id: thRow.threat_id,
    archetypeId: thRow.archetype_id || 'raider_blockade',
    name: thRow.name,
    x: Number(thRow.x),
    y: Number(thRow.y),
    status: thRow.status || MILITARY_TARGET_STATUS.ACTIVE,
    alive: Boolean(thRow.alive),
    enemyPower: Math.max(1, Math.floor(Number(meta.enemyPower || 100))),
    enemyLabel: meta.enemyLabel || 'Hostile Force',
    desc: meta.desc || '',
    icon: meta.icon || '⚔️',
    accentColor: meta.accentColor || '#ef4444',
    clearedColor: meta.clearedColor || '#34d399',
    blocksAccess: Array.isArray(meta.blocksAccess) ? meta.blocksAccess : []
  };
}

function _buildArmyWorldShim(armyRow) {
  const groups = Array.isArray(armyRow && armyRow.troop_groups) ? armyRow.troop_groups : [];
  return {
    troopGroups: groups.map((g) => Object.assign({}, g, {
      locationType: TROOP_LOCATION_TYPES.ARMY,
      locationId: armyRow.unit_id
    }))
  };
}

function _applyCasualtiesToArmyRow(armyRow, allocations) {
  const lossByGroupId = {};
  const list = Array.isArray(allocations) ? allocations : [];
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (a && a.groupId && a.lost > 0) {
      lossByGroupId[a.groupId] = (lossByGroupId[a.groupId] || 0) + Math.floor(a.lost);
    }
  }
  const src = Array.isArray(armyRow.troop_groups) ? armyRow.troop_groups : [];
  const next = [];
  for (let i = 0; i < src.length; i++) {
    const g = Object.assign({}, src[i]);
    const lost = lossByGroupId[g.id] || 0;
    const rem = Math.max(0, Math.floor(Number(g.count || 0)) - lost);
    if (rem > 0) {
      g.count = rem;
      next.push(g);
    }
  }
  armyRow.troop_groups = next;
  return computeTroopListCombatPower(next);
}

async function _failArmyTargetAlreadyClearedInTx(client, {
  campaignId,
  playerId,
  armyRow,
  cityRows,
  worldRow,
  targetId,
  reason,
  simTimeMs,
  nextEventSeqRef,
  nextJobSeqRef
}) {
  const events = [];
  await cancelPendingArmyJobsInTx(client, campaignId, armyRow.unit_id);

  const obj = Object.assign({}, armyRow.objective || {
    id: 'obj_cbt_' + armyRow.unit_id + '_' + Math.floor(simTimeMs),
    type: ARMY_OBJECTIVE_TYPES.ENGAGE_TARGET,
    targetId: targetId || null
  }, {
    status: ARMY_OBJECTIVE_STATUS.FAILED,
    jobId: null,
    dueSimTimeMs: null,
    failureReason: 'target_already_cleared'
  });

  armyRow.status = 'idle';
  armyRow.march_plan = null;
  armyRow.objective = obj;

  await client.query(
    `UPDATE world_units
     SET x = $3, y = $4, status = 'idle', march_plan = NULL, objective = $5::jsonb, version = version + 1
     WHERE campaign_id = $1 AND unit_id = $2`,
    [campaignId, armyRow.unit_id, Number(armyRow.x), Number(armyRow.y), JSON.stringify(obj)]
  );

  events.push(await _appendPlayerEvent(client, {
    campaignId,
    playerId,
    nextEventSeqRef,
    topic: STREAM_TOPICS.ARMY_OBJECTIVE_FAILED,
    simTimeMs,
    payload: {
      armyId: armyRow.unit_id,
      armyName: armyRow.short_name || armyRow.name,
      objectiveType: ARMY_OBJECTIVE_TYPES.ENGAGE_TARGET,
      targetId: targetId || obj.targetId || null,
      reason: reason || 'Military target was already cleared'
    }
  }));

  if (!armyRow.stay_deployed && worldRow) {
    const retRes = await startArmyReturnHomeInTx(client, {
      campaignId,
      playerId,
      armyRow,
      cityRows,
      worldRow,
      simTimeMs,
      nextEventSeqRef,
      nextJobSeqRef
    });
    if (retRes && Array.isArray(retRes.events)) {
      for (const ev of retRes.events) events.push(ev);
    }
  }

  return { events };
}

// Reconcile an en-route army targeting a military target ONLY when that target hex enters
// the player's authorized current vision (D-02: zero hidden-clear leaks outside vision).
export async function reconcileEnRouteArmyHiddenClearOnStepInTx(client, {
  campaignId,
  playerId,
  armyRow,
  cityRows,
  worldRow,
  currentVis,
  simTimeMs,
  nextEventSeqRef,
  nextJobSeqRef
}) {
  if (!armyRow || !armyRow.alive || armyRow.reintegrated || armyRow.unit_type !== 'army') {
    return { reconciled: false, events: [] };
  }
  const obj = armyRow.objective;
  if (!obj || obj.type !== ARMY_OBJECTIVE_TYPES.ENGAGE_TARGET || !obj.targetId) {
    return { reconciled: false, events: [] };
  }
  const tx = Number(obj.targetX);
  const ty = Number(obj.targetY);
  if (!currentVis || !currentVis.has(tx + ',' + ty)) {
    return { reconciled: false, events: [] };
  }

  // Target hex is now legitimately observed: check live world_threats status
  const thRes = await client.query(
    `SELECT threat_id, status FROM world_threats
     WHERE campaign_id = $1 AND threat_id = $2 AND threat_kind = 'military_target'`,
    [campaignId, obj.targetId]
  );
  if (thRes.rowCount > 0 && thRes.rows[0].status !== MILITARY_TARGET_STATUS.CLEARED) {
    return { reconciled: false, events: [] };
  }

  const failRes = await _failArmyTargetAlreadyClearedInTx(client, {
    campaignId,
    playerId,
    armyRow,
    cityRows,
    worldRow,
    targetId: obj.targetId,
    reason: 'Military target was already cleared',
    simTimeMs,
    nextEventSeqRef,
    nextJobSeqRef
  });
  return { reconciled: true, events: failRes.events };
}

async function _resolveAndValidateMilitaryTargetOrder(client, {
  campaignId,
  playerId,
  campaignRow,
  worldRow,
  ownedCities,
  ownedUnits,
  rawTargetId
}) {
  if (rawTargetId !== undefined && rawTargetId !== null && typeof rawTargetId !== 'string') {
    return { ok: false, code: 'INVALID_PAYLOAD', reason: 'targetId must be a string.' };
  }
  const targetId = typeof rawTargetId === 'string' ? rawTargetId.trim() : '';
  if (!targetId) return { ok: true, target: null };

  const thRes = await client.query(
    `SELECT * FROM world_threats
     WHERE campaign_id = $1 AND threat_id = $2 AND threat_kind = 'military_target'`,
    [campaignId, targetId]
  );
  if (thRes.rowCount === 0) {
    return { ok: false, code: 'TARGET_NOT_FOUND', reason: 'Military target not found on Overworld.' };
  }
  const th = thRes.rows[0];
  const tx = Number(th.x);
  const ty = Number(th.y);

  const visRes = await client.query(
    'SELECT explored_bitmap, last_known_threats FROM player_world_visibility WHERE campaign_id = $1 AND player_id = $2',
    [campaignId, playerId]
  );
  const bitmap = visRes.rowCount > 0 ? Buffer.from(visRes.rows[0].explored_bitmap) : null;
  const lastKnownThreats = (visRes.rowCount > 0 && visRes.rows[0].last_known_threats) || {};
  const lkEntry = lastKnownThreats[targetId] || null;
  const isDiscovered = Boolean(lkEntry) || (bitmap ? isHexExploredInBitmap(bitmap, Number(worldRow.width), tx, ty) : false);
  if (!isDiscovered) {
    // Fog-safe error message: do not leak undiscovered target name
    return { ok: false, code: 'TARGET_UNDISCOVERED', reason: 'Explore the Overworld to discover this target before assigning an army there.' };
  }

  // D-02 Fog Privacy: Only reject as already cleared when the player has legitimately observed the clear
  // (either currently visible OR recorded as cleared in their last_known_threats snapshot).
  // If cleared while outside this player's vision, accept the order and reconcile on observation or arrival!
  const currentVis = computeCurrentVisibilitySet({
    width: Number(worldRow.width),
    height: Number(worldRow.height),
    ownedCities,
    ownedUnits,
    cityVisionRadius: resolveCityVisionRadius(campaignRow)
  });
  const isCurrentlyVisible = currentVis.has(tx + ',' + ty);
  const knownCleared = (isCurrentlyVisible && th.status === MILITARY_TARGET_STATUS.CLEARED) ||
    Boolean(lkEntry && lkEntry.status === MILITARY_TARGET_STATUS.CLEARED);
  if (knownCleared) {
    return { ok: false, code: 'TARGET_ALREADY_CLEARED', reason: th.name + ' has already been cleared.' };
  }

  return { ok: true, target: _formatWorldThreatAsTarget(th) };
}

// ---------------------------------------------------------------------------
// 1. Idempotent Barracks Reintegration (with Safe-Halt on Missing/Lost Home City)
// ---------------------------------------------------------------------------
export async function reintegrateArmyIntoBarracksInTx(client, {
  campaignId,
  playerId,
  armyRow,
  cityRows,
  simTimeMs,
  nextEventSeqRef
}) {
  if (!armyRow || !armyRow.alive || armyRow.reintegrated || armyRow.status === 'retired') {
    return { ok: false, skipped: true, reason: 'already_reintegrated', events: [] };
  }
  const events = [];
  const homeCityId = armyRow.origin_city_id || null;
  const homeCity = homeCityId
    ? (cityRows || []).find(c => c && c.city_id === homeCityId && c.owner_player_id === playerId)
    : null;

  if (!homeCity) {
    // Safe recovery policy: if home city is missing or no longer owned, halt safely & preserve troops
    // NEVER substitute the currently selected city or discard troops.
    const failedObj = Object.assign({}, armyRow.objective || {
      id: 'obj_ret_' + armyRow.unit_id + '_' + Math.floor(simTimeMs),
      type: ARMY_OBJECTIVE_TYPES.RETURN_HOME,
      startSimTimeMs: Math.floor(simTimeMs)
    }, {
      status: ARMY_OBJECTIVE_STATUS.FAILED,
      jobId: null,
      dueSimTimeMs: null,
      failureReason: 'home_city_unavailable'
    });
    armyRow.status = 'idle';
    armyRow.march_plan = null;
    armyRow.objective = failedObj;
    await client.query(
      `UPDATE world_units
       SET status = 'idle', march_plan = NULL, objective = $3::jsonb, version = version + 1
       WHERE campaign_id = $1 AND unit_id = $2`,
      [campaignId, armyRow.unit_id, JSON.stringify(failedObj)]
    );
    events.push(await _appendPlayerEvent(client, {
      campaignId,
      playerId,
      nextEventSeqRef,
      topic: STREAM_TOPICS.ARMY_OBJECTIVE_FAILED,
      simTimeMs,
      payload: {
        armyId: armyRow.unit_id,
        armyName: armyRow.short_name || armyRow.name,
        objectiveType: failedObj.type || ARMY_OBJECTIVE_TYPES.RETURN_HOME,
        reason: 'Home city unavailable; army halted to preserve troops'
      }
    }));
    return { ok: false, reason: 'home_city_unavailable', events };
  }

  const armyGroups = Array.isArray(armyRow.troop_groups) ? armyRow.troop_groups : [];
  let totalReturned = 0;
  for (let i = 0; i < armyGroups.length; i++) {
    const g = armyGroups[i];
    if (!g) continue;
    const cnt = Math.max(0, Math.floor(Number(g.count || 0)));
    if (cnt <= 0) continue;
    _addCityBarracksAtLevel(homeCity, playerId, g.troopDefId, g.level || 1, cnt, simTimeMs);
    totalReturned += cnt;
  }

  // Persist home city troop restoration atomically
  await client.query(
    `UPDATE cities
     SET troop_groups = $3::jsonb, version = version + 1
     WHERE campaign_id = $1 AND city_id = $2`,
    [campaignId, homeCity.city_id, JSON.stringify(homeCity.troop_groups)]
  );

  const completedObj = armyRow.objective
    ? Object.assign({}, armyRow.objective, { status: ARMY_OBJECTIVE_STATUS.COMPLETED, jobId: null, dueSimTimeMs: null })
    : null;
  armyRow.troop_groups = [];
  armyRow.reintegrated = true;
  armyRow.alive = false;
  armyRow.status = 'retired';
  armyRow.march_plan = null;
  armyRow.objective = completedObj;

  await client.query(
    `UPDATE world_units
     SET troop_groups = '[]'::jsonb,
         reintegrated = TRUE,
         alive = FALSE,
         status = 'retired',
         march_plan = NULL,
         objective = $3::jsonb,
         version = version + 1
     WHERE campaign_id = $1 AND unit_id = $2`,
    [campaignId, armyRow.unit_id, completedObj ? JSON.stringify(completedObj) : null]
  );

  events.push(await _appendPlayerEvent(client, {
    campaignId,
    playerId,
    nextEventSeqRef,
    topic: STREAM_TOPICS.ARMY_REINTEGRATED,
    simTimeMs,
    payload: {
      armyId: armyRow.unit_id,
      armyName: armyRow.short_name || armyRow.name,
      homeCityId: homeCity.city_id,
      homeCityName: homeCity.name,
      troopsReturned: totalReturned
    }
  }));

  return { ok: true, homeCityId: homeCity.city_id, troopsReturned: totalReturned, events };
}

// ---------------------------------------------------------------------------
// 2. Start Return Home (Cancel Superseded Jobs, Schedule March or Reintegrate)
// ---------------------------------------------------------------------------
export async function startArmyReturnHomeInTx(client, {
  campaignId,
  playerId,
  armyRow,
  cityRows,
  worldRow,
  simTimeMs,
  nextEventSeqRef,
  nextJobSeqRef
}) {
  if (!armyRow || !armyRow.alive || armyRow.reintegrated || armyRow.unit_type !== 'army') {
    return { ok: false, reason: 'Deployed Field Army not found', events: [] };
  }
  const events = [];
  const homeCityId = armyRow.origin_city_id || null;
  const homeCity = homeCityId
    ? (cityRows || []).find(c => c && c.city_id === homeCityId && c.owner_player_id === playerId)
    : null;

  await cancelPendingArmyJobsInTx(client, campaignId, armyRow.unit_id);

  if (!homeCity) {
    const failedObj = Object.assign({}, armyRow.objective || {
      id: 'obj_ret_' + armyRow.unit_id + '_' + Math.floor(simTimeMs),
      type: ARMY_OBJECTIVE_TYPES.RETURN_HOME,
      startSimTimeMs: Math.floor(simTimeMs)
    }, {
      status: ARMY_OBJECTIVE_STATUS.FAILED,
      jobId: null,
      dueSimTimeMs: null,
      failureReason: 'home_city_unavailable'
    });
    armyRow.status = 'idle';
    armyRow.march_plan = null;
    armyRow.objective = failedObj;
    await client.query(
      `UPDATE world_units
       SET status = 'idle', march_plan = NULL, objective = $3::jsonb, version = version + 1
       WHERE campaign_id = $1 AND unit_id = $2`,
      [campaignId, armyRow.unit_id, JSON.stringify(failedObj)]
    );
    events.push(await _appendPlayerEvent(client, {
      campaignId,
      playerId,
      nextEventSeqRef,
      topic: STREAM_TOPICS.ARMY_OBJECTIVE_FAILED,
      simTimeMs,
      payload: {
        armyId: armyRow.unit_id,
        armyName: armyRow.short_name || armyRow.name,
        objectiveType: ARMY_OBJECTIVE_TYPES.RETURN_HOME,
        reason: 'Home city unavailable; army halted to preserve troops'
      }
    }));
    return { ok: false, reason: 'home_city_unavailable', events };
  }

  const retObjective = {
    id: 'obj_ret_' + armyRow.unit_id + '_' + Math.floor(simTimeMs),
    type: ARMY_OBJECTIVE_TYPES.RETURN_HOME,
    status: ARMY_OBJECTIVE_STATUS.ACCEPTED,
    targetX: Number(homeCity.x),
    targetY: Number(homeCity.y),
    jobId: null,
    startSimTimeMs: Math.floor(simTimeMs),
    dueSimTimeMs: null
  };
  armyRow.objective = retObjective;

  if (Number(armyRow.x) === Number(homeCity.x) && Number(armyRow.y) === Number(homeCity.y)) {
    retObjective.status = ARMY_OBJECTIVE_STATUS.ARRIVED;
    const reint = await reintegrateArmyIntoBarracksInTx(client, {
      campaignId,
      playerId,
      armyRow,
      cityRows,
      simTimeMs,
      nextEventSeqRef
    });
    return {
      ok: reint.ok,
      reason: reint.reason,
      homeCityId: homeCity.city_id,
      stepsCount: 0,
      reintegratedImmediately: reint.ok,
      troopsReturned: reint.troopsReturned || 0,
      events: events.concat(reint.events || [])
    };
  }

  const owView = _buildOverworldViewFromWorldRow(worldRow);
  const path = findOverworldPath(owView, Number(armyRow.x), Number(armyRow.y), Number(homeCity.x), Number(homeCity.y));
  if (!path || path.length === 0) {
    retObjective.status = ARMY_OBJECTIVE_STATUS.FAILED;
    retObjective.failureReason = 'return_path_unreachable';
    armyRow.status = 'idle';
    armyRow.march_plan = null;
    await client.query(
      `UPDATE world_units
       SET status = 'idle', march_plan = NULL, objective = $3::jsonb, version = version + 1
       WHERE campaign_id = $1 AND unit_id = $2`,
      [campaignId, armyRow.unit_id, JSON.stringify(retObjective)]
    );
    events.push(await _appendPlayerEvent(client, {
      campaignId,
      playerId,
      nextEventSeqRef,
      topic: STREAM_TOPICS.ARMY_OBJECTIVE_FAILED,
      simTimeMs,
      payload: {
        armyId: armyRow.unit_id,
        armyName: armyRow.short_name || armyRow.name,
        objectiveType: ARMY_OBJECTIVE_TYPES.RETURN_HOME,
        reason: 'Return path to home city is unreachable'
      }
    }));
    return { ok: false, reason: 'return_path_unreachable', events };
  }

  const speedMult = computeUnitStrategicSpeedMultiplier(_formatArmyRowForSpeed(armyRow));
  const totalMs = path.reduce((sum, st) => sum + _computeStepDurationMs(st.stepDurationMs, speedMult), 0);
  const firstStep = path[0];
  const firstDur = _computeStepDurationMs(firstStep.stepDurationMs, speedMult);
  const firstDueMs = Math.floor(simTimeMs) + firstDur;
  const jobId = 'march_' + armyRow.unit_id + '_' + crypto.randomBytes(6).toString('hex');
  const seq = nextJobSeqRef.value;
  nextJobSeqRef.value += 1;

  retObjective.status = ARMY_OBJECTIVE_STATUS.TRAVELING;
  const marchPlan = {
    intent: 'return_home',
    targetCityId: homeCity.city_id,
    targetX: Number(homeCity.x),
    targetY: Number(homeCity.y),
    remainingPath: path,
    totalDurationMs: totalMs,
    activeJobId: jobId,
    stepStartSimTimeMs: Math.floor(simTimeMs),
    stepDueSimTimeMs: firstDueMs,
    fromX: Number(armyRow.x),
    fromY: Number(armyRow.y),
    toX: Number(firstStep.x),
    toY: Number(firstStep.y)
  };

  armyRow.status = 'returning';
  armyRow.march_plan = marchPlan;
  armyRow.objective = retObjective;

  await client.query(
    `INSERT INTO scheduled_jobs (
       job_id, campaign_id, owner_player_id, city_id, job_type, queue_item_id, due_sim_time_ms, seq, status, payload
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', $9::jsonb)`,
    [
      jobId,
      campaignId,
      playerId,
      homeCity.city_id,
      UNIT_MARCH_STEP_JOB_TYPE,
      armyRow.unit_id,
      firstDueMs,
      seq,
      JSON.stringify({
        unitId: armyRow.unit_id,
        fromX: Number(armyRow.x),
        fromY: Number(armyRow.y),
        toX: Number(firstStep.x),
        toY: Number(firstStep.y),
        startSimTimeMs: Math.floor(simTimeMs),
        stepDurationMs: firstDur
      })
    ]
  );

  await client.query(
    `UPDATE world_units
     SET status = 'returning', march_plan = $3::jsonb, objective = $4::jsonb, version = version + 1
     WHERE campaign_id = $1 AND unit_id = $2`,
    [campaignId, armyRow.unit_id, JSON.stringify(marchPlan), JSON.stringify(retObjective)]
  );

  events.push(await _appendPlayerEvent(client, {
    campaignId,
    playerId,
    nextEventSeqRef,
    topic: STREAM_TOPICS.ARMY_RETURNING,
    simTimeMs,
    payload: {
      armyId: armyRow.unit_id,
      armyName: armyRow.short_name || armyRow.name,
      homeCityId: homeCity.city_id,
      homeCityName: homeCity.name,
      stepsCount: path.length
    }
  }));

  return { ok: true, homeCityId: homeCity.city_id, stepsCount: path.length, events };
}

// ---------------------------------------------------------------------------
// 3. Handle Army Arrival (Return Reintegration, Target Combat Round 1, or Patrol Scheduling)
// ---------------------------------------------------------------------------
export async function handleArmyArrivalInTx(client, {
  campaignId,
  playerId,
  armyRow,
  cityRows,
  worldRow,
  campaignRow,
  ownedUnits,
  simTimeMs,
  nextEventSeqRef,
  nextJobSeqRef
}) {
  if (!armyRow || !armyRow.alive || armyRow.reintegrated) {
    return { events: [] };
  }
  const events = [];
  const obj = armyRow.objective;
  if (!obj) {
    armyRow.status = 'idle';
    await client.query(
      `UPDATE world_units SET status = 'idle', march_plan = NULL, version = version + 1 WHERE campaign_id = $1 AND unit_id = $2`,
      [campaignId, armyRow.unit_id]
    );
    return { events };
  }

  obj.status = ARMY_OBJECTIVE_STATUS.ARRIVED;

  if (obj.type === ARMY_OBJECTIVE_TYPES.RETURN_HOME) {
    const reint = await reintegrateArmyIntoBarracksInTx(client, {
      campaignId,
      playerId,
      armyRow,
      cityRows,
      simTimeMs,
      nextEventSeqRef
    });
    return { events: events.concat(reint.events || []), reintegrated: reint.ok };
  }

  if (obj.type === ARMY_OBJECTIVE_TYPES.ENGAGE_TARGET) {
    const targetId = obj.targetId || null;
    // Leaf lock on world_threats (after player, cities, world_units, scheduled_jobs, visibility)
    const thRes = targetId
      ? await client.query(
        `SELECT * FROM world_threats
         WHERE campaign_id = $1 AND threat_id = $2 AND threat_kind = 'military_target'
         FOR UPDATE`,
        [campaignId, targetId]
      )
      : { rowCount: 0, rows: [] };

    const thRow = thRes.rowCount > 0 ? thRes.rows[0] : null;
    if (!thRow || thRow.status === MILITARY_TARGET_STATUS.CLEARED) {
      if (campaignRow && worldRow && ownedUnits) {
        await refreshPlayerVisibilityInTx(client, {
          campaignRow,
          playerId,
          worldRow,
          ownedCities: cityRows,
          ownedUnits,
          simTimeMs
        });
      }
      const failRes = await _failArmyTargetAlreadyClearedInTx(client, {
        campaignId,
        playerId,
        armyRow,
        cityRows,
        worldRow,
        targetId,
        reason: 'Military target is already cleared',
        simTimeMs,
        nextEventSeqRef,
        nextJobSeqRef
      });
      return { events: events.concat(failRes.events || []) };
    }

    const target = _formatWorldThreatAsTarget(thRow);
    const roundDur = Math.max(250, Number(ARMY_COMBAT_ROUND_DURATION_MS || ARMY_COMBAT_DURATION_MS || 3000));
    const worldShim = _buildArmyWorldShim(armyRow);
    const armyShim = {
      id: armyRow.unit_id,
      shortName: armyRow.short_name,
      name: armyRow.name,
      homeCityId: armyRow.origin_city_id || null,
      x: Number(armyRow.x),
      y: Number(armyRow.y)
    };
    const battle = createMilitaryBattleState(worldShim, armyShim, target, Math.floor(simTimeMs), roundDur);
    battle.battleId = 'battle_' + armyRow.unit_id + '_' + target.id + '_' + Math.floor(simTimeMs) + '_' + crypto.randomBytes(3).toString('hex');

    const dueMs = Math.floor(simTimeMs) + roundDur;
    const jobId = 'army_cbt_' + armyRow.unit_id + '_r1_' + crypto.randomBytes(6).toString('hex');
    const seq = nextJobSeqRef.value;
    nextJobSeqRef.value += 1;

    obj.status = ARMY_OBJECTIVE_STATUS.IN_PROGRESS;
    obj.jobId = jobId;
    obj.startSimTimeMs = Math.floor(simTimeMs);
    obj.dueSimTimeMs = dueMs;
    obj.battle = battle;
    armyRow.status = 'objective_in_progress';
    armyRow.march_plan = null;
    armyRow.objective = obj;

    await client.query(
      `INSERT INTO scheduled_jobs (
         job_id, campaign_id, owner_player_id, city_id, job_type, queue_item_id, due_sim_time_ms, seq, status, payload
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', $9::jsonb)`,
      [
        jobId,
        campaignId,
        playerId,
        armyRow.origin_city_id || '',
        ARMY_OBJECTIVE_JOB_TYPE,
        armyRow.unit_id,
        dueMs,
        seq,
        JSON.stringify({
          armyId: armyRow.unit_id,
          objectiveId: obj.id,
          objectiveType: obj.type,
          targetId: target.id,
          battleId: battle.battleId,
          expectedRound: 1
        })
      ]
    );

    await client.query(
      `UPDATE world_units
       SET status = 'objective_in_progress', march_plan = NULL, objective = $3::jsonb, version = version + 1
       WHERE campaign_id = $1 AND unit_id = $2`,
      [campaignId, armyRow.unit_id, JSON.stringify(obj)]
    );

    // Emit authorized current combat details only (never planned outcome or future losses!)
    events.push(await _appendPlayerEvent(client, {
      campaignId,
      playerId,
      nextEventSeqRef,
      topic: STREAM_TOPICS.ARMY_COMBAT_STARTED,
      simTimeMs,
      payload: {
        battleId: battle.battleId,
        armyId: armyRow.unit_id,
        armyName: armyRow.short_name || armyRow.name,
        targetId: target.id,
        targetName: target.name,
        enemyPower: target.enemyPower,
        friendlyPower: battle.initialStrengths.friendlyPower,
        friendlyTroops: battle.initialStrengths.friendlyTroops,
        plannedRounds: battle.plannedRounds,
        roundDurationMs: roundDur,
        x: target.x,
        y: target.y,
        durationMs: roundDur
      }
    }));

    return { events };
  }

  if (obj.type === ARMY_OBJECTIVE_TYPES.PATROL_HEX) {
    const patrolDur = Math.max(250, Number(ARMY_PATROL_DURATION_MS || 3000));
    const dueMs = Math.floor(simTimeMs) + patrolDur;
    const jobId = 'army_obj_' + armyRow.unit_id + '_' + crypto.randomBytes(6).toString('hex');
    const seq = nextJobSeqRef.value;
    nextJobSeqRef.value += 1;

    obj.status = ARMY_OBJECTIVE_STATUS.IN_PROGRESS;
    obj.jobId = jobId;
    obj.startSimTimeMs = Math.floor(simTimeMs);
    obj.dueSimTimeMs = dueMs;
    armyRow.status = 'objective_in_progress';
    armyRow.objective = obj;

    await client.query(
      `INSERT INTO scheduled_jobs (
         job_id, campaign_id, owner_player_id, city_id, job_type, queue_item_id, due_sim_time_ms, seq, status, payload
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', $9::jsonb)`,
      [
        jobId,
        campaignId,
        playerId,
        armyRow.origin_city_id || '',
        ARMY_OBJECTIVE_JOB_TYPE,
        armyRow.unit_id,
        dueMs,
        seq,
        JSON.stringify({
          armyId: armyRow.unit_id,
          objectiveId: obj.id,
          objectiveType: obj.type
        })
      ]
    );

    await client.query(
      `UPDATE world_units
       SET status = 'objective_in_progress', march_plan = NULL, objective = $3::jsonb, version = version + 1
       WHERE campaign_id = $1 AND unit_id = $2`,
      [campaignId, armyRow.unit_id, JSON.stringify(obj)]
    );

    events.push(await _appendPlayerEvent(client, {
      campaignId,
      playerId,
      nextEventSeqRef,
      topic: STREAM_TOPICS.ARMY_OBJECTIVE_STARTED,
      simTimeMs,
      payload: {
        armyId: armyRow.unit_id,
        armyName: armyRow.short_name || armyRow.name,
        objectiveType: obj.type,
        x: Number(armyRow.x),
        y: Number(armyRow.y),
        durationMs: patrolDur
      }
    }));

    return { events };
  }

  // Fail cleanly for any unrecognized objective type (never auto-combat or auto-return)
  obj.status = ARMY_OBJECTIVE_STATUS.FAILED;
  obj.jobId = null;
  obj.dueSimTimeMs = null;
  armyRow.status = 'idle';
  await client.query(
    `UPDATE world_units
     SET x = $3, y = $4, status = 'idle', march_plan = NULL, objective = $5::jsonb, version = version + 1
     WHERE campaign_id = $1 AND unit_id = $2`,
    [campaignId, armyRow.unit_id, Number(armyRow.x), Number(armyRow.y), JSON.stringify(obj)]
  );
  return { events };
}

// ---------------------------------------------------------------------------
// 4. Resolve Due ARMY_OBJECTIVE_COMPLETE (Combat Round or Patrol) Job in Simulation-Time Order
// ---------------------------------------------------------------------------
export async function resolveArmyObjectiveJobInTx(client, {
  campaignId,
  playerId,
  job,
  armyRow,
  cityRows,
  worldRow,
  campaignRow,
  ownedUnits,
  nextEventSeqRef,
  nextJobSeqRef
}) {
  const events = [];
  if (!armyRow || !armyRow.alive || armyRow.reintegrated || armyRow.unit_type !== 'army') {
    return { events };
  }
  const obj = armyRow.objective;
  if (!obj) return { events };
  // Strict stale-callback & idempotency guard
  if (armyRow.status !== 'objective_in_progress' || obj.status !== ARMY_OBJECTIVE_STATUS.IN_PROGRESS) {
    return { events };
  }
  if (!obj.jobId || !job.job_id || obj.jobId !== job.job_id) {
    return { events };
  }

  const dueMs = Math.floor(Number(job.due_sim_time_ms));
  const p = job.payload || {};

  // --- ENGAGE_TARGET: Timed Round-Based Military Target Combat (AT-F04.4B) ---
  if (obj.type === ARMY_OBJECTIVE_TYPES.ENGAGE_TARGET) {
    const targetId = obj.targetId || p.targetId || null;
    if (p.battleId && obj.battle && obj.battle.battleId && obj.battle.battleId !== p.battleId) {
      return { events };
    }

    // Leaf lock on shared world_threats row (prevents duplicate clears & deadlocks across players)
    const thRes = targetId
      ? await client.query(
        `SELECT * FROM world_threats
         WHERE campaign_id = $1 AND threat_id = $2 AND threat_kind = 'military_target'
         FOR UPDATE`,
        [campaignId, targetId]
      )
      : { rowCount: 0, rows: [] };
    const thRow = thRes.rowCount > 0 ? thRes.rows[0] : null;

    if (!thRow || thRow.status === MILITARY_TARGET_STATUS.CLEARED) {
      // D-02: Target was already cleared by an earlier victor.
      // Stop cleanly, retain casualties already applied in prior rounds, NO additional rounds or duplicate rewards.
      await refreshPlayerVisibilityInTx(client, {
        campaignRow,
        playerId,
        worldRow,
        ownedCities: cityRows,
        ownedUnits,
        simTimeMs: dueMs
      });
      const failRes = await _failArmyTargetAlreadyClearedInTx(client, {
        campaignId,
        playerId,
        armyRow,
        cityRows,
        worldRow,
        targetId,
        reason: 'Military target was already cleared',
        simTimeMs: dueMs,
        nextEventSeqRef,
        nextJobSeqRef
      });
      return { events: events.concat(failRes.events || []) };
    }

    const target = _formatWorldThreatAsTarget(thRow);
    if (!obj.battle) {
      const roundDur = Math.max(250, Number(ARMY_COMBAT_ROUND_DURATION_MS || ARMY_COMBAT_DURATION_MS || 3000));
      obj.battle = createMilitaryBattleState(
        _buildArmyWorldShim(armyRow),
        {
          id: armyRow.unit_id,
          shortName: armyRow.short_name,
          name: armyRow.name,
          homeCityId: armyRow.origin_city_id || null,
          x: Number(armyRow.x),
          y: Number(armyRow.y)
        },
        target,
        obj.startSimTimeMs || dueMs,
        roundDur
      );
      if (!obj.battle.battleId) {
        obj.battle.battleId = 'battle_' + armyRow.unit_id + '_' + target.id + '_' + Math.floor(obj.startSimTimeMs || dueMs) + '_' + crypto.randomBytes(3).toString('hex');
      }
    }
    const battle = obj.battle;

    // Strict per-round idempotency guard: never apply the same round twice
    if (typeof p.expectedRound === 'number' && p.expectedRound !== (battle.currentRound || 0) + 1) {
      return { events };
    }

    const step = computeNextBattleRoundStep(_buildArmyWorldShim(armyRow), armyRow.unit_id, battle, dueMs);
    if (step.skipped) return { events };

    // Apply this round's casualties directly to authoritative world_units.troop_groups
    // (frees home city Barracks capacity immediately and permanently once)
    const updatedFriendlyPower = step.friendlyLosses > 0
      ? _applyCasualtiesToArmyRow(armyRow, step.allocations)
      : computeTroopListCombatPower(armyRow.troop_groups || []);

    battle.currentRound = step.round;
    battle.friendlyTotalLosses = (battle.friendlyTotalLosses || 0) + step.friendlyLosses;
    battle.enemyTotalLosses = (battle.enemyTotalLosses || 0) + step.enemyPowerLost;
    battle.plannedFriendlyLossesRemaining = Math.max(0, (battle.plannedFriendlyLossesRemaining || 0) - step.friendlyLosses);
    battle.plannedEnemyLossesRemaining = Math.max(0, (battle.plannedEnemyLossesRemaining || 0) - step.enemyPowerLost);
    battle.finalStrengths = {
      friendlyTroops: step.friendlyTroopsAfter,
      friendlyPower: updatedFriendlyPower,
      enemyPower: step.enemyPowerAfter
    };

    const roundEntry = {
      round: step.round,
      simTimeMs: dueMs,
      friendlyLosses: step.friendlyLosses,
      enemyPowerLost: step.enemyPowerLost,
      friendlyTroopsAfter: step.friendlyTroopsAfter,
      friendlyPowerAfter: updatedFriendlyPower,
      enemyPowerAfter: step.enemyPowerAfter,
      casualtyEvents: step.casualtyEvents
    };
    if (!Array.isArray(battle.rounds)) battle.rounds = [];
    battle.rounds.push(roundEntry);
    if (!Array.isArray(battle.casualtyEvents)) battle.casualtyEvents = [];
    for (let ci = 0; ci < step.casualtyEvents.length; ci++) {
      battle.casualtyEvents.push(step.casualtyEvents[ci]);
    }

    events.push(await _appendPlayerEvent(client, {
      campaignId,
      playerId,
      nextEventSeqRef,
      topic: STREAM_TOPICS.ARMY_COMBAT_ROUND_RESOLVED,
      simTimeMs: dueMs,
      payload: {
        battleId: battle.battleId,
        armyId: armyRow.unit_id,
        armyName: armyRow.short_name || armyRow.name,
        targetId: target.id,
        targetName: target.name,
        x: target.x,
        y: target.y,
        round: step.round,
        plannedRounds: battle.plannedRounds,
        friendlyLosses: step.friendlyLosses,
        enemyPowerLost: step.enemyPowerLost,
        friendlyTroopsAfter: step.friendlyTroopsAfter,
        enemyPowerAfter: step.enemyPowerAfter,
        terminal: step.terminal
      }
    }));

    // Non-terminal round: persist casualties + battle progress atomically and schedule next round
    if (!step.terminal) {
      const nextRound = battle.currentRound + 1;
      const nextDur = Math.max(250, Number(battle.roundDurationMs || ARMY_COMBAT_ROUND_DURATION_MS || 3000));
      const nextDueMs = dueMs + nextDur;
      const nextJobId = 'army_cbt_' + armyRow.unit_id + '_r' + nextRound + '_' + crypto.randomBytes(6).toString('hex');
      const seq = nextJobSeqRef.value;
      nextJobSeqRef.value += 1;

      obj.jobId = nextJobId;
      obj.startSimTimeMs = dueMs;
      obj.dueSimTimeMs = nextDueMs;
      armyRow.objective = obj;

      await client.query(
        `INSERT INTO scheduled_jobs (
           job_id, campaign_id, owner_player_id, city_id, job_type, queue_item_id, due_sim_time_ms, seq, status, payload
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', $9::jsonb)`,
        [
          nextJobId,
          campaignId,
          playerId,
          armyRow.origin_city_id || '',
          ARMY_OBJECTIVE_JOB_TYPE,
          armyRow.unit_id,
          nextDueMs,
          seq,
          JSON.stringify({
            armyId: armyRow.unit_id,
            objectiveId: obj.id,
            objectiveType: obj.type,
            targetId: target.id,
            battleId: battle.battleId,
            expectedRound: nextRound
          })
        ]
      );

      await client.query(
        `UPDATE world_units
         SET troop_groups = $3::jsonb, objective = $4::jsonb, version = version + 1
         WHERE campaign_id = $1 AND unit_id = $2`,
        [campaignId, armyRow.unit_id, JSON.stringify(armyRow.troop_groups), JSON.stringify(obj)]
      );

      return { events };
    }

    // Terminal round reached: finalize report, persist battle_reports, clear target ONLY on victory
    const isVictory = step.outcome === 'victory';
    battle.endedAtSimMs = dueMs;
    battle.outcome = step.outcome;
    battle.roundCount = battle.currentRound;
    const unlockedLabels = isVictory && Array.isArray(target.blocksAccess)
      ? target.blocksAccess.map((b) => b.label || b.targetRef)
      : [];
    battle.rewards = { unlockedLabels };

    const report = {
      battleId: battle.battleId,
      simTimeMs: dueMs,
      startedAtSimMs: battle.startedAtSimMs,
      endedAtSimMs: dueMs,
      armyId: armyRow.unit_id,
      armyName: armyRow.short_name || armyRow.name,
      homeCityId: armyRow.origin_city_id || null,
      targetId: target.id,
      targetName: target.name,
      x: target.x,
      y: target.y,
      roundCount: battle.roundCount,
      victory: isVictory,
      outcome: battle.outcome,
      armyPower: battle.initialStrengths.friendlyPower,
      enemyPower: battle.initialStrengths.enemyPower,
      initialTroops: battle.initialStrengths.friendlyTroops,
      totalLosses: battle.friendlyTotalLosses,
      survivingTroops: battle.finalStrengths.friendlyTroops,
      survivingPower: battle.finalStrengths.friendlyPower,
      enemyInitialPower: battle.initialStrengths.enemyPower,
      enemySurvivingPower: battle.finalStrengths.enemyPower,
      enemyLosses: battle.enemyTotalLosses,
      unlockedLabels,
      rounds: battle.rounds.slice(),
      casualtyEvents: battle.casualtyEvents.slice()
    };

    await client.query(
      `INSERT INTO battle_reports (
         campaign_id, battle_id, owner_player_id, army_id, army_name, home_city_id,
         target_id, target_name, target_x, target_y, outcome, victory, round_count,
         started_at_sim_ms, ended_at_sim_ms, report_json
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb)
       ON CONFLICT (campaign_id, battle_id) DO NOTHING`,
      [
        campaignId,
        battle.battleId,
        playerId,
        armyRow.unit_id,
        armyRow.short_name || armyRow.name,
        armyRow.origin_city_id || null,
        target.id,
        target.name,
        target.x,
        target.y,
        battle.outcome,
        isVictory,
        battle.roundCount,
        Math.floor(Number(battle.startedAtSimMs || dueMs)),
        dueMs,
        JSON.stringify(report)
      ]
    );

    armyRow.last_combat_result = report;
    obj.jobId = null;
    obj.dueSimTimeMs = null;
    armyRow.status = 'idle';

    if (isVictory) {
      // D-01: Clear target campaign-wide exactly once
      await client.query(
        `UPDATE world_threats
         SET status = 'cleared',
             alive = FALSE,
             cleared_at_sim_ms = $3,
             cleared_by_player_id = $4,
             cleared_by_army_id = $5,
             version = version + 1
         WHERE campaign_id = $1 AND threat_id = $2`,
        [campaignId, target.id, dueMs, playerId, armyRow.unit_id]
      );

      obj.status = ARMY_OBJECTIVE_STATUS.COMPLETED;
      armyRow.objective = obj;

      await client.query(
        `UPDATE world_units
         SET status = 'idle',
             troop_groups = $3::jsonb,
             objective = $4::jsonb,
             last_combat_result = $5::jsonb,
             version = version + 1
         WHERE campaign_id = $1 AND unit_id = $2`,
        [campaignId, armyRow.unit_id, JSON.stringify(armyRow.troop_groups), JSON.stringify(obj), JSON.stringify(report)]
      );

      await refreshPlayerVisibilityInTx(client, {
        campaignRow,
        playerId,
        worldRow,
        ownedCities: cityRows,
        ownedUnits,
        simTimeMs: dueMs
      });

      events.push(await _appendPlayerEvent(client, {
        campaignId,
        playerId,
        nextEventSeqRef,
        topic: STREAM_TOPICS.ARMY_COMBAT_RESOLVED,
        simTimeMs: dueMs,
        payload: report
      }));
      events.push(await _appendPlayerEvent(client, {
        campaignId,
        playerId,
        nextEventSeqRef,
        topic: STREAM_TOPICS.MILITARY_TARGET_CLEARED,
        simTimeMs: dueMs,
        payload: {
          targetId: target.id,
          targetName: target.name,
          armyId: armyRow.unit_id,
          armyName: armyRow.short_name || armyRow.name,
          unlockedLabels,
          x: target.x,
          y: target.y
        }
      }));

      // Clean up any OTHER active armies owned by this SAME player targeting this now-cleared target
      // (Other players' armies are NEVER touched here — they reconcile in their own transactions!)
      for (let oi = 0; oi < (ownedUnits || []).length; oi++) {
        const other = ownedUnits[oi];
        if (!other || !other.alive || other.reintegrated || other.unit_type !== 'army') continue;
        if (other.unit_id === armyRow.unit_id) continue;
        const oObj = other.objective;
        if (!oObj || oObj.type !== ARMY_OBJECTIVE_TYPES.ENGAGE_TARGET || oObj.targetId !== target.id) continue;
        if (oObj.status === ARMY_OBJECTIVE_STATUS.COMPLETED || oObj.status === ARMY_OBJECTIVE_STATUS.FAILED) continue;
        const cleanRes = await _failArmyTargetAlreadyClearedInTx(client, {
          campaignId,
          playerId,
          armyRow: other,
          cityRows,
          worldRow,
          targetId: target.id,
          reason: 'Military target was already cleared by another army',
          simTimeMs: dueMs,
          nextEventSeqRef,
          nextJobSeqRef
        });
        for (const ev of (cleanRes.events || [])) events.push(ev);
      }

      if (!armyRow.stay_deployed) {
        const retRes = await startArmyReturnHomeInTx(client, {
          campaignId,
          playerId,
          armyRow,
          cityRows,
          worldRow,
          simTimeMs: dueMs,
          nextEventSeqRef,
          nextJobSeqRef
        });
        if (retRes && Array.isArray(retRes.events)) {
          for (const ev of retRes.events) events.push(ev);
        }
      }
    } else {
      // Defeat: target remains active; survivors ALWAYS retreat home to Barracks
      obj.status = ARMY_OBJECTIVE_STATUS.FAILED;
      obj.failureReason = 'combat_defeat';
      armyRow.objective = obj;

      await client.query(
        `UPDATE world_units
         SET status = 'idle',
             troop_groups = $3::jsonb,
             objective = $4::jsonb,
             last_combat_result = $5::jsonb,
             version = version + 1
         WHERE campaign_id = $1 AND unit_id = $2`,
        [campaignId, armyRow.unit_id, JSON.stringify(armyRow.troop_groups), JSON.stringify(obj), JSON.stringify(report)]
      );

      events.push(await _appendPlayerEvent(client, {
        campaignId,
        playerId,
        nextEventSeqRef,
        topic: STREAM_TOPICS.ARMY_COMBAT_RESOLVED,
        simTimeMs: dueMs,
        payload: report
      }));

      const retRes = await startArmyReturnHomeInTx(client, {
        campaignId,
        playerId,
        armyRow,
        cityRows,
        worldRow,
        simTimeMs: dueMs,
        nextEventSeqRef,
        nextJobSeqRef
      });
      if (retRes && Array.isArray(retRes.events)) {
        for (const ev of retRes.events) events.push(ev);
      }
    }

    return { events };
  }

  if (obj.type !== ARMY_OBJECTIVE_TYPES.PATROL_HEX) {
    return { events };
  }
  obj.status = ARMY_OBJECTIVE_STATUS.COMPLETED;
  obj.jobId = null;
  obj.dueSimTimeMs = null;
  armyRow.status = 'idle';
  armyRow.objective = obj;

  await client.query(
    `UPDATE world_units
     SET status = 'idle', objective = $3::jsonb, version = version + 1
     WHERE campaign_id = $1 AND unit_id = $2`,
    [campaignId, armyRow.unit_id, JSON.stringify(obj)]
  );

  await refreshPlayerVisibilityInTx(client, {
    campaignRow,
    playerId,
    worldRow,
    ownedCities: cityRows,
    ownedUnits,
    simTimeMs: dueMs
  });

  events.push(await _appendPlayerEvent(client, {
    campaignId,
    playerId,
    nextEventSeqRef,
    topic: STREAM_TOPICS.ARMY_OBJECTIVE_COMPLETED,
    simTimeMs: dueMs,
    payload: {
      armyId: armyRow.unit_id,
      armyName: armyRow.short_name || armyRow.name,
      objectiveType: obj.type,
      x: Number(armyRow.x),
      y: Number(armyRow.y),
      stayDeployed: Boolean(armyRow.stay_deployed)
    }
  }));

  if (!armyRow.stay_deployed) {
    const retRes = await startArmyReturnHomeInTx(client, {
      campaignId,
      playerId,
      armyRow,
      cityRows,
      worldRow,
      simTimeMs: dueMs,
      nextEventSeqRef,
      nextJobSeqRef
    });
    if (retRes && Array.isArray(retRes.events)) {
      for (const ev of retRes.events) events.push(ev);
    }
  }

  return { events };
}

// ---------------------------------------------------------------------------
// 5. Execute Authoritative Field Army Commands Inside Locked Transaction
// ---------------------------------------------------------------------------
export async function executeArmyCommandInTx(client, {
  campaignRow,
  playerRow,
  cityRows,
  cmdType,
  payload,
  simTimeMs
}) {
  const campaignId = campaignRow.campaign_id;
  const playerId = playerRow.player_id;
  const p = payload || {};

  const worldRow = await ensureCampaignWorldInitialized(client, campaignRow);
  const owView = _buildOverworldViewFromWorldRow(worldRow);

  // Lock player's world_units in deterministic order (canonical lock order: campaign_players -> cities -> world_units)
  const unitsRes = await client.query(
    `SELECT * FROM world_units
     WHERE campaign_id = $1 AND owner_player_id = $2 AND alive = TRUE
     ORDER BY unit_id ASC
     FOR UPDATE`,
    [campaignId, playerId]
  );
  const ownedUnits = unitsRes.rows;

  await ensurePlayerWorldInitialized(client, {
    campaignRow,
    playerId,
    worldRow,
    ownedCities: cityRows,
    ownedUnits
  });

  const nextEventSeqRef = { value: Number(playerRow.next_event_seq || 1) };
  const nextJobSeqRef = { value: Number(playerRow.next_job_seq || 1) };

  const persistPlayerSeqs = async () => {
    playerRow.next_event_seq = nextEventSeqRef.value;
    playerRow.next_job_seq = nextJobSeqRef.value;
    const uRes = await client.query(
      `UPDATE campaign_players
       SET next_event_seq = $3, next_job_seq = $4, version = version + 1
       WHERE campaign_id = $1 AND player_id = $2
       RETURNING version`,
      [campaignId, playerId, nextEventSeqRef.value, nextJobSeqRef.value]
    );
    if (uRes.rowCount > 0) playerRow.version = Number(uRes.rows[0].version);
  };

  const reject = (reason, code) => ({ ok: false, code: code || 'DOMAIN_REJECTED', reason, events: [] });

  // -------------------------------------------------------------------------
  // CMD_DEPLOY_ARMY (Hex/Patrol OR Discovered Military Target)
  // -------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.DEPLOY_ARMY) {
    const homeCityId = typeof p.homeCityId === 'string' ? p.homeCityId.trim() : '';
    if (!homeCityId) {
      return reject('Explicit homeCityId is required for CMD_DEPLOY_ARMY.');
    }
    const city = (cityRows || []).find(c => c && c.city_id === homeCityId && c.owner_player_id === playerId);
    if (!city) {
      return reject('Home city not found or not owned by player.');
    }

    let militaryTarget = null;
    if (p.targetId !== undefined && p.targetId !== null && String(p.targetId).trim() !== '') {
      const mtCheck = await _resolveAndValidateMilitaryTargetOrder(client, {
        campaignId,
        playerId,
        campaignRow,
        worldRow,
        ownedCities: cityRows,
        ownedUnits,
        rawTargetId: p.targetId
      });
      if (!mtCheck.ok) {
        return reject(mtCheck.reason, mtCheck.code);
      }
      militaryTarget = mtCheck.target;
    }

    const targetX = militaryTarget ? militaryTarget.x : p.targetX;
    const targetY = militaryTarget ? militaryTarget.y : p.targetY;
    if (typeof targetX !== 'number' || typeof targetY !== 'number' || !Number.isInteger(targetX) || !Number.isInteger(targetY)) {
      return reject('Invalid target coordinates for deployment.');
    }
    if (p.stayDeployed !== undefined && typeof p.stayDeployed !== 'boolean') {
      return reject('stayDeployed must be a boolean.');
    }
    if (!isInOverworldBounds(owView, targetX, targetY) || !isOverworldTilePassable(owView, targetX, targetY)) {
      return reject('Target hex (' + targetX + ', ' + targetY + ') is impassable or out of bounds.');
    }
    if (targetX === Number(city.x) && targetY === Number(city.y)) {
      return reject('Select a destination outside the home city to deploy a Field Army.');
    }

    const path = findOverworldPath(owView, Number(city.x), Number(city.y), targetX, targetY);
    if (!path || path.length === 0) {
      return reject('No passable hex route from ' + city.name + ' to (' + targetX + ', ' + targetY + ').');
    }

    const rawTroops = Array.isArray(p.troops) ? p.troops : [];
    if (rawTroops.length === 0) {
      return reject('Select at least one troop to deploy.');
    }
    if (rawTroops.length > 64) {
      return reject('Too many troop entries in deployment request.');
    }

    const aggregatedMap = {};
    const aggregatedList = [];
    let totalTroops = 0;
    for (let i = 0; i < rawTroops.length; i++) {
      const entry = rawTroops[i];
      if (!entry || typeof entry !== 'object') {
        return reject('Invalid troop entry in deployment.');
      }
      const td = getTroopDefinition(entry.troopDefId);
      if (!td) return reject('Unknown troop type in deployment: ' + String(entry.troopDefId));
      const lvl = p.troops[i].level !== undefined ? entry.level : 1;
      const qty = entry.quantity;
      if (typeof lvl !== 'number' || !Number.isInteger(lvl) || lvl < 1 || typeof qty !== 'number' || !Number.isInteger(qty) || qty < 1) {
        return reject('Invalid troop level or quantity in deployment.');
      }
      const key = td.id + ':' + lvl;
      if (!aggregatedMap[key]) {
        aggregatedMap[key] = { troopDefId: td.id, level: lvl, quantity: 0 };
        aggregatedList.push(aggregatedMap[key]);
      }
      aggregatedMap[key].quantity += qty;
      totalTroops += qty;
    }

    if (totalTroops <= 0) {
      return reject('Select at least one troop to deploy.');
    }

    // Validate all aggregated stacks against locked home city Barracks BEFORE mutating any state
    for (let i = 0; i < aggregatedList.length; i++) {
      const req = aggregatedList[i];
      const available = _getCityBarracksCountAtLevel(city, req.troopDefId, req.level);
      if (available < req.quantity) {
        return reject('Insufficient Barracks troops for ' + req.troopDefId + ' Lv ' + req.level + ' (need ' + req.quantity + ', have ' + available + ').');
      }
    }

    // Allocate collision-free monotonic armyId using already-locked campaign_players.next_job_seq
    // (avoids FOR SHARE -> FOR NO KEY UPDATE lock upgrade deadlock on campaigns!)
    const armySeq = nextJobSeqRef.value;
    nextJobSeqRef.value += 1;
    const armyId = 'army_' + armySeq + '_' + crypto.randomBytes(6).toString('hex');
    const activeOwnedArmiesForNum = ownedUnits
      .filter(u => u && u.alive && !u.reintegrated && u.unit_type === 'army')
      .map(u => ({
        id: u.unit_id,
        unitType: 'army',
        alive: true,
        reintegrated: false,
        displayNumber: u.display_number,
        shortName: u.short_name,
        name: u.name
      }));
    const displayNumber = allocateLowestArmyDisplayNumber(activeOwnedArmiesForNum);

    // Deduct from Barracks & build exact army-located troop groups
    const armyTroopGroups = [];
    for (let i = 0; i < aggregatedList.length; i++) {
      const req = aggregatedList[i];
      const deducted = _deductCityBarracksAtLevel(city, req.troopDefId, req.level, req.quantity);
      if (!deducted) {
        return reject('Failed to deduct Barracks troops atomically.');
      }
      armyTroopGroups.push({
        id: 'tg_' + armyId + '_' + req.troopDefId + '_lv' + req.level,
        ownerPlayerId: playerId,
        troopDefId: req.troopDefId,
        count: req.quantity,
        level: req.level,
        xp: 0,
        condition: 100,
        locationType: TROOP_LOCATION_TYPES.ARMY,
        locationId: armyId,
        createdAtSimMs: Math.floor(simTimeMs)
      });
    }

    const armyArch = UNIT_ARCHETYPES.army || { visionRadius: 4, maxHp: 100 };
    const stayDeployed = Boolean(p.stayDeployed);
    const speedMult = computeUnitStrategicSpeedMultiplier({ unitType: 'army', isExpansionUnit: false, speedMultiplier: 1.0 });
    const totalMs = path.reduce((sum, st) => sum + _computeStepDurationMs(st.stepDurationMs, speedMult), 0);
    const firstStep = path[0];
    const firstDur = _computeStepDurationMs(firstStep.stepDurationMs, speedMult);
    const firstDueMs = Math.floor(simTimeMs) + firstDur;
    const firstJobId = 'march_' + armyId + '_' + crypto.randomBytes(6).toString('hex');
    const jobSeq = nextJobSeqRef.value;
    nextJobSeqRef.value += 1;

    const objective = {
      id: 'obj_' + armyId + '_' + Math.floor(simTimeMs),
      type: militaryTarget ? ARMY_OBJECTIVE_TYPES.ENGAGE_TARGET : ARMY_OBJECTIVE_TYPES.PATROL_HEX,
      status: ARMY_OBJECTIVE_STATUS.TRAVELING,
      targetId: militaryTarget ? militaryTarget.id : null,
      targetName: militaryTarget ? militaryTarget.name : null,
      targetX,
      targetY,
      jobId: null,
      startSimTimeMs: Math.floor(simTimeMs),
      dueSimTimeMs: null
    };

    const marchPlan = {
      intent: militaryTarget ? 'engage_target' : 'patrol_hex',
      targetId: militaryTarget ? militaryTarget.id : null,
      targetX,
      targetY,
      remainingPath: path,
      totalDurationMs: totalMs,
      activeJobId: firstJobId,
      stepStartSimTimeMs: Math.floor(simTimeMs),
      stepDueSimTimeMs: firstDueMs,
      fromX: Number(city.x),
      fromY: Number(city.y),
      toX: Number(firstStep.x),
      toY: Number(firstStep.y)
    };

    const armyName = 'Field Army #' + displayNumber;
    const shortName = 'Army #' + displayNumber;

    // 1. Update home city Barracks troop_groups
    await client.query(
      `UPDATE cities SET troop_groups = $3::jsonb, version = version + 1
       WHERE campaign_id = $1 AND city_id = $2`,
      [campaignId, city.city_id, JSON.stringify(city.troop_groups)]
    );

    // 2. Insert world_units row
    const insertedRes = await client.query(
      `INSERT INTO world_units (
         campaign_id, unit_id, owner_player_id, origin_city_id, unit_type, is_expansion_unit,
         name, short_name, x, y, hp, max_hp, vision_radius, speed_multiplier,
         status, alive, march_plan, display_number, stay_deployed, troop_groups, objective, reintegrated
       ) VALUES (
         $1, $2, $3, $4, 'army', FALSE,
         $5, $6, $7, $8, $9, $10, $11, $12,
         'marching', TRUE, $13::jsonb, $14, $15, $16::jsonb, $17::jsonb, FALSE
       ) RETURNING *`,
      [
        campaignId,
        armyId,
        playerId,
        city.city_id,
        armyName,
        shortName,
        Number(city.x),
        Number(city.y),
        armyArch.maxHp || 100,
        armyArch.maxHp || 100,
        armyArch.visionRadius || 4,
        speedMult,
        JSON.stringify(marchPlan),
        displayNumber,
        stayDeployed,
        JSON.stringify(armyTroopGroups),
        JSON.stringify(objective)
      ]
    );
    ownedUnits.push(insertedRes.rows[0]);

    // 3. Schedule first UNIT_MARCH_STEP job
    await client.query(
      `INSERT INTO scheduled_jobs (
         job_id, campaign_id, owner_player_id, city_id, job_type, queue_item_id, due_sim_time_ms, seq, status, payload
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', $9::jsonb)`,
      [
        firstJobId,
        campaignId,
        playerId,
        city.city_id,
        UNIT_MARCH_STEP_JOB_TYPE,
        armyId,
        firstDueMs,
        jobSeq,
        JSON.stringify({
          unitId: armyId,
          fromX: Number(city.x),
          fromY: Number(city.y),
          toX: Number(firstStep.x),
          toY: Number(firstStep.y),
          startSimTimeMs: Math.floor(simTimeMs),
          stepDurationMs: firstDur
        })
      ]
    );

    // 4. Refresh visibility
    await refreshPlayerVisibilityInTx(client, {
      campaignRow,
      playerId,
      worldRow,
      ownedCities: cityRows,
      ownedUnits,
      simTimeMs
    });

    const events = [
      await _appendPlayerEvent(client, {
        campaignId,
        playerId,
        nextEventSeqRef,
        topic: STREAM_TOPICS.ARMY_DEPLOYED,
        simTimeMs,
        payload: {
          armyId,
          displayNumber,
          armyName: shortName,
          homeCityId: city.city_id,
          homeCityName: city.name,
          targetId: militaryTarget ? militaryTarget.id : null,
          targetName: militaryTarget ? militaryTarget.name : null,
          objectiveType: objective.type,
          targetX,
          targetY,
          totalTroops,
          stayDeployed
        }
      })
    ];

    await persistPlayerSeqs();
    return {
      ok: true,
      result: {
        armyId,
        displayNumber,
        homeCityId: city.city_id,
        targetId: militaryTarget ? militaryTarget.id : null,
        totalTroops,
        stepsCount: path.length,
        stayDeployed
      },
      events
    };
  }

  // -------------------------------------------------------------------------
  // CMD_REDIRECT_ARMY (Hex/Patrol, Military Target, or Home City Return)
  // -------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.REDIRECT_ARMY) {
    const armyId = typeof p.armyId === 'string' ? p.armyId.trim() : '';
    const army = ownedUnits.find(u => u && u.alive && !u.reintegrated && u.unit_type === 'army' && u.unit_id === armyId);
    if (!army) {
      return reject('Deployed Field Army not found.');
    }

    let militaryTarget = null;
    if (p.targetId !== undefined && p.targetId !== null && String(p.targetId).trim() !== '') {
      const mtCheck = await _resolveAndValidateMilitaryTargetOrder(client, {
        campaignId,
        playerId,
        campaignRow,
        worldRow,
        ownedCities: cityRows,
        ownedUnits,
        rawTargetId: p.targetId
      });
      if (!mtCheck.ok) {
        return reject(mtCheck.reason, mtCheck.code);
      }
      militaryTarget = mtCheck.target;
    }

    const targetX = militaryTarget ? militaryTarget.x : p.targetX;
    const targetY = militaryTarget ? militaryTarget.y : p.targetY;
    if (typeof targetX !== 'number' || typeof targetY !== 'number' || !Number.isInteger(targetX) || !Number.isInteger(targetY)) {
      return reject('Invalid target coordinates for redirection.');
    }
    if (p.stayDeployed !== undefined && typeof p.stayDeployed !== 'boolean') {
      return reject('stayDeployed must be a boolean.');
    }
    if (!isInOverworldBounds(owView, targetX, targetY) || !isOverworldTilePassable(owView, targetX, targetY)) {
      return reject('Target hex (' + targetX + ', ' + targetY + ') is impassable or out of bounds.');
    }

    // Redirecting to home city coordinates (when not targeting a military target) delegates cleanly to startArmyReturnHomeInTx
    const homeCity = army.origin_city_id
      ? (cityRows || []).find(c => c && c.city_id === army.origin_city_id && c.owner_player_id === playerId)
      : null;
    if (!militaryTarget && homeCity && targetX === Number(homeCity.x) && targetY === Number(homeCity.y)) {
      const retRes = await startArmyReturnHomeInTx(client, {
        campaignId,
        playerId,
        armyRow: army,
        cityRows,
        worldRow,
        simTimeMs,
        nextEventSeqRef,
        nextJobSeqRef
      });
      if (!retRes.ok) {
        if (retRes.reason === 'home_city_unavailable' || retRes.reason === 'return_path_unreachable') {
          await persistPlayerSeqs();
          const errCode = retRes.reason === 'return_path_unreachable' ? 'RETURN_PATH_UNREACHABLE' : 'HOME_CITY_UNAVAILABLE';
          return { ok: false, code: errCode, reason: retRes.reason, events: retRes.events || [], commitOnReject: true };
        }
        return reject(retRes.reason || 'Unable to return home');
      }
      await persistPlayerSeqs();
      return {
        ok: true,
        result: { armyId: army.unit_id, redirectedToReturnHome: true, stepsCount: retRes.stepsCount || 0 },
        events: retRes.events
      };
    }

    let path = [];
    if (Number(army.x) !== targetX || Number(army.y) !== targetY) {
      path = findOverworldPath(owView, Number(army.x), Number(army.y), targetX, targetY);
      if (!path || path.length === 0) {
        return reject('No passable hex route to (' + targetX + ', ' + targetY + ').');
      }
    }

    // Cancel any superseded march or objective jobs
    await cancelPendingArmyJobsInTx(client, campaignId, army.unit_id);

    if (typeof p.stayDeployed === 'boolean') {
      army.stay_deployed = p.stayDeployed;
    }

    const nextObjective = {
      id: 'obj_' + army.unit_id + '_' + Math.floor(simTimeMs) + '_' + crypto.randomBytes(2).toString('hex'),
      type: militaryTarget ? ARMY_OBJECTIVE_TYPES.ENGAGE_TARGET : ARMY_OBJECTIVE_TYPES.PATROL_HEX,
      status: ARMY_OBJECTIVE_STATUS.ACCEPTED,
      targetId: militaryTarget ? militaryTarget.id : null,
      targetName: militaryTarget ? militaryTarget.name : null,
      targetX,
      targetY,
      jobId: null,
      startSimTimeMs: Math.floor(simTimeMs),
      dueSimTimeMs: null
    };
    army.objective = nextObjective;

    const events = [];
    if (path.length === 0) {
      army.march_plan = null;
      await client.query(
        `UPDATE world_units SET stay_deployed = $3, march_plan = NULL, objective = $4::jsonb, version = version + 1
         WHERE campaign_id = $1 AND unit_id = $2`,
        [campaignId, army.unit_id, Boolean(army.stay_deployed), JSON.stringify(nextObjective)]
      );
      const arrRes = await handleArmyArrivalInTx(client, {
        campaignId,
        playerId,
        armyRow: army,
        cityRows,
        worldRow,
        campaignRow,
        ownedUnits,
        simTimeMs,
        nextEventSeqRef,
        nextJobSeqRef
      });
      for (const ev of (arrRes.events || [])) events.push(ev);
    } else {
      const speedMult = computeUnitStrategicSpeedMultiplier(_formatArmyRowForSpeed(army));
      const totalMs = path.reduce((sum, st) => sum + _computeStepDurationMs(st.stepDurationMs, speedMult), 0);
      const firstStep = path[0];
      const firstDur = _computeStepDurationMs(firstStep.stepDurationMs, speedMult);
      const firstDueMs = Math.floor(simTimeMs) + firstDur;
      const firstJobId = 'march_' + army.unit_id + '_' + crypto.randomBytes(6).toString('hex');
      const jobSeq = nextJobSeqRef.value;
      nextJobSeqRef.value += 1;

      nextObjective.status = ARMY_OBJECTIVE_STATUS.TRAVELING;
      const marchPlan = {
        intent: militaryTarget ? 'engage_target' : 'patrol_hex',
        targetId: militaryTarget ? militaryTarget.id : null,
        targetX,
        targetY,
        remainingPath: path,
        totalDurationMs: totalMs,
        activeJobId: firstJobId,
        stepStartSimTimeMs: Math.floor(simTimeMs),
        stepDueSimTimeMs: firstDueMs,
        fromX: Number(army.x),
        fromY: Number(army.y),
        toX: Number(firstStep.x),
        toY: Number(firstStep.y)
      };
      army.status = 'marching';
      army.march_plan = marchPlan;

      await client.query(
        `INSERT INTO scheduled_jobs (
           job_id, campaign_id, owner_player_id, city_id, job_type, queue_item_id, due_sim_time_ms, seq, status, payload
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', $9::jsonb)`,
        [
          firstJobId,
          campaignId,
          playerId,
          army.origin_city_id || '',
          UNIT_MARCH_STEP_JOB_TYPE,
          army.unit_id,
          firstDueMs,
          jobSeq,
          JSON.stringify({
            unitId: army.unit_id,
            fromX: Number(army.x),
            fromY: Number(army.y),
            toX: Number(firstStep.x),
            toY: Number(firstStep.y),
            startSimTimeMs: Math.floor(simTimeMs),
            stepDurationMs: firstDur
          })
        ]
      );

      await client.query(
        `UPDATE world_units
         SET status = 'marching', stay_deployed = $3, march_plan = $4::jsonb, objective = $5::jsonb, version = version + 1
         WHERE campaign_id = $1 AND unit_id = $2`,
        [campaignId, army.unit_id, Boolean(army.stay_deployed), JSON.stringify(marchPlan), JSON.stringify(nextObjective)]
      );
    }

    events.push(await _appendPlayerEvent(client, {
      campaignId,
      playerId,
      nextEventSeqRef,
      topic: STREAM_TOPICS.ARMY_REDIRECTED,
      simTimeMs,
      payload: {
        armyId: army.unit_id,
        armyName: army.short_name || army.name,
        targetId: militaryTarget ? militaryTarget.id : null,
        targetName: militaryTarget ? militaryTarget.name : null,
        objectiveType: nextObjective.type,
        targetX,
        targetY,
        stayDeployed: Boolean(army.stay_deployed)
      }
    }));

    await persistPlayerSeqs();
    return {
      ok: true,
      result: {
        armyId: army.unit_id,
        targetId: militaryTarget ? militaryTarget.id : null,
        targetX,
        targetY,
        stayDeployed: Boolean(army.stay_deployed),
        stepsCount: path.length
      },
      events
    };
  }

  // -------------------------------------------------------------------------
  // CMD_RETURN_ARMY_HOME
  // -------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.RETURN_ARMY_HOME) {
    const armyId = typeof p.armyId === 'string' ? p.armyId.trim() : '';
    const army = ownedUnits.find(u => u && u.alive && !u.reintegrated && u.unit_type === 'army' && u.unit_id === armyId);
    if (!army) {
      return reject('Deployed Field Army not found.');
    }
    const retRes = await startArmyReturnHomeInTx(client, {
      campaignId,
      playerId,
      armyRow: army,
      cityRows,
      worldRow,
      simTimeMs,
      nextEventSeqRef,
      nextJobSeqRef
    });
    if (!retRes.ok) {
      const shouldCommit = retRes.reason === 'home_city_unavailable' || retRes.reason === 'return_path_unreachable';
      if (shouldCommit) await persistPlayerSeqs();
      const errCode = retRes.reason === 'return_path_unreachable' ? 'RETURN_PATH_UNREACHABLE' : 'HOME_CITY_UNAVAILABLE';
      return {
        ok: false,
        code: errCode,
        reason: retRes.reason || 'Unable to begin return home',
        events: retRes.events || [],
        // Even on safe-halt (home_city_unavailable / return_path_unreachable), commit the safe-halt state, event & rejected receipt!
        commitOnReject: shouldCommit
      };
    }
    await persistPlayerSeqs();
    return {
      ok: true,
      result: {
        armyId: army.unit_id,
        homeCityId: army.origin_city_id,
        stepsCount: retRes.stepsCount || 0,
        reintegratedImmediately: Boolean(retRes.reintegratedImmediately),
        troopsReturned: retRes.troopsReturned || 0
      },
      events: retRes.events
    };
  }

  // -------------------------------------------------------------------------
  // CMD_SET_ARMY_RETURN_POLICY
  // -------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.SET_ARMY_RETURN_POLICY) {
    const armyId = typeof p.armyId === 'string' ? p.armyId.trim() : '';
    const army = ownedUnits.find(u => u && u.alive && !u.reintegrated && u.unit_type === 'army' && u.unit_id === armyId);
    if (!army) {
      return reject('Deployed Field Army not found.');
    }
    if (typeof p.stayDeployed !== 'boolean') {
      return reject('stayDeployed must be a boolean.');
    }
    army.stay_deployed = p.stayDeployed;
    await client.query(
      `UPDATE world_units SET stay_deployed = $3, version = version + 1 WHERE campaign_id = $1 AND unit_id = $2`,
      [campaignId, army.unit_id, p.stayDeployed]
    );
    return {
      ok: true,
      result: { armyId: army.unit_id, stayDeployed: p.stayDeployed },
      events: []
    };
  }

  return reject('Unsupported army command: ' + String(cmdType));
}
