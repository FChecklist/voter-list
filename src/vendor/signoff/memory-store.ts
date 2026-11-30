import type { AppendResult, AttemptClaim, Invitation, SignatureRow, SignoffRequest, SignoffStore } from "./types";

/** In-memory store, for tests and small tools. Single process only. */
export class MemoryStore implements SignoffStore {
  requests = new Map<string, SignoffRequest>();
  invitations = new Map<string, Invitation>(); // by tokenHash
  rows = new Map<string, SignatureRow[]>();

  async putRequest(r: SignoffRequest) { this.requests.set(r.id, structuredClone(r)); }
  async getRequest(id: string) {
    const r = this.requests.get(id);
    return r && structuredClone(r);
  }
  async putInvitation(i: Invitation) { this.invitations.set(i.tokenHash, structuredClone(i)); }
  async getInvitationByTokenHash(h: string) {
    const i = this.invitations.get(h);
    return i && structuredClone(i);
  }
  async listInvitations(requestId: string) {
    return [...this.invitations.values()].filter((i) => i.requestId === requestId).map((i) => structuredClone(i));
  }
  async claimInvitation(tokenHash: string, to: "used" | "declined") {
    const i = this.invitations.get(tokenHash);
    if (!i || i.state !== "pending") return false;
    i.state = to;
    return true;
  }
  // No await inside: the check and the increment are one step.
  async claimAttempt(tokenHash: string): Promise<AttemptClaim> {
    const i = this.invitations.get(tokenHash);
    if (!i || i.state !== "pending" || i.attempts >= i.maxAttempts) return { granted: false };
    i.attempts += 1;
    return { granted: true, attemptsLeft: i.maxAttempts - i.attempts };
  }
  async releaseInvitation(tokenHash: string, from: "used" | "declined") {
    const i = this.invitations.get(tokenHash);
    if (!i || i.state !== from) return false;
    i.state = "pending";
    return true;
  }
  // No await inside: deciding and writing happen in one step, so parallel callers cannot interleave.
  async appendRow(row: SignatureRow): Promise<AppendResult> {
    const req = this.requests.get(row.requestId);
    if (!req) return { result: "conflict" };
    const list = this.rows.get(row.requestId) ?? [];
    const signed = list.filter((r) => r.action === "sign").length;
    if (req.status === "FINAL" || signed >= req.threshold) {
      req.status = "FINAL";
      return { result: "final" };
    }
    if (row.prevHash !== req.headHash || row.seq !== req.rowCount) return { result: "conflict" };
    list.push(structuredClone(row));
    this.rows.set(row.requestId, list);
    req.headHash = row.hash;
    req.rowCount += 1;
    if (row.action === "sign" && signed + 1 >= req.threshold) req.status = "FINAL";
    return { result: "appended", status: req.status };
  }
  async listRows(requestId: string) {
    return (this.rows.get(requestId) ?? []).map((r) => structuredClone(r));
  }
}
