// Authoritative Server-Validated Guild Practice Hall Session Service (AT-F04.6A)
// Derives all Practice Hall progress strictly from server-executed actions in an isolated
// session snapshot. Never trusts client-reported progress or outcomes; never mutates real
// hero XP, resources, items, or loot except explicit authorized qualification progress on exit.
// Scopes sessions, action receipts, versions, and locks strictly to the session & hero
// (revised D-02: NO player-wide active-session cap or single mutable session pointer).

import crypto from 'node:crypto';
import { STREAM_TOPICS } from '../../src/wargame/constants.js';
import { COMMAND_ERROR_CODES, DUNGEON_COMMAND_TYPES } from '../../src/core/commandContract.js';
import { getAllTrainingDefinitions } from '../../src/progression/researchCatalog.js';
import {
  normalizeHeroDevelopment,
  recordQualificationProgress,
  completeQualification,
  grantHeroSubjectCredit,
  getHeroCampaignPhase
} from '../../src/progression/heroDevelopment.js';
import {
  grantAbilityAccess,
  revokeAbilityAccess,
  normalizeActorAbilityState,
  hasAbilityAccess
} from '../../src/core/abilityEngine.js';
import { createDungeonHeroForClass } from '../../src/core/entitySyncAdapter.js';
import {
  PRACTICE_HALL_DUNGEON_ID,
  createPracticeHallFloor,
  resetPracticeHallFloor,
  createPracticeSessionState
} from '../../src/engine/practiceHall.js';
import { createDefaultGameState, recomputeHeroDerivedStats } from '../../src/engine/state.js';
import {
  handlePlayerAction,
  waitTurn,
  executeAbility,
  executeQuickSlotAbility,
  rangedBasicAttack
} from '../../src/engine/combat.js';
import { isHeroPresentAtCity } from '../../src/wargame/data/buildings.js';
import { refreshHeroDerivedStats } from '../../src/wargame/engine/state.js';
import { hydrateHeroRow, dehydrateHeroObj } from './heroService.js';

const ALLOWED_PRACTICE_ACTION_TYPES = new Set([
  DUNGEON_COMMAND_TYPES.MOVE,
  DUNGEON_COMMAND_TYPES.WAIT,
  DUNGEON_COMMAND_TYPES.USE_PRACTICE_TRIAL_ABILITY,
  DUNGEON_COMMAND_TYPES.USE_ABILITY,
  DUNGEON_COMMAND_TYPES.USE_QUICK_SLOT,
  DUNGEON_COMMAND_TYPES.RANGED_ATTACK,
  DUNGEON_COMMAND_TYPES.USE_STAIRS,
  DUNGEON_COMMAND_TYPES.SURFACE_EXIT
]);

function _clone(obj) {
  return obj === undefined || obj === null ? obj : JSON.parse(JSON.stringify(obj));
}

