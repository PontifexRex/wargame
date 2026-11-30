// =============================================================================
// CANONICAL HERO DEVELOPMENT, TRAINING COURSES, DISCIPLINES & LORE ENGINE (TR-02)
// Single source of truth for:
//   - Level-based Disciplines, 9 Broad Lore Subjects & Capability Masteries
//   - Fractional internal credit, finite caps, campaign-phase cap input, milestones
//   - Formal Courses & Practice Hall / Assigned Qualification State Machine
//   - Contextual weapon/armor/spell/prayer modifiers (never generic unrelated boosts)
//   - Functional Lore identification & independent factual discoveries
// =============================================================================

import { isRangedWeaponItem } from '../data/items.js';
import { getMonsterDefinition, getMonsterAbilityDefinition } from '../data/monsters.js';

export const DEVELOPMENT_SUBJECT_KINDS = {
  DISCIPLINE: 'discipline',
  LORE: 'lore',
  STUDY: 'study'
};

export const QUALIFICATION_OBJECTIVE_TYPES = {
  PRACTICE_HITS: 'practice_hits',
  PRACTICE_CASTS: 'practice_casts',
  PRACTICE_KILLS_OR_RESETS: 'practice_resets',
  PRACTICE_STUN_OR_CONTROL: 'practice_control',
  PRACTICE_DEFENSE_OR_MOVE: 'practice_defense',
  PRACTICE_HEAL_OR_CLEANSE: 'practice_support',
  PRACTICE_DETECT: 'practice_detect',
  PRACTICE_SNARE: 'practice_snare',
  PRACTICE_DISARM: 'practice_disarm',
  PRACTICE_LOCKPICK: 'practice_lockpick',
  PRACTICE_APPRAISE: 'practice_appraise',
  ASSIGNED_ACTIVITY: 'assigned_activity'
};

// Provisional phase cap multipliers/ceilings (input hook only; no full campaign engine)
export const PHASE_CAP_LIMITS = {
  settler_pioneer: { discipline: 3, lore: 5, study: 1 },
  city_founded: { discipline: 6, lore: 12, study: 2 },
  frontier_expansion: { discipline: 10, lore: 20, study: 3 },
  endgame: { discipline: 10, lore: 20, study: 3 }
};

// =============================================================================
// 1. PRACTICAL DISCIPLINES, ASSIGNED STUDY TRACKS & 9 BROAD LORE SUBJECTS
// =============================================================================
export const HERO_DEVELOPMENT_SUBJECTS = {
  // --- 7 Practical Disciplines (functional contextual modifiers + milestones) ---
  disc_melee_arms: {
    id: 'disc_melee_arms',
    name: 'Melee Arms',
    kind: DEVELOPMENT_SUBJECT_KINDS.DISCIPLINE,
    domain: 'fighters',
    originFacilityId: 'fighters_guild',
    icon: '⚔️',
    maxLevel: 10,
    baseThreshold: 10,
    desc: 'Close-quarters weapon handling. Improves ATK and Crit while wielding melee weapons.',
    contextual: true,
    milestones: [
      { level: 1, label: '+2 Melee ATK', effect: { meleeAtk: 2 } },
      { level: 3, label: '+3 Melee ATK, +3% Melee Crit', effect: { meleeAtk: 3, meleeCrit: 3 } },
      { level: 5, label: '+4 Melee ATK, +4% Melee Crit', effect: { meleeAtk: 4, meleeCrit: 4 } },
      { level: 8, label: '+5 Melee ATK, +5% Melee Crit', effect: { meleeAtk: 5, meleeCrit: 5 } },
      { level: 10, label: 'Master of Arms (+6 Melee ATK, +6% Crit)', effect: { meleeAtk: 6, meleeCrit: 6 } }
    ]
  },
  disc_heavy_blades: {
    id: 'disc_heavy_blades',
    name: 'Heavy Blades & Cleavers',
    kind: DEVELOPMENT_SUBJECT_KINDS.DISCIPLINE,
    domain: 'fighters',
    originFacilityId: 'fighters_guild',
    icon: '🪓',
    maxLevel: 10,
    baseThreshold: 10,
    desc: 'Specialized leverage for heavy swords and cleavers. Applies ONLY when wielding heavy melee blades.',
    contextual: true,
    milestones: [
      { level: 1, label: '+3 Heavy Blade ATK', effect: { heavyBladeAtk: 3 } },
      { level: 3, label: '+4 Heavy Blade ATK, +4% Crit', effect: { heavyBladeAtk: 4, heavyBladeCrit: 4 } },
      { level: 5, label: '+5 Heavy Blade ATK, +4% Crit', effect: { heavyBladeAtk: 5, heavyBladeCrit: 4 } },
      { level: 8, label: '+6 Heavy Blade ATK, +5% Crit', effect: { heavyBladeAtk: 6, heavyBladeCrit: 5 } },
      { level: 10, label: 'Executioner Edge (+8 Heavy Blade ATK)', effect: { heavyBladeAtk: 8 } }
    ]
  },
  disc_archery: {
    id: 'disc_archery',
    name: 'Archery & Marksmanship',
    kind: DEVELOPMENT_SUBJECT_KINDS.DISCIPLINE,
    domain: 'rangers',
    originFacilityId: 'rangers_lodge',
    icon: '🏹',
    maxLevel: 10,
    baseThreshold: 10,
    desc: 'Draw discipline and ranged precision. Applies ONLY when wielding bows or ranged weapons.',
    contextual: true,
    milestones: [
      { level: 1, label: '+2 Ranged ATK, +3% Ranged Crit', effect: { rangedAtk: 2, rangedCrit: 3 } },
      { level: 3, label: '+3 Ranged ATK, +4% Ranged Crit', effect: { rangedAtk: 3, rangedCrit: 4 } },
      { level: 5, label: '+4 Ranged ATK, +5% Ranged Crit', effect: { rangedAtk: 4, rangedCrit: 5 } },
      { level: 8, label: '+5 Ranged ATK, +5% Ranged Crit', effect: { rangedAtk: 5, rangedCrit: 5 } },
      { level: 10, label: 'Deadeye Mastery (+7 Ranged ATK, +6% Crit)', effect: { rangedAtk: 7, rangedCrit: 6 } }
    ]
  },
  disc_armor_conditioning: {
    id: 'disc_armor_conditioning',
    name: 'Armor & Conditioning',
    kind: DEVELOPMENT_SUBJECT_KINDS.DISCIPLINE,
    domain: 'fighters',
    originFacilityId: 'fighters_guild',
    icon: '🦺',
    maxLevel: 10,
    baseThreshold: 10,
    desc: 'Hardens stamina and armor deflection. Grants DEF while armored and permanent Max HP milestones.',
    contextual: true,
    milestones: [
      { level: 1, label: '+2 Armored DEF, +10 Max HP', effect: { armoredDef: 2, maxHp: 10 } },
      { level: 3, label: '+2 Armored DEF, +15 Max HP', effect: { armoredDef: 2, maxHp: 15 } },
      { level: 5, label: '+3 Armored DEF, +20 Max HP', effect: { armoredDef: 3, maxHp: 20 } },
      { level: 8, label: '+3 Armored DEF, +25 Max HP', effect: { armoredDef: 3, maxHp: 25 } },
      { level: 10, label: 'Ironclad Bastion (+4 Armored DEF, +30 Max HP)', effect: { armoredDef: 4, maxHp: 30 } }
    ]
  },
  disc_arcane_spellcraft: {
    id: 'disc_arcane_spellcraft',
    name: 'Arcane Spellcraft',
    kind: DEVELOPMENT_SUBJECT_KINDS.DISCIPLINE,
    domain: 'mages',
    originFacilityId: 'mages_guild',
    icon: '✨',
    maxLevel: 10,
    baseThreshold: 10,
    desc: 'Disciplined arcane channeling. Increases Magic Power, Max MP, and reduces arcane MP cost at milestones.',
    contextual: true,
    milestones: [
      { level: 1, label: '+2 Arcane MAG, +6 Max MP', effect: { arcaneMagic: 2, maxMp: 6 } },
      { level: 3, label: '+3 Arcane MAG, -1 Arcane MP Cost', effect: { arcaneMagic: 3, arcaneMpDiscount: 1 } },
      { level: 5, label: '+4 Arcane MAG, +12 Max MP', effect: { arcaneMagic: 4, maxMp: 12 } },
      { level: 8, label: '+5 Arcane MAG, -1 Arcane MP Cost', effect: { arcaneMagic: 5, arcaneMpDiscount: 1 } },
      { level: 10, label: 'Archmage Control (+6 Arcane MAG, +16 Max MP)', effect: { arcaneMagic: 6, maxMp: 16 } }
    ]
  },
  disc_divine_devotion: {
    id: 'disc_divine_devotion',
    name: 'Divine Devotion',
    kind: DEVELOPMENT_SUBJECT_KINDS.DISCIPLINE,
    domain: 'temple',
    originFacilityId: 'temple_chapterhouse',
    icon: '☀️',
    maxLevel: 10,
    baseThreshold: 10,
    desc: 'Sacred focus for prayers. Enhances divine healing, Ward, and sacred spell power.',
    contextual: true,
    milestones: [
      { level: 1, label: '+2 Divine MAG, +1 Ward', effect: { divineMagic: 2, ward: 1 } },
      { level: 3, label: '+10% Prayer Heal, +2 Ward', effect: { prayerHealPct: 0.10, ward: 2 } },
      { level: 5, label: '+4 Divine MAG, -1 Divine MP Cost', effect: { divineMagic: 4, divineMpDiscount: 1 } },
      { level: 8, label: '+12% Prayer Heal, +2 Ward', effect: { prayerHealPct: 0.12, ward: 2 } },
      { level: 10, label: 'Radiant Conduit (+6 Divine MAG, +3 Ward)', effect: { divineMagic: 6, ward: 3 } }
    ]
  },
  disc_fieldcraft: {
    id: 'disc_fieldcraft',
    name: 'Delving & Fieldcraft',
    kind: DEVELOPMENT_SUBJECT_KINDS.DISCIPLINE,
    domain: 'adventurers',
    originFacilityId: 'guild_hall',
    icon: '🧭',
    maxLevel: 10,
    baseThreshold: 10,
    desc: 'Subterranean survival, footing, trap awareness, and mechanical deftness.',
    contextual: false,
    milestones: [
      { level: 1, label: '+3% Dodge, +10 Max HP', effect: { dodge: 3, maxHp: 10 } },
      { level: 3, label: '+3% Dodge, +1 Trap Detection Range', effect: { dodge: 3, trapDetectBonus: 1 } },
      { level: 5, label: '+4% Dodge, +15 Max HP', effect: { dodge: 4, maxHp: 15 } },
      { level: 8, label: '+4% Dodge, +1 Vision Radius', effect: { dodge: 4, visionBonus: 1 } },
      { level: 10, label: 'Master Delver (+5% Dodge, +20 Max HP)', effect: { dodge: 5, maxHp: 20 } }
    ]
  },

  // --- 2 Bounded Physical/Scholarly Conditioning Tracks (Assigned courses, cap Lv 3) ---
  study_martial_conditioning: {
    id: 'study_martial_conditioning',
    name: 'Martial Conditioning',
    kind: DEVELOPMENT_SUBJECT_KINDS.STUDY,
    domain: 'fighters',
    originFacilityId: 'fighters_guild',
    icon: '💪',
    maxLevel: 3,
    baseThreshold: 10,
    desc: 'Structured physical conditioning via assigned drills. Capped at Lv 3 (+1 STR, +1 VIT per level).',
    contextual: false,
    milestones: [
      { level: 1, label: '+1 STR, +1 VIT', effect: { str: 1, vit: 1 } },
      { level: 2, label: '+1 STR, +1 VIT', effect: { str: 1, vit: 1 } },
      { level: 3, label: '+1 STR, +1 VIT', effect: { str: 1, vit: 1 } }
    ]
  },
  study_scholarly_focus: {
    id: 'study_scholarly_focus',
    name: 'Scholarly Focus',
    kind: DEVELOPMENT_SUBJECT_KINDS.STUDY,
    domain: 'mages',
    originFacilityId: 'mages_guild',
    icon: '📖',
    maxLevel: 3,
    baseThreshold: 10,
    desc: 'Disciplined arcane & contemplative study. Capped at Lv 3 (+1 INT, +1 SPI per level).',
    contextual: false,
    milestones: [
      { level: 1, label: '+1 INT, +1 SPI', effect: { int: 1, spi: 1 } },
      { level: 2, label: '+1 INT, +1 SPI', effect: { int: 1, spi: 1 } },
      { level: 3, label: '+1 INT, +1 SPI', effect: { int: 1, spi: 1 } }
    ]
  },

  // --- 9 Explicit Broad Level-Based Lore Subjects (NO arbitrary combat/loot boosts!) ---
  lore_weapon: {
    id: 'lore_weapon',
    name: 'Weapon Lore',
    kind: DEVELOPMENT_SUBJECT_KINDS.LORE,
    domain: 'fighters',
    originFacilityId: 'fighters_guild',
    icon: '🗡️',
    maxLevel: 20,
    baseThreshold: 8,
    desc: 'Knowledge of weapon families, balance, handedness, and construction. Unlocks physical weapon identification details.',
    functionalIdentification: true,
    milestones: [
      { level: 1, label: 'Identifies Weapon Family & Handedness' },
      { level: 4, label: 'Identifies Weight Class & Profile' },
      { level: 8, label: 'Identifies Socket & Temper Quality' }
    ]
  },
  lore_armor: {
    id: 'lore_armor',
    name: 'Armor Lore',
    kind: DEVELOPMENT_SUBJECT_KINDS.LORE,
    domain: 'fighters',
    originFacilityId: 'fighters_guild',
    icon: '🛡️',
    maxLevel: 20,
    baseThreshold: 8,
    desc: 'Knowledge of plate, brigandine, vestments, and protective construction. Unlocks physical armor identification details.',
    functionalIdentification: true,
    milestones: [
      { level: 1, label: 'Identifies Armor Class & Weight' },
      { level: 4, label: 'Identifies Defensive Profile & Ward Craft' },
      { level: 8, label: 'Identifies Socket & Reinforcement Structure' }
    ]
  },
  lore_object: {
    id: 'lore_object',
    name: 'Object Lore',
    kind: DEVELOPMENT_SUBJECT_KINDS.LORE,
    domain: 'adventurers',
    originFacilityId: 'guild_hall',
    icon: '🏺',
    legacyKnowledgeKey: 'object_item_knowledge',
    maxLevel: 20,
    baseThreshold: 8,
    desc: 'Knowledge of artifacts, relics, mechanisms, and locks. Deepens Appraise reports and mechanism/relic disclosures.',
    functionalIdentification: true,
    milestones: [
      { level: 1, label: 'Identifies Item Value & Rarity Context' },
      { level: 4, label: 'Identifies Affix Composition & Lock Tier' },
      { level: 8, label: 'Reveals Deep Relic Provenance Notes' }
    ]
  },
  lore_monster: {
    id: 'lore_monster',
    name: 'Monster Lore',
    kind: DEVELOPMENT_SUBJECT_KINDS.LORE,
    domain: 'adventurers',
    originFacilityId: 'guild_hall',
    icon: '👁️',
    legacyKnowledgeKey: 'monster_knowledge',
    maxLevel: 20,
    baseThreshold: 8,
    desc: 'Knowledge of subterranean foes, traits, magic defense, and tactical counters. Powers progressive Monster Inspection.',
    functionalIdentification: true,
    milestones: [
      { level: 1, label: 'Tier 1: Threat Role & Family' },
      { level: 3, label: 'Tier 2: Traits, Abilities & Magic DEF' },
      { level: 6, label: 'Tier 3: Tactical Counter & Weaknesses' }
    ]
  },
  lore_fauna: {
    id: 'lore_fauna',
    name: 'Fauna Lore',
    kind: DEVELOPMENT_SUBJECT_KINDS.LORE,
    domain: 'rangers',
    originFacilityId: 'rangers_lodge',
    icon: '🐺',
    legacyKnowledgeKey: 'fauna_knowledge',
    maxLevel: 20,
    baseThreshold: 8,
    desc: 'Knowledge of beast tracks, territories, and predatory habits. Enriches Tracking clue reports.',
    functionalIdentification: true,
    milestones: [
      { level: 1, label: 'Identifies Beast Family on Tracking' },
      { level: 4, label: 'Reveals Hostile Behavior & Range Clues' }
    ]
  },
  lore_flora: {
    id: 'lore_flora',
    name: 'Flora Lore',
    kind: DEVELOPMENT_SUBJECT_KINDS.LORE,
    domain: 'rangers',
    originFacilityId: 'rangers_lodge',
    icon: '🌿',
    legacyKnowledgeKey: 'flora_knowledge',
    maxLevel: 20,
    baseThreshold: 8,
    desc: 'Knowledge of cavern fungi, wild herbs, and natural biomes. Enriches Forage specimen identification.',
    functionalIdentification: true,
    milestones: [
      { level: 1, label: 'Identifies Biome Flora & Medicinal Herbs' },
      { level: 4, label: 'Reveals Alchemical Reagent Notes' }
    ]
  },
  lore_mineral: {
    id: 'lore_mineral',
    name: 'Mineral Lore',
    kind: DEVELOPMENT_SUBJECT_KINDS.LORE,
    domain: 'adventurers',
    originFacilityId: 'guild_hall',
    icon: '💎',
    maxLevel: 20,
    baseThreshold: 8,
    desc: 'Knowledge of subterranean ore veins, strata depth, and Astral Gems. Reveals vein composition and gem resonance.',
    functionalIdentification: true,
    milestones: [
      { level: 1, label: 'Identifies Ore Tier & Strata Value' },
      { level: 4, label: 'Identifies Astral Gem Resonance & Bonuses' }
    ]
  },
  lore_magical: {
    id: 'lore_magical',
    name: 'Magical Lore',
    kind: DEVELOPMENT_SUBJECT_KINDS.LORE,
    domain: 'mages',
    originFacilityId: 'mages_guild',
    icon: '🔮',
    maxLevel: 20,
    baseThreshold: 8,
    desc: 'Knowledge of arcane seals, runic traps, portals, and astral signatures. Enriches Detect Magic disclosures.',
    functionalIdentification: true,
    milestones: [
      { level: 1, label: 'Classifies Arcane Signatures & Runic Traps' },
      { level: 4, label: 'Reveals Seal Complexity & Arcane Traits' }
    ]
  },
  lore_divine: {
    id: 'lore_divine',
    name: 'Divine Lore',
    kind: DEVELOPMENT_SUBJECT_KINDS.LORE,
    domain: 'temple',
    originFacilityId: 'temple_chapterhouse',
    icon: '🕊️',
    maxLevel: 20,
    baseThreshold: 8,
    desc: 'Knowledge of consecrated shrines, undead corruption, and spiritual wards. Enriches Divine Sight disclosures.',
    functionalIdentification: true,
    milestones: [
      { level: 1, label: 'Classifies Undead & Corrupted Signatures' },
      { level: 4, label: 'Identifies Cursed Shrines & Sacred Vulnerability' }
    ]
  }
};

