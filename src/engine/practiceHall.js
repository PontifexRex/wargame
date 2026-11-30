// =============================================================================
// GUILD PRACTICE HALL ENGINE (TR-02 / Qualification Drills)
// Deterministic 21x15 indoor guild training hall floor, inert immortal practice
// targets, reset station mechanics, and qualification progress evaluator.
// =============================================================================

import {
  TILE_WALL,
  TILE_FLOOR,
  TILE_STAIRS_UP,
  TILE_SHRINE,
  TILE_TRAP_HIDDEN,
  TILE_TRAP_VISIBLE
} from '../constants.js';
import { QUALIFICATION_OBJECTIVE_TYPES } from '../progression/heroDevelopment.js';
import { resetActorAbilityCooldowns } from '../core/abilityEngine.js';

export const PRACTICE_HALL_DUNGEON_ID = 'guild_practice_hall';

const _phWidth = 21;
const _phHeight = 15;
const _phHeroSpawnX = 5;
const _phHeroSpawnY = 7;

function _phResolvePracticeProfile(courseDef) {
  if (!courseDef || typeof courseDef !== 'object') return 'all';
  const qual = courseDef.qualification || null;
  const qType = qual ? qual.type : null;
  const abId = (qual && qual.abilityId) || courseDef.abilityId || courseDef.abilityGrant || null;
  if (qType === QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_LOCKPICK || abId === 'lockpicking') return 'lockpicking';
  if (qType === QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_DISARM || abId === 'disarm_trap') return 'disarm';
  if (qType === QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_DETECT || abId === 'divine_sight') return 'detect_divine';
  if (qType === QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_SNARE || abId === 'snare') return 'snare';
  if (abId === 'cleave' || abId === 'frost_nova') return 'combat_aoe';
  if (abId === 'overpower') return 'combat_knockback';
  if (abId === 'fireball') return 'combat_arcane';
  if (abId === 'charge' || abId === 'dirty_fighting') return 'combat_single';
  if (qType === QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_DEFENSE_OR_MOVE || qType === QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_HEAL_OR_CLEANSE) {
    return 'support_move';
  }
  return 'combat_aoe';
}

function _phMakeDummy(uid, name, x, y) {
  return {
    uid: uid,
    id: 'training_dummy',
    bountyTag: null,
    role: 'dummy',
    abilityId: null,
    abilityCooldown: 0,
    kiteCooldown: 0,
    telegraph: null,
    name: name,
    isElite: false,
    affix: null,
    isRanged: false,
    range: 1,
    onHitStatus: null,
    x: x,
    y: y,
    homeX: x,
    homeY: y,
    hp: 200,
    maxHp: 200,
    atk: 0,
    def: 2,
    magicDef: 1,
    family: 'constructs',
    traits: [],
    magicalSignature: false,
    spiritualSignature: false,
    xp: 0,
    goldDrop: 0,
    color: '#d97706',
    statuses: [],
    isPracticeTarget: true,
    isInert: true,
    immortal: true
  };
}

