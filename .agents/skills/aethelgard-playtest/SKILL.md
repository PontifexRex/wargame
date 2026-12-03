---
name: aethelgard-playtest
description: >-
  Project-local repeatable real-browser playtesting and Playwright regression workflow for Aethelgard. Covers local Vite dev/preview launch, isolated storage discipline, Dev Console scenario setup, stable selectors, canvas coordinate guidance, failure artifact triage, and human manual playtesting checklists.
---

# Aethelgard Real-Browser Playtesting & Regression Skill

This skill defines the repeatable, project-local real-browser verification workflow for **Aethelgard** using **Vite** (local dev & production preview) and **Playwright Test** (local Chromium).

> **Governance Expectation for Future Gameplay Increments:**
> Whenever a future gameplay feature, UI screen, progression system, or cross-context transition is implemented, the task plan and completion report MUST explicitly evaluate whether extensions are needed to:
> 1. **This skill** (new selectors, canvas mappings, setup recipes, or manual checks),
> 2. **The shared Developer Console** (`src/core/devConsole.js` — safe, non-destructive setup commands), and
> 3. **Automated browser scenarios** (`tests/e2e/*.spec.js` — real DOM/canvas interactions with meaningful assertions).
>
> Automated browser tests are the **repeatable regression baseline**; Antigravity browser inspection is optional exploratory tooling. Neither replaces human playtesting for visual polish, game feel, or balance.

---

## 1. Environment Launch & Local URLs

Always bind strictly to `127.0.0.1` / `localhost` (never public network interfaces). In PowerShell under Windows' default `Restricted` execution policy, invoke `npm.cmd` (or `node.exe`) rather than `npm.ps1`.

| Mode | Command | Wargame Entrypoint | Standalone Roguelike Entrypoint |
|---|---|---|---|
| **Vite Dev (Modern)** | `npm.cmd run dev` | `http://127.0.0.1:5173/` or `/wargame.html` | `http://127.0.0.1:5173/index.html` |
| **Vite Production Build** | `npm.cmd run build` → `npm.cmd run preview` | `http://127.0.0.1:4173/` or `/wargame.html` | `http://127.0.0.1:4173/index.html` |
| **Legacy Static Server** | `npm.cmd run serve:legacy` | `http://localhost:8080/` or `/wargame.html` | `http://localhost:8080/index.html` |

### Origin-Specific Save Isolation (`localStorage`)
Browsers scope `localStorage` strictly by **origin** (`scheme + host + port`):
- `http://127.0.0.1:5173`, `http://127.0.0.1:4173`, `http://localhost:8080`, and `file://` each maintain **separate** `localStorage` partitions.
- Known save keys (do **not** mutate owner saves in personal browser profiles):
  - `aethelgard_wargame_campaign_v1` (Wargame campaign save)
  - `aethelgard_save_v6` (Standalone Roguelike save, plus legacy `aethelgard_save_v5`..`v2` and `aethelgard_save` read fallbacks)
  - `aethelgard_bridge_handoff_v1` (Cross-engine bridge handoff envelope)
- **Playwright Isolation Rule:** Every Playwright test runs in a fresh `browser.newContext()` with an empty, disposable `localStorage`. Never point Playwright at a persistent user profile directory containing personal owner saves.

---

## 2. Running Automated Verification Suites

| Scope | Command | Notes |
|---|---|---|
| **Native Node Rule Suites (121 tests + fuzzer + UI smoke + static gates)** | `npm.cmd run test:rules` | Runs `src/test/cliRunner.js` (44 Roguelike) + `src/wargame/test/wargameCliRunner.js` (77 Wargame) in isolated in-memory storage. |
| **Legacy Chakra Parity** | `npm.cmd run verify:parity` (or `test:ps:chakra` + `test:wargame`) | Verifies legacy PowerShell/`chakra.dll` execution path and rebuilds tracked `dist/*.js` bundles. |
| **Playwright Real-Browser Suite (Vite Dev)** | `npm.cmd run test:e2e` | Launches isolated Vite dev server on `127.0.0.1:5173`, runs Chromium with `retries: 0`. |
| **Playwright Real-Browser Suite (Production `dist-web/`)** | `npm.cmd run build` then `npm.cmd run test:e2e:prod` | Launches `vite preview` on `127.0.0.1:4173` against `dist-web/`. |
| **Unified Modern Verification + Receipt** | `npm.cmd run verify:all` | Runs `test:rules` → `build` → `test:e2e` (dev) → `test:e2e:prod` (`dist-web/`) and writes `test-results/receipts/latest-receipt.{json,md}`. |
| **Full Milestone Acceptance (+ Legacy Parity)** | `npm.cmd run verify:full` | Runs `verify:all` + `verify:parity` and writes a combined milestone receipt. |
| **Single Spec / Headed Debugging** | `node ./node_modules/@playwright/test/cli.js test tests/e2e/campaign-city.spec.js --headed` | Useful for visually inspecting a single workflow during triage. |

