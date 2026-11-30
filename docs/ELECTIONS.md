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
9. **Declaration** (returning officer types `DECLARE`). Only when the challenge time is over, every challenge has an answer, and a fresh look at the box agrees with the stored count: the register, the ballots, the receipts and the signed trail must match, and the same ballots must still give the same fingerprint.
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
3. A signed-in voter: `GET .../me`, `.../own-nominations`; `POST .../nominations`, `.../nominations/:nid/withdraw`, `.../appeal`, `.../ballot-code`, `.../ballot`, `.../vote`, `.../challenges`. A holder of a proxy adds `proxyId` to the body of `.../ballot-code`, `.../ballot` and `.../vote`.
4. The people named for the election: `GET .../nominations`, `.../roll?find=`, `.../count`; `POST .../nominations/:nid/decide`, `.../paper/issue`, `.../count`, `.../challenges/:n/answer`, `.../declare`.

## Settings and limits

- `ELECTIONS_ENABLED` is `1` to switch the product on. Anything else keeps it dark.
- A ballot code works for 10 minutes and once; a ticket for 15 minutes and once. A voter can ask for three codes an hour.
- Each online vote can send two e-mails: the sign-in code (not needed when the voter signed in during the last 8 hours) and the ballot code. The daily limits `MAIL_DAILY_CAP` and `MAIL_LIST_CAP` (80 and 25 by default) decide how many people can vote online in a day, so the owner has to raise them for anything but a very small society.
- Weighted votes need online voting and at least 5 voters in every weight group, because a weight shared by fewer people could point to one person.
- Erasing a list (after the retention time, when the owner has set one) removes every person's details and every vote of its elections. The rules, the posts and the public trail stay; they hold no personal data.

## Tests

`test/elections.test.ts` (set-up, notice, nominations, scrutiny, appeals, the final list), `test/elections-vote.test.ts` (voting time, one vote each, tickets and codes, checks on a ballot, paper ballots, the attendance link), `test/elections-count.test.ts` (who counts and when, tallies, recounts, the draw for a tie, paper numbers, challenges, the declaration, a changed box, erasure) `test/elections-secrecy.test.ts` (the shape of the database, no join between voter and choice, the seal, no count before the close, the receipt, one step, two votes at once), `test/elections-auto-close.test.ts` (EL-5: the closing time to the second, the close by itself, once under parallel requests, the count without a manual close, extend and early close, the broken-rule case), `test/elections-postpone-cancel.test.ts` (EL-2: each stage allowed and refused for postpone and cancel, the date rules, the notice version and public record, ballots cast before a postponement counted once and no second vote, everything refused after a cancel, the database locks, parallel postpone / cancel / vote / count races), `test/elections-proxy-ballots.test.ts` (EL-3: a holder with two principals, principal first, holder first, the same proxy used in parallel, principal and holder at the same moment, revoked / run out / over the cap / barred role / not approved, an election without proxies unchanged, cancelled, closed and extended, the shape of the database and the signed entries, the small-number rule, and a changed box caught), `test/elections-oracle.test.ts` (random votes counted twice, once by the product and once by the test on its own, and compared) and `test/elections-permissions.test.ts` (every address tried by every kind of person). The shared set-up is `test/elections-world.ts`.

## Open items

- **Reminder e-mail before the close (not part of EL-5).** Nothing is sent to voters who have not voted yet when the closing time is near (for example 24 hours and 1 hour before). It needs a place to keep what was already sent, a limit under the daily mail caps and a decision on who may be written to. Not built.

- **Postpone and cancel: rules that differ per country are not built (EL-2).** Not built: a minimum number of days between the notice and the first date, or between a postponement and the new voting day (Elections has no such rule today, only the order of dates and "in the future"); who must be told, how and by when (no e-mail goes out); whether a quorum or a vote already taken carries over to a new date; whether a cancelled election may be re-run with the same nominations, candidates or voter list, and how soon; whether people who already voted may vote again after a postponement; whether a postponement needs a decision of the general body; how long the new notice must stand. Each needs a rule pack for the society's country, checked by a local lawyer. Until then the Organizer decides, writes the reason, and the reason is public.
- **A real `cancelled` value in the status column** needs a table rebuild (see above); left for a time when the table is rebuilt for another reason.

## Not in this chunk

Screens for voters, officials and the Organizer; Hindi lines for those screens (a native Hindi reader must check them); e-mailing the notice to every voter; ranked or transferable votes; a run-off after a tie (the draw is the only tie rule). See `KNOWLEDGE.md` for the limits that are accepted for now.