function _phCreatePracticeMonsters(profile) {
  const p = profile || 'all';
  if (p === 'lockpicking' || p === 'disarm') {
    return [];
  }
  if (p === 'combat_aoe') {
    // Tight 3-dummy cluster so AoE techniques (Cleave / Frost Nova) can strike multiple dummies cleanly
    return [
      _phMakeDummy('practice_dummy_1', 'Training Dummy', 10, 7),
      _phMakeDummy('practice_dummy_2', 'Sparring Dummy', 10, 6),
      _phMakeDummy('practice_dummy_3', 'Flank Training Dummy', 10, 8)
    ];
  }
  if (p === 'combat_knockback') {
    return [
      _phMakeDummy('practice_dummy_3', 'Pillar Training Dummy', 14, 5),
      _phMakeDummy('practice_dummy_1', 'Training Dummy', 10, 7)
    ];
  }
  if (p === 'combat_single' || p === 'snare') {
    return [
      _phMakeDummy('practice_dummy_1', 'Training Dummy', 10, 7),
      _phMakeDummy('practice_dummy_2', 'Sparring Dummy', 12, 7)
    ];
  }
  if (p === 'support_move') {
    return [
      _phMakeDummy('practice_dummy_1', 'Sparring Dummy', 10, 7)
    ];
  }
  const undeadEffigy = {
    uid: 'practice_undead_effigy',
    id: 'undead_effigy',
    bountyTag: null,
    role: 'dummy',
    abilityId: null,
    abilityCooldown: 0,
    kiteCooldown: 0,
    telegraph: null,
    name: 'Undead Effigy',
    isElite: false,
    affix: null,
    isRanged: false,
    range: 1,
    onHitStatus: null,
    x: 12,
    y: 8,
    homeX: 12,
    homeY: 8,
    hp: 200,
    maxHp: 200,
    atk: 0,
    def: 2,
    magicDef: 2,
    family: 'undead',
    traits: ['undead'],
    magicalSignature: false,
    spiritualSignature: true,
    xp: 0,
    goldDrop: 0,
    color: '#a78bfa',
    statuses: [],
    isPracticeTarget: true,
    isInert: true,
    immortal: true
  };
  const arcanePylon = {
    uid: 'practice_arcane_pylon',
    id: 'arcane_focus_pylon',
    bountyTag: null,
    role: 'dummy',
    abilityId: null,
    abilityCooldown: 0,
    kiteCooldown: 0,
    telegraph: null,
    name: 'Arcane Focus Pylon',
    isElite: false,
    affix: null,
    isRanged: false,
    range: 1,
    onHitStatus: null,
    x: 11,
    y: 6,
    homeX: 11,
    homeY: 6,
    hp: 200,
    maxHp: 200,
    atk: 0,
    def: 2,
    magicDef: 2,
    family: 'constructs',
    traits: ['magical'],
    magicalSignature: true,
    spiritualSignature: false,
    xp: 0,
    goldDrop: 0,
    color: '#38bdf8',
    statuses: [],
    isPracticeTarget: true,
    isInert: true,
    immortal: true
  };
  if (p === 'combat_arcane') {
    return [
      _phMakeDummy('practice_dummy_1', 'Training Dummy', 10, 7),
      _phMakeDummy('practice_dummy_2', 'Sparring Dummy', 11, 7),
      arcanePylon
    ];
  }
  if (p === 'detect_divine') {
    return [undeadEffigy];
  }
  return [
    _phMakeDummy('practice_dummy_1', 'Training Dummy', 10, 7),
    _phMakeDummy('practice_dummy_2', 'Sparring Dummy', 11, 6),
    _phMakeDummy('practice_dummy_3', 'Pillar Training Dummy', 14, 5),
    undeadEffigy,
    arcanePylon
  ];
}

function _phCreatePracticeObjects(profile) {
  const p = profile || 'all';
  const resetStation = {
    instanceId: 'practice_reset_station',
    definitionId: 'mech_practice_reset',
    objectType: 'mechanism',
    name: 'Practice Reset Station',
    x: 4,
    y: 7,
    isPractice: true,
    runtimeState: {
      triggered: false,
      visibility: 'visible'
    }
  };
  if (p === 'lockpicking' || p === 'all') {
    return [
      {
        instanceId: 'practice_door_1',
        definitionId: 'door_wooden',
        objectType: 'door',
        name: 'Practice Lock Door',
        x: 6,
        y: 4,
        isPractice: true,
        runtimeState: {
          security: 'locked',
          mechanical: 'closed',
          powered: false,
          triggered: false,
          visibility: 'visible',
          durability: 100
        },
        components: {
          lock: { securityLevel: 1 }
        }
      },
      {
        instanceId: 'practice_chest_1',
        definitionId: 'chest_wooden',
        objectType: 'container',
        name: 'Practice Lockbox',
        x: 8,
        y: 4,
        isPractice: true,
        runtimeState: {
          security: 'locked',
          mechanical: 'closed',
          powered: false,
          triggered: false,
          visibility: 'visible'
        },
        components: {
          lock: { securityLevel: 1 }
        }
      },
      resetStation
    ];
  }
  return [resetStation];
}

function _phCreatePracticeAppraiseItem() {
  return {
    uid: 'practice_relic_sample',
    slot: 'accessory',
    name: 'Guild Practice Curio',
    rarity: 'uncommon',
    value: 0,
    isPractice: true,
    appraised: false
  };
}

function _phCreatePracticeTraps(profile) {
  const p = profile || 'all';
  if (p !== 'disarm' && p !== 'all') return {};
  return {
    '7,10': { type: 'spike', isPractice: true, dmg: 0 },
    '8,10': { type: 'rune', magicalSignature: true, isPractice: true, dmg: 0 }
  };
}

function _phCreatePracticeShrines(profile) {
  const p = profile || 'all';
  if (p !== 'detect_divine' && p !== 'all') return {};
  return {
    '9,11': { type: 'cursed', cursed: true, spiritualSignature: true, isPractice: true, used: false }
  };
}

export function isPracticeSession(state) {
  return Boolean(state && state.practiceSession && state.practiceSession.active === true);
}

