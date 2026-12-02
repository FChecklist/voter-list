// The D1 store of the vendored signoff library (src/vendor/signoff), for the signing of a meeting's result (MT-8).
// The five operations the library asks to be atomic are each ONE statement or ONE batch:
//   claimAttempt       one conditional UPDATE ... RETURNING (add one attempt only while pending and below the limit); never a read followed by a write
//   claimInvitation    one conditional UPDATE (pending -> used or declined); a second try changes nothing
//   releaseInvitation  one conditional UPDATE, refused by a trigger once a row exists for that person
//   appendRow          one batch with the signed-log entry: it checks that the request is open and still at the head the row follows, writes the row, moves the head and sets FINAL when the signatures reach the threshold
// Only types are imported from the library here, so the library (which uses node:crypto) is loaded only when a signing request is really made.
// The library never sees an email address in the log: the signed-log entry carries only hashes, counts and a private code of the person.
import { commit, guardChanged, guardExists, guardMissing, pseudonym } from "./audit";
import type { D1Stmt, Env } from "./db";
import { HttpError } from "./errors";
import type { AppendResult, AttemptClaim, Invitation, SignatureRow, SignoffRequest, SignoffStore } from "./vendor/signoff/types";

interface ReqRow { id: string; society_id: string; meeting_id: string; title: string; fingerprint: string; threshold: number; signer_count: number; deadline_at: number; result_version: number; status: "OPEN" | "FINAL"; head_hash: string; row_count: number; created_by: string; created_at: number; superseded_at: number | null }
interface InvRow { token_hash: string; request_id: string; society_id: string; seq: number; person: string; code_salt: string; code_hash: string; expires_at: number; attempts: number; max_attempts: number; state: Invitation["state"] }
interface RowRow { request_id: string; seq: number; action: "sign" | "decline"; person: string; at: string; doc_fingerprint: string; code_proof: string; prev_hash: string; hash: string }

/** The result changed after the request was made (the database refused the signature). The claimed attempt stays used; the link is given back by the library, the request itself is out of date. */
export class StaleResultError extends Error { constructor() { super("the result changed since this request was made"); } }
/** The version of the result of a meeting (mtg_result_versions.v, bumped by triggers on every input of the fingerprint). No row means 0. Read it BEFORE reading what the fingerprint is made of. */
export async function resultVersion(env: Env, meetingId: string): Promise<number> {
  return (await env.DB.prepare("SELECT COALESCE((SELECT v FROM mtg_result_versions WHERE meeting_id = ?), 0) AS v").bind(meetingId).first<{ v: number }>())?.v ?? 0;
}
/** A motion of the meeting is still open (status moved): a signature is refused, so a result never becomes final with a motion that could then never be decided. */
export class OpenMotionError extends Error { constructor() { super("a motion is still open"); } }
export const SIGN_OPEN_WHY = "a_motion_is_still_open";
export const SIGN_STALE_WHY = "result_changed_since_request";
export const signTablesSeen = new WeakSet<object>();
/** Code may be deployed a moment before migration 0027 is applied. Until then nothing about signing is read or written, and the older Meetings features and the erasing of a list go on working.
 *  A positive answer is remembered for that database; a negative one is asked again every time. */
export async function signTablesExist(env: Env): Promise<boolean> {
  if (signTablesSeen.has(env.DB)) return true;
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('mtg_sign_requests', 'mtg_sign_invitations', 'mtg_sign_rows', 'mtg_sign_declines', 'mtg_result_versions')").first<{ n: number }>();
  if ((r?.n ?? 0) === 5) signTablesSeen.add(env.DB);
  return signTablesSeen.has(env.DB);
}

export const toInvitation = (r: InvRow): Invitation => ({ requestId: r.request_id, person: r.person, tokenHash: r.token_hash, codeSalt: r.code_salt, codeHash: r.code_hash, expiresAt: r.expires_at, attempts: r.attempts, maxAttempts: r.max_attempts, state: r.state });
export const toRow = (r: RowRow): SignatureRow => ({ requestId: r.request_id, seq: r.seq, action: r.action, person: r.person, at: r.at, docFingerprint: r.doc_fingerprint, codeProof: r.code_proof, prevHash: r.prev_hash, hash: r.hash });

