// Authoritative Settler Movement & Durable UNIT_MARCH_STEP Reconciliation Service (AT-F04.3A)
// Reuses shared spatial/pathfinding/speed rules while enforcing strict per-player visibility,
// atomic resource cache collection, expansion-settler hostile ambush parity, and deterministic job ordering.

import crypto from 'node:crypto';
import { COMMAND_TYPES, STREAM_TOPICS } from '../../src/wargame/constants.js';
import { COMMAND_ERROR_CODES } from '../../src/core/commandContract.js';
import {
  isInOverworldBounds,
  areHexesAdjacent,
  getHexNeighborInDirection,
  getHexDistance
} from '../../src/wargame/engine/hexSpatial.js';
import { computeHeroDerivedStats } from '../../src/core/heroStats.js';
import { hydrateHeroRow, dehydrateHeroObj } from './heroService.js';
import { FIELD_ACTIVITY_TYPES } from '../../src/progression/fieldExperienceService.js';
import { recordDurableHeroFieldActivityInTx } from './fieldActivityService.js';
import {
  findOverworldPath,
  isOverworldTilePassable
} from '../../src/wargame/engine/pathfinding.js';
import { computeUnitStrategicSpeedMultiplier } from '../../src/wargame/engine/expansionRules.js';
import {
  ensureCampaignWorldInitialized,
  ensurePlayerWorldInitialized,
  refreshPlayerVisibilityInTx,
  collectResourceCacheAtUnitHexInTx,
  isHexExploredInBitmap
} from './worldService.js';

import {
  ARMY_OBJECTIVE_JOB_TYPE,
  handleArmyArrivalInTx,
  resolveArmyObjectiveJobInTx,
  reconcileEnRouteArmyHiddenClearOnStepInTx
} from './armyService.js';

export const UNIT_MARCH_STEP_JOB_TYPE = 'UNIT_MARCH_STEP';

export const OVERWORLD_MOVEMENT_COMMANDS = new Set([
  COMMAND_TYPES.ORDER_UNIT_MARCH,
  COMMAND_TYPES.STEP_UNIT_ADJACENT,
  COMMAND_TYPES.CANCEL_UNIT_MARCH
]);

