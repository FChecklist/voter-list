import { buildRow, genesisHash, verifyChain, type ChainCheck } from "./chain";
import {
  hashCode, randomCode, randomId, randomSalt, randomToken, safeEqualHex, sha256,
} from "./hash";
import type {
  OutgoingMessage, Outcome, RefusalReason, RowAction, SignoffRequest, SignoffStore,
} from "./types";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const DEFAULT_TTL_MS = 3 * 24 * 60 * 60 * 1000; // 3 days
export const DEFAULT_MAX_ATTEMPTS = 5;

export const normalizeEmail = (e: string): string => e.trim().toLowerCase();

// Gentle, plain wording for every refusal.
const WORDS: Record<RefusalReason, string> = {
  "invalid-link": "We could not find this link. Please check that you opened the whole link from your message.",
  "already-used": "This link has already been used, so it cannot be used again. Nothing more is needed from you.",
  locked: "Too many codes were tried, so this link is paused. Please ask the organizer to send you a new one.",
  expired: "This link has run out of time. Please ask the organizer to send you a new one.",
  "request-final": "This sign-off already has enough signatures and is closed. Thank you.",
  "wrong-person": "This link was made for someone else, so we cannot use it for this e-mail address.",
  "wrong-code": "That code does not look right. Please try again.",
  "stale-document": "The document has changed since this request was made. Please ask the organizer for a fresh request so you sign what you have seen.",
};
const refuse = (reason: RefusalReason, extra: { attemptsLeft?: number } = {}): Outcome => ({
  ok: false, reason, message: WORDS[reason], ...extra,
});

export interface CreateInput {
  store: SignoffStore;
  title: string;
  docFingerprint: string;
  signers: string[];
  threshold: number;
  baseUrl: string; // e.g. https://example.org/sign  (token is added as ?t=...)
  organizer?: string;
  now: number;
  ttlMs?: number;
  maxAttempts?: number;
}

/** Creates a request and returns the messages to send. Sending is the caller's job. */
export async function createRequest(
  input: CreateInput,
): Promise<{ request: SignoffRequest; messages: OutgoingMessage[] }> {
  if (!Number.isFinite(input.now)) throw new Error("now must be a finite number (ms since epoch)");
  if (input.ttlMs !== undefined && !(Number.isFinite(input.ttlMs) && input.ttlMs > 0))
    throw new Error("ttlMs must be a finite number above zero");
  const signers = input.signers.map(normalizeEmail);
  for (const s of signers) if (!EMAIL.test(s)) throw new Error(`not an e-mail address: ${s}`);
  if (new Set(signers).size !== signers.length) throw new Error("the same person is listed twice");
  if (!Number.isInteger(input.threshold) || input.threshold < 1 || input.threshold > signers.length)
    throw new Error("threshold must be a whole number from 1 to the number of signers");
  if (!/^[0-9a-f]{64}$/.test(input.docFingerprint)) throw new Error("docFingerprint must be a SHA-256 hex string");

  const id = randomId();
  const expiresAt = input.now + (input.ttlMs ?? DEFAULT_TTL_MS);
  const request: SignoffRequest = {
    id, title: input.title, docFingerprint: input.docFingerprint,
    threshold: input.threshold, signers,
    createdAt: new Date(input.now).toISOString(), status: "OPEN",
    headHash: genesisHash(id), rowCount: 0,
  };
  await input.store.putRequest(request);

  const messages: OutgoingMessage[] = [];
  for (const person of signers) {
    const token = randomToken();
    const code = randomCode();
    const salt = randomSalt(); // one salt per invitation
    await input.store.putInvitation({
      requestId: id, person, tokenHash: sha256(token), codeSalt: salt,
      codeHash: await hashCode(salt, code), expiresAt, attempts: 0,
      maxAttempts: input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS, state: "pending",
    });
    const link = `${input.baseUrl}${input.baseUrl.includes("?") ? "&" : "?"}t=${token}`;
    messages.push(composeMessage(person, request, link, code, expiresAt, input.organizer));
  }
  return { request, messages };
}