function _canonicalize(val) {
  if (val === null || val === undefined || typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map(_canonicalize);
  const out = {};
  const keys = Object.keys(val).sort();
  for (let i = 0; i < keys.length; i++) {
    out[keys[i]] = _canonicalize(val[keys[i]]);
  }
  return out;
}

function _sha256(obj) {
  return crypto.createHash('sha256').update(JSON.stringify(_canonicalize(obj))).digest('hex');
}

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

export function projectPracticeSessionRow(row) {
  if (!row) return null;
  const st = row.session_state && typeof row.session_state === 'object' ? row.session_state : {};
  const floor = (st.dungeon && st.dungeon.floors && st.dungeon.floors[1])
    ? st.dungeon.floors[1]
    : ((st.dungeon && st.dungeon.floors && st.dungeon.floors['1']) || null);
  return {
    sessionId: row.session_id,
    campaignId: row.campaign_id,
    ownerPlayerId: row.owner_player_id,
    sessionKind: row.session_kind,
    heroId: row.hero_id,
    cityId: row.city_id || null,
    courseId: row.course_id || null,
    status: row.status,
    turn: Number(row.turn || 0),
    version: Number(row.version || 1),
    outcome: row.outcome_json || null,
    practiceSession: st.practiceSession ? _clone(st.practiceSession) : null,
    hero: st.hero ? _clone(st.hero) : null,
    dungeon: st.dungeon ? _clone(st.dungeon) : null,
    floor: floor ? _clone(floor) : null
  };
}

function _hydratePracticeRuntimeState(sessionStateJson) {
  const st = _clone(sessionStateJson || {});
  if (st.dungeon && st.dungeon.floors) {
    // Normalize JSON numeric string key "1" -> 1 so combat.js floor lookups always hit
    if (!st.dungeon.floors[1] && st.dungeon.floors['1']) {
      st.dungeon.floors[1] = st.dungeon.floors['1'];
    }
  }
  if (!st.dungeons || typeof st.dungeons !== 'object') {
    st.dungeons = {};
  }
  if (st.dungeon) {
    st.dungeons[PRACTICE_HALL_DUNGEON_ID] = st.dungeon;
  }
  st.activeDungeonId = PRACTICE_HALL_DUNGEON_ID;
  st.inGuild = false;
  if (st.hero) {
    normalizeHeroDevelopment(st.hero);
    normalizeActorAbilityState(st.hero);
  }
  return st;
}

/**
 * CMD_ENTER_PRACTICE_HALL inside an active locked transaction (called from commandExecutor.js).
 * Lock order already held: campaign_players -> campaigns -> cities -> player_heroes -> player_parties -> world_units.
 */
export async function enterPracticeHallInTx(client, {
  campaignRow,
  playerRow,
  cityRows,
  heroRows,
  uow,
  scope = {},
  payload = {},
  simTimeMs = 0
}) {
  const campaignId = campaignRow.campaign_id;
  const playerId = playerRow.player_id;
  const nowMs = Math.floor(Number(simTimeMs || 0));

  const heroId = typeof payload.heroId === 'string' && payload.heroId.trim()
    ? payload.heroId.trim()
    : (typeof scope.heroId === 'string' ? scope.heroId.trim() : '');
  const courseId = typeof payload.courseId === 'string' ? payload.courseId.trim() : '';
  const requestedCityId = (typeof scope.cityId === 'string' && scope.cityId.trim())
    ? scope.cityId.trim()
    : (typeof payload.cityId === 'string' && payload.cityId.trim() ? payload.cityId.trim() : '');

  if (!heroId) {
    return { ok: false, code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'payload.heroId is required.' };
  }
  if (!courseId) {
    return { ok: false, code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'payload.courseId is required.' };
  }

  const heroRow = (heroRows || []).find((h) => h && h.hero_id === heroId) || null;
  if (!heroRow) {
    return { ok: false, code: COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH, reason: 'Hero "' + heroId + '" not found or not owned by this player.' };
  }

  const ownedCities = Array.isArray(cityRows) ? cityRows : [];
  let cityRow = null;
  if (requestedCityId) {
    cityRow = ownedCities.find((c) => c && c.city_id === requestedCityId && c.owner_player_id === playerId) || null;
    if (!cityRow) {
      return { ok: false, code: COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH, reason: 'City "' + requestedCityId + '" not found or not owned by this player.' };
    }
  } else if (ownedCities.length === 1) {
    cityRow = ownedCities[0];
  } else {
    return { ok: false, code: COMMAND_ERROR_CODES.INVALID_SCOPE, reason: 'Explicit owned cityId is required when you own multiple cities.' };
  }

  const world = uow && uow.state ? uow.state.world : null;
  const cityObj = (world && world.cities && world.cities[cityRow.city_id]) || null;
  const hero = hydrateHeroRow(heroRow);
  normalizeHeroDevelopment(hero);
  normalizeActorAbilityState(hero);

  if (!cityObj || !isHeroPresentAtCity(world, cityObj, hero)) {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
      reason: hero.name + ' must be idle and physically present at ' + cityRow.name + ' to enter the Guild Practice Hall.'
    };
  }

  if (hero.development && hero.development.activityLock) {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
      reason: hero.name + ' is currently committed to an active activity (' + (hero.development.activityLock.courseName || hero.development.activityLock.type) + ').'
    };
  }

  // Enforce per-hero active-session exclusivity (NO player-wide cap!)
  const existingHeroSess = await client.query(
    `SELECT session_id, session_kind, course_id FROM dungeon_sessions
     WHERE campaign_id = $1 AND hero_id = $2 AND status = 'active'
     FOR UPDATE`,
    [campaignId, heroId]
  );
  if (existingHeroSess.rowCount > 0) {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
      reason: hero.name + ' already has an active ' + existingHeroSess.rows[0].session_kind + ' session (' + existingHeroSess.rows[0].session_id + ').'
    };
  }

  const courseDef = getAllTrainingDefinitions()[courseId] || null;
  if (!courseDef || !courseDef.qualification) {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
      reason: 'Selected course "' + courseId + '" does not require a Practice Hall qualification.'
    };
  }
  if (courseDef.qualification.type === 'assigned_activity') {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
      reason: courseDef.name + ' qualifies through Overworld field activity rather than the indoor Practice Hall.'
    };
  }

  // Verify the required Guild facility is operational in this city
  const reqFacilityId = courseDef.guildId || courseDef.originFacilityId || null;
  if (reqFacilityId) {
    const facLvl = Number((cityObj.buildings && cityObj.buildings[reqFacilityId]) || 0);
    if (facLvl < 1) {
      return {
        ok: false,
        code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
        reason: cityRow.name + ' requires an operational ' + reqFacilityId + ' to host this Practice Hall trial.'
      };
    }
  }

  const qual = hero.development.qualifications && hero.development.qualifications[courseId];
  if (!qual || !qual.courseCompleted) {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
      reason: hero.name + ' must complete formal instruction for ' + courseDef.name + ' before entering the Practice Hall.'
    };
  }
  if (qual.qualified) {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.PRECONDITION_FAILED,
      reason: hero.name + ' has already passed qualification for ' + courseDef.name + '.'
    };
  }

  // Build completely isolated Practice Hall tactical state
  const originFacilityId = (typeof payload.returnFacilityId === 'string' && payload.returnFacilityId.trim())
    ? payload.returnFacilityId.trim()
    : (reqFacilityId || 'fighters_guild');
  const practiceHero = createDungeonHeroForClass(hero.classId, hero, playerId);
  if (!practiceHero) {
    return { ok: false, code: COMMAND_ERROR_CODES.EXECUTION_REJECTED, reason: 'Failed to initialize Practice Hall hero instance.' };
  }
  practiceHero.isPracticeHero = true;
  const trialAbilityId = courseDef.abilityGrant || courseDef.abilityId || (courseDef.qualification && courseDef.qualification.abilityId) || null;
  if (trialAbilityId) {
    grantAbilityAccess(practiceHero, trialAbilityId, 'practice_trial');
    practiceHero.activeAbilityId = trialAbilityId;
  }
  normalizeActorAbilityState(practiceHero);

  const practiceFloor = createPracticeHallFloor(courseDef, originFacilityId);
  practiceHero.x = practiceFloor.heroSpawn ? practiceFloor.heroSpawn.x : 5;
  practiceHero.y = practiceFloor.heroSpawn ? practiceFloor.heroSpawn.y : 7;

  const practiceDng = {
    id: PRACTICE_HALL_DUNGEON_ID,
    name: (courseDef.name || 'Guild Practice Hall') + ' — Practice Hall',
    profileId: 'practice_hall',
    originType: 'practice',
    currentFloor: 1,
    deepestFloor: 1,
    isCleared: false,
    config: { width: 21, height: 15, maxDepth: 1, isPracticeHall: true },
    floors: { 1: practiceFloor }
  };

  const practiceState = createDefaultGameState();
  practiceState.playerId = playerId;
  practiceState.dungeons = {};
  practiceState.dungeons[PRACTICE_HALL_DUNGEON_ID] = practiceDng;
  practiceState.activeDungeonId = PRACTICE_HALL_DUNGEON_ID;
  practiceState.dungeon = practiceDng;
  practiceState.hero = practiceHero;
  practiceState.inGuild = false;
  practiceState.turn = 0;
  practiceState.wargameSession = null;
  practiceState.practiceSession = createPracticeSessionState({
    heroId: hero.id,
    courseId: courseId,
    courseName: courseDef.name,
    abilityId: trialAbilityId,
    originFacilityId: originFacilityId,
    returnFacilityId: originFacilityId,
    returnPlotIndex: typeof payload.returnPlotIndex === 'number' ? payload.returnPlotIndex : null,
    objectiveType: qual.objectiveType || courseDef.qualification.type || null,
    objectiveLabel: qual.objectiveLabel || courseDef.qualification.label || 'Complete practice drills',
    initialProgress: qual.progress || 0,
    target: qual.target || courseDef.qualification.target || 1
  });
  recomputeHeroDerivedStats(true, practiceState);

  const sessionId = 'prac_' + crypto.randomBytes(8).toString('hex');
  const sessionStatePayload = {
    playerId: playerId,
    activeDungeonId: PRACTICE_HALL_DUNGEON_ID,
    inGuild: false,
    turn: 0,
    hero: practiceState.hero,
    dungeon: practiceState.dungeon,
    practiceSession: practiceState.practiceSession
  };

  const insRes = await client.query(
    `INSERT INTO dungeon_sessions (
       session_id, campaign_id, owner_player_id, session_kind,
       hero_id, party_unit_id, city_id, dungeon_id, course_id,
       status, turn, version, session_state
     ) VALUES ($1, $2, $3, 'practice_hall', $4, NULL, $5, $6, $7, 'active', 0, 1, $8::jsonb)
     RETURNING *`,
    [
      sessionId,
      campaignId,
      playerId,
      hero.id,
      cityRow.city_id,
      PRACTICE_HALL_DUNGEON_ID,
      courseId,
      JSON.stringify(sessionStatePayload)
    ]
  );

  // Set explicit activityLock on real hero so marches/training/dismissal/reassignment fail closed while in Practice Hall
  hero.development.activityLock = {
    type: 'practice_hall',
    sessionId: sessionId,
    courseId: courseId,
    courseName: courseDef.name,
    guildId: reqFacilityId,
    cityId: cityRow.city_id,
    startedAtSimMs: nowMs
  };
  const deh = dehydrateHeroObj(hero);
  await client.query(
    `UPDATE player_heroes
     SET hero_data = $3::jsonb, version = version + 1
     WHERE campaign_id = $1 AND hero_id = $2`,
    [campaignId, hero.id, JSON.stringify(deh.hero_data)]
  );
  heroRow.hero_data = deh.hero_data;

  return {
    ok: true,
    code: COMMAND_ERROR_CODES.OK,
    data: {
      sessionId: sessionId,
      heroId: hero.id,
      cityId: cityRow.city_id,
      courseId: courseId,
      courseName: courseDef.name,
      abilityGrant: trialAbilityId,
      guildId: reqFacilityId,
      session: projectPracticeSessionRow(insRes.rows[0])
    },
    events: []
  };
}

