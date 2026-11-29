// COPIED without change from the Attendance product (src/verify-counts.ts, branch split-target, 0.17.0); only this line is added. test/attendance-service.test.ts pins the copy by its hash.
// A12: the reference READER of a signed counts file. It is what Meetings, Elections and Results do before they believe a number (docs/OUTBOUND.md section 3). It needs two files of this repo
// and nothing else: src/vendor/canonical.ts and src/vendor/crypto.ts (WebCrypto Ed25519). It is pure: no database, no network, no clock of its own (the caller passes `now`).
//
// The rules, in the order they are applied:
//   1. the shape is checked first and exactly (docs/schema/counts-file-v1.schema.json says the same): no field that is not listed, so a file cannot carry a key, a key id or a note;
//   2. the signature is checked with the key the READER pinned (`pinnedPublicKey`). The file has no key in it, and a reader never takes one from a file or from the answer of the server that
//      sent the file (see docs/OUTBOUND.md: a key fetched from the same server proves nothing against that server);
//   3. the file must be about the list and the session the reader asked for (a genuine file of another session is refused);
//   4. it must be fresh enough (`maxAgeMs`) unless the session is closed (closed = final, and `requireClosed` can insist on it).
import { canonical } from "./vendor/canonical";
import { verifyMessage } from "./vendor/crypto";

export type CountsReason = "shape" | "signature" | "wrong_list" | "wrong_session" | "too_old" | "from_the_future" | "not_closed";
export type CountsVerdict<B> = { ok: true; body: B } | { ok: false; reason: CountsReason };

const FORMAT = "attendance-counts/1";
const DOMAIN = "attendance/counts-file/v1\n";   // keep equal to COUNTS_DOMAIN in src/outbound.ts (a test checks it)
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const keysAre = (o: Record<string, unknown>, keys: string[]) => { const k = Object.keys(o); return k.length === keys.length && keys.every((x) => k.includes(x)); };
const nat = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

export interface CountsBodyRead {
  format: string; listSlug: string; sessionId: string; issuedAt: number; startsAt: string; startsAtMs: number;
  mode: string; status: "open" | "closed"; closedAt: number | null; counts: { eligible: number; present: number };
}

/** True only for a file of exactly the pinned shape. */
export function isCountsFile(f: unknown): f is { body: CountsBodyRead; signature: { alg: "Ed25519"; sig: string } } {
  if (!isObj(f) || !keysAre(f, ["body", "signature"])) return false;
  const b = f.body, s = f.signature;
  if (!isObj(b) || !isObj(s) || !keysAre(s, ["alg", "sig"]) || s.alg !== "Ed25519" || typeof s.sig !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(s.sig)) return false;
  if (!keysAre(b, ["format", "listSlug", "sessionId", "issuedAt", "startsAt", "startsAtMs", "mode", "status", "closedAt", "counts"])) return false;
  if (b.format !== FORMAT || typeof b.listSlug !== "string" || !/^[0-9a-f]{16}$/.test(b.listSlug) || typeof b.sessionId !== "string" || !/^att_[0-9a-f]{18}$/.test(b.sessionId)) return false;
  if (!nat(b.issuedAt) || typeof b.startsAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(b.startsAt) || !nat(b.startsAtMs)) return false;
  if (!["in_person", "online", "offline"].includes(b.mode as string) || (b.status !== "open" && b.status !== "closed")) return false;
  if (b.closedAt !== null && !nat(b.closedAt)) return false;
  if ((b.status === "closed") !== (b.closedAt !== null)) return false;
  const c = b.counts; if (!isObj(c) || !keysAre(c, ["eligible", "present"]) || !nat(c.eligible) || !nat(c.present)) return false;
  return true;
}

export interface CountsExpect { listSlug: string; sessionId: string }
export interface CountsOpts { now: number; maxAgeMs?: number; requireClosed?: boolean }

/** Check a counts file against a PINNED public key. `maxAgeMs` defaults to 5 minutes; a closed session is final and is not aged. */
export async function verifyCountsFile(file: unknown, pinnedPublicKey: string, expect: CountsExpect, opts: CountsOpts): Promise<CountsVerdict<CountsBodyRead>> {
  if (!isCountsFile(file)) return { ok: false, reason: "shape" };
  if (!(await verifyMessage(pinnedPublicKey, DOMAIN + canonical(file.body), file.signature.sig))) return { ok: false, reason: "signature" };
  const b = file.body;
  if (b.listSlug !== expect.listSlug) return { ok: false, reason: "wrong_list" };
  if (b.sessionId !== expect.sessionId) return { ok: false, reason: "wrong_session" };
  if (b.issuedAt > opts.now + 5 * 60_000) return { ok: false, reason: "from_the_future" };
  if (opts.requireClosed && b.status !== "closed") return { ok: false, reason: "not_closed" };
  if (b.status === "open" && opts.now - b.issuedAt > (opts.maxAgeMs ?? 5 * 60_000)) return { ok: false, reason: "too_old" };
  return { ok: true, body: b };
}
