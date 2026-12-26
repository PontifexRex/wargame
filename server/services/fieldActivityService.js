// Authoritative Durable Hero Field Activity & Qualification Service (AT-F04.6A)
// Guarantees exact-once processing of eligible Overworld/Dungeon field events per hero
// beyond the 128-entry in-memory ring buffer via PostgreSQL hero_field_activity_receipts.
// Preserves prior subject credit/discoveries and never retroactively grants unproven qualifications.

import { STREAM_TOPICS } from '../../src/wargame/constants.js';
import { processHeroFieldActivity } from '../../src/progression/fieldExperienceService.js';
import { getAllTrainingDefinitions } from '../../src/progression/researchCatalog.js';
import { grantAbilityAccess, normalizeActorAbilityState } from '../../src/core/abilityEngine.js';
import { normalizeHeroDevelopment, grantHeroSubjectCredit } from '../../src/progression/heroDevelopment.js';
import { refreshHeroDerivedStats } from '../../src/wargame/engine/state.js';

/**
 * Records a durable field activity event for a hero inside an active transaction.
 * - Uses INSERT ... ON CONFLICT DO NOTHING on hero_field_activity_receipts(campaign_id, hero_id, source_key)
 *   so repeated replays, restarts, or >128 event wraparounds NEVER double-credit or double-qualify.
 * - When a hero has already completed a formal assigned-activity course (e.g. course_reconnaissance)
 *   and is not yet qualified, advances and completes the qualification once, granting abilityGrants.learned
 *   and returning domain events to emit.
 */
export async function recordDurableHeroFieldActivityInTx(client, {
  campaignId,
  hero,
  sourceKey,
  simTimeMs = 0,
  campaignPhase = 'city_founded',
  fieldSpec = {}
}) {
  if (!client || !campaignId || !hero || !hero.id || !sourceKey || !fieldSpec || !fieldSpec.actionType) {
    return { ok: false, duplicate: false, mutated: false, events: [], result: null };
  }

  const nowMs = Math.floor(Number(simTimeMs || 0));
  const insRes = await client.query(
    `INSERT INTO hero_field_activity_receipts (campaign_id, hero_id, source_key, activity_type, sim_time_ms)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (campaign_id, hero_id, source_key) DO NOTHING`,
    [campaignId, String(hero.id), String(sourceKey), String(fieldSpec.actionType), nowMs]
  );

  if (insRes.rowCount === 0) {
    return { ok: true, duplicate: true, mutated: false, events: [], result: null };
  }

  normalizeHeroDevelopment(hero);
  normalizeActorAbilityState(hero);

  const fRes = processHeroFieldActivity(hero, Object.assign({
    idempotencyKey: String(sourceKey),
    simNowMs: nowMs,
    requiresDifficulty: false,
    targetDifficulty: Math.max(1, Number(hero.level || 1))
  }, fieldSpec), {
    campaignPhase,
    simNowMs: nowMs,
    autoCompleteQualification: true
  });

  const events = [];
  if (fRes && fRes.ok && Array.isArray(fRes.qualificationUpdates)) {
    const catalog = getAllTrainingDefinitions();
    for (let i = 0; i < fRes.qualificationUpdates.length; i++) {
      const qu = fRes.qualificationUpdates[i];
      if (!qu || !qu.newlyQualified || !qu.courseId) continue;
      const courseDef = catalog[qu.courseId] || null;
      hero.development.completedCourses[qu.courseId] = {
        completedAt: nowMs,
        qualifiedAt: nowMs
      };
      const abilityId = (courseDef && (courseDef.abilityGrant || courseDef.abilityId)) || qu.abilityId || null;
      if (abilityId) {
        grantAbilityAccess(hero, abilityId, 'learned');
        events.push({
          topic: STREAM_TOPICS.ABILITY_LEARNED,
          simTimeMs: nowMs,
          payload: {
            heroId: hero.id,
            heroName: hero.name,
            abilityId,
            courseId: qu.courseId,
            courseName: (courseDef && courseDef.name) || qu.courseName || qu.courseId
          }
        });
      }
      if (courseDef && courseDef.subjectGrant && courseDef.subjectGrant.subjectId) {
        grantHeroSubjectCredit(hero, courseDef.subjectGrant.subjectId, courseDef.subjectGrant.credit || 100, {
          campaignPhase,
          nowMs,
          source: 'assigned_qualification:' + qu.courseId
        });
      }
      events.push({
        topic: STREAM_TOPICS.PRACTICE_QUALIFICATION_PASSED,
        simTimeMs: nowMs,
        payload: {
          heroId: hero.id,
          heroName: hero.name,
          courseId: qu.courseId,
          courseName: (courseDef && courseDef.name) || qu.courseName || qu.courseId,
          abilityId,
          mode: 'assigned_activity'
        }
      });
      refreshHeroDerivedStats(hero, null);
    }
  }

  return {
    ok: Boolean(fRes && fRes.ok),
    duplicate: false,
    mutated: Boolean(fRes && fRes.ok && !fRes.duplicate),
    events,
    result: fRes
  };
}
