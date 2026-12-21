// Shared Playwright Remote Authority Login & Overworld Helpers
// Uses canonical data-testid selectors to eliminate selector drift across E2E specs.

import { expect } from '@playwright/test';
import { OVERWORLD_TERRAIN_DEFS } from '../../../src/wargame/data/terrain.js';
import { getHexDistance } from '../../../src/wargame/engine/hexSpatial.js';

export async function loginRemotePlayer(page, apiBaseUrl, account, campaignId, opts = {}) {
  const timeout = Number(opts.timeout || 15000);
  if (!opts.skipGoto) {
    await page.goto(`/wargame.html?api=${encodeURIComponent(apiBaseUrl)}`);
  }
  await page.getByTestId('remote-login-email').fill(account.email);
  await page.getByTestId('remote-login-password').fill(account.password);
  await page.getByTestId('remote-login-submit').click();
  await expect(page.locator('#wgRemoteCampaignPicker')).toBeVisible({ timeout });
  if (campaignId) {
    await page.getByTestId('remote-campaign-select').selectOption(campaignId);
    await page.getByTestId('remote-enter-campaign-btn').click();
    await expect(page.locator('#wgCampaignWorkspace')).toBeVisible({ timeout });
  }
}

export function findPassableHexNear(ow, cx, cy, minDist, maxDist, avoidSet) {
  const avoid = avoidSet || new Set();
  for (let r = minDist; r <= maxDist; r++) {
    for (let y = 1; y < ow.height - 1; y++) {
      for (let x = 1; x < ow.width - 1; x++) {
        if (getHexDistance(cx, cy, x, y) !== r) continue;
        if (avoid.has(x + ',' + y)) continue;
        const tId = ow.tiles[y] && ow.tiles[y][x];
        const tDef = OVERWORLD_TERRAIN_DEFS[tId];
        if (tDef && tDef.passable) return { x, y };
      }
    }
  }
  return null;
}