> **Zero-Masking Policy:** Keep `retries: 0` in `playwright.config.js`. Never mask intermittent failures with retries, `.skip()`, or weakened assertions—reproduce and document root causes.

---

## 3. Scenario Setup Cookbook (Controlled Dev Console Commands)

Use existing legitimate Developer Console commands (opened via `#wgBtnDevConsole` or `#wgBtnDungeonDevConsole` → **Commands** tab → `#wgDevConsoleInput`) for repeatable precondition setup instead of mocking core gameplay loops:

| Goal | Existing Dev Console Command(s) | Context |
|---|---|---|
| List Controlled Scenario Presets | `scenario list` | Strategy |
| Training & Practice Hall Ready (Repeat-Safe) | `scenario run setup_training_guild` (Fighters Guild Lv1, min 200g/150w/150s, Trial Mage at city) | Strategy |
| Dungeon Entry Ready (Repeat-Safe) | `scenario run prepare_dungeon_entry` (eligible hero party positioned at valid discovered entrance, blocking guard cleared only if needed, party selected) | Strategy |
| Research Hub Ready (Repeat-Safe) | `scenario run setup_research_ready` (min 10 General RP, min 200 Gold) | Strategy |
| Grant Research Points | `rp grant rp_general 10` (or `rp_adventurer`, `rp_warrior`) | Strategy |
| Grant City Stockpiles | `resource gold 500`, `resource wood 300`, `resource stone 300` | Strategy |
| Recruit Playtest Hero | `recruit bruiser "Aldric"`, `recruit mage "Trial Mage"`, `recruit scout "Kael"` | Strategy |
| Advance Simulation Clock | `stepclock 35` (seconds) | Strategy |
| Grant Consumables / Gear | `grant buy_recall`, `grant buy_heal`, `grant buy_wep_1` | Strategy / Dungeon |
| Enter / Exit Real Dungeon | `dungeon enter`, `dungeon exit` | Strategy / Dungeon |
| Dungeon Tactical Helpers | `reveal`, `heal`, `spawn vault_crawler`, `floor 2` | Dungeon |
| Inspect Authoritative State & Command Boundary | `state`, `hero`, `heroes`, `rp list`, `training status` · Read-only browser check: `window.WargameApp.getCommandAuditLog()` · Negative privilege test: `window.WargameApp.dispatchPlayerCommand({ type: 'PRIV_ADJUST_RESOURCE', payload: { resourceId: 'gold', delta: 100 } })` (must return `PRIVILEGE_DENIED` with zero state mutation) | Any |

> **Zero Direct Browser State Setup Policy:** Always use `scenario run <presetId>` or existing Dev Console commands to establish browser test preconditions—never write direct `page.evaluate(...)` mutations to `WargameSimHost.state`. Reserve `page.evaluate(...)` for read-only invariant assertions and negative command-contract tests.
> **Server Deployment Note:** Local Dev Console, Dev Portal, and `allowPrivilegedCommands: true` are strictly local prototype affordances. In real server deployment (AT-F04+), privileged operations MUST be excluded from ordinary player hosts and enforced via server-derived admin sessions/roles and environment gates.

### Reproducible Seeds & Nondeterminism Notes
- Always pass an explicit campaign seed on the Title Screen (e.g., `STAR-7777` in `#wgInputSeedCode`) for repeatable overworld layouts.
- Procedural dungeon internals still call `Math.random()` until the AT-F02 deterministic RNG adapter lands; assert structural invariants (turn increments, HP/inventory changes, UI visibility, state persistence) rather than brittle hardcoded random coordinates.

---

## 4. Stable UI Selectors & Canvas Coordinate Mapping

