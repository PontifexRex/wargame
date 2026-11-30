// =============================================================================
// CANONICAL FIELD EXPERIENCE & ASSIGNED QUALIFICATION SERVICE (TR-02)
// Pure, deterministic, idempotent processor translating real field activity
// (dungeon combat, delving, mining, foraging, tracking, appraising, overworld
// marches/recon) into explicit subject credit and factual discoveries.
//
// Core invariants:
//   - Practice Hall actions NEVER grant live subject credit or factual unlocks.
//   - Valid attempted actions earn identical base credit on hit/miss or success/fail;
//     only invalid or trivial targets (difficulty <= 0) earn zero credit.
//   - Strict subject isolation: zero implicit cross-discipline transfer.
//   - Idempotent via bounded ring buffer (hero.development.processedFieldEvents).
// =============================================================================

import {
  HERO_DEVELOPMENT_SUBJECTS,
  QUALIFICATION_OBJECTIVE_TYPES,
  normalizeHeroDevelopment,
  grantHeroSubjectCredit,
  recordQualificationProgress,
  completeQualification,
  getHeroCampaignPhase
} from './heroDevelopment.js';
import { isRangedWeaponItem } from '../data/items.js';
import { getAbilityDefinition } from '../data/abilities.js';

export const FIELD_ACTIVITY_TYPES = Object.freeze({
  MELEE_ATTACK: 'melee_attack',
  RANGED_ATTACK: 'ranged_attack',
  DEFENSE: 'defense',
  ABILITY_CAST: 'ability_cast',
  TRAP_DISARM: 'trap_disarm',
  LOCKPICK: 'lockpick',
  MINE: 'mine',
  FORAGE: 'forage',
  TRACK: 'track',
  DETECT: 'detect',
  APPRAISE: 'appraise',
  MONSTER_ENCOUNTER: 'monster_encounter',
  MONSTER_KILL: 'monster_kill',
  OVERWORLD_RECON: 'overworld_recon',
  OVERWORLD_FORCED_PACE: 'overworld_forced_pace',
  OVERWORLD_MARCH: 'overworld_march'
});

const _feMaxProcessedEvents = 128;

function _feRound4(val) {
  return Math.round(val * 10000) / 10000;
}

function _feIsHeavyBlade(weapon) {
  if (!weapon || typeof weapon !== 'object') return false;
  if (isRangedWeaponItem(weapon)) return false;
  return weapon.weaponFamily === 'heavy_blade' ||
    weapon.weaponFamily === 'cleaver' ||
    weapon.weaponFamily === 'greatsword' ||
    weapon.weightClass === 'heavy' ||
    weapon.profile === 'heavy_physical';
}

function _feIsConditionableArmor(armor) {
  if (!armor || typeof armor !== 'object') return false;
  return armor.armorClass === 'heavy' ||
    armor.armorClass === 'light' ||
    armor.weightClass === 'heavy';
}

function _fePushPendingGrant(list, subjectId, baseCredit, diffScale) {
  if (!subjectId || !HERO_DEVELOPMENT_SUBJECTS[subjectId]) return;
  const credit = _feRound4(baseCredit * diffScale);
  if (!isFinite(credit) || credit <= 0) return;
  list.push({ subjectId: subjectId, credit: credit });
}

function _feMatchesSingleActivityToken(token, actionType, eventActivityKey, abilityId) {
  if (!token) return false;
  if (token === actionType) return true;
  if (eventActivityKey && token === eventActivityKey) return true;
  if (abilityId && token === abilityId) return true;
  if (token === 'tracking' && (actionType === FIELD_ACTIVITY_TYPES.TRACK || eventActivityKey === 'track' || abilityId === 'tracking')) {
    return true;
  }
  if (token === 'track' && (actionType === FIELD_ACTIVITY_TYPES.TRACK || eventActivityKey === 'tracking' || abilityId === 'tracking')) {
    return true;
  }
  if (token === 'overworld_march' && (
    actionType === FIELD_ACTIVITY_TYPES.OVERWORLD_MARCH ||
    actionType === FIELD_ACTIVITY_TYPES.OVERWORLD_RECON ||
    actionType === FIELD_ACTIVITY_TYPES.OVERWORLD_FORCED_PACE
  )) {
    return true;
  }
  return false;
}