export const LORE_SUBJECT_IDS = [
  'lore_weapon', 'lore_armor', 'lore_object', 'lore_monster',
  'lore_fauna', 'lore_flora', 'lore_mineral', 'lore_magical', 'lore_divine'
];

export const DISCIPLINE_SUBJECT_IDS = [
  'disc_melee_arms', 'disc_heavy_blades', 'disc_archery', 'disc_armor_conditioning',
  'disc_arcane_spellcraft', 'disc_divine_devotion', 'disc_fieldcraft',
  'study_martial_conditioning', 'study_scholarly_focus'
];

// Map legacy 4 knowledge keys <-> broad Lore subject IDs
export const LEGACY_KNOWLEDGE_TO_LORE = {
  monster_knowledge: 'lore_monster',
  object_item_knowledge: 'lore_object',
  flora_knowledge: 'lore_flora',
  fauna_knowledge: 'lore_fauna'
};

// =============================================================================
// 2. TRAINING TREES & FUNCTIONAL COURSE CATALOG (5 GUILDS + LORE)
// Covers all 21 trainable class capabilities + Resilient Grit + 7 disciplines +
// 2 bounded conditioning/study courses + functional Lore study courses.
// =============================================================================
export const HERO_TRAINING_TREES = {
  tr_tree_fighters: {
    treeId: 'tr_tree_fighters',
    domain: 'fighters',
    originFacilityId: 'fighters_guild',
    name: 'Fighters Guild — Martial Mastery',
    shortDescription: 'Combat yard techniques, melee arms, heavy blade drills, armor conditioning, and Weapon/Armor Lore.',
    icon: '⚔️',
    trainingIds: [
      'course_cleave', 'course_overpower', 'course_charge', 'course_battle_cry', 'course_resilient_grit',
      'train_heavy_weapons', 'train_crushing_blows', 'train_armor_conditioning',
      'course_martial_conditioning', 'course_lore_weapon', 'course_lore_armor'
    ]
  },
  tr_tree_mages: {
    treeId: 'tr_tree_mages',
    domain: 'mages',
    originFacilityId: 'mages_guild',
    name: 'Mages Guild — Arcane Arts',
    shortDescription: 'Arcane spell instruction, spellcraft control, scholarly focus, and Magical Lore.',
    icon: '🔮',
    trainingIds: [
      'course_fireball', 'course_frost_nova', 'course_arcane_ward', 'course_blink',
      'course_arcane_spellcraft', 'course_scholarly_focus', 'course_lore_magical'
    ]
  },
  tr_tree_temple: {
    treeId: 'tr_tree_temple',
    domain: 'temple',
    originFacilityId: 'temple_chapterhouse',
    name: 'Temple Chapterhouse — Sacred Arts',
    shortDescription: 'Divine prayers, purification, sanctuary wards, devotion drills, and Divine Lore.',
    icon: '☀️',
    trainingIds: [
      'course_blessing', 'course_purification', 'course_sanctuary', 'course_divine_sight',
      'course_divine_devotion', 'course_lore_divine'
    ]
  },
  tr_tree_rangers: {
    treeId: 'tr_tree_rangers',
    domain: 'rangers',
    originFacilityId: 'rangers_lodge',
    name: 'Rangers Lodge — Frontier & Archery',
    shortDescription: 'Marksmanship, snares, stealth, overworld reconnaissance, forced pace, and Fauna/Flora Lore.',
    icon: '🏹',
    trainingIds: [
      'course_snare', 'course_camouflage', 'course_reconnaissance', 'course_forced_pace',
      'course_archery_drills', 'course_lore_fauna', 'course_lore_flora'
    ]
  },
  tr_tree_adventurers: {
    treeId: 'tr_tree_adventurers',
    domain: 'adventurers',
    originFacilityId: 'guild_hall',
    name: 'Adventurers Guild — Delving & Lore',
    shortDescription: 'Universal delving skills (Disengage, Dirty Fighting, Disarm, Lockpicking, Appraise), Fieldcraft, and Monster/Object/Mineral Lore.',
    icon: '🧭',
    trainingIds: [
      'course_disengage', 'course_dirty_fighting', 'course_appraise', 'course_disarm_trap', 'course_lockpicking',
      'train_dungeon_survival', 'course_lore_monster', 'course_lore_object', 'course_lore_mineral'
    ]
  }
};