export function createPracticeHallFloor(courseDef, originFacilityId) {
  const profile = _phResolvePracticeProfile(courseDef);
  const tiles = [];
  const explored = [];
  const visible = [];

  for (let y = 0; y < _phHeight; y++) {
    const tileRow = [];
    const expRow = [];
    const visRow = [];
    for (let x = 0; x < _phWidth; x++) {
      const isPerimeter = (x === 0 || x === _phWidth - 1 || y === 0 || y === _phHeight - 1);
      tileRow.push(isPerimeter ? TILE_WALL : TILE_FLOOR);
      expRow.push(1);
      visRow.push(1);
    }
    tiles.push(tileRow);
    explored.push(expRow);
    visible.push(visRow);
  }

  // Interior stone pillars for wall-slam drills (e.g., Overpower)
  if (profile === 'combat_knockback' || profile === 'all') {
    tiles[5][15] = TILE_WALL;
    tiles[9][15] = TILE_WALL;
  }

  // Exit Gate back to originating Guild
  tiles[7][2] = TILE_STAIRS_UP;

  // Objective-relevant hazards & shrine tiles ONLY
  if (profile === 'disarm' || profile === 'all') {
    tiles[10][7] = TILE_TRAP_VISIBLE;
    tiles[10][8] = TILE_TRAP_HIDDEN;
  }
  if (profile === 'detect_divine' || profile === 'all') {
    tiles[11][9] = TILE_SHRINE;
  }

  const resolvedOrigin = originFacilityId
    || (courseDef && (courseDef.guildId || courseDef.originFacilityId))
    || 'fighters_guild';

  return {
    depth: 1,
    width: _phWidth,
    height: _phHeight,
    tiles: tiles,
    explored: explored,
    visible: visible,
    upPos: { x: 2, y: 7 },
    downPos: null,
    heroSpawn: { x: _phHeroSpawnX, y: _phHeroSpawnY },
    monsters: _phCreatePracticeMonsters(profile),
    chests: [],
    traps: _phCreatePracticeTraps(profile),
    shrines: _phCreatePracticeShrines(profile),
    objects: _phCreatePracticeObjects(profile),
    groundItems: [],
    playerTraps: [],
    persistentAreas: [],
    foragedCoords: {},
    wardedTiles: {},
    practiceAppraiseItem: _phCreatePracticeAppraiseItem(),
    isPracticeHall: true,
    practiceProfile: profile,
    originFacilityId: resolvedOrigin
  };
}

export function resetPracticeHallFloor(floor, hero) {
  if (!floor || typeof floor !== 'object') {
    return { ok: false };
  }
  const profile = floor.practiceProfile || 'all';

  // Reset practice monsters to full HP, clean statuses, and home positions
  if (!Array.isArray(floor.monsters) || floor.monsters.length === 0) {
    floor.monsters = _phCreatePracticeMonsters(profile);
  } else {
    for (let i = 0; i < floor.monsters.length; i++) {
      const m = floor.monsters[i];
      if (!m) continue;
      m.hp = m.maxHp;
      m.statuses = [];
      m.telegraph = null;
      m.abilityCooldown = 0;
      m.kiteCooldown = 0;
      if (typeof m.homeX === 'number') m.x = m.homeX;
      if (typeof m.homeY === 'number') m.y = m.homeY;
    }
  }

  // Re-arm objective-relevant practice traps & shrine ONLY
  if (Array.isArray(floor.tiles)) {
    if (profile === 'disarm' || profile === 'all') {
      if (floor.tiles[10]) {
        floor.tiles[10][7] = TILE_TRAP_VISIBLE;
        floor.tiles[10][8] = TILE_TRAP_HIDDEN;
      }
    }
    if (profile === 'detect_divine' || profile === 'all') {
      if (floor.tiles[11]) {
        floor.tiles[11][9] = TILE_SHRINE;
      }
    }
  }
  floor.traps = _phCreatePracticeTraps(profile);
  floor.shrines = _phCreatePracticeShrines(profile);

  // Re-lock practice door & lockbox if present for this profile, reset practice station
  if (!Array.isArray(floor.objects) || floor.objects.length === 0) {
    floor.objects = _phCreatePracticeObjects(profile);
  } else {
    for (let j = 0; j < floor.objects.length; j++) {
      const obj = floor.objects[j];
      if (!obj || !obj.runtimeState) continue;
      if (obj.instanceId === 'practice_door_1') {
        obj.runtimeState.security = 'locked';
        obj.runtimeState.mechanical = 'closed';
        obj.runtimeState.powered = false;
        obj.runtimeState.triggered = false;
        obj.runtimeState.visibility = 'visible';
        obj.runtimeState.durability = 100;
      } else if (obj.instanceId === 'practice_chest_1') {
        obj.runtimeState.security = 'locked';
        obj.runtimeState.mechanical = 'closed';
        obj.runtimeState.powered = false;
        obj.runtimeState.triggered = false;
        obj.runtimeState.visibility = 'visible';
      } else if (obj.instanceId === 'practice_reset_station') {
        obj.runtimeState.triggered = false;
        obj.runtimeState.visibility = 'visible';
      }
    }
  }

  // Reset appraise practice curio
  if (!floor.practiceAppraiseItem || typeof floor.practiceAppraiseItem !== 'object') {
    floor.practiceAppraiseItem = _phCreatePracticeAppraiseItem();
  } else {
    floor.practiceAppraiseItem.appraised = false;
  }

  // Clear temporary player-placed traps, persistent areas, and wards
  floor.playerTraps = [];
  floor.persistentAreas = [];
  floor.wardedTiles = {};

  // Restore hero vitals, statuses, cooldowns, and spawn coordinates if provided
  if (hero && typeof hero === 'object') {
    hero.hp = hero.maxHp;
    hero.mp = hero.maxMp;
    hero.statuses = [];
    hero.pendingCast = null;
    hero.absorbShield = 0;
    resetActorAbilityCooldowns(hero);
    hero.x = _phHeroSpawnX;
    hero.y = _phHeroSpawnY;
  }

  return { ok: true };
}