function _feMatchesAssignedActivity(recActivityKey, event) {
  if (!recActivityKey || typeof recActivityKey !== 'string' || !event) return false;
  const actionType = typeof event.actionType === 'string' ? event.actionType : '';
  const eventActivityKey = typeof event.activityKey === 'string' ? event.activityKey : '';
  const abilityId = typeof event.abilityId === 'string' ? event.abilityId : '';

  if (_feMatchesSingleActivityToken(recActivityKey, actionType, eventActivityKey, abilityId)) {
    return true;
  }
  if (recActivityKey.indexOf('_or_') !== -1) {
    const parts = recActivityKey.split('_or_');
    for (let i = 0; i < parts.length; i++) {
      if (_feMatchesSingleActivityToken(parts[i], actionType, eventActivityKey, abilityId)) {
        return true;
      }
    }
  }
  return false;
}

export function computeFieldDifficultyScale(actorLevel, targetDifficulty) {
  const aLvl = Math.max(1, Number(actorLevel || 1));
  const tDiff = Number(targetDifficulty);
  if (!isFinite(tDiff) || tDiff <= 0) return 0;
  const raw = 0.8 + ((tDiff - aLvl) * 0.15);
  const clamped = Math.max(0.4, Math.min(2.0, raw));
  return _feRound4(clamped);
}

