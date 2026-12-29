# Townhall Meetings (first chunks, API only)

Version 0.5.0, work package `th-meetings`. **Dark and not deployed.** The only screens are the signer page (`/sign/...`) and the organiser steps page (`/meeting/`, MT-13). Every Meetings address answers "Not found." until the owner sets `MEETINGS_ENABLED` to `1`. This page is the help for people and for AI helpers (checkpoints CP-233 and CP-245, as a document; a page for it comes with the screens).

## What Meetings does, in plain words

A meeting starts as a draft: a title, a kind (annual, special, committee or emergency), a date and time, a place and a way to meet (in person, online or offline). The Organizer builds the agenda, then sends the notice. The notice is refused if it is shorter than the days of notice the bye-laws need for that kind of meeting. Once the notice is out, the agenda and the date, place and kind of meeting are fixed. A change needs a new notice.

On the day the Organizer or a co-organizer opens the meeting (the chair and the secretary must be named first). Decisions need a quorum, which is read from Attendance. A motion has a mover, a seconder and a stated majority. The result is entered with the vote counts and the names of the people who counted, and it cannot be changed or deleted. After the meeting closes, minutes are drafted (by a person or by an AI helper), and they are approved at a later meeting. Approved minutes are frozen, and a correction is a new version with a reason. Follow-up actions have an owner, a due date and a status.

Nothing in Meetings invents a legal number. The days of notice and the quorum percent come from the Organizer, once for each kind of meeting. If they are not set, the notice and the decisions are refused.

## Switching it on

- `MEETINGS_ENABLED` must be exactly `1`. Any other value, or none, keeps every address at "Not found." (the same answer as an address that does not exist, even when signed out).
- Meetings is for a Voter List. A list made only for attendance from an uploaded sheet gets "Not found." too.
- This change does not switch anything on and does not touch any live setting. Switching on is the owner's step.

## Who may do what

- **Organizer**: sets the rules, creates and changes meetings and agendas, sends, withdraws, postpones and cancels notices, names the officers, closes the meeting, approves minutes.
- **Co-organizer**: reads everything (names and e-mail IDs are masked), opens, adjourns and resumes a meeting, logs points of order, moves motions, records results, drafts minutes and keeps the action items.
- Nobody signed out, and nobody from another list, can reach any meeting address (401 or 404).

## Steps for an AI helper (CP-233)

When the help page is built, the link to this list of steps will sit beside the sentence "Copy this link and paste in your AI to work."

Every call needs the signed-in staff session. Every change also needs the header `x-vl: 1`. Answers are JSON. A refusal has `error` (plain words) and `code`. **[HUMAN]** marks a step a person must do or tick; an AI helper must stop and ask, and must never invent the answer. Paths start with `/api/lists/:sid/meetings`.

1. **[HUMAN]** Read the rules in the bye-laws and set them for the kind of meeting: `PUT /rules/annual` with `noticeDays`, `quorumPercent` (0 means "no quorum needed", on purpose), `clause` (the bye-law), `adjournClause` (what the bye-laws say when there is no quorum). Optional since 0.18.0: `quorumBasis`, `repeatQuorumPercent`, `fallbackMinPersons`, `failureAction`, `proceedWithoutQuorum` (see MT-3 below). Optional since 0.15.0: `dayType` (`calendar` or `clear`) and `noticeDaysMax` (the most days; needs a day type). See "The notice window" below.
2. Create the meeting: `POST /` with `title`, `type`, `startsAt` (local time, for example `2026-12-05T18:00`), `place`, `mode`, and, for a quorum, `attendanceSessionId` of an Attendance session of the same list. `visibility` stays `private` until the Organizer chooses.
3. Add the agenda: `POST /:mid/agenda` for each item with `title`, `kind` (`information` or `decision`), `minutes` and `note`.
4. **[HUMAN]** Check the agenda, then send the notice: `POST /:mid/notice`. A short notice is refused with the earliest allowed date.
5. **[HUMAN]** Name the chair and the secretary (and a timekeeper if wanted): `PUT /:mid/roles` with `{ chair: {name, email}, secretary: {name, email} }`.
6. **[HUMAN]** At the noticed time the chair opens the meeting: `POST /:mid/open`. Attendance is marked in Attendance, not here. Read `GET /:mid/quorum`.
7. For each decision item: `POST /:mid/motions` with `itemId`, `text`, `majority` (`simple`, `two_thirds` or `three_quarters`), `moverVoterId`, `seconderVoterId`. An amendment adds `amendsMotionId`. Anyone with an interest: `POST /:mid/motions/:xid/interests` with `voterId`.
8. **[HUMAN]** The counters count the vote. Enter it: `POST /:mid/motions/:xid/result` with `method`, `for`, `against`, `abstain` and `countedBy` (one to five named people, not the chair alone). Without a quorum the result is refused with the legal next steps.
9. **[HUMAN]** Close the meeting: `POST /:mid/close`. Add the people who validated and supervised: `POST /:mid/people` with `role` (`validated_by` or `supervised_by`), `name`, `email`.
10. Draft the minutes: `POST /:mid/minutes` with `body` and `source` (`human` or `ai`). Always a draft.
11. **[HUMAN]** A person reads an AI draft and accepts it: `POST /:mid/minutes/:vid/accept`.
11a. Optional (MT-7): type the rule for the minutes, **circulate** them to the members, and ask the signing roles to **sign** them; see "Minutes: circulate, sign, approve, freeze" below. With a rule that asks for signatures, approval waits for them.
12. **[HUMAN]** At a later meeting the Organizer approves the minutes: `POST /:mid/minutes/:vid/approve` with `approvedInMeetingId`. After that they are frozen.
13. Add the actions: `POST /:mid/actions` with `text`, `ownerName`, `ownerEmail`, `dueDate` (`YYYY-MM-DD`). Update with `PATCH /:mid/actions/:aid` and `status` (`open`, `done`, `dropped`).
14. Read the result: `GET /:mid/decisions`, `GET /:mid/minutes`, `GET /:mid/report.json` (with its own fingerprint), `GET /:mid/calendar.ics`.

## All addresses

Staff, under `/api/lists/:sid/meetings`:

| Address | What |
|---|---|
| `GET /rules`, `PUT /rules/:type` | the rules of each kind of meeting |
| `POST /`, `GET /`, `GET /:mid`, `PATCH /:mid` | create, list, read, change (date, place and kind only while a draft; visibility and the attendance link until closed) |
| `PUT /:mid/roles`, `POST /:mid/people` | officers; observers, validated by, supervised by |
| `POST /:mid/agenda`, `PATCH` and `DELETE /:mid/agenda/:iid` | agenda (draft only) |
| `POST /:mid/notice`, `/revise`, `/postpone`, `/cancel` | send, withdraw (with a reason, then a new version goes out), postpone, cancel |
| `GET /:mid/notice-recipients?version=N`, `POST /:mid/notice-board` | who was entitled to a notice version and the state of the e-mail (all `not_attempted` today); record by hand that the notice was posted on the notice board |
| `POST /:mid/open`, `/adjourn`, `/resume`, `/close`, `/points` | the run of the meeting. `/adjourn` needs `reason` and may carry `startsAt` (a new date); `/resume` needs `reason` (0.17.0, see MT-5) |
| `GET /:mid/quorum`, `GET /:mid/decisions` | the quorum now; the motions with results and interests |
| `POST /:mid/motions`, `/motions/:xid/withdraw`, `/interests`, `/result` | motions (a motion can be moved with `secretBallot: true` when the bye-laws need a secret ballot for it) |
| `POST /:mid/motions/:xid/vote/open`, `/vote/close`, `GET /:mid/motions/:xid/vote` | the open (named, not secret) electronic vote: the Organizer opens and closes it; the team reads it (turnout while open, totals and names after it closes) |
| `GET` and `POST /:mid/minutes`, `POST /minutes/:vid/accept`, `/approve` | minutes (approval needs the signatures when the rule asks for them) |
| `GET /minutes-rules`, `PUT /minutes-rules/:type` | MT-7: the rule for the minutes of one kind of meeting (days to circulate, signing roles, how many must sign); the Organizer types it, every number is optional |
| `POST /:mid/minutes/:vid/circulate`, `POST` and `GET /:mid/minutes/:vid/signing` | MT-7: send the minutes to the members (Organizer); ask the named signing roles to sign them (Organizer); the signing status (no e-mail ID, no code) |
| `GET /:mid/minutes` | also carries `rule`, `circulation` (with the deadline) and `signing` once a rule was typed or something was sent or signed; with none of those it has exactly the three parts it had |
| `GET` and `POST /:mid/actions`, `PATCH /:mid/actions/:aid` | follow-up actions |
| `POST /:mid/signing`, `GET /:mid/signing` | MT-8: the Organizer asks named people to sign the result (`signers`, `threshold`, `deadline`); the status of signing, with no e-mail ID and no code (a co-organizer may read, only the Organizer may ask) |
| `GET /:mid/report.json`, `GET /:mid/calendar.ics` | the report (it carries the `signing` status once signing was asked); the calendar file |

Members signed in on the list's common link, under `/api/v/:slug/meetings/:mid/motions/:xid/vote`: `GET` shows the motion, the plain words that the vote is not secret and the homes this e-mail ID may vote for; `POST` with `{ choice: "for"|"against"|"abstain", understandsNotSecret: true, rollId? }` puts the vote in (final).

Signers, under `/api/v/:slug/meetings/:mid/signing/view` (the result to be signed, with the link token alone), `/sign` and `/decline` (`POST`, no sign-in: the personal link, the code and the e-mail ID the link was made for are the proof; see MT-8 below).

Public, under `/api/v/:slug/meetings` (`GET` only, `noindex`): the list, `/:mid` and `/:mid/calendar.ics`. What shows depends on `visibility`: `private` shows nothing, `notice` shows the notice and the agenda, `all` also shows the decisions (without names) and the latest approved minutes. A person's name, e-mail ID or flat is never on a public page.

## The notice window and the notice record (MT-4, first slice, version 0.15.0)

Still dark. Migration `0023_meeting_notice_window.sql` (apply it before the code). No law number is written in the code: every number is typed by the Organizer in the rules. If a value is not typed, Meetings behaves as it did before and never fills one in.

**The rules** (`PUT /rules/:type`) take three optional values besides `noticeDays` (the least) and the quorum:

- `noticeDaysMax`: the most days between the notice and the meeting (1 to 3650, not below `noticeDays`). It needs a `dayType`.
- `dayType`: how days are counted. `calendar` counts days on the calendar of the list's own time zone (a notice on the 1st for a meeting on the 8th is 7 days). `clear` counts the same way but neither the day the notice is sent nor the day of the meeting counts (the 1st to the 8th is 6 clear days). Nothing else is accepted.
- With no `dayType` (every rule made before 0.15.0, and a rule saved again without it) the old count applies exactly: whole 24-hour days from the moment the notice is sent, a notice sent exactly on the line is allowed, and there is no latest day.

**The check.** A notice is refused (409, code `short_notice` or `long_notice`) when the meeting date is outside the window, with a plain message that says the earliest and the latest allowed date, how the days were counted and the time zone. The same check runs for the first notice, for every new notice version (after a withdrawal) and for a postponement. With a day type the dates are read in the list's time zone, so a notice sent ten minutes after local midnight counts as sent on the next local day. With a day type a meeting time that has already passed is refused as well. Each notice keeps the least, the most and the day type that applied (`requiredDays`, `requiredMaxDays`, `dayType`); a notice made under an old rule states none of the new fields, so its fingerprint can still be recomputed.

**Who was entitled, and the e-mail.** When a notice version is made (a notice, a postponement or a cancellation), one row is kept for each person on the roll with an e-mail ID at that moment, in the same step as the notice. The row holds the voter's id and a status: `sent`, `failed` or `not_attempted`. **Meetings sends no e-mail today, so every row says `not_attempted` ("Not sent: Meetings does not send e-mail yet"), and nothing was added that sends.** The existing mail path, its switches and its daily caps are not touched and not turned on. The statuses `sent` and `failed` exist for the day a send is built on that path; a row can move once, from `not_attempted` to one of them, and cannot be deleted. The team reads the list at `GET /:mid/notice-recipients?version=N` (the Organizer sees names and e-mail IDs, a co-organizer sees them masked) and the counts (`entitled`, `sent`, `failed`, `notAttempted`) in `GET /:mid`. The public meeting page carries the counts only, never a name or an e-mail ID.

