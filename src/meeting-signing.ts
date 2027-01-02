// Signing of the result of a meeting (MT-8, first slice). Named persons confirm the result, each with their own email link and 6-digit code, n of m, or decline with a reason, before a deadline.
// The result is FINAL only when the signatures reach the threshold. Each signature is on the fingerprint of the result as it is now; a changed result makes the earlier signatures stale and signing starts again.
// The signing rules are the vendored signoff library (src/vendor/signoff, unchanged); the store is src/meeting-signing-store.ts; the database refuses every change to the result once it is FINAL (migration 0027).
// WORDS: this is an email code confirmation, not a certified electronic signature. "Verify with a local lawyer" whether it counts as a legal signature. Nothing here makes a legal claim.
// The signer's page is public/sign/index.html + public/assets/sign.js, served at /sign/<link>/<meeting>?t=<token>; what it may fetch without a code is `showToSigner` below.
// Not built (open items, docs/MEETINGS.md): sending fresh links to one signer, the code over a second channel, a public status line, reminders, email delivery events, signers chosen from the meeting's roles.
import { offsetAt, tzOf, usWhen, type Tz } from "./tz";
import { HttpError, rateLimit, sendMail } from "./auth";
import { commit, guardMissing, pseudonym, staffActor } from "./audit";
import type { Env } from "./db";
import type { PollResult } from "./polls";
import { localToMs } from "./lists";
import { MSG } from "./meeting-messages";
import { guardExists } from "./audit";
import { fingerprintOf, meetingOf, needMeet, notErased, words, whole, type MeetingRow } from "./meeting-core";
import { secretVoteOf } from "./meeting-secret-vote";
import { Collector, D1SignStore, OpenMotionError, StaleResultError, resultVersion, signTablesExist, type InvRow, type ReqRow } from "./meeting-signing-store";
import { need, type SocietyRow, type StaffCtx } from "./store";
import { cleanEmail } from "./text";
import type { Outcome, RefusalReason } from "./vendor/signoff/types";

type Input = Record<string, unknown>;
export const asInput = (v: unknown): Input => (v && typeof v === "object" && !Array.isArray(v) ? (v as Input) : {});
/** The library uses node:crypto, so it is loaded only when signing is really used (the rest of the product never loads it). */
export const lib = () => import("./vendor/signoff/signoff");
export const libHash = () => import("./vendor/signoff/hash");
export const MAX_SIGNERS = 10;
/** The two public signing answers carry a link token, a 6-digit code, an email address and at most a 300-character reason: nothing bigger is read (refused before it is parsed). */
export const SIGN_BODY_MAX = 4096;
export const MIN_TTL = 3_600_000, MAX_TTL = 30 * 86_400_000;
const HOUR = 3_600_000;