async function _resolveOwnedActivePracticeSessionForUpdate(client, campaignId, playerId, payload) {
  const sessionId = typeof payload.sessionId === 'string' && payload.sessionId.trim() ? payload.sessionId.trim() : null;
  const heroId = typeof payload.heroId === 'string' && payload.heroId.trim() ? payload.heroId.trim() : null;

  if (sessionId) {
    // Scope FOR UPDATE strictly by owner_player_id so a player can NEVER lock or probe a foreign player's session row!
    const res = await client.query(
      `SELECT * FROM dungeon_sessions
       WHERE campaign_id = $1 AND session_id = $2 AND owner_player_id = $3 AND session_kind = 'practice_hall'
       FOR UPDATE`,
      [campaignId, sessionId, playerId]
    );
    if (res.rowCount === 0) {
      return { ok: false, code: COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH, reason: 'Practice Hall session "' + sessionId + '" was not found or is not owned by this player.' };
    }
    if (res.rows[0].status !== 'active') {
      return { ok: false, code: 'SESSION_NOT_ACTIVE', reason: 'Practice Hall session "' + sessionId + '" is already closed.' };
    }
    return { ok: true, row: res.rows[0] };
  }

  if (heroId) {
    const res = await client.query(
      `SELECT * FROM dungeon_sessions
       WHERE campaign_id = $1 AND owner_player_id = $2 AND hero_id = $3
         AND session_kind = 'practice_hall' AND status = 'active'
       FOR UPDATE`,
      [campaignId, playerId, heroId]
    );
    if (res.rowCount === 0) {
      return { ok: false, code: COMMAND_ERROR_CODES.PRECONDITION_FAILED, reason: 'No active Practice Hall session found for hero "' + heroId + '".' };
    }
    return { ok: true, row: res.rows[0] };
  }

  return { ok: false, code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'sessionId or heroId is required.' };
}

