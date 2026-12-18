// Real-Browser Playwright E2E for Administration Console (ADM-01B)
// Exercises real admin.html UI against live Fastify + real PostgreSQL (aethelgard_test).

import { test, expect } from '@playwright/test';
import { createAethelgardServer } from '../../server/index.js';
import { seedFixtures, SEED_FIXTURE_ACCOUNTS } from '../../server/fixtures/seed.js';
import { bootstrapAdminAccount } from '../../server/cli/adminBootstrap.js';

const ADMIN_E2E_PORT = 3325;
const E2E_ADMIN_USERNAME = 'admin';
const E2E_ADMIN_PASS = 'dev';

let backendServer = null;
let apiBaseUrl = `http://127.0.0.1:${ADMIN_E2E_PORT}`;

test.describe('ADM-01B Secure Administration Console Browser E2E', () => {
  test.beforeAll(async () => {
    backendServer = await createAethelgardServer({
      useTestDb: true,
      port: ADMIN_E2E_PORT,
      startScheduler: false,
      logger: false
    });
    apiBaseUrl = await backendServer.start();
    await seedFixtures({ pool: backendServer.pool, auth: backendServer.auth, reset: true });
    await bootstrapAdminAccount({
      pool: backendServer.pool,
      auth: backendServer.auth,
      username: E2E_ADMIN_USERNAME,
      name: 'E2E System Admin',
      password: E2E_ADMIN_PASS,
      recover: true
    });
  });

  test.afterAll(async () => {
    if (backendServer) {
      await backendServer.close();
      backendServer = null;
    }
  });

  test('Normal player is denied from admin console; admin completes full disposable account lifecycle & audit verification', async ({ page }) => {
    const adminUrl = `/admin.html?api=${encodeURIComponent(apiBaseUrl)}`;
    await page.goto(adminUrl);

    // 1. Normal player denied (403 ADMIN_FORBIDDEN)
    await expect(page.getByTestId('admin-login-form')).toBeVisible();
    await expect(page.getByTestId('admin-login-username')).toHaveAttribute('autocomplete', 'username');
    await expect(page.getByTestId('admin-login-password')).toHaveAttribute('autocomplete', 'current-password');
    await page.getByTestId('admin-login-username').fill(SEED_FIXTURE_ACCOUNTS.accountA.email);
    await page.getByTestId('admin-login-password').fill(SEED_FIXTURE_ACCOUNTS.accountA.password);
    await page.getByTestId('admin-login-submit').click();
    await expect(page.getByTestId('admin-error-banner')).toContainText('ADMIN_FORBIDDEN');
    await expect(page.getByTestId('admin-overview-section')).toHaveCount(0);

    // 2. Bootstrapped administrator signs in with short username ("admin") + short local dev password ("dev")
    await page.getByTestId('admin-login-username').fill(E2E_ADMIN_USERNAME);
    await page.getByTestId('admin-login-password').fill(E2E_ADMIN_PASS);
    await page.getByTestId('admin-login-submit').click();
    await expect(page.getByTestId('admin-user-badge')).toContainText(E2E_ADMIN_USERNAME);
    await expect(page.getByTestId('admin-overview-section')).toBeVisible();

    // 2b. Verify persistent authenticated session survives browser reload!
    await page.reload();
    await expect(page.getByTestId('admin-user-badge')).toContainText(E2E_ADMIN_USERNAME);
    await expect(page.getByTestId('admin-overview-section')).toBeVisible();

    // 3. Navigate to Accounts -> wait for accounts table load -> create disposable account
    await page.getByTestId('admin-tab-accounts').click();
    await expect(page.getByTestId('admin-accounts-section')).toBeVisible();
    await expect(page.getByTestId('admin-accounts-section')).toContainText(E2E_ADMIN_USERNAME);
    const dispEmail = `e2e_disp_${Date.now()}@aethelgard.local`;
    await page.getByTestId('admin-create-name').fill('E2E Disposable');
    await page.getByTestId('admin-create-email').fill(dispEmail);
    await page.getByTestId('admin-create-password').fill('DisposablePass!1');
    await page.getByTestId('admin-create-submit').click();

    await expect(page.getByTestId('admin-account-detail')).toBeVisible();
    await expect(page.getByTestId('admin-account-detail')).toContainText(dispEmail);

    // 4. Edit profile
    await page.getByTestId('admin-edit-name').fill('E2E Renamed');
    await page.getByTestId('admin-edit-submit').click();
    await expect(page.getByTestId('admin-account-detail')).toContainText('E2E Renamed');

    // 5. Reset password
    await page.getByTestId('admin-reset-new-password').fill('ResetNewPass!2026');
    await page.getByTestId('admin-reset-submit').click();
    await expect(page.getByTestId('admin-notice-banner')).toContainText('Password reset succeeded');

    // 6. Disable & Reactivate
    await page.getByTestId('admin-disable-btn').click();
    await expect(page.getByTestId('admin-detail-status')).toContainText('disabled');
    await page.getByTestId('admin-reactivate-btn').click();
    await expect(page.getByTestId('admin-detail-status')).toContainText('active');

    // 7. Delete eligible disposable account
    await page.getByTestId('admin-delete-confirm-email').fill(dispEmail);
    await page.getByTestId('admin-delete-submit').click();
    await expect(page.getByTestId('admin-notice-banner')).toContainText('permanently deleted');

    // 8. Inspect Audit History -> verify admin.account.delete recorded
    await page.getByTestId('admin-tab-audit').click();
    await expect(page.getByTestId('admin-audit-section')).toContainText('admin.account.delete');

    // 9. Sign out clears caches & returns to login
    await page.getByTestId('admin-logout-btn').click();
    await expect(page.getByTestId('admin-login-form')).toBeVisible();
    await expect(page.getByTestId('admin-audit-section')).toHaveCount(0);
  });

  test('ADM-01C: Admin inspects campaign, pauses/resumes clock, checks monitoring diagnostics, and verifies audit log', async ({ page }) => {
    const adminUrl = `/admin.html?api=${encodeURIComponent(apiBaseUrl)}`;
    await page.goto(adminUrl);

    // Sign in as bootstrapped admin
    await page.getByTestId('admin-login-username').fill(E2E_ADMIN_USERNAME);
    await page.getByTestId('admin-login-password').fill(E2E_ADMIN_PASS);
    await page.getByTestId('admin-login-submit').click();
    await expect(page.getByTestId('admin-overview-section')).toBeVisible();

    // Open Campaigns tab & inspect camp_alpha_1
    await page.getByTestId('admin-tab-campaigns').click();
    await expect(page.getByTestId('admin-campaigns-section')).toBeVisible();
    await expect(page.getByTestId('admin-campaign-row-camp_alpha_1')).toBeVisible();
    await page.getByTestId('admin-inspect-campaign-camp_alpha_1').click();
    await expect(page.getByTestId('admin-campaign-detail')).toBeVisible();
    await expect(page.getByTestId('admin-campaign-detail-status')).toContainText('RUNNING');
    await expect(page.getByTestId('admin-campaign-sim-time')).toBeVisible();

    // Pause campaign
    await page.getByTestId('admin-clock-reason').fill('E2E pause check');
    await page.getByTestId('admin-pause-campaign-btn').click();
    await expect(page.getByTestId('admin-campaign-detail-status')).toContainText('PAUSED');
    await expect(page.getByTestId('admin-notice-banner')).toContainText('paused');

    // Resume campaign
    await page.getByTestId('admin-clock-reason').fill('E2E resume check');
    await page.getByTestId('admin-resume-campaign-btn').click();
    await expect(page.getByTestId('admin-campaign-detail-status')).toContainText('RUNNING');
    await expect(page.getByTestId('admin-notice-banner')).toContainText('resumed');

    // Open Monitoring tab and verify DB & worker diagnostics
    await page.getByTestId('admin-tab-monitoring').click();
    await expect(page.getByTestId('admin-monitoring-section')).toBeVisible();
    await expect(page.getByTestId('admin-diag-db')).toContainText('connected');
    await expect(page.getByTestId('admin-diag-worker')).toBeVisible();
    await expect(page.getByTestId('admin-diag-overall')).toBeVisible();

    // Verify audit entries recorded for pause & resume
    await page.getByTestId('admin-tab-audit').click();
    await expect(page.getByTestId('admin-audit-section')).toContainText('admin.campaign.pause');
    await expect(page.getByTestId('admin-audit-section')).toContainText('admin.campaign.resume');
  });

  test('Backend outage displays explicit SERVER_UNREACHABLE banner with zero fallback', async ({ page }) => {
    await page.goto('/admin.html?api=http%3A%2F%2F127.0.0.1%3A39998');
    await expect(page.getByTestId('admin-error-banner')).toBeVisible({ timeout: 8000 });
    await expect(page.getByTestId('admin-error-banner')).toContainText('SERVER_UNREACHABLE');
  });
});
