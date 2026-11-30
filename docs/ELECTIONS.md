# Elections (Townhall Records), first chunks

A society election, start to finish, on the frozen final voter list of a Voter List: nominations, a notice, a secret ballot (online, in person or both), the count, challenges, the declaration and one public report. It stands on its own, in the same way as Attendance: its own tables (`migrations/0018_elections.sql`), its own files (`src/elections*.ts`) and a connection to the rest only through the Voter List's public contract (the frozen publication and the signed trail) and a read-only look at Attendance.

**It is dark.** Every address answers "not found" until the owner sets `ELECTIONS_ENABLED` to `1`. Nothing here takes payment.

## Who does what

| Person | What they can do |
| --- | --- |
| Organizer | Sets up the draft, issues the notice, publishes the final candidate list, opens, closes and extends voting, decides appeals. Signs in as staff. |
| Co-organizer | Reads the election and sees nominations with masked e-mail IDs. Cannot change it. |
| Returning officer | One person per election. Accepts or rejects nominations, counts, answers challenges and is the only one who declares the result. Signs in like a voter, with the e-mail code. |
| Counting agent | Finds people at the desk, gives paper ballots, counts and recounts. Cannot declare. |
| Observer | Reads the count. Nothing else. |
| Voter | A person on the final voter list. Stands for a post, proposes or seconds, votes, checks a receipt, sends a challenge. |

The person who sets up the election, the officials, the Organizer and every co-organizer cannot stand as candidates (checked when a nomination is sent and again when voting is opened). The returning officer cannot be the Organizer, cannot open the voting and cannot decide an appeal. The pages refuse each of these, and the database has a second lock for the officials. A candidate needs a proposer and a seconder who are on the list.

## The steps

1. **Draft** (Organizer). Title, posts and seats, how many votes a voter has for each post, the way of voting (online, in person, offline or mixed), none of the above on or off, equal or weighted votes, the times (nominations open and close, last time to withdraw, voting opens and closes) and the officials. A draft can be changed freely and is not public.
2. **Notice** (Organizer types `NOTICE`). The rules are fixed from now on, in the pages and in the database. The notice links the latest frozen voter list, so everyone can see who may vote and who may stand.
3. **Nominations.** A person on the list sends a nomination with a written statement, a proposer and a seconder. The returning officer accepts or rejects it, and a rejection needs a reason. A rejected person can appeal; the Organizer decides the appeal, and the person who rejected cannot also decide it. A candidate can withdraw until the last time to withdraw.
4. **Final candidate list** (Organizer types `FINAL`). Each post becomes *contested* (more candidates than seats), *unopposed* (candidates up to the seats: elected without a vote) or *vacant* (no candidate). The list gets a fingerprint.
5. **Voting** (Organizer types `OPEN`). Online: the voter signs in, asks for a six-digit ballot code that is mailed, opens the ballot with it, and votes. In person: the returning officer or a counting agent finds the person on the list and gives a paper ballot. When an attendance session is named, a paper ballot goes only to a person marked present in it.
6. **Close.** Voting closes by itself at the stated closing time (EL-5): nobody has to press anything, and a forgotten `CLOSE` no longer matters. The Organizer can still close early by typing `CLOSE` with a written reason. The voting time can be made longer, by at most 48 hours and with a written reason, and never shorter, and never once the closing time has passed. See "Closing by itself" below.
7. **Count** (returning officer or counting agent). Not possible before the close; it needs no manual close once the closing time has passed. Paper ballots are counted by hand and the numbers are typed in; they must add up before they are stored. A recount needs a written reason and keeps the earlier counts.
8. **Challenges.** For the challenge time (24 hours by default) any person on the list can send a question about the count. The returning officer answers each one in writing.
9. **Declaration** (returning officer types `DECLARE`; with a signing rule set by the Organizer it asks the signers instead and the result is declared only when `n` of them have signed, see "Signing the declared result"). Only when the challenge time is over, every challenge has an answer, and a fresh look at the box agrees with the stored count: the register, the ballots, the receipts and the signed trail must match, and the same ballots must still give the same fingerprint.
10. **Report.** One public page (`/report`) holds the rules, the dates, the candidates, the trail, every count, the challenges and answers, the result and the sign-off.

## Closing by itself

This runtime has no scheduled job, so the close happens on the first request that reads or acts on the election once the server clock has reached `voting_close_at`: any list, detail, public view, trail, "me" page, count, extend, early close, ballot and so on. The election is read through one function (`getElection`), which does the close before it returns the row.

