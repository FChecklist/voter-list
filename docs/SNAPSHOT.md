# Eligibility snapshot, contract v1, v2 and v3

The frozen final voter list, read for one date, signed. Attendance, Meetings and Elections read this one signed roll instead of keeping lists of their own. Three versions exist. **Version 1** is the plain snapshot (shape fixed in `docs/snapshot-v1.json`, a JSON Schema; `docs/snapshot-v1.example.json` is a made-up signed example). **Version 2** is the same file for a named meeting or election, with the proxy data (`docs/snapshot-v2.json`). **Version 3** adds each person's name, the Organizer it was issued to and the list's name, country and time zone, and is made only when asked for (`docs/snapshot-v3.json`, `docs/snapshot-v3.example.json`). Other repositories copy these files as test fixtures.

> **Version 3 carries names and e-mail IDs. Treat the file as personal data:** keep it only where the Organizer chose to put it, never in a public place, a shared chat or a code repository (the made-up example uses `sample.example` addresses only), and delete it when the work it was made for is done. A consumer must **pin the list's public key** (from `GET /api/public-key`, kept in its own settings) and refuse a file signed by any other key; the key written inside the file is never enough on its own.

## The address

`GET /api/v/<link>/snapshot?asOf=YYYY-MM-DD` (optional: `&proxyEvent=<meeting or election id>`, and `&snapshotVersion=3` for version 3)

- **Who may call it:** only the **Organizer** of that list, signed in as staff (the `vl` cookie). A snapshot holds e-mail IDs, so it is personal data and is never public. A co-organizer ("Host") gets 403, a voter signed in on the common link gets 401, someone signed out gets 401, an Organizer of another list gets 404, and a link of an uploaded attendance list gets 404. This is the same rule as the full export of the list (`fullExport`, Organizer only). The answer is never cached. Version 3 is stricter in one way: the code checks again that the caller is the Organizer of that list, and `issuedTo` is always that caller (a person who was Organizer before the list was handed over gets 403 like any co-organizer).
- **Refused until the list is frozen:** 409 `not_frozen` while the list is open (and again after it is reopened for a new round). 410 `erased` after erasure. 400 `as_of` for a missing or impossible date.
- **Which list:** the newest final list of that link.
- **Audit:** each issue writes one signed audit line `snapshot.issued` (the final list, the date, the snapshot fingerprint and counts; no names and no e-mail IDs).
- At most 60 an hour per list, for all versions together.

The Organizer (or the product acting for the Organizer) hands the file to the consumer. The consumer does not need to call this address.

## What is in it

| Field | Meaning |
|---|---|
| `snapshotVersion` | `1` (the default: nothing named), `2` (a `proxyEvent` was named) or `3` (`snapshotVersion=3` was asked for) |
| `proxyEvent` | versions 2 and 3: the meeting or election the proxy data is for. In version 3 it is present only when the caller named one |
| `issuedTo` | version 3 only: the e-mail ID of the Organizer who asked for the file |
| `list` | version 3 only: `name`, `country` and `tzOffsetMin` (minutes east of UTC) of the list |
| `asOf` | the date the arrears flags are worked out for |
| `listId`, `event` | the list, and the meeting or election the list was frozen for |
| `frozenList` | `id`, `seq`, `fingerprint` (the one on the public proof page), `cutoffAt`, `auditSeq` (the signed audit entry of the freeze) |
| `rules` | `weightMode` (`equal` or `unequal`), `duesEnabled`, `duesCutoff`, `duesDatesKept` |
| `issuedAt` | when this file was made |
| `people[]` | one line per person on the final list (below) |
| `counts` | people, canVote, canAttend, inArrears |
| `snapshotFingerprint`, `signature` | see "How to verify" |

Each person: `emailId`, `unit`, `capacity`, `canVote`, `canAttend`, `weightMilli`, `weightBasis`, `arrears`, `proxyFor` (and, in versions 2 and 3 on a person who holds a proxy, `proxiesFor`). Version 3 also gives `name`, the person's name as on the final list.

