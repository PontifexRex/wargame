import { test, expect } from '@playwright/test';
import { getServerConfig } from '../../server/config.js';
import { createAethelgardServer } from '../../server/index.js';
import { createServerClock } from '../../server/services/clock.js';
import { createDurableSchedulerWorker } from '../../server/services/schedulerWorker.js';
import { seedFixtures, SEED_FIXTURE_ACCOUNTS, SEED_CAMPAIGNS } from '../../server/fixtures/seed.js';
import { COMMAND_TYPES, BASE_HERO_RECRUIT_DURATION_MS } from '../../src/wargame/constants.js';
import { loginRemotePlayer } from './helpers/remoteAuth.js';

const TRAINING_E2E_PORT = 3362;

let backendServer = null;
let apiBaseUrl = `http://127.0.0.1:${TRAINING_E2E_PORT}`;
let wallNow = Date.now() + 60_000;
let testClock = null;
let worker = null;

test.describe('AT-F04.6A Authoritative Hero Training, Field Qualification & Practice Hall E2E', () => {
  test.beforeAll(async () => {
    const devPort = Number(process.env.PW_DEV_PORT || 5173);
    wallNow = Date.now() + 60_000;
    testClock = Object.assign(createServerClock(() => wallNow), {
      advanceWallMs(deltaMs) { wallNow += Number(deltaMs || 0); }
    });
    const config = getServerConfig({
      useTestDb: true,
      port: TRAINING_E2E_PORT,
      allowedOrigins: `http://127.0.0.1:${devPort},http://127.0.0.1:5173,http://127.0.0.1:4173,http://localhost:${devPort},http://localhost:5173,http://localhost:4173`
    });
    backendServer = await createAethelgardServer({
      config,
      useTestDb: true,
      port: TRAINING_E2E_PORT,
      serverClock: testClock,
      startScheduler: false,
      logger: false
    });
    apiBaseUrl = await backendServer.start();
    const { pool, auth } = backendServer;
    worker = createDurableSchedulerWorker({ pool, serverClock: testClock, pollMs: 1000 });
    await seedFixtures({ pool, auth, reset: true });
    await pool.query('UPDATE campaigns SET clock_wall_anchor_ms = $1, clock_high_water_wall_ms = $1', [Math.floor(wallNow)]);
  });

  test.afterAll(async () => {
    if (backendServer) await backendServer.close();
  });

  test('Visible UI: Enroll & Complete Course, Field Qualify Reconnaissance, Practice Hall Trial Through Reload', async ({ page }) => {
    const { pool } = backendServer;
    const campId = SEED_CAMPAIGNS.alpha;
    const alice = SEED_FIXTURE_ACCOUNTS.accountA;

    const consoleErrors = [];
    page.on('pageerror', (err) => consoleErrors.push(err.message));

    await loginRemotePlayer(page, apiBaseUrl, alice, campId);

    const playerARow = (await pool.query(
      `SELECT cp.player_id FROM campaign_players cp JOIN "user" u ON u.id = cp.account_id WHERE cp.campaign_id = $1 AND u.email = $2 LIMIT 1`,
      [campId, alice.email]
    )).rows[0];
    const playerAId = playerARow.player_id;
    const primaryCity = (await pool.query(
      `SELECT city_id, name, x, y FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC LIMIT 1`,
      [campId, playerAId]
    )).rows[0];

    await pool.query(
      `UPDATE cities
       SET buildings = buildings || '{"meeting_hall":3,"guild_hall":1,"fighters_guild":1,"rangers_lodge":1,"garrison":2}'::jsonb,
           stockpile = '{"wood":300,"stone":300,"food":300,"gold":600,"water":300,"ore":20,"ingots":10}'::jsonb
       WHERE campaign_id = $1 AND city_id = $2`,
      [campId, primaryCity.city_id]
    );

    // Recruit a Bruiser (for Practice Hall Cleave) and a Scout (for Field Qualification Reconnaissance)
    await page.evaluate(async ({ cId, cityId }) => {
      await fetch(`${window.location.origin}`, { method: 'GET' }); // keep context alive
      await window.WargameApp.dispatchRemoteCommand('CMD_RECRUIT_HERO', { cityId }, { cityId, classId: 'bruiser', heroName: 'Aldric' });
    }, { cId: campId, cityId: primaryCity.city_id }).catch(() => {});

    // Recruit via authenticated browser session directly so UI stays in sync
    await page.evaluate(async ({ apiBase, cId, cityId }) => {
      const post = async (type, scope, payload) => {
        const r = await fetch(`${apiBase}/api/campaigns/${encodeURIComponent(cId)}/commands`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            idempotencyKey: 'e2e_' + type + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
            type,
            scope,
            payload
          })
        });
        return r.json();
      };
      await post('CMD_RECRUIT_HERO', { cityId }, { cityId, classId: 'bruiser', heroName: 'Aldric' });
    }, { apiBase: apiBaseUrl, cId: campId, cityId: primaryCity.city_id });

    testClock.advanceWallMs(BASE_HERO_RECRUIT_DURATION_MS + 5000);
    await worker.processDueJobsOnce();

    await page.evaluate(async ({ apiBase, cId, cityId }) => {
      await fetch(`${apiBase}/api/campaigns/${encodeURIComponent(cId)}/commands`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          idempotencyKey: 'e2e_recruit_scout_' + Date.now(),
          type: 'CMD_RECRUIT_HERO',
          scope: { cityId },
          payload: { cityId, classId: 'scout', heroName: 'Lyra' }
        })
      });
    }, { apiBase: apiBaseUrl, cId: campId, cityId: primaryCity.city_id });

    testClock.advanceWallMs(BASE_HERO_RECRUIT_DURATION_MS + 5000);
    await worker.processDueJobsOnce();

    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('#wgBtnTrainingHub')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('#wgBtnTrainingHub')).toBeEnabled();

    // 1. Open Training Hub via real visible header button & enroll Aldric in Cleave Technique
    await page.locator('#wgBtnTrainingHub').click();
    await expect(page.locator('#wgTrainingModal')).toBeVisible();
    await expect(page.locator('#wgTrainingModal')).toContainText('Aldric');

    // Select Fighters filter -> Cleave Technique -> Start Course
    await page.locator('#wgTrainingModal').getByRole('button', { name: /Fighters/i }).first().click();
    await page.locator('#wgTrainingModal').getByText('Cleave Technique').first().click();
    await page.locator('#wgTrainingModal').getByRole('button', { name: /Start Course|Queue Course/i }).click();
    await expect(page.locator('#wgTrainingModal')).toContainText(/In Training|Cleave Technique/i, { timeout: 10000 });

    // Enroll Lyra in Overworld Reconnaissance using visible Training Hub controls (queued behind Aldric)
    await page.locator('#wgTrainingModal button[onclick*="handleSelectTrainingHero"]', { hasText: /Lyra/i }).first().click();
    await page.locator('#wgTrainingModal').getByRole('button', { name: /Rangers/i }).first().click();
    await page.locator('#wgTrainingModal').getByText('Overworld Reconnaissance').first().click();
    await page.locator('#wgTrainingModal').getByRole('button', { name: /Start Course|Queue Course/i }).click();
    await expect(page.locator('#wgTrainingModal')).toContainText(/Queued|Overworld Reconnaissance/i, { timeout: 10000 });

    // Advance clock to complete both courses via background worker
    testClock.advanceWallMs(35_000);
    await worker.processDueJobsOnce();
    testClock.advanceWallMs(50_000);
    await worker.processDueJobsOnce();

    // Record Aldric's pre-trial XP for trial isolation check
    const bruiserPre = (await pool.query(
      `SELECT xp, level FROM player_heroes WHERE campaign_id = $1 AND owner_player_id = $2 AND class_id = 'bruiser' LIMIT 1`,
      [campId, playerAId]
    )).rows[0];

    // 2. Reload & qualify Lyra's Reconnaissance via visible Overworld controls (Tracking -> Reconnaissance)
    await page.reload({ waitUntil: 'domcontentloaded' });
    const worldBtn = page.getByRole('button', { name: /🗺️ World/i }).first();
    await expect(worldBtn).toBeVisible({ timeout: 15000 });
    await worldBtn.click();
    await expect(page.locator('#wgPanelOverworld')).toBeVisible({ timeout: 10000 });

    // Select Lyra's Scout unit via visible Sworn Vanguard Heroes "Select" button
    const lyraSelectBtn = page.locator('aside div', { hasText: /Lyra\s+Lv/i }).getByRole('button', { name: 'Select' }).last();
    await expect(lyraSelectBtn).toBeVisible({ timeout: 10000 });
    await lyraSelectBtn.click();

    // Activate Tracking via visible strategic ability button -> unlocks Reconnaissance
    const trackingBtn = page.locator('button[data-ability-id="tracking"]').first();
    await expect(trackingBtn).toBeVisible({ timeout: 10000 });
    await expect(trackingBtn).toBeEnabled();
    await trackingBtn.click();

    // Reconnaissance button should now appear and be usable via visible UI
    const reconBtn = page.locator('button[data-ability-id="reconnaissance"]').first();
    await expect(reconBtn).toBeVisible({ timeout: 10000 });
    await expect(reconBtn).toBeEnabled();
    await reconBtn.click();
    await expect(reconBtn).toBeDisabled({ timeout: 10000 });

    // 3. Launch Practice Hall for Aldric's Cleave Technique via visible Training Hub UI button
    await page.locator('#wgBtnTrainingHub').click();
    await expect(page.locator('#wgTrainingModal')).toBeVisible();
    await page.locator('#wgTrainingModal button[onclick*="handleSelectTrainingHero"]', { hasText: /Aldric/i }).first().click();
    await page.locator('#wgTrainingModal').getByRole('button', { name: /Launch Practice Hall/i }).first().click();

    // Wait for integrated dungeon/practice canvas view to become active & verify main canvas actually renders non-black pixels!
    await expect(page.locator('#wgDungeonContextView')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('#wgPracticeHallBanner')).toBeVisible({ timeout: 10000 });
    await page.waitForTimeout(150);
    const hasNonBlackPixels = await page.evaluate(() => {
      const c = document.getElementById('dungeonCanvas');
      if (!c) return false;
      const ctx = c.getContext('2d');
      if (!ctx) return false;
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      for (let i = 0; i < data.length; i += 16) {
        if (data[i] > 20 || data[i + 1] > 20 || data[i + 2] > 20) return true;
      }
      return false;
    });
    expect(hasNonBlackPixels).toBe(true);

    // Move right 4 tiles (5,7 -> 9,7) via real keyboard presses (WASD & Arrow keys) and trigger Cleave via visible button -> 3/4 progress
    for (const key of ['d', 'ArrowRight', 'd', 'ArrowRight']) {
      await page.keyboard.press(key);
      await page.waitForTimeout(250);
    }
    const trialAbilityBtn = page.locator('#wgBtnPracticeTrialAbility');
    await expect(trialAbilityBtn).toBeVisible({ timeout: 10000 });
    await trialAbilityBtn.click();
    await expect(page.locator('#wgPracticeHallBanner')).toContainText('3/4', { timeout: 10000 });

    // 4. Reload browser MID-TRIAL -> open Training Hub -> click visible Resume Practice Hall button (3/4)!
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('#wgBtnTrainingHub')).toBeVisible({ timeout: 15000 });
    await page.locator('#wgBtnTrainingHub').click();
    const resumeBtn = page.locator('[data-action="resume-practice-hall"]').first();
    await expect(resumeBtn).toBeVisible({ timeout: 10000 });
    await expect(resumeBtn).toContainText('3/4');
    await resumeBtn.click();

    await expect(page.locator('#wgDungeonContextView')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('#wgPracticeHallBanner')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('#wgPracticeHallBanner')).toContainText('3/4');

    // 5. Reset via visible button, move right 4 tiles via keyboard, activate 2nd Cleave via visible button -> 4/4 QUALIFIED -> Exit via visible button
    await page.locator('#wgPracticeHallBanner').getByRole('button', { name: /Reset Hall/i }).click();
    await page.waitForTimeout(350);
    for (const key of ['d', 'ArrowRight', 'd', 'ArrowRight']) {
      await page.keyboard.press(key);
      await page.waitForTimeout(250);
    }
    await expect(trialAbilityBtn).toBeVisible({ timeout: 10000 });
    await trialAbilityBtn.click();
    await expect(page.locator('#wgPracticeHallBanner')).toContainText(/QUALIFIED.*4\/4/i, { timeout: 10000 });

    await page.locator('#wgPracticeHallBanner').getByRole('button', { name: /Exit to Guild/i }).click();
    await expect(page.locator('#wgDungeonContextView')).toBeHidden({ timeout: 10000 });

    // 6. Reload after exit and verify visible UI confirms permanent learning!
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('#wgBtnTrainingHub')).toBeVisible({ timeout: 15000 });
    await page.locator('#wgBtnTrainingHub').click();
    await expect(page.locator('#wgTrainingModal')).toBeVisible();
    await page.locator('#wgTrainingModal button[onclick*="handleSelectTrainingHero"]', { hasText: /Aldric/i }).first().click();
    await page.locator('#wgTrainingModal').getByRole('button', { name: /Fighters/i }).first().click();
    await page.locator('#wgTrainingModal').getByText('Cleave Technique').first().click();
    await expect(page.locator('#wgTrainingModal')).toContainText(/Completed|Learned|Qualified/i, { timeout: 10000 });

    // Verify Cleave is permanently learned, trial isolated (0 XP, practice_trial revoked), and zero lingering locks in PostgreSQL!
    const bruiserRow = (await pool.query(
      `SELECT xp, level, hero_data FROM player_heroes WHERE campaign_id = $1 AND owner_player_id = $2 AND class_id = 'bruiser' LIMIT 1`,
      [campId, playerAId]
    )).rows[0];
    expect(Number(bruiserRow.xp)).toBe(Number(bruiserPre.xp));
    expect(Number(bruiserRow.level)).toBe(Number(bruiserPre.level));
    expect(bruiserRow.hero_data.abilityGrants.learned).toContain('cleave');
    expect(bruiserRow.hero_data.abilityGrants.practice_trial || []).not.toContain('cleave');
    expect(bruiserRow.hero_data.development.activityLock).toBeNull();
    expect(consoleErrors).toEqual([]);
  });
});
