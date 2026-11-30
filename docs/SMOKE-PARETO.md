# Smoke test of the Pareto core (Meetings and Elections)

`bun run smoke:pareto [N]` runs one society's core story, in two parts, against oracles written from `docs/MEETINGS.md`, `docs/ELECTIONS.md` and `docs/PROXIES.md`. It is test tooling only: nothing in `src/` is touched, no migration, no new dependency, no version bump. The script is `scripts/smoke-pareto.ts`.

```
bun run smoke:pareto                       # 1,000,000 pure cases + 1,500 meeting runs + 150 election runs
bun run smoke:pareto 200000 --e2e=100 --elections=10
bun run smoke:pareto -- --seed=7           # another seed; the same seed gives the same cases
bun run smoke:pareto -- --only=majority    # one area (also e2e-meeting, e2e-election)
bun run smoke:pareto -- --replay=notice-window:1234   # one case alone, printed
bun run smoke:pareto -- --strict           # count the known product findings below as mismatches
```

Exit code 0 when every case agrees, 1 on any mismatch. For every area it prints the case count, the mismatches and the time, then the first five mismatches with the input, the expected value, the value the product gave, the seed and the replay command, then a coverage line (how many cases landed in each kind of outcome, so a run that never reaches a branch shows it).

Every case has its own random generator made from (seed, area, index), so a failing case is reproduced alone. Nothing is kept per case: memory stays near 100 MB (the run reports its peak), well under the 1 GB limit. The in-memory databases of the end-to-end part are dropped every 10 to 20 runs.

## Part 1: the pure functions (default 1,000,000 cases)

| Area | Share | Real function under test | Oracle (written here, not copied) |
|---|---|---|---|
| `notice-window` | 28% | `checkWindow` | An own civil-date algorithm (days from a calendar date and back), the local day of an instant in a time zone, then the three counts of the documentation: whole 24-hour days from the moment (exactly on the line allowed, no latest day), calendar days, clear days (neither the sending day nor the meeting day count). Checks the verdict, the code (`short_notice` or `long_notice`), the earliest and latest date, and that the message names them and the time zone. 36 zones including +05:45, +08:45, -09:30, +14:00 and -12:00; month ends, 28/29 February (2000, 2024, 2028, 2100), year ends; instants within a millisecond of local midnight and of the line. |
| `required-quorum-math` | 10% | `requiredOf` | The least whole number `n` with `n * 100 >= total * percent`, by search for small totals and exact division for large ones, at least 1 when a percent is asked, 0 for 0 percent. Totals up to 9,007,199,254,740,000 (above the point where a float product would round). |
| `quorum-real-attendance` | 12% | `quorumOf` on a real local database with real Attendance sessions (all 64 subsets of six people, an equal list and an unequal list with weights in thousandths), `mayGoOn` | Head and weight basis, the repeat percent for a sitting after the first, the fallback minimum of people, 0 percent, no attendance link, no pinned list (a doubt), no rule, the proceed mark. Whole numbers only. |
| `majority` | 16% | `passes` (Meetings) and `motionOutcome` (Results) | Exact fractions in BigInt and, for up to 4,000 votes, a search for the least number of votes for that a majority needs. Simple, two thirds, three quarters; no votes for or against passes nothing; votes from 0 to 1,000,000,000, many on the exact boundary. |
| `election-tally` | 15% | `postResult` | Winners by counting rivals (how many candidates have more votes and how many the same), not by sorting: clear winners, a tie across the last seat, uncontested posts, vacant seats, settling a tie by named winners (accepted only when they fit the open places, refused otherwise). |
| `proxy-limits` | 17% | `checkLodge`, `inForceOn`, `shownState`, `parseRules` | The order and the edges of the lodging checks (date, last day that still counts, ends before the event, lodged exactly on the deadline is in time, barred role with plurals and multi-word roles, signed form), the as-of-a-day rule, the shown state, and that each of the seven rules is needed. |
| `signed-chain` | 2% | `appendEntry`, `verifyChain` | Real Ed25519 chains of 1 to 8 entries. An untouched chain, a chain checked page by page, and tampering (a changed payload, a dropped or swapped entry, a truncated chain against a written-down head, the wrong key, a rewritten chain with new hashes but no key) must be reported with the right sequence and reason. |

## Part 2: end to end through the real HTTP handlers (default 1,500 meetings, 150 elections)

Local SQLite with the real migrations, the real `handle` function, the fake clock of the test harness (`test/harness.ts`), cookie jars for staff and voters, the e-mailed code read from the outbox. Each run is seeded; the oracle decides what must happen, and every refusal is checked with its code.