function _validateExpectedVersion(expectedVersion, row) {
  if (typeof expectedVersion !== 'number' || !Number.isInteger(expectedVersion) || expectedVersion < 1) {
    return {
      ok: false,
      httpStatus: 400,
      code: COMMAND_ERROR_CODES.INVALID_PAYLOAD,
      reason: 'expectedVersion must be an explicit positive integer.',
      data: null
    };
  }
  if (expectedVersion !== Number(row.version)) {
    return {
      ok: false,
      httpStatus: 409,
      code: 'STALE_SESSION_VERSION',
      reason: 'Practice Hall session version mismatch (expected ' + expectedVersion + ', current ' + row.version + ').',
      data: { session: projectPracticeSessionRow(row) }
    };
  }
  return { ok: true };
}

/**
 * CMD_RESET_PRACTICE_HALL inside an active locked transaction (called from commandExecutor.js).
 */
export async function resetPracticeHallInTx(client, {
  campaignRow,
  playerRow,
  payload = {},
  simTimeMs = 0
}) {
  const campaignId = campaignRow.campaign_id;
  const playerId = playerRow.player_id;
  const sessRes = await _resolveOwnedActivePracticeSessionForUpdate(client, campaignId, playerId, payload);
  if (!sessRes.ok) return sessRes;

  const row = sessRes.row;
  const verCheck = _validateExpectedVersion(payload.expectedVersion, row);
  if (!verCheck.ok) {
    return { ok: false, code: verCheck.code, reason: verCheck.reason, data: verCheck.data };
  }

  const st = _hydratePracticeRuntimeState(row.session_state);
  const floor = st.dungeon && st.dungeon.floors ? st.dungeon.floors[1] : null;
  if (floor) {
    resetPracticeHallFloor(floor, st.hero);
  }
  if (st.practiceSession) {
    st.practiceSession.resetCount = Number(st.practiceSession.resetCount || 0) + 1;
  }

  const currentVersion = Number(row.version);
  const nextVersion = currentVersion + 1;
  const nextStatePayload = {
    playerId: playerId,
    activeDungeonId: PRACTICE_HALL_DUNGEON_ID,
    inGuild: false,
    turn: Number(st.turn || 0),
    hero: st.hero,
    dungeon: st.dungeon,
    practiceSession: st.practiceSession
  };

  const updRes = await client.query(
    `UPDATE dungeon_sessions
     SET version = $3, session_state = $4::jsonb, updated_at = NOW()
     WHERE campaign_id = $1 AND session_id = $2 AND version = $5
     RETURNING *`,
    [campaignId, row.session_id, nextVersion, JSON.stringify(nextStatePayload), currentVersion]
  );
  if (updRes.rowCount === 0) {
    return {
      ok: false,
      code: 'STALE_SESSION_VERSION',
      reason: 'Practice Hall session version changed concurrently.',
      data: { session: projectPracticeSessionRow(row) }
    };
  }

  return {
    ok: true,
    code: COMMAND_ERROR_CODES.OK,
    data: {
      sessionId: row.session_id,
      resetCount: st.practiceSession ? st.practiceSession.resetCount : 1,
      resetAtSimMs: Math.floor(Number(simTimeMs || 0)),
      session: projectPracticeSessionRow(updRes.rows[0])
    },
    events: []
  };
}

/**
 * CMD_EXIT_PRACTICE_HALL inside an active locked transaction (called from commandExecutor.js).
 * Strictly ignores any client-supplied progress; reconciles ONLY server-validated session progress.
 */