- **Once.** One guarded batch: `UPDATE ... SET status = 'closed', closed_at = voting_close_at WHERE status = 'voting' AND voting_close_at <= now`, then a check that exactly one row changed, the trail line and the signed audit entry, all written together. A request that loses a race to another one finds the batch refused, reads the election again and carries on. The tests send 16 requests together and find one trail line and one audit entry.
- **Recorded at the stated time.** `closed_at` is the stated closing time, not the minute of the first request. The trail line (type `election.voting_closed`, by "system") says "Voting closed by itself at the stated closing time." The signed audit entry has the type `election.voting_closed_auto`, the system as actor and the closing time in its payload (its own time is when the batch ran). A manual close keeps its own entry type (`election.voting_closed`) and its own time.
- **A ballot at the closing time is refused, one second before is accepted.** This was already so (the ballot checks read the clock) and the new tests keep it.
- **Extending** is impossible once the time has passed: the election is then closed (or, if the rule below blocks the close, still refused because the time has passed).
- **Fail closed.** A manual close is refused while anybody who can run the election (the Organizer or an active co-organizer) has a nomination that still stands. The automatic close applies the same rule, inside the same batch. If it is broken, the election is **not** closed: it stays `voting`, no vote is accepted (the clock checks and the ballot guards refuse it), no count can start (a count needs `closed`) and no extension is possible, until the Organizer mends the rule; the next request then closes it, still recorded at the stated closing time. Nothing is written for the blocked attempt, so reads do not fill the trail.
- **A close that cannot be written never breaks a read.** If the close cannot be saved (a broken signing key, a database error, still busy after the retries), the read does not fail: it logs one line with the election id and the kind of error (no personal data) and answers with the row as stored (still `voting`). One election that cannot be settled never affects another on the same list. Votes are still refused by the clock, a count, an extension or a declaration answers a plain error (`not_closed`, `bad_status`) and nothing is counted, and every later request tries the close again. While the time is over and the election is not recorded closed, the staff view says so in plain words: if the blocking rule is the cause it says that a person who runs the election has a nomination that still stands and to remove that person from the team or have the nomination withdrawn; otherwise it says the close could not be recorded just now and is tried again. The public view says the voting time is over, no vote is taken and the close is not recorded yet.
- **Proxy register.** A proxy cannot be lodged for an election whose voting time is over, even before the close is recorded (the proxy register compares the clock with `voting_close_at` as well as the status). Not covered: the proxy list the voter sees names only elections in the notice or final-candidate stage, so a voting election was never offered there, and a proxy already lodged is not touched by the close.
- **The lists** (staff and public) close any election of the list that is past its time before they answer, so no screen shows "voting" for a closed election.

## Postponing and cancelling (EL-2)

Both are Organizer actions on the same list only (the role check and the page header are the same as for every other election action), and each is one guarded batch with a trail line and a signed audit entry, so two requests at the same moment give one result.

**Postpone** (`POST /api/lists/:sid/elections/:eid/postpone`, body `{ schedule: { nominationsOpen, nominationsClose, withdrawalClose, votingOpen, votingClose }, reason }`; give only the dates that move). It needs a written reason of 10 to 300 letters that everyone can read, and at least one date that differs. It is allowed in these stages:

| Stage | What may move | Rules |
| --- | --- | --- |
| Draft | any date | The order of dates as when the election was made. Not public, so the record is only in the trail and the signed log. |
| Notice | any date | The same order of dates; every new date must be in the future; nominations that have already opened cannot be un-opened. |
| Final candidate list published | voting open and voting close only | The same order and future-date rules. The nomination dates are history and are refused. |
| Voting | the closing time only | Only later, by at most 48 hours (the extension rule, unchanged), and the same check as an extension that nobody who runs the election stands. Never once the closing time has passed. |
| Closed, counted, declared, cancelled | nothing | The election closes by itself at its closing time, so a postponement there is refused. |

Each postponement makes a **new notice version** (`noticeVersion`, 1 for the dates as first set) and a line in a public, append-only record (`el_schedule`, shown as `scheduleHistory` on the public and staff pages): the version, the time, the dates before and after, and the reason. The election trail has a line that names the old and the new dates, and the signed log has an `election.postponed` entry.

**The same people are told in the way a notice is already given:** the notice and the new dates are on the public page of the common link. Elections does not e-mail the notice to every voter today (see "Not in this chunk"), and a postponement does not either; the answer says `mailed: false` and how many people are on the voter list. Nothing was added to the e-mail path and no switch was touched.

**After voting has opened (verify with a local lawyer).** The safe rule built here: ballots already cast **stay sealed and valid**, only the closing time may move, only **later**, and nobody may vote twice (the register is not touched, and the database still refuses a second line for the same person). An election already past its closing time, or closed, counted or declared, cannot be postponed. Whether a society's bye-laws or the law of its country allow the closing time to move once voting has started, how much notice that needs and whether people who already voted may change their vote are **not** decided by the software; ask a local lawyer before using it in a real election.

**Cancel** (`POST /api/lists/:sid/elections/:eid/cancel`, body `{ confirm: "CANCEL", reason }`). Allowed from draft, notice, final candidate list, voting and closed (before a count). A counted or declared election cannot be cancelled. It needs the typed word and a written reason of 10 to 300 letters. It is **final**:

- The status is `cancelled` everywhere (lists, detail, public pages, the voter page, the proxy register, the staff "next" text). No vote, ballot code, ticket, paper ballot, nomination, count, recount, challenge, answer, declaration, results page, report or receipt check works afterwards, and no postponement, early close or extension.
- The ballots, the register and the receipts stay in the database exactly as they were, sealed and append-only, and are **never tallied or shown**. Erasing the list later removes them like those of any other election.
- The public page says the election was cancelled, with the reason, the stage it was in and the time; it shows no candidates and no turnout and has no result. A draft that is cancelled was never public and stays hidden.
- Ballot secrecy is unchanged: nothing about a person or a choice is added, and no count is made.
- A cancelled election that was in the voting stage does not close by itself at its closing time.

**Where the rules are held.** The application checks first and answers in plain words. The database holds the same rules (migration `0021_election_postpone_cancel.sql`): the dates move only with a new notice version and only in the stages above, the closing time never shortens once voting has opened, a cancelled election cannot be updated at all, and nothing can be added to a cancelled election (votes, ballots, receipts, counts, challenges, codes, tickets, nominations). The guarded updates of voting, counting and declaring also say `cancelled_at IS NULL`, so a request that read the old stage a moment earlier is refused.

**Why there is no new value in the status column.** The CHECK on `el_elections.status` cannot be changed without rebuilding the table and every table, trigger and key that points at it, which is the riskiest kind of migration. A cancelled election is stored as an election with `cancelled_at` set; `status` keeps the stage it stopped in (`cancelled_from`), and the code reads it as `cancelled` in one place (`norm`, used by `getElection` and the lists). Raw database readers must use `cancelled_at IS NULL`.

**Order of deployment.** Apply migration 0021 to the database before the code is deployed (the code reads the new columns).

## Proxy ballots (EL-3)

A person who holds an **approved, unexpired, unrevoked proxy** of the proxy register (`docs/PROXIES.md`) for an election may cast one separate ballot set for each person they act for, on top of their own vote. Online only (the same three steps: `POST .../ballot-code`, `.../ballot`, `.../vote`, each with `proxyId` in the body, signed in as the holder; the code goes to the holder's e-mail ID and works for that one proxy only). `GET .../me` shows the holder each proxy approved for them (the person's flat, the e-mail ID masked), whether it can be used now and, if not, why in plain words; it shows nothing to anyone else.

**When proxies are allowed at all.** Only when the Organizer has set the proxy rules **and** answered that proxy votes are kept on **separate ballots** (`separateBallots` / `proxy_separate_ballots`, yes). With no rules, or with that answer "no", the election behaves exactly as before and a request that names a proxy is refused (`proxy_off`). The default is therefore **not allowed**. A proxy must still be lodged and approved in the register before it can be used; the register's own lodging deadline applies (the election's voting start).

**One person, one vote.** A person is voted for exactly once: by themselves (online or on paper) or by one proxy holder, never both.
- If the principal votes first, the proxy cannot be used. The holder is told plainly ("the person this proxy is for has already voted themselves", code `principal_voted`), in `/me` and when they try.
- If the holder voted first, the principal is told plainly that they were **represented** (`represented`): in `/me`, and in answer to any attempt to ask for a code, open a ballot, vote or be given a paper ballot. **The cast ballot cannot be withdrawn, changed or looked at, because it is secret and sealed.** What the law or the bye-laws say about a principal who is surprised by this (for example whether the proxy holder was entitled to vote for them, or whether the principal may challenge the election) is **not decided by the software: verify with a local lawyer** before relying on it in a real election.
- Revoking (by the person or by the Organizer) or expiry before use stops the proxy, even when the holder had already opened the ballot: the cast itself checks again inside its guarded batch.
- The database holds the rule too (migration `0022_election_proxy_ballots.sql`): each side refuses the other inside the same batch, so a principal and a holder sending their votes at the same moment give exactly one set of ballots.

**The register's own rules, at the time of voting.** The cap per holder (the proxies approved first are the ones that stay if the cap was lowered; one already used still counts), the barred roles (the holder's role words; and a proxy lodged when no role was barred has no answer about the holder's role, so it is refused once roles are barred) and the last day of the proxy are all read when the vote is cast, not when the proxy was approved. The barred-role check at the moment of the cast is in the code only; the cap, the revocation and the last day are asked again by the database inside the batch.