/** The result of a meeting as it is now: the meeting and every motion with its counted result, without a name, an email address or the time of the day it is read. The fingerprint is on exactly this. */
export async function resultOf(env: Env, m0: MeetingRow) {
  const db = env.DB;
  // the version first, then the rows it stands for: a change in between only makes the version older than the rows, which the database refuses later (never the other way round)
  const version = await resultVersion(env, m0.id);
  const m = (await db.prepare("SELECT * FROM mtg_meetings WHERE id = ?").bind(m0.id).first<MeetingRow>()) ?? m0;
  const xs = (await db.prepare("SELECT * FROM mtg_motions WHERE meeting_id = ? ORDER BY number").bind(m.id).all<Record<string, unknown>>()).results;
  const rs = new Map((await db.prepare("SELECT * FROM mtg_results WHERE meeting_id = ?").bind(m.id).all<Record<string, unknown>>()).results.map((r) => [r.motion_id as string, r]));
  const numberOf = new Map(xs.map((x) => [x.id as string, x.number as number]));
  const n = (v: unknown) => (v === undefined ? null : v);
  // the stored result of the meeting's secret vote, if it has been published (never added up here: this has no clock). A meeting without one keeps the same fingerprint as before.
  const stored = await db.prepare("SELECT results_json FROM pl_polls WHERE society_id = ? AND kind = 'meeting' AND ref_id = ? AND source_version = ? AND state = 'open' AND results_json IS NOT NULL").bind(m.society_id, m.id, m.notice_version).first<{ results_json: string }>();
  const vote = stored ? (JSON.parse(stored.results_json) as PollResult) : null;
  const doc = {
    kind: "meeting-result", version: 1,
    meeting: { id: m.id, number: m.number, title: m.title, type: m.meeting_type, startsAt: m.starts_at },
    ...(vote ? { secretVote: vote } : {}),
    decisions: xs.map((x) => {
      const r = rs.get(x.id as string);
      return {
        n: x.number, text: x.text, majority: x.majority, status: x.status, withdrawnReason: x.withdrawn_reason, amends: x.amends_motion_id ? numberOf.get(x.amends_motion_id as string) ?? null : null,
        result: r ? { method: r.method, for: r.for_count, against: r.against_count, abstain: r.abstain_count, outcome: r.outcome, basis: n(r.basis) ?? "typed", forWeight: n(r.for_weight_milli), againstWeight: n(r.against_weight_milli), abstainWeight: n(r.abstain_weight_milli), quorum: { eligible: r.quorum_eligible, required: r.quorum_required, present: r.quorum_present }, withoutQuorum: n(r.without_quorum) ?? 0 } : null,
      };
    }),
  };
  return { doc, version, decided: xs.filter((x) => rs.has(x.id as string)).length + (vote?.questions.length ?? 0), fingerprint: await fingerprintOf(doc) };
}

/** A motion that is moved and has no result yet. While one is open the result cannot be asked for signing and cannot become final (it could then never be decided: a final result cannot change). */
const openMotions = async (env: Env, meetingId: string) => ((await env.DB.prepare("SELECT COUNT(*) AS n FROM mtg_motions WHERE meeting_id = ? AND status = 'moved'").bind(meetingId).first<{ n: number }>())?.n ?? 0);
const liveOf = (env: Env, meetingId: string) => env.DB.prepare("SELECT * FROM mtg_sign_requests WHERE meeting_id = ? AND superseded_at IS NULL").bind(meetingId).first<ReqRow>();