export async function exitPracticeHallInTx(client, {
  campaignRow,
  playerRow,
  heroRows,
  uow,
  payload = {},
  simTimeMs = 0
}) {
  const campaignId = campaignRow.campaign_id;
  const playerId = playerRow.player_id;
  const nowMs = Math.floor(Number(simTimeMs || 0));

  const sessRes = await _resolveOwnedActivePracticeSessionForUpdate(client, campaignId, playerId, payload);
  if (!sessRes.ok) return sessRes;

  const row = sessRes.row;
  const verCheck = _validateExpectedVersion(payload.expectedVersion, row);
  if (!verCheck.ok) {
    return { ok: false, code: verCheck.code, reason: verCheck.reason, data: verCheck.data };
  }
  const currentVersion = Number(row.version);

  const st = _hydratePracticeRuntimeState(row.session_state);
  const ps = st.practiceSession || {};
  const heroId = row.hero_id;
  const courseId = row.course_id || ps.courseId;

  const heroRow = (heroRows || []).find((h) => h && h.hero_id === heroId) || null;
  if (!heroRow) {
    return { ok: false, code: COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH, reason: 'Hero "' + heroId + '" not found.' };
  }

  const hero = hydrateHeroRow(heroRow);
  normalizeHeroDevelopment(hero);
  normalizeActorAbilityState(hero);

  const courseDef = getAllTrainingDefinitions()[courseId] || null;
  const trialAbilityId = (courseDef && (courseDef.abilityGrant || courseDef.abilityId)) || ps.abilityId || null;

  // Strictly revoke any temporary practice_trial grant & clear practice_hall activityLock
  if (trialAbilityId) {
    revokeAbilityAccess(hero, trialAbilityId, 'practice_trial');
  }
  if (hero.development && hero.development.activityLock && hero.development.activityLock.type === 'practice_hall') {
    hero.development.activityLock = null;
  }

  const nextEventSeqRef = { value: Number(playerRow.next_event_seq || 1) };
  const events = [];

  // Authoritative server-side progress ONLY (client payload.progress is completely ignored!)
  const serverProgress = Math.max(0, Math.floor(Number(ps.progress || 0)));
  const qual = hero.development.qualifications && hero.development.qualifications[courseId];
  let newlyQualified = false;
  let finalQualified = Boolean(qual && qual.qualified);
  let finalProgress = qual ? Number(qual.progress || 0) : 0;
  let finalTarget = qual ? Number(qual.target || 1) : Number(ps.target || 1);

  if (qual && qual.courseCompleted && !qual.qualified) {
    const delta = Math.max(0, serverProgress - Number(qual.progress || 0));
    if (delta > 0) {
      recordQualificationProgress(hero, courseId, delta, nowMs);
    }
    finalProgress = Number(qual.progress || 0);
    finalTarget = Number(qual.target || 1);

    if (finalProgress >= finalTarget) {
      const doneRes = completeQualification(hero, courseId, nowMs);
      if (doneRes && doneRes.ok && doneRes.newlyQualified) {
        newlyQualified = true;
        finalQualified = true;
        hero.development.completedCourses[courseId] = {
          completedAt: nowMs,
          qualifiedAt: nowMs
        };
        if (trialAbilityId) {
          grantAbilityAccess(hero, trialAbilityId, 'learned');
          events.push(await _appendPlayerEvent(client, {
            campaignId,
            playerId,
            nextEventSeqRef,
            topic: STREAM_TOPICS.ABILITY_LEARNED,
            simTimeMs: nowMs,
            payload: {
              heroId: hero.id,
              heroName: hero.name,
              abilityId: trialAbilityId,
              courseId,
              courseName: (courseDef && courseDef.name) || ps.courseName || courseId
            }
          }));
        }
        if (courseDef && courseDef.subjectGrant && courseDef.subjectGrant.subjectId) {
          const phase = (uow && uow.state && uow.state.world) ? getHeroCampaignPhase(uow.state.world) : 'city_founded';
          grantHeroSubjectCredit(hero, courseDef.subjectGrant.subjectId, courseDef.subjectGrant.credit || 100, {
            campaignPhase: phase,
            nowMs,
            source: 'practice_qualification:' + courseId
          });
        }
        events.push(await _appendPlayerEvent(client, {
          campaignId,
          playerId,
          nextEventSeqRef,
          topic: STREAM_TOPICS.PRACTICE_QUALIFICATION_PASSED,
          simTimeMs: nowMs,
          payload: {
            heroId: hero.id,
            heroName: hero.name,
            courseId,
            courseName: (courseDef && courseDef.name) || ps.courseName || courseId,
            abilityId: trialAbilityId
          }
        }));
        refreshHeroDerivedStats(hero, (uow && uow.state && uow.state.world) ? uow.state.world.progression : null);
      }
    }
  }

  const outcome = {
    sessionId: row.session_id,
    heroId: hero.id,
    heroName: hero.name,
    courseId,
    courseName: (courseDef && courseDef.name) || ps.courseName || courseId,
    returnFacilityId: ps.returnFacilityId || ps.originFacilityId || (courseDef && courseDef.guildId) || 'fighters_guild',
    qualified: finalQualified,
    newlyQualified,
    abilityLearned: newlyQualified ? trialAbilityId : null,
    progress: finalProgress,
    target: finalTarget
  };

  // Persist real hero changes (ONLY qualification/ability/lock — zero XP/loot/items/resources!)
  const deh = dehydrateHeroObj(hero);
  await client.query(
    `UPDATE player_heroes
     SET hero_data = $3::jsonb, version = version + 1
     WHERE campaign_id = $1 AND hero_id = $2`,
    [campaignId, hero.id, JSON.stringify(deh.hero_data)]
  );
  heroRow.hero_data = deh.hero_data;

  // Close session atomically, releasing per-hero active uniqueness index
  const closeRes = await client.query(
    `UPDATE dungeon_sessions
     SET status = 'exited',
         version = version + 1,
         outcome_json = $3::jsonb,
         updated_at = NOW(),
         closed_at = NOW()
     WHERE campaign_id = $1 AND session_id = $2 AND version = $4`,
    [campaignId, row.session_id, JSON.stringify(outcome), currentVersion]
  );
  if (closeRes.rowCount === 0) {
    return {
      ok: false,
      code: 'STALE_SESSION_VERSION',
      reason: 'Practice Hall session version changed concurrently.',
      data: { session: projectPracticeSessionRow(row) }
    };
  }

  if (events.length > 0) {
    playerRow.next_event_seq = nextEventSeqRef.value;
    const updPlayer = await client.query(
      `UPDATE campaign_players SET next_event_seq = $3, version = version + 1
       WHERE campaign_id = $1 AND player_id = $2
       RETURNING version`,
      [campaignId, playerId, nextEventSeqRef.value]
    );
    if (updPlayer.rowCount > 0) {
      playerRow.version = Number(updPlayer.rows[0].version);
    }
  }

  return {
    ok: true,
    code: COMMAND_ERROR_CODES.OK,
    data: outcome,
    events
  };
}

