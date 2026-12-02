// The D1 store of the vendored signoff library (src/vendor/signoff), for the signing of an election's declared result (EL-7).
// It is the twin of src/meeting-signing-store.ts (shared there: the Collector, the stale-result error, the row mappers; the library itself is unchanged). The five operations the library asks to be atomic are each ONE statement or ONE batch:
//   claimAttempt / claimInvitation / releaseInvitation   one conditional UPDATE each
//   appendRow   one batch with the signed-log entry and the public trail line; when this signature reaches the threshold the SAME batch sets the election to 'declared'
// Only types are imported from the library here, so the library (which uses node:crypto) is loaded only when signing is really used.
// No email address ever goes into the signed log: it carries hashes, counts and a private code of the person.
import { commit, guardChanged, guardExists, pseudonym } from "./audit";
import type { D1Stmt, Env } from "./db";
import { EL } from "./election-messages";
import { HttpError } from "./errors";
import { eventStmt } from "./elections";
import { StaleResultError, toInvitation, toRow, type InvRow, type ReqRow, type RowRow } from "./meeting-signing-store";
import type { AppendResult, AttemptClaim, Invitation, SignatureRow, SignoffRequest, SignoffStore } from "./vendor/signoff/types";

export interface ElReqRow extends Omit<ReqRow, "meeting_id"> { election_id: string; count_no: number }
export const EL_SIGN_STALE_WHY = "result_changed_since_request";
export const EL_SIGN_STATE_WHY = "counting_not_finished";
/** Counting is no longer finished and agreed (the stage moved, a challenge is open, a newer count exists or the count did not reconcile): a signature is refused and nothing becomes final. */
export class NotCountedError extends Error { constructor() { super("counting is not finished or not agreed"); } }
export { StaleResultError };

/** The version of the declared result (el_sign_versions.v, bumped by triggers on every input of the fingerprint). No row means 0. Read it BEFORE reading what the fingerprint is made of. */
export async function electionVersion(env: Env, eid: string): Promise<number> {
  return (await env.DB.prepare("SELECT COALESCE((SELECT v FROM el_sign_versions WHERE election_id = ?), 0) AS v").bind(eid).first<{ v: number }>())?.v ?? 0;
}
export const elSignSeen = new WeakSet<object>();
/** Code may be deployed a moment before migration 0029 is applied. Until then nothing about election signing is read or written, DECLARE is as it was, and erasing a list still works. A positive answer is remembered for that database. */
export async function elSignTablesExist(env: Env): Promise<boolean> {
  if (elSignSeen.has(env.DB)) return true;
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('el_sign_rules', 'el_sign_requests', 'el_sign_invitations', 'el_sign_rows', 'el_sign_declines', 'el_sign_versions')").first<{ n: number }>();
  if ((r?.n ?? 0) === 6) elSignSeen.add(env.DB);
  return elSignSeen.has(env.DB);
}
/** The part of the SQL that says counting is finished and agreed for the request `?` (used inside a batch, so a change at the same moment makes the batch fail whole). */
export const COUNTED_SQL = "SELECT 1 FROM el_sign_requests q JOIN el_elections e ON e.id = q.election_id WHERE q.id = ? AND e.status = 'counted' AND e.cancelled_at IS NULL AND NOT EXISTS (SELECT 1 FROM el_challenges c WHERE c.election_id = q.election_id AND c.status = 'open') AND q.count_no = (SELECT MAX(count_no) FROM el_counts WHERE election_id = q.election_id) AND (SELECT reconciled FROM el_counts WHERE election_id = q.election_id AND count_no = q.count_no) = 1";

