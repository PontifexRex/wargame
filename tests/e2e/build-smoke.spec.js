import { test, expect } from './helpers/fixtures.js';

test.describe('Entrypoint Smoke, Local Assets & Non-Exposure Guards', () => {
  test('wargame.html boots with local Tailwind CSS, local Fontsource fonts, and zero external requests', async ({ page }) => {
    await page.goto('/wargame.html?authority=local');
    await expect(page.locator('#wgTitleScreenOverlay')).toBeVisible();

    const styleCheck = await page.evaluate(async () => {
      await document.fonts.ready;
      const loadedFamilies = Array.from(document.fonts)
        .filter((f) => f.status === 'loaded')
        .map((f) => f.family.replace(/['"]/g, ''));
      const bodyBg = getComputedStyle(document.body).backgroundColor;
      const hasLegacyCdnScript = Boolean(document.querySelector('script[src*="cdn.tailwindcss.com"]'));
      const hasGoogleFontsLink = Boolean(document.querySelector('link[href*="fonts.googleapis.com"]'));
      return { bodyBg, loadedFamilies, hasLegacyCdnScript, hasGoogleFontsLink };
    });

    expect(styleCheck.hasLegacyCdnScript).toBe(false);
    expect(styleCheck.hasGoogleFontsLink).toBe(false);
    expect(styleCheck.bodyBg).toBe('rgb(8, 11, 17)');
    expect(styleCheck.loadedFamilies.some((f) => /Inter/i.test(f))).toBe(true);
    expect(styleCheck.loadedFamilies.some((f) => /Cinzel/i.test(f))).toBe(true);
  });

  test('index.html (Standalone Roguelike) boots cleanly with local CSS & zero external requests', async ({ page }) => {
    await page.goto('/index.html');
    await expect(page.locator('header h1')).toContainText('AETHELGARD');

    const rlCheck = await page.evaluate(() => {
      const bodyBg = getComputedStyle(document.body).backgroundColor;
      const hasApi = Boolean(window.Aethelgard && typeof window.Aethelgard.evaluateSelfTests === 'function');
      const hasLegacyCdnScript = Boolean(document.querySelector('script[src*="cdn.tailwindcss.com"]'));
      return { bodyBg, hasApi, hasLegacyCdnScript };
    });

    expect(rlCheck.hasApi).toBe(true);
    expect(rlCheck.hasLegacyCdnScript).toBe(false);
    expect(rlCheck.bodyBg).toBe('rgb(8, 11, 17)');
  });

  test('blocks design docs, agent skills, scripts, env files, and package metadata from being served', async ({ request }) => {
    const forbiddenPaths = [
      '/Game%20Design/README.md',
      '/Game%20Design/00_Master_Index.md',
      '/.agents/skills/verification-runner/SKILL.md',
      '/scripts/test.ps1',
      '/package.json',
      '/package-lock.json',
      '/.env',
      '/AGENTS.md'
    ];
    for (const p of forbiddenPaths) {
      const res = await request.get(p);
      expect(res.status(), `Expected 404 for forbidden path ${p}, got ${res.status()}`).toBe(404);
    }
  });
});