/** What the library gives for a new request, collected and written together with the signed-log entry in ONE batch by the service (so a half-made request cannot exist). */
export class Collector implements Pick<SignoffStore, "putRequest" | "putInvitation"> {
  request: SignoffRequest | null = null;
  invitations: Invitation[] = [];
  async putRequest(r: SignoffRequest) { this.request = r; }
  async putInvitation(i: Invitation) { this.invitations.push(i); }
}

export class D1SignStore implements SignoffStore {
  /** `reason` is the reason typed with a decline: it is written in the same batch as the decline row. */
  constructor(private env: Env, private societyId: string, private meetingId: string, private reason: string | null = null) {}

  private async req(id: string): Promise<ReqRow | null> {
    return this.env.DB.prepare("SELECT * FROM mtg_sign_requests WHERE id = ? AND society_id = ?").bind(id, this.societyId).first<ReqRow>();
  }
  async putRequest(): Promise<void> { throw new Error("requests are written by the service, together with their links and the signed-log entry"); }
  async putInvitation(): Promise<void> { throw new Error("links are written by the service, together with their request and the signed-log entry"); }

  async getRequest(id: string): Promise<SignoffRequest | undefined> {
    const r = await this.req(id); if (!r) return undefined;
    const signers = (await this.env.DB.prepare("SELECT person FROM mtg_sign_invitations WHERE request_id = ? ORDER BY seq").bind(id).all<{ person: string }>()).results.map((x) => x.person);
    return { id: r.id, title: r.title, docFingerprint: r.fingerprint, threshold: r.threshold, signers, createdAt: new Date(r.created_at).toISOString(), status: r.status, headHash: r.head_hash, rowCount: r.row_count };
  }
  async getInvitationByTokenHash(h: string): Promise<Invitation | undefined> {
    const r = await this.env.DB.prepare("SELECT * FROM mtg_sign_invitations WHERE token_hash = ? AND society_id = ?").bind(String(h), this.societyId).first<InvRow>();
    return r ? toInvitation(r) : undefined;
  }
  async listInvitations(requestId: string): Promise<Invitation[]> {
    return (await this.env.DB.prepare("SELECT * FROM mtg_sign_invitations WHERE request_id = ? AND society_id = ? ORDER BY seq").bind(requestId, this.societyId).all<InvRow>()).results.map(toInvitation);
  }
  async claimInvitation(tokenHash: string, to: "used" | "declined"): Promise<boolean> {
    const r = await this.env.DB.prepare("UPDATE mtg_sign_invitations SET state = ? WHERE token_hash = ? AND society_id = ? AND state = 'pending'").bind(to, tokenHash, this.societyId).run();
    return (r.meta?.changes ?? 0) === 1;
  }
  /** ONE conditional UPDATE: one attempt is added only while the link is pending and below its limit, and the new count comes back from the same statement. */
  async claimAttempt(tokenHash: string): Promise<AttemptClaim> {
    const r = await this.env.DB.prepare("UPDATE mtg_sign_invitations SET attempts = attempts + 1 WHERE token_hash = ? AND society_id = ? AND state = 'pending' AND attempts < max_attempts RETURNING max_attempts - attempts AS left")
      .bind(tokenHash, this.societyId).all<{ left: number }>();
    return r.results.length === 1 ? { granted: true, attemptsLeft: r.results[0]!.left } : { granted: false };
  }
  async releaseInvitation(tokenHash: string, from: "used" | "declined"): Promise<boolean> {
    try {
      const r = await this.env.DB.prepare("UPDATE mtg_sign_invitations SET state = 'pending' WHERE token_hash = ? AND society_id = ? AND state = ?").bind(tokenHash, this.societyId, from).run();
      return (r.meta?.changes ?? 0) === 1;
    } catch { return false; } // a trigger refuses to give back a link that was answered
  }

