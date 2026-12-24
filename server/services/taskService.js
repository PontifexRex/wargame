// Authoritative Guided Tasks DAG Evaluation & Atomic Reward Claim Service (AT-F04.5B / D-03)
// Reuses CAMPAIGN_TASKS_DAG and creditCityResourcesAccounted with strict server-side validation,
// multi-city explicit destination enforcement, pre-city realm_stockpile fallback, and AT-F04.6 dungeon gating.

import { STREAM_TOPICS } from '../../src/wargame/constants.js';
import { COMMAND_ERROR_CODES } from '../../src/core/commandContract.js';
import { CAMPAIGN_TASKS_DAG } from '../../src/wargame/data/tasks.js';
import { creditCityResourcesAccounted } from '../../src/wargame/engine/economicRules.js';

// Dungeon-dependent tasks remain explicitly incomplete in remote mode until AT-F04.6
export const DUNGEON_DEFERRED_TASK_IDS = new Set([
  'task_march_to_dungeon',
  'task_return_with_spoils'
]);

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

function _buildInitialTaskEntry(tDef) {
  const isRoot = !tDef.prerequisites || tDef.prerequisites.length === 0;
  return {
    id: tDef.id,
    status: isRoot ? 'available' : 'locked',
    progress: 0,
    target: 1,
    completedAtSimMs: null,
    claimedAtSimMs: null
  };
}

function _cloneTaskMap(raw) {
  const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  const out = {};
  const keys = Object.keys(src);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const v = src[k];
    if (v && typeof v === 'object') {
      out[k] = {
        id: v.id || k,
        status: v.status || 'locked',
        progress: Number(v.progress || 0),
        target: Number(v.target || 1),
        completedAtSimMs: v.completedAtSimMs !== undefined && v.completedAtSimMs !== null ? Number(v.completedAtSimMs) : null,
        claimedAtSimMs: v.claimedAtSimMs !== undefined && v.claimedAtSimMs !== null ? Number(v.claimedAtSimMs) : null
      };
    }
  }
  return out;
}

function _buildEvaluationState({ playerRow, cityRows, heroRows, playerClearedMilitaryTarget }) {
  const rawStats = (playerRow && playerRow.player_stats && typeof playerRow.player_stats === 'object')
    ? playerRow.player_stats
    : {};
  const citiesMap = {};
  const allTroopGroups = [];

  for (let i = 0; i < (cityRows || []).length; i++) {
    const c = cityRows[i];
    if (!c) continue;
    const tGroups = Array.isArray(c.troop_groups) ? c.troop_groups : [];
    for (let g = 0; g < tGroups.length; g++) {
      const grp = tGroups[g];
      if (!grp) continue;
      allTroopGroups.push(Object.assign({ locationType: 'barracks' }, grp));
    }
    citiesMap[c.city_id] = {
      id: c.city_id,
      name: c.name,
      buildings: c.buildings || {},
      plots: Array.isArray(c.plots) ? c.plots : [],
      population: c.population || { current: 5, max: 10 },
      troopTrainingQueue: Array.isArray(c.troop_training_queue) ? c.troop_training_queue : []
    };
  }

  return {
    world: {
      cities: citiesMap,
      heroes: Array.isArray(heroRows) ? heroRows : [],
      troopGroups: allTroopGroups,
      stats: {
        totalUnitSteps: Number(rawStats.totalUnitSteps || 0),
        troopsTrained: Number(rawStats.troopsTrained || 0),
        heroesRecruited: Number(rawStats.heroesRecruited || 0),
        skirmishesWon: Number(rawStats.skirmishesWon || 0),
        // Explicitly zeroed for Task 12 safety: Overworld cargo banking must NOT satisfy dungeon spoils
        expeditionsBanked: 0,
        dungeonsEntered: 0
      },
      overworld: {
        pois: [],
        units: [],
        militaryTargets: playerClearedMilitaryTarget
          ? [{ id: 'player_cleared_target', status: 'cleared' }]
          : []
      }
    }
  };
}

