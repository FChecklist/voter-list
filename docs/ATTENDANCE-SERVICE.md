# Reading the separate Attendance service (V2, version 0.11.0)

Attendance is being split into its own product (PLAN-AT1). This page says what Voter List does about it today. Every line is pinned by `test/attendance-service.test.ts` unless it says "not tested". The service itself is **not deployed yet**, and nothing here was run against a real one: the tests use a fake service with a made-up key.

## The switch is off by default

Three settings, set by the site owner in the host's settings (never in the repository, never by a user):

| Setting | What it is |
|---|---|
| `ATTENDANCE_URL` | the address of the service: `https://` and the host only (no user name, path, query or fragment) |
| `ATTENDANCE_PUBLIC_KEY` | the service's public key (Ed25519, 43 letters and digits, base64url), pinned here |
| `ATTENDANCE_SERVICE_KEY` | secret; the key for the service's yes/no address; 32 to 200 plain characters |

- **None set (or only empty):** off. Nothing in this page is used. Attendance, Meetings, Elections and Results behave as in 0.10.0, and the whole existing test suite runs in this state.
- **All three set and right:** on.
- **Anything in between** (one or two set, an address that is not plain https, a key of the wrong shape, a short service key): **wrong**. Attendance addresses here keep answering as before, but the three readers (below) fail closed.

A signed-in staff member can ask `GET /api/attendance-service` for `off`, `on` or `bad`; for `bad` the answer names the settings that are missing or wrong and never a value.

## When it is on

**Meetings, Elections and Results read the service** through its outbound contract (`docs/OUTBOUND.md` in the Attendance product):

| Reader | What it asks | Rule |
|---|---|---|
| Meetings: linking a session, and the quorum | `GET <service>/api/v/<link>/attendance/<session>/counts.json` | the signed file is checked with the pinned key, then the link, the session and the age (an open session's file older than 5 minutes, or more than 5 minutes in the future, is refused) |
| Elections: naming a session; giving a paper ballot | the same file; then `POST <service>/api/service/present` | a paper ballot only on `{"present":true}` with status 200 and nothing else in the answer |
| Results: a result from a session | the same file | the file must say `closed`; the numbers are the service's own (`eligible` is that session's list, not today's roll); the service gives no title, so the result keeps an empty one |

**How a session is named.** `<link>-<session id>`, for example `0123456789abcdef-att_0123456789abcdef01`: the voter link of the list in the service, a dash, the session id. It is typed in the same field where a session id was typed before (the Organizer's API call); Meetings, Elections and Results have no page for it in this repository. A session id of this site's own Attendance is not a valid name when the settings are set (it answers "not found"). Existing links made while the switch was off stay in the database but cannot be read while it is on: link again.

**The Voter List attendance addresses are hidden** (`GET`/`POST` of `/api/v/<link>/attendance...`, `/api/v/<link>/attend/me`, `/api/attendance/...`, `/api/lists/<id>/attendance/...`): they answer 404 with the words "Attendance now runs as its own service and is no longer part of this site. Please use the attendance link the Organizer was given." (code `attendance_moved`). The static pages `/attendance/` and `/attend/<link>` are still served (they are files, not addresses of the API); they cannot load anything and show that message. Nothing is deleted and no table is dropped; switching the settings off again brings every address and every old session back.

## Fails closed

In every case below, nobody is treated as present, no quorum is invented, no figure is used and no paper ballot or result is made, and the Organizer gets plain words that say so:

- a file with a changed number, a file signed by another key, a file that is not JSON, a file of another list or another session (even a genuine one), an open session's file that is too old or from the future: the file is refused;
- the service cannot be reached, answers an error, redirects, answers 429, answers more than 4 KB (512 bytes for the yes/no), or does not answer in 6 seconds;
- an error status never counts as a yes, even if its body says `{"present":true}`;
- half-set or wrong settings: the words name the setting.

A quorum that cannot be read is `met: false` (also for a rule of 0 percent, because the link cannot be checked); Meetings therefore refuses a decision until the figures can be read or the link is removed. Elections answer 503 for a paper ballot (a real "not present" is 409 as before). Results answer 503, or 409 when the session is still open.

## What is sent, and what is never sent

- The address always starts with `ATTENDANCE_URL`. A user types only the link and the session id, and both must match `[0-9a-f]{16}` and `att_[0-9a-f]{18}`; anything else (a web address included) is "not found" and nothing is fetched. No redirect is followed.
- The counts call carries no cookie, no key and no body.
- The yes/no call carries the key (`Authorization: Bearer ...`, `x-att: 1`) and `{listSlug, sessionId, unit, email}` of the one person being given a paper ballot: the flat as it is on the final list and the e-mail ID. Nothing else about the person.
- The service key is read from the setting and goes into that one header. It is not in any log line, error text, audit entry, stored row or answer to a browser (tested for the responses, the audit answer and the tables `audit_entries`, `mail_outbox`, `sessions`; not tested for the host's own logs, which this code does not write to).

## Known limits (from the audit of the service, A12)

- The service allows 600 "present" calls an hour from one address. Elections behind one egress address with more than about 600 paper ballots an hour would get 429, which is a 503 here (no ballot, try again later). Not tested here.
- The service gives no session title or place, so Results has no title for the attendance session.
- `eligible` in Results is the number in the service's snapshot, which can differ from this site's roll.
- The service's list time zone is not in the file; the times are the service's local `startsAt` and `startsAtMs`.
- The service key has no rotation plan yet (the owner's open item D5). Changing `ATTENDANCE_PUBLIC_KEY` makes every older file fail the check until the service signs with the new key.
- `src/attendance-counts.ts` is a copy of the service's `src/verify-counts.ts` (0.17.0). A test pins it by its hash; a new version of the file must be copied and the hash changed together.
- Not done: removing the old Attendance code and tables (V3, needs the owner's go), a page for naming a service session, real-network tests.