export class ElSignStore implements SignoffStore {
  constructor(private env: Env, private societyId: string, private electionId: string, private reason: string | null = null) {}
  private async req(id: string): Promise<ElReqRow | null> {
    return this.env.DB.prepare("SELECT * FROM el_sign_requests WHERE id = ? AND society_id = ?").bind(id, this.societyId).first<ElReqRow>();
  }
  async putRequest(): Promise<void> { throw new Error("requests are written by the service, together with their links and the signed-log entry"); }
  async putInvitation(): Promise<void> { throw new Error("links are written by the service, together with their request and the signed-log entry"); }
  async getRequest(id: string): Promise<SignoffRequest | undefined> {
    const r = await this.req(id); if (!r) return undefined;
    const signers = (await this.env.DB.prepare("SELECT person FROM el_sign_invitations WHERE request_id = ? ORDER BY seq").bind(id).all<{ person: string }>()).results.map((x) => x.person);
    return { id: r.id, title: r.title, docFingerprint: r.fingerprint, threshold: r.threshold, signers, createdAt: new Date(r.created_at).toISOString(), status: r.status, headHash: r.head_hash, rowCount: r.row_count };
  }
  async getInvitationByTokenHash(h: string): Promise<Invitation | undefined> {
    const r = await this.env.DB.prepare("SELECT * FROM el_sign_invitations WHERE token_hash = ? AND society_id = ?").bind(String(h), this.societyId).first<InvRow>();
    return r ? toInvitation(r) : undefined;
  }
  async listInvitations(requestId: string): Promise<Invitation[]> {
    return (await this.env.DB.prepare("SELECT * FROM el_sign_invitations WHERE request_id = ? AND society_id = ? ORDER BY seq").bind(requestId, this.societyId).all<InvRow>()).results.map(toInvitation);
  }
  async claimInvitation(tokenHash: string, to: "used" | "declined"): Promise<boolean> {
    const r = await this.env.DB.prepare("UPDATE el_sign_invitations SET state = ? WHERE token_hash = ? AND society_id = ? AND state = 'pending'").bind(to, tokenHash, this.societyId).run();
    return (r.meta?.changes ?? 0) === 1;
  }
  async claimAttempt(tokenHash: string): Promise<AttemptClaim> {
    const r = await this.env.DB.prepare("UPDATE el_sign_invitations SET attempts = attempts + 1 WHERE token_hash = ? AND society_id = ? AND state = 'pending' AND attempts < max_attempts RETURNING max_attempts - attempts AS left")
      .bind(tokenHash, this.societyId).all<{ left: number }>();
    return r.results.length === 1 ? { granted: true, attemptsLeft: r.results[0]!.left } : { granted: false };
  }
  async releaseInvitation(tokenHash: string, from: "used" | "declined"): Promise<boolean> {
    try {
      const r = await this.env.DB.prepare("UPDATE el_sign_invitations SET state = 'pending' WHERE token_hash = ? AND society_id = ? AND state = ?").bind(tokenHash, this.societyId, from).run();
      return (r.meta?.changes ?? 0) === 1;
    } catch { return false; }
  }