/** What the Organizer and the report show about signing. No email address and no code, ever: the people are "Signer 1", "Signer 2" in the order they were written. Null when signing was never asked or the tables are not there yet. */
export async function signingStatus(env: Env, m: MeetingRow, tz: Tz, now: number) {
  if (!(await signTablesExist(env))) return null;
  const live = await liveOf(env, m.id);
  const earlier = (await env.DB.prepare("SELECT COUNT(*) AS n FROM mtg_sign_requests WHERE meeting_id = ? AND superseded_at IS NOT NULL").bind(m.id).first<{ n: number }>())?.n ?? 0;
  if (!live) return earlier ? { asked: false, state: "none", stateText: "Signing was asked before and replaced; it has not been asked again.", earlierRequests: earlier, words: MSG.signConfirmWords } : null;
  const invs = (await env.DB.prepare("SELECT seq, person, state, attempts, max_attempts, expires_at FROM mtg_sign_invitations WHERE request_id = ? ORDER BY seq").bind(live.id).all<Pick<InvRow, "seq" | "person" | "state" | "attempts" | "max_attempts" | "expires_at">>()).results;
  const rows = (await env.DB.prepare("SELECT r.seq, r.action, r.person, r.at, d.reason FROM mtg_sign_rows r LEFT JOIN mtg_sign_declines d ON d.request_id = r.request_id AND d.seq = r.seq WHERE r.request_id = ? ORDER BY r.seq").bind(live.id).all<{ seq: number; action: "sign" | "decline"; person: string; at: string; reason: string | null }>()).results;
  const byPerson = new Map(rows.map((r) => [r.person, r]));
  const now1 = await resultOf(env, m);
  const current = now1.fingerprint;
  const mismatch = live.status === "FINAL" && live.fingerprint !== current; // a request marked FINAL for a result that is not the one in front of us is never shown as final
  const stale = live.status === "OPEN" && (live.fingerprint !== current || live.result_version !== now1.version);
  const signedN = rows.filter((r) => r.action === "sign").length;
  const declinedN = rows.filter((r) => r.action === "decline").length;
  const pending = invs.filter((v) => v.state === "pending" && !byPerson.has(v.person));
  const lockedN = pending.filter((v) => v.attempts >= v.max_attempts).length;
  const pastDeadline = now >= live.deadline_at;
  const waitingN = pending.filter((v) => v.attempts < v.max_attempts && !pastDeadline).length;
  const canReach = live.status === "FINAL" || signedN + waitingN >= live.threshold;
  const lib1 = await lib();
  const store = new D1SignStore(env, live.society_id, m.id);
  const verification = await lib1.verifyRequest(store, live.id);
  const state = mismatch ? "mismatch" : live.status === "FINAL" ? "final" : stale ? "stale" : pastDeadline ? "expired" : !canReach ? "cannot_reach" : "open";
  const stateText = {
    mismatch: "Marked final, but the result is not the one that was signed. Do not rely on it; please tell the Organizer's support.",
    final: "Signed and final: the signatures reached the number needed.",
    stale: "The result changed after the request was made, so the earlier signatures no longer count. Ask the signers again.",
    expired: "The deadline has passed before enough signatures. Ask the signers again.",
    cannot_reach: "Not enough people are left to reach the number needed. Ask the signers again.",
    open: "Waiting for signatures.",
  }[state];
  return {
    asked: true, requestId: live.id, state, stateText, final: live.status === "FINAL" && !mismatch, mismatch, stale, threshold: live.threshold, askedCount: live.signer_count,
    counts: { signed: signedN, declined: declinedN, waiting: waitingN, paused: lockedN },
    signersCounted: stale ? 0 : signedN, // a signature on an older result never counts
    deadline: new Date(live.deadline_at + offsetAt(tz, live.deadline_at) * 60_000).toISOString().slice(0, 16), deadlineText: usWhen(live.deadline_at, tz), deadlineAt: live.deadline_at,
    fingerprint: live.fingerprint, currentFingerprint: current,
    signers: invs.map((v) => {
      const r = byPerson.get(v.person);
      const st = r ? (r.action === "sign" ? "signed" : "declined") : v.attempts >= v.max_attempts ? "paused" : pastDeadline ? "expired" : "waiting";
      return { n: v.seq, label: `Signer ${v.seq}`, state: st, ...(r ? { at: r.at } : {}), ...(r?.action === "decline" ? { reason: r.reason ?? "" } : {}) };
    }),
    rows: live.row_count, head: live.head_hash, earlierRequests: earlier, verification: { ok: verification.ok, problems: verification.problems }, words: MSG.signConfirmWords,
  };
}

/** The `signing` part of the meeting page and the report: present only when signing was asked, so every older meeting keeps exactly the shape it had. */
export async function signingPart(ctx: Pick<StaffCtx, "env" | "society" | "now">, m: MeetingRow): Promise<{ signing?: NonNullable<Awaited<ReturnType<typeof signingStatus>>> }> {
  const s = await signingStatus(ctx.env, m, tzOf(ctx.society), ctx.now);
  return s ? { signing: s } : {};
}