function _hdBuildAbilityCourse(cfg) {
  return {
    trainingDefinitionId: cfg.id,
    treeId: cfg.treeId,
    domain: cfg.domain,
    guildId: cfg.facilityId,
    originFacilityId: cfg.facilityId,
    nodePos: cfg.nodePos,
    parentIds: cfg.parentIds || [],
    icon: cfg.icon || '🎯',
    name: cfg.name,
    description: cfg.desc,
    courseKind: 'capability',
    category: 'capability',
    subjectType: 'hero',
    requireUnlock: Boolean(cfg.requireUnlock),
    abilityId: cfg.abilityId,
    abilityGrant: cfg.abilityId,
    classRestriction: cfg.classRestriction || null, // null = broadly accessible to eligible heroes
    prerequisites: cfg.prerequisites || null,
    qualification: cfg.qualification || null,
    queueType: 'hero_training',
    levels: [
      {
        level: 1,
        durationSec: cfg.durationSec || 35,
        costs: [{ kind: 'stockpile', resourceId: 'gold', amount: cfg.goldCost || 45 }],
        benefits: [{ effectType: 'ability_unlock', target: cfg.abilityId, op: 'unlock', value: 1 }]
      }
    ],
    version: '2.0.0'
  };
}

function _hdBuildSubjectCourse(cfg) {
  const lvls = [];
  for (let i = 0; i < cfg.levels.length; i++) {
    const l = cfg.levels[i];
    lvls.push({
      level: l.level,
      durationSec: l.durationSec,
      costs: [{ kind: 'stockpile', resourceId: 'gold', amount: l.goldCost }],
      prerequisites: l.prerequisites || null,
      subjectGrant: { subjectId: cfg.subjectId, targetLevel: l.subjectLevel || l.level, creditBonus: l.creditBonus || 0 },
      benefits: l.benefits || [{ effectType: 'skill_modifier', target: cfg.subjectId, op: 'additive', value: 1 }]
    });
  }
  return {
    trainingDefinitionId: cfg.id,
    treeId: cfg.treeId,
    domain: cfg.domain,
    guildId: cfg.facilityId,
    originFacilityId: cfg.facilityId,
    nodePos: cfg.nodePos,
    parentIds: cfg.parentIds || [],
    icon: cfg.icon || '📘',
    name: cfg.name,
    description: cfg.desc,
    courseKind: cfg.courseKind || 'discipline',
    category: cfg.courseKind || 'discipline',
    subjectType: 'hero',
    subjectId: cfg.subjectId,
    subjectGrant: { subjectId: cfg.subjectId, credit: 100 },
    requireUnlock: Boolean(cfg.requireUnlock),
    classRestriction: cfg.classRestriction || null,
    prerequisites: cfg.prerequisites || null,
    qualification: cfg.qualification || null,
    queueType: 'hero_training',
    levels: lvls,
    version: '2.0.0'
  };
}