### Stable Core Selectors (`wargame.html` & dynamic UI)
- **Title & Reload:** `#wgTitleScreenOverlay`, `#wgInputHouseName`, `#wgInputWorldName`, `#wgInputSeedCode`, `#wgContinueCampaignBox`, `button[data-action="continue-campaign"]`
- **Workspace & Views:** `#wgCampaignWorkspace`, `#wgHeaderHouseName`, `#wgHeaderPhaseBadge`, `#wgPanelOverworld`, `#wgPanelCity`, `#wgOverworldMapDock`, `#wgCityMapDock`
- **Unit & City Actions:** `#wgSelectedUnitCard button[data-action="found-city"]`, `button[data-action="select-plot"][data-plot-index="<n>"]`, `button[data-action="queue-building"][data-building-id="<id>"]`, `#wgBtnCityProjectionToggle`
- **Hubs & Console:** `#wgBtnResearchHub`, `#wgResearchModal`, `#wgResearchBody`, `#wgBtnTrainingHub`, `#wgTrainingModal`, `#wgTrainingBody`, `button[data-course-id="course_cleave"]`, `#wgBtnDevConsole`, `#wgDevConsoleDrawer`, `#wgDevConsoleTabs`, `#wgDevConsoleInput`, `#wgDevConsoleFeedback`
- **Dungeon & Practice Hall:** `#wgDungeonContextView`, `#wgPracticeHallBanner`, `#wgBtnPracticeTrialAbility`, `#wgPracticeTrialDetails`, `#wgBtnDungeonSkill`, `#wgDungeonSkillCard`, `#wgDungeonTurnText`, `#wgDungeonLog`, `#wgBtnDungeonInventory`, `#wgBtnDungeonRecall`, `#wgBtnDungeonExit`, `button[data-action="enter-dungeon"]`

### Canvas Coordinate Mapping Guidance
- **Overworld Canvas (`#wgOverworldCanvas`):** Logical size `672 x 480` px. Use `locator.boundingBox()` and scale logical `(x, y)` coordinates by `(box.width / 672, box.height / 480)` before dispatching `page.mouse.click(box.x + scaledX, box.y + scaledY)`.
- **Tactical Dungeon Canvas (`#dungeonCanvas`):** Logical size `672 x 480` px rendering a `21 x 15` tile scrolling viewport (`32 x 32` px per logical tile). Tile center `(col, row)` maps to logical pixel `((col + 0.5) * 32, (row + 0.5) * 32)`, scaled by `(box.width / 672, box.height / 480)`.
- Prefer real directional buttons (`button[title="Move East [D]"]`, etc.) or keyboard keys (`W/A/S/D`, `Space`, `Q`, `R`, `E`) for deterministic turn stepping, and canvas clicks when specifically testing spatial click/hover mechanics.

---

## 5. Failure Artifacts & Cleanup

- **On Failure:** Playwright automatically captures full-page screenshots and interactive traces into `test-results/` and generates an HTML summary in `playwright-report/`.
- **Inspecting a Trace:** `node ./node_modules/@playwright/test/cli.js show-trace test-results/<test-folder>/trace.zip`
- **Cleanup:** `test-results/`, `playwright-report/`, and `dist-web/` are ignored via `.gitignore`. Never commit generated reports, screenshots, traces, or browser caches.

---

## 6. Human Manual Verification Checklist

Automated checks verify functional wiring, zero uncaught errors, and local asset loading—they do **not** validate visual polish, typography legibility, responsiveness, or gameplay feel. Before accepting a milestone, manually verify in a real browser:

- [ ] **Visual & Font Fidelity:** `Cinzel` display headers, `Inter` body copy, and `JetBrains Mono` numeric/HUD text render crisply with no layout clipping or broken contrast.
- [ ] **Zero External Asset Reliance:** Browser DevTools → Network tab shows **0** requests to `cdn.tailwindcss.com`, `fonts.googleapis.com`, or `fonts.gstatic.com` under Vite dev/preview.
- [ ] **City & Overworld Flow:** Found city, construct/upgrade a building, switch between Isometric/Grid City view and Overworld smoothly.
- [ ] **Research & Training / Practice Hall:** Grant RP or accrue naturally, start research, enroll a hero course, enter Practice Hall, use the explicit `Use [Ability]` control without altering Quick Slot 1, and verify clean exit/reload.
- [ ] **Dungeon Round-Trip:** Enter a dungeon with an eligible hero, move/fight/inspect/manage inventory, return to strategy via stairs or Recall Scroll, and verify hero inventory/progression persists after reload.
- [ ] **Owner Save Safety:** Existing saves on your regular origin remain untouched and load cleanly.
