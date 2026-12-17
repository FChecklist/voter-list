# Testing history: voter-list

Last updated 17 Dec 2026.

Repo: `FChecklist/voter-list`, default branch `main`. Local clone HEAD at collation: `2614edcf6` (4 Dec 2026, merge of PR #35, branch mark-139-vl).
Product: Voter List, part of P06 Townhall Records. Sibling repos in the same group: `townhall-records`, `attendance`.

## 1. Scope and sources

- **Window:** 18 Oct 2026 to 17 Dec 2026. Registry dates are as written in `tests.csv`. CI dates are UTC.
- **Master note (source of truth for the collation):** https://github.com/FChecklist/ops-register/blob/docs/testing-60-days-2026-12-17/portfolio/TESTING-COMMON-2026-12-17.md (sections 7, 16, 19, 20).
- **Registry rows used:** `tests.csv` row 116 (the latest CI row for this repo). No other registry row names this repo. The file is `C:/ct/ops-reg-testing/tests.csv` on the collation machine.
- **CI source:** per-repository run data collected on 17 Dec 2026 with `gh run list`. 141 runs, all in window. No test suite was re-run for this document.
- **Layers:** unit, integration, e2e, browser/UI, API, security, performance, independent audit, live smoke check. `unverified` means the source does not give that value.

## 2. Dated test and check runs

| Date | Layer | What | Count or result | Commit | Source |
|---|---|---|---|---|---|
| 4 Dec 2026 | CI (layer unverified) | "tests" workflow, latest run in window, branch main | success. Test count unverified | 2614edcf61e8aa51271fb94162f101d5fec6714c | tests.csv row 116; https://github.com/FChecklist/voter-list/actions/runs/47295278662 |
| 17 Nov to 4 Dec 2026 | CI (layer unverified) | "tests" workflow, all runs in window | 125 success, 16 failure (see section 3). Test counts unverified | various | repo run data |
| 28 Nov to 2 Dec 2026 | independent audit | P06 group audit rows in `audits.csv` (Townhall, voter list and attendance together) | 87 rows for the group: 63 PASS, 23 FAIL, 1 other. Not split by repo, so this repo's count is unverified | unverified | master note section 7 |

Audit reports saved in `docs/` (files named `AUDIT-ROUND-*.md`, at least rounds 0 to 25): their dates and verdicts were not read for this document. No registry row names them, so their verdicts are `unverified` here.

Security, performance, e2e and browser/UI: no run row is in the registry for this repo in the window, so these results are `unverified` (none recorded).

Live smoke check: none recorded. The README says only a preview copy is deployed and nothing is live. The steps in `docs/SMOKE-TEST.md` (phone and laptop) are not recorded as run.

## 3. CI run counts per workflow in window (18 Oct to 17 Dec 2026)

Source: per-repository run data, 17 Dec 2026.

| Workflow | Runs | Success | Failure | Cancelled or skipped | Oldest to newest (UTC) |
|---|---|---|---|---|---|
| tests | 141 | 125 | 16 | 0 | 17 Nov to 4 Dec 2026 |

Total: 141 runs in window. No run has been recorded since 4 Dec 2026 in the fetched list.

## 4. Latest run per workflow

| Workflow | Date and time (UTC) | Commit | Branch | Conclusion | Run URL |
|---|---|---|---|---|---|
| tests | 4 Dec 2026 08:10 | 2614edcf61e8aa51271fb94162f101d5fec6714c | main | success | https://github.com/FChecklist/voter-list/actions/runs/47295278662 |

## 5. Known failures and flaky results

**Owner-named (master note section 15):** none for this repo.

**Recurring red workflow (from the run data):**
- "tests": 16 of 141 runs failed in the window. The failing jobs and causes were not read, so they are `unverified`. Test-case counts for the failing runs are `unverified`.

**Flaky results:** none recorded in the registry for this repo. Whether a red run was later green on the same code is `unverified`.

## 6. How to run each suite

These are the commands in `package.json` and the README "Tests" section. They were not run for this document.

From `package.json` scripts:
- `bun test --isolate --timeout 60000` (script `test`)
- `bun run typecheck` (`tsc --noEmit -p tsconfig.json`)
- `bun run build:pages` (`bun run scripts/build-pages.ts`)
- `bun run smoke:pareto` (`bun run scripts/smoke-pareto.ts`; a smoke script, not a unit test)
- `bun run dev` (`bun run dev.ts`, local server; README says port 8787 and that sign-in codes are shown on the page in test mode)
- `bun run gen:keys` (writes a local `.dev.vars` with fresh local secrets; gitignored)
- `bun run gen:prod-keys` (production key generator; do not run for testing)

The README "Tests" section also lists `bun test --isolate` and `bun run typecheck`, which match the scripts above.

## 7. Gaps and open owner steps

**Gaps (never tested, or not recorded):**
- No live test of the site. Only a preview copy is deployed; nothing is live and no DNS was changed (README).
- The deploy plan in the README says "NOTHING BELOW HAS BEEN RUN" and waits for the owner's go-ahead. The preview deploy, the freeze step, the public PDF and the full audit check are not recorded as run.
- The README's CPU-limit check (Pages Function "Exceeded CPU" during import, freeze, public PDF and audit check) is not recorded as checked.
- No real-device test is recorded for this repo. Master note section 20 says no device log is linked for this product.
- No security or performance record in the registry.

**Owner steps still open that concern this repo:**
- None are listed by name in master note section 19 for this repo.
- README deploy plan, step 0: the owner's go-ahead and answers in `docs/PROGRESS.md` are required before any deploy. Status: open.
- Smoke test on a phone and a laptop (`docs/SMOKE-TEST.md`, rows 18 to 22 named in the README deploy plan). Status: not recorded as run.

## 8. Master note

Full collation for all products, with the audit verdict table, known failures and gaps:
https://github.com/FChecklist/ops-register/blob/docs/testing-60-days-2026-12-17/portfolio/TESTING-COMMON-2026-12-17.md