export const HERO_TRAINING_COURSES = {
  // === FIGHTERS GUILD (4 Bruiser capabilities + Resilient Grit + Disciplines + Lore) ===
  course_cleave: _hdBuildAbilityCourse({
    id: 'course_cleave', treeId: 'tr_tree_fighters', domain: 'fighters', facilityId: 'fighters_guild',
    nodePos: { col: 0, row: 0 }, icon: '🪓', name: 'Cleave Technique', abilityId: 'cleave',
    desc: 'Learn sweeping arcs that strike all adjacent enemies. Broadly accessible to melee heroes at Fighters Guild.',
    durationSec: 30, goldCost: 40,
    prerequisites: { type: 'building_level', buildingId: 'fighters_guild', operator: '>=', value: 1, label: 'Fighters Guild' },
    qualification: {
      type: QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_HITS,
      abilityId: 'cleave', target: 4, mode: 'practice_hall',
      label: 'Land 4 Cleave hits on Practice Hall dummies'
    }
  }),
  course_overpower: _hdBuildAbilityCourse({
    id: 'course_overpower', treeId: 'tr_tree_fighters', domain: 'fighters', facilityId: 'fighters_guild',
    nodePos: { col: 1, row: 0 }, parentIds: ['course_cleave'], icon: '💥', name: 'Overpower Technique', abilityId: 'overpower',
    desc: 'Learn crushing knockback blows that stun targets slammed into stone walls.',
    durationSec: 40, goldCost: 60,
    prerequisites: {
      operator: 'AND',
      conditions: [
        { type: 'building_level', buildingId: 'fighters_guild', operator: '>=', value: 1, label: 'Fighters Guild' },
        { type: 'qualification_completed', courseId: 'course_cleave', label: 'Cleave Technique' }
      ]
    },
    qualification: {
      type: QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_STUN_OR_CONTROL,
      abilityId: 'overpower', target: 3, mode: 'practice_hall',
      label: 'Execute 3 Overpower strikes on Practice Hall dummies'
    }
  }),
  course_charge: _hdBuildAbilityCourse({
    id: 'course_charge', treeId: 'tr_tree_fighters', domain: 'fighters', facilityId: 'fighters_guild',
    nodePos: { col: 0, row: 1 }, icon: '🏃', name: 'Vanguard Charge', abilityId: 'charge',
    desc: 'Learn gap-closing shock charges that stun enemies on impact.',
    durationSec: 40, goldCost: 55,
    prerequisites: { type: 'building_level', buildingId: 'fighters_guild', operator: '>=', value: 1, label: 'Fighters Guild' },
    qualification: {
      type: QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_HITS,
      abilityId: 'charge', target: 3, mode: 'practice_hall',
      label: 'Complete 3 Charge impacts in the Practice Hall'
    }
  }),
  course_battle_cry: _hdBuildAbilityCourse({
    id: 'course_battle_cry', treeId: 'tr_tree_fighters', domain: 'fighters', facilityId: 'fighters_guild',
    nodePos: { col: 1, row: 1 }, parentIds: ['course_charge'], icon: '📣', name: 'Battle Cry', abilityId: 'battle_cry',
    desc: 'Learn a fierce warcry boosting ATK and Crit for 3 turns.',
    durationSec: 35, goldCost: 50,
    prerequisites: { type: 'building_level', buildingId: 'fighters_guild', operator: '>=', value: 1, label: 'Fighters Guild' },
    qualification: null // Direct-completion formal course (no forced practice required!)
  }),
  course_resilient_grit: _hdBuildAbilityCourse({
    id: 'course_resilient_grit', treeId: 'tr_tree_fighters', domain: 'fighters', facilityId: 'fighters_guild',
    nodePos: { col: 2, row: 1 }, parentIds: ['course_battle_cry'], icon: '🛡️', name: 'Resilient Grit (Reactive)', abilityId: 'second_wind_reactive',
    desc: 'Reactive survival instinct: triggers automatically at <=35% HP to heal and raise an absorb shield.',
    durationSec: 60, goldCost: 95,
    prerequisites: {
      operator: 'AND',
      conditions: [
        { type: 'building_level', buildingId: 'fighters_guild', operator: '>=', value: 1, label: 'Fighters Guild' },
        { type: 'hero_level', operator: '>=', value: 2, label: 'Hero Level 2' }
      ]
    },
    qualification: null // Reactive ability — assigned/direct completion
  }),
  course_martial_conditioning: _hdBuildSubjectCourse({
    id: 'course_martial_conditioning', treeId: 'tr_tree_fighters', domain: 'fighters', facilityId: 'fighters_guild',
    nodePos: { col: 2, row: 0 }, icon: '💪', name: 'Martial Conditioning',
    courseKind: 'study', subjectId: 'study_martial_conditioning',
    desc: 'Assigned conditioning regimen granting permanent +1 STR and +1 VIT per rank (strictly capped at Lv 3).',
    prerequisites: { type: 'building_level', buildingId: 'fighters_guild', operator: '>=', value: 1, label: 'Fighters Guild' },
    levels: [
      { level: 1, durationSec: 45, goldCost: 60, subjectLevel: 1 },
      { level: 2, durationSec: 90, goldCost: 120, subjectLevel: 2 },
      { level: 3, durationSec: 150, goldCost: 220, subjectLevel: 3 }
    ]
  }),
  course_lore_weapon: _hdBuildSubjectCourse({
    id: 'course_lore_weapon', treeId: 'tr_tree_fighters', domain: 'fighters', facilityId: 'fighters_guild',
    nodePos: { col: 0, row: 2 }, icon: '🗡️', name: 'Weapon Lore Study',
    courseKind: 'lore', subjectId: 'lore_weapon',
    desc: 'Study weapon families, balance, and smithing marks to deepen physical weapon identification.',
    prerequisites: { type: 'building_level', buildingId: 'fighters_guild', operator: '>=', value: 1, label: 'Fighters Guild' },
    levels: [
      { level: 1, durationSec: 30, goldCost: 35, subjectLevel: 1 },
      { level: 2, durationSec: 60, goldCost: 75, subjectLevel: 4 },
      { level: 3, durationSec: 120, goldCost: 150, subjectLevel: 8 }
    ]
  }),
  course_lore_armor: _hdBuildSubjectCourse({
    id: 'course_lore_armor', treeId: 'tr_tree_fighters', domain: 'fighters', facilityId: 'fighters_guild',
    nodePos: { col: 1, row: 2 }, icon: '🛡️', name: 'Armor Lore Study',
    courseKind: 'lore', subjectId: 'lore_armor',
    desc: 'Study plate articulation, light brigandine, and mystic weaves to identify armor properties.',
    prerequisites: { type: 'building_level', buildingId: 'fighters_guild', operator: '>=', value: 1, label: 'Fighters Guild' },
    levels: [
      { level: 1, durationSec: 30, goldCost: 35, subjectLevel: 1 },
      { level: 2, durationSec: 60, goldCost: 75, subjectLevel: 4 },
      { level: 3, durationSec: 120, goldCost: 150, subjectLevel: 8 }
    ]
  }),

  // === MAGES GUILD (4 Mage capabilities + Arcane Spellcraft + Study + Magical Lore) ===
  course_fireball: _hdBuildAbilityCourse({
    id: 'course_fireball', treeId: 'tr_tree_mages', domain: 'mages', facilityId: 'mages_guild',
    nodePos: { col: 0, row: 0 }, icon: '🔥', name: 'Fireball Evocation', abilityId: 'fireball',
    desc: 'Learn delayed 3x3 explosive evocation with Burn. Selective arcane restriction: Mage or INT >= 12.',
    durationSec: 45, goldCost: 65,
    prerequisites: {
      operator: 'AND',
      conditions: [
        { type: 'building_level', buildingId: 'mages_guild', operator: '>=', value: 1, label: 'Mages Guild' },
        {
          operator: 'OR',
          conditions: [
            { type: 'hero_class_in', value: ['mage'], label: 'Mage Class' },
            { type: 'hero_attribute', attribute: 'int', operator: '>=', value: 12, label: 'INT 12+' }
          ]
        }
      ]
    },
    qualification: {
      type: QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_HITS,
      abilityId: 'fireball', target: 3, mode: 'practice_hall',
      label: 'Hit Practice Hall targets 3 times with Fireball'
    }
  }),
  course_frost_nova: _hdBuildAbilityCourse({
    id: 'course_frost_nova', treeId: 'tr_tree_mages', domain: 'mages', facilityId: 'mages_guild',
    nodePos: { col: 1, row: 0 }, icon: '❄️', name: 'Frost Nova Invocation', abilityId: 'frost_nova',
    desc: 'Learn radial frost bursts that Slow and Chill nearby foes.',
    durationSec: 40, goldCost: 55,
    prerequisites: {
      operator: 'AND',
      conditions: [
        { type: 'building_level', buildingId: 'mages_guild', operator: '>=', value: 1, label: 'Mages Guild' },
        {
          operator: 'OR',
          conditions: [
            { type: 'hero_class_in', value: ['mage'], label: 'Mage Class' },
            { type: 'hero_attribute', attribute: 'int', operator: '>=', value: 11, label: 'INT 11+' }
          ]
        }
      ]
    },
    qualification: {
      type: QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_STUN_OR_CONTROL,
      abilityId: 'frost_nova', target: 3, mode: 'practice_hall',
      label: 'Chill 3 targets with Frost Nova in the Practice Hall'
    }
  }),
  course_arcane_ward: _hdBuildAbilityCourse({
    id: 'course_arcane_ward', treeId: 'tr_tree_mages', domain: 'mages', facilityId: 'mages_guild',
    nodePos: { col: 0, row: 1 }, icon: '💠', name: 'Arcane Ward Weaving', abilityId: 'arcane_ward',
    desc: 'Learn protective arcane barriers granting an Absorb Shield and Ward bonus.',
    durationSec: 35, goldCost: 50,
    prerequisites: { type: 'building_level', buildingId: 'mages_guild', operator: '>=', value: 1, label: 'Mages Guild' },
    qualification: {
      type: QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_DEFENSE_OR_MOVE,
      abilityId: 'arcane_ward', target: 2, mode: 'practice_hall',
      label: 'Channel Arcane Ward twice in the Practice Hall'
    }
  }),
  course_blink: _hdBuildAbilityCourse({
    id: 'course_blink', treeId: 'tr_tree_mages', domain: 'mages', facilityId: 'mages_guild',
    nodePos: { col: 1, row: 1 }, parentIds: ['course_arcane_ward'], icon: '⚡', name: 'Astral Blink', abilityId: 'blink',
    desc: 'Learn short-range line-of-sight translocation across dungeon floors.',
    durationSec: 50, goldCost: 75,
    prerequisites: {
      operator: 'AND',
      conditions: [
        { type: 'building_level', buildingId: 'mages_guild', operator: '>=', value: 1, label: 'Mages Guild' },
        { type: 'hero_class_in', value: ['mage'], label: 'Mage Class' }
      ]
    },
    qualification: {
      type: QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_DEFENSE_OR_MOVE,
      abilityId: 'blink', target: 3, mode: 'practice_hall',
      label: 'Teleport 3 times using Blink in the Practice Hall'
    }
  }),
  course_arcane_spellcraft: _hdBuildSubjectCourse({
    id: 'course_arcane_spellcraft', treeId: 'tr_tree_mages', domain: 'mages', facilityId: 'mages_guild',
    nodePos: { col: 2, row: 0 }, icon: '✨', name: 'Arcane Spellcraft Drills',
    courseKind: 'discipline', subjectId: 'disc_arcane_spellcraft',
    desc: 'Advance Arcane Spellcraft discipline for stronger arcane MAG, Max MP, and MP efficiency.',
    prerequisites: { type: 'building_level', buildingId: 'mages_guild', operator: '>=', value: 1, label: 'Mages Guild' },
    levels: [
      { level: 1, durationSec: 40, goldCost: 50, subjectLevel: 1 },
      { level: 2, durationSec: 90, goldCost: 115, subjectLevel: 3 },
      { level: 3, durationSec: 180, goldCost: 240, subjectLevel: 5 }
    ]
  }),
  course_scholarly_focus: _hdBuildSubjectCourse({
    id: 'course_scholarly_focus', treeId: 'tr_tree_mages', domain: 'mages', facilityId: 'mages_guild',
    nodePos: { col: 2, row: 1 }, icon: '📖', name: 'Scholarly Focus',
    courseKind: 'study', subjectId: 'study_scholarly_focus',
    desc: 'Assigned arcane & contemplative study granting permanent +1 INT and +1 SPI per rank (capped at Lv 3).',
    prerequisites: { type: 'building_level', buildingId: 'mages_guild', operator: '>=', value: 1, label: 'Mages Guild' },
    levels: [
      { level: 1, durationSec: 45, goldCost: 60, subjectLevel: 1 },
      { level: 2, durationSec: 90, goldCost: 120, subjectLevel: 2 },
      { level: 3, durationSec: 150, goldCost: 220, subjectLevel: 3 }
    ]
  }),
  course_lore_magical: _hdBuildSubjectCourse({
    id: 'course_lore_magical', treeId: 'tr_tree_mages', domain: 'mages', facilityId: 'mages_guild',
    nodePos: { col: 0, row: 2 }, icon: '🔮', name: 'Magical Lore Study',
    courseKind: 'lore', subjectId: 'lore_magical',
    desc: 'Study arcane seals, runic traps, and astral resonance to sharpen Detect Magic disclosures.',
    prerequisites: { type: 'building_level', buildingId: 'mages_guild', operator: '>=', value: 1, label: 'Mages Guild' },
    levels: [
      { level: 1, durationSec: 30, goldCost: 35, subjectLevel: 1 },
      { level: 2, durationSec: 60, goldCost: 75, subjectLevel: 4 }
    ]
  }),

  // === TEMPLE CHAPTERHOUSE (4 Acolyte capabilities + Divine Devotion + Divine Lore) ===
  course_blessing: _hdBuildAbilityCourse({
    id: 'course_blessing', treeId: 'tr_tree_temple', domain: 'temple', facilityId: 'temple_chapterhouse',
    nodePos: { col: 0, row: 0 }, icon: '🌟', name: 'Rite of Blessing', abilityId: 'blessing',
    desc: 'Learn sacred benedictions boosting ATK, MAG, DEF, and Ward.',
    durationSec: 35, goldCost: 45,
    prerequisites: { type: 'building_level', buildingId: 'temple_chapterhouse', operator: '>=', value: 1, label: 'Temple Chapterhouse' },
    qualification: null // Direct completion
  }),
  course_purification: _hdBuildAbilityCourse({
    id: 'course_purification', treeId: 'tr_tree_temple', domain: 'temple', facilityId: 'temple_chapterhouse',
    nodePos: { col: 1, row: 0 }, icon: '💧', name: 'Rite of Purification', abilityId: 'purification',
    desc: 'Learn cleansing prayers that purge up to 3 negative afflictions and restore health.',
    durationSec: 40, goldCost: 55,
    prerequisites: { type: 'building_level', buildingId: 'temple_chapterhouse', operator: '>=', value: 1, label: 'Temple Chapterhouse' },
    qualification: {
      type: QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_HEAL_OR_CLEANSE,
      abilityId: 'purification', target: 2, mode: 'practice_hall',
      label: 'Channel Purification twice in the Practice Hall'
    }
  }),
  course_sanctuary: _hdBuildAbilityCourse({
    id: 'course_sanctuary', treeId: 'tr_tree_temple', domain: 'temple', facilityId: 'temple_chapterhouse',
    nodePos: { col: 0, row: 1 }, icon: '⛪', name: 'Consecrate Sanctuary', abilityId: 'sanctuary',
    desc: 'Learn consecrated ground wards healing and bolstering Ward/DEF for 3 turns. Requires Acolyte/Paladin or SPI 12+.',
    durationSec: 50, goldCost: 70,
    prerequisites: {
      operator: 'AND',
      conditions: [
        { type: 'building_level', buildingId: 'temple_chapterhouse', operator: '>=', value: 1, label: 'Temple Chapterhouse' },
        {
          operator: 'OR',
          conditions: [
            { type: 'hero_class_in', value: ['acolyte', 'paladin'], label: 'Acolyte/Paladin' },
            { type: 'hero_attribute', attribute: 'spi', operator: '>=', value: 12, label: 'SPI 12+' }
          ]
        }
      ]
    },
    qualification: {
      type: QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_HEAL_OR_CLEANSE,
      abilityId: 'sanctuary', target: 2, mode: 'practice_hall',
      label: 'Consecrate 2 Sanctuary zones in the Practice Hall'
    }
  }),
  course_divine_sight: _hdBuildAbilityCourse({
    id: 'course_divine_sight', treeId: 'tr_tree_temple', domain: 'temple', facilityId: 'temple_chapterhouse',
    nodePos: { col: 1, row: 1 }, icon: '👁️', name: 'Divine Sight', abilityId: 'divine_sight',
    desc: 'Learn spiritual discernment detecting undead, corrupted foes, and cursed shrines.',
    durationSec: 35, goldCost: 45,
    prerequisites: { type: 'building_level', buildingId: 'temple_chapterhouse', operator: '>=', value: 1, label: 'Temple Chapterhouse' },
    qualification: {
      type: QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_DETECT,
      abilityId: 'divine_sight', target: 2, mode: 'practice_hall',
      label: 'Use Divine Sight twice to discern Practice Hall effigies'
    }
  }),
  course_divine_devotion: _hdBuildSubjectCourse({
    id: 'course_divine_devotion', treeId: 'tr_tree_temple', domain: 'temple', facilityId: 'temple_chapterhouse',
    nodePos: { col: 2, row: 0 }, icon: '☀️', name: 'Divine Devotion Drills',
    courseKind: 'discipline', subjectId: 'disc_divine_devotion',
    desc: 'Advance Divine Devotion for stronger divine MAG, prayer healing, and Ward.',
    prerequisites: { type: 'building_level', buildingId: 'temple_chapterhouse', operator: '>=', value: 1, label: 'Temple Chapterhouse' },
    levels: [
      { level: 1, durationSec: 40, goldCost: 50, subjectLevel: 1 },
      { level: 2, durationSec: 90, goldCost: 115, subjectLevel: 3 },
      { level: 3, durationSec: 180, goldCost: 240, subjectLevel: 5 }
    ]
  }),
  course_lore_divine: _hdBuildSubjectCourse({
    id: 'course_lore_divine', treeId: 'tr_tree_temple', domain: 'temple', facilityId: 'temple_chapterhouse',
    nodePos: { col: 0, row: 2 }, icon: '🕊️', name: 'Divine Lore Study',
    courseKind: 'lore', subjectId: 'lore_divine',
    desc: 'Study sacred liturgy, undead weakness, and consecrated shrines for deeper Divine Sight disclosures.',
    prerequisites: { type: 'building_level', buildingId: 'temple_chapterhouse', operator: '>=', value: 1, label: 'Temple Chapterhouse' },
    levels: [
      { level: 1, durationSec: 30, goldCost: 35, subjectLevel: 1 },
      { level: 2, durationSec: 60, goldCost: 75, subjectLevel: 4 }
    ]
  }),

  // === RANGERS LODGE (4 Scout capabilities + Archery + Fauna/Flora Lore) ===
  course_snare: _hdBuildAbilityCourse({
    id: 'course_snare', treeId: 'tr_tree_rangers', domain: 'rangers', facilityId: 'rangers_lodge',
    nodePos: { col: 0, row: 0 }, icon: '🕸️', name: 'Snare Craft', abilityId: 'snare',
    desc: 'Learn to set concealed dungeon snares that damage and root pursuing foes.',
    durationSec: 35, goldCost: 45,
    prerequisites: { type: 'building_level', buildingId: 'rangers_lodge', operator: '>=', value: 1, label: 'Rangers Lodge' },
    qualification: {
      type: QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_SNARE,
      abilityId: 'snare', target: 2, mode: 'practice_hall',
      label: 'Set 2 Snares in the Practice Hall'
    }
  }),
  course_camouflage: _hdBuildAbilityCourse({
    id: 'course_camouflage', treeId: 'tr_tree_rangers', domain: 'rangers', facilityId: 'rangers_lodge',
    nodePos: { col: 1, row: 0 }, icon: '🌿', name: 'Wilderness Camouflage', abilityId: 'camouflage',
    desc: 'Learn concealment reducing enemy dungeon detection radius and evading Overworld ambushes.',
    durationSec: 40, goldCost: 55,
    prerequisites: { type: 'building_level', buildingId: 'rangers_lodge', operator: '>=', value: 1, label: 'Rangers Lodge' },
    qualification: {
      type: QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_DEFENSE_OR_MOVE,
      abilityId: 'camouflage', target: 2, mode: 'practice_hall',
      label: 'Activate Camouflage twice in the Practice Hall'
    }
  }),
  course_reconnaissance: _hdBuildAbilityCourse({
    id: 'course_reconnaissance', treeId: 'tr_tree_rangers', domain: 'rangers', facilityId: 'rangers_lodge',
    nodePos: { col: 0, row: 1 }, icon: '🔭', name: 'Overworld Reconnaissance', abilityId: 'reconnaissance',
    desc: 'Assigned strategic scouting course unlocking expanded Overworld survey vision.',
    durationSec: 45, goldCost: 55,
    prerequisites: { type: 'building_level', buildingId: 'rangers_lodge', operator: '>=', value: 1, label: 'Rangers Lodge' },
    qualification: {
      type: QUALIFICATION_OBJECTIVE_TYPES.ASSIGNED_ACTIVITY,
      abilityId: 'reconnaissance', target: 1, mode: 'assigned_activity',
      activityKey: 'overworld_march_or_tracking',
      label: 'Complete 1 Overworld Tracking scan or field march'
    }
  }),
  course_forced_pace: _hdBuildAbilityCourse({
    id: 'course_forced_pace', treeId: 'tr_tree_rangers', domain: 'rangers', facilityId: 'rangers_lodge',
    nodePos: { col: 1, row: 1 }, icon: '🥾', name: 'Forced Pace', abilityId: 'forced_pace',
    desc: 'Assigned logistics drill unlocking +25% Overworld march speed for hero parties.',
    durationSec: 45, goldCost: 60,
    prerequisites: { type: 'building_level', buildingId: 'rangers_lodge', operator: '>=', value: 1, label: 'Rangers Lodge' },
    qualification: null // Direct completion assigned drill
  }),
  course_archery_drills: _hdBuildSubjectCourse({
    id: 'course_archery_drills', treeId: 'tr_tree_rangers', domain: 'rangers', facilityId: 'rangers_lodge',
    nodePos: { col: 2, row: 0 }, icon: '🏹', name: 'Archery & Marksmanship',
    courseKind: 'discipline', subjectId: 'disc_archery',
    desc: 'Advance Archery discipline for contextual bow ATK and Crit bonuses.',
    prerequisites: { type: 'building_level', buildingId: 'rangers_lodge', operator: '>=', value: 1, label: 'Rangers Lodge' },
    levels: [
      { level: 1, durationSec: 40, goldCost: 50, subjectLevel: 1 },
      { level: 2, durationSec: 90, goldCost: 115, subjectLevel: 3 },
      { level: 3, durationSec: 180, goldCost: 240, subjectLevel: 5 }
    ]
  }),
  course_lore_fauna: _hdBuildSubjectCourse({
    id: 'course_lore_fauna', treeId: 'tr_tree_rangers', domain: 'rangers', facilityId: 'rangers_lodge',
    nodePos: { col: 0, row: 2 }, icon: '🐺', name: 'Fauna Lore Study',
    courseKind: 'lore', subjectId: 'lore_fauna',
    desc: 'Study creature tracks and habitats to deepen Tracking disclosures.',
    prerequisites: { type: 'building_level', buildingId: 'rangers_lodge', operator: '>=', value: 1, label: 'Rangers Lodge' },
    levels: [
      { level: 1, durationSec: 30, goldCost: 35, subjectLevel: 1 },
      { level: 2, durationSec: 60, goldCost: 75, subjectLevel: 4 }
    ]
  }),
  course_lore_flora: _hdBuildSubjectCourse({
    id: 'course_lore_flora', treeId: 'tr_tree_rangers', domain: 'rangers', facilityId: 'rangers_lodge',
    nodePos: { col: 1, row: 2 }, icon: '🌿', name: 'Flora Lore Study',
    courseKind: 'lore', subjectId: 'lore_flora',
    desc: 'Study subterranean mosses and medicinal herbs to enrich Forage identifications.',
    prerequisites: { type: 'building_level', buildingId: 'rangers_lodge', operator: '>=', value: 1, label: 'Rangers Lodge' },
    levels: [
      { level: 1, durationSec: 30, goldCost: 35, subjectLevel: 1 },
      { level: 2, durationSec: 60, goldCost: 75, subjectLevel: 4 }
    ]
  }),

  // === ADVENTURERS GUILD (5 Adventurer capabilities + Fieldcraft + Monster/Object/Mineral Lore) ===
  course_disengage: _hdBuildAbilityCourse({
    id: 'course_disengage', treeId: 'tr_tree_adventurers', domain: 'adventurers', facilityId: 'guild_hall',
    nodePos: { col: 0, row: 0 }, icon: '💨', name: 'Tactical Disengage', abilityId: 'disengage',
    desc: 'Universal footwork skill: step away cleanly with +25% Dodge for 2 turns.',
    durationSec: 30, goldCost: 35,
    prerequisites: { type: 'building_level', buildingId: 'guild_hall', operator: '>=', value: 1, label: 'Adventurers Guild' },
    qualification: {
      type: QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_DEFENSE_OR_MOVE,
      abilityId: 'disengage', target: 2, mode: 'practice_hall',
      label: 'Perform 2 Disengage maneuvers in the Practice Hall'
    }
  }),
  course_dirty_fighting: _hdBuildAbilityCourse({
    id: 'course_dirty_fighting', treeId: 'tr_tree_adventurers', domain: 'adventurers', facilityId: 'guild_hall',
    nodePos: { col: 1, row: 0 }, icon: '🥊', name: 'Dirty Fighting', abilityId: 'dirty_fighting',
    desc: 'Opportunistic strike that Disrupts (-4 ATK) and Stuns a nearby foe.',
    durationSec: 35, goldCost: 45,
    prerequisites: { type: 'building_level', buildingId: 'guild_hall', operator: '>=', value: 1, label: 'Adventurers Guild' },
    qualification: {
      type: QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_STUN_OR_CONTROL,
      abilityId: 'dirty_fighting', target: 3, mode: 'practice_hall',
      label: 'Land 3 Dirty Fighting strikes in the Practice Hall'
    }
  }),
  course_appraise: _hdBuildAbilityCourse({
    id: 'course_appraise', treeId: 'tr_tree_adventurers', domain: 'adventurers', facilityId: 'guild_hall',
    nodePos: { col: 2, row: 0 }, icon: '🔍', name: 'Item Appraisal', abilityId: 'appraise',
    desc: 'Universal Guild skill: examine equipment to unlock appraisal notes and earn Object Lore.',
    durationSec: 30, goldCost: 35,
    prerequisites: { type: 'building_level', buildingId: 'guild_hall', operator: '>=', value: 1, label: 'Adventurers Guild' },
    qualification: null // Direct completion (usable immediately in dungeon & overworld)
  }),
  course_disarm_trap: _hdBuildAbilityCourse({
    id: 'course_disarm_trap', treeId: 'tr_tree_adventurers', domain: 'adventurers', facilityId: 'guild_hall',
    nodePos: { col: 0, row: 1 }, icon: '🔧', name: 'Trap Disarming', abilityId: 'disarm_trap',
    desc: 'Universal delving skill: safely neutralize discovered mechanical traps.',
    durationSec: 35, goldCost: 45,
    prerequisites: { type: 'building_level', buildingId: 'guild_hall', operator: '>=', value: 1, label: 'Adventurers Guild' },
    qualification: {
      type: QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_DISARM,
      abilityId: 'disarm_trap', target: 2, mode: 'practice_hall',
      label: 'Disarm 2 practice traps in the Practice Hall (use Reset Station)'
    }
  }),
  course_lockpicking: _hdBuildAbilityCourse({
    id: 'course_lockpicking', treeId: 'tr_tree_adventurers', domain: 'adventurers', facilityId: 'guild_hall',
    nodePos: { col: 1, row: 1 }, icon: '🗝️', name: 'Lockpicking', abilityId: 'lockpicking',
    desc: 'Universal delving skill: open standard mechanical locks without keys.',
    durationSec: 35, goldCost: 45,
    prerequisites: { type: 'building_level', buildingId: 'guild_hall', operator: '>=', value: 1, label: 'Adventurers Guild' },
    qualification: {
      type: QUALIFICATION_OBJECTIVE_TYPES.PRACTICE_LOCKPICK,
      abilityId: 'lockpicking', target: 2, mode: 'practice_hall',
      label: 'Pick 2 practice locks in the Practice Hall (use Reset Station)'
    }
  }),
  course_lore_monster: _hdBuildSubjectCourse({
    id: 'course_lore_monster', treeId: 'tr_tree_adventurers', domain: 'adventurers', facilityId: 'guild_hall',
    nodePos: { col: 0, row: 2 }, icon: '👁️', name: 'Monster Lore Study',
    courseKind: 'lore', subjectId: 'lore_monster',
    desc: 'Study subterranean bestiaries to unlock Tier 1–3 enemy role, trait, Magic DEF, and tactical weakness reveals.',
    prerequisites: { type: 'building_level', buildingId: 'guild_hall', operator: '>=', value: 1, label: 'Adventurers Guild' },
    levels: [
      { level: 1, durationSec: 30, goldCost: 35, subjectLevel: 1 },
      { level: 2, durationSec: 60, goldCost: 75, subjectLevel: 3 },
      { level: 3, durationSec: 120, goldCost: 140, subjectLevel: 6 }
    ]
  }),
  course_lore_object: _hdBuildSubjectCourse({
    id: 'course_lore_object', treeId: 'tr_tree_adventurers', domain: 'adventurers', facilityId: 'guild_hall',
    nodePos: { col: 1, row: 2 }, icon: '🏺', name: 'Object Lore Study',
    courseKind: 'lore', subjectId: 'lore_object',
    desc: 'Study ancient locks, relics, and appraisal marks to deepen Object & Item identification.',
    prerequisites: { type: 'building_level', buildingId: 'guild_hall', operator: '>=', value: 1, label: 'Adventurers Guild' },
    levels: [
      { level: 1, durationSec: 30, goldCost: 35, subjectLevel: 1 },
      { level: 2, durationSec: 60, goldCost: 75, subjectLevel: 4 }
    ]
  }),
  course_lore_mineral: _hdBuildSubjectCourse({
    id: 'course_lore_mineral', treeId: 'tr_tree_adventurers', domain: 'adventurers', facilityId: 'guild_hall',
    nodePos: { col: 2, row: 2 }, icon: '💎', name: 'Mineral Lore Study',
    courseKind: 'lore', subjectId: 'lore_mineral',
    desc: 'Study deep-strata ores and uncut Astral Gems to identify vein value and gem resonance.',
    prerequisites: { type: 'building_level', buildingId: 'guild_hall', operator: '>=', value: 1, label: 'Adventurers Guild' },
    levels: [
      { level: 1, durationSec: 30, goldCost: 35, subjectLevel: 1 },
      { level: 2, durationSec: 60, goldCost: 75, subjectLevel: 4 }
    ]
  })
};