export function formatTasksForClient(tasksMap) {
  const map = (tasksMap && typeof tasksMap === 'object') ? tasksMap : {};
  const list = [];
  for (let i = 0; i < CAMPAIGN_TASKS_DAG.length; i++) {
    const tDef = CAMPAIGN_TASKS_DAG[i];
    const entry = map[tDef.id] || _buildInitialTaskEntry(tDef);
    const isDeferred = DUNGEON_DEFERRED_TASK_IDS.has(tDef.id);
    list.push({
      id: tDef.id,
      title: tDef.title,
      desc: tDef.desc,
      category: tDef.category,
      prerequisites: tDef.prerequisites || [],
      rewardLabel: tDef.rewardLabel,
      reward: tDef.reward || {},
      status: entry.status,
      progress: Number(entry.progress || 0),
      target: Number(entry.target || 1),
      completedAtSimMs: entry.completedAtSimMs !== undefined ? entry.completedAtSimMs : null,
      claimedAtSimMs: entry.claimedAtSimMs !== undefined ? entry.claimedAtSimMs : null,
      readyToClaim: entry.status === 'completed',
      deferredUntilDungeon: isDeferred
    });
  }
  return list;
}

/**
 * Evaluates the guided task DAG from trusted DB state inside an active transaction.
 * - Preserves all prior claims (never resets progress or auto-pays rewards).
 * - Makes demonstrably satisfied eligible tasks `completed` and claimable once.
 * - Keeps dungeon-dependent tasks 11-12 incomplete until AT-F04.6.
 * - Idempotent across repeated logins, refreshes, catch-up, and restarts.
 */
