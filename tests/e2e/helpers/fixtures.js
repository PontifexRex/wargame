import { test as base, expect } from '@playwright/test';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);

/**
 * Shared Playwright fixture for Aethelgard real-browser tests:
 * - Fresh isolated browser context per test (disposable localStorage; never touches owner saves)
 * - Fails automatically on uncaught pageerror, console.error, failed local requests,
 *   or any unexpected external network request (verifies zero Tailwind CDN / Google Fonts reliance).
 */
export const test = base.extend({
  guard: [async ({ page }, use) => {
    const pageErrors = [];
    const consoleErrors = [];
    const consoleWarnings = [];
    const externalRequests = [];
    const failedRequests = [];

    page.on('pageerror', (err) => {
      pageErrors.push(err && err.stack ? err.stack : String(err));
    });

    page.on('console', (msg) => {
      const type = msg.type();
      const text = msg.text();
      if (type === 'error') {
        consoleErrors.push(text);
      } else if (type === 'warning') {
        consoleWarnings.push(text);
      }
    });

    page.on('request', (req) => {
      try {
        const u = new URL(req.url());
        if ((u.protocol === 'http:' || u.protocol === 'https:') && !LOCAL_HOSTS.has(u.hostname)) {
          externalRequests.push(req.url());
        }
      } catch (_) {
        // Ignore data:/blob: URLs
      }
    });

    page.on('requestfailed', (req) => {
      const errText = req.failure() ? req.failure().errorText : 'failed';
      // Ignore navigation aborts triggered by intentional page.reload()
      if (errText === 'net::ERR_ABORTED') return;
      failedRequests.push(`${req.method()} ${req.url()} (${errText})`);
    });

    const guardApi = { pageErrors, consoleErrors, consoleWarnings, externalRequests, failedRequests };
    await use(guardApi);

    expect(pageErrors, `Unexpected uncaught pageerror(s):\n${pageErrors.join('\n')}`).toEqual([]);
    expect(consoleErrors, `Unexpected console.error(s):\n${consoleErrors.join('\n')}`).toEqual([]);
    expect(externalRequests, `Unexpected external runtime request(s):\n${externalRequests.join('\n')}`).toEqual([]);
    expect(failedRequests, `Unexpected failed request(s):\n${failedRequests.join('\n')}`).toEqual([]);
  }, { auto: true }]
});

export { expect };

export async function startNewCampaign(page, opts = {}) {
  const houseName = opts.houseName || 'House Vanguard';
  const worldName = opts.worldName || 'Starfall Frontier';
  const seedCode = opts.seedCode || 'STAR-7777';

  await page.goto('/wargame.html?authority=local');
  await expect(page.locator('#wgTitleScreenOverlay')).toBeVisible();
  await page.fill('#wgInputHouseName', houseName);
  await page.fill('#wgInputWorldName', worldName);
  await page.fill('#wgInputSeedCode', seedCode);
  await page.click('#wgTitleScreenOverlay form button[type="submit"]');

  await expect(page.locator('#wgTitleScreenOverlay')).toBeHidden();
  await expect(page.locator('#wgCampaignWorkspace')).toBeVisible();
  await expect(page.locator('#wgOverworldCanvas')).toBeVisible();
}

export async function foundCity(page) {
  const foundBtn = page.locator('#wgSelectedUnitCard button[data-action="found-city"]');
  await expect(foundBtn).toBeVisible();
  await expect(foundBtn).toBeEnabled();
  await foundBtn.click();
  await expect(page.locator('#wgHeaderPhaseBadge')).toContainText(/Phase II/i);
}

export async function openDevConsoleTerminal(page) {
  const drawer = page.locator('#wgDevConsoleDrawer');
  const isVisible = await drawer.isVisible();
  if (!isVisible) {
    const dngView = page.locator('#wgDungeonContextView');
    if (await dngView.isVisible()) {
      await page.click('#wgBtnDungeonDevConsole');
    } else {
      await page.click('#wgBtnDevConsole');
    }
    await expect(drawer).toBeVisible();
  }
  const termTab = page.locator('#wgDevConsoleTabs button', { hasText: /Commands/i });
  await expect(termTab).toBeVisible();
  await termTab.click();
  await expect(page.locator('#wgDevConsoleTerminalSection')).toBeVisible();
}

export async function runDevCommand(page, cmd) {
  await openDevConsoleTerminal(page);
  const input = page.locator('#wgDevConsoleInput');
  await input.fill(cmd);
  await page.locator('#wgDevConsoleTerminalSection button', { hasText: /^Run$/ }).click();
  const feedback = page.locator('#wgDevConsoleFeedback');
  await expect(feedback).not.toBeEmpty();
  return (await feedback.textContent()) || '';
}

export async function closeDevConsole(page) {
  const drawer = page.locator('#wgDevConsoleDrawer');
  if (await drawer.isVisible()) {
    await drawer.locator('button', { hasText: /Close/i }).click();
    await expect(drawer).toBeHidden();
  }
}
