Aethelgard: The Starfall Vaults

Current Build: v0.9.3-dungeon-march (Real-Time Overworld Dungeon March, Wandering Hostiles & Cross-Engine Transition Pipeline)

Architecture: Modular ES6 architecture (src/) + compiled file:// bundle (dist/bundle.js) / HTML5 Canvas 2D / Tailwind CSS

Genre: Turn-Based Tactical Grid Roguelike & Subterranean Mining RPG

1. Lore & Premise

Three centuries ago, the astral meteor Vespera tore through the heavens and shattered the subterranean vaults beneath Oakhaven, mutating the ancient dwarven masonry into an ever-shifting abyss of living star-ore and eldritch guardians.

As a sworn operative of the Grand Guild of Aethelgard, you descend into regional subterranean realms and custom-chartered ruins to harvest cosmic minerals, recover Star-Forged Relics, and slay abyssal titans. Because of the Guild's Vanguard Recovery Pact, you cannot die permanently—if your health reaches zero, Guild Scouts drag you back to the surface hearth. You retain your character level, trained talents, equipped 6-slot loadout, and everything stored in your Banked Guild Vault, forfeiting only the unbanked loot carried in your Expedition Pack during that descent.

2. Core Gameplay Pillars

Exploration-Scale Maps & Scrolling Tactical Camera: Floors span from Small Outposts (48x36) and Standard Delves (80x60) up to Sprawling Labyrinths (128x96), Colossal Megadungeons (192x144), and custom Width x Height dimensions, rendered through a crisp 21x15 frustum-culled viewport with Bresenham wall line-of-sight.

Multi-Dungeon Expedition Atlas & Custom Charters: Switch between persistent Regional Dungeons (The Starfall Vaults, Sunken Copper Quarry, Whispering Mycelium Labyrinth, Citadel of the Fallen Star) or chart custom expeditions with independent monster rosters, mineral seam tables, layout architectures, and floor depths—compressed automatically via lossless RLE.

Dual-Economy Extraction Loop:

Expedition Pack (At Risk): Ores, uncut Astral Gems, and equipment looted during a run sit in your pack.

Banked Guild Vault (Safe): Returning to the surface via Floor 1 Ascending Stairs (<) or an Astral Recall Scroll ([R]) banks all ores and uncut Astral Gems into your Vault Reserves, moves unequipped gear into the Vault Armory, appraises trade relics into Gold, and pays out completed Guild Notice Board contracts. (Note: No elevator/lift shortcuts exist by design).

Persistent Procedural Dungeons (dungeons[id].floors[depth]): Every dungeon's floor layouts, mined walls, opened chests, channeled shrines, disarmed traps, and slain monsters persist independently across runs—even if you are defeated—until explicitly re-charted or abandoned in the Guild Expedition Atlas.

Dual-Cost Guild Research, Lapidary & Bounties: Upgrading Guild capabilities requires both Banked Gold and Mined Minerals, while Rare/Epic/Relic gear can be socketed with Astral Gems at the Lapidary Bench.

3. Controls Reference

| Input | Action | Context |
| W, A, S, D or Arrow Keys | Move / Bump-Attack Monster / Mine Wall Vein / Open Chest / Channel Shrine / Disarm Spotted Trap | Dungeon |
| Click Adjacent Tile | Move / Attack / Mine / Open Chest / Channel Shrine / Disarm Spotted Trap | Dungeon |
| Click Distant Explored Tile / Minimap | Safe BFS Auto-Walk (halts immediately on hostile sight, spotted trap, or damage) | Dungeon |
| M | Toggle Full-Floor Cartographer's Survey Map Overlay (with click-to-travel) | Dungeon / Guild |
| Q | Execute Class Tactical Skill | Dungeon |
| H | Quaff Healing Tonic ($+45\%$ Max HP & cures Bleed/Poison) | Dungeon |
| R | Read Astral Recall Scroll (Instant safe extraction to Guild) | Dungeon |
| E or Click Player Tile | Use Ascending (<) or Descending (>) Stairs (or cancel active Auto-Walk) | Dungeon |
| Space | Wait 1 Turn (triggers passive regen & advances enemy AI) | Dungeon |
| Mouse Hover | Inspect Tile, Ore Vein, Shrine, Spotted Trap, or Visible Monster in Tactical Scanner | Dungeon |