// =============================================================================
// 3. HERO DEVELOPMENT STATE INITIALIZATION, MIGRATION & CREDIT/LEVEL ENGINE
// =============================================================================
export function createDefaultHeroDevelopment() {
  return {
    subjects: {},
    qualifications: {},
    completedCourses: {},
    activityLock: null,
    factualDiscoveries: {
      monsters: {},
      items: {},
      minerals: {}
    },
    processedFieldEvents: [],
    _tr02Migrated: true
  };
}

export function getSubjectThresholdForNextLevel(subjectId, currentLevel) {
  const def = HERO_DEVELOPMENT_SUBJECTS[subjectId];
  const base = (def && typeof def.baseThreshold === 'number' && def.baseThreshold > 0) ? def.baseThreshold : 10;
  return base * (Math.max(0, Math.floor(currentLevel || 0)) + 1);
}

export function getEffectiveSubjectCap(subjectId, campaignPhase) {
  const def = HERO_DEVELOPMENT_SUBJECTS[subjectId];
  if (!def) return 0;
  const hardCap = def.maxLevel || 10;
  if (!campaignPhase || !PHASE_CAP_LIMITS[campaignPhase]) {
    return hardCap;
  }
  const phaseLimits = PHASE_CAP_LIMITS[campaignPhase];
  const kindCap = phaseLimits[def.kind];
  if (typeof kindCap === 'number' && kindCap > 0) {
    return Math.min(hardCap, kindCap);
  }
  return hardCap;
}

