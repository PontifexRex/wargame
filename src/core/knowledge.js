// Categorized Hero Knowledge Foundation & Monster Knowledge Reveal (HR-13 / MS-01)
// Knowledge is a developable capability family, NOT a sixth foundational attribute.
// INT supports reasoning/checks without substituting for topic expertise.

import { getMonsterDefinition, getMonsterAbilityDefinition } from '../data/monsters.js';
import {
  HERO_DEVELOPMENT_SUBJECTS,
  LEGACY_KNOWLEDGE_TO_LORE,
  normalizeHeroDevelopment,
  ensureHeroSubjectEntry,
  getSubjectThresholdForNextLevel,
  syncHeroKnowledgeMirrorFromDevelopment,
  evaluateEnhancedMonsterLore
} from '../progression/heroDevelopment.js';

export const KNOWLEDGE_CATEGORIES = [
  'monster_knowledge',
  'object_item_knowledge',
  'flora_knowledge',
  'fauna_knowledge'
];

export function createDefaultHeroKnowledge() {
  return {
    monster_knowledge: 0,
    object_item_knowledge: 0,
    flora_knowledge: 0,
    fauna_knowledge: 0
  };
}

// Idempotent, non-destructive normalizer preserving fractional/numeric ranks
export function normalizeHeroKnowledge(rawKnowledge) {
  const out = createDefaultHeroKnowledge();
  if (!rawKnowledge || typeof rawKnowledge !== 'object' || Array.isArray(rawKnowledge)) {
    return out;
  }
  const existingKeys = Object.keys(rawKnowledge);
  for (let i = 0; i < existingKeys.length; i++) {
    const k = existingKeys[i];
    const v = rawKnowledge[k];
    if (typeof v === 'number' && isFinite(v) && v >= 0) {
      out[k] = v;
    }
  }
  return out;
}

export function grantHeroKnowledge(hero, categoryKey, delta) {
  if (!hero || typeof hero !== 'object' || !categoryKey) return 0;
  const amount = Number(delta);
  if (!isFinite(amount) || amount <= 0) return 0;

  // Single-source-of-truth routing (TR-02): map the 4 legacy categories into hero.development.subjects
  // so there are ZERO duplicate mutable counters; hero.knowledge is synchronized as a read mirror.
  const mappedLoreId = LEGACY_KNOWLEDGE_TO_LORE[categoryKey] || null;
  if (mappedLoreId) {
    normalizeHeroDevelopment(hero);
    const subj = ensureHeroSubjectEntry(hero, mappedLoreId);
    const def = HERO_DEVELOPMENT_SUBJECTS[mappedLoreId];
    if (subj && def) {
      const curThresh = getSubjectThresholdForNextLevel(mappedLoreId, subj.level || 0);
      const curRank = (subj.level || 0) + (curThresh > 0 ? ((subj.credit || 0) / curThresh) : 0);
      const maxLvl = def.maxLevel || 20;
      const nextRank = Math.min(maxLvl, Math.round((curRank + amount) * 1000) / 1000);
      const nextLvl = Math.floor(nextRank);
      const nextFrac = Math.max(0, nextRank - nextLvl);
      subj.level = nextLvl;
      if (nextLvl >= maxLvl) {
        subj.credit = 0;
      } else {
        const nextThresh = getSubjectThresholdForNextLevel(mappedLoreId, nextLvl);
        subj.credit = Math.round(nextFrac * nextThresh * 10000) / 10000;
      }
      syncHeroKnowledgeMirrorFromDevelopment(hero);
    }
    return (hero.knowledge && typeof hero.knowledge[categoryKey] === 'number') ? hero.knowledge[categoryKey] : 0;
  }

  hero.knowledge = normalizeHeroKnowledge(hero.knowledge);
  const prev = typeof hero.knowledge[categoryKey] === 'number' ? hero.knowledge[categoryKey] : 0;
  hero.knowledge[categoryKey] = Math.round((prev + amount) * 1000) / 1000;
  return hero.knowledge[categoryKey];
}