  async appendRow(row: SignatureRow): Promise<AppendResult> {
    const cur = await this.req(row.requestId);
    if (!cur) throw new Error("request disappeared");
    if (cur.status === "FINAL") return { result: "final" };
    if (cur.superseded_at !== null || row.prevHash !== cur.head_hash || row.seq !== cur.row_count) return { result: "conflict" };
    const db = this.env.DB;
    const pid = await pseudonym(this.env, row.person);
    const stmts: D1Stmt[] = [
      // the result must be exactly as it was when the request was made, checked in this same batch (the trigger on the row insert says the same, for every other writer)
      ...(row.action === "sign" ? [guardExists(this.env, SIGN_STALE_WHY, "SELECT 1 FROM mtg_sign_requests r WHERE r.id = ? AND r.result_version = COALESCE((SELECT v FROM mtg_result_versions WHERE meeting_id = r.meeting_id), 0)", row.requestId)] : []),
      ...(row.action === "sign" ? [guardMissing(this.env, SIGN_OPEN_WHY, "SELECT 1 FROM mtg_motions WHERE meeting_id = ? AND status = 'moved'", this.meetingId)] : []),
      guardExists(this.env, "This request changed at the same moment. Please try once more.", "SELECT 1 FROM mtg_sign_requests WHERE id = ? AND status = 'OPEN' AND superseded_at IS NULL AND head_hash = ? AND row_count = ?", row.requestId, row.prevHash, row.seq),
      db.prepare("INSERT INTO mtg_sign_rows (request_id, society_id, seq, action, person, at, doc_fingerprint, code_proof, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(row.requestId, this.societyId, row.seq, row.action, row.person, row.at, row.docFingerprint, row.codeProof, row.prevHash, row.hash),
      ...(row.action === "decline" ? [db.prepare("INSERT INTO mtg_sign_declines (request_id, seq, society_id, reason) VALUES (?, ?, ?, ?)").bind(row.requestId, row.seq, this.societyId, this.reason ?? "")] : []),
      db.prepare("UPDATE mtg_sign_requests SET head_hash = ?, row_count = row_count + 1, status = CASE WHEN (SELECT COUNT(*) FROM mtg_sign_rows WHERE request_id = ? AND action = 'sign') >= threshold THEN 'FINAL' ELSE 'OPEN' END WHERE id = ? AND head_hash = ? AND row_count = ? AND status = 'OPEN' AND superseded_at IS NULL")
        .bind(row.hash, row.requestId, row.requestId, row.prevHash, row.seq),
      guardChanged(this.env, "This request changed at the same moment. Please try once more."),
    ];
    try {
      await commit(this.env, this.societyId, stmts, row.action === "sign" ? "meeting.signed" : "meeting.sign_declined", { pid, role: "signer" },
        { meeting: this.meetingId, request: row.requestId, seq: row.seq, fingerprint: row.docFingerprint, rowHash: row.hash }, Date.parse(row.at));
    } catch (e) {
      if ((e instanceof HttpError && e.message === SIGN_STALE_WHY) || /the result changed since this request was made/.test(String((e as Error)?.message ?? e))) throw new StaleResultError();
      if ((e instanceof HttpError && e.message === SIGN_OPEN_WHY) || /a motion is still open/.test(String((e as Error)?.message ?? e))) throw new OpenMotionError();
      if (e instanceof HttpError && e.code === "conflict") { const now = await this.req(row.requestId); return now?.status === "FINAL" ? { result: "final" } : { result: "conflict" }; }
      throw e;
    }
    const after = await this.req(row.requestId);
    return { result: "appended", status: after!.status };
  }
  async listRows(requestId: string): Promise<SignatureRow[]> {
    return (await this.env.DB.prepare("SELECT * FROM mtg_sign_rows WHERE request_id = ? AND society_id = ? ORDER BY seq").bind(requestId, this.societyId).all<RowRow>()).results.map(toRow);
  }
}

export type { ReqRow, InvRow, RowRow };
