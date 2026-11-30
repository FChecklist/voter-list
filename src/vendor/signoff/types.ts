// Types for the signoff module. No dependencies.

export type RequestStatus = "OPEN" | "FINAL";
export type InvitationState = "pending" | "used" | "declined" | "locked";
export type RowAction = "sign" | "decline";

export interface SignoffRequest {
  id: string;
  title: string;
  docFingerprint: string; // SHA-256 hex of the document
  threshold: number; // N
  signers: string[]; // M people, normalised e-mail IDs
  createdAt: string; // ISO time
  status: RequestStatus;
  headHash: string; // hash of the newest row (or genesis hash)
  rowCount: number;
}

export interface Invitation {
  requestId: string;
  person: string;
  tokenHash: string; // SHA-256 of the link token (token itself is never stored)
  codeSalt: string; // random salt (hex), one per invitation
  codeHash: string; // scrypt(code, salt) hex; the code itself is never stored
  expiresAt: number; // ms since epoch
  attempts: number; // code attempts claimed so far (counted before the code is checked)
  maxAttempts: number;
  state: InvitationState;
}

export interface SignatureRow {
  requestId: string;
  seq: number; // 0-based position in the chain
  action: RowAction;
  person: string;
  at: string; // ISO time
  docFingerprint: string;
  codeProof: string; // equals the invitation codeHash; proves a code was used, never reveals it
  prevHash: string;
  hash: string;
}

export type AppendResult =
  | { result: "appended"; status: RequestStatus }
  | { result: "conflict" }
  | { result: "final" };

export type AttemptClaim = { granted: true; attemptsLeft: number } | { granted: false };

export interface SignoffStore {
  putRequest(r: SignoffRequest): Promise<void>;
  getRequest(id: string): Promise<SignoffRequest | undefined>;
  putInvitation(i: Invitation): Promise<void>;
  getInvitationByTokenHash(h: string): Promise<Invitation | undefined>;
  listInvitations(requestId: string): Promise<Invitation[]>;
  /** Atomic: moves pending -> to. Returns false if it was not pending (replay). */
  claimInvitation(tokenHash: string, to: "used" | "declined"): Promise<boolean>;
  /**
   * ATOMIC, and called BEFORE the code is checked. In ONE step (in a real database a single
   * conditional update, e.g. `UPDATE ... SET attempts = attempts + 1 WHERE token_hash = ? AND
   * state = 'pending' AND attempts < max_attempts`, granted when exactly one row changed):
   * if the invitation is pending and attempts < maxAttempts, add 1 to attempts and return
   * { granted: true, attemptsLeft: maxAttempts - attempts (after adding) };
   * otherwise change nothing and return { granted: false }.
   * It must never be a read followed by a separate write. There is no separate "locked" write: an invitation that is still pending with attempts >= maxAttempts counts as locked (a guess that is still being checked must be able to finish). A slot is never given back: not after
   * a correct code, not after an error later on. Then parallel callers can never test more
   * codes than maxAttempts.
   */
  claimAttempt(tokenHash: string): Promise<AttemptClaim>;
  /** Atomic: moves used/declined back to pending, only if it is still in state `from`. Used when the row could not be written. */
  releaseInvitation(tokenHash: string, from: "used" | "declined"): Promise<boolean>;
  /**
   * ONE atomic step (decide and write together, e.g. one transaction):
   * - request already FINAL (or its signature count already meets the threshold): append nothing, return "final";
   * - row.prevHash is not the current head or row.seq not the current count: append nothing, return "conflict";
   * - otherwise append, and if this was a "sign" row that makes the signature count reach the threshold,
   *   set the request to FINAL in the same step. Returns "appended" with the resulting status.
   */
  appendRow(row: SignatureRow): Promise<AppendResult>;
  listRows(requestId: string): Promise<SignatureRow[]>;
}

export interface OutgoingMessage {
  to: string;
  subject: string;
  body: string;
  link: string;
  code: string; // shown here once so the caller can send it; the module never stores it
}

export type RefusalReason =
  | "invalid-link"
  | "already-used"
  | "locked"
  | "expired"
  | "request-final"
  | "wrong-person"
  | "wrong-code"
  | "stale-document";

export type Outcome =
  | { ok: true; row: SignatureRow; status: RequestStatus }
  | { ok: false; reason: RefusalReason; message: string; attemptsLeft?: number };
