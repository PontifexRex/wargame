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

const ALLOWED_RESOURCES = new Set(['food', 'water', 'wood', 'stone', 'ore', 'gold', 'ingots']);
const MAX_RESOURCE_VALUE = 100000;
const MAX_RP_VALUE = 10000;
const MAX_TROOP_GRANT = 50;
const ALLOWED_SCENARIOS = new Set([
  'remote_acc_ready',
  'remote_research_ready',
  'remote_smeltery_ready',
  'remote_military_ready'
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
          if (plots[0]) plots[0].level = Math.max(Number(plots[0].level || 1), lvl);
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
        'UPDATE cities SET plots = $2::jsonb, buildings = $3::jsonb, stockpile = $4::jsonb, version = version + 1 WHERE city_id = $1',
        [cityId, JSON.stringify(plots), JSON.stringify(buildings), JSON.stringify(stockpile)]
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
