# Proxy register

A proxy lets one person (the **principal**) hand their place at one meeting or election to another person (the **holder**). This register keeps each proxy, its signed form and its history, lets the Organizer check it the way records are checked, and tells the eligibility snapshot who holds a proxy for whom.

Nothing here knows a law. Every limit is a value the Organizer types (from the bye-laws) or a rule pack passes in. Until they are set, no proxy can be lodged.

## The rules the Organizer sets

Organizer page, **More**, **Proxies: who may act for whom** (or `PUT /api/lists/<id>/proxy-rules`). A co-organizer cannot see or change them.

| Value | Meaning |
|---|---|
| `maxPerHolder` (`proxy_max_per_holder`) | The most people one holder may act for at one meeting or election. |
| `expiryDays` (`proxy_expiry_days`) | A proxy counts until this many days after the date on the form (that last day still counts). |
| `lodgeHours` (`proxy_lodge_hours`) | A proxy must be lodged at least this many hours before the meeting starts (or the voting opens). 0 means up to the start. Exactly on the deadline is in time. |
| `bannedRoles` (`proxy_banned_roles`) | Roles that may not act as a proxy, for example manager, developer, employee, board. An empty list is a written answer: none are barred. |
| `formRequired` (`proxy_form_required`) | Whether the signed form must be uploaded. |
| `formName` | The name of the prescribed form, if the rules name one. |
| `countInQuorum`, `separateBallots` | Carried for Meetings and Elections to read. The register stores them and shows them; it does not count anything itself. |
| `clause`, `sourceUrl`, `confidence` | Where the rules come from: the bye-law clause, or the rule pack source with its confidence (high, medium or low). One of the two is needed, and a source needs its confidence. |

A missing value is refused by name ("Please give the hours before the event by which a proxy must be lodged ..."). Nothing is filled in. A rule pack's `proxy_*` names are accepted as they are.

Changing the rules later does not change a proxy already lodged, but the Organizer's approval reads the rules as they are then (barred role, form, cap, run-out).

## The journey

1. **Lodge.** On the common link, Step 8 "Appoint a proxy". The person must be on the approved list and allowed to vote. They choose a meeting or election (one that is announced and not over), type the holder's e-mail ID, say what the holder is in the society if anything, give the date on the form and add the form (PDF, JPG or PNG, 400 KB at most, the same checks as every other document). The server refuses, with a plain message and a code: no rules yet (`no_rules`), a date that is not a past or present day (`bad_date`), already run out (`run_out`), after the deadline (`late`), a barred role (`banned_role`), no form (`need_form`), the holder is the same person (`own_holder`), the holder is full (`cap_full`), this person already has a live proxy for it (`already_have`).
2. **Check.** The Organizer sees the proxy under **Proxies** and opens the form (each opening is one signed audit line with ids only). They **Approve**, or answer **Not approved** with a reason the person can read. A person cannot decide a proxy they appointed or hold. A sent-back proxy is final: the person lodges a new one, which is checked against the deadline again.
3. **Revoke.** The person can take back a proxy that is waiting or approved. The Organizer can revoke one too, with a reason. A revoked proxy never comes back. To appoint again, lodge a new one; the revoked one no longer counts against the cap.

States shown: **sent** (waiting), **approved**, **sent back**, **revoked**, and **run out** (a waiting or approved proxy past its last day; this follows from the date, nothing is stored).

## What is kept, and who can see it

- A proxy, its history and its form are **append-only** in the database. A decision or a revocation is a new row in `proxy_events`; nothing is edited. The database also keeps the limits itself (one live proxy per person, no more live proxies for one holder than the rules allow, a decision only after the state before it), so two requests at the same moment cannot get past them.
- The form is personal data. It is stored like every other document of the list: the same size limits, the same share of the list's document space, the same erasure. When the list is erased, proxies, their history and forms go with it (the rules hold no personal data and stay).
- **Who can see what.** The Organizer sees everything about the list's proxies, including the form. The person who appointed sees their own proxies and their own form. The holder sees that they hold a proxy (the date, the flat of the person, the person's e-mail ID masked) and never the form. A co-organizer, any other voter, someone signed out and an Organizer of another list see nothing (401, 403 or "not found"; someone else's proxy looks the same as one that does not exist).
- The signed audit trail carries ids, kinds and counts. It never carries an e-mail ID or a name.
- No e-mail is sent about a proxy.

## The snapshot

`proxyFor` in the eligibility snapshot is filled from approved, unexpired, unrevoked proxies, read as of the date asked for. See `docs/SNAPSHOT.md` ("The proxy link") for the exact conditions, the `proxyEvent` choice, and `proxiesFor` for a holder with more than one. Files made before this change, and files for lists with no proxies, are unchanged and still verify.

## Tests

`test/proxies.test.ts`: the rules, the cap per holder (code and database), a proxy that has run out, a late lodging, a barred role, revoke then appoint again, who can see what, the snapshot field and the second schema file, lists and files that existed before, and the migration on a database that already holds a frozen list.