export function processHeroFieldActivity(hero, event, options) {
  const opts = options || {};
  if (!hero || typeof hero !== 'object' || !event || typeof event !== 'object' || !event.actionType) {
    return { ok: false, reason: 'invalid_event', grants: [], newMilestones: [], qualificationUpdates: [] };
  }

  // HARD PRACTICE HALL GUARD: zero live progression from practice sessions
  if (event.isPractice === true || opts.isPractice === true) {
    return { ok: false, reason: 'practice_mode_blocked', grants: [], newMilestones: [], qualificationUpdates: [] };
  }

  if (event.invalid === true) {
    return { ok: false, reason: 'invalid_action', grants: [], newMilestones: [], qualificationUpdates: [] };
  }

  const dev = normalizeHeroDevelopment(hero);

  // IDEMPOTENCY GUARD: bounded ring buffer of processed event keys (max 128)
  const idemKey = (typeof event.idempotencyKey === 'string' && event.idempotencyKey.length > 0)
    ? event.idempotencyKey
    : null;
  if (idemKey && dev.processedFieldEvents.indexOf(idemKey) !== -1) {
    return { ok: true, duplicate: true, grants: [], newMilestones: [], qualificationUpdates: [] };
  }

  // Difficulty scaling (trivial/invalid target yields 0 credit)
  const heroLevel = Math.max(1, Number(hero.level || 1));
  const targetDifficulty = event.targetDifficulty !== undefined ? event.targetDifficulty : heroLevel;
  const diffScale = event.requiresDifficulty === false
    ? 1.0
    : computeFieldDifficultyScale(heroLevel, targetDifficulty);

  if (diffScale <= 0) {
    return { ok: false, reason: 'trivial_target', grants: [], newMilestones: [], qualificationUpdates: [] };
  }

  if (idemKey) {
    dev.processedFieldEvents.push(idemKey);
    if (dev.processedFieldEvents.length > _feMaxProcessedEvents) {
      dev.processedFieldEvents = dev.processedFieldEvents.slice(dev.processedFieldEvents.length - _feMaxProcessedEvents);
    }
  }

  const simNowMs = typeof opts.simNowMs === 'number'
    ? opts.simNowMs
    : (typeof event.simNowMs === 'number' ? event.simNowMs : 0);
  const campaignPhase = opts.campaignPhase || (opts.world ? getHeroCampaignPhase(opts.world) : null);

  const wep = hero.equipment ? hero.equipment.weapon : null;
  const arm = hero.equipment ? hero.equipment.armor : null;
  const pendingGrants = [];
  const actionType = event.actionType;

  // Explicit subject mapping (shared base credit on hit/miss or success/fail; zero implicit transfer)
  if (actionType === FIELD_ACTIVITY_TYPES.MELEE_ATTACK) {
    _fePushPendingGrant(pendingGrants, 'disc_melee_arms', 1.2, diffScale);
    if (_feIsHeavyBlade(wep)) {
      _fePushPendingGrant(pendingGrants, 'disc_heavy_blades', 1.0, diffScale);
    }
    _fePushPendingGrant(pendingGrants, 'lore_weapon', 0.25, diffScale);
  } else if (actionType === FIELD_ACTIVITY_TYPES.RANGED_ATTACK) {
    if (isRangedWeaponItem(wep) || event.weaponFamily === 'bow') {
      _fePushPendingGrant(pendingGrants, 'disc_archery', 1.3, diffScale);
      _fePushPendingGrant(pendingGrants, 'lore_weapon', 0.25, diffScale);
    }
  } else if (actionType === FIELD_ACTIVITY_TYPES.DEFENSE) {
    if (_feIsConditionableArmor(arm)) {
      _fePushPendingGrant(pendingGrants, 'disc_armor_conditioning', 1.0, diffScale);
      _fePushPendingGrant(pendingGrants, 'lore_armor', 0.25, diffScale);
    }
    if (event.dodged === true) {
      _fePushPendingGrant(pendingGrants, 'disc_fieldcraft', 0.8, diffScale);
    }
  } else if (actionType === FIELD_ACTIVITY_TYPES.ABILITY_CAST) {
    const ab = event.abilityId ? getAbilityDefinition(event.abilityId) : null;
    if (ab) {
      if (ab.domain === 'arcane') {
        _fePushPendingGrant(pendingGrants, 'disc_arcane_spellcraft', 1.4, diffScale);
        _fePushPendingGrant(pendingGrants, 'lore_magical', 0.4, diffScale);
      } else if (ab.domain === 'divine') {
        _fePushPendingGrant(pendingGrants, 'disc_divine_devotion', 1.4, diffScale);
        _fePushPendingGrant(pendingGrants, 'lore_divine', 0.4, diffScale);
      } else if (ab.domain === 'martial') {
        if (ab.requiresRangedWeapon || isRangedWeaponItem(wep)) {
          _fePushPendingGrant(pendingGrants, 'disc_archery', 1.3, diffScale);
        } else {
          _fePushPendingGrant(pendingGrants, 'disc_melee_arms', 1.2, diffScale);
          if (_feIsHeavyBlade(wep)) {
            _fePushPendingGrant(pendingGrants, 'disc_heavy_blades', 0.9, diffScale);
          }
        }
      } else if (ab.domain === 'nature') {
        _fePushPendingGrant(pendingGrants, 'disc_fieldcraft', 1.1, diffScale);
        _fePushPendingGrant(pendingGrants, 'lore_fauna', 0.3, diffScale);
      } else if (ab.domain === 'adventuring') {
        _fePushPendingGrant(pendingGrants, 'disc_fieldcraft', 1.1, diffScale);
      }
    }
  } else if (actionType === FIELD_ACTIVITY_TYPES.TRAP_DISARM || actionType === FIELD_ACTIVITY_TYPES.LOCKPICK) {
    _fePushPendingGrant(pendingGrants, 'disc_fieldcraft', 1.6, diffScale);
    _fePushPendingGrant(pendingGrants, 'lore_object', 0.6, diffScale);
  } else if (actionType === FIELD_ACTIVITY_TYPES.MINE) {
    _fePushPendingGrant(pendingGrants, 'lore_mineral', 1.4, diffScale);
    if (event.oreId) {
      const prevMineral = dev.factualDiscoveries.minerals[event.oreId];
      const prevMinedCount = (prevMineral && typeof prevMineral.minedCount === 'number') ? prevMineral.minedCount : 0;
      dev.factualDiscoveries.minerals[event.oreId] = {
        oreId: event.oreId,
        discovered: true,
        minedCount: prevMinedCount + 1,
        lastSeenSimMs: simNowMs
      };
    }
  } else if (actionType === FIELD_ACTIVITY_TYPES.FORAGE) {
    _fePushPendingGrant(pendingGrants, 'lore_flora', 1.5, diffScale);
    _fePushPendingGrant(pendingGrants, 'disc_fieldcraft', 0.7, diffScale);
  } else if (actionType === FIELD_ACTIVITY_TYPES.TRACK) {
    _fePushPendingGrant(pendingGrants, 'lore_fauna', 1.3, diffScale);
    _fePushPendingGrant(pendingGrants, 'lore_monster', 0.6, diffScale);
  } else if (actionType === FIELD_ACTIVITY_TYPES.DETECT) {
    if (event.modality === 'magical') {
      _fePushPendingGrant(pendingGrants, 'lore_magical', 1.2, diffScale);
    } else if (event.modality === 'spiritual') {
      _fePushPendingGrant(pendingGrants, 'lore_divine', 1.2, diffScale);
    } else {
      _fePushPendingGrant(pendingGrants, 'disc_fieldcraft', 1.0, diffScale);
      _fePushPendingGrant(pendingGrants, 'lore_object', 0.4, diffScale);
    }
  } else if (actionType === FIELD_ACTIVITY_TYPES.APPRAISE) {
    _fePushPendingGrant(pendingGrants, 'lore_object', 1.5, diffScale);
    if (event.itemSlot === 'weapon') {
      _fePushPendingGrant(pendingGrants, 'lore_weapon', 0.8, diffScale);
    } else if (event.itemSlot === 'armor' || event.itemSlot === 'helm' || event.itemSlot === 'boots') {
      _fePushPendingGrant(pendingGrants, 'lore_armor', 0.8, diffScale);
    }
    if (event.itemKey) {
      dev.factualDiscoveries.items[event.itemKey] = {
        itemKey: event.itemKey,
        appraised: true,
        itemSlot: event.itemSlot || null,
        appraisedAtSimMs: simNowMs
      };
    }
  } else if (actionType === FIELD_ACTIVITY_TYPES.MONSTER_ENCOUNTER) {
    _fePushPendingGrant(pendingGrants, 'lore_monster', 0.6, diffScale);
    if (event.monsterId) {
      const prevEnc = dev.factualDiscoveries.monsters[event.monsterId] || {};
      const existingKills = typeof prevEnc.kills === 'number' ? prevEnc.kills : 0;
      dev.factualDiscoveries.monsters[event.monsterId] = {
        monsterId: event.monsterId,
        seen: true,
        kills: existingKills,
        traitsRevealed: Boolean(prevEnc.traitsRevealed || existingKills >= 2),
        weaknessRevealed: Boolean(prevEnc.weaknessRevealed || existingKills >= 4),
        lastSeenSimMs: simNowMs
      };
    }
  } else if (actionType === FIELD_ACTIVITY_TYPES.MONSTER_KILL) {
    _fePushPendingGrant(pendingGrants, 'lore_monster', 1.8, diffScale);
    if (event.monsterId) {
      const prevKill = dev.factualDiscoveries.monsters[event.monsterId] || {};
      const nextKills = (typeof prevKill.kills === 'number' ? prevKill.kills : 0) + 1;
      dev.factualDiscoveries.monsters[event.monsterId] = {
        monsterId: event.monsterId,
        seen: true,
        kills: nextKills,
        traitsRevealed: Boolean(prevKill.traitsRevealed || nextKills >= 2),
        weaknessRevealed: Boolean(prevKill.weaknessRevealed || nextKills >= 4),
        lastSeenSimMs: simNowMs
      };
    }
  } else if (
    actionType === FIELD_ACTIVITY_TYPES.OVERWORLD_RECON ||
    actionType === FIELD_ACTIVITY_TYPES.OVERWORLD_FORCED_PACE ||
    actionType === FIELD_ACTIVITY_TYPES.OVERWORLD_MARCH
  ) {
    _fePushPendingGrant(pendingGrants, 'disc_fieldcraft', 1.2, diffScale);
    if (actionType === FIELD_ACTIVITY_TYPES.OVERWORLD_RECON) {
      _fePushPendingGrant(pendingGrants, 'lore_fauna', 0.5, diffScale);
    }
  }

  // Apply all explicit subject grants
  const grants = [];
  const newMilestones = [];
  const grantSource = 'field:' + actionType;

  for (let i = 0; i < pendingGrants.length; i++) {
    const pg = pendingGrants[i];
    const res = grantHeroSubjectCredit(hero, pg.subjectId, pg.credit, {
      campaignPhase: campaignPhase,
      simNowMs: simNowMs,
      nowMs: simNowMs,
      source: grantSource
    });
    if (res && res.ok) {
      const subjectName = res.subjectName || HERO_DEVELOPMENT_SUBJECTS[pg.subjectId].name;
      grants.push({
        subjectId: pg.subjectId,
        subjectName: subjectName,
        credit: pg.credit,
        capped: Boolean(res.capped),
        leveledUp: Boolean(res.leveledUp),
        prevLevel: typeof res.prevLevel === 'number' ? res.prevLevel : res.newLevel,
        newLevel: res.newLevel,
        levelsGained: res.levelsGained || 0,
        source: grantSource
      });
      if (Array.isArray(res.milestonesUnlocked) && res.milestonesUnlocked.length > 0) {
        for (let m = 0; m < res.milestonesUnlocked.length; m++) {
          const ms = res.milestonesUnlocked[m];
          newMilestones.push({
            subjectId: pg.subjectId,
            subjectName: subjectName,
            level: ms.level,
            label: ms.label,
            effect: ms.effect || null
          });
        }
      }
    }
  }

  // Assigned activity qualification hook
  const qualificationUpdates = [];
  const qualMap = dev.qualifications || {};
  const qualKeys = Object.keys(qualMap);
  for (let q = 0; q < qualKeys.length; q++) {
    const rec = qualMap[qualKeys[q]];
    if (
      rec &&
      rec.courseCompleted === true &&
      !rec.qualified &&
      rec.objectiveType === QUALIFICATION_OBJECTIVE_TYPES.ASSIGNED_ACTIVITY &&
      _feMatchesAssignedActivity(rec.activityKey, event)
    ) {
      const qRes = recordQualificationProgress(hero, rec.courseId, 1, simNowMs);
      if (qRes && qRes.ok) {
        const update = {
          courseId: rec.courseId,
          courseName: rec.courseName || rec.courseId,
          abilityId: rec.abilityId || null,
          activityKey: rec.activityKey || null,
          progress: qRes.progress,
          target: qRes.target,
          readyToQualify: Boolean(qRes.readyToQualify),
          qualified: Boolean(rec.qualified)
        };
        if (qRes.readyToQualify && opts.autoCompleteQualification === true) {
          const cRes = completeQualification(hero, rec.courseId, simNowMs);
          if (cRes && cRes.ok) {
            update.qualified = Boolean(cRes.record && cRes.record.qualified);
            update.newlyQualified = Boolean(cRes.newlyQualified);
          }
        }
        qualificationUpdates.push(update);
      }
    }
  }

  return {
    ok: true,
    duplicate: false,
    difficultyScale: diffScale,
    grants: grants,
    newMilestones: newMilestones,
    qualificationUpdates: qualificationUpdates
  };
}
