# Agent Operational Playbook — Antigravity & AI Pair Programming

This document defines the working standards, safety protocols, and operational guardrails for AI agents working on **Aethelgard: The Starfall Vaults**.

---

## 1. Operating Mindset: Zero Regressions

Aethelgard has reached milestone `v0.6.0-inc6` with 22 automated self-tests ensuring rock-solid game stability. 
When executing changes:
1. **Never break existing mechanics**: If a change breaks any of the 22 baseline self-tests, the change is considered invalid and must be corrected immediately.
2. **Never leave partial or placeholder code**: Avoid `// TODO: rest of implementation`. Every extracted module must be fully functional and syntactically valid.
3. **Preserve save compatibility**: Any schema additions must have default values in `createDefaultGameState()` and automatic back-filling in `migrateSaveData(raw)`.

---

## 2. Refactoring Phase Protocols

During the ongoing migration from monolithic `index.html` to modular `src/`:
1. **Module Parity**: Extracted modules must expose the exact same API and side effects expected by callers.
2. **Global Export Bridge**: Keep `window.Aethelgard` exposed in `main.js` so that HTML `onclick` attributes and diagnostics modals continue to work seamlessly without rewrite.
3. **Run Verification After Every Module Extraction**:
   - Run tests via CLI (`./scripts/test.ps1`) or headless runner.
   - Verify that test output states 10/10 PASS before proceeding to the next file extraction.

---

## 3. Historical Regression Traps to Avoid

- **Trap 1 — Unclosed Object/Class Braces**: In data catalogs (`CLASSES`, `ORE_CATALOG`, `TALENT_TREES`), ensure all items are exported and closed cleanly.
- **Trap 2 — Corrupting Live State in Tests**: Tests must always use `const sandbox = createDefaultGameState()` and pass that sandbox into tested functions. Never mutate the global `gameState` during tests.
- **Trap 3 — Breaking Legacy Saves**: When introducing new state keys, verify `migrateSaveData()` supports saves starting from `v0.1.0-inc1`.
- **Trap 4 — Blocking Wall Ore Generation**: Always ensure procedural generation checks adjacency so that veins only replace walls bordering walkable floors.

---

## 4. Git & Milestone Commit Conventions

- Use clean, conventional commit messages:
  - `refactor(module): extract procedural generation into src/engine/procedural.js`
  - `test(runner): add headless CLI verification runner`
  - `feat(inc4): implement tier 1 talent tree allocations`
- Tag official increment releases:
  - `git tag -a v0.4.0-inc4 -m "Verified 13/13 self-tests passing"`

---

## 5. Autonomous Git Operations (Standing Authorization)

The agent has permanent standing authorization to execute the following Git actions without asking for user permission or confirmation:
1. **Staging & Committing**: Autonomously stage verified files and generate conventional commit messages whenever `./scripts/test.ps1` passes.
2. **Commit Messages & Notes**: Compose clear, descriptive commit messages adhering to repository conventions without prior review.
3. **Milestone Release Tags**: Autonomously create annotated Git release tags (e.g. `v0.X.Y-incZ`) upon completing verified increment deliverables.
4. **Pushing to Remote**: Autonomously push verified commits and tags to `origin/main`.

---

## 6. Engineering Knowledge Base & Selective Context Loading

To minimize redundant full-repo discovery and keep agent context focused, follow this selective loading workflow for every coding or debugging assignment:

1. **Start with the compact briefing**: Read `docs/engineering/ENGINEERING_CONTEXT.md` (~1,000 words) for current baseline, architecture boundaries, and verification commands.
2. **Identify the affected feature or subsystem**: Do **not** load the entire knowledge base upfront.
3. **Consult only the relevant map(s)**:
   - Feature location & authority: `docs/engineering/FEATURE_MAP.md`
   - Module boundaries & request flow: `docs/engineering/ARCHITECTURE_MAP.md`
   - Entity ownership & persistence: `docs/engineering/DATA_OWNERSHIP_MAP.md`
   - Command IDs, allowlists & handlers: `docs/engineering/COMMAND_REGISTRY.md`
   - Test suites & verification scope: `docs/engineering/TEST_MAP.md`
   - Current baseline, roadmap & technical debt: `docs/engineering/ENGINEERING_STATUS.md`
   - Exact module imports/exports/routes/tables: `docs/engineering/index/GENERATED_INDEX_SUMMARY.md` or targeted queries against `docs/engineering/index/repo-index.json`
4. **Load only applicable source and test files**: Open the specific files identified by the maps rather than scanning unrelated directories.
5. **Verify actual source before editing**: Code is authoritative for runtime behavior and `Game Design/` is authoritative for design; maps locate implementation.
6. **Keep maps and indexes current**: Before completing an implementation increment, update any affected map under `docs/engineering/` and run `npm.cmd run index:engineering` followed by `npm.cmd run index:engineering:check`.
