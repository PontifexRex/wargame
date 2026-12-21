// Authoritative Field Army Deployment, Patrol, Redirect, Return & Reintegration Service (AT-F04.4A)
// Preserves exact shared troop conservation, speed, pathfinding, patrol duration, and idempotent reintegration rules.
// Strict 4A boundary: hex/patrol/return only — military target combat remains deferred to AT-F04.4B.

import crypto from 'node:crypto';
import {
  COMMAND_TYPES,
  STREAM_TOPICS,
  ARMY_PATROL_DURATION_MS
} from '../../src/wargame/constants.js';
import { UNIT_ARCHETYPES } from '../../src/wargame/data/terrain.js';
import {
  TROOP_LOCATION_TYPES,
  ARMY_OBJECTIVE_TYPES,
  ARMY_OBJECTIVE_STATUS,
  getTroopDefinition,
  allocateLowestArmyDisplayNumber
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
  refreshPlayerVisibilityInTx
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
// 3. Handle Army Arrival (Return Reintegration or Patrol Objective Scheduling)
// ---------------------------------------------------------------------------
export async function handleArmyArrivalInTx(client, {
  campaignId,
  playerId,
  armyRow,
  cityRows,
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
     SET status = 'idle', march_plan = NULL, objective = $3::jsonb, version = version + 1
     WHERE campaign_id = $1 AND unit_id = $2`,
    [campaignId, armyRow.unit_id, JSON.stringify(obj)]
  );
  return { events };
}

// ---------------------------------------------------------------------------
// 4. Resolve Due ARMY_OBJECTIVE_COMPLETE (Patrol) Job in Simulation-Time Order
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
  if (obj.type !== ARMY_OBJECTIVE_TYPES.PATROL_HEX) {
    return { events };
  }

  const dueMs = Number(job.due_sim_time_ms);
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
  // CMD_DEPLOY_ARMY (Hex/Patrol only in AT-F04.4A)
  // -------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.DEPLOY_ARMY) {
    if (p.targetId !== undefined && p.targetId !== null && String(p.targetId).trim() !== '') {
      return reject('Military target engagement is deferred to AT-F04.4B; deploy to a passable Overworld hex instead.', 'COMBAT_DEFERRED');
    }
    const homeCityId = typeof p.homeCityId === 'string' ? p.homeCityId.trim() : '';
    if (!homeCityId) {
      return reject('Explicit homeCityId is required for CMD_DEPLOY_ARMY.');
    }
    const city = (cityRows || []).find(c => c && c.city_id === homeCityId && c.owner_player_id === playerId);
    if (!city) {
      return reject('Home city not found or not owned by player.');
    }

    if (typeof p.targetX !== 'number' || typeof p.targetY !== 'number' || !Number.isInteger(p.targetX) || !Number.isInteger(p.targetY)) {
      return reject('Invalid target coordinates for deployment.');
    }
    const targetX = p.targetX;
    const targetY = p.targetY;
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
      type: ARMY_OBJECTIVE_TYPES.PATROL_HEX,
      status: ARMY_OBJECTIVE_STATUS.TRAVELING,
      targetId: null,
      targetName: null,
      targetX,
      targetY,
      jobId: null,
      startSimTimeMs: Math.floor(simTimeMs),
      dueSimTimeMs: null
    };

    const marchPlan = {
      intent: 'patrol_hex',
      targetId: null,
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
          targetId: null,
          targetName: null,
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
        targetId: null,
        totalTroops,
        stepsCount: path.length,
        stayDeployed
      },
      events
    };
  }

  // -------------------------------------------------------------------------
  // CMD_REDIRECT_ARMY (Hex/Patrol or Home City Return only in AT-F04.4A)
  // -------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.REDIRECT_ARMY) {
    if (p.targetId !== undefined && p.targetId !== null && String(p.targetId).trim() !== '') {
      return reject('Military target engagement is deferred to AT-F04.4B; redirect to a passable Overworld hex or return home instead.', 'COMBAT_DEFERRED');
    }
    const armyId = typeof p.armyId === 'string' ? p.armyId.trim() : '';
    const army = ownedUnits.find(u => u && u.alive && !u.reintegrated && u.unit_type === 'army' && u.unit_id === armyId);
    if (!army) {
      return reject('Deployed Field Army not found.');
    }

    if (typeof p.targetX !== 'number' || typeof p.targetY !== 'number' || !Number.isInteger(p.targetX) || !Number.isInteger(p.targetY)) {
      return reject('Invalid target coordinates for redirection.');
    }
    const targetX = p.targetX;
    const targetY = p.targetY;
    if (p.stayDeployed !== undefined && typeof p.stayDeployed !== 'boolean') {
      return reject('stayDeployed must be a boolean.');
    }
    if (!isInOverworldBounds(owView, targetX, targetY) || !isOverworldTilePassable(owView, targetX, targetY)) {
      return reject('Target hex (' + targetX + ', ' + targetY + ') is impassable or out of bounds.');
    }

    // Redirecting to home city coordinates delegates cleanly to startArmyReturnHomeInTx
    const homeCity = army.origin_city_id
      ? (cityRows || []).find(c => c && c.city_id === army.origin_city_id && c.owner_player_id === playerId)
      : null;
    if (homeCity && targetX === Number(homeCity.x) && targetY === Number(homeCity.y)) {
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
      type: ARMY_OBJECTIVE_TYPES.PATROL_HEX,
      status: ARMY_OBJECTIVE_STATUS.ACCEPTED,
      targetId: null,
      targetName: null,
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
        intent: 'patrol_hex',
        targetId: null,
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
        targetId: null,
        targetName: null,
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
        targetId: null,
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