export async function evaluatePlayerTasksInTx(client, {
  campaignId,
  playerRow,
  cityRows,
  heroRows = null,
  simTimeMs = 0,
  persistIfDirty = true,
  emitEvents = false,
  nextEventSeqRef = null
}) {
  const playerId = playerRow.player_id;
  const tasksState = _cloneTaskMap(playerRow.tasks);
  let dirty = false;
  const events = [];

  // Load owned heroes if caller did not pass them
  let resolvedHeroRows = heroRows;
  if (!Array.isArray(resolvedHeroRows)) {
    const hRes = await client.query(
      'SELECT hero_id, class_id, name, level FROM player_heroes WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY hero_id ASC',
      [campaignId, playerId]
    );
    resolvedHeroRows = hRes.rows;
  }

  // Strictly player-scoped military target clear check (prevents cross-player fog leaks!)
  let playerClearedMilitaryTarget = false;
  const existingTask16 = tasksState['task_clear_first_military_target'];
  if (!existingTask16 || (existingTask16.status !== 'completed' && existingTask16.status !== 'claimed')) {
    const clearCheckRes = await client.query(
      `SELECT 1 FROM world_threats
       WHERE campaign_id = $1 AND threat_kind = 'military_target' AND status = 'cleared' AND cleared_by_player_id = $2
       LIMIT 1`,
      [campaignId, playerId]
    );
    if (clearCheckRes.rowCount > 0) {
      playerClearedMilitaryTarget = true;
    } else {
      const reportCheckRes = await client.query(
        `SELECT 1 FROM battle_reports
         WHERE campaign_id = $1 AND owner_player_id = $2 AND victory = TRUE
         LIMIT 1`,
        [campaignId, playerId]
      );
      playerClearedMilitaryTarget = reportCheckRes.rowCount > 0;
    }
  }

  const evalState = _buildEvaluationState({
    playerRow,
    cityRows: cityRows || [],
    heroRows: resolvedHeroRows,
    playerClearedMilitaryTarget
  });

  // Initialize any missing DAG entries without touching existing entries
  for (let i = 0; i < CAMPAIGN_TASKS_DAG.length; i++) {
    const tDef = CAMPAIGN_TASKS_DAG[i];
    if (!tasksState[tDef.id]) {
      tasksState[tDef.id] = _buildInitialTaskEntry(tDef);
      dirty = true;
    }
  }

  const seqRef = nextEventSeqRef || { value: Number(playerRow.next_event_seq || 1) };

  // Fixed-point evaluation so chains of demonstrably satisfied prerequisites unlock & complete cleanly
  // (never auto-claiming or auto-paying rewards).
  for (let pass = 0; pass < CAMPAIGN_TASKS_DAG.length; pass++) {
    let passChanged = false;

    // Unlock step
    for (let i = 0; i < CAMPAIGN_TASKS_DAG.length; i++) {
      const tDef = CAMPAIGN_TASKS_DAG[i];
      const entry = tasksState[tDef.id];
      if (entry.status !== 'locked') continue;
      const prereqs = tDef.prerequisites || [];
      let allMet = true;
      for (let p = 0; p < prereqs.length; p++) {
        const pre = tasksState[prereqs[p]];
        if (!pre || (pre.status !== 'completed' && pre.status !== 'claimed')) {
          allMet = false;
          break;
        }
      }
      if (allMet) {
        entry.status = 'available';
        dirty = true;
        passChanged = true;
        if (emitEvents) {
          events.push(await _appendPlayerEvent(client, {
            campaignId,
            playerId,
            nextEventSeqRef: seqRef,
            topic: STREAM_TOPICS.TASK_UNLOCKED,
            simTimeMs,
            payload: { taskId: tDef.id, title: tDef.title }
          }));
        }
      }
    }

    // Evaluate progress & completion for unlocked tasks
    for (let i = 0; i < CAMPAIGN_TASKS_DAG.length; i++) {
      const tDef = CAMPAIGN_TASKS_DAG[i];
      const entry = tasksState[tDef.id];
      if (entry.status === 'locked' || entry.status === 'claimed') continue;

      let evalRes;
      if (DUNGEON_DEFERRED_TASK_IDS.has(tDef.id)) {
        // Tasks 11-12 stay incomplete until AT-F04.6 regardless of Overworld cargo banking
        evalRes = { completed: false, progress: 0, target: 1 };
        if (entry.status === 'completed') {
          entry.status = 'available';
          entry.completedAtSimMs = null;
          dirty = true;
          passChanged = true;
        }
      } else {
        evalRes = tDef.evaluate(evalState);
      }

      const nextProgress = Number(evalRes.progress || 0);
      const nextTarget = Math.max(1, Number(evalRes.target || 1));

      if (entry.progress !== nextProgress || entry.target !== nextTarget) {
        entry.progress = nextProgress;
        entry.target = nextTarget;
        dirty = true;
        if (emitEvents && entry.status === 'available' && !evalRes.completed) {
          events.push(await _appendPlayerEvent(client, {
            campaignId,
            playerId,
            nextEventSeqRef: seqRef,
            topic: STREAM_TOPICS.TASK_PROGRESS,
            simTimeMs,
            payload: {
              taskId: tDef.id,
              title: tDef.title,
              progress: entry.progress,
              target: entry.target
            }
          }));
        }
      }

      if (entry.status === 'available' && evalRes.completed) {
        entry.status = 'completed';
        entry.completedAtSimMs = Math.floor(simTimeMs || 0);
        dirty = true;
        passChanged = true;
        if (emitEvents) {
          events.push(await _appendPlayerEvent(client, {
            campaignId,
            playerId,
            nextEventSeqRef: seqRef,
            topic: STREAM_TOPICS.TASK_COMPLETED,
            simTimeMs,
            payload: {
              taskId: tDef.id,
              title: tDef.title,
              rewardLabel: tDef.rewardLabel
            }
          }));
        }
      }
    }

    if (!passChanged) break;
  }

  if (dirty && persistIfDirty) {
    playerRow.tasks = tasksState;
    if (emitEvents) {
      playerRow.next_event_seq = seqRef.value;
      await client.query(
        `UPDATE campaign_players
         SET tasks = $3::jsonb, next_event_seq = $4, version = version + 1
         WHERE campaign_id = $1 AND player_id = $2`,
        [campaignId, playerId, JSON.stringify(tasksState), seqRef.value]
      );
    } else {
      await client.query(
        `UPDATE campaign_players
         SET tasks = $3::jsonb, version = version + 1
         WHERE campaign_id = $1 AND player_id = $2`,
        [campaignId, playerId, JSON.stringify(tasksState)]
      );
    }
  } else {
    playerRow.tasks = tasksState;
  }

  return {
    tasksMap: tasksState,
    tasksList: formatTasksForClient(tasksState),
    dirty,
    events
  };
}

/**
 * Executes CMD_CLAIM_TASK_REWARD atomically inside a locked transaction.
 * Enforces prerequisite & completion checks, explicit multi-city destination validation,
 * pre-city realm_stockpile crediting, capacity/overflow accounting, and zero-mutation rejection.
 */
