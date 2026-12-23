// Bounded Local-Development Authoritative Dev Tools Service (AT-F04.2D / D-02)
// Strictly behind independent Admin Auth (admin.dev.tools), fail-closed outside local loopback dev/test,
// preserving campaign -> player -> city lock ordering, idempotency receipts, and append-only admin_audit_log.

import crypto from 'node:crypto';
import { isLocalDevelopmentEnvironment } from '../auth/credentialPolicy.js';
import { writeAuditRecord } from '../auth/adminAuth.js';
import { CITY_BUILDINGS_CATALOG } from '../../src/wargame/data/buildings.js';
import { TROOP_CATALOG } from '../../src/wargame/data/troops.js';
import { createDefaultProgressionState } from '../../src/progression/progressionState.js';
import { OWNER_TYPES, DEFAULT_CURRENCY_DEFINITIONS, recordCurrencyTransaction, getCurrencyBalance } from '../../src/progression/currencyService.js';
import { DEFAULT_ACCELERATOR_STARTING_PACKAGE, makeAcceleratorItemKey } from '../../src/wargame/data/accelerators.js';
import { UNIT_ARCHETYPES } from '../../src/wargame/data/terrain.js';
import { SETTLER_STRATEGIC_SPEED_MULT } from '../../src/wargame/constants.js';
import { isInOverworldBounds, getHexesInRange, getHexDistance } from '../../src/wargame/engine/hexSpatial.js';
import { isOverworldTilePassable } from '../../src/wargame/engine/pathfinding.js';
import {
  ensureCampaignWorldInitialized,
  ensurePlayerWorldInitialized,
  refreshPlayerVisibilityInTx,
  countExploredHexesInBitmap,
  resolveCityVisionRadius,
  sanitizeArmyObjectiveForClient
} from './worldService.js';
import {
  SETTLER_RECRUIT_JOB_TYPE,
  CITY_ESTABLISHMENT_JOB_TYPE,
  buildPlayerExpansionSummaryFromRows
} from './expansionService.js';

const ALLOWED_RESOURCES = new Set(['food', 'water', 'wood', 'stone', 'ore', 'gold', 'ingots']);
const MAX_RESOURCE_VALUE = 100000;
const MAX_RP_VALUE = 10000;
const MAX_TROOP_GRANT = 50;
const ALLOWED_SCENARIOS = new Set([
  'remote_acc_ready',
  'remote_research_ready',
  'remote_smeltery_ready',
  'remote_military_ready',
  'remote_expansion_ready'
]);

function _hashPayload(obj) {
  return crypto.createHash('sha256').update(JSON.stringify(obj || {})).digest('hex');
}

function _checkDevEnv(config) {
  if ((config && config.nodeEnv === 'production') || !isLocalDevelopmentEnvironment(config, process.env)) {
    return {
      httpStatus: 403,
      body: {
        ok: false,
        code: 'ENVIRONMENT_FORBIDDEN',
        reason: 'Developer tooling endpoints are restricted to local loopback development/test environments.'
      }
    };
  }
  return null;
}