function composeMessage(
  to: string, r: SignoffRequest, link: string, code: string, expiresAt: number, organizer?: string,
): OutgoingMessage {
  const who = organizer ? organizer : "The organizer";
  const body = [
    "Hello,",
    "",
    `${who} would like you to read and sign off "${r.title}".`,
    `${r.threshold} of ${r.signers.length} people are asked to sign.`,
    "",
    `Your personal link: ${link}`,
    `Your 6-digit code: ${code}`,
    "",
    `You can sign, or decline if you prefer. The link works once and until ${new Date(expiresAt).toISOString().slice(0, 10)}.`,
    "If you were not expecting this, you can simply ignore the message. Please do not forward it, because the link is only for you.",
    "",
    "This is a simple record that you agreed to this document. We make no claim that it is legally valid; if that matters, please check with a local lawyer.",
  ].join("\n");
  return { to, subject: `Please sign off: ${r.title}`, body, link, code };
}

export interface RespondInput {
  store: SignoffStore;
  token: string;
  code: string;
  person: string; // e-mail the signer says they are
  currentFingerprint: string; // fingerprint of the document as it is now
  now: number;
}

export const sign = (i: RespondInput) => respond(i, "sign");
/** Declining needs the same link and code; it is recorded in the chain. */
export const decline = (i: Omit<RespondInput, "currentFingerprint">) =>
  respond({ ...i, currentFingerprint: "" }, "decline");

async function respond(i: RespondInput, action: RowAction): Promise<Outcome> {
  if (!Number.isFinite(i.now)) throw new Error("now must be a finite number (ms since epoch)");
  const { store } = i;
  const tokenHash = sha256(i.token ?? "");
  const inv = await store.getInvitationByTokenHash(tokenHash);
  if (!inv) return refuse("invalid-link");
  if (inv.state === "used" || inv.state === "declined") return refuse("already-used");
  if (inv.state === "locked" || inv.attempts >= inv.maxAttempts) return refuse("locked");
  if (i.now >= inv.expiresAt) return refuse("expired");
  const req = await store.getRequest(inv.requestId);
  if (!req) return refuse("invalid-link");
  if (req.status === "FINAL") return refuse("request-final");
  if (normalizeEmail(i.person ?? "") !== inv.person) return refuse("wrong-person");

  // Claim an attempt slot BEFORE looking at the code. Parallel guesses each need their own slot,
  // so never more than maxAttempts codes are tested. The slot is never handed back (not even if
  // the check below throws), so an attacker cannot get extra guesses by causing errors.
  const slot = await store.claimAttempt(tokenHash);
  if (!slot.granted) return refuse("locked");

  const code = String(i.code ?? "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(code) || !safeEqualHex(await hashCode(inv.codeSalt, code), inv.codeHash)) {
    if (slot.attemptsLeft <= 0) return refuse("locked");
    return refuse("wrong-code", { attemptsLeft: slot.attemptsLeft });
  }

  if (action === "sign" && i.currentFingerprint !== req.docFingerprint) return refuse("stale-document");

  // One use only: whoever flips pending -> used first wins; a replay gets false.
  const claimed = action === "sign" ? "used" : "declined";
  if (!(await store.claimInvitation(tokenHash, claimed))) return refuse("already-used");

  // From here on, if no row gets written the claim is given back, so the signer can try again.
  let committed = false;
  try {
    for (let tries = 0; ; tries++) {
      const head = await store.getRequest(req.id);
      if (!head) throw new Error("request disappeared");
      const row = buildRow(
        {
          requestId: req.id, seq: head.rowCount, action, person: inv.person,
          at: new Date(i.now).toISOString(), docFingerprint: req.docFingerprint, codeProof: inv.codeHash,
        },
        head.headHash,
      );
      // The store decides "already FINAL?" and writes in one atomic step.
      const res = await store.appendRow(row);
      if (res.result === "appended") {
        committed = true;
        return { ok: true, row, status: res.status };
      }
      if (res.result === "final") return refuse("request-final");
      if (tries >= 10) throw new Error("could not append to the chain; please retry");
    }
  } finally {
    if (!committed) await store.releaseInvitation(tokenHash, claimed);
  }
}