**Secrecy design, unchanged.** The register (`el_voted`, plus the new twin `el_proxy_voted`: election, the person represented, the proxy, the holder's private code and the **day**) and the ballot box share no column. A proxy vote puts the same sealed, unnamed, untimed ballots in the same `el_ballots` (one set for each contested post, with the weight of the person represented) and one hash in `el_receipts`; **no ballot column was added**, so nothing in the box says which ballots were cast by proxy, for whom or by whom, and the tally cannot be split by proxy. The signed entry of a proxy vote is **the same as an online vote's**: type `election.vote_cast`, payload `{election, channel: "online", date}`, nothing about holder, principal, proxy, ballot or choice, so an exported trail cannot be used to count proxy votes (not even fewer than 5). Its pseudonym is that of the **person represented**, as if they had voted themselves; this also means a holder who votes for several people does not appear several times in the trail. Only the register side (`el_proxy_voted`, not in any export or view) keeps who the holder was. What the trail does show, as before, is the proxy register's own entries (`proxy.lodged`, `proxy.approved`, ...: that a proxy exists, never whether or how it was used).

**What is reported, and the small-number rule.** The turnout shown while voting is open is one figure for everyone who voted, however they voted. The count and the report show the proxy ballots **as one total, only when 5 or more were cast** (`turnout.proxy`); with fewer than 5 they are **merged into the online figure and not named at all** (also in the stored count and the reconciliation facts), so a small number cannot point at a person. The check of the box counts the ballots, receipts, signed entries and weights of the online and the proxy votes together, and the proxy register lines against their signed entries (online and proxy votes are signed alike, so the trail's `election.vote_cast` entries are compared with the online and proxy register lines together).

**Not built here.** Quorum (a proxy counting towards it is read by Meetings, not here). A proxy vote on paper at the desk: refused (a person represented by a proxy is not given a paper ballot, and a holder cannot take one for someone else). A holder who is not on the final voter list can still hold a proxy (the register already warns the Organizer). Country rules on proxies in elections (whether they are allowed at all, how many a person may hold, how long they last) are the Organizer's to enter in the register; nothing is built in.

**Order of deployment.** Apply migration `0022_election_proxy_ballots.sql` before the code is deployed (the count, the turnout and the vote read the new table).

## Signing the declared result (EL-7, first slice)

**What it is.** The Organizer may set a signing rule for an election: `n` of `m` named people (for example the returning officer, the counting agents and the chair) must confirm the result before it is declared. With **no rule, DECLARE is exactly as before** (one typed word by the returning officer, declared at once). With a rule, DECLARE asks the signers and the election is declared **FINAL only when `n` of them have signed**, in the same database step as the last signature. This is an **e-mail code confirmation, not a certified electronic signature. Verify with a local lawyer** whether it counts as a legal signature where you are. Nothing here makes a legal claim.

**The design is the meeting signing design** (`docs/MEETINGS.md`, MT-8) and uses the same vendored library (`src/vendor/signoff`, unchanged and still pinned). Shared with meetings: the library, the Collector, the stale-result error, the row mappers, the refusal words, the body limit and the allowances (`src/meeting-signing*.ts` only gained `export` keywords; meeting behaviour is unchanged). Separate: the tables (`el_sign_*`, migration `0029_election_signing.sql`), the store (`src/election-signing-store.ts`) and the service (`src/election-signing.ts`), because what is signed, and what freezes, is different.

### The steps

1. **The rule** (Organizer only): `PUT /api/lists/:sid/elections/:eid/signing-rule`, body `{ signers: ["a@...", ...], threshold, windowHours }`: one to ten e-mail IDs, `threshold` from 1 to the number of signers, and `windowHours` (1 to 720) that the links last once DECLARE has asked. Allowed in any stage until the result is declared (not after, and not for a cancelled election). Setting it again replaces it, and an earlier request that nobody has answered, or that is out of date. It cannot be changed while signers have answered a request that is still good. A rule cannot be removed in this slice (open item).
2. **DECLARE** (returning officer, as before, `POST .../declare` with `{ confirm: "DECLARE" }`): every existing check still comes first (the challenge time is over, every challenge answered, a fresh look at the box that agrees with the stored count). With a rule the answer is `{ declared: false, signing: { ... }, mailed, notMailed }` and each signer gets an e-mail with a personal link and a 6-digit code. The election stays `counted`; nothing is public. DECLARE again before anybody has answered sends fresh links (the old ones stop). Once someone has signed it answers 409 `already_asked`, until the result changes, the time runs out or the number needed can no longer be reached.
3. **Signing** (no sign-in; the link and the code are the proof): the mailed link is `/sign/<list link>/election/<election>?t=<token>`. The page (the same `public/sign/index.html` and `public/assets/sign.js` as for meetings; the address decides) shows the declared totals and takes the e-mail ID, the code and the choice (sign, or decline with a written reason). `POST /api/v/:slug/elections/:eid/signing/view` (token alone), `.../sign` and `.../decline`.
4. **FINAL.** When the signatures reach the threshold, **in the same batch** the request becomes FINAL, the election becomes `declared` (declared time = the time of the last signature, `signoff` = `{ by: "signatures", count, fingerprint, signed, asked, at }`), the public trail gets `election.declared` and the signed log gets one entry. From then on the public result, the report and the receipt checks behave as for any declared election, and the report also carries a `signing` part (state, counts, "Signer 1..n", the chain check; never an e-mail ID or a code). A request that cannot succeed (too many declined, the deadline passed, the result changed) is shown as such and the returning officer types DECLARE again.

### What is signed

The fingerprint (sha256 of the canonical form) of **everything declared**: the election's id, title, term, mode, weighting, none-of-the-above, tie and unopposed rules, the three list fingerprints and counts (voter list, candidates), the count (its number, kind, fingerprint), the **turnout** (online, paper, proxy only from 5, eligible), the posts, the **candidates** (id, post, name, flat as the public page shows it) and the **totals** per post (votes, elected, tied, rank, the blank, invalid and none-of-the-above numbers) with the **draw** for any tie (seed, tied candidates, order). It is worked out again at every answer, and the page shows exactly this and its fingerprint.

### Why a result cannot move under a signature

- **A version counter** (`el_sign_versions.v`) is bumped **by triggers on every input**. The inputs, each with its trigger (`trg_el_sign_v_*`, 21 of them, each tested by dropping it):

| Input | Triggers |
| --- | --- |
| `el_elections`: id, list, title, term, mode, weighting, none-of-the-above, tie and unopposed rules, the voter list id, fingerprint, count and weight, the candidates fingerprint, `cancelled_at`, the challenge hours, and any stage change except the last one to `declared` | `trg_el_sign_v_elections` |
| `el_counts` (the totals, ties and turnout are the latest count) | `..._counts_ins`, `_upd`, `_del` |
| `el_posts` | `..._posts_ins`, `_upd`, `_del` |
| `el_nominations` (the candidates) | `..._noms_ins`, `_upd`, `_del` |
| `el_challenges` (open or answered decides whether signing may go on) | `..._chal_ins`, `_upd`, `_del` |
| the box after the close: `el_ballots`, `el_voted`, `el_proxy_voted`, `el_receipts` | `..._ballots_ins`, `_del`, `..._voted_ins`, `_del`, `..._proxy_ins`, `_del`, `..._receipts_ins`, `_del` (only for a change after the close, so the voting path is not touched) |

- The request keeps the version it was made at (read **before** the fingerprint). The row insert (`trg_el_sign_rows_version`) and the FINAL mark (`trg_el_sign_requests_final_version`) are refused if the counter moved, so a result that was changed and **changed back** is still a changed result. The same check is made in the batch that writes the signature, so a change at the same moment makes the signature fail whole.
- **Counting finished and agreed.** A request, a signature and the FINAL mark are also refused (`trg_el_sign_requests_counted`, `trg_el_sign_rows_counted`, `trg_el_sign_requests_final_state`) unless the election is `counted` and not cancelled, the count the request stands for is still the latest and reconciled, and no challenge is open. A recount changes the latest count, so it makes a request stale at once; the returning officer types DECLARE again after the new count's own challenge time. (A recount is a single step in this product, so there is no half-done recount to wait for: "a recount is open" is covered by the newer count, the version and the open challenge.)
- **With a rule, the election cannot become `declared` any other way** (`trg_el_sign_declare_needs_final`): not by a direct write, not before the signatures are FINAL.
- **Frozen after FINAL** (`trg_el_sign_final_*`): no new or changed count, post, nomination, challenge, ballot, register line, proxy register line or receipt, no change of the election fields that feed the fingerprint, no change to the request, its rows, links or the rule. Older locks that already refused these things are kept; the new ones are shown by dropping each.
- A status never shows FINAL for a request whose fingerprint is not the result in front of it (`mismatch`).

### Ballot secrecy is not touched

No column was added to a ballot, register, receipt or proxy table (a test reads the columns). The signed document is built from the **stored count**, the posts and the accepted candidates, the same facts the public result page shows. **No code that makes the document, the status or the signer's page reads a ballot, a sealed choice, a register line, a receipt or a voter** (a test scans the source). The version triggers on the box tables read only the election id and the stage. A signer sees the declared totals, ties and turnout and nothing else; the signed log and the public trail carry hashes, counts and private codes, never a choice, an e-mail ID or a code. The proxy figure is shown only from 5, as everywhere.

### Security of the signer's page

Same as for meetings: no sign-in; the link token (128 random bits, kept only as a hash) is read once from the address, removed from the address bar, sent only in the body to this site's own API; no other site is loaded; the strict policy of `public/_headers` covers `/sign/*`; no tick box, no agree button; the two answers read at most 4 KB (413 before parsing); 5 tries a link (counted before the code is looked at), 30 tries an hour an address (the **same** allowance as the signers of meetings), the view 60 an hour an address; a link of another list or election is the same as no link; every answer is `no-store`. As for meetings, the link token alone shows the declared result and only while the link can still be used (the choice is explained in `docs/MEETINGS.md`; the totals are public once declared, and whoever holds the message can already sign).

### No e-mail ID or code is exposed

A status, a report, the staff view, the public trail and the signed log never carry a signer's e-mail ID, a link or a code (the people are "Signer 1", "Signer 2"). The rule's e-mail IDs and the invitations are personal data and are **erased with the list** (also their rows in the mail outbox). Outside `TEST_MODE` the outbox keeps neither the code nor the link token.

### Order of deployment

Apply migration `0029_election_signing.sql` before the code. Until it is applied the signing addresses answer `not_ready`, DECLARE declares as before, the staff view and report keep their old shape and a list can still be erased. The library needs `node:crypto` (`nodejs_compat` is already set for meetings) and its scrypt takes processor time on every answer: try it on the real plan.

### Open items (not built)

- Removing a rule once set (it can be replaced).
- A fresh link for one signer; the code over a second channel; reminders; e-mail delivery events; extending a deadline.
- A public status line while signing is open. The returning officer's own signature is not required (the Organizer names whoever signs).
- Signers chosen from the election's officials (the Organizer types e-mail IDs). Whether the returning officer, counting agents and chair are the right signers, and whether the chair may sign an election for the committee they chair, is for the society's bye-laws.
- An outside copy of the chain head; verifying the chain page by page in the report (the report shows a check of the stored rows).
- A recount "in progress" state (none exists: a recount is one step).
- The signer's page has English words only (no Hindi lines yet; a native Hindi reader must check them when they are added).
- Screens for the Organizer to set the rule and for the returning officer to see the state (this slice has addresses only, like the rest of Elections).
- Whether this confirmation counts as a legal signature, and whether a society's bye-laws or the law of its country require signatures before a result is declared, are **not decided by the software: verify with a local lawyer.**

## The screens for the election team (EL-6, first slice, version 0.23.0)

One page, `/election/`, with ten steps: **Set up, Notice, Nominations, Final candidates, Voting, Count, Challenge, Declare, Sign, Report**. It uses only the Elections addresses that already exist, the existing sign-ins and the existing roles. Nothing was added to the server, there is no new migration and no new dependency. The page is dark in the same way as the API: with `ELECTIONS_ENABLED` not `1` every address answers "not found" and the page says Elections is not switched on.

**Two sign-ins, as the server has them.** The Organizer and co-organizers sign in as staff (the same e-mail code as the Meetings page) and open `/election/#/<list>/<election>`. The returning officer, a counting agent and an observer sign in with the e-mail code on the list's common link and open `/election/#/v/<link>/<election>`; the sign-in screen has a button for each kind of person and, for the second, asks for the common link (the 16 letters and numbers). The page reads who the person is in the election from `GET .../me` (`roles`) and reads nothing else from it (not the person's own voting line).

**Statuses.** Each step says Not started, In progress, Done or Blocked with the reason in plain words, from facts the server returned (the election's status, the signing state). A step not reachable yet says "Not started. Opens after ..." and has no button. A refusal from the server is shown word for word, marks the step Blocked with that reason and leaves what was typed where it is. The page decides no gate: every gate is the server's.

**Who sees which buttons.** Organizer: the draft form, postpone, cancel, notice, final list, open, close early, extend, the signing rule and the decision on an appeal. Co-organizer: the same pages to read (nominees' e-mail IDs masked as the server masks them), no button. Returning officer: decide nominations, the paper desk, count and recount, answer challenges, declare. Counting agent: the paper desk, count and recount, and the count to read. Observer: the count to read. A voter who is not named for the election sees the public parts and no action. The server refuses the rest whatever the page shows, and the page shows that refusal as it is (a test changes a role after the page was drawn).

**A second step before anything that cannot be taken back.** Notice, final list, opening voting, closing early, making the time longer, a paper ballot, count and recount, declare, cancel, postpone and the signing rule do nothing on the first click except ask. The question names the election, says what will happen and that it cannot be undone on this page, and has "Go back". No browser dialog, no tick box and no agree button. The words the server asks to be typed (NOTICE, FINAL, OPEN, CLOSE, DECLARE, CANCEL) are sent by the confirming button, so the person types no code word. Focus moves to the confirming button; "Go back" puts it on the open step. One action at a time for the whole page: a second click while a request runs does nothing, so nothing can be posted twice.

**Lists.** Elections of the list: searchable by title and shown 20 at a time ("More elections"); any election can be opened by typing its number (the lists the server gives are the newest 100 for staff and 50 public). The paper desk finds people on the final voter list by the server's own search (flat number or name, at most 20 matches, said on the page); a longer search reaches any one person. The trail in the report is shown 20 lines at a time.

**State that starts again.** Choosing another election or another list clears the second-step question, the refusals, every read, the desk search and what was typed in forms. A read that was started before the switch finds a newer generation when it comes back and is ignored; a desk search answered late is ignored if a newer search exists. Typed text in other forms survives a redraw (opening another step, going back) and never goes to another election.

**After a change.** If the server accepted a change but the page could not be refreshed, the page says it was saved, offers "Reload this page" and draws no form that could send it again. A status region (`#live`) outside the redrawn part is read by a screen reader.

**Ballot secrecy.** The page shows only what the existing answers give that role. It never calls a ballot, ballot-code, vote or receipt address (a test reads every address in the file). It reads the count only when the server's status is counted or declared and only for a person named for the election; the staff never ask for it. While voting is on the page shows the head count the server gives ("7 of 8 people have voted") and, at the paper desk, the register's "has already voted" for a person the team found; nothing about any choice. Nothing is counted before the close. A proxy figure is shown only as the server gives it (from 5).

**Security.** The strict policy of `public/_headers` covers the page; no inline script or handler; every value goes in as text; no third party beyond what the Attendance and Meetings pages load (the sign-in box); nothing stored in the browser (no cookie of its own, no local storage). Phone first (the shared 44 px controls), every field has a label, every button works from the keyboard. The wording is gentle, has no possessive, no tick box and no legal claim; where rules show, the page says to verify with a local lawyer.

**Open items (not on the page).** Sending, withdrawing and appealing a nomination, voting online, the receipt check, sending a challenge (voter screens); choosing an earlier frozen voter list for the notice (the latest is used); removing a signing rule; proxy ballots; the number of paper ballots given out is not shown to the counting team before the count (the server says if the typed numbers do not match); the returning officer cannot read the signing state before DECLARE (the server has no read for it; the state shows after DECLARE and to the Organizer and co-organizers); a Hindi version (a native Hindi reader must check it); elections beyond the newest 100 (staff) or 50 (public) are reached by number only. **Found, not changed:** the staff view of an election (`GET /api/lists/:sid/elections/:eid`) carries each nominee's e-mail ID in full to a co-organizer, while the nominations address masks it for a co-organizer. The page never draws that field; the server should mask it (a small change, left for a separate server change).

**Tests.** `test/election-screens.test.ts` (the whole election through the screens with the fixed clock, against the real handler: set up, notice, nominations, final list, voting with the paper desk, count with paper numbers, challenge, declare, report; the server's refusals word for word), `test/election-screens-second-step.test.ts` (each second step, one post only, focus, and a planted variant for each guard that makes the same scenario fail) and `test/election-screens-roles.test.ts` (roles and refusals, a role that changed, a cancelled election, a dark module, sign-in, the lists and their pages, signing through the screens, ballot secrecy, the page files).

## How the vote stays secret

- **Two separate places.** The *register* says who has voted. The *ballots* say what was chosen. They are written in one step but share no column: a ballot has a random id, a post, a weight and a sealed choice. No voter, no time, no counter, and the table has no hidden row number.
- **Sealed.** Each choice is encrypted with a key made from a server secret and the election's own random salt. Every sealed choice is the same length, is different every time even for the same choice, and is tied to its own ballot and post. A person with the whole database file but not the server secret cannot open anything.
- **A ballot for every contested post.** A voter who leaves a post blank still puts a blank ballot in, so the number of ballots tells nothing about who skipped what.
- **Nothing is added up before the close.** No address and no function counts a choice while voting is open. The open pages show how many have voted, never what.
- **The receipt.** After voting the voter gets a code. Only a hash of it is kept, in a table of its own. Anyone with the code can check that a ballot with it is in the box. It shows nothing about the choice and cannot be joined to the voter.
- **No time next to a person.** The register keeps the calendar day a person voted (in the society's time zone), never the hour or the minute. A ballot code and a ticket are deleted as soon as they are used, so they keep no person and no time. The signed entry of a vote carries the date (its time is the start of that day), the private code of the voter and no ballot id. This matters in a small society, where voters who vote one after the other could otherwise be matched to what was written in the same step. What is *not* hidden: the order of the signed entries, the day, and any time kept by systems outside Elections (for example the e-mail outbox).
- **One vote.** The register's key is the election and the person; the database refuses a second line. Two votes sent at the same moment give one set of ballots.
- **One step.** The register line, the ballots, the receipt and the signed-trail entry are written together or not at all.
- **A changed box is caught.** Before the count is stored, and again before the result is declared, the register, the ballots, the receipts and the signed trail are checked against each other. A ballot taken out, added, changed or swapped, a register line taken out or added, or a receipt taken out stops the declaration.

All of this is proved by the tests listed below, which read the real database after real votes.

## What the count check proves

Before a count is stored, the register, the ballots, the receipts and the signed trail are compared by number: the votes in the register must equal the ballots, the receipts and the "vote cast" entries of the trail, and the same for paper ballots. A ballot taken out, a register line added, or a trail entry turned into another kind makes the count fail to reconcile and the result cannot be declared. The check counts entries; it does not check their signatures, because that work is done page by page on the public trail so that no single request does all of it. A person who could change the database and also write a matching forged trail entry would not be caught by the count, but the forged entry carries no valid signature and breaks the chain, which anyone can see when the trail is verified (the trail page and the audit export). Verify the trail before declaring a result.

## For an AI helper

Copy this link and paste in your AI to work.

Staff addresses use the Organizer or co-organizer sign-in; the others use the common voter link sign-in. Every request that changes something sends the header `x-vl: 1`.

1. Staff: `POST /api/lists/:sid/elections` to make the draft, `PATCH` to change it, `POST .../notice`, `POST .../candidates/final`, `POST .../open`, `POST .../close`, `POST .../extend`, `POST .../postpone`, `POST .../cancel`, `POST .../nominations/:nid/appeal/decide`; `GET` the list, one election, and the nominations.
2. Anyone with the common link: `GET /api/v/:slug/elections`, `.../:eid`, `.../trail`, `.../results`, `.../report`, `.../challenges`, `.../receipt/:code`.
2b. Signers (no sign-in, a small body): `POST /api/v/:slug/elections/:eid/signing/view`, `.../signing/sign`, `.../signing/decline`. Organizer: `PUT .../signing-rule`; staff: `GET .../signing`.
3. A signed-in voter: `GET .../me`, `.../own-nominations`; `POST .../nominations`, `.../nominations/:nid/withdraw`, `.../appeal`, `.../ballot-code`, `.../ballot`, `.../vote`, `.../challenges`. A holder of a proxy adds `proxyId` to the body of `.../ballot-code`, `.../ballot` and `.../vote`.
4. The people named for the election: `GET .../nominations`, `.../roll?find=`, `.../count`; `POST .../nominations/:nid/decide`, `.../paper/issue`, `.../count`, `.../challenges/:n/answer`, `.../declare`.

## Settings and limits

- `ELECTIONS_ENABLED` is `1` to switch the product on. Anything else keeps it dark.
- A ballot code works for 10 minutes and once; a ticket for 15 minutes and once. A voter can ask for three codes an hour.
- Each online vote can send two e-mails: the sign-in code (not needed when the voter signed in during the last 8 hours) and the ballot code. The daily limits `MAIL_DAILY_CAP` and `MAIL_LIST_CAP` (80 and 25 by default) decide how many people can vote online in a day, so the owner has to raise them for anything but a very small society.
- Weighted votes need online voting and at least 5 voters in every weight group, because a weight shared by fewer people could point to one person.
- Erasing a list (after the retention time, when the owner has set one) removes every person's details and every vote of its elections. The rules, the posts and the public trail stay; they hold no personal data.

## Tests

`test/elections.test.ts` (set-up, notice, nominations, scrutiny, appeals, the final list), `test/elections-vote.test.ts` (voting time, one vote each, tickets and codes, checks on a ballot, paper ballots, the attendance link), `test/elections-count.test.ts` (who counts and when, tallies, recounts, the draw for a tie, paper numbers, challenges, the declaration, a changed box, erasure) `test/elections-secrecy.test.ts` (the shape of the database, no join between voter and choice, the seal, no count before the close, the receipt, one step, two votes at once), `test/elections-auto-close.test.ts` (EL-5: the closing time to the second, the close by itself, once under parallel requests, the count without a manual close, extend and early close, the broken-rule case), `test/elections-postpone-cancel.test.ts` (EL-2: each stage allowed and refused for postpone and cancel, the date rules, the notice version and public record, ballots cast before a postponement counted once and no second vote, everything refused after a cancel, the database locks, parallel postpone / cancel / vote / count races), `test/elections-proxy-ballots.test.ts` (EL-3: a holder with two principals, principal first, holder first, the same proxy used in parallel, principal and holder at the same moment, revoked / run out / over the cap / barred role / not approved, an election without proxies unchanged, cancelled, closed and extended, the shape of the database and the signed entries, the small-number rule, and a changed box caught), `test/election-signing.test.ts` and `test/election-signing-db.test.ts` (EL-7: the rule and DECLARE, signing to FINAL and the declaration, declines and asking again, every input of the version counter proven and falsified, the database refusals and the freeze after FINAL, a recount or a change at the same moment as a signature, ballot secrecy, another list, the limits, erasing with and without the migration, the signer's page, the words), `test/elections-oracle.test.ts` (random votes counted twice, once by the product and once by the test on its own, and compared) and `test/elections-permissions.test.ts` (every address tried by every kind of person). The shared set-up is `test/elections-world.ts`.

## Open items

- **Reminder e-mail before the close (not part of EL-5).** Nothing is sent to voters who have not voted yet when the closing time is near (for example 24 hours and 1 hour before). It needs a place to keep what was already sent, a limit under the daily mail caps and a decision on who may be written to. Not built.

- **Postpone and cancel: rules that differ per country are not built (EL-2).** Not built: a minimum number of days between the notice and the first date, or between a postponement and the new voting day (Elections has no such rule today, only the order of dates and "in the future"); who must be told, how and by when (no e-mail goes out); whether a quorum or a vote already taken carries over to a new date; whether a cancelled election may be re-run with the same nominations, candidates or voter list, and how soon; whether people who already voted may vote again after a postponement; whether a postponement needs a decision of the general body; how long the new notice must stand. Each needs a rule pack for the society's country, checked by a local lawyer. Until then the Organizer decides, writes the reason, and the reason is public.
- **A real `cancelled` value in the status column** needs a table rebuild (see above); left for a time when the table is rebuilt for another reason.

## Not in this chunk

Screens for voters (the team has screens since 0.23.0, see above); Hindi lines for those screens (a native Hindi reader must check them); e-mailing the notice to every voter; ranked or transferable votes; a run-off after a tie (the draw is the only tie rule). See `KNOWLEDGE.md` for the limits that are accepted for now.