async function _runAuditedDevTx({ pool, config, admin, correlationId, idempotencyKey, action, targetType, targetId, payloadForHash, fn }) {
  const envErr = _checkDevEnv(config);
  if (envErr) return envErr;

  const idemKey = String(idempotencyKey || '').trim();
  if (!idemKey || idemKey.length > 128) {
    return {
      httpStatus: 400,
      body: { ok: false, code: 'IDEMPOTENCY_KEY_REQUIRED', reason: 'X-Idempotency-Key header is required.' }
    };
  }
  const reqHash = _hashPayload(payloadForHash);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Reconcile AT-F04.3A Finding #2: serialize concurrent identical admin idempotency-key replays
    await client.query(
      'SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',
      [String(admin.accountId || ''), idemKey]
    );
    const recRes = await client.query(
      `SELECT operation, payload_sha256, http_status, response_json
         FROM admin_idempotency_receipts
        WHERE actor_account_id = $1 AND idempotency_key = $2
        FOR UPDATE`,
      [admin.accountId, idemKey]
    );
    if (recRes.rowCount > 0) {
      const existing = recRes.rows[0];
      await client.query('COMMIT');
      if (existing.operation !== action || existing.payload_sha256 !== reqHash) {
        return {
          httpStatus: 409,
          body: { ok: false, code: 'IDEMPOTENCY_CONFLICT', reason: 'Idempotency key already used with different operation or payload.' }
        };
      }
      return { httpStatus: Number(existing.http_status || 200), body: Object.assign({}, existing.response_json, { idempotentReplay: true }) };
    }

    const result = await fn(client);
    if (result.httpStatus >= 400) {
      await client.query('ROLLBACK');
      return result;
    }

    await client.query(
      `INSERT INTO admin_idempotency_receipts (actor_account_id, operation, idempotency_key, payload_sha256, http_status, response_json)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [admin.accountId, action, idemKey, reqHash, result.httpStatus, JSON.stringify(result.body)]
    );

    const safeReason = String(payloadForHash.reason || 'Developer playtest setup').slice(0, 240);
    await writeAuditRecord(client, {
      actorAccountId: admin.accountId,
      actorEmail: admin.email || admin.username || 'admin',
      operation: action,
      targetType: targetType,
      targetId: targetId,
      outcome: 'succeeded',
      correlationId: correlationId,
      summary: Object.assign({ reason: safeReason }, result.auditSummary || {})
    });

    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_e) {}
    throw err;
  } finally {
    client.release();
  }
}

async function _lockCampaignPlayerCity(client, campaignId, playerId, cityId, requireCity = false) {
  // Match canonical gameplay/scheduler lock order: campaign_players FOR UPDATE -> campaigns FOR SHARE -> cities FOR UPDATE
  const playerRes = await client.query(
    'SELECT * FROM campaign_players WHERE campaign_id = $1 AND player_id = $2 FOR UPDATE',
    [campaignId, playerId]
  );
  if (playerRes.rowCount === 0) {
    return { err: { httpStatus: 404, body: { ok: false, code: 'PLAYER_NOT_FOUND', reason: 'Player membership not found in campaign.' } } };
  }
  const campRes = await client.query('SELECT * FROM campaigns WHERE campaign_id = $1 FOR SHARE', [campaignId]);
  if (campRes.rowCount === 0) {
    return { err: { httpStatus: 404, body: { ok: false, code: 'CAMPAIGN_NOT_FOUND', reason: 'Campaign not found.' } } };
  }
  let cityRow = null;
  if (requireCity && !String(cityId || '').trim()) {
    return { err: { httpStatus: 400, body: { ok: false, code: 'INVALID_PAYLOAD', reason: 'cityId is required.' } } };
  }
  if (cityId) {
    const cityRes = await client.query(
      'SELECT * FROM cities WHERE campaign_id = $1 AND city_id = $2 AND owner_player_id = $3 FOR UPDATE',
      [campaignId, cityId, playerId]
    );
    if (cityRes.rowCount === 0) {
      return { err: { httpStatus: 404, body: { ok: false, code: 'CITY_NOT_FOUND', reason: 'Owned city not found for player in campaign.' } } };
    }
    cityRow = cityRes.rows[0];
  }
  return { campaignRow: campRes.rows[0], playerRow: playerRes.rows[0], cityRow };
}

export async function devAdjustCityResources({ pool, config, admin, correlationId, idempotencyKey, campaignId, playerId, cityId, mode, resources, reason }) {
  if (mode !== undefined && mode !== 'add' && mode !== 'set') {
    return { httpStatus: 400, body: { ok: false, code: 'INVALID_PAYLOAD', reason: 'mode must be "add" or "set".' } };
  }
  const m = mode === 'set' ? 'set' : 'add';
  if (!resources || typeof resources !== 'object' || Array.isArray(resources)) {
    return { httpStatus: 400, body: { ok: false, code: 'INVALID_PAYLOAD', reason: 'resources object is required.' } };
  }
  const entries = Object.entries(resources);
  if (entries.length === 0 || entries.length > 7) {
    return { httpStatus: 400, body: { ok: false, code: 'INVALID_PAYLOAD', reason: 'Provide 1..7 valid resource adjustments.' } };
  }
  for (const [k, v] of entries) {
    if (!ALLOWED_RESOURCES.has(k)) {
      return { httpStatus: 400, body: { ok: false, code: 'INVALID_RESOURCE', reason: `Unknown resource "${k}".` } };
    }
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > MAX_RESOURCE_VALUE) {
      return { httpStatus: 400, body: { ok: false, code: 'INVALID_RANGE', reason: `Resource "${k}" value must be within 0..${MAX_RESOURCE_VALUE}.` } };
    }
  }

  return _runAuditedDevTx({
    pool, config, admin, correlationId, idempotencyKey,
    action: 'admin.dev.resources',
    targetType: 'city',
    targetId: `${campaignId}:${cityId}`,
    payloadForHash: { campaignId, playerId, cityId, mode: m, resources, reason },
    fn: async (client) => {
      const locked = await _lockCampaignPlayerCity(client, campaignId, playerId, cityId, true);
      if (locked.err) return locked.err;
      const before = Object.assign({}, locked.cityRow.stockpile || {});
      const after = Object.assign({}, before);
      for (const [k, v] of entries) {
        const amt = Math.floor(Number(v));
        after[k] = m === 'set' ? amt : Math.min(MAX_RESOURCE_VALUE, Math.max(0, Math.floor(Number(after[k] || 0)) + amt));
      }
      await client.query(
        'UPDATE cities SET stockpile = $2::jsonb, version = version + 1 WHERE city_id = $1',
        [cityId, JSON.stringify(after)]
      );
      return {
        httpStatus: 200,
        body: { ok: true, campaignId, playerId, cityId, mode: m, stockpile: after },
        auditSummary: { mode: m, before, after }
      };
    }
  });
}

export async function devAdjustPlayerRp({ pool, config, admin, correlationId, idempotencyKey, campaignId, playerId, currencyId, mode, amount, reason }) {
  const cid = String(currencyId || 'rp_general').trim();
  if (!DEFAULT_CURRENCY_DEFINITIONS[cid] || cid === 'gold') {
    return { httpStatus: 400, body: { ok: false, code: 'INVALID_CURRENCY', reason: `Unknown RP currency "${cid}".` } };
  }
  const m = mode === 'set' ? 'set' : 'add';
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt < 0 || amt > MAX_RP_VALUE) {
    return { httpStatus: 400, body: { ok: false, code: 'INVALID_RANGE', reason: `RP amount must be within 0..${MAX_RP_VALUE}.` } };
  }

  return _runAuditedDevTx({
    pool, config, admin, correlationId, idempotencyKey,
    action: 'admin.dev.rp',
    targetType: 'player',
    targetId: `${campaignId}:${playerId}`,
    payloadForHash: { campaignId, playerId, currencyId: cid, mode: m, amount: amt, reason },
    fn: async (client) => {
      const locked = await _lockCampaignPlayerCity(client, campaignId, playerId, null);
      if (locked.err) return locked.err;
      const simMs = Number(locked.playerRow.last_accrual_sim_ms || 0);
      const prog = (locked.playerRow.progression && locked.playerRow.progression.currencyLedger)
        ? JSON.parse(JSON.stringify(locked.playerRow.progression))
        : createDefaultProgressionState(playerId, simMs);
      const beforeBal = getCurrencyBalance(prog.currencyLedger, playerId, OWNER_TYPES.PLAYER, cid).available;
      const delta = m === 'set' ? (amt - beforeBal) : amt;
      if (Math.abs(delta) > 1e-9) {
        recordCurrencyTransaction(prog.currencyLedger, {
          ownerId: playerId,
          ownerType: OWNER_TYPES.PLAYER,
          currencyId: cid,
          amount: Math.abs(delta),
          transactionType: delta >= 0 ? 'award' : 'spend',
          source: 'admin_dev_rp',
          referenceId: admin.accountId,
          nowMs: simMs
        });
      }
      const afterBal = getCurrencyBalance(prog.currencyLedger, playerId, OWNER_TYPES.PLAYER, cid).available;
      await client.query(
        'UPDATE campaign_players SET progression = $3::jsonb, version = version + 1 WHERE campaign_id = $1 AND player_id = $2',
        [campaignId, playerId, JSON.stringify(prog)]
      );
      return {
        httpStatus: 200,
        body: { ok: true, campaignId, playerId, currencyId: cid, before: beforeBal, after: afterBal },
        auditSummary: { currencyId: cid, mode: m, before: beforeBal, after: afterBal }
      };
    }
  });
}

export async function devSetupCityBuilding({ pool, config, admin, correlationId, idempotencyKey, campaignId, playerId, cityId, buildingId, level, plotIndex, reason }) {
  const bId = String(buildingId || '').trim();
  const def = CITY_BUILDINGS_CATALOG[bId];
  if (!def) {
    return { httpStatus: 400, body: { ok: false, code: 'INVALID_BUILDING', reason: `Unknown building "${bId}".` } };
  }
  const lvl = Math.floor(Number(level || 1));
  const maxLvl = Math.min(10, Math.max(1, Number(def.maxLevel || 10)));
  if (!Number.isInteger(lvl) || lvl < 1 || lvl > maxLvl) {
    return { httpStatus: 400, body: { ok: false, code: 'INVALID_RANGE', reason: `Building level must be an integer 1..${maxLvl}.` } };
  }
  if (plotIndex !== undefined && plotIndex !== null && (!Number.isInteger(Number(plotIndex)) || Number(plotIndex) < 0)) {
    return { httpStatus: 400, body: { ok: false, code: 'INVALID_PLOT', reason: 'plotIndex must be a non-negative integer.' } };
  }

  return _runAuditedDevTx({
    pool, config, admin, correlationId, idempotencyKey,
    action: 'admin.dev.building',
    targetType: 'city',
    targetId: `${campaignId}:${cityId}`,
    payloadForHash: { campaignId, playerId, cityId, buildingId: bId, level: lvl, plotIndex, reason },
    fn: async (client) => {
      const locked = await _lockCampaignPlayerCity(client, campaignId, playerId, cityId, true);
      if (locked.err) return locked.err;
      const plots = JSON.parse(JSON.stringify(locked.cityRow.plots || []));
      const buildings = Object.assign({}, locked.cityRow.buildings || {});

      let targetIdx = (typeof plotIndex === 'number' && Number.isInteger(plotIndex)) ? plotIndex : -1;
      if (bId === 'meeting_hall') {
        targetIdx = 0;
      } else if (targetIdx === 0) {
        return { httpStatus: 400, body: { ok: false, code: 'INVALID_PLOT', reason: 'Plot 0 is reserved for Meeting Hall.' } };
      } else if (targetIdx < 0) {
        targetIdx = plots.findIndex((p) => p && p.buildingId === bId);
        if (targetIdx < 0) {
          targetIdx = plots.findIndex((p, idx) => idx > 0 && p && !p.buildingId);
        }
      }
      if (targetIdx < 0 || targetIdx >= plots.length || !plots[targetIdx]) {
        return { httpStatus: 400, body: { ok: false, code: 'NO_EMPTY_PLOT', reason: 'No valid plot available for building setup.' } };
      }

      plots[targetIdx].buildingId = bId;
      plots[targetIdx].level = lvl;
      plots[targetIdx].demolishing = false;
      buildings[bId] = Math.max(Number(buildings[bId] || 0), lvl);

      await client.query(
        'UPDATE cities SET plots = $2::jsonb, buildings = $3::jsonb, version = version + 1 WHERE city_id = $1',
        [cityId, JSON.stringify(plots), JSON.stringify(buildings)]
      );
      return {
        httpStatus: 200,
        body: { ok: true, campaignId, playerId, cityId, buildingId: bId, level: lvl, plotIndex: targetIdx },
        auditSummary: { buildingId: bId, level: lvl, plotIndex: targetIdx }
      };
    }
  });
}

export async function devGrantCityTroops({ pool, config, admin, correlationId, idempotencyKey, campaignId, playerId, cityId, troopDefId, level, quantity, reason }) {
  const tId = String(troopDefId || '').trim();
  if (!TROOP_CATALOG[tId]) {
    return { httpStatus: 400, body: { ok: false, code: 'INVALID_TROOP', reason: `Unknown troop type "${tId}".` } };
  }
  const lvl = Math.floor(Number(level || 1));
  const qty = Math.floor(Number(quantity || 1));
  if (!Number.isInteger(lvl) || lvl < 1 || lvl > 10 || !Number.isInteger(qty) || qty < 1 || qty > MAX_TROOP_GRANT) {
    return { httpStatus: 400, body: { ok: false, code: 'INVALID_RANGE', reason: `Level must be 1..10 and quantity 1..${MAX_TROOP_GRANT}.` } };
  }

  return _runAuditedDevTx({
    pool, config, admin, correlationId, idempotencyKey,
    action: 'admin.dev.troops',
    targetType: 'city',
    targetId: `${campaignId}:${cityId}`,
    payloadForHash: { campaignId, playerId, cityId, troopDefId: tId, level: lvl, quantity: qty, reason },
    fn: async (client) => {
      const locked = await _lockCampaignPlayerCity(client, campaignId, playerId, cityId, true);
      if (locked.err) return locked.err;
      const barracksLvl = Number((locked.cityRow.buildings && locked.cityRow.buildings.barracks) || 0);
      if (barracksLvl < 1) {
        return { httpStatus: 400, body: { ok: false, code: 'BARRACKS_REQUIRED', reason: 'City requires Barracks Lv 1+ before granting garrison troops.' } };
      }
      const maxCap = barracksLvl * 10;
      const groups = JSON.parse(JSON.stringify(locked.cityRow.troop_groups || []));
      const currentStationed = groups.reduce((acc, g) => acc + Math.max(0, Number((g && g.count) || 0)), 0);
      if (currentStationed + qty > maxCap) {
        return { httpStatus: 400, body: { ok: false, code: 'CAPACITY_EXCEEDED', reason: `Barracks capacity exceeded (${currentStationed} + ${qty} > ${maxCap}).` } };
      }
      const existing = groups.find((g) => g && g.troopDefId === tId && Number(g.level || 1) === lvl && (!g.locationType || g.locationType === 'barracks'));
      if (existing) {
        existing.count = Number(existing.count || 0) + qty;
      } else {
        groups.push({
          id: `tg_dev_${cityId}_${tId}_lv${lvl}_${Date.now()}`,
          ownerPlayerId: playerId,
          troopDefId: tId,
          level: lvl,
          count: qty,
          locationType: 'barracks',
          locationId: cityId
        });
      }
      await client.query(
        'UPDATE cities SET troop_groups = $2::jsonb, version = version + 1 WHERE city_id = $1',
        [cityId, JSON.stringify(groups)]
      );
      return {
        httpStatus: 200,
        body: { ok: true, campaignId, playerId, cityId, troopDefId: tId, level: lvl, quantity: qty, troopGroups: groups },
        auditSummary: { troopDefId: tId, level: lvl, quantity: qty, stationedAfter: currentStationed + qty }
      };
    }
  });
}

export async function devApplyRemoteScenario({ pool, config, admin, correlationId, idempotencyKey, campaignId, playerId, cityId, preset, reason }) {
  const pId = String(preset || '').trim();
  if (!ALLOWED_SCENARIOS.has(pId)) {
    return { httpStatus: 400, body: { ok: false, code: 'INVALID_SCENARIO', reason: `Unknown remote scenario "${pId}".` } };
  }

  return _runAuditedDevTx({
    pool, config, admin, correlationId, idempotencyKey,
    action: 'admin.dev.scenario',
    targetType: 'city',
    targetId: `${campaignId}:${cityId}`,
    payloadForHash: { campaignId, playerId, cityId, preset: pId, reason },
    fn: async (client) => {
      const locked = await _lockCampaignPlayerCity(client, campaignId, playerId, cityId, true);
      if (locked.err) return locked.err;
      const plots = JSON.parse(JSON.stringify(locked.cityRow.plots || []));
      const buildings = Object.assign({}, locked.cityRow.buildings || {});
      const stockpile = Object.assign({}, locked.cityRow.stockpile || {});
      const simMs = Number(locked.playerRow.last_accrual_sim_ms || 0);
      const prog = (locked.playerRow.progression && locked.playerRow.progression.currencyLedger)
        ? JSON.parse(JSON.stringify(locked.playerRow.progression))
        : createDefaultProgressionState(playerId, simMs);

      function ensureBld(bKey, lvl) {
        if (bKey === 'meeting_hall') {
          const mhPlot = plots.find((p) => p && p.buildingId === 'meeting_hall') || plots[27] || plots[0];
          if (mhPlot) {
            mhPlot.buildingId = 'meeting_hall';
            mhPlot.level = Math.max(Number(mhPlot.level || 1), lvl);
            mhPlot.underConstruction = false;
            mhPlot.demolishing = false;
          }
          buildings.meeting_hall = Math.max(Number(buildings.meeting_hall || 1), lvl);
          return;
        }
        let idx = plots.findIndex((p) => p && p.buildingId === bKey);
        if (idx < 0) idx = plots.findIndex((p, i) => i > 0 && p && !p.buildingId);
        if (idx >= 0) {
          plots[idx].buildingId = bKey;
          plots[idx].level = Math.max(Number(plots[idx].level || 0), lvl);
          plots[idx].demolishing = false;
          buildings[bKey] = Math.max(Number(buildings[bKey] || 0), lvl);
        }
      }

      // Ensure baseline resources for playtesting without wiping higher existing balances
      for (const rk of ['food', 'water', 'wood', 'stone', 'gold']) {
        stockpile[rk] = Math.max(Number(stockpile[rk] || 0), 1200);
      }
      stockpile.ore = Math.max(Number(stockpile.ore || 0), 150);

      ensureBld('meeting_hall', 2);
      ensureBld('warehouse', 2);
      if (pId === 'remote_research_ready' || pId === 'remote_acc_ready') {
        ensureBld('arcane_academy', 1);
        const curRp = getCurrencyBalance(prog.currencyLedger, playerId, OWNER_TYPES.PLAYER, 'rp_general').available;
        if (curRp < 200) {
          recordCurrencyTransaction(prog.currencyLedger, {
            ownerId: playerId, ownerType: OWNER_TYPES.PLAYER, currencyId: 'rp_general',
            amount: 200 - curRp, transactionType: 'award', source: 'admin_dev_scenario', nowMs: simMs
          });
        }
      }
      if (pId === 'remote_smeltery_ready' || pId === 'remote_acc_ready') {
        ensureBld('smeltery', 1);
      }
      if (pId === 'remote_military_ready' || pId === 'remote_acc_ready') {
        ensureBld('barracks', 2);
        ensureBld('fighter_camp', 2);
        ensureBld('archer_camp', 1);
      }
      const population = Object.assign(
        { current: 5, max: 10, growthProgress: 0, starving: false, starveTicks: 0 },
        locked.cityRow.population || {}
      );
      if (pId === 'remote_expansion_ready') {
        ensureBld('meeting_hall', 5);
        ensureBld('warehouse', 5);
        ensureBld('house', 3);
        for (const rk of ['food', 'water', 'wood', 'stone', 'gold']) {
          stockpile[rk] = Math.max(Number(stockpile[rk] || 0), 10000);
        }
        population.current = Math.max(Number(population.current || 0), 10);
        population.max = Math.max(Number(population.max || 10), 20);
        if (!prog.researchProgress || typeof prog.researchProgress !== 'object') {
          prog.researchProgress = {};
        }
        prog.researchProgress['player:' + playerId + ':CITY_EXPANSION_001'] = {
          researchItemId: 'CITY_EXPANSION_001',
          currentLevel: 1,
          completedAtSimMs: simMs
        };
      }

      if (pId === 'remote_acc_ready') {
        const pkgItems = Array.isArray(DEFAULT_ACCELERATOR_STARTING_PACKAGE)
          ? DEFAULT_ACCELERATOR_STARTING_PACKAGE
          : (DEFAULT_ACCELERATOR_STARTING_PACKAGE && Array.isArray(DEFAULT_ACCELERATOR_STARTING_PACKAGE.items) ? DEFAULT_ACCELERATOR_STARTING_PACKAGE.items : []);
        for (const item of pkgItems) {
          const itemKey = makeAcceleratorItemKey(item.category, item.durationSec);
          await client.query(
            `INSERT INTO player_inventory_stacks (campaign_id, player_id, item_key, category, duration_sec, quantity)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (campaign_id, player_id, item_key)
             DO UPDATE SET quantity = GREATEST(player_inventory_stacks.quantity, EXCLUDED.quantity), updated_at = NOW()`,
            [campaignId, playerId, itemKey, item.category, item.durationSec, item.quantity]
          );
        }
      }

      await client.query(
        'UPDATE cities SET plots = $2::jsonb, buildings = $3::jsonb, stockpile = $4::jsonb, population = $5::jsonb, version = version + 1 WHERE city_id = $1',
        [cityId, JSON.stringify(plots), JSON.stringify(buildings), JSON.stringify(stockpile), JSON.stringify(population)]
      );
      await client.query(
        'UPDATE campaign_players SET progression = $3::jsonb, version = version + 1 WHERE campaign_id = $1 AND player_id = $2',
        [campaignId, playerId, JSON.stringify(prog)]
      );
      return {
        httpStatus: 200,
        body: { ok: true, campaignId, playerId, cityId, preset: pId },
        auditSummary: { preset: pId, cityId }
      };
    }
  });
}

// ---------------------------------------------------------------------------
// 6. Read-Only Overworld Support Inspection (Allowed in BOTH Dev & Production)
// ---------------------------------------------------------------------------
export async function inspectAdminCampaignOverworld({ pool, campaignId, playerId = null }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const campRes = await client.query('SELECT * FROM campaigns WHERE campaign_id = $1', [campaignId]);
    if (campRes.rowCount === 0) {
      await client.query('ROLLBACK');
      return { httpStatus: 404, body: { ok: false, code: 'NOT_FOUND', reason: 'Campaign not found.' } };
    }
    const campaignRow = campRes.rows[0];
    const worldRes = await client.query('SELECT * FROM campaign_worlds WHERE campaign_id = $1', [campaignId]);
    if (worldRes.rowCount === 0) {
      await client.query('COMMIT');
      return {
        httpStatus: 200,
        body: {
          ok: true,
          campaignId,
          targetPlayerId: playerId ? String(playerId).trim() : null,
          worldInitialized: false,
          world: null,
          players: [],
          cities: [],
          units: [],
          locations: [],
          visibilityDiagnostics: [],
          pendingMarchJobs: []
        }
      };
    }
    const worldRow = worldRes.rows[0];

    const playersRes = await client.query(
      'SELECT player_id, account_id, house_name, status, realm_stockpile, progression FROM campaign_players WHERE campaign_id = $1 ORDER BY player_id ASC',
      [campaignId]
    );
    const targetPlayerId = playerId ? String(playerId).trim() : null;
    if (targetPlayerId && !playersRes.rows.some(p => p.player_id === targetPlayerId)) {
      await client.query('ROLLBACK');
      return { httpStatus: 404, body: { ok: false, code: 'PLAYER_NOT_FOUND', reason: 'Target player is not a member of this campaign.' } };
    }

    const citiesRes = await client.query(
      targetPlayerId
        ? 'SELECT city_id, owner_player_id, name, x, y, level, buildings, plots, stockpile, population, recruitment_queue FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC'
        : 'SELECT city_id, owner_player_id, name, x, y, level, buildings, plots, stockpile, population, recruitment_queue FROM cities WHERE campaign_id = $1 ORDER BY city_id ASC',
      targetPlayerId ? [campaignId, targetPlayerId] : [campaignId]
    );

    const unitsRes = await client.query(
      targetPlayerId
        ? 'SELECT unit_id, owner_player_id, origin_city_id, unit_type, is_expansion_unit, name, x, y, status, alive, vision_radius, speed_multiplier, march_plan, establishment_plan, display_number, stay_deployed, troop_groups, objective, reintegrated FROM world_units WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY unit_id ASC'
        : 'SELECT unit_id, owner_player_id, origin_city_id, unit_type, is_expansion_unit, name, x, y, status, alive, vision_radius, speed_multiplier, march_plan, establishment_plan, display_number, stay_deployed, troop_groups, objective, reintegrated FROM world_units WHERE campaign_id = $1 ORDER BY unit_id ASC',
      targetPlayerId ? [campaignId, targetPlayerId] : [campaignId]
    );

    const locsRes = await client.query(
      targetPlayerId
        ? `SELECT location_id, location_scope, location_type, owner_player_id, name, x, y, depleted, depleted_by_player_id
           FROM world_locations
           WHERE campaign_id = $1 AND (location_scope <> 'player_consumable' OR owner_player_id = $2)
           ORDER BY location_id ASC`
        : `SELECT location_id, location_scope, location_type, owner_player_id, name, x, y, depleted, depleted_by_player_id
           FROM world_locations WHERE campaign_id = $1 ORDER BY location_id ASC`,
      targetPlayerId ? [campaignId, targetPlayerId] : [campaignId]
    );

    const visRes = await client.query(
      targetPlayerId
        ? 'SELECT player_id, explored_bitmap, last_known_cities, last_known_locations, version FROM player_world_visibility WHERE campaign_id = $1 AND player_id = $2'
        : 'SELECT player_id, explored_bitmap, last_known_cities, last_known_locations, version FROM player_world_visibility WHERE campaign_id = $1 ORDER BY player_id ASC',
      targetPlayerId ? [campaignId, targetPlayerId] : [campaignId]
    );

    const marchJobsRes = await client.query(
      targetPlayerId
        ? `SELECT job_id, owner_player_id, job_type, queue_item_id, due_sim_time_ms, status, payload
           FROM scheduled_jobs WHERE campaign_id = $1 AND owner_player_id = $2 AND job_type IN ('UNIT_MARCH_STEP', 'ARMY_OBJECTIVE_COMPLETE') AND status = 'pending'
           ORDER BY due_sim_time_ms ASC LIMIT 50`
        : `SELECT job_id, owner_player_id, job_type, queue_item_id, due_sim_time_ms, status, payload
           FROM scheduled_jobs WHERE campaign_id = $1 AND job_type IN ('UNIT_MARCH_STEP', 'ARMY_OBJECTIVE_COMPLETE') AND status = 'pending'
           ORDER BY due_sim_time_ms ASC LIMIT 50`,
      targetPlayerId ? [campaignId, targetPlayerId] : [campaignId]
    );

    const expJobsRes = await client.query(
      targetPlayerId
        ? `SELECT job_id, owner_player_id, city_id, job_type, queue_item_id, due_sim_time_ms, status, payload
           FROM scheduled_jobs WHERE campaign_id = $1 AND owner_player_id = $2 AND job_type IN ($3, $4) AND status = 'pending'
           ORDER BY due_sim_time_ms ASC LIMIT 50`
        : `SELECT job_id, owner_player_id, city_id, job_type, queue_item_id, due_sim_time_ms, status, payload
           FROM scheduled_jobs WHERE campaign_id = $1 AND job_type IN ($2, $3) AND status = 'pending'
           ORDER BY due_sim_time_ms ASC LIMIT 50`,
      targetPlayerId
        ? [campaignId, targetPlayerId, SETTLER_RECRUIT_JOB_TYPE, CITY_ESTABLISHMENT_JOB_TYPE]
        : [campaignId, SETTLER_RECRUIT_JOB_TYPE, CITY_ESTABLISHMENT_JOB_TYPE]
    );

    const claimsRes = await client.query(
      targetPlayerId
        ? `SELECT claim_id, claim_kind, owner_player_id, city_id, unit_id, center_x, center_y, footprint_radius, city_name, job_id, start_sim_time_ms, due_sim_time_ms
           FROM world_footprint_claims WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY claim_id ASC`
        : `SELECT claim_id, claim_kind, owner_player_id, city_id, unit_id, center_x, center_y, footprint_radius, city_name, job_id, start_sim_time_ms, due_sim_time_ms
           FROM world_footprint_claims WHERE campaign_id = $1 ORDER BY claim_id ASC`,
      targetPlayerId ? [campaignId, targetPlayerId] : [campaignId]
    );

    const tilesCountRes = await client.query(
      'SELECT COUNT(*)::int AS cnt FROM world_footprint_tiles WHERE campaign_id = $1',
      [campaignId]
    );

    const militaryTargetsRes = await client.query(
      `SELECT threat_id, archetype_id, name, x, y, status, alive, cleared_at_sim_ms, cleared_by_player_id, cleared_by_army_id, metadata
       FROM world_threats
       WHERE campaign_id = $1 AND threat_kind = 'military_target'
       ORDER BY threat_id ASC`,
      [campaignId]
    );

    const battleReportsCountRes = await client.query(
      targetPlayerId
        ? 'SELECT COUNT(*)::int AS cnt FROM battle_reports WHERE campaign_id = $1 AND owner_player_id = $2'
        : 'SELECT COUNT(*)::int AS cnt FROM battle_reports WHERE campaign_id = $1',
      targetPlayerId ? [campaignId, targetPlayerId] : [campaignId]
    );

    await client.query('COMMIT');

    const recruitmentQueues = [];
    for (const c of citiesRes.rows) {
      const rq = Array.isArray(c.recruitment_queue) ? c.recruitment_queue : [];
      for (const item of rq) {
        recruitmentQueues.push({
          cityId: c.city_id,
          cityName: c.name,
          ownerPlayerId: c.owner_player_id,
          queueItemId: item.queueItemId || null,
          unitType: item.unitType || null,
          unitName: item.unitName || null,
          status: item.status || 'queued',
          blockedReason: item.blockedReason || null,
          paid: Boolean(item.paid),
          dueSimTimeMs: item.dueSimTimeMs || null
        });
      }
    }

    const expansionByPlayer = {};
    const targetPlayers = targetPlayerId
      ? playersRes.rows.filter((p) => p.player_id === targetPlayerId)
      : playersRes.rows;
    for (const p of targetPlayers) {
      const pCities = citiesRes.rows.filter((c) => c.owner_player_id === p.player_id);
      const pUnits = unitsRes.rows.filter((u) => u.owner_player_id === p.player_id && u.alive);
      expansionByPlayer[p.player_id] = buildPlayerExpansionSummaryFromRows({
        campaignRow,
        playerRow: p,
        cityRows: pCities,
        unitRows: pUnits,
        simTimeMs: Number(campaignRow.clock_sim_anchor_ms || 0)
      });
    }

    const width = Number(worldRow.width);
    const height = Number(worldRow.height);
    const visibilityDiagnostics = visRes.rows.map(v => ({
      playerId: v.player_id,
      exploredHexes: countExploredHexesInBitmap(Buffer.from(v.explored_bitmap), width, height),
      totalHexes: width * height,
      lastKnownForeignCitiesCount: Object.keys(v.last_known_cities || {}).length,
      lastKnownLocationsCount: Object.keys(v.last_known_locations || {}).length,
      visibilityVersion: Number(v.version || 1)
    }));

    return {
      httpStatus: 200,
      body: {
        ok: true,
        campaignId,
        targetPlayerId,
        world: {
          width,
          height,
          seedCode: worldRow.seed_code,
          spawnX: Number(worldRow.spawn_x),
          spawnY: Number(worldRow.spawn_y),
          worldGenVersion: Number(worldRow.world_gen_version || 1),
          cityVisionRadius: resolveCityVisionRadius(campaignRow)
        },
        players: playersRes.rows.map(p => ({
          playerId: p.player_id,
          houseName: p.house_name,
          status: p.status
        })),
        cities: citiesRes.rows.map(c => ({
          cityId: c.city_id,
          ownerPlayerId: c.owner_player_id,
          name: c.name,
          x: Number(c.x),
          y: Number(c.y),
          level: Number(c.level || 1)
        })),
        units: unitsRes.rows.map(u => {
          const tg = Array.isArray(u.troop_groups) ? u.troop_groups : [];
          const troopCount = tg.reduce((sum, g) => sum + Math.max(0, Number((g && g.count) || 0)), 0);
          return {
            unitId: u.unit_id,
            ownerPlayerId: u.owner_player_id,
            homeCityId: u.origin_city_id || null,
            unitType: u.unit_type,
            isExpansionUnit: Boolean(u.is_expansion_unit),
            displayNumber: u.display_number !== null && u.display_number !== undefined ? Number(u.display_number) : null,
            name: u.name,
            x: Number(u.x),
            y: Number(u.y),
            status: u.status,
            alive: Boolean(u.alive),
            reintegrated: Boolean(u.reintegrated),
            stayDeployed: Boolean(u.stay_deployed),
            troopCount,
            objective: sanitizeArmyObjectiveForClient(u.objective),
            visionRadius: Number(u.vision_radius),
            speedMultiplier: Number(u.speed_multiplier),
            targetX: u.march_plan ? u.march_plan.targetX : null,
            targetY: u.march_plan ? u.march_plan.targetY : null,
            remainingSteps: (u.march_plan && Array.isArray(u.march_plan.remainingPath)) ? u.march_plan.remainingPath.length : 0,
            establishmentPlan: u.establishment_plan || null
          };
        }),
        locations: locsRes.rows.map(l => ({
          locationId: l.location_id,
          scope: l.location_scope,
          type: l.location_type,
          ownerPlayerId: l.owner_player_id || null,
          name: l.name,
          x: Number(l.x),
          y: Number(l.y),
          depleted: Boolean(l.depleted),
          depletedByPlayerId: l.depleted_by_player_id || null
        })),
        visibilityDiagnostics,
        militaryTargets: militaryTargetsRes.rows.map(mt => ({
          targetId: mt.threat_id,
          archetypeId: mt.archetype_id,
          name: mt.name,
          x: Number(mt.x),
          y: Number(mt.y),
          status: mt.status,
          alive: Boolean(mt.alive),
          enemyPower: Number((mt.metadata && mt.metadata.enemyPower) || 100),
          clearedAtSimMs: mt.cleared_at_sim_ms !== null && mt.cleared_at_sim_ms !== undefined ? Number(mt.cleared_at_sim_ms) : null,
          clearedByPlayerId: mt.cleared_by_player_id || null,
          clearedByArmyId: mt.cleared_by_army_id || null
        })),
        battleReportsCount: Number((battleReportsCountRes.rows[0] && battleReportsCountRes.rows[0].cnt) || 0),
        pendingMarchJobs: marchJobsRes.rows.map(j => ({
          jobId: j.job_id,
          ownerPlayerId: j.owner_player_id,
          unitId: j.queue_item_id,
          dueSimTimeMs: Number(j.due_sim_time_ms),
          toX: j.payload ? j.payload.toX : null,
          toY: j.payload ? j.payload.toY : null
        })),
        recruitmentQueues,
        pendingExpansionJobs: expJobsRes.rows.map(j => ({
          jobId: j.job_id,
          jobType: j.job_type,
          ownerPlayerId: j.owner_player_id,
          cityId: j.city_id || null,
          queueItemId: j.queue_item_id,
          dueSimTimeMs: Number(j.due_sim_time_ms),
          payload: j.payload || {}
        })),
        footprintClaims: claimsRes.rows.map(cl => ({
          claimId: cl.claim_id,
          claimKind: cl.claim_kind,
          ownerPlayerId: cl.owner_player_id,
          cityId: cl.city_id || null,
          unitId: cl.unit_id || null,
          x: Number(cl.center_x),
          y: Number(cl.center_y),
          footprintRadius: Number(cl.footprint_radius || 0),
          cityName: cl.city_name || null,
          jobId: cl.job_id || null,
          dueSimTimeMs: cl.due_sim_time_ms ? Number(cl.due_sim_time_ms) : null
        })),
        footprintTilesCount: Number((tilesCountRes.rows[0] && tilesCountRes.rows[0].cnt) || 0),
        expansionEligibility: expansionByPlayer
      }
    };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_e) {}
    throw err;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------
// 7. Local-Dev-Only Test Settler Setup (AT-F04.3A Playtesting Support)
// ---------------------------------------------------------------------------
export async function devSetupOverworldSettler({
  pool,
  config,
  admin,
  correlationId,
  idempotencyKey,
  campaignId,
  playerId,
  x = null,
  y = null,
  isExpansionUnit = false,
  unitName = null,
  reason = ''
}) {
  return _runAuditedDevTx({
    pool,
    config,
    admin,
    correlationId,
    idempotencyKey,
    action: 'dev.overworld.setup_settler',
    targetType: 'campaign_player',
    targetId: `${campaignId}:${playerId}`,
    payloadForHash: { campaignId, playerId, x, y, isExpansionUnit: Boolean(isExpansionUnit), unitName, reason },
    fn: async (client) => {
      const pRes = await client.query(
        'SELECT * FROM campaign_players WHERE campaign_id = $1 AND player_id = $2 FOR UPDATE',
        [campaignId, playerId]
      );
      if (pRes.rowCount === 0) {
        return { httpStatus: 404, body: { ok: false, code: 'PLAYER_NOT_FOUND', reason: 'Campaign player not found.' } };
      }
      const playerRow = pRes.rows[0];
      const campRes = await client.query('SELECT * FROM campaigns WHERE campaign_id = $1 FOR SHARE', [campaignId]);
      if (campRes.rowCount === 0) {
        return { httpStatus: 404, body: { ok: false, code: 'CAMPAIGN_NOT_FOUND', reason: 'Campaign not found.' } };
      }
      const campaignRow = campRes.rows[0];
      const worldRow = await ensureCampaignWorldInitialized(client, campaignRow);

      const citiesRes = await client.query(
        'SELECT * FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC FOR UPDATE',
        [campaignId, playerId]
      );
      const ownedUnitsRes = await client.query(
        'SELECT * FROM world_units WHERE campaign_id = $1 AND owner_player_id = $2 AND alive = TRUE ORDER BY unit_id ASC FOR UPDATE',
        [campaignId, playerId]
      );
      await ensurePlayerWorldInitialized(client, {
        campaignRow,
        playerId,
        worldRow,
        ownedCities: citiesRes.rows,
        ownedUnits: ownedUnitsRes.rows
      });

      const owView = { width: Number(worldRow.width), height: Number(worldRow.height), tiles: worldRow.terrain_grid };
      const spawnX = (x !== null && x !== undefined) ? Math.floor(Number(x)) : (citiesRes.rows[0] ? Number(citiesRes.rows[0].x) : Number(worldRow.spawn_x));
      const spawnY = (y !== null && y !== undefined) ? Math.floor(Number(y)) : (citiesRes.rows[0] ? Number(citiesRes.rows[0].y) : Number(worldRow.spawn_y));
      if (!Number.isInteger(spawnX) || !Number.isInteger(spawnY) || !isInOverworldBounds(owView, spawnX, spawnY) || !isOverworldTilePassable(owView, spawnX, spawnY)) {
        return { httpStatus: 400, body: { ok: false, code: 'INVALID_PAYLOAD', reason: `Coordinates (${spawnX}, ${spawnY}) are out of bounds or impassable.` } };
      }

      const seq = Number(playerRow.next_unit_seq || 1);
      const unitId = `unit_settler_${playerId}_${seq}`;
      const arch = UNIT_ARCHETYPES.settler || { name: 'Pioneer Settler', shortName: 'Settler', maxHp: 100, visionRadius: 4 };
      const isExp = Boolean(isExpansionUnit);
      const speedMult = isExp ? SETTLER_STRATEGIC_SPEED_MULT : 1.0;
      const finalName = (typeof unitName === 'string' && unitName.trim()) ? unitName.trim().slice(0, 48) : (isExp ? `Expansion Settler #${seq}` : `Pioneer Settler #${seq}`);
      const shortName = `Settler #${seq}`;

      await client.query(
        `INSERT INTO world_units (
           campaign_id, unit_id, owner_player_id, origin_city_id, unit_type, is_expansion_unit,
           name, short_name, x, y, hp, max_hp, vision_radius, speed_multiplier, status, alive
         ) VALUES ($1, $2, $3, $4, 'settler', $5, $6, $7, $8, $9, $10, $10, $11, $12, 'idle', TRUE)`,
        [
          campaignId,
          unitId,
          playerId,
          citiesRes.rows[0] ? citiesRes.rows[0].city_id : null,
          isExp,
          finalName,
          shortName,
          spawnX,
          spawnY,
          arch.maxHp || 100,
          arch.visionRadius || 4,
          speedMult
        ]
      );

      await client.query(
        'UPDATE campaign_players SET next_unit_seq = $3, version = version + 1 WHERE campaign_id = $1 AND player_id = $2',
        [campaignId, playerId, seq + 1]
      );

      const allOwnedUnits = ownedUnitsRes.rows.concat([{ unit_id: unitId, x: spawnX, y: spawnY, alive: true, vision_radius: arch.visionRadius || 4 }]);
      await refreshPlayerVisibilityInTx(client, {
        campaignRow,
        playerId,
        worldRow,
        ownedCities: citiesRes.rows,
        ownedUnits: allOwnedUnits,
        simTimeMs: Number(campaignRow.clock_sim_anchor_ms || 0)
      });

      return {
        httpStatus: 200,
        body: {
          ok: true,
          campaignId,
          playerId,
          unit: { unitId, name: finalName, x: spawnX, y: spawnY, isExpansionUnit: isExp, speedMultiplier: speedMult, visionRadius: arch.visionRadius || 4 }
        },
        auditSummary: { unitId, x: spawnX, y: spawnY, isExpansionUnit: isExp, reason: String(reason || '').slice(0, 120) }
      };
    }
  });
}