async function _appendPlayerEvent(client, { campaignId, playerId, nextEventSeqRef, topic, simTimeMs, payload }) {
  const seq = nextEventSeqRef.value;
  nextEventSeqRef.value += 1;
  await client.query(
    `INSERT INTO player_events (campaign_id, recipient_player_id, event_seq, topic, sim_time_ms, payload)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [campaignId, playerId, seq, topic, Math.floor(simTimeMs), JSON.stringify(payload || {})]
  );
  return { eventSeq: seq, topic, simTimeMs: Math.floor(simTimeMs), payload: payload || {} };
}

function _computeStepDurationMs(rawStepMs, speedMult) {
  return Math.max(250, Math.round((Number(rawStepMs) || 3000) / (speedMult > 0 ? speedMult : 1.0)));
}

function _formatUnitRowForSpeed(unitRow, simTimeMs) {
  let baseMult = Number(unitRow.speed_multiplier || 1.0);
  // AT-F04.5B / D-04: Forced Pace applies ONLY to individual hero_party units while server simTimeMs < expiry
  if (unitRow.unit_type === 'hero_party') {
    const untilMs = Number(unitRow.forced_pace_until_sim_time_ms || 0);
    const bonus = Number(unitRow.forced_pace_speed_bonus || 0);
    if (untilMs > Number(simTimeMs || 0) && bonus > 0) {
      baseMult = baseMult * (1 + bonus);
    }
  }
  return {
    unitType: unitRow.unit_type,
    isExpansionUnit: Boolean(unitRow.is_expansion_unit),
    speedMultiplier: baseMult
  };
}

// ---------------------------------------------------------------------------
// 1. Reconcile Due UNIT_MARCH_STEP Jobs Inside a Locked Transaction
// ---------------------------------------------------------------------------
export async function reconcileDueMarchJobsInTx(client, {
  campaignRow,
  playerRow,
  cityRows,
  simTimeMs,
  maxStepsPerPass = 64
}) {
  const campaignId = campaignRow.campaign_id;
  const playerId = playerRow.player_id;

  // Canonical lock order: cities -> player_heroes -> world_units -> scheduled_jobs -> player_world_visibility -> world_threats
  // Pre-locking actor's player_heroes here prevents any world_threats -> player_heroes lock-order inversion during skirmishes.
  const ownedHeroesRes = await client.query(
    `SELECT * FROM player_heroes
     WHERE campaign_id = $1 AND owner_player_id = $2
     ORDER BY hero_id ASC
     FOR UPDATE`,
    [campaignId, playerId]
  );
  const lockedHeroesById = new Map();
  for (let hi = 0; hi < ownedHeroesRes.rows.length; hi++) {
    lockedHeroesById.set(ownedHeroesRes.rows[hi].hero_id, ownedHeroesRes.rows[hi]);
  }

  // Lock actor's world_units BEFORE scheduled_jobs
  const ownedUnitsRes = await client.query(
    `SELECT * FROM world_units
     WHERE campaign_id = $1 AND owner_player_id = $2 AND alive = TRUE
     ORDER BY unit_id ASC
     FOR UPDATE`,
    [campaignId, playerId]
  );

  // Quick check: does this player have any pending UNIT_MARCH_STEP or ARMY_OBJECTIVE_COMPLETE jobs due now?
  const initialDueRes = await client.query(
    `SELECT * FROM scheduled_jobs
     WHERE campaign_id = $1 AND owner_player_id = $2
       AND job_type IN ($3, $4) AND status = 'pending'
       AND due_sim_time_ms <= $5
     ORDER BY due_sim_time_ms ASC, seq ASC, job_id ASC
     FOR UPDATE`,
    [campaignId, playerId, UNIT_MARCH_STEP_JOB_TYPE, ARMY_OBJECTIVE_JOB_TYPE, Math.floor(simTimeMs)]
  );
  if (initialDueRes.rowCount === 0) {
    return { didMutate: false, completedCount: 0, completedJobIds: [], events: [] };
  }

  const worldRow = await ensureCampaignWorldInitialized(client, campaignRow);
  await ensurePlayerWorldInitialized(client, {
    campaignRow,
    playerId,
    worldRow,
    ownedCities: cityRows,
    ownedUnits: ownedUnitsRes.rows
  });

  const unitsById = new Map();
  for (const u of ownedUnitsRes.rows) unitsById.set(u.unit_id, u);

  const nextEventSeqRef = { value: Number(playerRow.next_event_seq || 1) };
  const nextJobSeqRef = { value: Number(playerRow.next_job_seq || 1) };
  let realmStockpile = Object.assign(
    { wood: 50, stone: 50, food: 100, gold: 50, water: 30, ore: 0, ingots: 0 },
    playerRow.realm_stockpile || {}
  );
  let realmStockpileDirty = false;
  let playerStats = Object.assign(
    { skirmishesWon: 0, expeditionsBanked: 0, troopsTrained: 0, heroesRecruited: 0, totalUnitSteps: 0 },
    playerRow.player_stats || {}
  );
  let playerStatsDirty = false;
  const dirtyCityRows = new Map();
  const events = [];
  const completedJobIds = [];
  let stepsProcessed = 0;

  // Bounded catch-up loop: process due UNIT_MARCH_STEP and ARMY_OBJECTIVE_COMPLETE jobs in strict simulation-time order
  while (stepsProcessed < maxStepsPerPass) {
    const dueRes = await client.query(
      `SELECT * FROM scheduled_jobs
       WHERE campaign_id = $1 AND owner_player_id = $2
         AND job_type IN ($3, $4) AND status = 'pending'
         AND due_sim_time_ms <= $5
       ORDER BY due_sim_time_ms ASC, seq ASC, job_id ASC
       LIMIT 1
       FOR UPDATE`,
      [campaignId, playerId, UNIT_MARCH_STEP_JOB_TYPE, ARMY_OBJECTIVE_JOB_TYPE, Math.floor(simTimeMs)]
    );
    if (dueRes.rowCount === 0) break;

    const job = dueRes.rows[0];
    const dueMs = Number(job.due_sim_time_ms);
    const p = job.payload || {};
    const unitId = p.unitId || p.armyId || job.queue_item_id;

    // Mark current job completed
    await client.query(
      `UPDATE scheduled_jobs SET status = 'completed', completed_at_sim_ms = $2 WHERE job_id = $1`,
      [job.job_id, Math.floor(dueMs)]
    );
    completedJobIds.push(job.job_id);
    stepsProcessed += 1;

    const unit = unitsById.get(unitId);
    if (job.job_type === ARMY_OBJECTIVE_JOB_TYPE) {
      if (!unit || !unit.alive || unit.reintegrated || unit.unit_type !== 'army') continue;
      const objRes = await resolveArmyObjectiveJobInTx(client, {
        campaignId,
        playerId,
        job,
        armyRow: unit,
        cityRows,
        worldRow,
        campaignRow,
        ownedUnits: Array.from(unitsById.values()),
        nextEventSeqRef,
        nextJobSeqRef
      });
      if (objRes && Array.isArray(objRes.events)) {
        for (const ev of objRes.events) events.push(ev);
      }
      continue;
    }

    if (!unit || !unit.alive || !unit.march_plan) continue;
    const mp = unit.march_plan;
    if (mp.activeJobId && mp.activeJobId !== job.job_id) continue;

    const targetX = Number(p.toX);
    const targetY = Number(p.toY);
    unit.x = targetX;
    unit.y = targetY;
    unit.skirmish_stranded = false;
    playerStats.totalUnitSteps = Number(playerStats.totalUnitSteps || 0) + 1;
    playerStatsDirty = true;

    // Refresh per-player visibility at the new hex (updates explored_bitmap & last-known snapshots)
    const stepVis = await refreshPlayerVisibilityInTx(client, {
      campaignRow,
      playerId,
      worldRow,
      ownedCities: cityRows,
      ownedUnits: Array.from(unitsById.values()),
      simTimeMs: dueMs
    });

    // D-02: Wandering Hostile Skirmish for hero_party (atomic world_threats leaf lock!)
    if (unit.unit_type === 'hero_party') {
      const hostileRes = await client.query(
        `SELECT * FROM world_threats
         WHERE campaign_id = $1 AND threat_kind = 'hostile' AND alive = TRUE AND x = $2 AND y = $3
         ORDER BY threat_id ASC
         LIMIT 1
         FOR UPDATE`,
        [campaignId, targetX, targetY]
      );
      if (hostileRes.rowCount > 0) {
        const hRow = hostileRes.rows[0];
        const hMeta = hRow.metadata || {};
        const hHp = Math.max(1, Number(hMeta.maxHp || hMeta.hp || 60));
        const hPower = Math.max(1, Number(hMeta.power || 18));
        const rewardXp = Math.max(0, Number(hMeta.rewardXp || 25));
        const rewardGold = Math.max(0, Number(hMeta.rewardGold || 20));
        const rewardOre = Math.max(0, Number(hMeta.rewardOre || 4));

        // Read leader hero from pre-locked map (canonical lock order: player_heroes locked before world_threats)
        let leaderHeroRow = null;
        let leaderHero = null;
        if (unit.leader_hero_id && lockedHeroesById.has(unit.leader_hero_id)) {
          leaderHeroRow = lockedHeroesById.get(unit.leader_hero_id);
          leaderHero = hydrateHeroRow(leaderHeroRow);
        }
        const derived = leaderHero ? computeHeroDerivedStats(leaderHero) : null;
        const heroAtk = derived ? derived.atk : 26;
        const heroDef = derived ? derived.def : 12;
        const heroLvl = leaderHero ? Number(leaderHero.level || 1) : 1;
        const effectiveAtk = heroAtk + (heroLvl - 1) * 4;

        const roundsToKill = Math.max(1, Math.ceil(hHp / Math.max(5, effectiveAtk)));
        const dmgPerRound = Math.max(2, hPower - Math.floor(heroDef * 0.6));
        const totalDmg = dmgPerRound * Math.max(1, roundsToKill - 1);

        if (Number(unit.hp || 1) > totalDmg) {
          // VICTORY: kill hostile once, award XP to leader hero, add gold/ore to unit.cargo
          unit.hp = Math.max(1, Number(unit.hp || 1) - totalDmg);
          await client.query(
            `UPDATE world_threats
             SET alive = FALSE, status = 'cleared', cleared_at_sim_ms = $3, cleared_by_player_id = $4, cleared_by_army_id = $5, version = version + 1
             WHERE campaign_id = $1 AND threat_id = $2`,
            [campaignId, hRow.threat_id, Math.floor(dueMs), playerId, unit.unit_id]
          );
          if (leaderHeroRow && leaderHero) {
            const nextXp = Number(leaderHeroRow.xp || 0) + rewardXp;
            const nextHd = Object.assign({}, leaderHeroRow.hero_data || {}, { xp: nextXp });
            await client.query(
              `UPDATE player_heroes SET xp = $3, hero_data = $4::jsonb, version = version + 1
               WHERE campaign_id = $1 AND hero_id = $2`,
              [campaignId, leaderHeroRow.hero_id, nextXp, JSON.stringify(nextHd)]
            );
          }
          const cargo = Object.assign({ gold: 0, ore: 0, gems: 0, gearCount: 0 }, unit.cargo || {});
          cargo.gold = Number(cargo.gold || 0) + rewardGold;
          cargo.ore = Number(cargo.ore || 0) + rewardOre;
          unit.cargo = cargo;
          playerStats.skirmishesWon = Number(playerStats.skirmishesWon || 0) + 1;
          playerStatsDirty = true;

          await client.query(
            `UPDATE world_units SET hp = $3, cargo = $4::jsonb, version = version + 1
             WHERE campaign_id = $1 AND unit_id = $2`,
            [campaignId, unit.unit_id, unit.hp, JSON.stringify(cargo)]
          );

          events.push(await _appendPlayerEvent(client, {
            campaignId,
            playerId,
            nextEventSeqRef,
            topic: STREAM_TOPICS.OVERWORLD_SKIRMISH,
            simTimeMs: dueMs,
            payload: {
              victory: true,
              unitId: unit.unit_id,
              unitName: unit.short_name,
              hostileId: hRow.threat_id,
              hostileName: hRow.name,
              x: targetX,
              y: targetY,
              damageTaken: totalDmg,
              remainingHp: unit.hp,
              maxHp: Number(unit.max_hp || 100),
              rewardGold,
              rewardOre,
              rewardXp
            }
          }));
        } else {
          // DEFEAT (D-02): hostile stays alive, cancel march, lose cargo, retreat to owned origin city -> nearest owned city (city_id ASC tie-break) -> safe stranded if 0 cities
          await client.query(
            `UPDATE scheduled_jobs SET status = 'cancelled'
             WHERE campaign_id = $1 AND queue_item_id = $2 AND job_type = $3 AND status = 'pending'`,
            [campaignId, unit.unit_id, UNIT_MARCH_STEP_JOB_TYPE]
          );
          let retreatCity = unit.origin_city_id
            ? (cityRows || []).find((c) => c && c.city_id === unit.origin_city_id && c.owner_player_id === playerId)
            : null;
          if (!retreatCity && (cityRows || []).length > 0) {
            const sortedOwned = cityRows
              .filter((c) => c && c.owner_player_id === playerId)
              .slice()
              .sort((a, b) => {
                const da = getHexDistance(targetX, targetY, Number(a.x), Number(a.y));
                const db = getHexDistance(targetX, targetY, Number(b.x), Number(b.y));
                if (da !== db) return da - db;
                return String(a.city_id).localeCompare(String(b.city_id));
              });
            retreatCity = sortedOwned[0] || null;
          }

          unit.status = 'idle';
          unit.march_plan = null;
          unit.cargo = null;
          unit.hp = Number(unit.max_hp || 100);

          if (retreatCity) {
            unit.x = Number(retreatCity.x);
            unit.y = Number(retreatCity.y);
            unit.skirmish_stranded = false;
          } else {
            // Zero owned cities: preserve safely in place and mark skirmish_stranded to prevent repeat resolution
            unit.skirmish_stranded = true;
          }

          await client.query(
            `UPDATE world_units
             SET x = $3, y = $4, hp = $5, status = 'idle', march_plan = NULL, cargo = NULL, skirmish_stranded = $6, version = version + 1
             WHERE campaign_id = $1 AND unit_id = $2`,
            [campaignId, unit.unit_id, Number(unit.x), Number(unit.y), unit.hp, Boolean(unit.skirmish_stranded)]
          );

          await refreshPlayerVisibilityInTx(client, {
            campaignRow,
            playerId,
            worldRow,
            ownedCities: cityRows,
            ownedUnits: Array.from(unitsById.values()),
            simTimeMs: dueMs
          });

          events.push(await _appendPlayerEvent(client, {
            campaignId,
            playerId,
            nextEventSeqRef,
            topic: STREAM_TOPICS.OVERWORLD_SKIRMISH,
            simTimeMs: dueMs,
            payload: {
              victory: false,
              unitId: unit.unit_id,
              unitName: unit.short_name,
              hostileId: hRow.threat_id,
              hostileName: hRow.name,
              x: targetX,
              y: targetY,
              damageTaken: totalDmg,
              remainingHp: unit.hp,
              maxHp: Number(unit.max_hp || 100),
              retreatedToCity: retreatCity ? retreatCity.name : null,
              retreatedToCityId: retreatCity ? retreatCity.city_id : null,
              stranded: Boolean(unit.skirmish_stranded),
              reason: unit.skirmish_stranded ? 'no_owned_city_for_retreat' : null
            }
          }));
          continue;
        }
      }
    }

    // Check existing expansion-settler hostile ambush rule (D-04 / MC-041: permanent loss, zero refund)
    if (unit.is_expansion_unit === true && unit.unit_type === 'settler') {
      const hostileRes = await client.query(
        `SELECT threat_id, name FROM world_threats
         WHERE campaign_id = $1 AND threat_kind = 'hostile' AND alive = TRUE AND x = $2 AND y = $3
         LIMIT 1`,
        [campaignId, targetX, targetY]
      );
      if (hostileRes.rowCount > 0) {
        const ambusher = hostileRes.rows[0];
        unit.alive = false;
        unit.status = 'killed';
        unit.march_plan = null;
        await client.query(
          `UPDATE world_units
           SET x = $3, y = $4, alive = FALSE, status = 'killed', march_plan = NULL, version = version + 1
           WHERE campaign_id = $1 AND unit_id = $2`,
          [campaignId, unit.unit_id, targetX, targetY]
        );
        events.push(await _appendPlayerEvent(client, {
          campaignId,
          playerId,
          nextEventSeqRef,
          topic: STREAM_TOPICS.SETTLER_KILLED,
          simTimeMs: dueMs,
          payload: {
            unitId: unit.unit_id,
            unitName: unit.name,
            x: targetX,
            y: targetY,
            reason: 'ambushed_by:' + ambusher.name
          }
        }));
        continue;
      }
    }

    // Atomic resource cache collection (D-01: world_consumable & player_consumable; non-army units only!)
    const collectedCaches = unit.unit_type !== 'army'
      ? await collectResourceCacheAtUnitHexInTx(client, {
        campaignId,
        playerId,
        x: targetX,
        y: targetY,
        simTimeMs: dueMs
      })
      : [];
    for (const cache of collectedCaches) {
      const resMap = cache.resources || {};
      const resKeys = Object.keys(resMap);
      let destinationType = 'realm_stockpile';
      let destinationCityId = null;

      if (cityRows.length > 0) {
        // Credit to origin city if owned, else primary owned city (preserving existing resource credit semantics without discarding)
        const targetCity = cityRows.find(c => c.city_id === unit.origin_city_id) || cityRows[0];
        const stock = Object.assign({}, targetCity.stockpile || {});
        for (const rk of resKeys) {
          const amt = Number(resMap[rk] || 0);
          if (amt > 0) stock[rk] = Number(stock[rk] || 0) + amt;
        }
        targetCity.stockpile = stock;
        dirtyCityRows.set(targetCity.city_id, targetCity);
        destinationType = 'city_stockpile';
        destinationCityId = targetCity.city_id;
      } else {
        for (const rk of resKeys) {
          const amt = Number(resMap[rk] || 0);
          if (amt > 0) realmStockpile[rk] = Number(realmStockpile[rk] || 0) + amt;
        }
        realmStockpileDirty = true;
      }

      // Refresh player visibility snapshot so depleted state is recorded immediately
      await refreshPlayerVisibilityInTx(client, {
        campaignRow,
        playerId,
        worldRow,
        ownedCities: cityRows,
        ownedUnits: Array.from(unitsById.values()),
        simTimeMs: dueMs
      });

      events.push(await _appendPlayerEvent(client, {
        campaignId,
        playerId,
        nextEventSeqRef,
        topic: STREAM_TOPICS.RESOURCE_HARVESTED,
        simTimeMs: dueMs,
        payload: {
          unitId: unit.unit_id,
          unitName: unit.short_name,
          locationId: cache.locationId,
          locationScope: cache.locationScope,
          poiName: cache.name,
          x: targetX,
          y: targetY,
          yield: resMap,
          destinationType,
          destinationCityId
        }
      }));
    }

    // Pop completed step from remainingPath
    const remaining = Array.isArray(mp.remainingPath) ? mp.remainingPath.slice(1) : [];
    mp.remainingPath = remaining;

    events.push(await _appendPlayerEvent(client, {
      campaignId,
      playerId,
      nextEventSeqRef,
      topic: STREAM_TOPICS.UNIT_MARCH_STEP,
      simTimeMs: dueMs,
      payload: {
        unitId: unit.unit_id,
        unitName: unit.short_name,
        x: targetX,
        y: targetY,
        remainingSteps: remaining.length
      }
    }));

    // AT-F04.6A: Record durable exact-once OVERWORLD_MARCH field activity for hero_party members
    if (unit.unit_type === 'hero_party') {
      const partyMemberRes = await client.query(
        'SELECT member_hero_ids FROM player_parties WHERE campaign_id = $1 AND party_id = $2 AND owner_player_id = $3',
        [campaignId, unit.unit_id, playerId]
      );
      const memberIdsSet = new Set();
      if (unit.leader_hero_id) memberIdsSet.add(String(unit.leader_hero_id));
      if (partyMemberRes.rowCount > 0 && Array.isArray(partyMemberRes.rows[0].member_hero_ids)) {
        for (const mid of partyMemberRes.rows[0].member_hero_ids) {
          if (mid) memberIdsSet.add(String(mid));
        }
      }
      const memberIds = Array.from(memberIdsSet).sort();
      if (memberIds.length > 0) {
        const mhRes = await client.query(
          `SELECT * FROM player_heroes
           WHERE campaign_id = $1 AND owner_player_id = $2 AND hero_id = ANY($3::text[])
           ORDER BY hero_id ASC
           FOR UPDATE`,
          [campaignId, playerId, memberIds]
        );
        for (let mhi = 0; mhi < mhRes.rows.length; mhi++) {
          const hRow = mhRes.rows[mhi];
          const hObj = hydrateHeroRow(hRow);
          const fRes = await recordDurableHeroFieldActivityInTx(client, {
            campaignId,
            hero: hObj,
            sourceKey: 'march_step:' + job.job_id,
            simTimeMs: dueMs,
            campaignPhase: (cityRows && cityRows.length > 0) ? 'city_founded' : 'settler_pioneer',
            fieldSpec: {
              actionType: FIELD_ACTIVITY_TYPES.OVERWORLD_MARCH,
              activityKey: 'overworld_march'
            }
          });
          if (fRes && fRes.mutated) {
            const deh = dehydrateHeroObj(hObj);
            await client.query(
              `UPDATE player_heroes
               SET level = $3, xp = $4, bag_capacity = $5, hero_data = $6::jsonb, version = version + 1
               WHERE campaign_id = $1 AND hero_id = $2`,
              [campaignId, hRow.hero_id, deh.level, deh.xp, deh.bag_capacity, JSON.stringify(deh.hero_data)]
            );
            for (let fei = 0; fei < (fRes.events || []).length; fei++) {
              const fev = fRes.events[fei];
              events.push(await _appendPlayerEvent(client, {
                campaignId,
                playerId,
                nextEventSeqRef,
                topic: fev.topic,
                simTimeMs: fev.simTimeMs || dueMs,
                payload: fev.payload
              }));
            }
          }
        }
      }
    }

    if (remaining.length > 0) {
      // D-02: If this army is en route to a military target that has now entered authorized vision
      // and was already cleared, reconcile cleanly without continuing the march!
      if (unit.unit_type === 'army' && stepVis && stepVis.currentVis) {
        const hiddenClearRes = await reconcileEnRouteArmyHiddenClearOnStepInTx(client, {
          campaignId,
          playerId,
          armyRow: unit,
          cityRows,
          worldRow,
          currentVis: stepVis.currentVis,
          simTimeMs: dueMs,
          nextEventSeqRef,
          nextJobSeqRef
        });
        if (hiddenClearRes && hiddenClearRes.reconciled) {
          for (const ev of (hiddenClearRes.events || [])) events.push(ev);
          continue;
        }
      }

      const nextStep = remaining[0];
      const speedMult = computeUnitStrategicSpeedMultiplier(_formatUnitRowForSpeed(unit, dueMs));
      const stepDur = _computeStepDurationMs(nextStep.stepDurationMs, speedMult);
      const nextDueMs = dueMs + stepDur;
      const nextJobId = 'march_' + unit.unit_id + '_' + crypto.randomBytes(6).toString('hex');
      const seq = nextJobSeqRef.value;
      nextJobSeqRef.value += 1;

      const nextStatus = (mp.intent === 'return_home' || mp.intent === 'return_city') ? 'returning' : 'marching';
      mp.activeJobId = nextJobId;
      mp.stepStartSimTimeMs = dueMs;
      mp.stepDueSimTimeMs = nextDueMs;
      mp.fromX = targetX;
      mp.fromY = targetY;
      mp.toX = Number(nextStep.x);
      mp.toY = Number(nextStep.y);
      unit.status = nextStatus;
      unit.march_plan = mp;

      await client.query(
        `INSERT INTO scheduled_jobs (
           job_id, campaign_id, owner_player_id, city_id, job_type, queue_item_id, due_sim_time_ms, seq, status, payload
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', $9::jsonb)`,
        [
          nextJobId,
          campaignId,
          playerId,
          unit.origin_city_id || '',
          UNIT_MARCH_STEP_JOB_TYPE,
          unit.unit_id,
          Math.floor(nextDueMs),
          seq,
          JSON.stringify({
            unitId: unit.unit_id,
            fromX: targetX,
            fromY: targetY,
            toX: Number(nextStep.x),
            toY: Number(nextStep.y),
            startSimTimeMs: dueMs,
            stepDurationMs: stepDur
          })
        ]
      );

      await client.query(
        `UPDATE world_units
         SET x = $3, y = $4, status = $5, march_plan = $6::jsonb, version = version + 1
         WHERE campaign_id = $1 AND unit_id = $2`,
        [campaignId, unit.unit_id, targetX, targetY, nextStatus, JSON.stringify(mp)]
      );
    } else {
      const completedIntent = mp.intent || 'move';
      unit.status = 'idle';
      unit.march_plan = null;
      await client.query(
        `UPDATE world_units
         SET x = $3, y = $4, status = 'idle', march_plan = NULL, skirmish_stranded = FALSE, version = version + 1
         WHERE campaign_id = $1 AND unit_id = $2`,
        [campaignId, unit.unit_id, targetX, targetY]
      );
      // Hero Party arrival at an owned city: restore HP and bank eligible cargo into THAT exact city!
      if (unit.unit_type === 'hero_party') {
        const arrivedCity = (cityRows || []).find((c) => c && c.owner_player_id === playerId && Number(c.x) === targetX && Number(c.y) === targetY);
        if (arrivedCity) {
          unit.hp = Number(unit.max_hp || 100);
          const cargo = unit.cargo || null;
          const goldAmt = cargo ? Math.max(0, Math.floor(Number(cargo.gold || 0))) : 0;
          const oreAmt = cargo ? Math.max(0, Math.floor(Number(cargo.ore || 0))) : 0;
          if (goldAmt > 0 || oreAmt > 0) {
            const stock = Object.assign({}, arrivedCity.stockpile || {});
            if (goldAmt > 0) stock.gold = Number(stock.gold || 0) + goldAmt;
            if (oreAmt > 0) stock.ore = Number(stock.ore || 0) + oreAmt;
            arrivedCity.stockpile = stock;
            dirtyCityRows.set(arrivedCity.city_id, arrivedCity);
            unit.cargo = null;
            playerStats.expeditionsBanked = Number(playerStats.expeditionsBanked || 0) + 1;
            playerStatsDirty = true;
            events.push(await _appendPlayerEvent(client, {
              campaignId,
              playerId,
              nextEventSeqRef,
              topic: STREAM_TOPICS.EXPEDITION_BANKED,
              simTimeMs: dueMs,
              payload: {
                unitId: unit.unit_id,
                unitName: unit.short_name,
                cityId: arrivedCity.city_id,
                cityName: arrivedCity.name,
                gold: goldAmt,
                ore: oreAmt
              }
            }));
          }
          await client.query(
            `UPDATE world_units SET hp = $3, cargo = NULL, version = version + 1 WHERE campaign_id = $1 AND unit_id = $2`,
            [campaignId, unit.unit_id, unit.hp]
          );
        }
      }
      if (unit.unit_type === 'army') {
        const arrRes = await handleArmyArrivalInTx(client, {
          campaignId,
          playerId,
          armyRow: unit,
          cityRows,
          worldRow,
          campaignRow,
          ownedUnits: Array.from(unitsById.values()),
          simTimeMs: dueMs,
          nextEventSeqRef,
          nextJobSeqRef
        });
        if (arrRes && Array.isArray(arrRes.events)) {
          for (const ev of arrRes.events) events.push(ev);
        }
        // Refresh visibility after retirement so lost army vision clears cleanly
        if (arrRes && arrRes.reintegrated) {
          await refreshPlayerVisibilityInTx(client, {
            campaignRow,
            playerId,
            worldRow,
            ownedCities: cityRows,
            ownedUnits: Array.from(unitsById.values()),
            simTimeMs: dueMs
          });
        }
      }
      events.push(await _appendPlayerEvent(client, {
        campaignId,
        playerId,
        nextEventSeqRef,
        topic: STREAM_TOPICS.UNIT_MARCH_COMPLETED,
        simTimeMs: dueMs,
        payload: {
          unitId: unit.unit_id,
          unitName: unit.short_name,
          x: targetX,
          y: targetY,
          intent: completedIntent
        }
      }));
    }
  }

  // Persist modified cities, realm stockpile, and player sequence counters
  for (const [, cr] of dirtyCityRows.entries()) {
    await client.query(
      `UPDATE cities SET stockpile = $3::jsonb, version = version + 1 WHERE campaign_id = $1 AND city_id = $2`,
      [campaignId, cr.city_id, JSON.stringify(cr.stockpile)]
    );
  }

  playerRow.next_event_seq = nextEventSeqRef.value;
  playerRow.next_job_seq = nextJobSeqRef.value;
  if (realmStockpileDirty) {
    playerRow.realm_stockpile = realmStockpile;
  }
  if (playerStatsDirty) {
    playerRow.player_stats = playerStats;
  }

  const updRes = await client.query(
    `UPDATE campaign_players
     SET next_event_seq = $3,
         next_job_seq = $4,
         realm_stockpile = $5::jsonb,
         player_stats = $6::jsonb,
         version = version + 1
     WHERE campaign_id = $1 AND player_id = $2
     RETURNING version`,
    [campaignId, playerId, nextEventSeqRef.value, nextJobSeqRef.value, JSON.stringify(realmStockpile), JSON.stringify(playerStats)]
  );
  if (updRes.rowCount > 0) {
    playerRow.version = Number(updRes.rows[0].version);
  }

  const stillDueRes = await client.query(
    `SELECT 1 FROM scheduled_jobs
     WHERE campaign_id = $1 AND owner_player_id = $2
       AND job_type IN ($3, $4) AND status = 'pending'
       AND due_sim_time_ms <= $5
     LIMIT 1`,
    [campaignId, playerId, UNIT_MARCH_STEP_JOB_TYPE, ARMY_OBJECTIVE_JOB_TYPE, Math.floor(simTimeMs)]
  );

  return {
    didMutate: stepsProcessed > 0,
    completedCount: stepsProcessed,
    reachedTarget: stillDueRes.rowCount === 0,
    completedJobIds,
    events
  };
}