export function createPracticeSessionState(params) {
  const p = (params && typeof params === 'object') ? params : {};
  const originFacilityId = p.originFacilityId || 'fighters_guild';
  return {
    active: true,
    heroId: p.heroId || null,
    courseId: p.courseId || null,
    courseName: p.courseName || '',
    abilityId: p.abilityId || null,
    originFacilityId: originFacilityId,
    returnFacilityId: p.returnFacilityId || originFacilityId,
    returnPlotIndex: typeof p.returnPlotIndex === 'number' ? p.returnPlotIndex : null,
    objectiveType: p.objectiveType || null,
    objectiveLabel: p.objectiveLabel || '',
    progress: Number(p.initialProgress || 0),
    target: Math.max(1, Number(p.target || 1)),
    qualified: false,
    resetCount: 0
  };
}

export function evaluatePracticeActionProgress(practiceSession, event) {
  const curProgress = (practiceSession && typeof practiceSession.progress === 'number')
    ? practiceSession.progress
    : 0;
  const curTarget = (practiceSession && typeof practiceSession.target === 'number')
    ? Math.max(1, practiceSession.target)
    : 1;

  if (!practiceSession || practiceSession.active !== true || practiceSession.qualified === true) {
    return {
      matched: false,
      delta: 0,
      progress: curProgress,
      target: curTarget,
      qualified: Boolean(practiceSession && practiceSession.qualified),
      justCompleted: false
    };
  }

  if (!event || !event.ok) {
    return {
      matched: false,
      delta: 0,
      progress: curProgress,
      target: curTarget,
      qualified: false,
      justCompleted: false
    };
  }

  if (practiceSession.abilityId && event.abilityId !== practiceSession.abilityId) {
    return {
      matched: false,
      delta: 0,
      progress: curProgress,
      target: curTarget,
      qualified: false,
      justCompleted: false
    };
  }

  let delta = 0;
  switch (practiceSession.objectiveType) {
    case QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_HITS:
      if ((typeof event.hits === 'number' && event.hits > 0) || event.ok) {
        delta = Math.max(1, Number(event.hits) || 1);
      }
      break;
    case QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_CASTS:
      delta = 1;
      break;
    case QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_KILLS_OR_RESETS:
      if (event.ok) delta = 1;
      break;
    case QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_STUN_OR_CONTROL:
      if (event.stunned || event.ok) delta = 1;
      break;
    case QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_DEFENSE_OR_MOVE:
      if (event.moved || event.shielded || event.ok) delta = 1;
      break;
    case QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_HEAL_OR_CLEANSE:
      if (event.healed || event.cleansed || event.ok) delta = 1;
      break;
    case QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_DETECT:
      if ((typeof event.detectedCount === 'number' && event.detectedCount > 0) || event.ok) delta = 1;
      break;
    case QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_SNARE:
      if (event.snared || event.ok) delta = 1;
      break;
    case QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_DISARM:
      if (event.disarmed || event.ok) delta = 1;
      break;
    case QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_LOCKPICK:
      if (event.unlocked || event.ok) delta = 1;
      break;
    case QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_APPRAISE:
      if (event.appraised || event.ok) delta = 1;
      break;
    default:
      delta = 0;
      break;
  }

  if (delta <= 0) {
    return {
      matched: false,
      delta: 0,
      progress: curProgress,
      target: curTarget,
      qualified: false,
      justCompleted: false
    };
  }

  practiceSession.target = curTarget;
  practiceSession.progress = Math.min(curTarget, curProgress + delta);

  let justCompleted = false;
  if (!practiceSession.qualified && practiceSession.progress >= curTarget) {
    practiceSession.qualified = true;
    justCompleted = true;
  }

  return {
    matched: true,
    delta: delta,
    progress: practiceSession.progress,
    target: practiceSession.target,
    qualified: practiceSession.qualified,
    justCompleted: justCompleted
  };
}