/**
 * List all active Practice Hall sessions for this player (no single player-wide pointer).
 */
export async function listActivePracticeSessions({ pool, serverClock, campaignId, accountId }) {
  const client = await pool.connect();
  try {
    const pRes = await client.query(
      `SELECT player_id, status FROM campaign_players
       WHERE campaign_id = $1 AND account_id = $2 AND status = 'active'`,
      [campaignId, accountId]
    );
    if (pRes.rowCount === 0) {
      return { ok: false, httpStatus: 403, code: COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH, reason: 'Account does not have active membership in this campaign.' };
    }
    const playerId = pRes.rows[0].player_id;
    const campRes = await client.query('SELECT * FROM campaigns WHERE campaign_id = $1', [campaignId]);
    if (campRes.rowCount === 0) {
      return { ok: false, httpStatus: 403, code: COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH, reason: 'Campaign not found.' };
    }
    const simTimeMs = serverClock.computeCampaignSimTimeMs(campRes.rows[0], serverClock.nowWallMs());
    const sessRes = await client.query(
      `SELECT * FROM dungeon_sessions
       WHERE campaign_id = $1 AND owner_player_id = $2
         AND session_kind = 'practice_hall' AND status = 'active'
       ORDER BY created_at ASC, session_id ASC`,
      [campaignId, playerId]
    );
    return {
      ok: true,
      httpStatus: 200,
      data: {
        ok: true,
        campaignId,
        playerId,
        simTimeMs,
        clockPaused: Boolean(campRes.rows[0].clock_paused),
        sessions: sessRes.rows.map(projectPracticeSessionRow)
      }
    };
  } finally {
    client.release();
  }
}

/**
 * Execute a single bounded, server-validated Practice Hall action on a specific sessionId.
 * Duplicate idempotencyKey is checked BEFORE expectedVersion so retries never receive false 409s.
 */