const composeMail = (society: SocietyRow, m: MeetingRow, threshold: number, count: number, link: string, code: string, deadline: number) => ({
  subject: `Please confirm the result of the meeting: ${m.title}`.slice(0, 150),
  body: [
    "Hello,", "",
    `The Organizer of ${society.name} asks for a confirmation of the result of meeting number ${m.number}, "${m.title}".`,
    `${threshold} of ${count} people are asked to sign. The Organizer can show the result before signing.`, "",
    `Personal link: ${link}`, `Six-digit code: ${code}`, "",
    `Open the link, type the code and the email address this message came to, and choose to sign or to decline with a reason. The link works once, until ${usWhen(deadline, tzOf(society))}.`,
    "Please do not forward this message: the link and the code are only for the person it was sent to. If it was not expected, it can be ignored.", "",
    MSG.signConfirmWords,
  ].join("\n"),
});

/** The Organizer asks named people to sign the result as it is now, and sets how many signatures are needed and the deadline. Fresh links replace an earlier request that nobody has answered, or that is out of date. */
export async function askSigners(ctx: StaffCtx, meetingId: string, raw: unknown, origin: string) {
  needMeet(ctx, "meetSetup"); notErased(ctx.society);
  if (!(await signTablesExist(ctx.env))) throw new HttpError(409, MSG.signNotReady, "not_ready");
  const o = asInput(raw);
  const m = await meetingOf(ctx.env, ctx.society.id, meetingId);
  if (!["open", "adjourned", "closed"].includes(m.status)) throw new HttpError(409, MSG.signNeedsMeeting, "sign_not_ready");
  if (!Array.isArray(o.signers) || o.signers.length < 1 || o.signers.length > MAX_SIGNERS) throw new HttpError(400, MSG.signBadSigners, "bad_signers");
  const signers: string[] = [];
  for (const s of o.signers) {
    const e = cleanEmail(String(s && typeof s === "object" ? (s as Input).email ?? "" : s ?? ""));
    if (!e.ok || signers.includes(e.value)) throw new HttpError(400, MSG.signBadSigners, "bad_signers");
    signers.push(e.value);
  }
  const threshold = whole(o.threshold, 1, signers.length, MSG.signBadThreshold);
  const dl = typeof o.deadline === "string" ? localToMs(o.deadline, tzOf(ctx.society)) : null;
  if (dl === null || dl < ctx.now + MIN_TTL || dl > ctx.now + MAX_TTL) throw new HttpError(400, MSG.signBadDeadline, "bad_deadline");
  if (await openMotions(ctx.env, m.id)) throw new HttpError(409, MSG.signMotionOpen, "motion_open");
  if ((await secretVoteOf(ctx.env, m, ctx.now)).running) throw new HttpError(409, MSG.signVoteRunning, "vote_open"); // also adds the ballots up, once, when voting has ended
  const result = await resultOf(ctx.env, m);
  if (result.decided < 1) throw new HttpError(409, MSG.signNothing, "nothing_to_sign");
  const live = await liveOf(ctx.env, m.id);
  if (live?.status === "FINAL") throw new HttpError(409, MSG.signFinal, "sign_final");
  if (live) { // an earlier request is replaced only when nobody has answered it, or its result changed, or it can no longer succeed
    const st = (await signingStatus(ctx.env, m, tzOf(ctx.society), ctx.now)) as { rows?: number; stale?: boolean; state?: string } | null;
    const free = !st || st.rows === 0 || st.stale || st.state === "expired" || st.state === "cannot_reach";
    if (!free) throw new HttpError(409, MSG.signAlreadyAsked, "already_asked");
  }
  await rateLimit(ctx.env, `sign-ask:${ctx.society.id}`, 6, HOUR, ctx.now); // the free email allowance is small: a burst of asks cannot use it up
  const pid = await pseudonym(ctx.env, ctx.email);
  const col = new Collector();
  const base = `${origin}/sign/${ctx.society.verify_slug}/${m.id}`;
  const { messages } = await (await lib()).createRequest({
    store: col as never, title: `Result of meeting ${m.number}: ${m.title}`.slice(0, 200), docFingerprint: result.fingerprint, signers, threshold, baseUrl: base, now: ctx.now, ttlMs: dl - ctx.now,
  });
  const rq = col.request!;
  const db = ctx.env.DB;
  const stmts = [
    guardExists(ctx.env, MSG.signStale, "SELECT 1 WHERE COALESCE((SELECT v FROM mtg_result_versions WHERE meeting_id = ?), 0) = ?", m.id, result.version), // the result must not have changed while the links were made
    guardMissing(ctx.env, MSG.signMotionOpen, "SELECT 1 FROM mtg_motions WHERE meeting_id = ? AND status = 'moved'", m.id), // and no motion may have been moved in between (the database says the same, migration 0028)
    ...(live ? [db.prepare("UPDATE mtg_sign_requests SET superseded_at = ? WHERE id = ? AND status = 'OPEN' AND superseded_at IS NULL").bind(ctx.now, live.id)] : []),
    db.prepare("INSERT INTO mtg_sign_requests (id, society_id, meeting_id, title, fingerprint, result_version, threshold, signer_count, deadline_at, status, head_hash, row_count, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, 0, ?, ?)")
      .bind(rq.id, ctx.society.id, m.id, rq.title, rq.docFingerprint, result.version, rq.threshold, signers.length, dl, rq.headHash, pid, ctx.now),
    ...col.invitations.map((v, i) => db.prepare("INSERT INTO mtg_sign_invitations (token_hash, request_id, society_id, seq, person, code_salt, code_hash, expires_at, attempts, max_attempts, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'pending')")
      .bind(v.tokenHash, rq.id, ctx.society.id, i + 1, v.person, v.codeSalt, v.codeHash, v.expiresAt, v.maxAttempts)),
  ];
  try {
    await commit(ctx.env, ctx.society.id, stmts, "meeting.sign_asked", await staffActor(ctx.env, ctx.email, ctx.role),
      { meeting: m.id, request: rq.id, fingerprint: rq.docFingerprint, threshold: rq.threshold, asked: signers.length, deadlineAt: dl, replaced: live ? live.id : null }, ctx.now);
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(409, MSG.signAlreadyAsked, "already_asked"); // another request for the same meeting won at the same moment (one live request for each meeting)
  }
  let notSent = 0;
  for (const msg of messages) {
    const mail = composeMail(ctx.society, m, rq.threshold, signers.length, msg.link, msg.code, dl);
    try { await sendMail(ctx.env, msg.to, mail.subject, mail.body, "sign-invite", ctx.now); } catch { notSent++; }
  }
  const status = await signingStatus(ctx.env, m, tzOf(ctx.society), ctx.now);
  return { signing: status, mailed: signers.length - notSent, notMailed: notSent, ...(notSent ? { notice: MSG.signMailTrouble } : {}), replacedEarlier: !!live };
}