4. Repository Documentation Map

To support multi-agent development and seamless context handoffs across chat sessions, this repository uses a modular specification suite under `docs/`:

- `README.md` (This file): Project overview, core loop, controls, and Git workflow.
- `GEMINI.md` & `AGENTS.md`: Antigravity workspace architecture map, 8 Golden Rules, and operational guardrails.
- `docs/architecture.md`: Master gameState JSON schema, save migration contract, sandboxed state injection pattern, and procedural generation invariants.
- `docs/game_design_spec.md`: Exact mathematical formulas, 5 class definitions, 6-slot equipment & affix tables, 6 mineral veins, 6 dual-cost research trees, and boss mechanics.
- `docs/agentic_workflow.md` & `docs/agentic_workflow_roadmap.md`: Living architecture diagrams and staged maturity roadmap for agentic development.
- `CHANGELOG.md`: Complete verified release history and changelog following Keep a Changelog standards.
- `docs/roadmap.md`: Strategic vision, design pillars, and upcoming milestone roadmap across Tracks B, C, and D.
- `docs/adr/`: Architecture Decision Records (`ADR-0001` through `ADR-0006`).

5. Local Development, Build & Verification Toolchain (AT-F01)

### Prerequisites & Host Environment
- **Node.js:** Supported LTS (`v24.x`, verified on `v24.22.3` with `npm 11.19.1`).
- **PowerShell Execution Policy Note:** Do **not** alter Windows global PowerShell execution policy. Under default `Restricted` policy, invoke `npm.cmd` and `npx.cmd` (or `node`) instead of `npm.ps1`.
- **Clean Reproducible Install:**
  ```powershell
  npm.cmd ci
  npx.cmd playwright install chromium
  ```
  *(Playwright downloads Chromium into the user-local Playwright browser cache outside the repository.)*

### Local Application URLs & Origin-Specific Save Behavior
All development and preview servers bind strictly to `127.0.0.1` / `localhost` (never public network interfaces):

| Mode | Command | Wargame Entrypoint | Standalone Roguelike Entrypoint |
|---|---|---|---|
| **Vite Dev (Modern — Local CSS & Local Fontsource Fonts)** | `npm.cmd run dev` | `http://127.0.0.1:5173/` or `/wargame.html` | `http://127.0.0.1:5173/index.html` |
| **Vite Production Build (`dist-web/`)** | `npm.cmd run build` then `npm.cmd run preview` | `http://127.0.0.1:4173/` or `/wargame.html` | `http://127.0.0.1:4173/index.html` |
| **Legacy Static Server (Retained Through Acceptance)** | `npm.cmd run serve:legacy` | `http://localhost:8080/` or `/wargame.html` | `http://localhost:8080/index.html` |

**Browser-Origin Save Isolation (`localStorage`):**
- Browsers partition `localStorage` by **exact origin** (`scheme + host + port`). Saves created on `http://localhost:8080`, `http://127.0.0.1:5173`, `http://127.0.0.1:4173`, and `file://` are stored independently and do **not** overwrite or migrate one another.
- Existing player/owner saves (`aethelgard_wargame_campaign_v1`, `aethelgard_save_v6`, `aethelgard_bridge_handoff_v1`) are never modified by automated test suites: Node rule runners use ephemeral in-memory storage, and Playwright tests run in fresh isolated browser contexts.

### Automated Verification Commands & Milestone Receipts (AT-F02E)

