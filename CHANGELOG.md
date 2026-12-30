# Changelog

Newest first. Dates are in IST. Every deployed change gets a new version here, in `public/version.json` and in `KNOWLEDGE.md` (see the Version section there).

## Unreleased - 30 Dec 2026 (member types and attendance team; not deployed)

- CHG-TOWNHALL-20261230-MEMBERTYPES: the list team records each person's type (owner, co-owner, first or other tenant, proxy of the first owner, of a co-owner, or of a court) with the proof seen, who checked it and when. The Organizer chooses which types may vote; the others may only attend.
- One vote per home: the person marked present first votes, except that a court's proxy goes before everyone and the first owner goes before a proxy. A first owner can cancel a proxy given by a co-owner of the same unit. Once types are limited, a person with no checked type does not vote; a canceled or expired proxy never votes. A document checked as proof cannot be deleted by the member. A voter or proxy the Organizer names by hand counts when the type given is one that may vote. Before voting opens, every unit with no voter, or whose named person does not get the vote, is listed and must be confirmed. A proxy canceled or run out after opening can no longer use an unused link; a vote already cast stays.
- The Organizer can name an attendance team. It sees name, unit, email address, mobile number and type only from the start time of a session, for 24 hours at most, while it is open, and each opening is logged.
- Co-organizers see all, as the owner decided: names, email addresses and mobile numbers in full on the team's screens, and in the attendance sheet and result files they download. Only the full export of the voter list stays with the Organizer.
- Database migration `0035_member_types.sql` (way back in `migrations-down/`), not applied. Without it the new screens say they are not set up and voting works as before; the co-organizer change and the log line for each opening of an open session apply without it. No switch is changed.

## Unreleased - 29 Dec 2026 (published records for members only; not deployed)

- CHG-TOWNHALL-20261229-PUBLISHED: nothing of a voter list is open without sign-in. A member, Organizer or co-organizer asks for a personal link by email ID and, through it, sees the voter list (flat, weight, verified voter, verified by and when, masked email ID), the attendance of a vote once the Organizer publishes it (yes and no), after voting closes who voted and when (never what was chosen), and the result with totals.
- Each PDF of these says which email ID downloaded it, and each download is logged. The secret ballot PDF is unchanged.
- Voting cannot be opened until the Organizer has published the attendance. A mark made after opening is shown and logged as later.
- `/api/v/<link>/list` (and `.pdf`, `.csv`) now answer only the signed-in team; the vote address holds the result only and answers only the signed-in team: members read the result through their personal link.
- Who voted is left out when the figures could show how a unit voted (fewer than 3 voters, a figure covering everybody, or unequal weights that give a choice away or more than 7 voters).
- No database migration. No switch is changed.

## Unreleased - 29 Dec 2026 (legal wording; not deployed)

- Legal pages say they were drafted with AI and reviewed by the management of IT Services by Rajat Agarwal. Wording only; no price, setting, database or behaviour change.
- The Terms and privacy wording state that voter records are kept always, with no end date.

## Unreleased - 2026-12-28 (owner payment test; not deployed)

- CHG-TOWNHALL-20261228-PAYTEST: a temporary owner-only page at `/paytest/` with a Rs 1 and a US$ 1 test each for the Voter List, meeting attendance and election attendance, through Moneypenny and IT Services. It does nothing unless `PAYTEST_ENABLED` is `1`; only the signed-in `PAYTEST_OWNER_EMAIL` may run it. Settings (names only): `PAYTEST_ENABLED`, `PAYTEST_OWNER_EMAIL`, `MNP_URL`, `MNP_KEY`, `MNP_SECRET`. No price, order or list of the product changes.

## 0.27.7 - 2026-12-28 (not deployed)

Change ID CHG-TOWNHALL-20261228-008. The commit field names `7aeeb01`, the parent of the squash commit on main that bumps the version.

- Terms and Conditions (version terms-2026-12-28-2) gain a Payments heading with the sentence "A wrong or double charge is refunded in full."

## 0.27.6 - 2026-12-28 (live)

A member may have a number from another country: written with + (or 00) and the country code, 8 to 15 digits, it is accepted on lists set to India or the United States too. Pages, messages and Terms (terms-2026-12-28) say "mobile number" (owner order of 28 Dec 2026, which replaces the earlier wording rule for this word only). Numbers written without a country code are checked as before. 

## 0.27.5 - 2026-12-27 (not deployed yet)

The commit field names `0622a7b`, the parent of the squash commit on main that bumped the version.

- After the payment window, a payment that cannot be confirmed now tells the payer one plain sentence.

## Unreleased - 2026-12-28 (VTR-04; not deployed)

The clean-up of old rows, including records a voter withdrew more than 30 days earlier, now runs on the first sign-in request of each day as well as on about one request in twenty (`src/auth.ts`, `purgeDue`). There is still no scheduled job.

## 0.27.4 - 2026-12-27 (not deployed)

Change ID CHG-TOWNHALL-20261227-001. The commit field names `525676f`, the parent of the commit that bumped the version.

- Terms and Conditions (version terms-2026-12-27) name the Grievance Officer and link to the contact details.

## 0.27.3 - 2026-12-25 (not deployed yet)

The commit field names `ab49ad3`, the parent of the commit that bumped the version.

- Terms and Conditions updated (version terms-2026-12-25), with matching wording on the voter page.

## 0.27.2 - 2026-12-03 (rebased 2026-12-04 IST; not deployed yet)

The commit field names `b41a4a9`, the parent of the commit that bumped the version.

- Adds the १३९ mark to every page (and e-mail).

## 0.27.1 - 2026-12-04 IST (live 2026-12-04)

Built 2026-12-03, deployed 2026-12-04 (deploy 6e651eaa). Fix only.

