// The D1 store of the vendored signoff library (src/vendor/signoff, unchanged) for the signing of MINUTES (MT-7), on the tables of migration 0030.
// It is the store of src/meeting-signing-store.ts pointed at mtg_msign_*: the same five operations, each ONE statement or ONE batch, and the same rule that every signature is written in a batch that first checks the text.
// The text is checked twice: here in the batch (the counter must be the one read when the request was made, and the minutes must still be a draft with the fingerprint that was signed) and by the triggers of the migration.
// Only types are imported from the library here, so the library (which uses node:crypto) is loaded only when a signing request is really made.
import { commit, guardChanged, guardExists, pseudonym } from "./audit";
import type { D1Stmt, Env } from "./db";
import { HttpError } from "./errors";
import type { AppendResult, AttemptClaim, Invitation, SignatureRow, SignoffRequest, SignoffStore } from "./vendor/signoff/types";
import { toInvitation, toRow, type InvRow, type RowRow } from "./meeting-signing-store";

export interface MReqRow { id: string; society_id: string; meeting_id: string; minutes_id: string; title: string; fingerprint: string; threshold: number; signer_count: number; deadline_at: number; text_version: number; status: "OPEN" | "FINAL"; head_hash: string; row_count: number; created_by: string; created_at: number; superseded_at: number | null }

/** The text changed after the request was made (the database or the batch refused the signature). */
export class StaleMinutesError extends Error { constructor() { super("the minutes changed since this request was made"); } }
export const MIN_STALE_WHY = "minutes_changed_since_request";
/** The version of the text of a meeting's minutes (mtg_minutes_versions.v, bumped by triggers on every insert, change and delete of a minutes row). No row means 0. Read it BEFORE reading the minutes. */
export async function minutesVersion(env: Env, meetingId: string): Promise<number> {
  return (await env.DB.prepare("SELECT COALESCE((SELECT v FROM mtg_minutes_versions WHERE meeting_id = ?), 0) AS v").bind(meetingId).first<{ v: number }>())?.v ?? 0;
}
export const minTablesSeen = new WeakSet<object>();
/** Code may be deployed a moment before migration 0030 is applied. Until then nothing about this is read or written; approving minutes and the erasing of a list go on working as before.
 *  A positive answer is remembered for that database; a negative one is asked again every time. */
export async function minTablesExist(env: Env): Promise<boolean> {
  if (minTablesSeen.has(env.DB)) return true;
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('mtg_minutes_rules', 'mtg_minutes_versions', 'mtg_minutes_recipients', 'mtg_msign_requests', 'mtg_msign_invitations', 'mtg_msign_rows', 'mtg_msign_declines')").first<{ n: number }>();
  if ((r?.n ?? 0) === 7) minTablesSeen.add(env.DB);
  return minTablesSeen.has(env.DB);
}