1. **Native Node Rule Suites (124 Named Self-Tests + Chaos Fuzzer + Headless UI Smoke + Static Gates):**
   ```powershell
   npm.cmd run test:rules
   # Or individually:
   npm.cmd run test:rules:roguelike
   npm.cmd run test:rules:wargame
   ```
2. **Legacy Chakra Parity Suites (Retained Until Retirement Approval):**
   ```powershell
   npm.cmd run verify:parity   # Runs scripts/test.ps1 -Chakra + scripts/test-wargame.ps1 with receipt
   # Or individually:
   npm.cmd run test:ps:chakra
   npm.cmd run test:wargame
   ```
   *(Note: Legacy Chakra runners rebuild tracked `dist/bundle.js` and `dist/wargame-bundle.js`. Tracked legacy `dist/*.js` remain separate from Vite's `dist-web/` production output.)*
3. **Vite Production Build (`dist-web/`):**
   ```powershell
   npm.cmd run build
   ```
   Outputs player-facing assets only to `dist-web/`. Design docs (`Game Design/`), agent skills (`.agents/`), scripts, test suites, and environment files are excluded from `dist-web/` and blocked from dev/preview HTTP serving.
4. **Consolidated Verification & Automated Receipts (`scripts/verify.mjs`, `retries: 0`):**
   ```powershell
   npm.cmd run verify:fast     # Fast inner loop: Native Node rules only (NOT full acceptance)
   npm.cmd run verify:all      # Modern full gate: test:rules -> build -> test:e2e (dev) -> test:e2e:prod (dist-web/); does NOT rebuild dist/*.js
   npm.cmd run verify:parity   # Explicit legacy Chakra parity (Windows PowerShell; rebuilds dist/*.js)
   npm.cmd run verify:full     # Full milestone acceptance: verify:all + verify:parity
   ```
   Each run writes a machine-readable JSON receipt (`test-results/receipts/latest-receipt.json`), concise Markdown summary (`test-results/receipts/latest-receipt.md`), and per-step logs (`test-results/receipts/logs/*.log`) strictly inside gitignored `test-results/`. Any missing prerequisite (e.g. missing `node_modules` or non-Windows host for Chakra) fails closed with a nonzero exit code and diagnostic message.

### Project-Local Agent Skills
- `.agents/skills/aethelgard-engineering/SKILL.md`: Engineering discipline, subtraction ladder, risk-based independent review policy, model budget guidance, and consolidated verification/receipt workflow.
- `.agents/skills/aethelgard-playtest/SKILL.md`: Repeatable Playwright real-browser workflow, Dev Console scenario setup, stable selectors, canvas coordinate guidance, and manual playtesting checklist.

### Common Command Boundary, Authority & State Seams (AT-F02.1 / AT-F02.2)
- Strategic, tactical dungeon/Practice Hall, and privileged dev/scenario operations share a common command contract (`src/core/commandContract.js`, `src/core/appCommandRouter.js`, `src/engine/dungeonCommandBus.js`, `src/core/privilegedCommands.js`, `src/core/scenarioService.js`) that separates untrusted requests from trusted host-derived context (`accountId`, `actor`, `campaignId`, verified `memberships`).
- Authoritative runtime seams (`src/core/hostRuntime.js` — injectable clock/RNG/IDs/storage), read-only allowlisted visibility projections (`src/core/stateProjection.js` — overworld/city/dungeon), and lightweight host capability flags (`src/core/featureFlags.js`) decouple simulation from browser globals and prepare AT-F03/AT-F04. Standalone `index.html` remains an isolated local-only legacy entrypoint.
- Controlled repeat-safe scenario presets are exposed via the Developer Console (`scenario list`, `scenario run setup_training_guild`, `scenario run prepare_dungeon_entry`, `scenario run setup_research_ready`) so Playwright tests and manual playtests never mutate browser state directly.
- **Important Security Boundary Notice:** Local prototype developer controls (`Dev Console`, `Dev Portal`, `allowPrivilegedCommands: true`, `dev_tools_enabled`) are strictly local development seams, **not** server security. Real server deployment (AT-F04+) must derive identity server-side, disable `allowPrivilegedCommands` on ordinary player endpoints, add per-player fog storage/event filtering, and exclude dev-only UI affordances from player-facing production builds.

### Playable Graphics Feasibility Seam (AT-F03 / AG-01.4)
- **Default Renderer:** Canvas 2D remains the default and automatic fallback (`experimental_renderer_seam: false`). Legacy Chakra/`file://` bundles (`dist/bundle.js`, `dist/wargame-bundle.js`) contain zero Three.js code because `three@0.187.0` is lazy-loaded strictly through the Vite-only entrypoint (`src/wargame/viteEntry.js`).
- **Local Experimental Toggle:** In Vite dev (`npm.cmd run dev`), enable the host seam via `window.WargameApp.handleSetExperimentalRendererSeam(true)` to show the bottom-left **AT-F03 Renderer** bar and switch live between `Canvas 2D`, `Three 2.5D Sprite`, and `Three 3D GLB` (or run the matched 25/100/500-object benchmark via `⏱ Bench` / `window.WargameApp.runExperimentalRendererBenchmark()`).
- **Dev-Only Prototype Asset Bridge:** Local prototype assets (`AG-01.3` GLBs/sprites and `UAL1_Standard.glb`) are served exclusively by loopback Vite dev middleware at `/__proto_assets__/*` with canonical `realpathSync` containment and zero host-path exposure. Production preview (`vite preview`) strictly returns `404` for `/__proto_assets__/*`, and `dist-web/` contains zero `.glb` or prototype-only assets.

### Test Artifacts & Playtesting Workflow
- Generated artifacts (`dist-web/`, `test-results/`, `playwright-report/`, `node_modules/`) are excluded from Git via `.gitignore`.
- On failure, Playwright writes screenshots and interactive traces into `test-results/` and HTML summaries into `playwright-report/`.
- See `.agents/skills/aethelgard-playtest/SKILL.md` for the reusable Aethelgard playtesting workflow, Dev Console setup recipes, stable selectors, canvas coordinate mapping, and human manual verification checklist. Future gameplay increments must evaluate updates to that skill, the Developer Console, and `tests/e2e/`.

### Targeted Rollback Procedure
Never use blanket `git checkout -- .`, `git reset`, or `git clean` when rolling back toolchain changes. To revert AT-F01 files selectively while preserving `Game Design/` and existing saves:
1. Restore modified tracked files individually by path (`package.json`, `index.html`, `wargame.html`, `scripts/test.ps1`, `src/test/cliRunner.js`, `src/test/selfTest.js`, `src/wargame/test/wargameSelfTest.js`, `README.md`).
2. Remove only the AT-F01 untracked files/directories (`.gitignore`, `package-lock.json`, `vite.config.js`, `tailwind.config.js`, `postcss.config.js`, `styles/tailwind.css`, `playwright.config.js`, `playwright.prod.config.js`, `src/test/nodeHarness.js`, `src/wargame/test/wargameCliRunner.js`, `tests/e2e/`, `.agents/skills/aethelgard-playtest/`, `node_modules/`, `dist-web/`, `test-results/`, `playwright-report/`).
3. Legacy `scripts/serve.ps1`, `scripts/build.ps1`, `scripts/test.ps1`, `scripts/test-wargame.ps1`, and tracked `dist/*.js` remain operational throughout.

### Known Limitations
- Procedural dungeon generators still use `Math.random()` until deterministic RNG adapters are introduced (AT-F02); tests assert structural invariants and do not hide flakes via retries.
- `index.html` contains a pre-existing mojibake character sequence on the legacy header World Map link (`parse5` emits a non-fatal control-character warning during `vite build`).
- Automated browser tests validate wiring, invariants, zero external requests, and zero uncaught errors—not final art quality, typography aesthetics, or gameplay balance.
