---
name: aethelgard-engineering
description: >-
  Project-local engineering discipline, risk-based independent review policy,
  model budget guidance, and consolidated verification/receipt workflow for
  Aethelgard. Load for implementation, architecture, debugging, review, and
  verification tasks (load aethelgard-playtest separately for browser E2E or
  manual playtest recipes).
---

# Aethelgard Engineering Skill

Concise, project-local engineering principles for **Aethelgard: The Starfall Vaults** aligned with Operating Model v1.0, `GEMINI.md`, and `AGENTS.md`. *(Conceptually informed by MIT-licensed subtraction and modular-rigor patterns from `DietrichGebert/ponytail` and `backnotprop/pstack`; independently authored for Aethelgard.)*

## 1. Discovery & Skill Separation

- **Auto-Discovery (Observed):** Antigravity automatically discovers `.agents/skills/*/SKILL.md` via progressive disclosure (injecting only `name` and `description`; full instructions load on demand when relevant or explicitly requested).
- **Skill Boundary:** Load `aethelgard-engineering` for design, coding, refactoring, debugging, review, and verification gates. Load `aethelgard-playtest` only when writing/running Playwright browser workflows, Dev Console scenario setup, or manual playtesting. Do not load every specialist skill into every prompt.

## 2. Scope, Subtraction & Complete Feature Delivery

1. **Read Before Writing:** Check the current task packet, accepted baseline (`git rev-parse HEAD`, `git status --short`), existing code, and prior evidence before scanning broadly. Reuse existing services and tests.
2. **Subtraction Ladder:** Before adding code, check in order: (a) Does this need to exist? (b) Is it already in `src/`? (c) Can native ES2017/platform APIs handle it? (d) Is an existing installed tool sufficient? (e) What is the simplest clean implementation? Avoid speculative abstractions and unapproved dependencies.
3. **Smallest Complete Change:** Minimize unnecessary complexity, **never** completeness. Preserve Complete Feature Delivery across rules, user-visible interaction/feedback, persistence/save migration, dev/test affordances where applicable, and end-to-end evidence.

## 3. Root Cause, Invariants & Honesty

- Trace root causes and affected call paths before patching; do not rewrite working rules solely to unify interfaces.
- Verify real outcomes, state invariants, and negative/denial paths—not just UI button presence.
- Fail closed on authority, ownership, and malformed input; preserve save compatibility unless explicitly authorized to break it.
- Never weaken assertions, add test retries (`retries: 0`), skip required suites, or equate local browser seams (`allowPrivilegedCommands: true`) with server security (AT-F04+).
- Research first when materially uncertain; run bounded POCs only for project-specific uncertainties with measurable exit criteria. Limit context scans, verbose reports, and unnecessary subagents, without skipping material verification.

## 4. Governance & Checkpoint Discipline

- **Context Hygiene & Increment Slicing:** Start a fresh chat window for each new increment (relying on `docs/engineering/ENGINEERING_CONTEXT.md` + `ENGINEERING_STATUS.md` + `repo-index.json` for fast orientation; remind the owner at increment closure if continuing in the same thread). Split an increment into A/B sub-increments only when distinct risks or unresolved design decisions justify it; for straightforward domains where local rules already exist, keep Gate 1 as a tight delta packet against `ENG-01` instead of re-auditing settled architecture.
- Use existing Operating Model v1.0 gates (review -> authorization -> implementation -> verification -> owner acceptance -> checkpoint); never invent parallel governance pipelines.
- **No unapproved side effects:** Do not run Git writes (`add`, `commit`, `push`, `reset`, `clean`, `tag`), install packages, spend money, reset owner saves, edit `Game Design/`, or expand scope without explicit authorization. *(Operating Model v1.0's explicit-authorization rule supersedes legacy `AGENTS.md` §5 standing Git authorization.)*
- Owner owns milestone acceptance and commits; Coordinator owns cross-workstream prioritization and canonical doc reconciliation.

## 5. Model Budget & Risk-Based Independent Review Policy

Explicitly state the primary model/effort and reviewer count/model/effort on substantial tasks. Report only observed settings and tool capabilities—never fabricate token telemetry or unsupported reasoning levels (note: `invoke_subagent` exposes `inherit | flash_lite | flash | pro` with no separate reasoning-effort parameter). Do not silently inherit High when a lower-cost supported reviewer model exists.

| Change Risk Tier | Default Independent Review |
|---|---|
| Minor doc or UI-only correction | Optional, based on risk |
| Routine gameplay or shared feature | One targeted reviewer (`flash` / Hydrogen Medium equivalent) |
| Architecture or shared state boundaries | One targeted reviewer; second only if distinct material risks justify it |
| Security, auth/authority, persistence, transactions, resource/inventory integrity | Mandatory independent review; stronger model/higher effort when warranted |
| Major decisions or critical unresolved findings | Consider independent Claude or Grok perspective if useful/available (owner approval for extra spend/workflow change) |

**Reviewer Handoff Rules:** Pass the exact changed-file list (`git diff`), invariants, known risks, prior evidence, and precise review objective focused on backend/security/concurrency files (avoid full repo re-scans). Run the targeted independent review **before** the final full regression sweep so P0/P1 fixes land first and the full regression suite runs once on final unchanged code. Require concrete findings with severity, file/line evidence, failure mode, and disposition. Remediate in-scope findings and re-run affected tests. Reviewer sign-off is **not** a substitute for independent test execution. If mandatory review is unavailable, disclose it and do not mark the gate satisfied. Escalate unresolved material findings rather than trading correctness for tokens.

## 6. Consolidated Verification & Milestone Receipts

Run via `npm.cmd` on Windows PowerShell (do not alter global execution policy). During active implementation, run **only targeted suites** (`--only` / single Playwright spec with `--reporter=line`), then run the full regression sweep **once** on final unchanged code after review fixes:

| Command | Scope | Notes |
|---|---|---|
| `npm.cmd run verify:fast -- --summary` | Native Node rules + smoke + fuzzer + static gates (146 tests) | Fast inner loop; compact 1-line summary; **not** full acceptance |
| `npm.cmd run verify:backend` | All 9 PostgreSQL & ops suites sequentially (`test:server`..`test:adm`) | 1-line-per-suite summary; dumps full log only on failure; supports `--only` |
| `npm.cmd run verify:migration` | Fail-closed `runMigrations()` guardrails + fresh install + backup/restore/idempotent rerun | Isolated temp DBs; never mutates `aethelgard_dev`; supports `--backup-dev-out <path>` |
| `npm.cmd run verify:all -- --summary` | `verify:fast` -> Vite `build` (`dist-web/`) -> Playwright Dev -> Playwright Prod | Standard modern full gate; does **not** touch tracked `dist/*.js` |
| `npm.cmd run verify:parity -- --summary` | Legacy Chakra parity (`scripts/test.ps1 -Chakra` + `scripts/test-wargame.ps1`) | Rebuilds tracked `dist/bundle.js` & `dist/wargame-bundle.js` |
| `npm.cmd run verify:full -- --summary` | `verify:all` + `verify:parity` | Full milestone acceptance including legacy Chakra parity |

Each run writes machine-readable JSON (`test-results/receipts/latest-receipt.json`) and concise Markdown (`test-results/receipts/latest-receipt.md`) plus per-step logs under gitignored `test-results/receipts/logs/`. Never infer pass status from stale logs or fabricate manual fields (reviewer, owner acceptance, commit status). Keep all receipts out of tracked source and `dist-web/`.