**Posted on the notice board** (`POST /:mid/notice-board` with `postedOn`, a date `YYYY-MM-DD`): the Organizer records by hand that the current notice was put on the notice board. The date is kept with who recorded it (the Organizer's e-mail ID, shown to the team, masked for a co-organizer, never public; the signed log holds only a private code). The date cannot be in the future, before the day the notice was issued, or after the day of the meeting, and there must be a notice out. A second posting is another record; none is changed or deleted. This is a record only: it does not count towards the notice period, and nothing checks the board.

## Open (named, not secret) votes inside a meeting (MT-2, first slice, version 0.16.0)

Migration `0024_meeting_votes.sql` (additive; apply it before the code). Until it is applied the new addresses answer "not ready" and nothing older changes, and erasing a list still works.

- **Opening.** Only the Organizer, only while the meeting is open, only for a motion still waiting for a result with no amendment pending, only when the existing quorum check for that meeting says the quorum is met (the same check as for a typed result). If the quorum cannot be worked out (no rule, no attendance link, the attendance service set up wrongly) it is refused. One motion has its vote open at a time in a meeting (the database says so as well). A motion has one vote only: once closed it is not opened again. A motion marked `secretBallot` is refused an open vote.
- **Who votes.** A person signed in on the list's link whose e-mail ID is on the **newest final (frozen) voter list** as someone who may vote. That list is pinned to the vote when it opens. One vote for each line of that list and motion, final, also when sent many times at once. A person with a declared interest on the motion is kept out. An e-mail ID that stands for more than one home says which with `rollId`.
- **Weight.** As the final list defines it: the weight on the list for that home when the list gives unequal weight, otherwise one whole vote. Kept with each vote in thousandths.
- **Said before the vote.** `GET` shows, and a refusal repeats, "This vote is not secret"; the vote is taken only with `understandsNotSecret: true`.
- **Counting.** Nothing is added up while the vote is open, and nobody can read a choice or a weight from any surface while it is open (the team sees only how many have voted). When the Organizer closes it, the server adds up the weights, the same majority rule as a typed result decides, and the motion is decided with the result marked **counted from votes** (`basis: "counted"`, with the weights). A typed result (a show of hands) is marked `typed`. The two cannot be mixed on one motion: a motion with a vote refuses typed counts (also inside the guarded batch), and a motion with a typed result cannot be opened for a vote. Closing needs the quorum again.
- **Seen by.** While the vote is open the Organizer, co-organizers and the public see only how many have voted; the signed log shows who voted (a private code) but not how, and the voter sees their own choice. Once the vote closes the Organizer sees who voted which way; a co-organizer sees names masked; the public page shows the totals only, and only after the vote closes (an open vote shows nothing).
- **Withdrawing** a motion ends its open vote; nothing is counted.
- **Signed log (commit, then reveal).** `vote.opened`; `vote.cast` holds the private code of the voter and a **commitment** only (sha256 over motion, list line, choice, weight and a random nonce): no choice, no weight, and it cannot be guessed without the nonce; `vote.closed` holds the counts and, for every vote, the line, private code, choice, weight and nonce, so anyone with the trail can recompute each commitment and the totals and check them against the `vote.cast` entries. A vote that ends without a count (the motion is withdrawn) never reveals its choices in the trail. **What the team can see, and when:** while open, only how many (and, in the log, who) have voted; after closing, everything. **Honest limit:** the choice and weight are stored in the database row until the close; anyone with direct access to the database (the site's operator, not a user of the screens) can read them, as for any stored data. The closing entry grows with the number of votes (about 250 bytes each).
- **Amendments.** An amendment of a secret-ballot motion is a secret-ballot motion too (code and database). No new amendment can be moved while the vote of the motion it amends is open. Closing a vote follows the same amendments-first rule as a typed result: if an amendment is still pending the close is refused (code, guarded batch and database) and the vote stays open; decide the amendment first (type its result) or withdraw the motion, which ends the vote with no count and withdraws its amendments.

### Open items of MT-2 (not built; each is for the owner to decide)

1. **Secret ballots** (sealed choices, a separate register of who voted, receipts). Not built. A motion marked `secretBallot` is refused an open vote and its result is typed in as before. See `docs/ELECTIONS.md` for the secrecy design to reuse.
2. **Proxy votes.** Not built; a member votes only for the home on their own e-mail ID.
3. **Offline sealed ballots** (paper, in the hall). Not built.
4. **Recorded vote on request** (a member asks that the name of each person be recorded on a show of hands). Not built.
5. **Who marks a motion as needing a secret ballot** is the person who moves it (`secretBallot: true`); a rule that marks a whole kind of meeting is not built. Verify with a local lawyer which motions need a secret ballot.
6. **Quorum** is counted in homes (each once) unless the Organizer types a weight basis for the kind of meeting (since 0.18.0, see MT-3 below).
7. The vote has no closing time of its own; the Organizer closes it. Since 0.17.0 a vote that is open when the meeting is adjourned is ended with no count (see MT-5 below).
8. No screen for members yet (API only, like the rest of Meetings).

### Open items of MT-4 (not built; each is for the owner to decide)

1. **Working days** (days that skip weekends and holidays). Needs holiday data for each country and state; not built. A rule cannot be saved with a day type of `working`. Verify with a local lawyer which count the bye-laws and the law mean.
2. **Delivery events from the mail provider** (delivered, bounced, complained). Needs the provider's callbacks and a mail plan; not built. Until then `sent` and `failed` are never written by Meetings.
3. **Sending the notice by e-mail from Meetings.** Not built: it needs the owner's decision on the mail caps so a bulk send cannot starve sign-in codes. Nothing in this slice sends mail.
4. **Reduced notice by consent** (a shorter notice when members agree). Not built. Whether it is allowed, who must agree and how it is proved differ by law and bye-laws. Verify with a local lawyer.
5. **Required contents of a notice** (what the law says a notice must state, such as the agenda, the place, any special business and the right to appoint a proxy). Not built. Verify with a local lawyer.
6. **Notice kinds** (separate rules for an adjourned meeting, a requisitioned meeting, a notice of a resolution, and so on). Not built; the four kinds of meeting keep one rule each. Verify with a local lawyer.
7. Whether **posting on the notice board** or another way of serving counts towards the notice, and from which day, is not decided here. Verify with a local lawyer.

## Postpone, adjourn, cancel and resume (MT-5, version 0.17.0)

Migration `0025_meeting_adjourn_days.sql`, additive; apply it before the code. Until it is applied nothing new is written: adjourn and resume work the old way (resume now asks for a reason), a new date and the new rule days are refused with "not ready", and erasing a list still works.

- **Rule days typed by the Organizer** (`PUT /rules/:type`, both optional, whole numbers 0 to 3650; absent means "nothing is checked", exactly as before; no law number is in the code): `renoticeDays` = the least days of notice of the new date when a meeting is adjourned to a date; `reconveneDays` = the least days between the adjournment and the next sitting. Both are counted the way the notice window counts, with the rule's own day type (calendar days, clear days, or whole 24-hour days when the rule has no day type), in the list's own time zone. A date that is too early is refused with the earliest allowed date.
- **Adjourn** (`POST /:mid/adjourn`): `reason` is needed; `startsAt` (a new local date and time) is optional. With no rule days the new date only has to be in the future. The meeting keeps its original date; the new one is shown as `adjournedTo`. No new notice is made: whether a new notice is needed, and how it is served, is for the bye-laws (see the open items).
- **Resume** (`POST /:mid/resume`): `reason` is needed. A meeting adjourned to a date cannot resume before that date (calendar day), and with `reconveneDays` set it cannot resume before the earliest allowed date; the refusal names it.
- **The public change log** (`changes` on the meeting page for the team, the public page and the report): one line for each postponing, cancelling, adjourning and resuming, oldest first, with the old date, the new date, the reason and the time (and, for adjourning, how many open votes were ended). Postponing and cancelling are read from the notices, so meetings made before 0.17.0 show theirs. No name and no e-mail ID is in it.
- **The sitting counter** (`sitting`, `sittingText`): 1 for every meeting; it goes up by one each time the meeting resumes. Shown on the meeting, the list, the public page and the report.
- **Attendance of an earlier sitting does not count for the next one.** The quorum reads the public counts of the one attendance session linked to the meeting, and those counts do not know about sittings, so the earlier marks would have counted. At resume the link is set aside (the session is kept in `mtg_sittings`), so the quorum shows "no attendance session" and no decision can be taken until a new session is linked and people are marked present again. Every session ever linked to the meeting is kept (`mtg_session_links`, append-only). For a sitting after the first, only a session **created after the latest resume** may be linked: one linked at an earlier sitting is refused (`session_used`), and so is one that is not new (`session_not_new`), for example one made and marked while the meeting was adjourned. "New" means its creation time is at or after the resume **and** its row came after every session that existed at the resume (`sessions_from_at`, `sessions_from_rowid`, written only by resume), so two events in the same millisecond, or a fixed clock, are settled by order, not guessed. Marks are append-only and need an existing session, so a new session holds no earlier marks. A session kept in the separate Attendance service has no creation time here and cannot be checked, so it is refused for a later sitting (`session_not_checkable`); the quorum of an adjourned meeting therefore needs a session made in this list's own Attendance. Both checks are in the code and in database triggers. A meeting never adjourned (sitting 1) behaves as before, and before migration 0025 is applied none of this is checked (any session of the list can be linked). Erasing the list removes these records.
- **An open vote** when a meeting is adjourned (and in the same batch of postponing or cancelling, though a vote cannot be open then): the vote is **ended with no count**. Nothing is added up and no choice is shown; the signed entry says `voteCounted: false` and which motions; the motion is withdrawn (with its pending amendments) and has to be moved again at the next sitting; the answer to the Organizer says so in plain words. The choices already put in stay sealed in the database and are never revealed. The database refuses a meeting that stops being open or changes its date while a vote is open (`trg_mtg_meetings_no_open_vote`), so a vote opened a moment after the code looked cannot be left open: the same batch ends every open vote of the meeting first.

### Open items of MT-5 (not built)

1. **Carrying a vote or a proxy given before the meeting over to an adjourned sitting.** Not built. A proxy or a vote given before the meeting is not carried to the next sitting by Meetings; the next sitting starts with no attendance. Whether it carries over, for how long and on what notice differs by law and bye-laws. **Verify with a local lawyer.**
2. **A fresh notice for an adjourned sitting** (whether one is needed, its contents, and how it is served). Not built; the new date is only recorded and checked against the Organizer's own days. Verify with a local lawyer.
3. **Business at a resumed sitting limited to the unfinished business.** Not built. Verify with a local lawyer.
4. A draft that is cancelled has no notice, so it has no line in the public change log (nothing was announced); the signed log has it.

## Quorum rules, weight, an adjourned sitting and business without a quorum (MT-3, version 0.18.0)

Migration `0026_meeting_quorum_rules.sql`, additive (columns only, no new table); apply it before the code. Until it is applied nothing new is read or written, the five new values are refused with "not ready", and erasing a list still works. No law number or law claim is in the code or the messages. Every value below is typed by the Organizer in `PUT /rules/:type`, is optional, and **absent means the rule behaves exactly as before** (people counted, one percent, no next step shown, no business without a quorum). Saving the rule again without a value puts it back to nothing.

**What already existed (not rebuilt):** the quorum gate before a typed result and before a vote opens and closes; the quorum counted from Attendance; the adjourn clause shown as the next step; the sitting counter and the rule that attendance of an earlier sitting cannot count for a later one (MT-5); the open vote, its pinned final list and its weights (MT-2); the proxy register (VL-3) and proxy ballots in Elections (EL-3).

**The new rule values** (all optional):

- `quorumBasis`: `head` (homes, each counted once however many of its people attend; the same as no value) or `weight`: the weight of the people present out of the total weight of the final (frozen) voter list. The newest final list is **pinned when the meeting opens** (`quorum_pub_id`); a meeting cannot be opened on a weight rule when there is no final list. The total is the weight of every line of that list that may vote (the list's own weight when the list gives unequal weight, otherwise one whole vote each). A person marked present is matched to a line of the pinned list by flat key and e-mail ID; a line counts once, and a person who matches no line adds nothing, so the figure can only be too low, never too high. Figures are in thousandths (`unit: "thousandths"`). If the figure cannot be worked out (no pinned list because the rule was changed to weight after the meeting opened, the separate Attendance service in use or set up wrongly, an unreadable session) there is **no quorum** and nothing can go on, whatever else is set.
- `repeatQuorumPercent` (0 to 100): the percent for a sitting after the first (sitting counter above 1). The first sitting keeps `quorumPercent`.
- `fallbackMinPersons` (1 to 100000): for a sitting after the first, this many **homes** present (not weight) meet the quorum even when the percent is not reached. The quorum then says it was met on the fallback (`source: "fallback"`). It is not "without quorum": the Organizer wrote it as a quorum.
- `failureAction`: the next step the Organizer wrote for a meeting without a quorum. It is shown with every refusal, in `GET /:mid/quorum` (`next`), and ends with "Verify with a local lawyer." The signed log holds only that a text exists, not the text.
- `proceedWithoutQuorum` (true or false): the Organizer says expressly that business may go on without a quorum. It needs a `failureAction` text as well.

**Computed as of now, from this sitting only.** The quorum is worked out again at each use: before a vote opens, when it closes, and before a typed result. It reads the one attendance session linked to the sitting (a later sitting accepts only a new session, MT-5). Arithmetic is whole numbers only: needed = the percent of the total rounded up, at least 1 (so the boundary is exact, also in thousandths). A quorum that was met and is not any more (for example the Organizer raises the percent, or people are added to the list) refuses the next vote and the close of an open vote with the failure action.

**Business without a quorum.** Only when `proceedWithoutQuorum` is true, and only when the figure is known (a doubt never allows it), a typed result can be recorded and a vote opened and closed although the quorum is not met. The result is stored with `without_quorum = 1` (the database refuses that mark unless the rule says so), and **every surface says it**: the motion in `/decisions`, the report (with a summary of the motion numbers), the public page, the vote, the signed entries (`withoutQuorum`), and the answer to the Organizer, with "Verify with a local lawyer whether this decision stands." A decision taken with a quorum carries no mark. The quorum is read again when a vote closes, and the closed vote carries those close-time figures. A vote opened or closed without a quorum is marked (`without_quorum = 1`) on the vote, its result, the report, the public page and the signed log, even if the quorum was met at the other moment; the open-time figures stay in the `vote.opened` entry. The database refuses to add the mark at the close unless the rule says so, and refuses to take a mark off. **What is marked depends on what happened, never on the rule as it stands later**: a vote opened without a quorum keeps the mark and its result carries it (with the basis `head` when the rule has no settings any more) even if the Organizer saves the rule plain before the close, and such a vote can still be closed then, because it was opened under an express rule; a vote that was never marked is still refused when the quorum is missing and the rule does not allow going on. A result is append-only, so a rule edited after the close cannot take the mark off the decision, the report, the public page or the vote; the database accepts the mark on a result when the rule says so or when the vote of that motion already carries it. A change of the quorum values while a vote is open is not blocked (the Organizer must be able to correct a rule at the meeting); the mark rule does not depend on such a block.

**Typed counts on a weighted meeting** are still held to the number of homes present (not their weight).

### Open items of MT-3 (not built; each is for the owner to decide)

1. **Proxy in the quorum and in meeting votes: not built, on purpose, not half-built.** The proxy register (0020) and Elections' proxy ballots (0022) exist, but Attendance data cannot carry a proxy safely today: (a) a mark is a person (`voter_id`) and nothing links a proxy (principal by e-mail ID and a display unit, holder by e-mail ID) to a voter, an attendance mark or a line of the pinned list, so "a person who is present cancels their own proxy" and "one holder cannot count one person twice" cannot be checked across sources; (b) when the separate Attendance service is used only counts exist, never who; (c) a vote is one row for each line of the list and motion, so a holder casting for another person needs a new table, a new rule for the second vote and for a holder who is also present, and a new surface for the open vote's secrecy rules. Doing it needs an agreed link from a proxy to a list line (for example a line id stored with the proxy) and the owner's decision on whether a proxy counts in the quorum at all (the proxy rules already carry `count_in_quorum`, which Meetings does not read). Verify with a local lawyer.
2. **A weighted quorum with the separate Attendance service.** Not built: the signed counts hold numbers only, so no weight can be worked out. The meeting has no quorum figure while that service is set (also half set).
3. **Matching a present person to a line of the pinned list** is by flat key and e-mail ID. A person whose flat key or e-mail ID changed after the list was frozen adds no weight (never too much). A list line with no e-mail ID cannot be matched to a person with an e-mail ID.
4. **Changing the basis after the meeting opened.** The pin is made at opening only; a rule changed to weight afterwards leaves the meeting with no quorum figure. The Organizer should set the rule before opening.
5. **What the law allows for a meeting without a quorum, a repeat quorum or a fallback** differs by law and bye-laws; the system holds the Organizer's numbers and words and checks nothing against any law. Verify with a local lawyer.

## Signing of the result of a meeting (MT-8, first slice, version 0.19.0)

Dark with the rest of Meetings. The migration `0027_meeting_signing.sql` is additive (four new tables, triggers; apply it before the code). Until it is applied the signing addresses answer `not_ready`, the meeting page and the report keep their old shape, and a list can still be erased. **This is an e-mail code confirmation, not a certified electronic signature. Verify with a local lawyer whether it counts as a legal signature where you are.** Nothing here makes a legal claim.

In plain words: once the meeting has begun and at least one motion has a result, the Organizer asks one to ten named people (`signers`, e-mail IDs), says how many signatures are needed (`threshold`, 1 up to the number asked) and a `deadline` (a local date and time, one hour to 30 days away). Each person gets their own e-mail (through the outbox of the product; nothing real is sent from a developer machine) with a personal link and a 6-digit code. They answer at `POST /api/v/:slug/meetings/:mid/signing/sign` with `token` (the `t` value of the link), `code` and `email`, or at `/decline` with the same and a `reason` (3 to 300 letters, no phone number or e-mail ID). The result is **final only when the signatures reach the threshold**; declines do not count.

- **What is signed.** The fingerprint of the result as it is now: the meeting and every motion with its counted result (text, majority, status, counts, outcome, quorum, weight, without-quorum mark), with no name and no e-mail ID. It is worked out again at every answer.
- **Chain and signed log.** Each answer is a row of the hash chain of the signoff library (person, time, fingerprint, proof of the code, previous hash) and, in the same database step, one entry in the signed log of the list (`meeting.signed`, `meeting.sign_declined`; asking is `meeting.sign_asked`): hashes, counts and a private code only.
- **A changed result.** If the result changes after the request was made, the answers already given are on an older result: a signer who tries now is told that nothing is signed (the link stays usable), and the status says `stale` with 0 signatures counted. This also holds when the result changes during the moment a signature is being checked: the database keeps a version counter of the result (migration 0027, bumped by triggers on the meeting number, title, kind and start, and on every motion and result of the meeting), the request keeps the version it was made at, and the signature row (and with it the FINAL mark) is written only if the counter has not moved, in the same database step. The signer then gets the stale answer and the attempt stays used. A request marked FINAL whose result does not match shows `mismatch`, never `final`. Asking again makes a new request with new links; the earlier request stays on record, replaced. The Organizer can also ask again when nobody has answered yet, when the deadline has passed, or when the number needed can no longer be reached.
- **Codes.** A wrong code uses one of the 5 tries of that link; the try is claimed by one conditional update before the code is looked at, so parallel guesses test at most 5 codes. The fifth wrong try pauses the link, even for the right code. An address also has 30 tries an hour (as for sign-in codes). The code is never stored (a slow hash with its own salt) and the link token only as a hash. Outside a developer machine the outbox keeps neither the code nor the token.
- **After FINAL (the database enforces it).** No motion, result, vote or agenda item of that meeting can be added or changed, the request cannot be changed or replaced, no row can be added, changed or removed, and a used link cannot be given back. The meeting can still be closed; minutes and actions are not part of the result.
- **What shows.** `GET /:mid` and the report carry `signing` (state, how many of how many, counts, "Signer 1", "Signer 2" with their state, the reason of a decline, the deadline, the chain check) once signing was asked; never an e-mail ID, a code or a token. The public page does not show it yet.

### MT-8 follow-up (version 0.20.0): no signing while a motion is open, and the signer's page

Migration `0028_meeting_sign_open_motion.sql` is additive (four triggers, no table or column; apply it before the code; until then the code's own checks still stand and `0027` is untouched).

- **A motion that is still open (status moved) blocks signing.** The Organizer's ask is refused with 409 `motion_open` ("A motion has no result yet. Record its result or withdraw it, then ask for signing."), and the same check runs inside the database step that writes the request. Why: once a request is FINAL the database refuses every change to the motions, so a motion left open could never be decided or withdrawn and the meeting could never be closed. A motion moved after the request was made already makes the request stale (the fingerprint and the version move), so the signature is refused. For a request made before this change (with a motion left open and nothing moved since) a signature is refused with 409 `sign_motion_open` and the link is given back; a decline is not a signature and is still taken. The database also refuses, whoever writes: a request while a motion is open, a signature row while one is open, and the FINAL mark while one is open. A signer's page shows `motion_open` as a sentence.
- **Frozen after FINAL.** The meeting's own fields of the fingerprint (`number`, `title`, `meeting_type`, `starts_at`, and the id and list) can no longer be changed once the result is FINAL (they moved the version before, which only made the request stale; now the database refuses them). Status and closing stay free.
- **The signer's page.** The mailed link `/sign/<list link>/<meeting id>?t=<token>` opens `public/sign/index.html` (rule in `public/_redirects`; `public/assets/sign.js`). It shows the result to be signed (title, number, kind, start, every motion with its text, majority, status and counted result, the fingerprint that the confirmation is on, the deadline), then asks for the e-mail ID the message came to and the 6-digit code, and offers two buttons: sign with the code, or decline with a reason (the first press only opens the reason box). The words are plain, there is no tick box and no "agree" button, the line "This is an e-mail code confirmation ... Verify with a local lawyer ..." is shown (it comes from the server, one sentence in one place), and no `my`, `your` is used. It works on a phone (44 px controls, a numeric code box, an e-mail keyboard, one column). Same strict policy as the other pages (`public/_headers`: own scripts only, no framing, no referrer, no sniffing); the page loads nothing from another site and loads no captcha. The token is read from the address and goes only in the body of a call to this site's own API, never in an address of the API.
- **What the link token alone may fetch (the choice).** `POST /api/v/:slug/meetings/:mid/signing/view` with `{ token }` shows the result to be signed **only while the link can still be used** (not used, not replaced, not paused by tries, not past its end, the request not final, the result not changed, no motion open). It shows exactly what the fingerprint covers (the same document, without the meeting's id) and the fingerprint, and never an e-mail ID, a code, a token, another signer or a state of the request. Reason: the token is 128 random bits, kept only as a hash, sent only to the one person, and the code to sign is in the same message, so whoever holds the message can already sign; showing the result adds nothing the message does not give. If the owner prefers that the result be shown only after the e-mail ID and the code, that costs one of the 5 tries per look (the library counts a try before it looks at the code) or needs a separate look-only check of the code; it is not built. Any other state of a link shows one plain sentence and never the result. A link that is not a link, or is of another meeting or list, is the same 404 as no link. It changes nothing, costs no try, is limited to 60 an hour for an address (and 600 an hour for a meeting), is never cached and needs the same `x-vl` header and a body of at most 4 KB. A `GET` with the token in the address is not a way in.

### Open items of MT-8 (not built; each is for the owner to decide)

1. **A page for the signer.** Built in 0.20.0 (see the follow-up below). Open: a translation of the page into Hindi (it shows English until a line is added), and a check on a real phone and a real mail client.
2. **Sending a fresh link to one signer** (a lost or expired message). Today the Organizer asks again, which replaces the request and sends new links to everyone; that is allowed only in the cases above. No reminders.
3. **The link and the code travel in the same e-mail.** The library suggests a second channel for the code; none is built.
4. **Extending a deadline** is not built (ask again). The deadline is typed in the local time of the list and every link ends at that moment.
5. **Who may sign** (members, officers, a role of the meeting) is not decided: any e-mail ID may be asked, up to ten.
6. **The head hash and the row count live in the same database as the rows.** The library says so itself: someone who can write the whole database could cut off the last rows. The signed log of the list is a second record, but the owner should decide where to keep an outside copy of the head.
7. **The public page, delivery events of the e-mails, and the legal weight of the confirmation** (verify with a local lawyer) are open. Mail trouble is told to the Organizer only as a count.
8. **The slow code hash (scrypt) needs the `nodejs_compat` setting** (added to `wrangler.toml`) and some processor time on each answer: try it on the real plan before use.

## The screens for the organiser team (MT-13, first slice, version 0.22.0)

One page, `/meeting/`, for the Organizer and co-organizers. It uses only the Meetings addresses that already exist and the existing sign-in; nothing was added to the server, there is no new migration and no new dependency. The page is dark in the same way as the API: with `MEETINGS_ENABLED` not `1` it shows one plain line ("Meetings is not switched on for this site yet.") and no step.

**The ten steps.** 1 Set up (create the meeting, name the chair and the secretary), 2 Agenda, 3 Rules (notice days and quorum, with the line "Please verify with a local lawyer"), 4 Notice, 5 Attendance and opening (a link to the Attendance screen, the quorum in the server's own words, and the button that opens the meeting), 6 Motions (move a motion; type the counts, or open and close an online vote; withdraw), 7 Result (what was declared), 8 Minutes (draft, mark an AI draft as read by a person, approve at a later meeting), 9 Signatures on the result, 10 Close.

**Statuses.** Each step says one of: Not started, In progress, Done, or Blocked with the reason in plain words. A step that is not reachable yet says "Not started. Opens after ..." and has no button. The status comes only from facts the server returned (the meeting's status, the rule, the quorum, the signing state). When the server refuses an action, the page shows its words as they are, marks that step Blocked with them, keeps what was typed, and leaves the meeting unchanged. The page decides no legal gate: the server remains the authority for the notice period, the quorum, the open motions, the signing and the closing.

**A second step before anything is sent or closed.** "Send the notice", "Ask the signers" and "Close the meeting" do nothing on the first click except ask. The question names the meeting (title and number), says what will happen and that it cannot be taken back on this page, and has a "Go back" button. For the notice it says the e-mail goes to everyone on the list who has an e-mail ID; the server does not give that number before sending, so none is shown. For the signers it says how many e-mail IDs were typed in the box (the e-mail IDs themselves are not shown again). For closing it says that no motion can be moved and no vote or count can be added after it, and that it cannot be reopened on this page. There is no browser dialog and no tick box. If the box for the signers is empty, nothing is asked and the server's own refusal is shown, since no e-mail can go.

**Choosing who moves and seconds a motion.** The two lists are read from the existing records address (`status=approved`), a page of 200 at a time (the server's limit), with the existing `q` search (flat number, name; a Host sees flat numbers only) and `offset`. A search box and "Earlier people" / "More people" buttons reach every approved voter on a list of any size. A choice stays when the search changes. If the read fails, the page says nothing was changed and offers "Try again". No server parameter was added.

**After a change.** If the server accepted a change but the page could not be refreshed, the page says the change was saved and offers "Reload this page"; it draws no form that could send it a second time. Focus moves to the open step after an action, a single status region stays on the page (outside the part that is redrawn) so each message is announced, and text typed in other open forms stays through a redraw for the same meeting. Switching list or meeting starts the questions, refusals, typed text and the list of people again. A cancelled meeting is shown as Cancelled at the Notice step, not Done; a postponed meeting's notice says it was postponed.

**Who sees which buttons.** The Organizer sees every action. A co-organizer reads everything and may move motions, type counts and write minutes (the server's `meetRun`), but sees no button for setting up, rules, notice, signing, closing or approval, and a plain line says why. The server refuses the same calls with 403 whatever the page shows. A list the person does not belong to is never called: a link to another list's meeting opens the person's own list.

**What is not shown.** Signers appear as "Signer 1", "Signer 2" and so on with their state, as the existing status already says; no e-mail ID, code or link is shown (they go only in the signer's e-mail). The chair, the secretary and the people who counted are shown as the existing responses show the same role (masked for a co-organizer).

**Open items (not on the page; the server has most of them).** Withdrawing and re-sending a notice, postponing, cancelling, adjourning and resuming; declaring an interest in a motion; a secret ballot; points of order; follow-up actions; the notice board record and the list of who was sent the notice; editing an agenda item (removing one before the notice is on the page); the public meeting page; the calendar file; the Hindi lines for this page (a native Hindi reader must check them when they come).

**Tests.** `test/meeting-screens-second-step.test.ts` covers the second step, a list longer than one page, a failed read, a saved change with a failed reload, focus and the status region, and a cancelled meeting; each fails on the page as it was before. `test/meeting-screens.test.ts` runs the page in a very small browser (`test/meeting-page-run.ts`) against the real handler on SQLite with the fixed clock: the whole path from set up to a signed result, a closed meeting and a minutes draft; the blocked states with the server's words (no rule, too early, quorum not met, too many votes, open motions for closing and for signing); the roles; another list; Meetings switched off; and the page files (no inline script, no third party, no tick box, no possessive words, real routes, 44 px controls by the shared style). The gate display is proved falsifiable: the server's answer is changed in flight and the display follows, and a planted page that decides the quorum itself fails the same check.

## Minutes: circulate, sign, approve, freeze (MT-7, first slice, version 0.24.0)

Dark with the rest of Meetings. The migration `0030_meeting_minutes_circulation_signing.sql` is additive (new tables and triggers, no existing table or column changes; apply it before the code). Until it is applied none of this is read or written, approving minutes works as before and a list can still be erased. This is an e-mail code confirmation, not a certified electronic signature; the numbers come from the bye-laws as the Organizer typed them. **Verify with a local lawyer.** No law number is in the code.

In plain words: minutes are drafted (as before), **circulated** to the members, optionally **signed** by the people named in signing roles, **approved** at a later meeting (as before) and then **frozen**. Every step after the draft is optional per rule.

- **The rule (Organizer, for each kind of meeting).** `PUT /minutes-rules/:type` with `circulateDays` (0 to 365, or empty), `signRoles` (any of `chair`, `secretary`, `validated_by`, `supervised_by`) and `signThreshold` (1 to 10); the roles and the number go together or are both empty. `GET /minutes-rules` lists the four kinds. Nothing is assumed: an empty rule means no deadline is shown and signing is not asked.
- **The deadline to circulate.** The date the meeting ended (its closing time, on the date in the list's own time zone) plus `circulateDays` calendar days; the due day itself is the last day. Month ends and leap years are counted on dates (31 January + 30 days = 2 March 2026); a meeting that ends at 20:00 UTC on 31 March ended on 1 April in India (UTC+05:30). With no number typed, no deadline is shown, ever. The Minutes step shows it as: not closed yet, due in some days, due today, overdue by some days, or circulated on a date (on time, or some days late), each with the line "Verify with a local lawyer".
- **Circulation.** `POST /:mid/minutes/:vid/circulate` (Organizer, closed meeting, the newest draft, an AI draft only after a person accepted it). Each member on the roll with an e-mail ID gets a personal link by e-mail through the existing outbox (kind `minutes-circulate`, the same `MEETINGS_ENABLED` switch and the same mail configuration as the other Meetings mail). A person is sent one version once: the row is claimed first by one insert (`UNIQUE` on the voter and on a private code of the address), a row that was sent is never changed again, and two presses at the same moment send once. A mail that failed is kept as not sent, and the next press sends only those, with a fresh link; the old link stops working. At most 25 members are sent by one press, 4 presses an hour for a list, and the kind may use at most half of the staff share of the day's mail allowance, so sign-in codes always have room. The mail holds only the link, not the text. The link is kept only as a hash; outside a developer machine the outbox does not keep the link at all.
- **What the reader's link shows.** `/sign/<list link>/minutes-read/<meeting>?t=<token>` is the signer page (the same file, address rule, headers and Content Security Policy as the signer page, the token taken out of the address, nothing loaded from another site). With the token alone it shows only these minutes (the version that was sent, its fingerprint, the kind of meeting, the title, the number and the date, and how many signatures are asked and given): no e-mail ID, no name, no code, no other link, no person of the meeting, no action item, no decline reason, nothing the staff report keeps back. It is never cached, limited per address, and answers a link of another list or meeting as no link. It runs out 30 days after it was sent. After approval it says the minutes were approved and shows the text that was approved.
- **Signing (the design of MT-8, the same vendored library).** `POST /:mid/minutes/:vid/signing` with a `deadline` (Organizer). The signers are the distinct people named in the roles of the rule, for this meeting (the chair and the secretary on the first step; "validated by" and "supervised by" after closing); the number needed is the rule's. Each gets a personal link and a 6-digit code (kind `sign-minutes`; never stored outside a developer machine) at `/sign/<list link>/minutes/<meeting>?t=<token>`. A signature is on the **fingerprint of the exact minutes text** (the fingerprint the minutes row already carries). `GET /:mid/minutes/:vid/signing` and the Minutes step show the state, "Signer 1", "Signer 2" and counts, never an e-mail ID.
- **Approval is blocked until the threshold.** When the rule asks for signatures, `POST /minutes/:vid/approve` answers 409 `sign_needed` (with how many so far) until a request for exactly this text is FINAL, that is until the threshold of distinct signers has signed; a decline never counts. When the rule does not ask for signatures, approval behaves exactly as it did before this change.
- **The text counter (the database refuses a signature or an approval if the text changed).** `mtg_minutes_versions.v` is bumped by triggers on every insert, every change of body, fingerprint, version, source or id, and every delete of a minutes row. A request stores the counter read before the text; a signature, the FINAL mark and the approval are refused when it moved, so a correction (a new version) or a change by any other writer makes the earlier signatures stale, and signing starts again for the new text. The signature batch checks the same counter itself before it writes.
- **Frozen together.** After approval the minutes (older trigger), the request, the rows, the links already used and the circulation record cannot change, and no new request, signature, decline or circulation can be added. Before FINAL a request only takes the next row, or is replaced.
- **Erasing a list** removes circulation, signing, rules and counters in the same step, with or without the migration, and the mailed links.
- **The page.** The Minutes step of `/meeting/` shows the deadline, how many members were sent the minutes, the signing state, and (Organizer only) the rules form, "Send the minutes to the members" and "Ask the signers to sign these minutes". Both buttons ask a second question first (it names the meeting, says what will go out and that it cannot be taken back on the page, with "Go back"); the page is read fresh (no cache) after its own write, a held Enter cannot press Yes, and while a request is in flight the button is off.
- **Triggers of migration 0030** (each is exercised by `test/meeting-minutes-signing.test.ts`, and the test fails if one is added or removed without this list):
  - `trg_mtg_mv_ins`
  - `trg_mtg_mv_upd`
  - `trg_mtg_mv_del`
  - `trg_mtg_minutes_recipients_insert`
  - `trg_mtg_minutes_recipients_update`
  - `trg_mtg_minutes_recipients_no_delete`
  - `trg_mtg_msign_requests_update`
  - `trg_mtg_msign_requests_final`
  - `trg_mtg_msign_requests_final_version`
  - `trg_mtg_msign_requests_no_delete`
  - `trg_mtg_msign_requests_insert`
  - `trg_mtg_msign_invitations_update`
  - `trg_mtg_msign_invitations_no_reuse`
  - `trg_mtg_msign_invitations_no_delete`
  - `trg_mtg_msign_invitations_insert`
  - `trg_mtg_msign_rows_insert`
  - `trg_mtg_msign_rows_version`
  - `trg_mtg_msign_rows_frozen`
  - `trg_mtg_msign_rows_no_update`
  - `trg_mtg_msign_rows_no_delete`
  - `trg_mtg_msign_declines_no_update`
  - `trg_mtg_msign_declines_no_delete`
  - `trg_mtg_msign_declines_insert`
  - `trg_mtg_minutes_approve_needs_signing`
  - `trg_mtg_minutes_approve_text_moved`
- **Migration 0031 (version 0.26.0), approval needs the rule in force now.** Additive: one new trigger and two triggers of 0030 replaced under the same names, no table or column change, no row read or written; apply it before the code. The new trigger is `trg_mtg_minutes_approve_rule_in_force`; `trg_mtg_msign_requests_update` now also lets a FINAL request be marked replaced, and `trg_mtg_msign_requests_insert` no longer counts a replaced FINAL request, in both cases only when the rule asks for more than that request has; the update relaxation also needs the minutes to be still a draft, the newest version, of a closed meeting (an accepted text if drafted by AI), the same states the insert trigger needs, so the final request of approved minutes, of an older version or of a meeting no longer closed stays frozen when the rule is raised later.
- **A rule raised or changed after the signatures (0.26.0).** Approval does not rely on the rule that stood when the request was made. It counts the DIFFERENT people who signed the live final request and who today hold one of the signing roles of the rule, and needs at least the rule's number now. Fewer: 409 `sign_short`, "These minutes have 2 signature(s) from the signing roles, and the rules of this kind of meeting now ask for 3. Please choose Ask the signers again ...", and the Minutes step shows the same state ("short") with the same numbers. The rule is read inside the same statement that approves (a guard in the approving batch) and by `trg_mtg_minutes_approve_rule_in_force`, so a rule changed at the same moment is refused with "The signing rule ... changed while these minutes were being approved ... Nothing was approved." and nothing is approved. **How to get the missing signatures:** on the Minutes step choose Ask the signers again. A final request that no longer satisfies the rule is replaced by a new one for everyone named in the signing roles; they sign again on the same text (nothing is deleted, the earlier rows stay). If fewer people are named than the number needed, the refusal says to name them first, on the first step. A final request that still satisfies the rule is never replaced (409 `sign_final`). Approved minutes are never touched: after approval a raised rule changes nothing (the route refuses, the database refuses a direct write, the Minutes step does not show `short`). **Lowering the number** after final: signed minutes that have enough signatures for the lower number can be approved; a request still open keeps the number it was asked with and can be asked again once the rule differs. **Removing the rule** means no signing requirement, as before. **Roles:** a signer who no longer holds a signing role of the rule (the role was taken out of the rule, or the person was changed on the first step) does not count; that is intended and shown as a smaller count. The same gap was checked for the signing of an election result (EL-7: the rule cannot be changed once signers were asked, and the election is declared in the same batch as the last signature) and for the signing of a meeting result (MT-8: no standing rule, the number is typed with each request): neither has it.
- **Tests (fixed clocks).** `test/meeting-minutes-signing.test.ts`: deadline arithmetic (month ends, a leap year, the year end, IST around midnight), the rule, circulation (once, repeat, two presses, rate limit, failed mail, the reader's view with a list of everything it must not hold), signing blocks approval, change against sign (real races), approval against a correction, another list, each guard dropped to show it is the guard that refuses (counter, row, approval, approval after the text moved), erase with and without the migration. `test/meeting-minutes-page.test.ts`: the page.
- **Open items.** The regulator filing tracker (a record that the approved minutes were filed with a regulator, and by when) is **not built**; filing duties differ by law and by kind of body, and any number would have to be typed by the Organizer like the others. Also open: sending to people who are not on the roll, reminders for a due or overdue date, a link that works again after approval, a send that was interrupted (its row stays "claimed", is shown as pending and is not sent again), and choosing the later meeting that approves by name on the page. Whether an e-mail code confirmation is enough to sign minutes, and how many days the bye-laws allow, are for a local lawyer.

## What cannot be changed (the database enforces it, not only the code)

- Agenda items once the meeting is no longer a draft.
- The title, kind, date, place and mode of a noticed meeting, unless a new notice version is issued. A meeting is never deleted.
- Notices, meeting events, counted results and declared interests: append-only.
- A motion is never deleted; its text is fixed; a withdrawal stays visible.
- Approved minutes, and (MT-7) the signatures on them, the request that was signed, and the record of who was sent them.
- A result or a vote marked "without a quorum" when the rule for that kind of meeting does not say that business may go on without one.
- The change log of adjourning and resuming and the record of each ended sitting's attendance session (append-only); a meeting that stops being open or moves its date while a vote is open; an earlier sitting's attendance session, or one created before the latest resume, being linked to a later sitting.
- Once the result of a meeting is signed and FINAL (MT-8): its motions, results, votes and agenda items, the signing request, every row of the chain and the links already used. Before FINAL a request only takes the next row, or is replaced.
- Erasing a list removes every meeting record in the same step, as for Attendance. The signed log stays and still verifies; it holds counts, fingerprints and private codes, never a name or an e-mail ID.

## Limits and choices (accepted, written down)

- "Days of notice" are 24-hour days unless the rule has a day type (since 0.15.0). A notice sent exactly on the line is allowed.
- Quorum counts homes, each once, unless the Organizer typed a weight basis (MT-3); the answer still names this basis `head` and its unit `people`. The separate Attendance service gives only a number of people: with it, a percent quorum is not worked out when some home has more than one person who may attend. The required number is the percent of the total, rounded up in whole numbers, and at least 1.
- The vote cannot be larger than the homes present minus the homes with a declared interest, when an Attendance session is linked.
- The meeting cannot be opened before the time in the notice, and not without a chair and a secretary.
- At most 100 agenda items and 200 actions for a meeting, and 5 named counters for a result.
- The notice is recorded with the number of people on the roll of the list at that time. It is not e-mailed by Meetings (see the table below).
- Agenda items cannot be re-ordered; delete and add again while it is a draft.
- The report is JSON, not a PDF.

## Status of the checkpoints (section E of the plan, CP-198 to CP-252)

| CP | Status | Note |
|---|---|---|
| 198 | Built | the list and Attendance are read only through their public functions, never their tables; the attendance link is optional only when the quorum percent is 0; one narrow exception: for a sitting after the first, the creation time of the attendance session comes from `attendance.sessionBirth`, a new public function of Attendance (the quorum counts do not carry it) |
| 199 | Built | the time zone is the list's own |
| 200, 201 | Built | per list and kind of meeting; per country rule packs are not built |
| 202 | Partly | title, note and time; no document on an item (see 209) |
| 203 | Built | |
| 204 | Not built | late agenda item rule |
| 205, 206, 207 | Not built | notice e-mail, delivery proof and the bounce task need a mail plan (owner question) |
| 208, 209, 210 | Not built | pre-meeting questions, papers with fingerprints, the meeting room page |
| 211 | Built | chair and secretary are needed to open; the timekeeper is optional |
| 212, 213 | Built | quorum from Attendance; the next steps use the Organizer's own adjourn clause |
| 214, 215, 216, 217, 218, 219 | Built | motions, four voting methods (counts are entered, no ballot is run here), counters, amendments, points of order, interests |
| 220 | Not built | speaker list |
| 221, 222, 223, 224 | Built | AI drafts need a person's acceptance |
| 225 | Partly | action items are built; e-mail reminders are not |
| 226 | Not built | recording link |
| 227 | Built as an API | no screen |
| 228 | Partly | observers can be named; they have no live view |
| 229 | Built | |
| 230 | Partly | postponed and cancelled notices are recorded with the reason; nothing is e-mailed |
| 231 | Partly | the calendar file is served; it is not attached to an e-mail |
| 232 | Built | |
| 233, 245 | Partly | this document; the help page comes with the screens |
| 234, 235, 236 | Built | database triggers as well as code |
| 237 | Partly | every step is in the signed log with time and a private code; the public page shows decisions, not the trail |
| 238, 239, 240 | Not built | scans, login logs and paper minutes evidence |
| 241 | Built | |
| 242 | Partly | JSON report with a fingerprint; no PDF |
| 243, 244 | Not built | price and upgrade (the money flag is untouched) |
| 246, 247, 248 | Built | whole-story test, short-notice test, no-quorum test |
| 249, 250 | Others' steps | independent audits and the release are done by others, not by the builder |
| 251, 252 | Not built | two-country and phone-only runs need screens |

## For developers

- Files: `migrations/*_meetings.sql` (tables, indexes and triggers all start with `mtg_`), `src/meeting-core.ts` (shared checks, quorum, the dark switch and the role table), `src/meetings.ts` (rules, meeting, agenda, notice, the run), `src/meeting-motions.ts`, `src/meeting-minutes.ts`, `src/meeting-report.ts`, `src/meeting-routes.ts` (the addresses, mounted from `handler.ts` in three lines), `src/meeting-messages.ts` (every message people can read).
- Audit entry types: `meeting.*`, `motion.*`, `vote.*`, `minutes.*`, `action.*`. Payloads hold ids, counts, fingerprints and private codes only.
- Notice fingerprint: SHA-256 of the canonical snapshot kept in the notice row, so anyone can recompute it.
- Tests: `test/meetings.test.ts`. They run on the same migrations as production, so the triggers are real.
- The migration is `migrations/0017_meetings.sql` (it was 0012 before the merge with Attendance and Results, which use 0012 to 0016). Elections, merged after it, is `migrations/0018_elections.sql` (it was 0012 before its merge too). Nothing depends on the number.