export function ensureHeroSubjectEntry(hero, subjectId) {
  if (!hero || !subjectId || !HERO_DEVELOPMENT_SUBJECTS[subjectId]) return null;
  normalizeHeroDevelopment(hero);
  const def = HERO_DEVELOPMENT_SUBJECTS[subjectId];
  if (!hero.development.subjects[subjectId]) {
    hero.development.subjects[subjectId] = {
      level: 0,
      credit: 0,
      cap: def.maxLevel,
      completedMilestones: [],
      lastUpdatedSimMs: 0
    };
  }
  return hero.development.subjects[subjectId];
}

export function syncHeroKnowledgeMirrorFromDevelopment(hero) {
  if (!hero || typeof hero !== 'object') return;
  if (!hero.development || !hero.development.subjects) return;
  const subj = hero.development.subjects;
  const out = {};
  const legacyKeys = Object.keys(LEGACY_KNOWLEDGE_TO_LORE);
  for (let i = 0; i < legacyKeys.length; i++) {
    const lk = legacyKeys[i];
    const loreId = LEGACY_KNOWLEDGE_TO_LORE[lk];
    const entry = subj[loreId];
    if (entry) {
      const thresh = getSubjectThresholdForNextLevel(loreId, entry.level || 0);
      const frac = thresh > 0 ? Math.min(0.999, (entry.credit || 0) / thresh) : 0;
      out[lk] = Math.round(((entry.level || 0) + frac) * 1000) / 1000;
    } else {
      out[lk] = 0;
    }
  }
  hero.knowledge = out;
}

export function normalizeHeroDevelopment(hero) {
  if (!hero || typeof hero !== 'object') return null;
  if (!hero.development || typeof hero.development !== 'object' || Array.isArray(hero.development)) {
    hero.development = createDefaultHeroDevelopment();
    hero.development._tr02Migrated = false;
  }
  const dev = hero.development;
  if (!dev.subjects || typeof dev.subjects !== 'object' || Array.isArray(dev.subjects)) dev.subjects = {};
  if (!dev.qualifications || typeof dev.qualifications !== 'object' || Array.isArray(dev.qualifications)) dev.qualifications = {};
  if (!dev.completedCourses || typeof dev.completedCourses !== 'object' || Array.isArray(dev.completedCourses)) dev.completedCourses = {};
  if (dev.activityLock && typeof dev.activityLock !== 'object') dev.activityLock = null;
  if (!dev.factualDiscoveries || typeof dev.factualDiscoveries !== 'object') {
    dev.factualDiscoveries = { monsters: {}, items: {}, minerals: {} };
  }
  if (!dev.factualDiscoveries.monsters) dev.factualDiscoveries.monsters = {};
  if (!dev.factualDiscoveries.items) dev.factualDiscoveries.items = {};
  if (!dev.factualDiscoveries.minerals) dev.factualDiscoveries.minerals = {};
  if (!Array.isArray(dev.processedFieldEvents)) dev.processedFieldEvents = [];

  // Normalize all existing subject entries
  const sKeys = Object.keys(dev.subjects);
  for (let i = 0; i < sKeys.length; i++) {
    const sid = sKeys[i];
    const def = HERO_DEVELOPMENT_SUBJECTS[sid];
    const e = dev.subjects[sid];
    if (!e || typeof e !== 'object') {
      delete dev.subjects[sid];
      continue;
    }
    const maxL = def ? def.maxLevel : 20;
    e.level = (typeof e.level === 'number' && isFinite(e.level)) ? Math.max(0, Math.min(maxL, Math.floor(e.level))) : 0;
    e.credit = (typeof e.credit === 'number' && isFinite(e.credit) && e.level < maxL) ? Math.max(0, Math.round(e.credit * 10000) / 10000) : 0;
    e.cap = maxL;
    if (!Array.isArray(e.completedMilestones)) e.completedMilestones = [];
    if (typeof e.lastUpdatedSimMs !== 'number') e.lastUpdatedSimMs = 0;
  }

  // One-time legacy migration from pre-TR-02 hero.knowledge (no double-counting!)
  if (dev._tr02Migrated !== true && hero.knowledge && typeof hero.knowledge === 'object') {
    const lKeys = Object.keys(LEGACY_KNOWLEDGE_TO_LORE);
    for (let i = 0; i < lKeys.length; i++) {
      const lk = lKeys[i];
      const loreId = LEGACY_KNOWLEDGE_TO_LORE[lk];
      const rawVal = Number(hero.knowledge[lk] || 0);
      if (isFinite(rawVal) && rawVal > 0 && !dev.subjects[loreId]) {
        const def = HERO_DEVELOPMENT_SUBJECTS[loreId];
        const whole = Math.min(def.maxLevel, Math.floor(rawVal));
        const remFrac = whole < def.maxLevel ? (rawVal - whole) : 0;
        const thresh = getSubjectThresholdForNextLevel(loreId, whole);
        const msEarned = [];
        if (Array.isArray(def.milestones)) {
          for (let m = 0; m < def.milestones.length; m++) {
            if (def.milestones[m].level <= whole) msEarned.push(def.milestones[m].level);
          }
        }
        dev.subjects[loreId] = {
          level: whole,
          credit: Math.round((remFrac * thresh) * 10000) / 10000,
          cap: def.maxLevel,
          completedMilestones: msEarned,
          lastUpdatedSimMs: 0
        };
      }
    }
  }

  dev._tr02Migrated = true;
  syncHeroKnowledgeMirrorFromDevelopment(hero);
  return dev;
}

export function getHeroSubjectLevel(hero, subjectId) {
  if (!hero || !hero.development || !hero.development.subjects) return 0;
  const e = hero.development.subjects[subjectId];
  return (e && typeof e.level === 'number') ? e.level : 0;
}

export function getHeroSubjectSnapshot(hero, subjectId, campaignPhase) {
  const def = HERO_DEVELOPMENT_SUBJECTS[subjectId];
  if (!def) return null;
  const dev = normalizeHeroDevelopment(hero);
  const e = (dev && dev.subjects && dev.subjects[subjectId]) ? dev.subjects[subjectId] : { level: 0, credit: 0, completedMilestones: [] };
  const cap = getEffectiveSubjectCap(subjectId, campaignPhase);
  const level = Math.min(cap, e.level || 0);
  const nextThreshold = level >= cap ? 0 : getSubjectThresholdForNextLevel(subjectId, level);
  let nextMilestone = null;
  if (Array.isArray(def.milestones)) {
    for (let i = 0; i < def.milestones.length; i++) {
      if (def.milestones[i].level > level && def.milestones[i].level <= cap) {
        nextMilestone = def.milestones[i];
        break;
      }
    }
  }
  return {
    id: def.id,
    name: def.name,
    kind: def.kind,
    icon: def.icon,
    level: level,
    credit: level >= cap ? 0 : (e.credit || 0),
    nextThreshold: nextThreshold,
    cap: cap,
    hardCap: def.maxLevel,
    pctToNext: (level >= cap || nextThreshold <= 0) ? 100 : Math.min(99, Math.floor(((e.credit || 0) / nextThreshold) * 100)),
    completedMilestones: Array.isArray(e.completedMilestones) ? e.completedMilestones.slice() : [],
    nextMilestone: nextMilestone
  };
}