export async function executePracticeAction({
  pool,
  serverClock,
  campaignId,
  accountId,
  sessionId,
  request = {}
}) {
  const type = typeof request.type === 'string' ? request.type.trim() : '';
  const idempotencyKey = typeof request.idempotencyKey === 'string' ? request.idempotencyKey.trim() : '';
  const payload = (request.payload && typeof request.payload === 'object' && !Array.isArray(request.payload)) ? request.payload : {};
  const expectedVersion = request.expectedVersion;

  if (!sessionId || typeof sessionId !== 'string') {
    return { httpStatus: 400, body: { ok: false, code: COMMAND_ERROR_CODES.INVALID_SCOPE, reason: 'sessionId is required.' } };
  }
  if (!idempotencyKey || idempotencyKey.length > 128) {
    return { httpStatus: 400, body: { ok: false, code: COMMAND_ERROR_CODES.MALFORMED_REQUEST, reason: 'Valid idempotencyKey (1..128 chars) is required.' } };
  }
  if (!ALLOWED_PRACTICE_ACTION_TYPES.has(type)) {
    return { httpStatus: 400, body: { ok: false, code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'Unsupported Practice Hall action type: ' + type } };
  }

  const payloadHash = _sha256({ type, expectedVersion: expectedVersion === undefined ? null : expectedVersion, payload });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Canonical lock order: campaign_players -> campaigns FOR SHARE -> dungeon_sessions FOR UPDATE
    const pRes = await client.query(
      `SELECT player_id, version FROM campaign_players
       WHERE campaign_id = $1 AND account_id = $2 AND status = 'active'
       FOR UPDATE`,
      [campaignId, accountId]
    );
    if (pRes.rowCount === 0) {
      await client.query('ROLLBACK');
      return { httpStatus: 403, body: { ok: false, code: COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH, reason: 'Account does not have active membership in this campaign.' } };
    }
    const playerId = pRes.rows[0].player_id;

    const campRes = await client.query('SELECT * FROM campaigns WHERE campaign_id = $1 FOR SHARE', [campaignId]);
    if (campRes.rowCount === 0) {
      await client.query('ROLLBACK');
      return { httpStatus: 403, body: { ok: false, code: COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH, reason: 'Campaign not found.' } };
    }
    const campaignRow = campRes.rows[0];

    // Scope FOR UPDATE strictly by owner_player_id so a player can NEVER lock or probe a foreign player's session row!
    const sessRes = await client.query(
      `SELECT * FROM dungeon_sessions
       WHERE campaign_id = $1 AND session_id = $2 AND owner_player_id = $3 AND session_kind = 'practice_hall'
       FOR UPDATE`,
      [campaignId, sessionId, playerId]
    );
    if (sessRes.rowCount === 0) {
      await client.query('ROLLBACK');
      return { httpStatus: 403, body: { ok: false, code: COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH, reason: 'Practice Hall session not found or not owned by this player.' } };
    }
    const sessRow = sessRes.rows[0];

    // 1. Check duplicate idempotencyKey BEFORE expectedVersion / status checks!
    const recRes = await client.query(
      `SELECT * FROM dungeon_action_receipts
       WHERE campaign_id = $1 AND session_id = $2 AND account_id = $3 AND player_id = $4 AND idempotency_key = $5`,
      [campaignId, sessionId, accountId, playerId, idempotencyKey]
    );
    if (recRes.rowCount > 0) {
      const existing = recRes.rows[0];
      await client.query('ROLLBACK');
      if (existing.payload_sha256 !== payloadHash) {
        return {
          httpStatus: 409,
          body: { ok: false, code: 'IDEMPOTENCY_CONFLICT', reason: 'Idempotency key was already used with a different practice action payload.' }
        };
      }
      return {
        httpStatus: 200,
        body: Object.assign({}, existing.response_json, { idempotentReplay: true })
      };
    }

    // 2. Campaign pause guard (consistent across all campaign mutations)
    if (campaignRow.clock_paused) {
      await client.query('ROLLBACK');
      return { httpStatus: 409, body: { ok: false, code: 'CAMPAIGN_PAUSED', reason: 'Campaign is currently paused.' } };
    }

    // 3. Session active & explicit optimistic version guard (prevents concurrent tabs advancing twice)
    if (sessRow.status !== 'active') {
      await client.query('ROLLBACK');
      return { httpStatus: 409, body: { ok: false, code: 'SESSION_NOT_ACTIVE', reason: 'Practice Hall session is no longer active.' } };
    }
    const verCheck = _validateExpectedVersion(expectedVersion, sessRow);
    if (!verCheck.ok) {
      await client.query('ROLLBACK');
      return {
        httpStatus: verCheck.httpStatus,
        body: {
          ok: false,
          code: verCheck.code,
          reason: verCheck.reason,
          data: verCheck.data
        }
      };
    }
    const currentVersion = Number(sessRow.version);

    const st = _hydratePracticeRuntimeState(sessRow.session_state);
    let actionResult = null;
    let actionError = null;

    if (type === DUNGEON_COMMAND_TYPES.MOVE) {
      const dx = Number(payload.dx);
      const dy = Number(payload.dy);
      if (!Number.isInteger(dx) || !Number.isInteger(dy) || Math.abs(dx) > 1 || Math.abs(dy) > 1 || (dx === 0 && dy === 0)) {
        actionError = { code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'DNG_MOVE requires integer dx/dy in {-1, 0, 1} with non-zero movement.' };
      } else {
        handlePlayerAction(dx, dy, st);
        actionResult = { dx, dy, x: st.hero.x, y: st.hero.y, turn: st.turn };
      }
    } else if (type === DUNGEON_COMMAND_TYPES.WAIT) {
      waitTurn(st);
      actionResult = { turn: st.turn };
    } else if (type === DUNGEON_COMMAND_TYPES.USE_PRACTICE_TRIAL_ABILITY) {
      const trialAbId = st.practiceSession && st.practiceSession.abilityId;
      if (!trialAbId) {
        actionError = { code: COMMAND_ERROR_CODES.PRECONDITION_FAILED, reason: 'No trial ability bound to this Practice Hall session.' };
      } else {
        const targetOpts = (Number.isInteger(payload.targetX) && Number.isInteger(payload.targetY))
          ? { targetX: payload.targetX, targetY: payload.targetY }
          : null;
        const res = executeAbility(trialAbId, targetOpts, st);
        if (res && res.ok === false) {
          actionError = { code: COMMAND_ERROR_CODES.EXECUTION_REJECTED, reason: res.reason || 'Practice trial ability failed.' };
        } else {
          actionResult = res || { ok: true, abilityId: trialAbId };
        }
      }
    } else if (type === DUNGEON_COMMAND_TYPES.USE_ABILITY) {
      const abilityId = typeof payload.abilityId === 'string' ? payload.abilityId.trim() : '';
      if (!abilityId) {
        actionError = { code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'DNG_USE_ABILITY requires non-empty abilityId.' };
      } else if (!hasAbilityAccess(st.hero, abilityId)) {
        actionError = { code: COMMAND_ERROR_CODES.PRECONDITION_FAILED, reason: 'Hero does not have access to ability "' + abilityId + '" in this trial.' };
      } else {
        const targetOpts = (Number.isInteger(payload.targetX) && Number.isInteger(payload.targetY))
          ? { targetX: payload.targetX, targetY: payload.targetY }
          : null;
        const res = executeAbility(abilityId, targetOpts, st);
        if (res && res.ok === false) {
          actionError = { code: COMMAND_ERROR_CODES.EXECUTION_REJECTED, reason: res.reason || 'Ability execution rejected.' };
        } else {
          actionResult = res || { ok: true, abilityId };
        }
      }
    } else if (type === DUNGEON_COMMAND_TYPES.USE_QUICK_SLOT) {
      const slotIndex = Number(payload.slotIndex);
      if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex > 3) {
        actionError = { code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'slotIndex must be integer 0..3.' };
      } else {
        const targetOpts = (Number.isInteger(payload.targetX) && Number.isInteger(payload.targetY))
          ? { targetX: payload.targetX, targetY: payload.targetY }
          : null;
        const res = executeQuickSlotAbility(slotIndex, targetOpts, st);
        if (res && res.ok === false) {
          actionError = { code: COMMAND_ERROR_CODES.EXECUTION_REJECTED, reason: res.reason || 'Quick slot use rejected.' };
        } else {
          actionResult = res || { ok: true, slotIndex };
        }
      }
    } else if (type === DUNGEON_COMMAND_TYPES.RANGED_ATTACK) {
      const tx = Number(payload.targetX);
      const ty = Number(payload.targetY);
      if (!Number.isInteger(tx) || !Number.isInteger(ty)) {
        actionError = { code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'targetX and targetY must be integers.' };
      } else {
        const floor = st.dungeon && st.dungeon.floors ? st.dungeon.floors[1] : null;
        const target = floor && Array.isArray(floor.monsters)
          ? floor.monsters.find((m) => m && m.x === tx && m.y === ty)
          : null;
        if (!target) {
          actionError = { code: COMMAND_ERROR_CODES.PRECONDITION_FAILED, reason: 'No target dummy at (' + tx + ', ' + ty + ').' };
        } else {
          const ok = rangedBasicAttack(target, st);
          if (ok === false) {
            actionError = { code: COMMAND_ERROR_CODES.EXECUTION_REJECTED, reason: 'Ranged attack rejected.' };
          } else {
            actionResult = { ok: true, targetX: tx, targetY: ty, turn: st.turn };
          }
        }
      }
    } else if (type === DUNGEON_COMMAND_TYPES.USE_STAIRS || type === DUNGEON_COMMAND_TYPES.SURFACE_EXIT) {
      actionResult = { suggestExit: true, turn: st.turn };
    }

    if (actionError) {
      await client.query('ROLLBACK');
      return {
        httpStatus: 400,
        body: { ok: false, code: actionError.code, reason: actionError.reason, data: null }
      };
    }

    const nextVersion = currentVersion + 1;
    const nextTurn = Number(st.turn || 0);
    const nextStatePayload = {
      playerId: playerId,
      activeDungeonId: PRACTICE_HALL_DUNGEON_ID,
      inGuild: false,
      turn: nextTurn,
      hero: st.hero,
      dungeon: st.dungeon,
      practiceSession: st.practiceSession
    };

    const updRes = await client.query(
      `UPDATE dungeon_sessions
       SET turn = $3, version = $4, session_state = $5::jsonb, updated_at = NOW()
       WHERE campaign_id = $1 AND session_id = $2 AND version = $6
       RETURNING *`,
      [campaignId, sessionId, nextTurn, nextVersion, JSON.stringify(nextStatePayload), currentVersion]
    );
    if (updRes.rowCount === 0) {
      await client.query('ROLLBACK');
      return {
        httpStatus: 409,
        body: {
          ok: false,
          code: 'STALE_SESSION_VERSION',
          reason: 'Practice Hall session version changed concurrently; resync required.',
          data: { session: projectPracticeSessionRow(sessRow) }
        }
      };
    }

    const commandId = 'pact_' + crypto.randomBytes(8).toString('hex');
    const simTimeMs = serverClock.computeCampaignSimTimeMs(campaignRow, serverClock.nowWallMs());
    const responseBody = {
      ok: true,
      code: COMMAND_ERROR_CODES.OK,
      commandId,
      idempotentReplay: false,
      sessionId,
      type,
      simTimeMs,
      turn: nextTurn,
      version: nextVersion,
      data: actionResult,
      session: projectPracticeSessionRow(updRes.rows[0])
    };

    await client.query(
      `INSERT INTO dungeon_action_receipts (
         campaign_id, session_id, account_id, player_id, idempotency_key,
         command_id, action_type, payload_sha256, status, outcome_code, response_json
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'accepted', $9, $10::jsonb)`,
      [campaignId, sessionId, accountId, playerId, idempotencyKey, commandId, type, payloadHash, COMMAND_ERROR_CODES.OK, JSON.stringify(responseBody)]
    );

    await client.query('COMMIT');
    return { httpStatus: 200, body: responseBody };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_rbErr) {}
    throw err;
  } finally {
    client.release();
  }
}
