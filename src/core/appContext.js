// Focused Application Context & Transition Lifecycle Controller (Task 02)
// Owns only application context ('title' | 'strategy' | 'dungeon'), validated in-process transitions,
// atomicity/rollback, duplicate-reward prevention, and single-initialization guards.

import { CAMPAIGN_PHASES, COMMAND_TYPES, WARGAME_VIEWS } from '../wargame/constants.js';
import {
  bindCanonicalHeroToDungeonState,
  applyDungeonOutcomeToStrategy,
  createDungeonHeroForClass
} from './entitySyncAdapter.js';
import {
  PRACTICE_HALL_DUNGEON_ID,
  createPracticeHallFloor,
  resetPracticeHallFloor,
  createPracticeSessionState
} from '../engine/practiceHall.js';
import { getAllTrainingDefinitions } from '../progression/researchCatalog.js';
import { grantAbilityAccess, revokeAbilityAccess, normalizeActorAbilityState } from './abilityEngine.js';
import { recomputeHeroDerivedStats } from '../engine/state.js';
import { getCanonicalPlayerId } from './canonicalIdentity.js';

export const APP_CONTEXTS = {
  TITLE: 'title',
  STRATEGY: 'strategy',
  DUNGEON: 'dungeon'
};

export function createAppContextController(options) {
  const opts = options || {};
  const simHost = opts.simHost;
  const dungeonState = opts.dungeonState;
  const onEnsureDungeonInitialized = typeof opts.onEnsureDungeonInitialized === 'function' ? opts.onEnsureDungeonInitialized : null;
  const onContextChanged = typeof opts.onContextChanged === 'function' ? opts.onContextChanged : null;

  let activeContext = (simHost && simHost.state && simHost.state.campaignPhase === CAMPAIGN_PHASES.TITLE)
    ? APP_CONTEXTS.TITLE
    : APP_CONTEXTS.STRATEGY;
  let activeSession = null;
  let practiceBackup = null;
  let dungeonInitialized = false;
  let nextSessionSeq = 0;
  const resolvedSessionIds = {};

  function getActiveContext() {
    return activeContext;
  }

  function getActiveSession() {
    return activeSession;
  }

  function isDungeonInitialized() {
    return dungeonInitialized;
  }

  function syncFromCampaignPhase() {
    if (activeContext === APP_CONTEXTS.DUNGEON) return activeContext;
    const isTitle = !simHost || !simHost.state || simHost.state.campaignPhase === CAMPAIGN_PHASES.TITLE || !simHost.state.world;
    activeContext = isTitle ? APP_CONTEXTS.TITLE : APP_CONTEXTS.STRATEGY;
    return activeContext;
  }

  function setContext(nextContext) {
    if (nextContext !== APP_CONTEXTS.TITLE && nextContext !== APP_CONTEXTS.STRATEGY && nextContext !== APP_CONTEXTS.DUNGEON) {
      return activeContext;
    }
    activeContext = nextContext;
    if (onContextChanged) {
      onContextChanged(activeContext, activeSession);
    }
    return activeContext;
  }

  function enterDungeon(params) {
    const p = params || {};
    if (!simHost || !simHost.state || !simHost.state.world) {
      return { ok: false, reason: 'no_active_world' };
    }
    if (!dungeonState) {
      return { ok: false, reason: 'no_dungeon_state' };
    }
    if (activeContext === APP_CONTEXTS.DUNGEON && activeSession && !activeSession.exitResolved) {
      return { ok: false, reason: 'already_in_dungeon' };
    }

    const enterRes = simHost.dispatch({
      type: COMMAND_TYPES.ENTER_DUNGEON,
      payload: {
        unitId: p.unitId || null,
        poiId: p.poiId || null,
        skipStorageWrite: true
      }
    });

    if (!enterRes || !enterRes.ok) {
      return {
        ok: false,
        reason: (enterRes && enterRes.error) || 'enter_dungeon_rejected'
      };
    }

    const resData = enterRes.data || enterRes.result || {};
    const env = resData.envelope || null;
    const unitId = resData.unitId || p.unitId || null;
    const poiId = resData.poiId || p.poiId || null;
    const dungeonId = resData.dungeonId || 'dng_starfall';
    const heroId = (env && env.hero && env.hero.id) || null;
    const heroClassId = (env && env.hero && env.hero.classId) || 'bruiser';

    nextSessionSeq += 1;
    const sessionId = 'dng_sess_' + nextSessionSeq;

    let syncRes = null;
    try {
      if (p.simulateSyncFailure) {
        throw new Error('simulated_sync_failure');
      }
      syncRes = bindCanonicalHeroToDungeonState(simHost, dungeonState, {
        sessionId: sessionId,
        partyUnitId: unitId,
        heroId: heroId,
        heroClassId: heroClassId,
        dungeon: env && env.dungeon ? env.dungeon : {
          poiId: poiId,
          dungeonId: dungeonId,
          profileId: 'starfall_vaults',
          name: 'The Starfall Vaults',
          coords: null
        }
      });
    } catch (err) {
      syncRes = { ok: false, reason: (err && err.message) || 'dungeon_sync_exception' };
    }

    if (!syncRes || !syncRes.ok) {
      // Atomic rollback: restore unit to idle on surface and stay in Strategy context
      simHost.dispatch({
        type: COMMAND_TYPES.EXIT_DUNGEON_TO_SURFACE,
        payload: { unitId: unitId }
      });
      activeSession = null;
      activeContext = APP_CONTEXTS.STRATEGY;
      if (onContextChanged) {
        onContextChanged(activeContext, null);
      }
      return { ok: false, reason: (syncRes && syncRes.reason) || 'dungeon_sync_failed', rolledBack: true };
    }

    if (!dungeonInitialized && onEnsureDungeonInitialized) {
      onEnsureDungeonInitialized();
      dungeonInitialized = true;
    }

    activeSession = {
      sessionId: sessionId,
      unitId: unitId,
      heroId: syncRes.heroId || heroId,
      poiId: poiId,
      dungeonId: syncRes.dungeonId || dungeonId,
      exitResolved: false
    };
    activeContext = APP_CONTEXTS.DUNGEON;

    if (onContextChanged) {
      onContextChanged(activeContext, activeSession);
    }

    return {
      ok: true,
      sessionId: sessionId,
      unitId: unitId,
      heroId: activeSession.heroId,
      dungeonId: activeSession.dungeonId
    };
  }

  function exitDungeon(outcomePayload) {
    const incomingSessionId = (outcomePayload && outcomePayload.sessionId)
      || (activeSession && activeSession.sessionId)
      || null;

    if (incomingSessionId && resolvedSessionIds[incomingSessionId]) {
      return { ok: false, reason: 'duplicate_session_exit', duplicate: true };
    }
    if (activeSession && activeSession.exitResolved) {
      return { ok: false, reason: 'already_resolved', duplicate: true };
    }

    if (incomingSessionId) {
      resolvedSessionIds[incomingSessionId] = true;
    }
    if (activeSession) {
      activeSession.exitResolved = true;
    }

    let applyRes = null;
    if (outcomePayload && typeof outcomePayload === 'object') {
      applyRes = applyDungeonOutcomeToStrategy(simHost, outcomePayload);
    } else if (activeSession && activeSession.unitId && simHost) {
      const surf = simHost.dispatch({
        type: COMMAND_TYPES.EXIT_DUNGEON_TO_SURFACE,
        payload: { unitId: activeSession.unitId }
      });
      applyRes = { ok: Boolean(surf && surf.ok), result: surf ? surf.result : null };
    } else {
      applyRes = { ok: true, result: null };
    }

    if (dungeonState) {
      dungeonState.inGuild = true;
      if (dungeonState.wargameSession) {
        dungeonState.wargameSession.active = false;
      }
    }

    const finishedSession = activeSession;
    activeSession = null;
    activeContext = APP_CONTEXTS.STRATEGY;
    if (simHost && simHost.state) {
      simHost.state.activeView = WARGAME_VIEWS.OVERWORLD;
      simHost.state._openFacilityId = null;
      simHost.state._openHeroSheetId = null;
      simHost.state._dirty = true;
      simHost.save();
    }

    if (onContextChanged) {
      onContextChanged(activeContext, null);
    }

    return {
      ok: Boolean(applyRes && applyRes.ok),
      sessionId: incomingSessionId,
      outcome: outcomePayload ? outcomePayload.outcome : 'surfaced',
      session: finishedSession,
      strategyResult: applyRes ? applyRes.result : null
    };
  }

  function restoreDungeonSession() {
    const hasWorld = Boolean(
      simHost && simHost.state && simHost.state.world && simHost.state.campaignPhase !== CAMPAIGN_PHASES.TITLE
    );
    if (!hasWorld) {
      activeSession = null;
      activeContext = APP_CONTEXTS.TITLE;
      if (onContextChanged) onContextChanged(activeContext, null);
      return { ok: true, restoredDungeon: false };
    }

    const ws = dungeonState && dungeonState.wargameSession ? dungeonState.wargameSession : null;
    const hasActiveSnapshot = Boolean(
      ws && ws.active && ws.inProcess && !dungeonState.inGuild && dungeonState.hero
    );

    if (!hasActiveSnapshot) {
      activeSession = null;
      activeContext = APP_CONTEXTS.STRATEGY;
      if (onContextChanged) onContextChanged(activeContext, null);
      return { ok: true, restoredDungeon: false };
    }

    const units = (simHost.state.world.overworld && Array.isArray(simHost.state.world.overworld.units))
      ? simHost.state.world.overworld.units : [];
    const targetUnit = units.find(function(u) {
      return u && u.alive && u.id === ws.partyUnitId && u.status === 'in_dungeon';
    });

    if (!targetUnit) {
      ws.active = false;
      dungeonState.inGuild = true;
      activeSession = null;
      activeContext = APP_CONTEXTS.STRATEGY;
      if (onContextChanged) onContextChanged(activeContext, null);
      return { ok: true, restoredDungeon: false, recoveredToSurface: true };
    }

    let sessionId = ws.sessionId;
    if (!sessionId) {
      nextSessionSeq += 1;
      sessionId = 'dng_sess_' + nextSessionSeq;
      ws.sessionId = sessionId;
    } else {
      const m = /_(\d+)$/.exec(String(sessionId));
      if (m) {
        const parsedSeq = parseInt(m[1], 10);
        if (!isNaN(parsedSeq) && parsedSeq >= nextSessionSeq) {
          nextSessionSeq = parsedSeq;
        }
      }
    }

    try {
      if (!dungeonInitialized && onEnsureDungeonInitialized) {
        onEnsureDungeonInitialized();
        dungeonInitialized = true;
      }

      activeSession = {
        sessionId: sessionId,
        unitId: targetUnit.id,
        heroId: ws.heroId || targetUnit.leaderHeroId || null,
        poiId: ws.poiId || targetUnit.dungeonPoiId || null,
        dungeonId: ws.dungeonId || (dungeonState.dungeon && dungeonState.dungeon.id) || 'dng_starfall',
        exitResolved: false
      };
      activeContext = APP_CONTEXTS.DUNGEON;

      if (onContextChanged) {
        onContextChanged(activeContext, activeSession);
      }

      return {
        ok: true,
        restoredDungeon: true,
        sessionId: sessionId,
        unitId: targetUnit.id,
        heroId: activeSession.heroId,
        dungeonId: activeSession.dungeonId
      };
    } catch (err) {
      // Safe deterministic recovery if context initialization fails after state commit
      simHost.dispatch({
        type: COMMAND_TYPES.EXIT_DUNGEON_TO_SURFACE,
        payload: { unitId: targetUnit.id }
      });
      ws.active = false;
      dungeonState.inGuild = true;
      activeSession = null;
      activeContext = APP_CONTEXTS.STRATEGY;
      if (simHost && typeof simHost.save === 'function') {
        simHost.save();
      }
      if (onContextChanged) {
        try { onContextChanged(activeContext, null); } catch (cbErr) {}
      }
      return {
        ok: false,
        restoredDungeon: false,
        recoveredToSurface: true,
        reason: (err && err.message) || 'restore_context_init_failed'
      };
    }
  }

  function enterPracticeHall(params) {
    const p = params || {};
    if (!simHost || !simHost.state || !simHost.state.world) {
      return { ok: false, reason: 'no_active_world' };
    }
    if (!dungeonState) {
      return { ok: false, reason: 'no_dungeon_state' };
    }
    if (activeContext === APP_CONTEXTS.DUNGEON && activeSession && !activeSession.exitResolved) {
      return { ok: false, reason: 'already_in_tactical_session' };
    }

    const enterRes = simHost.dispatch({
      type: COMMAND_TYPES.ENTER_PRACTICE_HALL,
      payload: {
        cityId: p.cityId || null,
        heroId: p.heroId || null,
        courseId: p.courseId || null
      }
    });
    if (!enterRes || !enterRes.ok) {
      return { ok: false, reason: (enterRes && (enterRes.reason || enterRes.error)) || 'enter_practice_hall_rejected' };
    }

    const resData = enterRes.data || enterRes.result || {};
    const world = simHost.state.world;
    const hero = (world.heroes || []).find(function(h) { return h && h.id === resData.heroId; }) || null;
    if (!hero) {
      return { ok: false, reason: 'hero_not_found' };
    }
    const courseDef = getAllTrainingDefinitions()[resData.courseId] || null;
    if (!courseDef) {
      return { ok: false, reason: 'course_not_found' };
    }

    const originFacilityId = p.returnFacilityId || p.facilityId || courseDef.guildId || courseDef.originFacilityId || 'fighters_guild';
    const returnPlotIndex = typeof p.facilityPlotIndex === 'number'
      ? p.facilityPlotIndex
      : (typeof simHost.state._openFacilityPlotIndex === 'number' ? simHost.state._openFacilityPlotIndex : null);

    // Snapshot & isolate existing dungeon state (including codex) so Practice Hall NEVER corrupts or leaks into real dungeons
    practiceBackup = {
      activeDungeonId: dungeonState.activeDungeonId,
      inGuild: dungeonState.inGuild,
      hero: dungeonState.hero,
      dungeon: dungeonState.dungeon,
      wargameSession: dungeonState.wargameSession,
      codex: dungeonState.codex ? JSON.parse(JSON.stringify(dungeonState.codex)) : null
    };

    const pid = getCanonicalPlayerId(simHost.state);
    const practiceHero = createDungeonHeroForClass(hero.classId, hero, pid);
    if (!practiceHero) {
      practiceBackup = null;
      return { ok: false, reason: 'practice_hero_creation_failed' };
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

    if (!dungeonState.dungeons || typeof dungeonState.dungeons !== 'object') {
      dungeonState.dungeons = {};
    }
    dungeonState.dungeons[PRACTICE_HALL_DUNGEON_ID] = practiceDng;
    dungeonState.activeDungeonId = PRACTICE_HALL_DUNGEON_ID;
    dungeonState.dungeon = practiceDng;
    dungeonState.hero = practiceHero;
    dungeonState.inGuild = false;
    dungeonState.wargameSession = null;

    const qualRec = resData.qualification || {};
    dungeonState.practiceSession = createPracticeSessionState({
      heroId: hero.id,
      courseId: resData.courseId,
      courseName: courseDef.name,
      abilityId: trialAbilityId,
      originFacilityId: originFacilityId,
      returnFacilityId: originFacilityId,
      returnPlotIndex: returnPlotIndex,
      objectiveType: qualRec.objectiveType || (courseDef.qualification && courseDef.qualification.type) || null,
      objectiveLabel: qualRec.objectiveLabel || (courseDef.qualification && courseDef.qualification.label) || 'Complete practice drills',
      initialProgress: qualRec.progress || 0,
      target: qualRec.target || (courseDef.qualification && courseDef.qualification.target) || 1
    });

    recomputeHeroDerivedStats(true, dungeonState);

    if (!dungeonInitialized && onEnsureDungeonInitialized) {
      onEnsureDungeonInitialized();
      dungeonInitialized = true;
    }

    nextSessionSeq += 1;
    const sessionId = 'prac_sess_' + nextSessionSeq;
    activeSession = {
      sessionId: sessionId,
      mode: 'practice_hall',
      heroId: hero.id,
      courseId: resData.courseId,
      originFacilityId: originFacilityId,
      returnPlotIndex: returnPlotIndex,
      dungeonId: PRACTICE_HALL_DUNGEON_ID,
      exitResolved: false
    };
    activeContext = APP_CONTEXTS.DUNGEON;

    if (onContextChanged) {
      onContextChanged(activeContext, activeSession);
    }

    return {
      ok: true,
      sessionId: sessionId,
      mode: 'practice_hall',
      heroId: hero.id,
      courseId: resData.courseId,
      abilityId: trialAbilityId,
      practiceSession: dungeonState.practiceSession
    };
  }

  function resetPracticeHall() {
    if (!dungeonState || !dungeonState.practiceSession || !dungeonState.practiceSession.active) {
      return { ok: false, reason: 'not_in_practice_hall' };
    }
    const fl = dungeonState.dungeon && dungeonState.dungeon.floors ? dungeonState.dungeon.floors[1] : null;
    if (fl) {
      resetPracticeHallFloor(fl, dungeonState.hero);
    }
    dungeonState.practiceSession.resetCount = (dungeonState.practiceSession.resetCount || 0) + 1;
    if (simHost) {
      simHost.dispatch({ type: COMMAND_TYPES.RESET_PRACTICE_HALL, payload: { courseId: dungeonState.practiceSession.courseId } });
    }
    return { ok: true, resetCount: dungeonState.practiceSession.resetCount };
  }

  function exitPracticeHall() {
    if (!dungeonState || !dungeonState.practiceSession || !dungeonState.practiceSession.active) {
      return { ok: false, reason: 'not_in_practice_hall' };
    }
    const ps = dungeonState.practiceSession;
    if (dungeonState.hero && ps.abilityId) {
      revokeAbilityAccess(dungeonState.hero, ps.abilityId, 'practice_trial');
    }

    // Dispatch ONLY authorized qualification progress back to Strategy (zero XP/loot/gold/codex!)
    const exitRes = simHost.dispatch({
      type: COMMAND_TYPES.EXIT_PRACTICE_HALL,
      payload: {
        heroId: ps.heroId,
        courseId: ps.courseId,
        progress: ps.progress || 0
      }
    });

    // Cleanly tear down ephemeral practice hall & restore prior dungeon state
    dungeonState.practiceSession = null;
    if (dungeonState.dungeons && dungeonState.dungeons[PRACTICE_HALL_DUNGEON_ID]) {
      delete dungeonState.dungeons[PRACTICE_HALL_DUNGEON_ID];
    }
    if (practiceBackup) {
      dungeonState.activeDungeonId = practiceBackup.activeDungeonId;
      dungeonState.inGuild = true;
      dungeonState.hero = practiceBackup.hero;
      dungeonState.dungeon = practiceBackup.dungeon;
      dungeonState.wargameSession = practiceBackup.wargameSession;
      if (practiceBackup.codex) {
        dungeonState.codex = practiceBackup.codex;
      }
      practiceBackup = null;
    } else {
      dungeonState.inGuild = true;
    }

    const finishedSession = activeSession;
    if (finishedSession) finishedSession.exitResolved = true;
    activeSession = null;
    activeContext = APP_CONTEXTS.STRATEGY;

    const exitData = (exitRes && (exitRes.data || exitRes.result)) || {};
    if (simHost && simHost.state) {
      // Return directly to the originating Guild screen inside City (never Overworld!)
      simHost.state.activeView = WARGAME_VIEWS.GUILD;
      simHost.state._openFacilityId = ps.returnFacilityId || ps.originFacilityId || 'fighters_guild';
      simHost.state._openFacilityPlotIndex = typeof ps.returnPlotIndex === 'number' ? ps.returnPlotIndex : null;
      simHost.state._lastPracticeReturn = {
        heroId: ps.heroId,
        courseId: ps.courseId,
        courseName: ps.courseName,
        qualified: Boolean(exitData.qualified),
        newlyQualified: Boolean(exitData.newlyQualified),
        progress: exitData.progress || ps.progress || 0,
        target: exitData.target || ps.target || 1
      };
      simHost.state._dirty = true;
      simHost.save();
    }

    if (onContextChanged) {
      onContextChanged(activeContext, null);
    }

    return {
      ok: Boolean(exitRes && exitRes.ok),
      heroId: ps.heroId,
      heroName: exitData.heroName || ps.heroName || null,
      courseId: ps.courseId,
      courseName: ps.courseName || ps.courseId,
      abilityLearned: exitData.newlyQualified ? (exitData.abilityId || ps.abilityId || null) : null,
      returnFacilityId: ps.returnFacilityId || ps.originFacilityId,
      qualified: Boolean(exitData.qualified),
      newlyQualified: Boolean(exitData.newlyQualified),
      progress: exitData.progress || ps.progress || 0,
      target: exitData.target || ps.target || 1
    };
  }

  function isInPracticeHall() {
    return Boolean(
      activeContext === APP_CONTEXTS.DUNGEON &&
      activeSession &&
      activeSession.mode === 'practice_hall' &&
      dungeonState &&
      dungeonState.practiceSession &&
      dungeonState.practiceSession.active
    );
  }

  return {
    getActiveContext: getActiveContext,
    getActiveSession: getActiveSession,
    isDungeonInitialized: isDungeonInitialized,
    isInPracticeHall: isInPracticeHall,
    syncFromCampaignPhase: syncFromCampaignPhase,
    setContext: setContext,
    enterDungeon: enterDungeon,
    exitDungeon: exitDungeon,
    enterPracticeHall: enterPracticeHall,
    resetPracticeHall: resetPracticeHall,
    exitPracticeHall: exitPracticeHall,
    restoreDungeonSession: restoreDungeonSession
  };
}