export type Verification = ChainCheck;

/** Checks the chain plus how it fits the request and invitations. */
export async function verifyRequest(store: SignoffStore, requestId: string): Promise<Verification> {
  const req = await store.getRequest(requestId);
  if (!req) return { ok: false, problems: ["request not found"] };
  const rows = await store.listRows(requestId);
  const problems = [...verifyChain(requestId, rows, { hash: req.headHash, count: req.rowCount }).problems];
  const invs = new Map((await store.listInvitations(requestId)).map((v) => [v.person, v]));
  const seen = new Set<string>();
  rows.forEach((r, i) => {
    if (r.docFingerprint !== req.docFingerprint) problems.push(`row ${i}: is for a different version of the document`);
    if (!req.signers.includes(r.person)) problems.push(`row ${i}: ${r.person} was not asked to sign`);
    if (seen.has(r.person)) problems.push(`row ${i}: ${r.person} appears twice`);
    seen.add(r.person);
    const inv = invs.get(r.person);
    if (inv && inv.codeHash !== r.codeProof) problems.push(`row ${i}: code proof does not match the invitation`);
  });
  const signed = rows.filter((r) => r.action === "sign").length;
  if (signed >= req.threshold && req.status !== "FINAL") problems.push("enough signatures but not marked FINAL");
  if (req.status === "FINAL" && signed < req.threshold) problems.push("marked FINAL without enough signatures");
  return { ok: problems.length === 0, problems };
}

export interface Report {
  requestId: string;
  title: string;
  status: "OPEN" | "FINAL";
  threshold: number;
  total: number;
  signed: { person: string; at: string }[];
  declined: { person: string; at: string }[];
  waiting: string[];
  locked: string[];
  expired: string[];
  canStillReach: boolean;
  verification: Verification;
  text: string;
}

export async function report(store: SignoffStore, requestId: string, now: number): Promise<Report> {
  const req = await store.getRequest(requestId);
  if (!req) throw new Error("request not found");
  const rows = await store.listRows(requestId);
  const invs = await store.listInvitations(requestId);
  const signed = rows.filter((r) => r.action === "sign").map((r) => ({ person: r.person, at: r.at }));
  const declined = rows.filter((r) => r.action === "decline").map((r) => ({ person: r.person, at: r.at }));
  const pend = invs.filter((v) => v.state === "pending" && v.attempts < v.maxAttempts);
  const locked = invs.filter((v) => v.state === "locked" || (v.state === "pending" && v.attempts >= v.maxAttempts)).map((v) => v.person);
  const expired = pend.filter((v) => now >= v.expiresAt).map((v) => v.person);
  const waiting = pend.filter((v) => now < v.expiresAt).map((v) => v.person);
  const verification = await verifyRequest(store, requestId);
  const canStillReach = req.status === "FINAL" || signed.length + waiting.length >= req.threshold;
  const text = [
    `Sign-off: ${req.title}`,
    `Status: ${req.status} (${signed.length} of ${req.threshold} needed signatures, ${req.signers.length} people asked)`,
    `Signed: ${signed.map((s) => `${s.person} (${s.at})`).join(", ") || "nobody yet"}`,
    `Declined: ${declined.map((s) => s.person).join(", ") || "nobody"}`,
    `Still waiting: ${waiting.join(", ") || "nobody"}`,
    ...(locked.length ? [`Paused after too many wrong codes: ${locked.join(", ")}`] : []),
    ...(expired.length ? [`Link ran out of time: ${expired.join(", ")}`] : []),
    ...(!canStillReach ? ["Not enough people are left to reach the number needed. A new request may help."] : []),
    `Record check: ${verification.ok ? "all rows fit together" : "please look at this: " + verification.problems.join("; ")}`,
    "This is a simple sign-off record, not a statement that it is legally valid.",
  ].join("\n");
  return { requestId, title: req.title, status: req.status, threshold: req.threshold, total: req.signers.length,
    signed, declined, waiting, locked, expired, canStillReach, verification, text };
}