// ---------------------------------------------------------------------------
// 8. Local-Dev-Only Test Military Target Spawn (AT-F04.4B Playtesting Support)
// ---------------------------------------------------------------------------
export async function devSpawnMilitaryTarget({
  pool,
  config,
  admin,
  correlationId,
  idempotencyKey,
  campaignId,
  playerId,
  cityId = null,
  enemyPower = 100,
  targetName = null,
  reason = ''
}) {
  const safePower = Math.max(20, Math.min(500, Math.floor(Number(enemyPower || 100))));
  return _runAuditedDevTx({
    pool,
    config,
    admin,
    correlationId,
    idempotencyKey,
    action: 'dev.overworld.spawn_military_target',
    targetType: 'campaign_player',
    targetId: `${campaignId}:${playerId}`,
    payloadForHash: { campaignId, playerId, cityId, enemyPower: safePower, targetName, reason },
    fn: async (client) => {
      const pRes = await client.query(
        'SELECT * FROM campaign_players WHERE campaign_id = $1 AND player_id = $2 FOR UPDATE',
        [campaignId, playerId]
      );
      if (pRes.rowCount === 0) {
        return { httpStatus: 404, body: { ok: false, code: 'PLAYER_NOT_FOUND', reason: 'Campaign player not found.' } };
      }
      const campRes = await client.query('SELECT * FROM campaigns WHERE campaign_id = $1 FOR SHARE', [campaignId]);
      if (campRes.rowCount === 0) {
        return { httpStatus: 404, body: { ok: false, code: 'CAMPAIGN_NOT_FOUND', reason: 'Campaign not found.' } };
      }
      const campaignRow = campRes.rows[0];
      const worldRow = await ensureCampaignWorldInitialized(client, campaignRow);

      const citiesRes = await client.query(
        'SELECT * FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC FOR UPDATE',
        [campaignId, playerId]
      );
      const ownedUnitsRes = await client.query(
        'SELECT * FROM world_units WHERE campaign_id = $1 AND owner_player_id = $2 AND alive = TRUE ORDER BY unit_id ASC FOR UPDATE',
        [campaignId, playerId]
      );
      await ensurePlayerWorldInitialized(client, {
        campaignRow,
        playerId,
        worldRow,
        ownedCities: citiesRes.rows,
        ownedUnits: ownedUnitsRes.rows
      });

      const anchorCity = (cityId && citiesRes.rows.find((c) => c.city_id === cityId)) || citiesRes.rows[0] || null;
      const anchorX = anchorCity ? Number(anchorCity.x) : Number(worldRow.spawn_x);
      const anchorY = anchorCity ? Number(anchorCity.y) : Number(worldRow.spawn_y);

      const occupied = new Set();
      const allCitiesRes = await client.query('SELECT x, y FROM cities WHERE campaign_id = $1', [campaignId]);
      for (const r of allCitiesRes.rows) occupied.add(Number(r.x) + ',' + Number(r.y));
      const allLocRes = await client.query('SELECT x, y FROM world_locations WHERE campaign_id = $1', [campaignId]);
      for (const r of allLocRes.rows) occupied.add(Number(r.x) + ',' + Number(r.y));
      const allThreatRes = await client.query('SELECT x, y FROM world_threats WHERE campaign_id = $1', [campaignId]);
      for (const r of allThreatRes.rows) occupied.add(Number(r.x) + ',' + Number(r.y));

      const owView = { width: Number(worldRow.width), height: Number(worldRow.height), tiles: worldRow.terrain_grid };
      const candidates = getHexesInRange(anchorX, anchorY, 4, owView)
        .filter((h) => {
          const d = getHexDistance(anchorX, anchorY, h.x, h.y);
          return d >= 2 && d <= 4 && !occupied.has(h.x + ',' + h.y) && isOverworldTilePassable(owView, h.x, h.y);
        })
        .sort((a, b) => {
          const da = getHexDistance(anchorX, anchorY, a.x, a.y);
          const db = getHexDistance(anchorX, anchorY, b.x, b.y);
          if (da !== db) return da - db;
          if (a.y !== b.y) return a.y - b.y;
          return a.x - b.x;
        });

      if (candidates.length === 0) {
        return { httpStatus: 400, body: { ok: false, code: 'NO_FREE_HEX', reason: 'No free passable hex within vision of the selected city.' } };
      }
      const pos = candidates[0];
      const suffix = crypto.randomBytes(3).toString('hex');
      const threatId = 'mtarget_dev_' + suffix;
      const finalName = (typeof targetName === 'string' && targetName.trim())
        ? targetName.trim().slice(0, 48)
        : ('Test Raider Camp #' + suffix.toUpperCase());

      await client.query(
        `INSERT INTO world_threats (
           campaign_id, threat_id, threat_kind, archetype_id, name, x, y, status, alive, metadata
         ) VALUES ($1, $2, 'military_target', 'raider_blockade', $3, $4, $5, 'active', TRUE, $6::jsonb)`,
        [
          campaignId,
          threatId,
          finalName,
          pos.x,
          pos.y,
          JSON.stringify({
            icon: '⚔️',
            accentColor: '#ef4444',
            clearedColor: '#34d399',
            enemyPower: safePower,
            enemyLabel: 'Test Raider Warband',
            desc: 'Local-dev playtest military target for combat verification.',
            blocksAccess: [{ accessType: 'overworld_poi', targetRef: 'poi_dev_playtest_' + suffix, label: 'Frontier Test Pass' }]
          })
        ]
      );

      await refreshPlayerVisibilityInTx(client, {
        campaignRow,
        playerId,
        worldRow,
        ownedCities: citiesRes.rows,
        ownedUnits: ownedUnitsRes.rows,
        simTimeMs: Number(campaignRow.clock_sim_anchor_ms || 0)
      });

      return {
        httpStatus: 200,
        body: {
          ok: true,
          campaignId,
          playerId,
          target: { targetId: threatId, name: finalName, x: pos.x, y: pos.y, enemyPower: safePower }
        },
        auditSummary: { targetId: threatId, x: pos.x, y: pos.y, enemyPower: safePower, reason: String(reason || '').slice(0, 120) }
      };
    }
  });
}