- **`weightMilli`** is the weight of the person's flat or house in thousandths (1000 is one vote), and 0 for a person who may not vote. Several people of one flat who may all vote each carry the flat's weight, so a consumer that adds weights must count each `unit` once.
- **`canVote` and `canAttend`** are the final list's own values. They are not changed by `asOf`.

## Fields with no source yet (null, never invented)

- **`weightBasis`** (head, unit or share value): the list stores only equal or unequal weight per flat, not what the weight stands for. Always `null` for now. A later change reads the basis from the rule pack.
- **`arrears`** is `null` when the dues check is off, and for every person of a list that was frozen before this version (dues dates were not kept with the final list then; `rules.duesDatesKept` is `false`). It is never guessed.

## The proxy link (version 2: `proxyEvent`, `proxyFor`, `proxiesFor`)

**A call without `proxyEvent` is version 1, exactly as it was before the proxy register existed:** `snapshotVersion` 1, the same fields, `proxyFor` `null` for everyone, no `proxiesFor`, never refused because of proxies, and the proxy tables are not read at all (so it also works on a server where migration 0020 has not been applied yet). `docs/snapshot-v1.json` is unchanged and a strict version 1 consumer is not affected.

A call that names a meeting or election with `&proxyEvent=<id>` gets proxy data, and the file then says **`snapshotVersion` 2** (schema `docs/snapshot-v2.json`). A proxy belongs to one meeting or election, so the event is always named by the caller; it is never guessed.

- **`proxyEvent`** (in the file): the id of that meeting or election. An id that is not a meeting or election of this list, or an empty value, is refused with 400 `proxy_event` (a meeting of another list is just as unknown). If the proxy tables do not exist yet (migration 0020 not applied) the call is refused with 409 `proxy_not_ready`; leave `proxyEvent` out.
- **`proxyFor`:** the e-mail ID of the first, in e-mail order, of the people this person holds a proxy for on `asOf`; `null` when there is none.
- **`proxiesFor`:** on every person who holds at least one proxy, the full list of the e-mail IDs they hold a proxy for (sorted). `proxyFor` is the first of it. A consumer that must count every proxy reads `proxiesFor`; it is absent on a person who holds none.

A proxy counts only when all of these hold on `asOf`:

- it was approved by the Organizer on or before `asOf`, and was not revoked on or before it;
- `asOf` is between the date on the form and its last day (the date on the form plus the days the Organizer's rules give);
- the holder is on this final list (the proxy shows on the holder's first line), and the person who appointed is on it and may vote.

The signature covers all of it. The audit line `snapshot.issued` carries the count and the event id, never an e-mail ID. A version 2 file with no proxy on the day is still version 2 (it names the event) with `proxyFor` `null` everywhere.

## Version 3: names, who it was issued to, and the list

Ask for it with `&snapshotVersion=3`. Only the exact value `3` counts; any other value is ignored, as an unknown word in the address always was, so a request that names no version still gets version 1 (or 2 with `proxyEvent`), unchanged. Schema: `docs/snapshot-v3.json`; a made-up signed example with its test key: `docs/snapshot-v3.example.json`.

- **Added to the signed body:** `name` for each person, `issuedTo` (the e-mail ID of the Organizer who asked, always the signed-in caller) and `list` (`name`, `country`, `tzOffsetMin`). Every field of version 2 is kept. There is **no `team` field**: the product that reads the file invites co-organizers again itself.
- **Who may ask:** the Organizer of that list, signed in as staff, and nobody else. A co-organizer gets 403, a voter or a signed-out visitor 401, an Organizer of another list 404, an uploaded attendance list 404, an open list 409 `not_frozen`, an erased list 410 `erased`. Nothing is written to the audit trail for a refusal. The role is checked a second time inside the snapshot code, so loosening the role table later would not by itself open version 3.
- **`proxyEvent` in version 3:** it works as in version 2 and is optional. Named, the file has `proxyEvent`, `proxyFor` and `proxiesFor` exactly as version 2 gives them (the same rules, the same 400 `proxy_event` for an unknown event, the same 409 `proxy_not_ready` before migration 0020). Not named, the file has no `proxyEvent`, `proxyFor` is `null` for everyone and the proxy tables are not read, as in version 1. So a consumer that does not need proxies, such as Attendance, can leave it out.
- **Audit:** the same signed line `snapshot.issued` as before, with one extra word, `version: 3`. No names and no e-mail IDs are written to it. Lines for versions 1 and 2 are unchanged.
- **Personal data:** see the note at the top. The e-mail ID in `issuedTo` and every `name` and `emailId` are personal data, and the file is signed, so a changed name or `issuedTo` fails verification.

## The arrears flag

The dues cut-off date of the list is the date by which dues must be paid.

- `asOf` before the cut-off: `false` (nothing is due yet).
- `asOf` on or after the cut-off: `true`, unless a dues date is on the person's record (or, as in the checks, the latest dues date of the same flat) and it is on or before `asOf`.

The dues dates are the ones that stood when the list was frozen (migration 0019 keeps them with the final list), so a payment made after the freeze is not seen. The rule uses no number of days: a bar that starts some days after the cut-off belongs to the rule pack and is a later change. `canVote` is not changed by the flag; the consumer decides what an arrear means for its own rules.

## How to verify (every consumer must)

1. Hold the list's public key from `GET /api/public-key` and **pin it** in your own settings (never take it from the snapshot alone, or anyone could change the file and sign it again with their own key). One key signs every list and the audit trail of this service, so a consumer of version 3 must refuse any other key, and decide beforehand what to do when the key is changed.
2. `snapshotFingerprint` = sha256 of the text `voter-list/snapshot/v<snapshotVersion>` (`v1`, `v2` or `v3`), a new line, and the canonical JSON (keys sorted, no spaces, whole numbers only) of every field except `snapshotFingerprint` and `signature`.
3. `signature.sig` = Ed25519 signature (base64url) over `voter-list/snapshot-sig/v<snapshotVersion>`, a new line, `listId`, a new line, `snapshotFingerprint`.
4. Refuse a snapshot that is unsigned, has a `snapshotVersion` other than 1, 2 or 3, has a signature key other than the trusted one, or fails 2 or 3. A reference implementation is `verifySnapshot` in `src/checks.ts`, which accepts all three versions. Each version signs with its own prefix, so a version 3 file cannot be passed off as version 2 or 1 by changing the number: the fingerprint would not match.
5. Optionally compare `frozenList.fingerprint` with `GET /api/v/<link>/proof`.

## Changes

Version 1 does not change: `docs/snapshot-v1.json` is byte for byte the file it was before the proxy register (the first attempt at proxies added an optional field to version 1 under a second schema file, `snapshot-v1.1.json`; that was withdrawn because it changed the contract without a version change and could silently hide a second proxy from a strict version 1 reader). Anything that adds a field a version 1 reader would not expect is a new version. Version 2 does not change either (`docs/snapshot-v2.json`), and `test/snapshot-v3.test.ts` compares the plain and the `proxyEvent` answers byte for byte with files written by the code before version 3 (`test/fixtures/snapshot-v1.golden.json`, `snapshot-v2.golden.json`; fixed clock, fixed key, seeded random source). Version 3 is the third version: its fields are not an addition to version 1 or 2, because it is only made when asked for.

## Tests

`test/snapshot-v3.test.ts`: version 1 and 2 unchanged byte for byte, version 3 (its fields, the schema, the example, tampering with a name, `issuedTo` or the list, `issuedTo` equals the caller, a co-organizer, a voter, a signed-out visitor, an uploaded list, an open list, an erased list, the audit line and the shared hourly limit). `test/snapshot.test.ts`: the schema and the signed example, tampering, the arrears date, the real route with the test database, and who may call it. `test/proxies.test.ts`: the plain snapshot stays version 1 whatever the register holds (and works without the proxy tables), version 2 with `proxyEvent`, `proxiesFor`, tampering, a wrong or foreign `proxyEvent`, files issued before proxies existed, and that `docs/snapshot-v1.json` is the base's file.
