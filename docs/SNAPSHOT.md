# Eligibility snapshot, contract v1

The frozen final voter list, read for one date, signed. Attendance, Meetings and Elections read this one signed roll instead of keeping lists of their own. The shape is fixed in `docs/snapshot-v1.json` (a JSON Schema); `docs/snapshot-v1.example.json` is a made-up signed example. Other repositories copy both files as test fixtures.

## The address

`GET /api/v/<link>/snapshot?asOf=YYYY-MM-DD` (optional: `&proxyEvent=<meeting or election id>`)

- **Who may call it:** only the **Organizer** of that list, signed in as staff (the `vl` cookie). A snapshot holds e-mail IDs, so it is personal data and is never public. A co-organizer ("Host") gets 403, a voter signed in on the common link gets 401, someone signed out gets 401, an Organizer of another list gets 404, and a link of an uploaded attendance list gets 404. This is the same rule as the full export of the list (`fullExport`, Organizer only). The answer is never cached.
- **Refused until the list is frozen:** 409 `not_frozen` while the list is open (and again after it is reopened for a new round). 410 `erased` after erasure. 400 `as_of` for a missing or impossible date.
- **Which list:** the newest final list of that link.
- **Audit:** each issue writes one signed audit line `snapshot.issued` (the final list, the date, the snapshot fingerprint and counts; no names and no e-mail IDs).
- At most 60 an hour per list.

The Organizer (or the product acting for the Organizer) hands the file to the consumer. The consumer does not need to call this address.

## What is in it

| Field | Meaning |
|---|---|
| `snapshotVersion` | always `1` |
| `asOf` | the date the arrears flags are worked out for |
| `listId`, `event` | the list, and the meeting or election the list was frozen for |
| `frozenList` | `id`, `seq`, `fingerprint` (the one on the public proof page), `cutoffAt`, `auditSeq` (the signed audit entry of the freeze) |
| `rules` | `weightMode` (`equal` or `unequal`), `duesEnabled`, `duesCutoff`, `duesDatesKept` |
| `issuedAt` | when this file was made |
| `people[]` | one line per person on the final list (below) |
| `counts` | people, canVote, canAttend, inArrears |
| `snapshotFingerprint`, `signature` | see "How to verify" |

Each person: `emailId`, `unit`, `capacity`, `canVote`, `canAttend`, `weightMilli`, `weightBasis`, `arrears`, `proxyFor`.

- **`weightMilli`** is the weight of the person's flat or house in thousandths (1000 is one vote), and 0 for a person who may not vote. Several people of one flat who may all vote each carry the flat's weight, so a consumer that adds weights must count each `unit` once.
- **`canVote` and `canAttend`** are the final list's own values. They are not changed by `asOf`.

## Fields with no source yet (null, never invented)

- **`weightBasis`** (head, unit or share value): the list stores only equal or unequal weight per flat, not what the weight stands for. Always `null` for now. A later change reads the basis from the rule pack.
- **`arrears`** is `null` when the dues check is off, and for every person of a list that was frozen before this version (dues dates were not kept with the final list then; `rules.duesDatesKept` is `false`). It is never guessed.

## The proxy link (`proxyFor`)

Filled from the proxy register (`docs/PROXIES.md`, migration 0020). `proxyFor` is the e-mail ID of the person this one holds a proxy for, on `asOf`. A proxy counts only when all of these hold on that date:

- it was approved by the Organizer on or before `asOf`, and was not revoked on or before it;
- `asOf` is between the date on the form and its last day (the date on the form plus the days the Organizer's rules give);
- the holder is on this final list (the proxy shows on the holder's first line), and the person who appointed is on it and may vote.

Otherwise it is `null`. The signature covers it like every other field. A list with no proxies, or whose Organizer never set proxy rules, gives `null` for everyone, exactly the file it gave before.

- **Which meeting or election.** A proxy belongs to one meeting or election. Add `&proxyEvent=<id>` to name it. Without it, the one event that has proxies in force on that date is used; if there are two or more, the call is refused with 409 `proxy_event` (never a guess). An id that is not a meeting or election of the list is 400 `proxy_event`. The audit line carries the count and the event id, never an e-mail ID.
- **A holder who holds more than one proxy** (the Organizer's cap allows it): `proxyFor` is the first of their principals in e-mail order, and the optional field `proxiesFor` lists all of them (sorted). `proxiesFor` is on a person's line only in that case. A consumer that reads `proxyFor` alone sees the first one only, so a consumer that must count them all reads `proxiesFor` when it is there.
- The schema for a file that may carry `proxiesFor` is `docs/snapshot-v1.1.json` (the same contract, `snapshotVersion` still 1, one extra optional field). `docs/snapshot-v1.json` stays as it was: a file with no `proxiesFor` (every file until a holder holds two proxies) is valid under both. Verification (fingerprint and signature) does not depend on either schema file.

## The arrears flag

The dues cut-off date of the list is the date by which dues must be paid.

- `asOf` before the cut-off: `false` (nothing is due yet).
- `asOf` on or after the cut-off: `true`, unless a dues date is on the person's record (or, as in the checks, the latest dues date of the same flat) and it is on or before `asOf`.

The dues dates are the ones that stood when the list was frozen (migration 0019 keeps them with the final list), so a payment made after the freeze is not seen. The rule uses no number of days: a bar that starts some days after the cut-off belongs to the rule pack and is a later change. `canVote` is not changed by the flag; the consumer decides what an arrear means for its own rules.

## How to verify (every consumer must)

1. Hold the list's public key from `GET /api/public-key` (never take it from the snapshot alone, or anyone could change the file and sign it again with their own key).
2. `snapshotFingerprint` = sha256 of the text `voter-list/snapshot/v1`, a new line, and the canonical JSON (keys sorted, no spaces, whole numbers only) of every field except `snapshotFingerprint` and `signature`.
3. `signature.sig` = Ed25519 signature (base64url) over `voter-list/snapshot-sig/v1`, a new line, `listId`, a new line, `snapshotFingerprint`.
4. Refuse a snapshot that is unsigned, has another `snapshotVersion`, has a signature key other than the trusted one, or fails 2 or 3. A reference implementation is `verifySnapshot` in `src/checks.ts`.
5. Optionally compare `frozenList.fingerprint` with `GET /api/v/<link>/proof`.

## Changes

Additive only within version 1 (a new optional field means a new schema file with the same version and a note here); anything else is `snapshotVersion` 2.

## Tests

`test/snapshot.test.ts`: the schema and the signed example, tampering, the arrears date, the real route with the test database, and who may call it. `test/proxies.test.ts`: `proxyFor` from the register, the two schema files, files issued before proxies existed.