// Award fractional credit to a specific subject with finite cap & idempotent milestone resolution.
// Never overflows hidden credit beyond cap.
export function grantHeroSubjectCredit(hero, subjectId, creditDelta, options) {
  const opts = options || {};
  const def = HERO_DEVELOPMENT_SUBJECTS[subjectId];
  if (!hero || !def) return { ok: false, reason: 'invalid_subject' };
  const delta = Number(creditDelta);
  if (!isFinite(delta) || delta <= 0) return { ok: false, reason: 'invalid_credit' };

  const entry = ensureHeroSubjectEntry(hero, subjectId);
  const effectiveCap = getEffectiveSubjectCap(subjectId, opts.campaignPhase);
  entry.cap = effectiveCap;

  if (entry.level >= effectiveCap) {
    entry.credit = 0;
    syncHeroKnowledgeMirrorFromDevelopment(hero);
    return { ok: true, capped: true, leveledUp: false, levelsGained: 0, newLevel: entry.level, milestonesUnlocked: [] };
  }

  const prevLevel = entry.level;
  entry.credit = Math.round((entry.credit + delta) * 10000) / 10000;
  let levelsGained = 0;
  const milestonesUnlocked = [];

  while (entry.level < effectiveCap) {
    const need = getSubjectThresholdForNextLevel(subjectId, entry.level);
    if (entry.credit + 1e-9 < need) break;
    entry.credit = Math.max(0, Math.round((entry.credit - need) * 10000) / 10000);
    entry.level += 1;
    levelsGained += 1;
    if (Array.isArray(def.milestones)) {
      for (let m = 0; m < def.milestones.length; m++) {
        const ms = def.milestones[m];
        if (ms.level === entry.level && entry.completedMilestones.indexOf(ms.level) === -1) {
          entry.completedMilestones.push(ms.level);
          milestonesUnlocked.push(ms);
        }
      }
    }
  }

  if (entry.level >= effectiveCap) {
    entry.credit = 0; // Strictly no hidden overflow beyond cap!
  }
  entry.lastUpdatedSimMs = typeof opts.nowMs === 'number' ? opts.nowMs : entry.lastUpdatedSimMs;
  syncHeroKnowledgeMirrorFromDevelopment(hero);

  return {
    ok: true,
    subjectId: subjectId,
    subjectName: def.name,
    capped: entry.level >= effectiveCap,
    leveledUp: levelsGained > 0,
    prevLevel: prevLevel,
    newLevel: entry.level,
    levelsGained: levelsGained,
    credit: entry.credit,
    milestonesUnlocked: milestonesUnlocked
  };
}

export function setHeroSubjectLevel(hero, subjectId, targetLevel, options) {
  const opts = options || {};
  const def = HERO_DEVELOPMENT_SUBJECTS[subjectId];
  if (!hero || !def) return { ok: false, reason: 'invalid_subject' };
  const entry = ensureHeroSubjectEntry(hero, subjectId);
  const cap = getEffectiveSubjectCap(subjectId, opts.campaignPhase);
  const clamped = Math.max(0, Math.min(cap, Math.floor(Number(targetLevel) || 0)));
  entry.level = clamped;
  entry.credit = 0;
  entry.cap = cap;
  entry.completedMilestones = [];
  if (Array.isArray(def.milestones)) {
    for (let m = 0; m < def.milestones.length; m++) {
      if (def.milestones[m].level <= clamped) {
        entry.completedMilestones.push(def.milestones[m].level);
      }
    }
  }
  entry.lastUpdatedSimMs = typeof opts.nowMs === 'number' ? opts.nowMs : entry.lastUpdatedSimMs;
  syncHeroKnowledgeMirrorFromDevelopment(hero);
  return { ok: true, subjectId: subjectId, level: entry.level, cap: cap };
}

// =============================================================================
// 4. CONTEXTUAL & PERMANENT BENEFIT RESOLVER (ZERO DOUBLE-COUNTING)
// Shared identically by Strategy (refreshHeroDerivedStats) & Dungeon (recomputeHeroDerivedStats).
// Specialized weapon/armor expertise ONLY applies when matching equipment is actually worn!
// =============================================================================
export function isHeavyBladeWeapon(weapon) {
  if (!weapon || typeof weapon !== 'object') return false;
  if (isRangedWeaponItem(weapon)) return false;
  if (weapon.weaponFamily === 'heavy_blade' || weapon.weaponFamily === 'cleaver' || weapon.weaponFamily === 'greatsword') return true;
  if (weapon.weightClass === 'heavy' && (weapon.weaponFamily === 'sword' || weapon.weaponFamily === 'cleaver' || weapon.weaponFamily === 'axe')) return true;
  if (weapon.archetypeId === 'wep_cleaver' || weapon.profile === 'heavy_physical') return true;
  const nm = String(weapon.name || '').toLowerCase();
  return nm.indexOf('cleaver') !== -1 || nm.indexOf('greatsword') !== -1 || nm.indexOf('broadsword') !== -1;
}

export function isMeleeWeaponEquipped(weapon) {
  if (!weapon || typeof weapon !== 'object') return false;
  return !isRangedWeaponItem(weapon);
}

export function isArmorWorn(hero) {
  const eq = hero && hero.equipment ? hero.equipment : null;
  return Boolean(eq && (eq.armor || eq.helm || eq.boots));
}

export function computeHeroDevelopmentModifiers(hero, progression) {
  const out = {
    str: 0, dex: 0, int: 0, vit: 0, spi: 0,
    atk: 0, def: 0, crit: 0, dodge: 0,
    maxHp: 0, maxMp: 0, magicPower: 0,
    arcaneMagicPower: 0, divineMagicPower: 0,
    visionBonus: 0, ward: 0, thorns: 0, leech: 0,
    atkPct: 0, defPct: 0, critPct: 0,
    // Action-specific contextual modifiers read by abilityEngine / combat / actions
    arcaneMpDiscount: 0,
    divineMpDiscount: 0,
    prayerHealPct: 0,
    trapDetectBonus: 0,
    sources: []
  };
  if (!hero || typeof hero !== 'object') return out;
  const dev = normalizeHeroDevelopment(hero);
  const subjects = dev ? dev.subjects : {};
  const weapon = hero.equipment ? hero.equipment.weapon : null;
  const hasMelee = isMeleeWeaponEquipped(weapon);
  const hasHeavyBlade = isHeavyBladeWeapon(weapon);
  const hasRanged = isRangedWeaponItem(weapon);
  const hasArmor = isArmorWorn(hero);

  // 1. Collect milestone effects from canonical hero.development.subjects
  const sKeys = Object.keys(subjects);
  for (let i = 0; i < sKeys.length; i++) {
    const sid = sKeys[i];
    const def = HERO_DEVELOPMENT_SUBJECTS[sid];
    const entry = subjects[sid];
    if (!def || !entry || (entry.level || 0) <= 0) continue;
    // Lore subjects intentionally grant ZERO arbitrary combat stat boosts!
    if (def.kind === DEVELOPMENT_SUBJECT_KINDS.LORE) continue;

    // Small gradual per-level contextual improvement (1/2 point per level) + milestone jumps
    const lvl = entry.level;
    if (sid === 'disc_melee_arms' && hasMelee) {
      out.atk += Math.floor(lvl * 0.5);
    } else if (sid === 'disc_heavy_blades' && hasHeavyBlade) {
      out.atk += Math.floor(lvl * 0.5);
    } else if (sid === 'disc_archery' && hasRanged) {
      out.atk += Math.floor(lvl * 0.5);
    } else if (sid === 'disc_armor_conditioning' && hasArmor) {
      out.def += Math.floor(lvl * 0.5);
    } else if (sid === 'disc_arcane_spellcraft') {
      out.arcaneMagicPower += Math.floor(lvl * 0.5);
    } else if (sid === 'disc_divine_devotion') {
      out.divineMagicPower += Math.floor(lvl * 0.5);
    }

    if (Array.isArray(def.milestones)) {
      for (let m = 0; m < def.milestones.length; m++) {
        const ms = def.milestones[m];
        if (lvl < ms.level || !ms.effect) continue;
        const ef = ms.effect;
        if (ef.str) out.str += ef.str;
        if (ef.dex) out.dex += ef.dex;
        if (ef.int) out.int += ef.int;
        if (ef.vit) out.vit += ef.vit;
        if (ef.spi) out.spi += ef.spi;
        if (ef.maxHp) out.maxHp += ef.maxHp;
        if (ef.maxMp) out.maxMp += ef.maxMp;
        if (ef.dodge) out.dodge += ef.dodge;
        if (ef.ward) out.ward += ef.ward;
        if (ef.visionBonus) out.visionBonus += ef.visionBonus;
        if (ef.trapDetectBonus) out.trapDetectBonus += ef.trapDetectBonus;
        if (ef.arcaneMpDiscount) out.arcaneMpDiscount += ef.arcaneMpDiscount;
        if (ef.divineMpDiscount) out.divineMpDiscount += ef.divineMpDiscount;
        if (ef.prayerHealPct) out.prayerHealPct += ef.prayerHealPct;
        // Contextual weapon/armor/school checks
        if (ef.meleeAtk && hasMelee) out.atk += ef.meleeAtk;
        if (ef.meleeCrit && hasMelee) out.crit += ef.meleeCrit;
        if (ef.heavyBladeAtk && hasHeavyBlade) out.atk += ef.heavyBladeAtk;
        if (ef.heavyBladeCrit && hasHeavyBlade) out.crit += ef.heavyBladeCrit;
        if (ef.rangedAtk && hasRanged) out.atk += ef.rangedAtk;
        if (ef.rangedCrit && hasRanged) out.crit += ef.rangedCrit;
        if (ef.armoredDef && hasArmor) out.def += ef.armoredDef;
        if (ef.arcaneMagic) out.arcaneMagicPower += ef.arcaneMagic;
        if (ef.divineMagic) out.divineMagicPower += ef.divineMagic;
        out.sources.push({ subjectId: sid, level: ms.level, label: ms.label });
      }
    }
  }

  // 2. Wire supported personal warrior research modifiers (no display-only dead nodes!)
  if (progression && progression.researchProgress) {
    const rKeys = Object.keys(progression.researchProgress);
    for (let i = 0; i < rKeys.length; i++) {
      const rp = progression.researchProgress[rKeys[i]];
      if (!rp || (rp.currentLevel || 0) <= 0) continue;
      const rid = rp.researchItemId;
      const rl = rp.currentLevel;
      if (rid === 'WAR_BLADE_BALANCE_001' && hasMelee) {
        out.crit += (rl >= 3 ? 13 : (rl === 2 ? 8 : 4));
      } else if (rid === 'WAR_FLANKING_001') {
        out.atkPct += rl * 0.05;
      } else if (rid === 'WAR_MASTER_001') {
        out.atkPct += 0.08;
      } else if (rid === 'WAR_WARLORD_APEX_001') {
        out.atkPct += 0.15;
      }
    }
  }

  return out;
}