// ---------------------------------------------------------------------------
// 2. Execute Authoritative Settler Movement Commands Inside a Locked Transaction
// ---------------------------------------------------------------------------
export async function executeAuthoritativeMovementCommandInTx(client, {
  campaignRow,
  playerRow,
  cityRows,
  commandType,
  payload,
  simTimeMs
}) {
  const campaignId = campaignRow.campaign_id;
  const playerId = playerRow.player_id;
  const p = payload || {};

  const worldRow = await ensureCampaignWorldInitialized(client, campaignRow);
  const ownedUnitsRes = await client.query(
    `SELECT * FROM world_units
     WHERE campaign_id = $1 AND owner_player_id = $2 AND alive = TRUE
     ORDER BY unit_id ASC
     FOR UPDATE`,
    [campaignId, playerId]
  );
  await ensurePlayerWorldInitialized(client, {
    campaignRow,
    playerId,
    worldRow,
    ownedCities: cityRows,
    ownedUnits: ownedUnitsRes.rows
  });

  const visRes = await client.query(
    'SELECT * FROM player_world_visibility WHERE campaign_id = $1 AND player_id = $2 FOR UPDATE',
    [campaignId, playerId]
  );
  const bitmap = visRes.rowCount > 0 ? Buffer.from(visRes.rows[0].explored_bitmap) : null;

  const units = ownedUnitsRes.rows;
  const requestedUnitId = typeof p.unitId === 'string' && p.unitId.trim() ? p.unitId.trim() : null;
  let unit = requestedUnitId
    ? units.find(u => u.unit_id === requestedUnitId)
    : units.find(u => u.unit_type === 'settler');

  if (!unit) {
    // Check if requestedUnitId belongs to another player -> fail closed with OWNERSHIP_MISMATCH
    if (requestedUnitId) {
      const otherCheck = await client.query(
        'SELECT owner_player_id FROM world_units WHERE campaign_id = $1 AND unit_id = $2',
        [campaignId, requestedUnitId]
      );
      if (otherCheck.rowCount > 0 && otherCheck.rows[0].owner_player_id !== playerId) {
        return {
          ok: false,
          code: COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH,
          reason: 'Actor does not own the requested unit.',
          events: []
        };
      }
    }
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
      reason: 'No active settler unit available.',
      events: []
    };
  }

  // AT-F04.5A: settlers and hero_party units are supported by movement commands (armies use armyService)
  if (unit.unit_type !== 'settler' && unit.unit_type !== 'hero_party') {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.PRIVILEGE_DENIED,
      reason: 'Only settler and hero party movement is supported by this command.',
      events: []
    };
  }

  const nextEventSeqRef = { value: Number(playerRow.next_event_seq || 1) };
  const nextJobSeqRef = { value: Number(playerRow.next_job_seq || 1) };
  const owView = {
    width: Number(worldRow.width),
    height: Number(worldRow.height),
    tiles: worldRow.terrain_grid
  };

  // --- CMD_CANCEL_UNIT_MARCH ---
  if (commandType === COMMAND_TYPES.CANCEL_UNIT_MARCH) {
    if (unit.status !== 'marching' || !unit.march_plan) {
      return {
        ok: false,
        code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
        reason: 'Unit is not currently marching.',
        events: []
      };
    }
    await client.query(
      `UPDATE scheduled_jobs SET status = 'cancelled'
       WHERE campaign_id = $1 AND queue_item_id = $2 AND job_type = $3 AND status = 'pending'`,
      [campaignId, unit.unit_id, UNIT_MARCH_STEP_JOB_TYPE]
    );
    await client.query(
      `UPDATE world_units SET status = 'idle', march_plan = NULL, version = version + 1 WHERE campaign_id = $1 AND unit_id = $2`,
      [campaignId, unit.unit_id]
    );
    const ev = await _appendPlayerEvent(client, {
      campaignId,
      playerId,
      nextEventSeqRef,
      topic: STREAM_TOPICS.UNIT_MARCH_CANCELLED,
      simTimeMs,
      payload: {
        unitId: unit.unit_id,
        unitName: unit.short_name,
        x: Number(unit.x),
        y: Number(unit.y)
      }
    });
    const updCancel = await client.query(
      `UPDATE campaign_players SET next_event_seq = $3, version = version + 1 WHERE campaign_id = $1 AND player_id = $2 RETURNING version`,
      [campaignId, playerId, nextEventSeqRef.value]
    );
    if (updCancel.rowCount > 0) playerRow.version = Number(updCancel.rows[0].version);
    playerRow.next_event_seq = nextEventSeqRef.value;
    return {
      ok: true,
      code: COMMAND_ERROR_CODES.OK,
      data: { unitId: unit.unit_id, x: Number(unit.x), y: Number(unit.y), status: 'idle' },
      events: [ev]
    };
  }

  // --- Resolve target coordinates for STEP_UNIT_ADJACENT or ORDER_UNIT_MARCH ---
  if (unit.status === 'establishing') {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
      reason: 'Settler is actively establishing a city; cancel establishment before marching.',
      events: []
    };
  }

  // AT-F04.6A: Enforce hero activity locks & active tactical sessions across ALL party members before marching
  if (unit.unit_type === 'hero_party') {
    const ptRes = await client.query(
      'SELECT member_hero_ids FROM player_parties WHERE campaign_id = $1 AND party_id = $2 AND owner_player_id = $3',
      [campaignId, unit.unit_id, playerId]
    );
    const partyHeroIds = new Set();
    if (unit.leader_hero_id) partyHeroIds.add(String(unit.leader_hero_id));
    if (ptRes.rowCount > 0 && Array.isArray(ptRes.rows[0].member_hero_ids)) {
      for (const mid of ptRes.rows[0].member_hero_ids) {
        if (mid) partyHeroIds.add(String(mid));
      }
    }
    const idList = Array.from(partyHeroIds);
    if (idList.length > 0) {
      const heroCheckRes = await client.query(
        `SELECT hero_id, name, hero_data FROM player_heroes
         WHERE campaign_id = $1 AND owner_player_id = $2 AND hero_id = ANY($3::text[])
         ORDER BY hero_id ASC`,
        [campaignId, playerId, idList]
      );
      for (let hi = 0; hi < heroCheckRes.rows.length; hi++) {
        const hr = heroCheckRes.rows[hi];
        const hd = hr.hero_data || {};
        if (hd.development && hd.development.activityLock) {
          return {
            ok: false,
            code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
            reason: hr.name + ' is committed to active training or practice and cannot march.',
            events: []
          };
        }
      }
      const sessCheckRes = await client.query(
        `SELECT hero_id, session_kind FROM dungeon_sessions
         WHERE campaign_id = $1 AND hero_id = ANY($2::text[]) AND status = 'active'
         LIMIT 1`,
        [campaignId, idList]
      );
      if (sessCheckRes.rowCount > 0) {
        return {
          ok: false,
          code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
          reason: 'A party hero is currently in an active ' + sessCheckRes.rows[0].session_kind + ' session and cannot march.',
          events: []
        };
      }
    }
  }

  let targetX = null;
  let targetY = null;
  if (commandType === COMMAND_TYPES.STEP_UNIT_ADJACENT) {
    if (p.hexDir !== undefined && p.hexDir !== null) {
      const neighbor = getHexNeighborInDirection(Number(unit.x), Number(unit.y), p.hexDir, owView);
      if (!neighbor) {
        return {
          ok: false,
          code: COMMAND_ERROR_CODES.INVALID_PAYLOAD,
          reason: 'Invalid or out-of-bounds hex direction.',
          events: []
        };
      }
      targetX = neighbor.x;
      targetY = neighbor.y;
    } else {
      const dx = Number(p.dx);
      const dy = Number(p.dy);
      if (!Number.isInteger(dx) || !Number.isInteger(dy)) {
        return {
          ok: false,
          code: COMMAND_ERROR_CODES.INVALID_PAYLOAD,
          reason: 'Invalid step offset.',
          events: []
        };
      }
      targetX = Number(unit.x) + dx;
      targetY = Number(unit.y) + dy;
      if (!isInOverworldBounds(owView, targetX, targetY) || !areHexesAdjacent(Number(unit.x), Number(unit.y), targetX, targetY)) {
        return {
          ok: false,
          code: COMMAND_ERROR_CODES.INVALID_PAYLOAD,
          reason: 'Target tile is not an adjacent hex.',
          events: []
        };
      }
    }
  } else {
    targetX = Number(p.targetX);
    targetY = Number(p.targetY);
    if (!Number.isInteger(targetX) || !Number.isInteger(targetY) || !isInOverworldBounds(owView, targetX, targetY)) {
      return {
        ok: false,
        code: COMMAND_ERROR_CODES.INVALID_PAYLOAD,
        reason: 'Invalid destination coordinates.',
        events: []
      };
    }
  }

  if (Number(unit.x) === targetX && Number(unit.y) === targetY) {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
      reason: 'Unit is already at that coordinate.',
      events: []
    };
  }

  // Fog-safe error message: never reveal terrain type of unexplored tiles (D-03)
  const targetIsExplored = bitmap ? isHexExploredInBitmap(bitmap, owView.width, targetX, targetY) : false;
  if (!isOverworldTilePassable(owView, targetX, targetY)) {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
      reason: targetIsExplored ? 'Destination terrain is impassable.' : 'Cannot march to that destination.',
      events: []
    };
  }

  const path = findOverworldPath(owView, Number(unit.x), Number(unit.y), targetX, targetY);
  if (!path || path.length === 0) {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
      reason: 'No passable route to destination.',
      events: []
    };
  }

  // Cancel any existing pending march jobs for this unit on redirection
  await client.query(
    `UPDATE scheduled_jobs SET status = 'cancelled'
     WHERE campaign_id = $1 AND queue_item_id = $2 AND job_type = $3 AND status = 'pending'`,
    [campaignId, unit.unit_id, UNIT_MARCH_STEP_JOB_TYPE]
  );

  const speedMult = computeUnitStrategicSpeedMultiplier(_formatUnitRowForSpeed(unit, simTimeMs));
  const totalDurationMs = path.reduce((sum, st) => sum + _computeStepDurationMs(st.stepDurationMs, speedMult), 0);
  const firstStep = path[0];
  const firstStepDur = _computeStepDurationMs(firstStep.stepDurationMs, speedMult);
  const firstDueMs = Math.floor(simTimeMs) + firstStepDur;
  const firstJobId = 'march_' + unit.unit_id + '_' + crypto.randomBytes(6).toString('hex');
  const seq = nextJobSeqRef.value;
  nextJobSeqRef.value += 1;

  const marchPlan = {
    intent: 'move',
    targetX,
    targetY,
    remainingPath: path,
    totalDurationMs,
    activeJobId: firstJobId,
    stepStartSimTimeMs: Math.floor(simTimeMs),
    stepDueSimTimeMs: firstDueMs,
    fromX: Number(unit.x),
    fromY: Number(unit.y),
    toX: Number(firstStep.x),
    toY: Number(firstStep.y)
  };

  await client.query(
    `INSERT INTO scheduled_jobs (
       job_id, campaign_id, owner_player_id, city_id, job_type, queue_item_id, due_sim_time_ms, seq, status, payload
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', $9::jsonb)`,
    [
      firstJobId,
      campaignId,
      playerId,
      unit.origin_city_id || '',
      UNIT_MARCH_STEP_JOB_TYPE,
      unit.unit_id,
      firstDueMs,
      seq,
      JSON.stringify({
        unitId: unit.unit_id,
        fromX: Number(unit.x),
        fromY: Number(unit.y),
        toX: Number(firstStep.x),
        toY: Number(firstStep.y),
        startSimTimeMs: Math.floor(simTimeMs),
        stepDurationMs: firstStepDur
      })
    ]
  );

  await client.query(
    `UPDATE world_units
     SET status = 'marching', march_plan = $3::jsonb, version = version + 1
     WHERE campaign_id = $1 AND unit_id = $2`,
    [campaignId, unit.unit_id, JSON.stringify(marchPlan)]
  );

  const ev = await _appendPlayerEvent(client, {
    campaignId,
    playerId,
    nextEventSeqRef,
    topic: STREAM_TOPICS.UNIT_MARCH_STARTED,
    simTimeMs,
    payload: {
      unitId: unit.unit_id,
      unitName: unit.short_name,
      fromX: Number(unit.x),
      fromY: Number(unit.y),
      targetX,
      targetY,
      stepsCount: path.length,
      totalDurationMs
    }
  });

  const updMarch = await client.query(
    `UPDATE campaign_players
     SET next_event_seq = $3, next_job_seq = $4, version = version + 1
     WHERE campaign_id = $1 AND player_id = $2
     RETURNING version`,
    [campaignId, playerId, nextEventSeqRef.value, nextJobSeqRef.value]
  );
  if (updMarch.rowCount > 0) playerRow.version = Number(updMarch.rows[0].version);
  playerRow.next_event_seq = nextEventSeqRef.value;
  playerRow.next_job_seq = nextJobSeqRef.value;

  return {
    ok: true,
    code: COMMAND_ERROR_CODES.OK,
    data: {
      unitId: unit.unit_id,
      stepsCount: path.length,
      totalDurationMs,
      stepDueSimTimeMs: firstDueMs
    },
    events: [ev]
  };
}