  async appendRow(row: SignatureRow): Promise<AppendResult> {
    const cur = await this.req(row.requestId);
    if (!cur) throw new Error("request disappeared");
    if (cur.status === "FINAL") return { result: "final" };
    if (cur.superseded_at !== null || row.prevHash !== cur.head_hash || row.seq !== cur.row_count) return { result: "conflict" };
    const db = this.env.DB;
    const pid = await pseudonym(this.env, row.person);
    const signed = (await db.prepare("SELECT COUNT(*) AS n FROM el_sign_rows WHERE request_id = ? AND action = 'sign'").bind(row.requestId).first<{ n: number }>())?.n ?? 0;
    // the head and the row count are guarded in the batch below, so no row can come in between this read and the write: this signature is the last one needed exactly when this is true
    const willBeFinal = row.action === "sign" && signed + 1 >= cur.threshold;
    const at = Date.parse(row.at), sid = this.societyId, eid = this.electionId;
    const stmts: D1Stmt[] = [
      ...(row.action === "sign" ? [
        guardExists(this.env, EL_SIGN_STALE_WHY, "SELECT 1 FROM el_sign_requests r WHERE r.id = ? AND r.result_version = COALESCE((SELECT v FROM el_sign_versions WHERE election_id = r.election_id), 0)", row.requestId),
        guardExists(this.env, EL_SIGN_STATE_WHY, COUNTED_SQL, row.requestId),
      ] : []),
      guardExists(this.env, "This request changed at the same moment. Please try once more.", "SELECT 1 FROM el_sign_requests WHERE id = ? AND status = 'OPEN' AND superseded_at IS NULL AND head_hash = ? AND row_count = ?", row.requestId, row.prevHash, row.seq),
      db.prepare("INSERT INTO el_sign_rows (request_id, society_id, seq, action, person, at, doc_fingerprint, code_proof, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(row.requestId, sid, row.seq, row.action, row.person, row.at, row.docFingerprint, row.codeProof, row.prevHash, row.hash),
      ...(row.action === "decline" ? [db.prepare("INSERT INTO el_sign_declines (request_id, seq, society_id, reason) VALUES (?, ?, ?, ?)").bind(row.requestId, row.seq, sid, this.reason ?? "")] : []),
      db.prepare("UPDATE el_sign_requests SET head_hash = ?, row_count = row_count + 1, status = CASE WHEN (SELECT COUNT(*) FROM el_sign_rows WHERE request_id = ? AND action = 'sign') >= threshold THEN 'FINAL' ELSE 'OPEN' END WHERE id = ? AND head_hash = ? AND row_count = ? AND status = 'OPEN' AND superseded_at IS NULL")
        .bind(row.hash, row.requestId, row.requestId, row.prevHash, row.seq),
      guardChanged(this.env, "This request changed at the same moment. Please try once more."),
      // the last signature declares the result in the same batch (the database allows 'declared' only with a FINAL request, and the batch fails whole if anything moved)
      ...(willBeFinal ? [
        db.prepare("UPDATE el_elections SET status = 'declared', declared_at = ?, signoff_json = ? WHERE id = ? AND status = 'counted' AND cancelled_at IS NULL AND EXISTS (SELECT 1 FROM el_sign_requests WHERE id = ? AND status = 'FINAL')")
          .bind(at, JSON.stringify({ by: "signatures", count: cur.count_no, fingerprint: cur.fingerprint, signed: cur.threshold, asked: cur.signer_count, at }), eid, row.requestId),
        guardChanged(this.env, EL.signNotCounted),
        eventStmt(this.env, sid, eid, at, "election.declared", "signers", `The result was declared after ${cur.threshold} of ${cur.signer_count} people confirmed it by email code.`),
      ] : row.action === "sign" ? [eventStmt(this.env, sid, eid, at, "election.signed", "signers", `A confirmation by email code was recorded (${signed + 1} of ${cur.threshold} needed).`)]
        : [eventStmt(this.env, sid, eid, at, "election.sign_declined", "signers", "A person asked to confirm the result declined, with a written reason.")]),
    ];
    try {
      await commit(this.env, sid, stmts, willBeFinal ? "election.declared" : row.action === "sign" ? "election.signed" : "election.sign_declined", { pid, role: "signer" },
        { election: eid, request: row.requestId, seq: row.seq, fingerprint: row.docFingerprint, rowHash: row.hash, ...(willBeFinal ? { count: cur.count_no, signed: cur.threshold } : {}) }, at);
    } catch (e) {
      const m = String((e as Error)?.message ?? e);
      if ((e instanceof HttpError && e.message === EL_SIGN_STALE_WHY) || /the result changed since this request was made/.test(m)) throw new StaleResultError();
      if ((e instanceof HttpError && (e.message === EL_SIGN_STATE_WHY || e.message === EL.signNotCounted)) || /counting is not finished or not agreed/.test(m)) throw new NotCountedError();
      if (e instanceof HttpError && e.code === "conflict") { const now = await this.req(row.requestId); return now?.status === "FINAL" ? { result: "final" } : { result: "conflict" }; }
      throw e;
    }
    const after = await this.req(row.requestId);
    return { result: "appended", status: after!.status };
  }
  async listRows(requestId: string): Promise<SignatureRow[]> {
    return (await this.env.DB.prepare("SELECT * FROM el_sign_rows WHERE request_id = ? AND society_id = ? ORDER BY seq").bind(requestId, this.societyId).all<RowRow>()).results.map(toRow);
  }
}