export async function showSigning(ctx: StaffCtx, meetingId: string) {
  need(ctx, "view"); notErased(ctx.society);
  const m = await meetingOf(ctx.env, ctx.society.id, meetingId);
  return { signing: await signingStatus(ctx.env, m, tzOf(ctx.society), ctx.now) };
}

export const REFUSAL: Record<RefusalReason, { status: number; code: string; text: string }> = {
  "invalid-link": { status: 404, code: "sign_invalid_link", text: MSG.signInvalidLink },
  "already-used": { status: 409, code: "sign_already_used", text: MSG.signAlreadyUsed },
  locked: { status: 429, code: "sign_locked", text: MSG.signLocked },
  expired: { status: 410, code: "sign_expired", text: MSG.signExpired },
  "request-final": { status: 409, code: "sign_request_final", text: MSG.signRequestFinal },
  "wrong-person": { status: 403, code: "sign_wrong_person", text: MSG.signWrongPerson },
  "wrong-code": { status: 403, code: "sign_wrong_code", text: MSG.signWrongCode },
  "stale-document": { status: 409, code: "sign_stale", text: MSG.signStale },
};
export const NO_STORE = { "cache-control": "no-store" };

/** A signer answers with the link token, the 6-digit code and the email address the link was made for. No sign-in: the link and the code are the proof. Wrong tries are limited per link (5, counted before the code is looked at) and per address. */
export async function answer(env: Env, society: SocietyRow, meetingId: string, action: "sign" | "decline", raw: unknown, ip: string, now: number): Promise<{ body: Record<string, unknown>; status: number; headers: Record<string, string> }> {
  notErased(society);
  const m = await meetingOf(env, society.id, meetingId); // a meeting of another list is not found
  if (!(await signTablesExist(env))) throw new HttpError(409, MSG.signNotReady, "not_ready");
  await rateLimit(env, `sign-ip:${ip}`, 30, HOUR, now); // as for sign-in codes: an address has a small number of tries an hour
  await rateLimit(env, `sign-meeting:${m.id}`, 300, HOUR, now);
  const o = asInput(raw);
  const token = typeof o.token === "string" ? o.token.trim() : "", code = typeof o.code === "string" ? o.code : typeof o.code === "number" ? String(o.code).padStart(6, "0") : "";
  const em = cleanEmail(typeof o.email === "string" ? o.email : "");
  if (!token || token.length > 100 || code.length > 20 || !em.ok) throw new HttpError(400, MSG.signBadInput, "bad_input");
  let reason: string | null = null;
  if (action === "decline") {
    if (!String(o.reason ?? "").trim()) throw new HttpError(400, MSG.signNeedReason, "reason_needed");
    reason = words(o.reason, "the reason", 3, 300);
  }
  const store = new D1SignStore(env, society.id, m.id, reason);
  const { sha256 } = await libHash();
  const inv = await store.getInvitationByTokenHash(sha256(token));
  const rq = inv ? await env.DB.prepare("SELECT meeting_id, superseded_at FROM mtg_sign_requests WHERE id = ? AND society_id = ?").bind(inv.requestId, society.id).first<{ meeting_id: string; superseded_at: number | null }>() : null;
  const refuse = (k: RefusalReason, extra: Record<string, unknown> = {}) => ({ body: { error: REFUSAL[k].text, code: REFUSAL[k].code, ...extra }, status: REFUSAL[k].status, headers: NO_STORE });
  if (!inv || !rq || rq.meeting_id !== m.id) return refuse("invalid-link"); // a link of another meeting or list is the same as no link
  if (rq.superseded_at !== null) return { body: { error: MSG.signReplaced, code: "sign_replaced" }, status: 409, headers: NO_STORE };
  const nowRes = await resultOf(env, m);
  const reqNow = await env.DB.prepare("SELECT result_version FROM mtg_sign_requests WHERE id = ?").bind(inv.requestId).first<{ result_version: number }>();
  // a result that changed in any way since the request was made counts as stale, even if it changed back (the version moved); the library compares this with the request's fingerprint after the code is checked
  const current = reqNow && reqNow.result_version === nowRes.version ? nowRes.fingerprint : "changed-since-request";
  const sdk = await lib();
  let out: Outcome;
  try {
    out = action === "sign"
      ? await sdk.sign({ store, token, code, person: em.value, currentFingerprint: current, now })
      : await sdk.decline({ store, token, code, person: em.value, now });
  } catch (e) {
    if (e instanceof StaleResultError) return refuse("stale-document"); // the database refused the signature: the result changed while this was being checked
    if (e instanceof OpenMotionError) return { body: { error: MSG.signMotionOpenLater, code: "sign_motion_open" }, status: 409, headers: NO_STORE }; // a motion is still open: never made final
    throw e;
  }
  if (!out.ok) return refuse(out.reason, out.attemptsLeft !== undefined ? { attemptsLeft: out.attemptsLeft } : {});
  const final = out.status === "FINAL";
  return { body: { ok: true, action, status: out.status, final, text: action === "decline" ? MSG.signDeclined : final ? MSG.signSignedFinal : MSG.signSigned, words: MSG.signConfirmWords }, status: 200, headers: NO_STORE };
}