export async function executeClaimTaskRewardInTx(client, {
  campaignId,
  playerRow,
  cityRows,
  heroRows = null,
  scope = {},
  payload = {},
  simTimeMs = 0
}) {
  const playerId = playerRow.player_id;
  const taskId = typeof payload.taskId === 'string' ? payload.taskId.trim() : '';
  if (!taskId) {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.INVALID_PAYLOAD,
      reason: 'payload.taskId is required for CMD_CLAIM_TASK_REWARD.'
    };
  }

  const tDef = CAMPAIGN_TASKS_DAG.find((t) => t.id === taskId);
  if (!tDef) {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.INVALID_PAYLOAD,
      reason: 'Unknown task ID: ' + taskId
    };
  }

  if (DUNGEON_DEFERRED_TASK_IDS.has(taskId)) {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
      reason: 'Dungeon-dependent task "' + taskId + '" is deferred until Dungeon Delve arrives (AT-F04.6).'
    };
  }

  const nextEventSeqRef = { value: Number(playerRow.next_event_seq || 1) };

  // Evaluate from trusted DB state WITHOUT persisting prematurely (if claim rejects, zero mutation!)
  const preEval = await evaluatePlayerTasksInTx(client, {
    campaignId,
    playerRow,
    cityRows,
    heroRows,
    simTimeMs,
    persistIfDirty: false,
    emitEvents: false,
    nextEventSeqRef
  });

  const tasksState = preEval.tasksMap;
  const entry = tasksState[taskId];

  if (!entry || entry.status === 'locked') {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
      reason: 'Task prerequisites are not satisfied yet.'
    };
  }
  if (entry.status === 'claimed') {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
      reason: 'Task reward has already been claimed.'
    };
  }
  if (entry.status !== 'completed') {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
      reason: 'Task is not yet completed.'
    };
  }

  // Validate reward destination BEFORE mutating anything!
  const requestedCityId = (typeof scope.cityId === 'string' && scope.cityId.trim())
    ? scope.cityId.trim()
    : ((typeof payload.cityId === 'string' && payload.cityId.trim()) ? payload.cityId.trim() : null);

  const ownedCities = Array.isArray(cityRows) ? cityRows : [];
  const reward = (tDef.reward && typeof tDef.reward === 'object') ? tDef.reward : {};
  const rewardKeys = Object.keys(reward).filter((k) => Number(reward[k] || 0) > 0);
  const hasResourceReward = rewardKeys.length > 0;

  let recipientType = 'none';
  let recipientCity = null;
  let recipientCityId = null;
  let recipientName = null;

  if (ownedCities.length === 0) {
    if (requestedCityId) {
      return {
        ok: false,
        code: COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH,
        reason: 'Target city "' + requestedCityId + '" is not owned by this player.'
      };
    }
    recipientType = hasResourceReward ? 'realm_stockpile' : 'none';
    recipientName = hasResourceReward ? 'Realm Stockpile' : null;
  } else if (ownedCities.length === 1) {
    if (requestedCityId && requestedCityId !== ownedCities[0].city_id) {
      return {
        ok: false,
        code: COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH,
        reason: 'Target city "' + requestedCityId + '" is not owned by this player.'
      };
    }
    recipientCity = ownedCities[0];
    recipientType = hasResourceReward ? 'city' : 'none';
    recipientCityId = recipientCity.city_id;
    recipientName = recipientCity.name;
  } else {
    // Multi-city mode: explicit owned destination is REQUIRED when claiming resource rewards (and validated whenever supplied)
    if (!requestedCityId && hasResourceReward) {
      return {
        ok: false,
        code: COMMAND_ERROR_CODES.INVALID_SCOPE,
        reason: 'Ambiguous reward destination: scope.cityId is required when you own multiple cities.'
      };
    }
    if (requestedCityId) {
      const match = ownedCities.find((c) => c.city_id === requestedCityId);
      if (!match) {
        return {
          ok: false,
          code: COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH,
          reason: 'Target city "' + requestedCityId + '" is not owned by this player.'
        };
      }
      recipientCity = match;
      recipientType = hasResourceReward ? 'city' : 'none';
      recipientCityId = recipientCity.city_id;
      recipientName = recipientCity.name;
    }
  }

  // All validations passed — apply atomic claim + reward accounting + downstream unlock + events!
  const events = [];
  const credited = {};
  const lost = {};
  let updatedRealmStockpile = playerRow.realm_stockpile || { wood: 50, stone: 50, food: 100, gold: 50, water: 30, ore: 0, ingots: 0 };

  if (hasResourceReward && recipientType === 'city' && recipientCity) {
    const cityShim = {
      id: recipientCity.city_id,
      name: recipientCity.name,
      stockpile: Object.assign({}, recipientCity.stockpile || {}),
      buildings: recipientCity.buildings || {},
      plots: Array.isArray(recipientCity.plots) ? recipientCity.plots : [],
      accountingLog: Array.isArray(recipientCity.accounting_log) ? recipientCity.accounting_log.slice() : []
    };
    const capturedAccountingEvents = [];
    const miniStream = {
      publish(topic, evPayload, evSimTime) {
        capturedAccountingEvents.push({ topic, payload: evPayload, simTimeMs: evSimTime });
      }
    };
    const creditRes = creditCityResourcesAccounted(cityShim, reward, {
      respectCaps: true,
      reason: 'task_reward',
      jobId: taskId,
      simTimeMs: Math.floor(simTimeMs || 0),
      eventStream: miniStream
    });
    Object.assign(credited, creditRes.credited || {});
    Object.assign(lost, creditRes.discarded || {});

    recipientCity.stockpile = cityShim.stockpile;
    recipientCity.accounting_log = cityShim.accountingLog;
    await client.query(
      `UPDATE cities
       SET stockpile = $3::jsonb, accounting_log = $4::jsonb, version = version + 1
       WHERE campaign_id = $1 AND city_id = $2`,
      [campaignId, recipientCity.city_id, JSON.stringify(cityShim.stockpile), JSON.stringify(cityShim.accountingLog)]
    );

    for (let i = 0; i < capturedAccountingEvents.length; i++) {
      const aEv = capturedAccountingEvents[i];
      events.push(await _appendPlayerEvent(client, {
        campaignId,
        playerId,
        nextEventSeqRef,
        topic: aEv.topic,
        simTimeMs: aEv.simTimeMs || simTimeMs,
        payload: aEv.payload
      }));
    }
  } else if (hasResourceReward && recipientType === 'realm_stockpile') {
    const nextStock = Object.assign({ wood: 50, stone: 50, food: 100, gold: 50, water: 30, ore: 0, ingots: 0 }, updatedRealmStockpile);
    for (let i = 0; i < rewardKeys.length; i++) {
      const k = rewardKeys[i];
      const amt = Math.floor(Number(reward[k] || 0));
      if (amt <= 0) continue;
      nextStock[k] = Number(nextStock[k] || 0) + amt;
      credited[k] = amt;
    }
    updatedRealmStockpile = nextStock;
    playerRow.realm_stockpile = updatedRealmStockpile;
  }

  entry.status = 'claimed';
  entry.claimedAtSimMs = Math.floor(simTimeMs || 0);
  playerRow.tasks = tasksState;

  events.push(await _appendPlayerEvent(client, {
    campaignId,
    playerId,
    nextEventSeqRef,
    topic: STREAM_TOPICS.TASK_CLAIMED,
    simTimeMs,
    payload: {
      taskId,
      title: tDef.title,
      rewardLabel: tDef.rewardLabel,
      reward,
      credited,
      lost,
      recipientType,
      recipientCityId,
      recipientName
    }
  }));

  // Re-evaluate downstream unlocks (and persist everything in one UPDATE to campaign_players)
  const postEval = await evaluatePlayerTasksInTx(client, {
    campaignId,
    playerRow,
    cityRows,
    heroRows,
    simTimeMs,
    persistIfDirty: false,
    emitEvents: true,
    nextEventSeqRef
  });
  for (let i = 0; i < postEval.events.length; i++) {
    events.push(postEval.events[i]);
  }

  playerRow.tasks = postEval.tasksMap;
  playerRow.next_event_seq = nextEventSeqRef.value;

  await client.query(
    `UPDATE campaign_players
     SET tasks = $3::jsonb,
         realm_stockpile = $4::jsonb,
         next_event_seq = $5,
         version = version + 1
     WHERE campaign_id = $1 AND player_id = $2`,
    [
      campaignId,
      playerId,
      JSON.stringify(postEval.tasksMap),
      JSON.stringify(updatedRealmStockpile),
      nextEventSeqRef.value
    ]
  );

  return {
    ok: true,
    code: COMMAND_ERROR_CODES.OK,
    data: {
      taskId,
      title: tDef.title,
      rewardLabel: tDef.rewardLabel,
      reward,
      credited,
      lost,
      recipientType,
      recipientCityId,
      recipientName,
      tasks: postEval.tasksMap,
      tasksList: postEval.tasksList
    },
    events,
    mutatedCityId: recipientCityId
  };
}