// Practical Monster Knowledge gameplay use: enemy inspection / reveal tiers.
// Combines topic rank (monster_knowledge) with modest INT reasoning support
// (INT assists checks, capped so raw INT alone does not replace Monster Knowledge).
export function evaluateMonsterKnowledgeReveal(hero, monster) {
  if (!monster || typeof monster !== 'object') {
    return { tier: 0, effectiveScore: 0, summary: '' };
  }
  const knowledge = normalizeHeroKnowledge(hero && hero.knowledge);
  const topicRank = knowledge.monster_knowledge || 0;
  const heroInt = (hero && typeof hero.computedInt === 'number')
    ? hero.computedInt
    : ((hero && hero.stats && typeof hero.stats.int === 'number') ? hero.stats.int : 10);

  // INT provides modest reasoning support (up to +2), while topic expertise drives deeper tiers
  const intSupport = Math.min(2, Math.floor(Math.max(0, heroInt - 8) / 5));
  const effectiveScore = topicRank + intSupport;

  // Tier 0: baseline observation (score < 2)
  // Tier 1 (score >= 2): reveals archetype / threat classification
  // Tier 2 (score >= 4): reveals trait / on-hit / elite affix insight
  // Tier 3 (score >= 6): reveals tactical counter / weakness note
  let tier = 0;
  if (effectiveScore >= 6 && topicRank >= 4) tier = 3;
  else if (effectiveScore >= 4 && topicRank >= 2) tier = 2;
  else if (effectiveScore >= 2 && topicRank >= 0.5) tier = 1;

  const isBoss = Boolean(monster.isBoss || (typeof monster.id === 'string' && monster.id.indexOf('boss_') === 0));
  const isElite = Boolean(monster.affix && monster.affix.name);
  const def = getMonsterDefinition(monster);
  const ability = getMonsterAbilityDefinition(monster);
  const isRanged = Boolean(
    monster.isRanged !== undefined ? monster.isRanged
      : (monster.ranged !== undefined ? monster.ranged : (def && def.isRanged))
  );
  const attackRange = monster.range || (def && def.range) || (isRanged ? 3 : 1);
  const role = monster.role || (def && def.role) || null;
  const roleNames = {
    bruiser: 'Melee Bruiser',
    skirmisher: isRanged ? 'Ranged Skirmisher' : 'Skirmisher',
    tank: 'Armored Tank',
    caster: isRanged ? 'Ranged Caster' : 'Caster',
    boss: 'Boss Guardian'
  };
  const baseClassLabel = (role && roleNames[role])
    ? roleNames[role]
    : (isRanged ? 'Ranged Attacker' : 'Melee Hostile');
  const threatLabel = isBoss
    ? 'Boss Guardian'
    : (isElite ? ('Elite ' + baseClassLabel + ' (' + monster.affix.name + ')') : baseClassLabel);

  let traitNote = null;
  if (tier >= 2) {
    const traits = [];
    if (monster.affix && monster.affix.desc) {
      traits.push(monster.affix.name + ': ' + monster.affix.desc);
    }
    if (ability) {
      traits.push('Ability: ' + ability.name + ' — ' + ability.desc);
    } else if (monster.onHitStatus) {
      traits.push('Inflicts ' + monster.onHitStatus + ' on hit');
    } else if (isRanged) {
      traits.push('Ranged attacker (' + attackRange + ' tiles, 85% ATK)');
    } else {
      traits.push('Melee attacker (DEF ' + (monster.def || 0) + ')');
    }
    traitNote = traits.join(' • ');
  }

  let tacticalTip = null;
  if (tier >= 3) {
    if (ability && ability.kind === 'telegraphed_area') {
      tacticalTip = ability.pattern === 'line_4'
        ? 'Counter: sidestep perpendicular to the beam or stun during windup.'
        : 'Counter: step outside the warned impact zone or stun during windup.';
    } else if (ability && ability.kind === 'defensive') {
      tacticalTip = 'Counter: when Guarding, use magic/piercing skills or wait out the 2-turn stance.';
    } else if (monster.affix && monster.affix.id === 'reflective') {
      tacticalTip = 'Weakness: burst or heal through 25% thorns reflection.';
    } else if ((monster.def || 0) >= 8) {
      tacticalTip = 'Weakness: armored — high-DEF target favors magic, crits, or DEF pierce.';
    } else if (isRanged) {
      tacticalTip = 'Counter: close distance or break line-of-sight behind walls.';
    } else {
      tacticalTip = 'Tactical: watch HP threshold (' + (monster.hp || 0) + '/' + (monster.maxHp || 0) + ') and stun/control windows.';
    }
  }

  const parts = [];
  if (tier >= 1) parts.push('Lore T' + tier + ': ' + threatLabel);
  if (traitNote) parts.push(traitNote);
  if (tacticalTip) parts.push(tacticalTip);

  // Enrich with structured Monster Lore fields (traits, magicDef, family, kiteWhenAdjacent)
  const enhanced = evaluateEnhancedMonsterLore(hero, monster);
  if (enhanced && enhanced.tier >= 2 && enhanced.disclosures && enhanced.disclosures.length > 0) {
    const extraBits = [];
    if (enhanced.traits && enhanced.traits.length > 0) extraBits.push('Traits: ' + enhanced.traits.join(', '));
    if (typeof enhanced.magicDef === 'number') extraBits.push('MDEF ' + enhanced.magicDef);
    if (enhanced.kiteWhenAdjacent) extraBits.push('Kites if cornered');
    if (extraBits.length > 0) parts.push(extraBits.join(' • '));
  }

  return {
    tier: Math.max(tier, enhanced ? enhanced.tier : 0),
    topicRank: topicRank,
    intSupport: intSupport,
    effectiveScore: effectiveScore,
    threatLabel: tier >= 1 ? threatLabel : null,
    traitNote: traitNote,
    tacticalTip: tacticalTip,
    family: enhanced ? enhanced.family : null,
    traits: enhanced ? enhanced.traits : null,
    magicDef: enhanced ? enhanced.magicDef : null,
    kiteWhenAdjacent: enhanced ? enhanced.kiteWhenAdjacent : false,
    factualDiscovered: enhanced ? enhanced.factualDiscovered : false,
    summary: parts.join(' • ')
  };
}