- **Links for voters, attendance and signers**: Voter, attendance and signer links open their own pages again on Cloudflare Pages: public/_redirects now rewrites /v/*, /attend/* and /sign/* to /v/, /attend/ and /sign/ (a rewrite to /x/index.html was not served by Pages, so those links showed the organizer page). Found in the UAT walk of 3 Dec 2026. No other change.

## 0.27.0 - not deployed yet (IST)

The commit field names `66d4bc3`, the parent of the commit that bumped the version. Release date: 2026-12-02 (planned; blank in `version.json` until it is deployed).

US wording and US formats for visitors (owner decision of 1 Dec 2026: the market focus for Townhall is the USA). One additive migration (`0032_list_time_zone_name.sql`; apply it before the code), no new dependency, payments untouched (still off). This note was rewritten after audit B and again after round 2 of the audits of PR 33; everything below is in this one unreleased version.

- **Words**: association (was society), unit (was flat), bylaws (was bye-laws), phone number (was mobile), inspector of elections (was returning officer), annual meeting (was Annual General Meeting), email address (was e-mail ID; "e-mail" is now "email"), enroll / enrollment, cutoff, canceled, organize, authorized. Changed in the pages, the server messages, the emails, the sheet template and the PDF register. The Hindi file keys follow the new English text; the Hindi picker is shown only for an India list or when the address says `?lang=hi` (a visitor already reading Hindi keeps it).
- **Document types**: the stored values are unchanged (the database allows only those words); the pages show Deed or title, Closing statement, Lease, Recorded document and HOA welcome letter through `VL.docLabel`.
- **Dates**: a dues date (and the closing date of a list) is read per country. A United States list reads month/day/year (12/05/2026 is December 5); an India list keeps day-first (12/05/2026 is May 12); 2026-12-05, "Dec 5, 2026" and "December 5, 2026" are read for every country. With no known country a numeric date is refused with a message, never guessed. The template heading and the how-to line say the format. Stored dates are not touched.
- **Time zones**: a list now keeps an IANA zone name (for example America/Chicago), and every time is worked out for its own day, so a list made in December with a July meeting is right by an hour. The browser's zone is sent when a list is made; a US list that arrives with no zone gets America/New_York (never an Indian number). Older lists keep their stored number of minutes and read exactly as before. **One additive nullable column, `societies.tz_name`** (migration 0032); `tz_offset_min` stays NOT NULL and holds the offset on the day the list was made. Server messages and emails of a list with a zone name read "Dec 5, 2026, 6:00 PM CST"; the four sign-link emails (election result, meeting result, minutes signing, minutes reading link) now name the zone of the list and no longer say "(UTC)". An older list (a fixed number of minutes) reads "Dec 5, 2026, 6:00 PM UTC+05:30" in the new time fields, the emails and the sheets below; its older notice sentences keep "2026-12-05 18:00 (UTC+05:30)".
- **Defaults**: United States first in the country list; a roster upload with no country is a United States list, and so is a voter list created with no country (named zone America/New_York); no India fallback for a US list. A US phone number is exactly ten digits (a +1 or 1 is dropped) and is shown as (415) 555-0134; stored digits are unchanged.
- **Sheets**: the template column is "Unit / House / Member ID"; a sheet with the old "Flat / House / Member ID" heading (or "Mobile", or "E-mail ID") is still read.
- **New lists**: created as a United States list; HOA is the first kind offered (the older kinds stay valid). Saving an existing list no longer sends the country.
- **Times a visitor reads (round 2)**: the times that were still shown as a stored ISO value, as a day-month-year date or with a "(UTC)" are now a US date with a 12-hour time and the zone of the list, in the places named here. The signer's page shows the deadline and the meeting start through new fields (`deadlineText`, `startsAtText`; the numeric and local-time fields are unchanged). The election page shows the count times, "Sent" and "Answered" of a challenge, "declared" and the election trail through new `atText`, `filedAtText`, `answeredAtText` and `declaredAtText` fields (the stored-style fields stay). The result's "challenge window is open until" sentences, the "Closed" line of the result sheet and the "Marked at" column of the attendance sheet are written the same way. The history lists use `VL.fmtDate`, which now writes the day without a zero, the time 12-hour with the zone name, and uses the list's zone when the page has it. Stored values are not changed.
- **Spelling**: "Canceled" (was Cancelled) in the election and meeting status words and in the change list, "neighbor", "unit or member ID" in the upload report, "Special meeting" and a plainer "Name was typed with a mistake" in two example texts. Stored status values and audit event kinds are unchanged (labels only).
- **Fix**: sending a bad time zone name or a bad number of minutes together with an unchanged closing time now answers 400 `bad_tz`; it used to fail with a server error.
- **Calendar days and zones (round 3)**: the proxy screens show "Form dated" and "Counts until" as "Dec 5, 2026" through `VL.fmtDay` (which no longer pads the day with a zero); the minutes circulation sentences ("Due on Dec 10, 2026, in 5 days", "Circulated on ... on or before the due date ...") use the same US day (the stored day, `due`, stays ISO); the election schedule list names the short zone of each day (CST, CDT) from a new `scheduleZones` field instead of the IANA name. Saving a list again with the country it already has no longer resets its zone to America/New_York; the default zone is set only when the list is created or its country really changes.
- **Open decision (existing US lists)**: a United States list made before this version keeps no zone name and a fixed number of minutes, so it does not follow daylight saving until it is backfilled with a zone name. The backfill decision is open and nothing here changes those rows.
- **Not changed on purpose**: stored values (list kind, the document type "Society ID", audit event kinds such as `enrolment.closed`, table names), the payment slot (INR order, off), and the brand name "Townhall Records".
- **Prices**: none is shown. No approved Townhall US$ price exists yet, so no figure was written anywhere.
- **Tests**: `test/us-wording.test.ts` now also bans the old words in visitor text and in the Hindi file keys (it reads the words inside `${ ... }` of a template too, and bans Cancelled, neighbour and a day-month-year date), and covers dates (US and India), phone numbers, daylight saving (a December list with a July meeting, the spring and fall change days) and the default zone. `test/us-times-round2.test.ts` covers the four emails, the signer's page fields, the no-country list, the bad-zone refusal and `VL.fmtDate`. The old-reader equivalence test maps the new words onto both answers before comparing.

## 0.26.1 - not deployed yet (IST)

The commit field names `ffcda23`, the parent of the commit that bumped the version. Release date: 2026-12-01 (planned; blank in `version.json` until it is deployed).

Elections (EL-7 follow-ups, still dark). Three small fixes, no migration, no new dependency.

- **Docs**: a signer link alone shows the full totals, ties, candidates and turnout of the stored count while the election is still only counted, before it is declared and before anything is public (no ballot, register line, receipt, other signer or e-mail ID). `docs/ELECTIONS.md` now says so exactly, and no longer says the totals are public.
- **Docs**: "distinct persons" in the signing rule means distinct e-mail IDs. The same ID typed twice (capitals do not matter) is refused; two IDs of one human being count as two people, and the server cannot tell.
- **Fix**: a signing rule saved at the very same moment the returning officer types DECLARE, when DECLARE wins, used to answer a bare conflict. It now answers 409 `declared`: "The result was declared at the very same moment, so the rule was not saved. Nothing was changed. ..." Nothing is written in that path (no rule, no request, no event, no signed-log entry).
- Tests: 1 new in `test/election-signing-db.test.ts` that forces the moment (DECLARE runs just before the rule's own write); it fails without the fix.

## 0.26.0 - not deployed yet (IST)

The commit field names `d3015c5`, the parent of the commit that bumped the version. Release date: blank until it is deployed.

Meetings (MT-7 follow-up, still dark): approval of minutes needs the signing rule in force now. One additive migration (`0031_meeting_minutes_rule_in_force.sql`; apply it before the code), no new dependency.

- **The gap**: minutes could reach the final signed state under a rule of two signers, the Organizer could then raise the number to three (or change the signing roles), and approval still succeeded because only "a request for this text is final" was checked.
- **Now**: approval counts the different people who signed and who hold a signing role of the rule as it is NOW, and refuses with 409 `sign_short` unless there are enough. The message says how many are present and needed and to choose "Ask the signers again" (and to name more people first, if fewer than the number needed are named). The count is checked in the code, again as a statement inside the approving batch (the rule is read there), and by a new trigger `trg_mtg_minutes_approve_rule_in_force`, so a rule raised at the same moment cannot slip through (409, nothing approved).
- **A way to collect more**: a final request that no longer satisfies the rule can be replaced by asking again (migration 0031 relaxes `trg_mtg_msign_requests_update` and `trg_mtg_msign_requests_insert` for exactly that; a final request that still satisfies the rule stays immutable; and the relaxation applies only while the minutes are still the newest draft of a closed meeting, the same states in which a new request can be made: the final request of APPROVED minutes, of an older version, or of a meeting no longer closed stays frozen even if the rule is raised later, because it is approval evidence; the Minutes step then shows no "short" state either). The new request is for everyone named in the roles; they sign again. Nothing is deleted. An open request whose number differs from the rule can also be asked again.
- **Lowering**: signed minutes with enough signatures for the lower number can be approved. **Removing the rule**: no signing requirement, as before. A rule that did not change behaves exactly as before.
- **The screen**: the Minutes step shows state "short" with the same sentence and the numbers.
- **Checked, not changed**: EL-7 (election result signing): the rule cannot be changed once signers were asked (trigger `trg_el_sign_rules_upd`), and the election is declared in the same batch as the last signature, so a raised rule cannot be missed. MT-8 (meeting result signing) has no standing rule: the number is typed with each request.
- Tests: 15 new in `test/meeting-minutes-signing.test.ts` (55 in the file; 12 at first, 3 added after an audit found that the relaxation also let a direct write mark the final request of approved minutes as replaced: approved frozen, older version and reopened meeting frozen, draft case still works; falsified by hand: with the new conditions removed from the trigger 2 of them fail, with the screen condition removed 1 fails, restored all pass); the trigger list test now lists 26 triggers, and the dropped-trigger variant of the approval test drops the new overlapping trigger too (see KNOWLEDGE.md).

## 0.25.0 - not deployed yet (IST)

The commit field names `1442cb3`, the parent of the commit that bumped the version. Release date: blank until it is deployed.

Meetings page (MT-13 follow-up, still dark): one change at a time for the whole page. Page change only: no server change, no migration, no new dependency.

- **The guard**: while any change (POST, PUT, PATCH, DELETE) from `/meeting/` is running, no second one is sent by any other button, form, Enter key or redrawn copy. The person reads "Please wait a moment. The last change is still being saved. Nothing you typed is lost." (shown and announced to screen readers as other messages are). What was typed stays. Reading (GET) is never held, and an action that makes several writes one after another still works.
- **Always released**: after a success, a server refusal, a lost connection, a failed refresh after saving or an error (a `finally`).
- **Covered**: every `act()` (all forms and buttons of the steps, including the confirm-panel Yes buttons), the sign-in forms (send a code, continue), Sign out, and as a last line of defence every write through the page's `api()`.
- Tests: `test/meeting-double-post.test.ts` (8 tests). Falsified by hand: with the guard removed 5 of the 8 fail (3 pass, as they only prove release and reads); with it all 8 pass.

## 0.24.0 - not deployed yet (IST)

The commit field names `865840d`, the parent of the commit that bumped the version. Release date: blank until it is deployed.

Meetings (MT-7, first slice, still dark): minutes are circulated to the members, signed by named signing roles, approved at a later meeting, then frozen. One additive migration (`0030_meeting_minutes_circulation_signing.sql`; apply it before the code), no new dependency.

- **A rule typed by the Organizer** for each kind of meeting: days to circulate after the meeting ends, the signing roles, how many must sign. Every number is optional and none is built in; with nothing typed nothing is shown and approval is exactly as before. Please verify with a local lawyer.
- **The deadline to circulate**: the date the meeting ended in the list's time zone plus the days typed (month ends and IST midnight counted on dates). Shown as not closed yet, due, due today, overdue, or circulated on time or late.
- **Circulation** through the existing outbox, switched by the same flag and mail set-up as other Meetings mail: each member with an e-mail ID gets a personal link once for each version, 25 a press, 4 presses an hour. The link shows only those minutes, never an e-mail ID, name, code or action item.
- **Signing** reuses the signing design and the vendored library. A signature is on the fingerprint of the exact text. Approval is refused until the threshold of different signers; the database refuses a signature, the final mark and the approval if the text moved (a counter bumped by triggers; all 25 triggers are listed in `docs/MEETINGS.md` and a test keeps the list true). After approval the minutes and the signatures are frozen together.
- **The Minutes step** of `/meeting/`: the deadline, the rules form, "Send the minutes to the members" and "Ask the signers to sign these minutes", each with the second step; reads go around the browser cache; one request at a time.
- **Erasing a list** works with and without the migration.
- **Elections, a flaky test explained and fixed**: a recount that had read the election as counted just before the last signature declared it was refused by its own guard and answered `conflict`. It now answers `declared`, as a request a moment later would. The behaviour changed (the answer code), not the test's assertions; a new test forces that moment so every run takes the path.
- **Open items**: the regulator filing tracker is not built; reminders; sending to people not on the roll; a link that works again after approval.
- Tests: `test/meeting-minutes-signing.test.ts` (fixed clocks, races, falsifiability), `test/meeting-minutes-page.test.ts`.

## 0.23.0 - not deployed yet (IST)

The commit field names `deef41d`, the parent of the commit that bumped the version. Release date: blank until it is deployed.

Elections (EL-6, first slice, still dark): the stepwise screens for the election team at `/election/`. One small server fix (the privacy fix below), no migration, no new dependency.

- **One page, ten steps**: set up, notice, nominations, final candidates, voting (with the paper desk), count (with paper numbers), challenge, declare, sign (the signing rule and who has signed) and report.
- **Two sign-ins, as the server has them**: staff for the Organizer and co-organizers; the e-mail code on the common link for the returning officer, counting agents and observers. Buttons are drawn only for a role that may use them; the server refuses the rest and its words are shown as they are.
- **A second step** before the notice, the final list, opening, closing early, making the voting time longer, a paper ballot, a count or recount, the declaration, a cancellation, a postponement and the signing rule: it names the election, says what happens and that it cannot be undone on this page, and has Go back. No browser dialog, no tick box.
- **Guards**: one action at a time for the whole page; searchable and paged lists (elections, the paper desk, the report trail); everything per election starts again on a switch and old answers are ignored; a saved change whose reload fails says so and draws no form; a status region and focus on the confirming button.
- **Ballot secrecy**: only what the server gives that role; no ballot, receipt or vote address is called; the count is read only once the server says there is one.
- **Fresh reads**: the public Elections answers may be kept by a browser for 30 seconds (their headers are unchanged), and the page used to show a stale status right after its own change and offer Count or Declare a second time. Every read and write of the page now asks for a fresh answer. The Meetings page reads only staff addresses and needed no change.
- **Held Enter**: a held Enter key no longer presses "Yes" on the second step (Elections and Meetings).
- **Sign out and sign-in ending**: Sign out waits while a change is being saved; if the sign-in ends in the middle of a visit, the page forgets what it held for that person, the typed e-mail ID too.
- **Privacy fix (server)**: a co-organizer who opened one election (`GET /api/lists/:sid/elections/:eid`) was shown the full e-mail IDs of the nominees; they are now masked, as the nominations list already did. The Organizer still sees them in full. No other staff answer carried them.
- **Open items**: voter screens, Hindi lines, removing a signing rule, an earlier voter list for the notice. See `docs/ELECTIONS.md`.
- Tests: `test/election-screens.test.ts`, `test/election-screens-second-step.test.ts` (a planted variant for each guard), `test/election-screens-roles.test.ts` and `test/election-screens-audit-fix.test.ts` (a fake browser with an HTTP cache reproduces the stale status).

## 0.22.0 - not deployed yet (IST)

The commit field names `a3c6c9c`, the parent of the commit that bumped the version. Release date: blank until it is deployed.

Meetings (MT-13, first slice, still dark): the stepwise screens for the organiser team at `/meeting/`. No server change, no migration, no new dependency.

- **One page, ten steps**: set up, agenda, rules (with the line to verify with a local lawyer), notice, attendance and opening (a link to the Attendance screen), motions (move, type the counts or open and close an online vote, withdraw), result, minutes, signatures on the result, close.
- **Statuses**: Not started, In progress, Done, or Blocked with the reason in plain words. The status comes only from facts the server returned; a refusal from the server is shown as it is and the step is marked Blocked with it. A step not reachable yet has no button.
- **Roles**: the Organizer sees every action; a co-organizer sees only the run of the meeting (motions, counts, minutes). The server refuses the rest whatever the page shows.
- **Safety**: same strict policy as every page, no inline script, every value shown as text, no third party, no e-mail ID, code or link of a signer on the page.
- **Open items**: withdrawing and re-sending a notice, postponing, adjourning, declaring an interest, secret ballot, follow-up actions, the public page, Hindi lines. Listed in `docs/MEETINGS.md`.
- **Audit fixes (same version)**: a second step (naming the meeting, saying it cannot be taken back on this page, with a way back) before the notice or the signing e-mails go out and before closing; any approved voter can be chosen as mover or seconder (search and paging on the existing records address); list and meeting switches start the per-list and per-meeting state again; a saved change with a failed reload is reported as saved, with a reload button and no resubmittable form; focus stays on the current step, the status region is persistent, typed text in other open forms survives a redraw; the Notice step is not Done for a cancelled meeting.
- Tests: `test/meeting-screens.test.ts` (the page against the real handler; blocked states; roles; another list; the gate display shown falsifiable) and `test/meeting-screens-second-step.test.ts` (the audit fixes).

## 0.21.0 - not deployed yet (IST)

The commit field names `3a98479`, the parent of the commit that bumped the version. Release date: blank until it is deployed.

Elections (EL-7, first slice, still dark): signing of the declared result. Migration `0029_election_signing.sql`, additive (six new tables and triggers; apply it before the code; `0027` and `0028` are not edited). Until it is applied the signing addresses answer `not_ready`, DECLARE declares as before, the staff view and the report keep their old shape, and a list can still be erased. **This is an e-mail code confirmation, not a certified electronic signature. Verify with a local lawyer whether it counts as a legal signature where you are.**

- **The rule** (`PUT /api/lists/:sid/elections/:eid/signing-rule`, Organizer only): one to ten signers, `threshold` (n of m) and `windowHours`. Optional: with no rule, **DECLARE behaves exactly as today**. It can be replaced, not yet removed.
- **DECLARE with a rule** asks the signers (after every existing check) and answers `declared: false`. Each signer has a personal link (`/sign/<list link>/election/<election>?t=<token>`) and a 6-digit code. The election is declared **final only when the threshold is reached**, in the same batch as the last signature (declared time, `signoff`, public trail line and one signed-log entry). With a rule, the database refuses `declared` any other way.
- **What is signed:** a fingerprint of everything declared (totals per post, ties and draws, candidates, turnout, the count, the lists it stands on), worked out again at every answer.
- **A changed result is never signed or made final:** `el_sign_versions` is bumped by 21 triggers on every input (election fields, counts, posts, nominations, challenges, and the box after the close); the signature row and the FINAL mark are refused if it moved, and the same is checked in the batch that writes them. A change that is changed back still counts. Signing is also refused (code and database) unless the election is counted, the count of the request is still the latest and reconciled, no challenge is open and the election is not cancelled. After FINAL the database freezes every input, the request, its rows and the rule.
- **Ballot secrecy:** no ballot, register or receipt column was added; the signed document and the page are built from the stored count and the candidates (what the public result page shows); a test scans the source and the signer's answer for anything from the box. Signers see only the declared totals.
- **The signer's page** (`public/sign/index.html`, `public/assets/sign.js`) now also serves election links (the address decides): same token handling, same policy, no tick box, same 4 KB body limit, same allowances (5 tries a link, 30 an hour an address). No e-mail ID, link or code is in any status, report, trail or signed log; the rule's e-mail IDs are erased with the list.
- **Shared with meetings** (behaviour unchanged): the vendored library, the Collector, the stale-result error, the row mappers, the refusal words. The files `src/meeting-signing*.ts` only gained `export` keywords.
- Tests: `test/election-signing.test.ts`, `test/election-signing-db.test.ts` (the rule and DECLARE, FINAL and the declaration, every counter trigger proven and falsified, each database refusal and the freeze shown by dropping its trigger, a recount or a change at the same moment as a signature, secrecy, another list, limits, erase with and without 0029, the page run in a small fake browser, the words, the pins of 0027 and 0029).
- **Not built (open items, `docs/ELECTIONS.md`):** removing a rule, a fresh link for one signer, the code over a second channel, reminders, a public status line, signers chosen from the officials, an outside copy of the chain head, Hindi lines, screens for the Organizer and the returning officer.

## 0.20.0 - not deployed yet (IST)

The commit field names `7cdbe9c`, the parent of the commit that bumped the version. Release date: blank until it is deployed.

Meetings (MT-8 follow-up, still dark). Migration `0028_meeting_sign_open_motion.sql`, additive (four triggers, no table or column; apply it before the code; `0027` is not edited). Nothing else changes for older meetings. **This is an e-mail code confirmation, not a certified electronic signature. Verify with a local lawyer whether it counts as a legal signature where you are.**

- **No signing while a motion is open.** The Organizer's ask is refused (409 `motion_open`) while any motion of the meeting is still moved with no result; the same check is made in the database step that writes the request, and the database also refuses a request, a signature row and the FINAL mark while a motion is open. Why: a FINAL result cannot change, so a motion left open could never be decided and the meeting could never be closed. A motion moved while signing never reaches FINAL (tested in a real race and with the version counter turned off). A request made before this change with a motion left open is refused at the signature (409 `sign_motion_open`, the link is given back).
- **Frozen after FINAL:** `mtg_meetings.number` (with `title`, `meeting_type`, `starts_at`, the id and the list). Closing the meeting stays allowed.
- **The signer's page** at the mailed link `/sign/<list link>/<meeting id>?t=<token>` (`public/sign/index.html`, `public/assets/sign.js`, a rule in `public/_redirects`). It shows the result to be signed (the same facts the fingerprint covers, with no e-mail ID), takes the e-mail ID and the 6-digit code, and signs or declines with a reason. Plain words, no tick box, no agree button, the e-mail code confirmation line and "Verify with a local lawyer", one column and large controls for a phone. Strict policy as the other pages; no referrer; nothing loaded from another site; the token goes only in the body of a call to this site's own API.
- **What the token alone may fetch** (`POST /api/v/:slug/meetings/:mid/signing/view`): the result to be signed, only while the link can still be used; any other state of a link shows one plain sentence. It never shows an e-mail ID, a code, a token or another signer, costs no try, is limited per address and is never cached. The choice and its reason are in `docs/MEETINGS.md`.
- Tests: the open-motion rules (code, database, race, older request, planted variants without each guard), the frozen number, the migration being additive, erase with and without 0028, the view in every state, the page (served headers, wording, a small fake browser that draws it and answers).

## 0.19.0 - not deployed yet (IST)

The commit field names `58bbe80`, the parent of the commit that bumped the version. Release date: blank until it is deployed.

Meetings (MT-8, still dark): the result of a meeting is signed by named persons. Migration `0027_meeting_signing.sql`, additive (four new tables, one small table for the version of the result, and triggers; apply it before the code). Until it is applied the signing addresses answer `not_ready`, the meeting page and the report keep their old shape, and a list can still be erased. **This is an e-mail code confirmation, not a certified electronic signature. Verify with a local lawyer whether it counts as a legal signature.**

- **Asking** (`POST /api/lists/:sid/meetings/:mid/signing`, Organizer only): one to ten e-mail IDs, `threshold` (n of m) and a `deadline`. The e-mails go through the existing outbox (nothing real from a developer machine); outside one the outbox keeps neither the code nor the link token. A request is refused for a meeting that has not begun and for a result with no decided motion. Asking again replaces an earlier request only when nobody answered, the result changed, the deadline passed or the number needed cannot be reached.
- **Answering** (`POST /api/v/:slug/meetings/:mid/signing/sign` and `/decline`, no sign-in): the link token, the 6-digit code and the e-mail ID. A decline needs a reason. 5 tries a link (claimed by one conditional update before the code is looked at), 30 tries an hour an address, a link of another list or meeting is the same as no link.
- **FINAL** only when signatures reach the threshold; each signature is a row of the library's hash chain on the fingerprint of the result, and an entry in the signed log in the same database step (hashes and a private code only).
- **A changed result** makes earlier signatures stale (status `stale`, 0 counted, the link stays usable); asking again restarts. A result that changes while a signature is being checked can never be made final: the database keeps a version counter of the result (bumped by triggers on the meeting fields, the motions and the results, which are all the inputs of the fingerprint), the request keeps the version it was made at, and the signature row, in the same database step as the FINAL mark, is refused if the counter moved; the signer is told the result changed, the attempt stays used, and the status says `stale`. A status that is FINAL for a result that no longer matches shows `mismatch`, never `final`. After FINAL the database refuses any change to the motions, results, votes and agenda items of the meeting, and to the request, its rows and its links.
- **Status** on `GET /:mid`, `GET /:mid/signing` and the report: counts, "Signer 1..n", reasons of declines, the chain check; never an e-mail ID or a code.
- **Vendored unchanged:** the signoff library 0.6.1 in `src/vendor/signoff` with `HASHES.sha256` (the very hashes the package lists), pinned in `test/meeting-signing.test.ts`. No new npm dependency. The library uses `node:crypto`, so `wrangler.toml` now sets `compatibility_flags = ["nodejs_compat"]`; the library is loaded only when signing is used.
- **Not built (open items, `docs/MEETINGS.md`):** a page for the signer, a fresh link for one signer, the code over a second channel, extending a deadline, who may sign, an outside copy of the chain head, a public status line, e-mail delivery events.
- The two public signing answers read at most 4 KB (413 before parsing). The wording scans leave out exactly the six vendored signoff files while each still has its pinned hash; a test proves no text of the library reaches a person.
- Tests: `test/meeting-signing.test.ts` (65 tests, including the real race with `Promise.all` and delays for four kinds of change, fixed clocks, including parallel guesses, replay, stale result, another list, after-final changes, erasing with and without the tables, and falsifiability checks).

## 0.18.1 - not deployed yet (IST)

The commit field names `1a020a9`, the parent of the commit that bumped the version. Release date: blank until it is deployed.

Meetings (MT-3, still dark): fix. With the quorum counted by weight and a quorum of 0 percent (or a repeat quorum of 0 percent on a later sitting), every typed result was refused with `too_many_votes`, because the people present were counted as 0. They are now counted from this sitting's attendance, so the typed count is held to the people present and no more; no quorum is required, and the weight figures stay 0 (no weight is read or made up). If the attendance cannot be read the answer is still "no figure, no quorum". Vote open and close, the report and the public page read the same figures as before. `smoke:pareto` now checks this case instead of skipping it; its 1,000,000 are generated cases (about 0.7 million distinct inputs). No migration, no new dependency.

## 0.18.0 - not deployed yet (IST)

The commit field names `93a33be`, the parent of the commit that bumped the version. Release date: blank until it is deployed.

Meetings (MT-3, still dark): weighted quorum, a repeat quorum and a fallback minimum for an adjourned sitting, a failure action, and business without a quorum marked everywhere. Migration `0026_meeting_quorum_rules.sql`, additive (columns only); apply it before the code. Until it is applied nothing new is read or written, the new values answer "not ready", and erasing a list still works.

- **Five optional rule values typed by the Organizer** (`PUT /rules/:type`): `quorumBasis` (`head` or `weight`), `repeatQuorumPercent`, `fallbackMinPersons`, `failureAction`, `proceedWithoutQuorum`. No law number is in the code. Nothing typed = exactly the old behaviour.
- **Quorum by weight** reads the final voter list pinned when the meeting opens; the present weight is the weight of the lines of the people marked present in this sitting's session. A figure that cannot be worked out (no pinned list, the separate Attendance service, an unreadable session) means no quorum.
- **Repeat percent and fallback minimum** apply from the second sitting only, from that sitting's own attendance only; the fallback counts people and meets the quorum.
- **As of now, in whole numbers.** The quorum is worked out again before each vote opens, when it closes and before a typed result; the needed number is the percent rounded up in integers, so the boundary is exact. A refusal shows the Organizer's failure action and "Verify with a local lawyer."
- **Business without a quorum** only when the Organizer wrote it expressly (and a next step with it); the database refuses the mark otherwise. The motion, the report, the public page, the vote, the answer and the signed log all say it was taken without a quorum.
- **Not built (open item):** proxy in the quorum and in meeting votes. Attendance data cannot carry it safely yet (no link from a proxy to a voter or list line; the separate service has counts only; a vote is one row per list line); written in `docs/MEETINGS.md`. Verify with a local lawyer.
- **Audit fix (second):** a vote opened without a quorum keeps its mark when the rule is saved plain (all five settings cleared) before the close: the result, the signed `vote.closed` entry, the decisions, the report and the public page all carry it, and the vote can still be closed. What is marked now depends on what happened, not on the rule at the time of the close. `0026` (not yet applied anywhere) lets a result carry the mark when its vote does. A rule change while a vote is open is deliberately not blocked.
- Tests: `test/meeting-quorum.test.ts` (30 tests, with falsifiability checks); a new public Attendance function `presentPeople` gives Meetings the unit key and e-mail ID of the people marked present.

## 0.17.0 - not deployed yet (IST)

The commit field names `1d53e0d`, the parent of the commit that bumped the version. Release date: blank until it is deployed.

Meetings (MT-5, still dark): postpone, adjourn, cancel and resume with a new date. Migration `0025_meeting_adjourn_days.sql`, additive; apply it before the code. Until it is applied the older way stands (resume now asks for a reason), the new rule days and a new date answer "not ready", and erasing a list still works.

- **Rule days typed by the Organizer** (optional): `renoticeDays` (least notice of a new date after an adjournment) and `reconveneDays` (least days between the adjournment and the next sitting). Counted with the same calendar or clear day logic as the notice window; a date that is too early is refused and the earliest allowed date is named. Left out, nothing is checked, as before. No law number is in the code.
- **Adjourn with a new date, resume with a reason.** Adjourning always needed a reason and may now carry `startsAt`; resuming needs a written reason. A meeting adjourned to a date cannot resume before it.
- **Public change log** (old date, new date, reason, time) for postponing, cancelling, adjourning and resuming, on the meeting, the public page and the report. No name or e-mail ID. Older meetings show their postponements and cancellations (read from the notices).
- **Sitting counter**: 1, then up by one at each resume; on the meeting, the list, the public page and the report.
- **Attendance of an earlier sitting no longer counts.** The quorum reads the counts of the linked attendance session, which do not know about sittings, so the earlier marks would have counted. At resume the link is set aside (kept in `mtg_sittings`), and every session ever linked to the meeting is kept in `mtg_session_links`. For a sitting after the first, a session linked earlier is refused, and so is any session not created after the latest resume (its creation time is at or after the resume and its row came after every session that existed then, which settles the same millisecond); this stops a session made and marked while the meeting was adjourned. Marks are append-only and cannot be added before a session exists, so a new session holds no earlier marks. A session kept in the separate Attendance service carries no creation time here and cannot be checked, so it is refused for a later sitting. Code and database triggers; a meeting never adjourned behaves as before; before 0025 is applied nothing of this is checked.
- **An open vote when the meeting is adjourned** is ended with no count, said plainly in the answer, the signed log and the change log; the motion is withdrawn and is moved again at the next sitting; the choices stay sealed. The database refuses a meeting that stops being open or changes its date while a vote is open (trigger), and the same batch ends the vote first.
- **Not built (open item, verify with a local lawyer):** carrying a vote or a proxy given before the meeting over to an adjourned sitting.
- Tests: `test/meeting-adjourn.test.ts` (34 tests, including falsifiability checks and the audit probe); two older tests changed because resume now needs a reason and an open vote no longer survives an adjournment.

## 0.16.0 - not deployed yet (IST)

The commit field names `821daf9`, the parent of the commit that bumped the version. Release date: blank until it is deployed.

Meetings (MT-2, first slice, still dark): open (named, not secret) electronic votes inside a meeting. Migration `0024_meeting_votes.sql`, additive; apply it before the code. Until it is applied the new addresses answer "not ready" and erasing a list still works.

- **The Organizer opens and closes** the vote of one motion (`POST .../motions/:xid/vote/open` and `/vote/close`). One motion open at a time in a meeting (the database says so too). Only while the meeting is open, and only when the existing quorum check says the quorum is met; if the quorum cannot be worked out, it is refused. Closing needs the quorum again.
- **Members vote** (`GET` and `POST /api/v/:slug/meetings/:mid/motions/:xid/vote`): signed in on the list link and entitled on the newest final voter list. For, against or abstain; one vote for each person and motion, final, also when sent many times at once; counted by the weight the final list gives to the home (one whole vote when the list gives equal weight). The screen and API say plainly, before the vote, that **this vote is not secret**, and the vote is taken only with `understandsNotSecret: true`.
- **Counting by the server.** Nothing is added up while the vote is open. On closing, the weights are added up and the existing majority rule decides; the result is marked **counted from votes**. Typed counts (a show of hands) stay and are marked **typed**; a motion with a vote refuses typed counts and a motion with typed counts cannot be voted.
- **A motion the bye-laws mark as a secret ballot** (`secretBallot: true` when it is moved) is refused an open vote; every amendment of it carries the same flag (code and database). No amendment can be moved while the vote of the motion is open, and closing a vote refuses while an amendment is pending (code, guarded batch, database), as the typed path does.
- **Who sees what.** While the vote is open nobody can read a choice or weight: the signed `vote.cast` entry holds only a commitment (hash with a random nonce), the team sees only how many (and who) have voted, and the voter sees their own vote. The closing entry then carries every vote with its nonce, so the count can be verified from the trail. The Organizer sees who voted which way once the vote closes; a co-organizer sees names masked; the public page shows totals only, and only after the vote closes. Every step is a signed entry; withdrawing a motion ends its open vote.
- Tests: `test/meeting-votes.test.ts` (43 cases: once only incl. parallel, weighted tally against an independent oracle, quorum refusal, secret refused, typed and counted not mixed, closed vote, roles and CSRF, erase, and the weight multiply and the once-only guard were each broken on purpose to see the tests fail; the eight added after the audit fail on the earlier code).
- **Open items, written in `docs/MEETINGS.md`:** secret ballots, proxy votes, offline sealed ballots, recorded vote on request, a rule that marks a whole kind of meeting as secret, a weighted quorum, a screen for members. No new dependency.

## 0.15.0 - not deployed yet (IST)

The commit field names `f290815`, the parent of the commit that bumped the version. Release date: blank until it is deployed.

Meetings (MT-4, first slice, still dark): the notice window and the notice record. Migration `0023_meeting_notice_window.sql`, additive; apply it before the code.

- **The least and the most days.** A rule can now carry `noticeDaysMax` and a `dayType`: `calendar` days, or `clear` days (neither the day the notice is sent nor the day of the meeting counts). Working days are not built (they need holiday data). No number is written in the code and nothing is filled in. A rule with only `noticeDays` behaves exactly as before.
- **A notice outside the window is refused** with a plain message that says the earliest and the latest allowed date. The same check runs on a postponement and on every new notice version, and dates are read in the list's own time zone (a notice just after local midnight counts as sent on the next local day).
- **Who was entitled to each notice.** One row for each person on the roll with an e-mail ID, for every notice version, with the state of the e-mail: sent, failed or not attempted. Meetings sends no e-mail today, so every row says not attempted; nothing was added that sends, and no mail switch or cap was touched. The team sees who (masked for a co-organizer); the public page shows counts only.
- **Posted on the notice board.** The Organizer records by hand the date a notice was posted, and the record keeps who recorded it. It does not count towards the notice period.
- **Open items, written in `docs/MEETINGS.md`:** working days, delivery events from the mail provider, sending by e-mail, reduced notice by consent, required contents and notice kinds (each to verify with a local lawyer where law matters).

## 0.14.0 - not deployed yet (IST)

The commit field names `72f51a5`, the parent of the commit that bumped the version. Release date: blank until it is deployed.

Elections (EL-3, still dark): proxy ballots from the proxy register.

- A person holding an **approved, unexpired, unrevoked proxy** for an election gets a separate ballot for each person they act for (online: `ballot-code`, `ballot` and `vote` with `proxyId`). Allowed only when the Organizer has set the proxy rules and answered **yes** to "proxy votes on separate ballots"; with no rules or "no", the election behaves exactly as before (default: not allowed).
- **One person, one vote.** A person is voted for once, by themselves or by one holder. If the person votes first, the proxy cannot be used and the holder is told plainly. If the holder voted first, the person is told plainly that they were **represented**; the cast ballot is secret and cannot be withdrawn (docs say: verify with a local lawyer). Revoking or expiry before use stops the proxy, even after the ballot was opened.
- Cap per holder, barred roles and the last day are read from the register **at the time of voting**. Cancel (`cancelled_at`), the closing time, postpone and the automatic close all apply; a ticket from before is refused.
- **Secrecy unchanged.** No ballot column added; the register side gets `el_proxy_voted` (the person represented, the proxy, the holder's private code, the day); the signed entry of a proxy vote is the same as an online vote's (type `election.vote_cast`, channel `online`, the person represented as the pseudonym), so an exported trail cannot count proxy votes, even fewer than 5. Proxy ballots are shown only as one total and only from 5; below that they are merged into the online figure (stored count, facts, report). The check of the box counts online and proxy votes together and compares them with the trail's vote entries.
- **Migration `0022_election_proxy_ballots.sql`** (apply before the code): the table, its append-only and cancelled locks, and a lock on each side that refuses the other, so parallel votes give one result.
- Tests: `test/elections-proxy-ballots.test.ts` (25 cases, including: the exported trail cannot tell a proxy vote from an online vote; a role barred after approval refuses the vote, and the test fails if the `isBannedRole` call is removed; two principals, principal first, holder first, the same proxy in parallel, principal and holder together, revoked / run out / over the cap / barred / not approved, no-proxy elections unchanged, cancelled, closed, extended, secrecy shape, small numbers, changed box caught, locks dropped). The trigger list test names the five new locks.
- **Not built (open items in `docs/ELECTIONS.md`):** proxy votes on paper, quorum, per-country proxy rules. No new dependency.

## 0.13.0 - not deployed yet (IST)

The commit field names `4e88547`, the parent of the commit that bumped the version. Release date: blank until it is deployed.

Elections (EL-2, still dark): postpone and cancel an election.

- **Postpone** (`POST .../elections/:eid/postpone`): draft, notice, final candidate list, voting. A written reason (10 to 300 letters, public). Before voting opens the dates move with the same checks as when the election was made (order of dates), every new date must be in the future, nominations that have opened cannot be un-opened, and once the final candidate list is out only the voting times move. Each postponement is a new notice version (`noticeVersion`), a public append-only record of the old and new dates and the reason (`scheduleHistory`), a line in the election trail and a signed audit entry (`election.postponed`).
- **After voting has opened** (stated in `docs/ELECTIONS.md` as "verify with a local lawyer"): ballots already cast stay sealed and valid, only the closing time moves, only later, by at most 48 hours (the extension rule unchanged), nobody can vote twice. An election past its closing time, or closed, counted or declared, cannot be postponed (it closes by itself).
- **Cancel** (`POST .../elections/:eid/cancel`): draft, notice, final candidate list, voting, closed. A written reason and the typed word CANCEL. Final: no vote, ballot code, ticket, paper ballot, nomination, count, recount, challenge, declaration, results page, report or receipt check afterwards. Ballots are never tallied or shown and stay sealed. The public page says cancelled with the reason; no candidates, turnout or result. A cancelled draft stays hidden. A cancelled election in the voting stage does not close by itself. Lists, detail, voter page, proxy register and the staff "next" text all read it as `cancelled`.
- One guarded batch each, Organizer of the same list only, page header as for the other changes; parallel requests give one result. **No e-mail is sent** (the notice is public on the common link, as before; the answer says `mailed: false`).
- **Migration `0021_election_postpone_cancel.sql`** (apply before the code): the new columns, the schedule record and the locks in the database itself (dates move only with a new notice version and only in the allowed stages; the closing time never shortens once voting has opened; a cancelled election cannot change and takes no vote, ballot, receipt, count, challenge, code, ticket or nomination). The `status` CHECK is not changed (that needs a table rebuild): a cancelled election is stored with `cancelled_at` set and read as `cancelled` in one place; see `docs/ELECTIONS.md`.
- Tests: `test/elections-postpone-cancel.test.ts` (22 cases: every stage allowed and refused, date rules, version and public record, ballots cast before a postponement counted once and no second vote, everything refused after a cancel, the database locks with a lock dropped to prove the test reaches it, and parallel postpone / cancel / vote / count races). All 22 fail against the 0.12.0 source; three planted breaks of the guards (vote guard removed, voting-date rule removed, cancel from counted allowed) each fail at least one. The lock list in `elections-audit-fixes.test.ts` and the address list in `elections-permissions.test.ts` have the new names.
- **Not built (open items in `docs/ELECTIONS.md`):** per-country rules (minimum notice days, carry-over of votes or candidates, re-running a cancelled election, who must be told and how), e-mail of the notice, a real `cancelled` value in the status column. No new dependency.

## 0.12.0 - not deployed yet (IST)

The commit field names `2d9ee67`, the parent of the commit that bumped the version. Release date: blank until it is deployed.

Elections (EL-5, still dark): voting closes by itself at the stated closing time.

- The first request that reads or acts on the election once the server clock reaches `voting_close_at` closes it (this runtime has no scheduled job). One guarded statement (`status = 'voting' AND voting_close_at <= now`) with the trail line and the signed audit entry in the same batch, so it happens once under parallel requests (tested with 16 at once).
- `closed_at` is the stated closing time. The trail line and the audit entry (type `election.voting_closed_auto`) say it closed by itself at the stated time. Staff and public lists, detail, trail, the voter page, count, extend and early close all see the closed election.
- A ballot one second before the closing time is accepted; at the closing time it is refused (as before). The count works with no manual CLOSE. Extending after the time has passed is impossible. Closing early with a written reason is unchanged.
- **Fail closed:** the rule that stops a manual CLOSE (nobody who runs the election may stand) also stops the automatic close. The election then stays `voting`, but no vote is accepted, no count can start and no extension is possible until the rule is mended; the next request closes it at the stated time.
- **Fixed after an independent audit (blocker):** if the close could not be written (broken signing key, database error, busy after retries) every read of that election answered 500, and one failing election took down the whole list. Now a read logs a line with the election id and no personal data and serves the row as stored; one election never affects another; votes stay refused by the clock; count, extend and declare answer a plain error while it is not recorded closed; every later request retries the close.
- Also fixed: when the "nobody who runs the election may stand" rule blocks the close, the staff view says plainly that it has not closed, why, and what to do (it no longer says it closes by itself); the proxy register treats an election past its closing time as over (see docs/ELECTIONS.md for what is not covered); a test fails if the guarded close compares strictly-after instead of at-or-after.
- `getElection` and the public/list functions now take the clock. The test helpers `closeAndCount` and `closeOnly` no longer press CLOSE after the closing time (that now answers `bad_status`).
- Tests: `test/elections-auto-close.test.ts` (14 cases; 7 of the first 9 fail against the 0.11.0 source, the 2 that pass pin behaviour that did not change; of the 5 added after the audit, 4 fail against the audited code and the at-or-after test fails if either comparison is made strictly-after).
- No migration, no new dependency. **Not done (open item in `docs/ELECTIONS.md`):** the reminder e-mail before the close.

## 0.11.0 - not deployed yet (IST)

The commit field names `1e8f825`, the parent of the commit that bumped the version. Release date: blank until it is deployed.

Meetings, Elections and Results can read the separate Attendance service (PLAN-AT1, slice V2). It is **off by default**: with none of `ATTENDANCE_URL`, `ATTENDANCE_PUBLIC_KEY` and `ATTENDANCE_SERVICE_KEY` set, behaviour is the same as 0.10.0 and every existing test passes unchanged. The service is not deployed yet and nothing here ran against a real one; the tests use a fake service with a made-up key. Plain guide: `docs/ATTENDANCE-SERVICE.md`.

- **On** (all three set and right): Meetings, Elections and Results read the service's signed counts file (checked with the pinned key, the list, the session and the age) and, for a paper ballot, the keyed yes/no address. The Voter List attendance addresses answer 404 with a plain message. Nothing is deleted; the tables stay; switching the settings off brings everything back.
- **Half set or wrong** (one or two settings, an address that is not plain https, a bad key): every reader fails closed. Nobody is treated as present, no quorum is assumed (also for a rule of 0 percent), no paper ballot and no result is made, and the Organizer is told which setting is missing. A signed-in staff member can ask `GET /api/attendance-service`.
- **Fails closed** also for a changed or wrongly signed file, a file of another list or session, an open session's file older than 5 minutes, a service that cannot be reached, answers an error, redirects, answers 429, answers too much, or takes more than 6 seconds. An error status never counts as a yes.
- **Safety:** https only, no redirect followed, the address is only the setting plus a link and a session id that must match their patterns; the counts call carries no key, cookie or body; the yes/no call carries only the flat and e-mail ID of the one person; the service key goes into one header and is not in any log, error, audit line, stored row or answer to a browser.
- Tests: `test/attendance-service.test.ts` (55 cases). Key checks were mutated and the mutants caught (signature, list and session, freshness, closed-only, redirect, key on every call, extra answer fields, status of the yes/no, https, half set, quorum on failure, size limit, hidden routes, local fallbacks); one mutant (status of the yes/no not checked) survived the first version of the tests and a test was added for it.
- No migration, no new dependency. `src/attendance-counts.ts` is a copy of the service's reader (0.17.0), pinned by its hash.
- **Not done:** removing the old Attendance code (V3, needs the owner's go); a page for naming a service session (the Organizer's API call takes `<link>-<session id>`); Hindi for the new messages; a key rotation plan; any run against a real service or real Cloudflare; the service's 600 yes/no calls an hour per address is not tested here.

## 0.10.0 - not deployed yet (IST)

The commit field names `e3c0def`, the parent of the commit that bumped the version. The fixes below, made after the first audit and CI run, came later (`d17cd9b`). Release date: blank until it is deployed.

Safer uploads: the readers of uploaded and pasted lists run in time proportional to their size, the work of one upload is bounded, and a column that decides what a person may do is no longer lost. No migration; no snapshot format, schema or stored record changed. Fixes the three faults an audit of the attendance copy of this code found (slow readers, unbounded work, a restriction lost without a word); the attendance copy is not changed here.

**What was wrong, measured on the 0.9.0 code (bun 1.4.4, Windows, one machine, one run each; the tests that show it are named below):**

- An Excel file of 1.6 KB (20,000 row tags that are never closed) took 6.5 seconds to read; 40,000 took 27 seconds. A pasted cell of 100,000 dots took 14.5 seconds, 100,000 commas in a name 15.2 seconds, 100,000 "(" in a heading 10.6 seconds, `=` repeated 100,000 times in the file field 12.6 seconds (the 10.7 million a 12 MB request can hold: hours), 100,000 spaces in the minutes text 8.4 seconds, 80,000 digits through the phone-number and e-mail scan 3.1 seconds. The time grew with the square of the size.
- In the full-size version of these (an 8 MB zip, a 3 MB paste, a 12 MB request) 36 of the 82 cases in `test/sheet-stress.test.ts` were still running after 12 seconds and were stopped; 39 of its 84 tests fail on the 0.9.0 code.
- Work per file was not bounded: a CSV row of 3 million commas (2.8 seconds, 145 MB), a heading row of 1.5 million columns (2.6 seconds), Excel parts of 30 MB each with no limit on cells, strings or styles.
- Rights lost without a word, by running the 0.9.0 code: the same person on two rows (Yes then No in "Allowed to attend") was stored as Yes, the first row won in either order, and the same for Weight; "Nope" in "Allowed to attend" and "heavy" in Weight were read as blank (Yes, weight 1) and the upload went ahead; two "Allowed to attend" columns used the first; an Excel error cell, a formula with no saved result or a missing shared string was blank; the attendance-list upload (`/api/attendance/rosters`) read "Allowed to attend" and then did not store it, so a person marked No could attend.

**What changed:**

- One pass instead of a pattern that starts again at every character, in: the Excel reader (rows, cells, strings, styles, workbook, relations), `cleanName`, `cleanEmail`, the heading reader (brackets), the e-mail scan in `scanPublic` (`src/vendor/masking.ts`, a local change noted in `src/vendor/VENDORED.md`; the findings are the same), the line ends of the minutes text, and the base64 padding in `records/import` and `attendance/rosters`. The number-format test is made once per format. The per-flat grouping no longer copies the whole group for each row. `hasContact` treats a text over 1,000 characters as holding a contact (its callers cut a note to 120 first). The same inputs as above now take 0.5 to 12 milliseconds, and the 10.7 million "=" 32 milliseconds.
- Limits, each with a plain refusal that has a Hindi line: a cell keeps its first 200 characters (dropped while it is read, before anything cleans it); a CSV or pasted row may have 1,000 cells; an Excel file may unpack to 20,000,000 characters in all its parts together (it was 30 MB per part) and may have 400,000 cells, 100,000 row tags, 400,000 shared strings, 65,000 cell styles and 1,000 number formats. These come from this product's own maximums, not from the attendance copy: 6,060 sheet rows times the 61 columns that are read is 369,660 cells; a sheet of that size with every cell filled and styled unpacks to 16.2 million characters (so the attendance copy's 16 million would have refused it); Excel documents a maximum of 64,000 cell styles. A sheet inside these numbers is not refused (`test/sheet-limits.test.ts`). Not changed: 6,000 people, 3 MB of text, 8 MB zip, 12 MB request, 2,000 zip parts, 20 imports an hour.
- Rights (columns Authorized to vote, Weight, Allowed to attend, Allowed to vote, Dues paid on, Reason): the real upload is refused, nothing is stored, and the check (dry run) says why under `rights.wouldRefuse`, with the rows, when: two rows of one person (same ID and e-mail ID) give different answers (either order); a value cannot be used (not Yes / No, a weight that is not a positive number, a date that is not understood, an Excel error cell, a formula with no saved result, a shared string that is not there, a value over 200 characters); a reason for not voting is written for a person the sheet also says may vote; two columns are headed for one right; or the heading of a right sits past the 61st column of an Excel sheet (nothing is read there; before, it was lost). The refusal sentences name rows and are English only. Rows the upload leaves out anyway (no ID, no e-mail ID, a person already on the list) never stop it; a Host's upload does not read "Authorized to vote" (it is not stored for a Host), so a bad value there does not stop it. A weight on one row and a blank on the other is not a disagreement (the blank takes the flat's weight, as before). The organizer page and the attendance page show the refusal; the organizer page shows no confirm button, and the attendance page turns "Make the list" off (after the audit: it used to stay on and the real upload then refused with the same words) until the sheet is changed.
- The attendance-list upload now stores "Allowed to attend" (a person marked No cannot be marked present). Lists made before this release are not changed. The other right columns mean nothing on an attendance list and are not checked there.
- Not changed, said so that it is not mistaken for a gap: a column whose heading is not one of the known ones (for example "Attendance allowed") is not read and is listed as an unknown column; "Dues paid on" with the dues check on and no date still means not paid (as before); a lone person in a flat is authorized by default (as before).

**Proof (all in `test/`; the 0.9.0 code is kept in `test/stress/reference/` for comparison and is never imported by `src`):**

- `sheet-equivalence.test.ts` (14 cases): the new reader, `cleanName`, `cleanEmail`, the heading reader, the CSV reader and the whole importer give the same rows, counts, problems or message as 0.9.0 on 600 + 300 random Excel files, 4,000 random strings, 1,500 heading rows, 1,500 CSV texts, and 1,200 CSV, 600 pasted and 500 Excel generated sheets with all 11 columns and odd values (title lines, repeated headings, bracketed headings, bad numbers and dates, names in capitals, Hindi names); 0 differences. The meant differences are the 200-character cell, the 1,000-cell row, and the limits.
- `redos-text.test.ts` (4): the new e-mail scan finds the same matches in the same places as the 0.9.0 pattern on 20,000 random strings, and `scanPublic` gives the same findings on 6,000.
- `rights-fail-closed.test.ts` (71): every refusal above for each column, both orders, Excel and CSV, Organizer and Host, `records/import` and `attendance/rosters`; and that sheets that were fine still go in the same (59 of the 71 fail on the 0.9.0 code; the other 12 are the "same as before" cases and pass on both).
- `sheet-limits.test.ts` (15): each limit accepted at its number and refused one over, and the full sheet above is read.
- `redos-faults.test.ts` (9): the small, quick versions of the faults above; all 9 fail on the 0.9.0 code (6.5, 14.5, 15.2, 10.6, 12.6, 3.1 and 8.4 seconds, and two that were accepted instead of refused) and pass now.
- `sheet-stress.test.ts` (84): the full-size worst cases, each in its own process with a kill timer, run two at a time; the time limits are in "After the audit and the first CI run" below (the first version said 2 seconds for all and four at a time, and three scan cases then failed on the GitHub runner). The times and the memory of the process are printed by the test. Other worst cases through the real routes: 10.7 million "=" in `records/import` and in `attendance/rosters`, a 3 MB paste with a cell of dots, scans at the real maximum (see below).
- One older test changed: `test/attendance-round7.test.ts` expected a workbook whose sheet id is `((` to give "That file could not be read." (the id was put into a regular expression); the id is now looked for as plain text, so it gives "The first sheet of the Excel file could not be found.", which has a Hindi line. The count of Hindi lines written in 0.3.3 is unchanged; the six new lines have their own block in `public/assets/lang/hi.js`.
- Before and after, same machine: `bun install --frozen-lockfile` ok; `bun run typecheck` clean; `bun run test` 672 pass, 3 fail, 56,716 expects, 675 tests in 48 files before; 869 pass, 3 fail, 120,316 expects, 872 tests in 54 files after. The same 3 tests fail before and after: scan tests in `attendance-round7.test.ts`, `attendance-round12.test.ts` and one more of the same kind ("no source holds a consent tick box", "no checkbox in any file under public/ or src/", the scan for possessive words); the one I read fails because the scan gets Windows file paths with backslashes. They are reported, not changed, and they cannot check the new text on Windows (the new text was searched by hand for those words). There is no `check` script in this repository.

**After the audit and the first CI run (same version, still 0.10.0, not deployed):**

- The first CI run on Linux failed three stress cases ("scanPublic of 6 million 'a@'", "of a, 12 million dots, @", "of 4 million 'a@b.'") that each took over 2 seconds on the runner (1.1 seconds here with four cases at a time). **The real maximum:** the scan was tested on 12 million characters, which a 12 MB request could carry through a few fields that were scanned before any length check (the reason of a reopen, of a record correction and of a removal, with no limit; they are stored in full). Every other caller checks the length first (titles, names, notes, reasons: 300 characters or less; the minutes: 20,000; a unit: 40; a cell: 200; `hasContact`: 1,000), and a log entry is built by the server from checked values. Now `noContactDetails` refuses a text over 20,000 characters without reading it ("Please keep the reason under 20,000 letters."; the longest text any field accepts is the minutes at 20,000), so the most any scan reads from a request is 20,000 characters. The stress cases for `scanPublic` now use 500,000 to 1,000,000 characters (25 to 50 times that; the old pattern would need minutes at that size and is killed at 30 seconds), and one case gives `noContactDetails` 20,000 and 12 million characters. The 12-million cases for `scanPublic` itself were replaced, not deleted, for that reason: no route can reach it.
- The e-mail scan is a little faster too: the domain after each "@" is checked by a loop, not by one regular expression per "@" (500,000 "a@" took 1.07 s, now 0.4 s; 83,000 "a@b.c " 0.67 s, now 0.28 s; same matches: `redos-text.test.ts` still compares it with the original pattern on 20,000 random strings).
- **Time limits, with headroom.** Two limits instead of one: 2 seconds for the scans, exports and single-huge-cell cases (the slowest took 0.2 s here) and 8 seconds for a file of up to 20 MB unpacked, 400,000 cells, 6,000 full rows and the routes (the slowest took 1.2 to 1.3 s, the all-limits file; the others 1.0 s or less). Every case runs in at most a third of its limit here (light 10x, heavy 6x), checked over three runs, because a runner is slower and has two cores; the cases run two at a time (was four). The limits do not prove linear time: the old code is quadratic and takes minutes to hours at these sizes, so it is killed (now at 30 seconds) and fails either way; the limits only catch a reader that has become several times slower. The all-limits file, which was given 3 seconds before, is now just in the heavy group. `round7.test.ts` had a bound of 100 ms for an answer that must not wait for a 120 ms mail; it is now 400 ms for an 800 ms wait. The 9 cases of `redos-faults.test.ts` (500 and 300 ms bounds) take 10 ms or less each.
- Not tightened, on purpose: 20,000,000 unpacked characters, 400,000 shared strings and cells. A full 6,060 x 61 sheet is 369,660 cells and 16.2 million characters, so these leave 8% and 23% of room; tighter would refuse a real sheet. (The audit's note on memory stands: a 390,000-string file took about 135 MB of process size here.)
- Dues paid on reads "15-Nov-2026", "15 November 2026", "15 Nov 26" (also "15-Nov-26", "15/Nov/2026", "15.Nov.2026"); a real date is stored. Before, the first form and the third were "not understood" in this version (and stored as nothing in 0.9.0). Still not understood: "Pending", "Paid", "Nov 15, 2026", "15th Nov 2026", "31 Nov 2026", text around a date.
- A dash, "NA" or "N/A" (any case) in Dues paid on or Weight is blank, as in 0.9.0 (no dues date = not paid, no weight = 1), not a refusal. "Pending", "Paid", "1 vote" and the like are still refused. In a Yes / No right column: a dash is No, in 0.9.0 and now (restrictive, so kept as it is); "NA" and "N/A" were read as blank, meaning Yes (a permission), so they are still refused.
- The refusal for two rows of one person that disagree names only the columns in which they differ (`rights.conflictFields` is new in the check's answer; the old `conflicts` rows are unchanged).
- The tests for these are in `test/usability-fixes.test.ts` (29 cases; the file does not load on the code before this commit). The attendance page cannot be run here (no browser), so its test reads the source for the three lines that do this.
- Before and after this step, same machine, Windows, bun 1.4.4: `bun install --frozen-lockfile` ok; `bun run typecheck` clean; `bun run test` 869 pass, 3 fail, 120,316 expects, 872 tests in 54 files before; 898 pass, 3 fail, 120,429 expects, 901 tests in 55 files after. The same 3 scan tests fail as before (the Windows path problem above). Not run: Linux, the GitHub runner, a Worker.

**Not done / not verified:** the memory and CPU limits of a real Cloudflare Worker were not measured (the process sizes above are bun on Windows, and include the input built in the same process; a 20 MB unpacked file is more than the 16 MB the attendance copy allows); real Excel, LibreOffice or Google Sheets files were not used (the sheets are made by the tests); parallel requests and real D1 were not tried; the attendance copy of this code (a separate repository) is not changed; the refusal sentences that name rows have no Hindi line; the six new Hindi lines need a native reader. The slowest file the limits accept took 1.2 to 1.3 seconds to read here, with one other case running at the same time (2.0 seconds with three others, which is what the first CI run was measured against).

## 0.9.0 - not deployed yet (IST)

The commit field names `4308e9f`, the feature commit this release was built on (the parent of the bump commit). Release date: blank until it is deployed.

Eligibility snapshot version 3, first step of giving Attendance its own repository (slice V1 of PLAN-AT1). One new way to ask for the snapshot; every existing address, the final list's fingerprint and every signed snapshot issued before work as before. No migration.

- New: `GET /api/v/<link>/snapshot?asOf=YYYY-MM-DD&snapshotVersion=3` gives version 3. It adds, inside the signed body, each person's `name`, `issuedTo` (the e-mail ID of the Organizer who asked) and `list` (`name`, `country`, `tzOffsetMin`), and keeps every field of version 2. There is no `team` field: co-organizers are invited again by the product that reads the file.
- `proxyEvent` in version 3: optional. Named, the file carries `proxyEvent`, `proxyFor` and `proxiesFor` as version 2 does. Not named, there is no proxy data (`proxyFor` is null, the proxy tables are not read), as in version 1.
- Who may ask is the same as for version 1, or stricter: only the Organizer of the list, signed in as staff. A co-organizer gets 403, a voter or a signed-out visitor 401, an Organizer of another list 404, an uploaded attendance list 404, an open list 409 `not_frozen`, an erased list 410 `erased`. The role is checked again inside the snapshot code, and `issuedTo` is always the caller (after a list is handed over, the new Organizer's e-mail ID, not the person who made the list). Same hourly limit (60 per list, all versions together). The audit line `snapshot.issued` is the same, with one extra word `version: 3` for version 3 only; no names and no e-mail IDs.
- Unchanged: a request that names no version, or any value other than the exact `3`, gets version 1 (or version 2 with `proxyEvent`), byte for byte as before. `docs/snapshot-v1.json` and `docs/snapshot-v2.json` are untouched. The verifier now accepts versions 1, 2 and 3; each signs with its own prefix.
- Personal data: version 3 carries names and e-mail IDs. Keep the file only where the Organizer chose to, never in a public place or a code repository, and a consumer must pin the list's public key.
- Files for the other repositories: `docs/snapshot-v3.json` (the schema, `additionalProperties` false) and `docs/snapshot-v3.example.json` (a made-up signed example with its test key; `sample.example` addresses only; made by `scripts/gen-snapshot-fixture-v3.ts`). Plain guide: `docs/SNAPSHOT.md`.
- Tests: `test/snapshot-v3.test.ts` (13 cases) and two files of expected answers in `test/fixtures/` written by the code before this change. One older test changed: `test/snapshot.test.ts` used 3 as its example of an unknown version; it now uses 4, because 3 is a known version.
- Not done: the Attendance side (reading the file, its own sign-in and audit), the other slices of PLAN-AT1, a list of the co-organizers in the file (decision D4 says no), and deployment.

## 0.8.0 - not deployed yet (IST)

The commit field names `9ed3c5d`, the feature commit this release was built on (the parent of the bump commit). Release date: blank until it is deployed.

Proxy register. New addresses and one new table set; every existing address, the final list's fingerprint and every signed snapshot issued before work as before.

**Deploy order: apply migration 0019 and then 0020 to the database before the code.** (The code still lets erase, record-document upload and the plain snapshot work if it runs before 0020; the proxy addresses and `proxyEvent` need 0020.) Migration 0020 was edited after the first audit, before it was ever applied anywhere; there is only one 0020 file.

- New: a person on the approved list can appoint one holder to act for them at one meeting or election (voter page, Step 8, "Appoint a proxy"), with the signed form (PDF, JPG or PNG, 400 KB at most). The Organizer checks it under More, Proxies: Approve, or Not approved with a reason the person can read, the same two answers as for records. Taking a proxy back (by the person, or by the Organizer with a reason) is a new row; nothing is edited, and a revoked proxy never comes back. To appoint again, lodge a new one.
- No limit is built in. The Organizer types (or a rule pack's `proxy_*` values pass in, with their source and confidence): the most people one holder may act for, the days after the date on the form until a proxy runs out, the hours before the meeting or voting by which it must be lodged, the roles that may not act as a proxy, whether the form is needed, and the two flags carried for Meetings and Elections (counts towards the quorum, votes kept apart). A missing value is named and refused; until the rules are set nothing can be lodged.
- Refused with a plain message: no rules yet, a date that has not come or has run out, a proxy that would run out before the day of the meeting or voting, a lodging after the deadline, a barred role, a missing answer to the barred-role question, a missing form, a holder who is the same person, a holder who cannot take another, a second live proxy for the same person. The database keeps the cap, the one-live-proxy rule, the barred-role answer and the run-out-before-the-event rule itself, and a decision only after the state before it.
- **Barred roles (audit round 1, B1).** The system has no source for a holder's role, so when the rules bar any role the person lodging must choose: one barred role (refused) or "None of these", with nothing preselected; a missing or unknown value is refused by the server and by the database. The free text is optional information (a plural such as "managers" now also matches a barred word). The Organizer's review shows the answer and the free words, and approving needs the Organizer's own answer, a worded button "Approve: the holder is not in a barred role" (no tick box); the server and the database refuse an approval without it, and the audit line records it.
- **Holder is full (N4).** The refusal at lodging is now neutral ("This person cannot take a proxy for this one. Please choose someone else.", code `holder_unavailable`) so a member is not told that another e-mail ID holds a full set. Chosen: neutral wording. It is not a proof of secrecy, since a refusal still differs from a success, so attempts are rate-limited too. The Organizer still gets the plain reason at approval.
- **Limits (N3).** Every attempt counts against 200 a day per person; only an attempt that passes every check and reaches the insert counts against the 20 lodgings a day. Refused attempts can no longer lock a person out.
- **Run-out before the event (N1).** A proxy whose last day is before the day of the meeting or voting is refused at lodging and at approval, and by the database, with a plain message. The expiry is still counted from the date on the form (the owner has not said whether it should be counted from the meeting; not decided here).
- **The Organizer is shown** when the holder is not on the final list (N6): the proxy would have no line in the snapshot.
- The form is personal data: the same limits and share of the list's document space as other documents, erased with the list. Only the Organizer and the person who appointed can open it; the holder sees that they hold a proxy (the other person's e-mail ID masked) but never the form; a co-organizer, another voter, a signed-out visitor and an Organizer of another list get nothing. Each opening by the Organizer is one signed audit line with ids only. No e-mail is sent.
- **Snapshot (audit round 1, B2).** A request without `proxyEvent` is exactly the version 1 file it always was: same shape, `snapshotVersion` 1, never refused because of proxies, no proxy data, and the proxy tables are not read. Only a request naming a meeting or election with `&proxyEvent=<id>` gets proxy data, always as `snapshotVersion` 2 (`docs/snapshot-v2.json`): `proxyEvent`, `proxyFor` (the first) and `proxiesFor` (all, on a holder), counted from proxies approved on or before the date asked for, not revoked by it and not run out (the last day counts), when the holder and the person who appointed are on the final list and the latter may vote. An unknown, empty or foreign `proxyEvent` is refused (400). `docs/snapshot-v1.json` is byte for byte the file of the base; the extra file `snapshot-v1.1.json` of the first attempt is removed. The verifier accepts both versions; each signs with its own prefix.
- **Before migration 0020 (N2).** Erase, record-document upload and the plain snapshot no longer need the proxy tables.
- New migration `0020_proxies.sql` (rules, proxies, history, forms, one view; the first three are append-only). Plain guide: `docs/PROXIES.md`. Tests: `test/proxies.test.ts`.
- Not done: Hindi lines for the new voter-page text, e-mails about a proxy, re-reading a deadline when a meeting is moved, proxy ballots and the quorum count themselves (Meetings and Elections read the flags and the snapshot), removal of proxy forms for voters who withdrew (they go with the whole list's erasure), whether the expiry should count from the meeting instead of the form date (needs the owner), and a check of the law values and rule-pack sources (this repository has no pack file).

## 0.7.0 - not deployed yet (IST)

The commit field names `ad2d4e7`, the feature commit this release was built on (the parent of the bump commit). Release date: blank until it is deployed.

Eligibility snapshot contract v1. A new address only; every existing address, the live preview and the final list's fingerprint work as before.

- New: `GET /api/v/<link>/snapshot?asOf=YYYY-MM-DD` returns the frozen final list for one date as one signed JSON file (`snapshotVersion` 1) that Attendance, Meetings and Elections can all read. For each person: e-mail ID, unit, capacity, canVote, canAttend, weight (in thousandths), weight basis, arrears flag at that date and proxy link. With it: the list fingerprint, a snapshot fingerprint and an Ed25519 signature made with the list's own key (the key of the signed audit trail).
- Refused with 409 `not_frozen` until the list is frozen (and again after it is reopened). Bad or missing dates get 400.
- Personal data, never public: only the Organizer of the list, signed in as staff, can ask. A co-organizer gets 403, a voter signed in on the common link or a signed-out visitor gets 401, an Organizer of another list gets 404. The answer is never cached. Each issue is one signed audit line (date, fingerprints and counts, no names or e-mail IDs).
- Arrears at a date: nothing is due before the dues cut-off; from the cut-off on, a person is in arrears unless a dues date on or before that date is on the record. No number of days of grace is used (that comes from the rule pack in a later change).
- Not available yet, so the field is there and is null (never invented): the weight basis (head, unit or share value; a list stores only equal or unequal weight), and the proxy link (the proxy register is a later change). The arrears flag is null when the dues check is off, and for a list frozen before this version (its dues dates were not kept).
- New migration `0019_snapshot_dues.sql`: the dues date is kept with each line of a final list from now on. The final list's own fingerprint is unchanged.
- Files for the other repositories: `docs/snapshot-v1.json` (the schema) and `docs/snapshot-v1.example.json` (a made-up signed example with its public key). How a consumer verifies: `docs/SNAPSHOT.md`. Tests: `test/snapshot.test.ts`.

## 0.6.0 - not deployed yet (IST)

Elections, first chunks and the fixes after three audit rounds. The commit field names `0123e5e8`, the merge of main that this release was built on (the parent of the bump commit). Before the merge with main this was two notes, 0.4.0 and 0.4.1; they are one release now because main had moved on to 0.5.0. The migration is `0018_elections.sql` (it was `0012_elections.sql`; attendance uses 0012 to 0015, Results 0016, Meetings 0017).

### First chunks (was 0.4.0)

Elections, first chunks. Dark: every address answers "not found" until `ELECTIONS_ENABLED` is `1`. No payment code.

- New product inside the Voter List app for a society election on the frozen final voter list: draft, notice (rules fixed in the pages and in the database), nominations with a proposer and a seconder, scrutiny by the returning officer, appeals decided by someone else, the final candidate list (contested, unopposed or vacant posts, with a fingerprint), voting, closing and extending (never shortening), the count, recounts, a challenge time with written answers, the declaration by the returning officer, and one public report.
- Voting online (a ballot code by e-mail, then a one-time ticket, then the vote), in person with paper ballots (given only to people on the list, and only to people marked present when an attendance session is named), or both.
- Secret ballot: the register of who voted and the sealed ballots share no column; a ballot has a random id, a post, a weight and a sealed choice, with no voter, no time and no counter. A blank ballot is made for every contested post. Receipts are kept only as hashes. Nothing is added up before the close.
- The count is checked against the register, the ballots, the receipts and the signed trail before it is stored and again before it is declared; a changed box stops the declaration. A tie is settled by a draw that anyone can repeat from public facts.
- New migration `0018_elections.sql` (append-only register, ballots, receipts, counts and trail; rules frozen after the notice). Erasing a list removes every person's details and votes of its elections.
- Plain-English guide: `docs/ELECTIONS.md`. Tests: `test/elections.test.ts`, `test/elections-vote.test.ts`, `test/elections-count.test.ts`, `test/elections-secrecy.test.ts`, `test/elections-oracle.test.ts` (random votes, counted by the product and by the test, then compared) and `test/elections-permissions.test.ts` (shared set-up in `test/elections-world.ts`).

### Fixes after the third audit round

- A candidate who joins the team (co-organizer) while voting is open now stops the closing and the extending of the voting, as it already stopped the opening: answer `staff_stands`, nothing changes, and both work again once the nomination is withdrawn or rejected or the person leaves the team. Tested, and the test fails without the check.
- The documentation says what the count check does and does not do (`docs/ELECTIONS.md`, "What the count check proves").
- A co-organizer may be the returning officer; this is the documented design (the returning officer cannot be the Organizer, cannot open the voting and cannot decide an appeal) and is tested. The audit asked whether it should be stricter; that is an open question for the owner, not changed here.
- A test asserts the audit lock exists before it is dropped on purpose.

### Fixes after the audit (was 0.4.1)

Elections fixes after the audit of the first version. Still dark behind `ELECTIONS_ENABLED`. No payment code.

- Secret ballot in a small society: no exact time of voting sits next to a person. The register keeps only the day (YYYY-MM-DD, in the society's time zone); a used ballot code and a used ticket are deleted in the same step as the vote, so no used code or ticket keeps a roll row id or a time; the exact times of asking for a code are cleared; the signed entry of a vote carries the date (its time is the start of that day) and no ballot id.
- The Organizer and every co-organizer of the list cannot stand, checked at nomination and again when voting is opened, also for a co-organizer added after the nomination.
- The returning officer cannot be the Organizer, cannot open the voting and cannot decide an appeal.
- The count's check of the signed trail reads the entry's fields (`json_extract`), not the exact spelling of the entry.
- Tests: a failing test for each of the above, a list of the database locks by name (a rename fails with the name), a test that the ballot-update lock works, and a test that `public/version.json` names the newest entry's own commit.
- The migration was changed in place because it has not been released. A database that already ran the old one must be made again (nothing is deployed yet).

## 0.5.0 - not deployed yet (IST)

The commit field names `1c9f10b0`, the merge of main that this release was built on (the parent of the bump commit).

Townhall Meetings, first chunks. API only, no screens, and dark: every Meetings address answers "Not found." unless `MEETINGS_ENABLED` is `1`. Help and the checkpoint table are in `docs/MEETINGS.md`.

- Rules for each kind of meeting (annual, special, committee, emergency): days of notice, quorum percent and the bye-law clauses. The Organizer sets them; nothing is defaulted, so a missing rule fails closed.
- A meeting, its agenda (for information or for decision) and its notice. A notice shorter than the rule is refused. The notice has a fingerprint that anyone can recompute. After the notice, the agenda and the date, place and kind of meeting are fixed by the database; a change needs a new notice.
- Chair and secretary (and a timekeeper). The quorum is read from Attendance's public counts; no Attendance table is read. Opening needs the noticed time, a chair and a secretary.
- Motions: mover and seconder, amendments one level deep, declared interests, withdrawal (never deletion). A counted result needs a quorum, named counters and a stated majority, and it can never be changed.
- Adjourn, resume, close and points of order, each logged with the time.
- Minutes: drafts by a person or an AI helper (an AI draft needs a person to accept it), approval at a later meeting, then frozen. A correction is a new version with a reason. Follow-up actions with owner, due date and status.
- A public page (API) that shows only what the Organizer chose and never a name or e-mail ID, a calendar file, and a JSON report with its own fingerprint.
- Every step is in the signed log (ids, counts, fingerprints and private codes only). Erasing a list removes every meeting record.
- New migration `0017_meetings.sql` (it was `0012_meetings.sql` before it was merged with the attendance and Results work: attendance uses 0012 to 0015 and Results 0016); its tables, indexes and triggers start with `mtg_`. Elections still carries a `0012` file and is renamed the same way (0018) when it is merged.
- 46 new tests in `test/meetings.test.ts`.
- Not built: screens, e-mailing of notices and reminders, papers, speaker list, PDF report, price. The money flag is untouched.

## 0.4.1 - not deployed yet (IST)

Fixes to Results (first chunk) after two audits.

- Merged with the attendance work of main (0.3.12). The Results migration is renumbered from `0012_results.sql` to `0016_results.sql` because attendance uses 0012 to 0015. The attendance tests that pinned the then-current version number now check that their own release entry is still in `public/version.json`.
- A masked result (the public page, and what a co-organizer sees) is now built only from structured fields: ids, counts, fingerprints, kinds, codes and masked names. Free text is left out: title, reference, motion texts, post names, the reason of a correction, the event and attendance titles, the words of the rules and the texts of the checks. A name typed into any of them can no longer show. The co-organizer sheet is built the same way. Only the Organizer sees the full text.
- The public check no longer returns the internal audit sequence numbers (`declared.auditSeq`, `final.auditSeq`); public result pages leave out `auditSeq` and `finalAuditSeq` too.
- Every note in `public/version.json` now names its own commit, and the top-level commit is the newest note's commit (the 0.4.0 note pointed at the wrong one). A test keeps them in step.
- Tests added: a raw name planted in every free-text field is absent from the masked public JSON, the co-organizer view and the co-organizer sheet (and shown to the Organizer); a hidden and a masked result on one list give a public list with only the masked one; erase is refused for a co-organizer and for the Organizer before the retention time; the guide test also reads check codes written as `level:`; the public check has no sequence numbers; two version tests.
- Test count from the real run: 364 tests in 27 files before, 368 in 28 files after (results: 28 before, 30 now; counting rules 31; guide 3; version 2). The 62 tests named under 0.4.0 were 31 + 28 + 3 at that time.
- The guide `docs/RESULTS.md` now says where the link for an AI helper comes from.

## 0.4.0 - not deployed yet (IST)

Results, first chunk (API only, dark). Full notes: `docs/RESULTS.md`.

- A closed meeting or election is entered by the Organizer (`POST /api/lists/:sid/results/closings`). It is kept as entered and never changed.
- The server makes a draft result from it: the outcomes, the rule in words, the checks, a fingerprint and a challenge window (48 hours unless the Organizer chose 0 to 720). Nothing about the outcome is typed in.
- After the window, and only with no failed check, the Organizer types FINAL. The database refuses a final result with a failed check, and refuses any change to a declared result.
- A mistake is put right by a correction with a reason: a new result that points at the old one. The old one stays, marked as replaced.
- The Organizer chooses who may see a result: hidden (the default), masked names or full names. Public pages ask search engines not to list them.
- A sheet download, a check anyone can run, signed audit lines with ids, counts and the fingerprint only, and erase together with the list.
- New tables and guards in migration `0016_results.sql`. Every Results address answers "not found" unless `RESULTS_ENABLED` is `1`; it stays unset until the owner's go-ahead.
- 62 new tests (31 for the counting rules, including seeded random posts; 28 through the real handler and migrations, including two requests at the same moment; 3 that keep `docs/RESULTS.md` in step with the code).
- Not built yet: screens, e-mails, PDF with QR code, WhatsApp share, other languages, challenge forms, sign-off by e-mail, delivery from the Meetings and Elections products.

## 0.3.12 - not deployed yet (IST)

Fix after round 18 of Attendance chunks 1-2. The commit field names `2fd57cf1`, the head this was built on (the parent of the bump commit).

- Tests: a co-organizer is refused when moving a decided person (with or without a mark), the Organizer may move an unmarked one, and the check inside the save is proven by a planted variant without it.
- Tests: the commit named for 0.3.11 is the parent of the commit that bumped the version.

## 0.3.11 - not deployed yet (IST)

Fix after round 16 of Attendance chunks 1-2. The commit field names `7bad80f9`, the head this was built on.

- A co-organizer cannot move a person who has an attendance mark to another flat, even when the Organizer has not decided yet whether the person may vote ("Only the Organizer can move a person who has been marked present."). The mark check is repeated inside the same save. The Organizer can still move them.
- The on/off buttons in the list settings are switched off when the settings are read-only; `VL.toggle` takes a switched-off state.
- Hindi checks: each reviewed pattern is pinned for four samples; a planted pattern that differs for one sample is caught.
- Tests: the entries of `version.json` without a commit are exactly the versions before 0.3.3.

## 0.3.10 - not deployed yet (IST)

Fix after round 15 of Attendance chunks 1-2. The commit field names `9a8f91a8`, the head this was built on.

- A person who moves to another flat no longer changes the flat shown for past sessions: the flat is kept on the mark (migration `0015_attendance_unit_at_mark.sql`, `att_marks.unit_at_mark`, filled in for older marks). The sheet, the CSV and the people list show it; marks stay append-only.
- The documents-required button lost an unused id.
- Tests: move after a mark; migration fill-in; no update of a mark; remove and add back a person with marks; every release in `version.json` names a different commit.

## 0.3.9 - not deployed yet (IST)

Fix after round 14 of Attendance chunks 1-2 (two audits of 0.3.8 found three tick boxes still in the product). The commit field names `b69ea3da`, the head this was built on.

- No tick box anywhere: row select (`organizer-work.js`), Close enrolment now (id `cn`, `organizer-work.js`) and Documents required (id `ld`, `organizer.js`) are now on/off buttons (`role="switch"`, `aria-pressed`, the words On/Off or Select/Selected, 44 px high). Same behaviour, same server calls, same saved value. One helper, `VL.toggle`, in `ui.js` builds them.
- Tests: a scan fails on any checkbox in `public/` and `src/` (the allowed list is now empty); the helper is run against a minimal fake page; the documents-required value round-trips on and off.

## 0.3.8 - not deployed yet (IST)

Fix after round 13 of Attendance chunks 1-2 (two audits of 0.3.7 found three Medium defects and two Low). The commit field names `1ec24618`, the head this was built on.

- Freeze: the two acknowledgement tick boxes are now a plain button, "Yes, freeze anyway". It sets the same confirmation field the box did, so the server check is unchanged. The server messages no longer say "Tick the box".
- Docs: README and ASSUMPTIONS now say that there is no tick box; pressing the confirm button after the notice is the act, recorded with the time and terms version. KNOWLEDGE.md lists the three checkboxes that remain (row select, close enrolment now, documents required), each a plain setting.
- Attendance: when two marks by one e-mail ID meet at the same moment, the answer is the plain "one person" message (a UNIQUE failure of the index is no longer a 500).
- Tests: the checkbox scan also fails on a box labelled agree, understand, looked at or accept; the Hindi consent exemptions are pinned to their exact Hindi; the English keys of `hi.js` are scanned for the possessive words; the page route check resolves the `base()` helper.

## 0.3.7 - not deployed yet (IST)

Fix after round 12 of Attendance chunks 1-2 (two audits of 0.3.6 found two Medium defects and one Low).

- Tick box removed: `addRecord` no longer asks for `agreed` (an old client that sends it is ignored); the error code `need_agreed` is gone (nothing else used it, and it had no message-table entry). The Add a person dialog has no checkbox; it shows the line "The person will see this record when they sign in with this e-mail ID, under the Terms and Conditions." with the Terms link. The generic checkbox field of the dialog helper was removed too. The `record.added` trail row still records who added it.
- Tests: a scan of every `.js` and `.ts` source under `src` and `public/assets` fails on a consent tick box, "tick the box" or "I agree"; the Hindi consent test now runs each pattern function on sample inputs and scans the Hindi it writes, and a planted case proves it fails.
- README: migration range corrected (0001 to 0014; sibling PRs add 0012 files that are renumbered at merge).

## 0.3.6 - not deployed yet (IST)

Fix after round 11 of Attendance chunks 1-2 (two audits of 0.3.5 found two Medium defects).

- Undo race: the check that stops an undo from taking off the list a person with an attendance mark now also runs inside the database batch. A mark that lands between the first read and the batch gives the plain 409 message and changes nothing (before, it was a foreign-key error and a 500). The list of actions also stops offering that undo.
- Trigger too wide: migration 0013 let any mark be deleted for a person with status removed. Migration `0014_attendance_purge_marker.sql` drops and recreates the trigger: a mark can be deleted only when its list is erased, or while the 30-day clean-up of a withdrawn voter has set a purge marker (`att_purge`) in the same batch. A person only removed by the team keeps the marks. 0013 is left unchanged.
- Tests: the failing clean-up is forced inside its own batch and the log line is checked for personal data; the status after withdraw is asserted; the version test fails (never skips) without git, compares the newest commit with the real parent of the bump, and the wording scan also reads ASSUMPTIONS.md and README.md.

## 0.3.5 - not deployed yet (IST)

Fix after round 9 of Attendance chunks 1-2 (an independent audit of 0.3.4 found one High defect).

- A voter who withdrew after being marked present could never be erased: after 30 days the clean-up (`purgeStale`) hit the foreign key from `att_marks` to `voters` and failed, and because it runs on about 1 in 20 sign-in requests, sign-in answered 500 for everyone. Now the clean-up deletes that person's attendance marks in the same batch, before the voter row. The choice is to delete, not to keep an anonymous count: a session's present count drops by the erased person's mark. Migration `0013_attendance_purge.sql` changes the delete trigger of `att_marks` so a mark can be deleted when its person's record is no longer on the list (status removed); marks of people still on the list stay append-only.
- Sign-in: a failing clean-up is logged ("purgeStale failed", no personal data) and never turns a sign-in into an error.
- Undo of a record that an import or a host added, when that person already has an attendance mark, answers 409 (`has_attendance`) with a plain message and changes nothing. (Removing the marks first was not chosen: marks are append-only.)
- Tests: `test/attendance-round10.test.ts`; the version test fails when a commit named in `public/version.json` does not exist.

## 0.3.4 - not deployed yet (IST)

Fixes after round 8 of Attendance chunks 1-2 (two independent audits of 0.3.3 failed it; this round closes the open Medium findings and the cheap Lows).

- The public session list (`/api/v/<link>/attendance` and the one-session answer) no longer shows the title or the place for any kind of list. Until now a list made from an uploaded sheet still showed them to anyone who held its link. Now only a voter who signed in with the e-mail code for that link and is on its list sees them (for a Voter List and for an uploaded sheet alike); the Organizer and co-organizer pages show them as before. This is the owner's privacy-favouring default, and the owner can change it (see `ASSUMPTIONS.md`, round 8).
- An e-mail ID is tidied the same way everywhere it is compared with the list or turned into a private code in Attendance (`myRows`, `markSelf`, `mark`, the one-mark rule and the public list): spaces, capital letters, `mailto:`, angle brackets and a trailing dot or comma, using the same `cleanEmail` the sign-in and the uploads use. One e-mail ID marks one person in a session however it is typed, and the same person is never counted twice. The enrol and upload paths (`importer.ts`, `review.ts`, `records.ts`, `attendance.ts`) already stored the tidied value; a test now says so. A `+tag` is kept as part of the e-mail ID (there is no rule that joins `a+tag@x` with `a@x` anywhere in the product), so those are two e-mail IDs.
- Cache: a request to the public session list that carries any cookie gets `private, no-store`; only a request with no cookie at all may be cached for 30 seconds (`public, max-age=30`, `Vary: Cookie`).
- `public/version.json`: the 0.3.3 entry named the same commit as 0.3.2 (`86394a1`). It now names `2bd234f`, the commit 0.3.3 was built on. Each of the two newest entries carries its own `commit`, and the top-level `commit` is the newest one's (`c93930d` for this version).
- Tests: the list of Hindi lines for a native reader must match the lines added exactly, in count and in words (before, it only checked there were more than 38); the Hindi consent scan also catches the Hindi words for rule, accept and permission, and a test shows a line with any of them fails it; the wording scan for possessive words also reads `KNOWLEDGE.md` and `CHANGELOG.md`. The `docs/` folder is not scanned: its notes are working papers, not screen text, and several older ones use those words.
- Open for the owner: the Hindi lines still need a native Hindi reader (unchanged); whether `a+tag@x` should be the same e-mail ID as `a@x`.

## 0.3.3 - not deployed yet (IST)

Fixes after round 7 of Attendance chunks 1-2.

- The public session list of a Voter List link (`/api/v/<link>/attendance` and the one-session answer) no longer shows the title or the place. It still shows the time, how, state and counts. A voter who signed in with the e-mail code for that link and is on its list still sees the title and place; that answer is never cached, and the public answer varies by cookie. A list made from an uploaded sheet keeps showing titles and places (a question to the owner, below).
- One e-mail ID marks one person in a session, even when it is on more than one flat. The voter page says so before the button, and a second try gets a plain message (`one_per_email`). The Organizer and co-organizers can still mark the other flats. Migration 0012 holds the same rule in the database for marks made by e-mail code.
- A co-organizer's view is now stated: the page says "Limited view" (the Organizer's says "Full view"); the sheet's column names say "(partly hidden)" and the file is `attendance-sheet-limited.csv`; the find box takes a flat or member ID only (a name typed there showed which row held it). The session answer carries `view`.
- Hindi lines for texts the server builds that had none: the sheet reader messages, the two code limits, the same-moment and already-closed messages, the failure message, the messages for a phone number in a title, place or name, the country names, and the count ("3 of 10") in the sessions table. The mode texts (In person, Online, Offline) already had Hindi lines; a test now ties every server-built text to a Hindi line. Every Hindi line added is listed in `lang/hi.js` as needing a native Hindi reader. No Hindi on any consent line.
- The wording scan for possessive words (the owner's rule) now covers every source file, the dev scripts and all pages, reads template strings fully, and a second scan checks the real answers, e-mails and sheets. One dev seed message was fixed.
- The upload form shows only the sheet reader's own messages, each with a Hindi line. A fault inside the reader or the decoder (a damaged zip, a bad sheet id, characters that are not base64) now shows "That file could not be read." instead of the engine's own English words.
- Pressing Mark present twice for the same flat at the same moment keeps the answer "This person is already marked present." (the one-person message is for another person).
- A first load that fails (not a missing sign-in, which opens the sign-in page, and not a closed list) shows a plain message and a Try again button on both pages, instead of a Loading line that never ends.
- The voter page header showed the names of page parts instead of the e-mail ID and had no Sign out button; fixed.
- Question for the owner: should the title and place of a list made from an uploaded sheet also be hidden from people who are not signed in? Today they are shown (the order named Voter List links only).

## 0.3.2 - not deployed yet (IST)

Fixes after round 6 of Attendance chunks 1-2.

- One list of every error message the pages can show (`src/error-messages.ts`); the server takes its attendance messages from it and a test checks each has a Hindi line (the country message had none; added).
- The test for the notice line also checks Hindi values, not only keys.
- An e-mail ID with no dot in its domain (a@localhost) is masked after the first letter.
- Each Mark present button in the Organizer table has an aria-label with the flat or member ID.
- The three Organizer sign-in routes are also checked in the pages test.

## 0.3.1 - not deployed yet (IST)

Fixes after round 5 of Attendance chunks 1-2.

- The Organizer sign-in page shows the e-mail ID masked after the code is sent.
- The voter page shows a plain closed message when the list is closed or erased.
- Hindi lines for the server error messages (to be checked by a native Hindi reader).
- Tests: formula-safe CSV cells, the three Organizer sign-in routes, the wording of the mark screen.

## 0.3.0 - not deployed yet (IST)

Attendance chunk 2: the screens.

- New Organizer page at `/attendance/`: sign in, choose a list or upload a sheet, create a session, see who is marked, mark present (Organizer and co-organizer), close a session (Organizer), download the attendance sheet as CSV.
- New voter page at `/attend/<link>`: sign in with the e-mail code, see open sessions, mark present in an online session. In-person and offline sessions say to ask the Organizer or a co-organizer.
- The attendance sheet CSV lists everyone who may attend with Present Yes or No, how and when marked. A co-organizer gets masked names and e-mail IDs. Cells that start like a formula are defused. Each download is written to the signed log (counts only, no personal data).
- New API: `GET /api/attendance/lists`, `GET /api/lists/:sid/attendance/sessions/:aid/sheet.csv`, `GET /api/v/:slug/attend/me`.
- Hindi lines for every new plain sentence. The notice line with the Terms link has no Hindi line, by the owner's rule.
- No tick boxes, no payment text, money flag still off.

## 0.2.4 - not deployed yet (IST)

Fixes after the fourth audit of Attendance chunk 1.

- Voter List staff pages (records, team, publish, erase and the rest) answer 404 for a list made from an uploaded roster. Attendance and the signed audit trail still work for it.
- The roster list name is cleaned of control characters and is at most 80 letters, as the session title is.
- Migration 0011 uses `CREATE TRIGGER IF NOT EXISTS`, so it can run twice.
- The close-session answer names its counts (eligible, present) instead of spreading them.

## 0.2.3 - not deployed yet (IST)

Fixes after the third audit of Attendance chunk 1.

- A voter can mark themselves only until 12 hours after the session starts. The Organizer and co-organizers can still mark.
- A roster upload with a country that is not in the list is refused with a plain message. Before, it quietly got India time.
- Migration 0009 is back to its first content (it may have run somewhere). The 80-letter title limit is now enforced by triggers in new migration 0011.

## 0.2.2 - not deployed yet (IST)

Fixes after the second audit of Attendance chunk 1.

- Sign-in (`verify`) and self-mark answer 410 for an erased list, as the first step does.
- The Excel roster preview now needs a listed Organizer, as the upload does. Before, any signed-in e-mail ID could use it.
- A voter can mark themselves only from 15 minutes before the session starts.
- The database title limit is 80 letters, the same as the code. Migration 0009 was edited in place; it was not applied anywhere.

## 0.2.1 - not deployed yet (IST)

Fixes after the audit of Attendance chunk 1.

- Erasing a list now removes its attendance sessions and marks. Before, one mark made the erase fail.
- A mark can be deleted only when its list is erased. Marks still cannot be changed, and cannot be deleted in any other case. Migration 0010.
- The public attendance pages answer 410 for an erased list, as the sign-in step does.
- A session title is at most 80 letters and a place at most 120. Control characters are removed.

## 0.2.0 - not deployed yet (IST)

Attendance Management, first chunk. API and tests only; there are no screens yet.

- An Organizer makes an attendance session for a list: title, date and time, place, and how people are checked (in person, online or offline).
- The Organizer or a co-organizer marks a person present. In an online session a voter can mark themselves after signing in with the code sent to their e-mail ID.
- One mark per voter per session. The database refuses a second one, and marks cannot be changed or deleted.
- A closed session takes no more marks.
- Co-organizers see names and e-mail IDs masked, as in the Voter List.
- Public counts (people on the list and people present) at `/api/v/<link>/attendance`, with no names, e-mail IDs or flat numbers.
- Every session, mark and close is in the signed audit trail, with private codes only.
- An organizer with no Voter List can download an Excel (or CSV) template and upload it. The preview refuses rows with no e-mail ID and says why. The upload makes an attendance-only list.
- Migration 0009 adds `societies.purpose`, `att_sessions` and `att_marks`.
- Not in this change: screens, notification e-mails, payment and packages, live codes, check-out, proxies, reports and the sign-off names. The payment slot stays off.

## 0.1.0 - 17 Nov 2026 (IST)

First versioned release. This describes the product as it already was; nothing in the behaviour changed.

- The git history starts at the public snapshot of 17 Nov 2026, 17:45 IST (commit `1259492`). Earlier history was removed, so no older versions can be listed.
- Voters open one link per list, sign in with e-mail and a 6-digit code, enrol, send their records and see where things stand. The voter page is in English and Hindi.
- The Organizer and up to 10 Hosts check records, approve or send them back with a reason, and publish.
- A draft list is public at once and can be replaced. A final list is frozen at a cut-off time, signed, and has a proof page anyone can check.
- A signed, hash-chained audit log records who did and opened what.
- Database migrations 0001 to 0008 are included. 0008 is for the central payment service.
- The payment slot is off by default. Voter List holds no Razorpay key.
- Per the README, only a preview copy has been deployed and nothing is live. Deploying needs the owner's go-ahead.
