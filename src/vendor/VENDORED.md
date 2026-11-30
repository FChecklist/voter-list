# Vendored from AOA-RWA / Townhall Records (the aoa-rwa project, packages/engine/src)

Reused instead of rewritten, as the brief asked. Same owner, same engine lineage.

| File here | Origin | Change |
|---|---|---|
| canonical.ts | canonical.ts | none |
| crypto.ts | crypto.ts | key-derivation label `aoa-rwa/key/` -> `voter-list/key/` |
| masking.ts | masking.ts | one local change in 0.10.0: the e-mail scan inside scanPublic runs in one pass (`emailMatches`) instead of one regular expression whose time grew with the square of a long run of address characters; it finds the same matches (test/redos-text.test.ts compares it with the original pattern). maskName / maskEmail / maskPhone and the findings are unchanged. Check the AOA-RWA original before the next sync. |
| log.ts | log.ts | domain strings `aoa-rwa/...` -> `voter-list/...` (hash-chained, Ed25519-signed log) |
| zip.ts | rolltemplate.ts (crc32, zipStored) | extracted only |
| pdfdoc.ts | pdf.ts (`Doc` class: A4 text PDF, standard fonts, watermark, footer) | extracted, exported, font names unchanged |
| signoff/ (chain.ts, hash.ts, index.ts, memory-store.ts, signoff.ts, types.ts) | the signoff library, version 0.6.1 (TR-5, packages/signoff in the signoff-src work: named people sign off a document by e-mail link and 6-digit code, n of m, hash-chained) | none. The six source files are byte for byte the originals. `signoff/HASHES.sha256` holds their SHA-256 hashes (check from inside that folder with `sha256sum -c HASHES.sha256`); `test/meeting-signing.test.ts` checks the files against that list and against hashes pinned in the test, and shows that a changed letter or line ending is found. The six lines are the very ones the package lists in its own `HASHES.sha256` (as `src/<file>`), so the copy can also be compared with the original package. They are hashes of the LF form of the files; this repository stores LF (`.gitattributes`), and a working copy with CRLF line endings (a Windows checkout with autocrlf) will not match until it is checked out again. The library uses `node:crypto` (scrypt), so the Pages project needs the `nodejs_compat` flag (set in `wrangler.toml`), and it is loaded only when signing is used. The store is `src/meeting-signing-store.ts`. |

Do not edit these in place without checking the AOA-RWA original; the masking and log formats are shared contracts.