/** What a signer's page may fetch with the link token alone (no code, no email address). THE CHOICE (docs/MEETINGS.md): the token alone shows the result to be signed, and only while the link can still be used.
 *  Why that is safe enough: the token is 128 random bits, kept only as a hash, sent only to the one person, and the code to sign is in the same message, so whoever holds the message can already sign; showing the result adds
 *  nothing the message does not already give. The result has no email address, no name and no code in it. A link that was used, replaced, paused, expired, or whose result changed shows only a sentence and never the result.
 *  It never changes anything, never counts as a try at the code, answers the same for a link of another list or meeting as for no link, is limited per address, and is never cached. */
export async function showToSigner(env: Env, society: SocietyRow, meetingId: string, raw: unknown, ip: string, now: number): Promise<{ body: Record<string, unknown>; status: number; headers: Record<string, string> }> {
  notErased(society);
  const m = await meetingOf(env, society.id, meetingId);
  if (!(await signTablesExist(env))) throw new HttpError(409, MSG.signNotReady, "not_ready");
  await rateLimit(env, `sign-view:${ip}`, 60, HOUR, now);
  await rateLimit(env, `sign-view-meeting:${m.id}`, 600, HOUR, now);
  const o = asInput(raw);
  const token = typeof o.token === "string" ? o.token.trim() : "";
  if (!token || token.length > 100) throw new HttpError(400, MSG.signBadInput, "bad_input");
  const store = new D1SignStore(env, society.id, m.id);
  const inv = await store.getInvitationByTokenHash((await libHash()).sha256(token));
  const rq = inv ? await env.DB.prepare("SELECT * FROM mtg_sign_requests WHERE id = ? AND society_id = ?").bind(inv.requestId, society.id).first<ReqRow>() : null;
  if (!inv || !rq || rq.meeting_id !== m.id) return { body: { error: MSG.signInvalidLink, code: "sign_invalid_link" }, status: 404, headers: NO_STORE };
  const only = (state: string, text: string) => ({ body: { state, text, words: MSG.signConfirmWords }, status: 200, headers: NO_STORE });
  if (inv.state === "used" || inv.state === "declined") return only("used", MSG.signViewUsed);
  if (rq.status === "FINAL") return only("final", MSG.signViewFinal);
  if (rq.superseded_at !== null) return only("replaced", MSG.signViewReplaced);
  if (inv.state === "locked" || inv.attempts >= inv.maxAttempts) return only("locked", MSG.signViewLocked);
  if (now >= inv.expiresAt || now >= rq.deadline_at) return only("expired", MSG.signViewExpired);
  const cur = await resultOf(env, m);
  if (cur.version !== rq.result_version || cur.fingerprint !== rq.fingerprint) return only("stale", MSG.signViewStale);
  if (await openMotions(env, m.id)) return only("motion_open", MSG.signMotionOpenLater);
  const { id: _id, ...meeting } = cur.doc.meeting; // the meeting's own id is the address of the page; everything else is exactly what the fingerprint covers
  const at = (ms: number) => new Date(ms + offsetAt(tzOf(society), ms) * 60_000).toISOString().slice(0, 16);
  return {
    body: { state: "open", text: MSG.signViewOpen, words: MSG.signConfirmWords, result: { kind: cur.doc.kind, version: cur.doc.version, meeting: { ...meeting, startsAtLocal: at(meeting.startsAt as number) }, decisions: cur.doc.decisions, ...(cur.doc.secretVote ? { secretVote: cur.doc.secretVote } : {}) }, fingerprint: cur.fingerprint, deadline: at(rq.deadline_at), deadlineText: usWhen(rq.deadline_at, tzOf(society)), startsAtText: usWhen(meeting.startsAt as number, tzOf(society)) },
    status: 200, headers: NO_STORE,
  };
}
