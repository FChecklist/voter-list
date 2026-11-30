# Proxy register

A proxy lets one person (the **principal**) hand their place at one meeting or election to another person (the **holder**). This register keeps each proxy, its signed form and its history, lets the Organizer check it the way records are checked, and tells the eligibility snapshot who holds a proxy for whom.

Nothing here knows a law. Every limit is a value the Organizer types (from the bye-laws) or a rule pack passes in. Until they are set, no proxy can be lodged.

**Order of deployment:** apply migration `0019_snapshot_dues.sql` and then `0020_proxies.sql` to the database **before** the code is deployed. If the code does run first, erasing a list, adding a record document and the plain snapshot still work (they do not need the proxy tables); the proxy addresses and `proxyEvent` do not work until 0020 is applied.

## The rules the Organizer sets

Organizer page, **More**, **Proxies: who may act for whom** (or `PUT /api/lists/<id>/proxy-rules`). A co-organizer cannot see or change them.

| Value | Meaning |
|---|---|
| `maxPerHolder` (`proxy_max_per_holder`) | The most people one holder may act for at one meeting or election. |
| `expiryDays` (`proxy_expiry_days`) | A proxy counts until this many days after the date on the form (that last day still counts). |
| `lodgeHours` (`proxy_lodge_hours`) | A proxy must be lodged at least this many hours before the meeting starts (or the voting opens). 0 means up to the start. Exactly on the deadline is in time. |
| `bannedRoles` (`proxy_banned_roles`) | Roles that may not act as a proxy, for example manager, developer, employee, board. An empty list is a written answer: none are barred. When any role is barred, the person lodging must answer the question (below). |
| `formRequired` (`proxy_form_required`) | Whether the signed form must be uploaded. |
| `formName` | The name of the prescribed form, if the rules name one. |
| `countInQuorum`, `separateBallots` | Carried for Meetings and Elections to read. The register stores them and shows them; it does not count anything itself. |
| `clause`, `sourceUrl`, `confidence` | Where the rules come from: the bye-law clause, or the rule pack source with its confidence (high, medium or low). One of the two is needed, and a source needs its confidence. |

A missing value is refused by name ("Please give the hours before the event by which a proxy must be lodged ..."). Nothing is filled in. A rule pack's `proxy_*` names are accepted as they are.

Changing the rules later does not change a proxy already lodged, but the Organizer's approval reads the rules as they are then (barred role, form, cap, run-out).

## The journey

1. **Lodge.** On the common link, Step 8 "Appoint a proxy". The person must be on the approved list and allowed to vote. They choose a meeting or election (one that is announced and not over), type the holder's e-mail ID, **answer whether the holder is in one of the barred roles**, give the date on the form and add the form (PDF, JPG or PNG, 400 KB at most, the same checks as every other document). The server refuses, with a plain message and a code: no rules yet (`no_rules`), a date that is not a past or present day (`bad_date`), already run out (`run_out`), a proxy that would run out before the day of the meeting or voting (`ends_before_event`; the last day may be the day itself), after the deadline (`late`), a barred role (`banned_role`), no answer to the barred-role question (`need_role_choice`), no form (`need_form`), the holder is the same person (`own_holder`), the holder cannot take another (`holder_unavailable`), this person already has a live proxy for it (`already_have`).

   **The barred-role question.** When the rules bar any role, the page asks "Is this person in one of the roles the rules bar?" with no answer chosen: one answer per barred role (refused) or "None of these". A missing, blank or unknown answer is refused, by the server and by the database. The free text ("anything else the Organizer should know") is optional information; it is still checked against the barred words, and a plural counts ("managers"), but it is never the control. The answer is kept with the proxy (`role_answer`). When the rules bar no role, nothing is asked.

   **The holder's refusal is neutral.** If the holder already has all the proxies the rules allow, the person is told only "This person cannot take a proxy for this one. Please choose someone else." (code `holder_unavailable`), so a member is not told that another e-mail ID already holds a full set. This is a choice of wording, not a proof of secrecy: a refusal still differs from a success, so it is limited by the attempt limit below. The Organizer, who may know, still gets the plain reason (`cap_full`) when approving.