**Meeting run:** a society of 3 to 6 people (equal or unequal weights, a random time zone), a frozen voter list, a rule with random notice days, day type, latest day, quorum percent and basis, repeat percent, fallback, failure action, proceed mark, re-notice days and reconvene days. Create, agenda, notice (refused short or long notices are checked against the oracle and then mended to a date the oracle accepts and the notice must go out), roles, a postponement (also checked against the window), the meeting cannot open one minute early and opens on time, attendance marks, the quorum read back and compared, one or two motions decided by a typed result or by an electronic vote (opened, voted, a second cast by the same person refused, also two casts sent at the same moment; the rule changed meanwhile (saved plain, raised) or one more person marked present; closed or refused), adjourn (with or without a new date, checked against the re-notice days), resume (not before the date or the reconvene days, with a new attendance session; the earlier sitting's marks must not count), a second sitting, close.
Invariants checked on every run: no double vote; the stored votes equal the casts; the totals (weights in thousandths and people) equal the casts and the outcome follows the majority rule; the without-quorum mark is the expected one on the vote open and close answers, the vote record, the decisions, the report, the public page and the stored results; no vote stays open after an adjournment; a meeting with a motion undecided cannot close until it is withdrawn; the signed log verifies (`verifyAudit`) and holds every entry.

**Election run:** 7 to 10 voters, two posts (one seat and two seats, 2 to 4 candidates each), notice, nominations, acceptance by the returning officer, final list, voting, a random ballot for most voters (blank, none of the above, one or two candidates), the same ticket and a second ballot refused, a ballot one second before the closing time accepted, the election closed at the closing time, no ballot at the closing time, the count by the returning officer. The tally is made here by counting; the count, the winners (ties allowed), the turnout, one register line per voter, the ballots per post, the reconciliation and the signed log must agree.

## What is NOT covered

- **Local SQLite only.** No real Cloudflare D1: its latency, transactions, the limits of batches, and the differences from SQLite are not exercised. No migration is applied to a database that already has data.
- **No browser.** No screens, no JavaScript of the pages, no cookie behaviour of a real browser, no Hindi text.
- **No e-mail.** The outbox of the harness is read for sign-in codes; no mail is sent, no provider, no daily caps (they are set high so the run is not stopped by them), no bounce handling.
- No real clock: the clock is fake and moves only when the run moves it. The close of an election at its time is checked at the second, not by a waiting process.
- No concurrency beyond a pair of simultaneous casts by one voter in a meeting; the many-requests-at-once races of the repository tests are not repeated.
- Not generated: proxy ballots in Elections and proxies in the quorum (not built, see MT-3 open items), the cap of proxies for one holder in the database, secret-ballot motions, amendments, points of order, minutes, actions, the report and calendar files beyond the without-quorum mark, the public pages beyond the same mark, erasure of a list, the separate Attendance service (`ATTENDANCE_URL`), the weight rule with a person who matches no line of the final list, paper ballots, recounts, challenges and the declaration, the rate limits of sign-in, the permissions of each role (`test/*-permissions.test.ts` does that).
- The oracles are written from the documents. Where a document is silent (for example whether a vote may be cast by a person not marked present) the run does not test it. Where the documents and the law differ, nothing here checks the law: every number is the Organizer's.
- A run that finds nothing is evidence for the generated space only. The coverage lines show what was reached.

## Known product findings (reported, product code not changed)

**F1. A weighted rule with 0 percent refuses every typed count.** With `quorumBasis: "weight"` and `quorumPercent: 0` (or `repeatQuorumPercent: 0` on a later sitting), an attendance session linked and people marked present, the typed result of a motion is refused with `400 too_many_votes` ("The votes are more than the people who may vote now"), although the same rule with the basis `head` (or no basis) accepts it. In `src/meeting-core.ts` the quorum for that case is built with `heads` set to 0 (the branch `p === 0 && basis === "weight"`), and `src/meeting-motions.ts` holds the typed counts to `q.heads` (line "too_many_votes"). Minimal reproduction: one list with two approved people and a frozen voter list; `PUT /rules/annual {noticeDays: 1, quorumPercent: 0, clause, adjournClause, quorumBasis: "weight"}`; a meeting with an Attendance session; notice, roles, open on time; mark both people present; move a motion; `POST /motions/:xid/result {method: "show_of_hands", for: 1, against: 0, abstain: 0, countedBy: [one person]}` gives 400. The same steps with `quorumBasis: "head"` give 201. The smoke test skips that single step by default (and says how many it skipped); `--strict` counts it as a mismatch.

Not a finding but worth knowing: with `proceedWithoutQuorum` on and no attendance session linked, business is allowed without a quorum (the quorum shows "needs attendance" and `mayGoOn` is true). The documents say the Organizer's express answer allows it; the smoke test follows that reading.

## Proving it can fail

The script was run against deliberately broken copies of the product (each reverted at once with `git checkout -- src`): the two-thirds rule with `>` instead of `>=`; clear days that no longer skip a day; the required quorum rounding down; the typed result no longer carrying the without-quorum mark; an election that closes one tick after its closing time; the chain check skipping the signature; and the count adding one vote too many. Each turned the right area red, with the first failing inputs and the seed.
