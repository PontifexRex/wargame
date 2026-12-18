// Real-Browser Playwright E2E for AT-F04.1 / AT-F04.2D / AT-F04.2D.2 Normal Workspace Remote Authority
// Exercises default authoritative entry on bare /wargame.html (no ?authority=remote required),
// visible player identity & Switch Account (A -> B -> A), concurrent isolated browser contexts,
// independent Player + Admin Operator session channels (Dev Console + /admin.html in same context),
// server-down fail-closed banner, and explicit ?authority=local Legacy Offline Prototype preservation.

import { test, expect } from '@playwright/test';
import { createAethelgardServer } from '../../server/index.js';
import { seedFixtures, SEED_FIXTURE_ACCOUNTS } from '../../server/fixtures/seed.js';
import { bootstrapAdminAccount } from '../../server/cli/adminBootstrap.js';

const E2E_PORT = 3345;
const ADMIN_USER = 'admin';
const ADMIN_PASS = 'AdminE2ePass!2026';
let backendServer = null;
let apiBaseUrl = `http://127.0.0.1:${E2E_PORT}`;

test.describe('AT-F04.1 / AT-F04.2D.2 Authoritative Default Entry, Identity & Session Isolation', () => {
  test.beforeAll(async () => {
    backendServer = await createAethelgardServer({
      useTestDb: true,
      port: E2E_PORT,
      startScheduler: false,
      logger: false
    });
    apiBaseUrl = await backendServer.start();
    await seedFixtures({ pool: backendServer.pool, auth: backendServer.auth, reset: true });
    await bootstrapAdminAccount({
      pool: backendServer.pool,
      auth: backendServer.auth,
      username: ADMIN_USER,
      name: 'E2E System Admin',
      password: ADMIN_PASS,
      recover: true
    });
  });

  test.afterAll(async () => {
    if (backendServer) {
      await backendServer.close();
      backendServer = null;
    }
  });

  test('Bare /wargame.html defaults to authoritative sign-in; A->B->A Switch Account, visible identity, reload & concurrent isolated contexts work', async ({ page, browser }) => {
    // 1. Bare /wargame.html (NO ?authority=remote!) defaults to Authoritative Server Sign-In!
    await page.goto(`/wargame.html?api=${encodeURIComponent(apiBaseUrl)}`);

    // Retired legacy overlay & legacy dev portal must NOT exist
    await expect(page.locator('#remote-authority-root')).toHaveCount(0);
    await expect(page.locator('#wgBtnDevPortal')).toHaveCount(0);

    // Authoritative login panel is visible by default (local form hidden)
    await expect(page.getByTestId('wg-remote-entry-panel')).toBeVisible();
    await expect(page.locator('#wgStartCampaignForm')).toBeHidden();
    await page.getByTestId('remote-login-email').fill(SEED_FIXTURE_ACCOUNTS.accountA.email);
    await page.getByTestId('remote-login-password').fill(SEED_FIXTURE_ACCOUNTS.accountA.password);
    await page.getByTestId('remote-login-submit').click();

    // Always displays account + campaign confirmation picker
    await expect(page.getByTestId('remote-campaign-picker')).toBeVisible();
    await expect(page.getByTestId('remote-user-badge')).toContainText('account_a@aethelgard.local');
    await page.getByTestId('remote-campaign-select').selectOption('camp_alpha_1');
    await page.getByTestId('remote-enter-campaign-btn').click();

    // REAL normal game workspace + persistent identity badges
    await expect(page.locator('#wgCampaignWorkspace')).toBeVisible();
    await expect(page.locator('#wgPanelCity')).toBeVisible();
    await expect(page.getByTestId('wg-authority-mode-badge')).toHaveText('SERVER');
    await expect(page.getByTestId('wg-header-identity-chip')).toContainText('player_a');
    await expect(page.getByTestId('wg-remote-workspace-bar')).toBeVisible();
    await expect(page.getByTestId('wg-remote-bar-user')).toContainText('account_a@aethelgard.local');
    await expect(page.getByTestId('wg-remote-bar-player-id')).toHaveText('player_a');

    // Queue a Hut as Account A -> appears in normal Build Queue sidebar
    await page.evaluate(() => { window.WargameApp.handleQueueBuilding(1, 'hut'); });
    await expect(page.locator('#wgPlayerBuildQueueSection')).toContainText('Hut');

    // Reload page -> auto-resumes same-tab authenticated campaign with persisted build queue
    await page.reload();
    await expect(page.locator('#wgCampaignWorkspace')).toBeVisible();
    await expect(page.getByTestId('wg-authority-mode-badge')).toHaveText('SERVER');
    await expect(page.locator('#wgPlayerBuildQueueSection')).toContainText('Hut');

    // Concurrent second isolated browser context (Account B) acts simultaneously without clobbering Account A!
    const ctxB = await browser.newContext();
    const pageB = await ctxB.newPage();
    try {
      await pageB.goto(`/wargame.html?api=${encodeURIComponent(apiBaseUrl)}`);
      await pageB.getByTestId('remote-login-email').fill(SEED_FIXTURE_ACCOUNTS.accountB.email);
      await pageB.getByTestId('remote-login-password').fill(SEED_FIXTURE_ACCOUNTS.accountB.password);
      await pageB.getByTestId('remote-login-submit').click();
      await expect(pageB.getByTestId('remote-campaign-picker')).toBeVisible();
      await pageB.getByTestId('remote-campaign-select').selectOption('camp_alpha_1');
      await pageB.getByTestId('remote-enter-campaign-btn').click();
      await expect(pageB.getByTestId('wg-remote-bar-player-id')).toHaveText('player_b');
      await expect(pageB.locator('#wgPlayerBuildQueueSection')).toHaveCount(0);
    } finally {
      await ctxB.close();
    }

    // Switch Account button inside Account A's workspace -> sign in as Account B -> back to Account A!
    await page.getByTestId('wg-remote-switch-account-btn').click();
    await expect(page.getByTestId('remote-login-form')).toBeVisible();
    await page.getByTestId('remote-login-email').fill(SEED_FIXTURE_ACCOUNTS.accountB.email);
    await page.getByTestId('remote-login-password').fill(SEED_FIXTURE_ACCOUNTS.accountB.password);
    await page.getByTestId('remote-login-submit').click();
    await expect(page.getByTestId('remote-campaign-picker')).toBeVisible();
    await page.getByTestId('remote-campaign-select').selectOption('camp_alpha_1');
    await page.getByTestId('remote-enter-campaign-btn').click();
    await expect(page.getByTestId('wg-remote-bar-user')).toContainText('account_b@aethelgard.local');
    await expect(page.getByTestId('wg-remote-bar-player-id')).toHaveText('player_b');
    await expect(page.locator('#wgPlayerBuildQueueSection')).toHaveCount(0);

    // Switch back to Account A -> Account A's persisted Hut queue is still intact!
    await page.getByTestId('wg-remote-switch-account-btn').click();
    await page.getByTestId('remote-login-email').fill(SEED_FIXTURE_ACCOUNTS.accountA.email);
    await page.getByTestId('remote-login-password').fill(SEED_FIXTURE_ACCOUNTS.accountA.password);
    await page.getByTestId('remote-login-submit').click();
    await expect(page.getByTestId('remote-campaign-picker')).toBeVisible();
    await page.getByTestId('remote-campaign-select').selectOption('camp_alpha_1');
    await page.getByTestId('remote-enter-campaign-btn').click();
    await expect(page.getByTestId('wg-remote-bar-player-id')).toHaveText('player_a');
    await expect(page.locator('#wgPlayerBuildQueueSection')).toContainText('Hut');
  });

  test('Player and Admin Operator sessions remain completely independent in the SAME browser context (Dev Console + /admin.html)', async ({ page, context }) => {
    await page.goto(`/wargame.html?api=${encodeURIComponent(apiBaseUrl)}`);
    await page.getByTestId('remote-login-email').fill(SEED_FIXTURE_ACCOUNTS.accountA.email);
    await page.getByTestId('remote-login-password').fill(SEED_FIXTURE_ACCOUNTS.accountA.password);
    await page.getByTestId('remote-login-submit').click();
    await expect(page.getByTestId('remote-campaign-picker')).toBeVisible();
    await page.getByTestId('remote-campaign-select').selectOption('camp_alpha_1');
    await page.getByTestId('remote-enter-campaign-btn').click();
    await expect(page.getByTestId('wg-remote-bar-player-id')).toHaveText('player_a');

    // Sign in as Admin Operator inside the Developer Console -> MUST NOT clobber Account A's player session!
    await page.click('#wgBtnDevConsole');
    await expect(page.getByTestId('dev-admin-auth-box')).toBeVisible();
    await page.getByTestId('dev-admin-username').fill(ADMIN_USER);
    await page.getByTestId('dev-admin-password').fill(ADMIN_PASS);
    await page.getByTestId('dev-admin-login-btn').click();
    await expect(page.getByTestId('dev-remote-tools-box')).toBeVisible();

    // Perform an audited grant -> refresh succeeds WITHOUT "No active campaign membership"!
    await page.getByTestId('dev-remote-grant-res').click();
    await expect(page.getByTestId('dev-remote-notice')).toContainText('Granted +1000 resources');
    await expect(page.getByTestId('wg-remote-workspace-error')).toBeHidden();

    // Open /admin.html in a second tab of the SAME context -> already authenticated as Admin!
    const adminTab = await context.newPage();
    await adminTab.goto(`/admin.html?api=${encodeURIComponent(apiBaseUrl)}`);
    await expect(adminTab.locator('#admin-logout-btn')).toBeVisible();

    // Sign out of Admin Console -> Account A's player session in tab 1 STILL works cleanly!
    await adminTab.click('#admin-logout-btn');
    await expect(adminTab.locator('#admin-login-form')).toBeVisible();
    await adminTab.close();

    // Close Dev Console and refresh player workspace -> still Account A, zero errors!
    await page.locator('#wgDevConsoleDrawer button', { hasText: /Close/i }).click();
    await page.getByTestId('remote-refresh-btn').click();
    await expect(page.getByTestId('wg-remote-bar-player-id')).toHaveText('player_a');
    await expect(page.getByTestId('wg-remote-workspace-error')).toBeHidden();
  });

  test('Server-down on default /wargame.html displays explicit error banner with zero silent fallback to local mode', async ({ page }) => {
    await page.goto('/wargame.html?api=http://127.0.0.1:3999');
    await expect(page.getByTestId('remote-error-banner')).toBeVisible();
    await expect(page.getByTestId('remote-error-banner')).toContainText('SERVER_UNREACHABLE');
    await expect(page.locator('#wgCampaignWorkspace')).toBeHidden();
  });

  test('Explicit ?authority=local opens Legacy Offline Prototype cleanly', async ({ page }) => {
    await page.goto('/wargame.html?authority=local');
    await expect(page.locator('#remote-authority-root')).toHaveCount(0);
    await expect(page.getByTestId('wg-btn-enter-remote-mode')).toBeVisible();
    await expect(page.locator('#wgStartCampaignForm')).toBeVisible();
  });
});