2. **Check.** The Organizer sees the proxy under **Proxies** and opens the form (each opening is one signed audit line with ids only). They see the answer the person gave to the barred-role question and the free words, whether the holder is on the final list (a holder who is not has no line in the snapshot, so the proxy would not show there), and the form. They **Approve**, or answer **Not approved** with a reason the person can read. When the rules bar any role, approving needs the Organizer's own answer in so many words: the button reads "Approve: the holder is not in a barred role" (the server needs `roleCheck: "not_barred"`; no tick box, nothing preselected, and the database refuses an approval row without it). The audit line `proxy.approved` records that answer and the person's. A person cannot decide a proxy they appointed or hold. A sent-back proxy is final: the person lodges a new one, which is checked against the deadline again.
3. **Revoke.** The person can take back a proxy that is waiting or approved. The Organizer can revoke one too, with a reason. A revoked proxy never comes back. To appoint again, lodge a new one; the revoked one no longer counts against the cap.

States shown: **sent** (waiting), **approved**, **sent back**, **revoked**, and **run out** (a waiting or approved proxy past its last day; this follows from the date, nothing is stored).

## What is kept, and who can see it

- A proxy, its history and its form are **append-only** in the database. A decision or a revocation is a new row in `proxy_events`; nothing is edited. The database also keeps the limits itself (one live proxy per person, no more live proxies for one holder than the rules allow, a decision only after the state before it), so two requests at the same moment cannot get past them.
- The form is personal data. It is stored like every other document of the list: the same size limits, the same share of the list's document space, the same erasure. When the list is erased, proxies, their history and forms go with it (the rules hold no personal data and stay).
- **Who can see what.** The Organizer sees everything about the list's proxies, including the form. The person who appointed sees their own proxies and their own form. The holder sees that they hold a proxy (the date, the flat of the person, the person's e-mail ID masked) and never the form. A co-organizer, any other voter, someone signed out and an Organizer of another list see nothing (401, 403 or "not found"; someone else's proxy looks the same as one that does not exist).
- The signed audit trail carries ids, kinds, counts and the two role answers. It never carries an e-mail ID or a name.
- **Abuse protection** (not a rule of any law): every attempt to lodge counts against 200 a day per person; only an attempt that passes every check and reaches the insert counts against the 20 lodgings a day. A few refused attempts (a wrong date, a missing form) can therefore never lock a person out.
- No e-mail is sent about a proxy.

## The snapshot

Only a snapshot request that names the meeting or election (`proxyEvent=<id>`) carries proxy data, and that file is `snapshotVersion` 2: `proxyFor` (the first) and `proxiesFor` (all) are filled from approved, unexpired, unrevoked proxies, read as of the date asked for. A request without `proxyEvent` is the plain version 1 snapshot, unchanged, with no proxy data. See `docs/SNAPSHOT.md` ("The proxy link") for the exact conditions. Files made before this change are unchanged and still verify.

## Using a proxy in an election (EL-3)

An approved proxy of an election can be used to vote online for the person who appointed it, when the rules say `separateBallots` is yes (otherwise the election does not take proxy votes). The register decides at the moment of the vote: still approved, not revoked, not run out, within the cap and not a barred role. A proxy is used once; if the person voted first it cannot be used, and if the holder voted first the person is told they were represented (the ballot is secret and cannot be taken back; verify with a local lawyer what that means for the election). See `docs/ELECTIONS.md`, "Proxy ballots (EL-3)". The register itself is unchanged.

## Tests

`test/proxies.test.ts`: the rules, the cap per holder (code and database), a proxy that has run out or would run out before the event, a late lodging, the barred-role answer and the Organizer's answer (code and database), revoke then appoint again, who can see what, the plain and the version 2 snapshot, lists and files that existed before, the older features before migration 0020, the attempt limits, and the migration on a database that already holds a frozen list.