export class MinutesSignStore implements SignoffStore {
  /** `reason` is the reason typed with a decline: it is written in the same batch as the decline row. */
  constructor(private env: Env, private societyId: string, private meetingId: string, private reason: string | null = null) {}
  private async req(id: string): Promise<MReqRow | null> {
    return this.env.DB.prepare("SELECT * FROM mtg_msign_requests WHERE id = ? AND society_id = ?").bind(id, this.societyId).first<MReqRow>();
  }
  async putRequest(): Promise<void> { throw new Error("requests are written by the service, together with their links and the signed-log entry"); }
  async putInvitation(): Promise<void> { throw new Error("links are written by the service, together with their request and the signed-log entry"); }
  async getRequest(id: string): Promise<SignoffRequest | undefined> {
    const r = await this.req(id); if (!r) return undefined;
    const signers = (await this.env.DB.prepare("SELECT person FROM mtg_msign_invitations WHERE request_id = ? ORDER BY seq").bind(id).all<{ person: string }>()).results.map((x) => x.person);
    return { id: r.id, title: r.title, docFingerprint: r.fingerprint, threshold: r.threshold, signers, createdAt: new Date(r.created_at).toISOString(), status: r.status, headHash: r.head_hash, rowCount: r.row_count };
  }
  async getInvitationByTokenHash(h: string): Promise<Invitation | undefined> {
    const r = await this.env.DB.prepare("SELECT * FROM mtg_msign_invitations WHERE token_hash = ? AND society_id = ?").bind(String(h), this.societyId).first<InvRow>();
    return r ? toInvitation(r) : undefined;
  }
  async listInvitations(requestId: string): Promise<Invitation[]> {
    return (await this.env.DB.prepare("SELECT * FROM mtg_msign_invitations WHERE request_id = ? AND society_id = ? ORDER BY seq").bind(requestId, this.societyId).all<InvRow>()).results.map(toInvitation);
  }
  async claimInvitation(tokenHash: string, to: "used" | "declined"): Promise<boolean> {
    const r = await this.env.DB.prepare("UPDATE mtg_msign_invitations SET state = ? WHERE token_hash = ? AND society_id = ? AND state = 'pending'").bind(to, tokenHash, this.societyId).run();
    return (r.meta?.changes ?? 0) === 1;
  }
  /** ONE conditional UPDATE: one attempt is added only while the link is pending and below its limit, and the new count comes back from the same statement. */
  async claimAttempt(tokenHash: string): Promise<AttemptClaim> {
    const r = await this.env.DB.prepare("UPDATE mtg_msign_invitations SET attempts = attempts + 1 WHERE token_hash = ? AND society_id = ? AND state = 'pending' AND attempts < max_attempts RETURNING max_attempts - attempts AS left")
      .bind(tokenHash, this.societyId).all<{ left: number }>();
    return r.results.length === 1 ? { granted: true, attemptsLeft: r.results[0]!.left } : { granted: false };
  }
  async releaseInvitation(tokenHash: string, from: "used" | "declined"): Promise<boolean> {
    try {
      const r = await this.env.DB.prepare("UPDATE mtg_msign_invitations SET state = 'pending' WHERE token_hash = ? AND society_id = ? AND state = ?").bind(tokenHash, this.societyId, from).run();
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
      // the text must be exactly as it was when the request was made, checked in this same batch (the triggers on the row insert say the same, for every other writer)
      guardExists(this.env, MIN_STALE_WHY, "SELECT 1 FROM mtg_msign_requests r WHERE r.id = ? AND r.text_version = COALESCE((SELECT v FROM mtg_minutes_versions WHERE meeting_id = r.meeting_id), 0) AND r.fingerprint = (SELECT fingerprint FROM mtg_minutes WHERE id = r.minutes_id) AND (SELECT status FROM mtg_minutes WHERE id = r.minutes_id) = 'draft'", row.requestId),
      guardExists(this.env, "This request changed at the same moment. Please try once more.", "SELECT 1 FROM mtg_msign_requests WHERE id = ? AND status = 'OPEN' AND superseded_at IS NULL AND head_hash = ? AND row_count = ?", row.requestId, row.prevHash, row.seq),
      db.prepare("INSERT INTO mtg_msign_rows (request_id, society_id, seq, action, person, at, doc_fingerprint, code_proof, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(row.requestId, this.societyId, row.seq, row.action, row.person, row.at, row.docFingerprint, row.codeProof, row.prevHash, row.hash),
      ...(row.action === "decline" ? [db.prepare("INSERT INTO mtg_msign_declines (request_id, seq, society_id, reason) VALUES (?, ?, ?, ?)").bind(row.requestId, row.seq, this.societyId, this.reason ?? "")] : []),
      db.prepare("UPDATE mtg_msign_requests SET head_hash = ?, row_count = row_count + 1, status = CASE WHEN (SELECT COUNT(*) FROM mtg_msign_rows WHERE request_id = ? AND action = 'sign') >= threshold THEN 'FINAL' ELSE 'OPEN' END WHERE id = ? AND head_hash = ? AND row_count = ? AND status = 'OPEN' AND superseded_at IS NULL")
        .bind(row.hash, row.requestId, row.requestId, row.prevHash, row.seq),
      guardChanged(this.env, "This request changed at the same moment. Please try once more."),
    ];
    try {
      await commit(this.env, this.societyId, stmts, row.action === "sign" ? "minutes.signed" : "minutes.sign_declined", { pid, role: "signer" },
        { meeting: this.meetingId, request: row.requestId, seq: row.seq, fingerprint: row.docFingerprint, rowHash: row.hash }, Date.parse(row.at));
    } catch (e) {
      if ((e instanceof HttpError && e.message === MIN_STALE_WHY) || /the minutes changed since this request was made|the minutes are approved/.test(String((e as Error)?.message ?? e))) throw new StaleMinutesError();
      if (e instanceof HttpError && e.code === "conflict") { const now = await this.req(row.requestId); return now?.status === "FINAL" ? { result: "final" } : { result: "conflict" }; }
      throw e;
    }
    const after = await this.req(row.requestId);
    return { result: "appended", status: after!.status };
  }
  async listRows(requestId: string): Promise<SignatureRow[]> {
    return (await this.env.DB.prepare("SELECT * FROM mtg_msign_rows WHERE request_id = ? AND society_id = ? ORDER BY seq").bind(requestId, this.societyId).all<RowRow>()).results.map(toRow);
  }
}