// =============================================================================
// 5. QUALIFICATION STATE MACHINE HELPERS (Idempotent Permanent Unlock)
// =============================================================================
export function ensureQualificationRecord(hero, courseDef, simNowMs) {
  if (!hero || !courseDef) return null;
  normalizeHeroDevelopment(hero);
  const cid = courseDef.trainingDefinitionId || courseDef.id;
  if (!hero.development.qualifications[cid]) {
    const q = courseDef.qualification || null;
    hero.development.qualifications[cid] = {
      courseId: cid,
      courseName: courseDef.name || cid,
      guildId: courseDef.guildId || courseDef.originFacilityId || null,
      courseCompleted: false,
      qualified: false,
      objectiveType: q ? q.type : null,
      objectiveLabel: q ? q.label : null,
      mode: q ? q.mode : null,
      abilityId: courseDef.abilityId || courseDef.abilityGrant || (q ? q.abilityId : null),
      activityKey: q ? (q.activityKey || null) : null,
      progress: 0,
      target: q ? Math.max(1, q.target || 1) : 0,
      rewardGranted: false,
      completedAtSimMs: null
    };
  }
  const rec = hero.development.qualifications[cid];
  if (typeof simNowMs === 'number') {
    rec.courseCompleted = true;
    if (!rec.courseCompletedAtSimMs) rec.courseCompletedAtSimMs = simNowMs;
  }
  return rec;
}

export function recordQualificationProgress(hero, courseId, delta, simNowMs) {
  if (!hero || !courseId) return { ok: false, reason: 'invalid_params' };
  normalizeHeroDevelopment(hero);
  const rec = hero.development.qualifications[courseId];
  if (!rec || !rec.courseCompleted) return { ok: false, reason: 'course_not_completed' };
  if (rec.qualified) return { ok: true, alreadyQualified: true, record: rec };
  const inc = Math.max(0, Math.floor(Number(delta || 0)));
  if (inc > 0) {
    rec.progress = Math.min(rec.target || 1, (rec.progress || 0) + inc);
    if (typeof simNowMs === 'number') rec.lastProgressAtSimMs = simNowMs;
  }
  return {
    ok: true,
    progress: rec.progress,
    target: rec.target,
    readyToQualify: rec.progress >= (rec.target || 1),
    record: rec
  };
}

export function completeQualification(hero, courseId, simNowMs) {
  if (!hero || !courseId) return { ok: false, reason: 'invalid_params' };
  normalizeHeroDevelopment(hero);
  const rec = hero.development.qualifications[courseId];
  if (!rec || !rec.courseCompleted) return { ok: false, reason: 'course_not_completed' };
  if (rec.qualified) {
    return { ok: true, newlyQualified: false, record: rec };
  }
  if ((rec.progress || 0) < (rec.target || 1)) {
    return { ok: false, reason: 'objective_incomplete', progress: rec.progress, target: rec.target };
  }
  rec.qualified = true;
  rec.rewardGranted = true;
  rec.completedAtSimMs = typeof simNowMs === 'number' ? simNowMs : 0;
  return { ok: true, newlyQualified: true, record: rec };
}

export function getHeroCampaignPhase(world) {
  if (!world) return 'city_founded';
  if (world.campaignPhaseOverride && PHASE_CAP_LIMITS[world.campaignPhaseOverride]) {
    return world.campaignPhaseOverride;
  }
  const prog = world.progression;
  if (prog && prog.configOverrides && prog.configOverrides.campaign_phase_override && PHASE_CAP_LIMITS[prog.configOverrides.campaign_phase_override]) {
    return prog.configOverrides.campaign_phase_override;
  }
  const cityCount = world.cities ? Object.keys(world.cities).length : 0;
  if (cityCount === 0) return 'settler_pioneer';
  const maxHeroLvl = Array.isArray(world.heroes)
    ? world.heroes.reduce(function(m, h) { return Math.max(m, (h && h.level) || 1); }, 1)
    : 1;
  if (maxHeroLvl >= 8) return 'endgame';
  if (maxHeroLvl >= 4 || (world.stats && (world.stats.dungeonsEntered || 0) >= 2)) return 'frontier_expansion';
  return 'city_founded';
}

export function isHeroQualifiedForCourse(hero, courseId) {
  if (!hero || !hero.development || !hero.development.qualifications) return false;
  const rec = hero.development.qualifications[courseId];
  return Boolean(rec && rec.qualified === true);
}

export function getHeroPendingQualifications(hero) {
  if (!hero || !hero.development || !hero.development.qualifications) return [];
  const qMap = hero.development.qualifications;
  const keys = Object.keys(qMap);
  const list = [];
  for (let i = 0; i < keys.length; i++) {
    const rec = qMap[keys[i]];
    if (rec && rec.courseCompleted && !rec.qualified) {
      list.push(rec);
    }
  }
  return list;
}

// =============================================================================
// 6. FUNCTIONAL LORE IDENTIFICATION & PROGRESSIVE DISCLOSURE
// Separates broad Lore level from independent factual discoveries!
// =============================================================================
export function evaluateEquipmentLoreIdentification(hero, item) {
  if (!item || typeof item !== 'object') return null;
  const isWeapon = item.slot === 'weapon';
  const isArmorSlot = item.slot === 'armor' || item.slot === 'helm' || item.slot === 'boots';
  const loreId = isWeapon ? 'lore_weapon' : (isArmorSlot ? 'lore_armor' : 'lore_object');
  const subjectLvl = getHeroSubjectLevel(hero, loreId);
  const objLvl = getHeroSubjectLevel(hero, 'lore_object');
  const dev = hero && hero.development ? hero.development : null;
  const factKey = item.uid || item.archetypeId || item.name;
  const factDisc = Boolean(dev && dev.factualDiscoveries && dev.factualDiscoveries.items && dev.factualDiscoveries.items[factKey]);
  const appraised = Boolean(item.appraised || factDisc);

  const disclosures = [];
  if (isWeapon) {
    if (subjectLvl >= 1 || appraised) {
      const fam = item.weaponFamily || (isRangedWeaponItem(item) ? 'bow' : 'blade');
      const hand = item.handedness || 'one_handed';
      disclosures.push('Family: ' + fam + ' (' + hand.replace('_', '-') + ')');
    } else {
      disclosures.push('Weapon Family: Unknown (Weapon Lore Lv 1 or Appraise)');
    }
    if (subjectLvl >= 4 || appraised) {
      disclosures.push('Weight/Profile: ' + (item.weightClass || 'medium') + ' / ' + (item.profile || 'standard'));
    }
    if (subjectLvl >= 8 || appraised) {
      disclosures.push('Craftsmanship: ' + (item.maxSockets || 0) + ' socket(s), Temper +' + (item.temperRank || 0));
    }
  } else if (isArmorSlot) {
    if (subjectLvl >= 1 || appraised) {
      disclosures.push('Armor Class: ' + (item.armorClass || item.weightClass || 'medium'));
    } else {
      disclosures.push('Armor Class: Unknown (Armor Lore Lv 1 or Appraise)');
    }
    if (subjectLvl >= 4 || appraised) {
      disclosures.push('Construction: ' + (item.profile || 'standard') + (item.ward ? (' • Ward +' + item.ward) : ''));
    }
    if (subjectLvl >= 8 || appraised) {
      disclosures.push('Sockets/Temper: ' + (item.maxSockets || 0) + ' socket(s), Temper +' + (item.temperRank || 0));
    }
  } else {
    if (objLvl >= 1 || appraised) {
      disclosures.push('Est. Value: ' + (item.value || 0) + 'g • Rarity: ' + String(item.rarity || 'common').toUpperCase());
    } else {
      disclosures.push('Relic Details: Unidentified (Object Lore Lv 1 or Appraise)');
    }
  }

  return {
    loreSubjectId: loreId,
    loreLevel: subjectLvl,
    objectLoreLevel: objLvl,
    appraised: appraised,
    appraisalNotes: item.appraisalNotes || null,
    disclosures: disclosures
  };
}

export function evaluateEnhancedMonsterLore(hero, monster) {
  if (!monster || typeof monster !== 'object') return null;
  const monsterLoreLvl = getHeroSubjectLevel(hero, 'lore_monster');
  const dev = hero && hero.development ? hero.development : null;
  const mId = monster.id || monster.archetypeId || null;
  const factRec = (mId && dev && dev.factualDiscoveries && dev.factualDiscoveries.monsters)
    ? dev.factualDiscoveries.monsters[mId]
    : null;
  const def = getMonsterDefinition(monster);
  const ab = getMonsterAbilityDefinition(monster);
  const traits = Array.isArray(monster.traits) ? monster.traits : (def && Array.isArray(def.traits) ? def.traits : []);
  const family = monster.family || (def && def.family) || null;
  const magicDef = typeof monster.magicDef === 'number' ? monster.magicDef : (def && typeof def.magicDefBase === 'number' ? def.magicDefBase : 0);
  const kites = Boolean((def && def.behavior === 'kiteWhenAdjacent') || monster.behavior === 'kiteWhenAdjacent');

  const showRoleFamily = monsterLoreLvl >= 1 || Boolean(factRec && factRec.seen);
  const showTraitsAndMDef = monsterLoreLvl >= 3 || Boolean(factRec && factRec.traitsRevealed);
  const showTacticalCounter = monsterLoreLvl >= 6 || Boolean(factRec && factRec.weaknessRevealed);

  const lines = [];
  if (showRoleFamily && family) lines.push('Family: ' + family.replace(/_/g, ' '));
  if (showTraitsAndMDef) {
    if (traits.length > 0) lines.push('Traits: ' + traits.join(', '));
    if (magicDef > 0) lines.push('Magic DEF: ' + magicDef);
    if (ab) lines.push('Special: ' + ab.name);
  }
  if (showTacticalCounter) {
    if (traits.indexOf('undead') !== -1 || traits.indexOf('corrupted') !== -1) {
      lines.push('Weakness: Sacred/Divine attacks deal +35% damage');
    } else if (kites) {
      lines.push('Habit: Kites away when cornered in melee');
    }
  }

  const tier = showTacticalCounter ? 3 : (showTraitsAndMDef ? 2 : (showRoleFamily ? 1 : 0));

  return {
    tier: tier,
    monsterLoreLevel: monsterLoreLvl,
    showRoleFamily: showRoleFamily,
    showTraitsAndMDef: showTraitsAndMDef,
    showTacticalCounter: showTacticalCounter,
    traits: showTraitsAndMDef ? traits.slice() : [],
    magicDef: showTraitsAndMDef ? magicDef : null,
    family: showRoleFamily ? family : null,
    kiteWhenAdjacent: showTacticalCounter ? kites : false,
    factualDiscovered: Boolean(factRec),
    disclosures: lines,
    summary: lines.join(' • ')
  };
}
