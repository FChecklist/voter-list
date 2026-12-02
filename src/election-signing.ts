// Signing of the declared result of an election (EL-7, first slice). The Organizer may set a rule: n of m named people (inspector of elections, counting agents, chair, whoever the Organizer names) must confirm the result.
// With no rule, DECLARE is exactly as it was. With a rule, DECLARE (typed by the inspector of elections, after every existing check) asks the signers; the election is declared FINAL, in the same batch as the last needed signature.
// The signing rules are the vendored signoff library (src/vendor/signoff, unchanged, as for meetings); the store is src/election-signing-store.ts; the database refuses every change to the result once it is FINAL (migration 0029).
// What is signed is the fingerprint of everything declared (the totals, ties and draws, the candidates, the turnout, the count and the lists it stands on), worked out again at every answer.
// SECRECY: the signed document is built from the stored count and the candidates only (what the public result page already shows). It reads no ballot, no register line and no receipt.
// WORDS: this is an email code confirmation, not a certified electronic signature. "Verify with a local lawyer" whether it counts as a legal signature. Nothing here makes a legal claim.
// The signer's page is public/sign/index.html + public/assets/sign.js, served at /sign/<link>/election/<election>?t=<token>.
// Not built (open items, docs/ELECTIONS.md): a rule can be replaced but not removed; fresh links for one signer; the code over a second channel; reminders; a public status line while signing is open; signers chosen from the officials.
import { tzOf, usWhen, type Tz } from "./tz";
import { HttpError, rateLimit, sendMail } from "./auth";
import { commit, guardExists, pseudonym, pubUnit, staffActor } from "./audit";
import type { D1Stmt, Env } from "./db";
import { EL } from "./election-messages";
import { ElSignStore, NotCountedError, StaleResultError, elSignTablesExist, electionVersion } from "./election-signing-store";
import { assertNotCancelled, eventStmt, gate, getElection, nominationsOf, postsOf, type ActorRole, type ElectionRow } from "./elections";
import { viewResults, type PostResult } from "./elections-count";
import { msToLocal } from "./lists";
import { MSG } from "./meeting-messages";
import { fingerprintOf, whole, words } from "./meeting-core";
import { MAX_SIGNERS, NO_STORE, REFUSAL, SIGN_BODY_MAX, asInput, lib, libHash, MIN_TTL } from "./meeting-signing";
import type { InvRow } from "./meeting-signing-store";
import { need, type SocietyRow, type StaffCtx } from "./store";
import { cleanEmail } from "./text";
import type { Outcome, RefusalReason } from "./vendor/signoff/types";

export { SIGN_BODY_MAX };
const HOUR = 3_600_000;
interface RuleRow { election_id: string; society_id: string; threshold: number; signer_count: number; signers_json: string; window_hours: number; set_by: string; set_at: number }
interface ReqRow { id: string; society_id: string; election_id: string; count_no: number; title: string; fingerprint: string; result_version: number; threshold: number; signer_count: number; deadline_at: number; status: "OPEN" | "FINAL"; head_hash: string; row_count: number; created_by: string; created_at: number; superseded_at: number | null }
interface CountRow { count_no: number; kind: string; fingerprint: string; reconciled: number; result_json: string }

export const ruleOf = (env: Env, eid: string) => env.DB.prepare("SELECT * FROM el_sign_rules WHERE election_id = ?").bind(eid).first<RuleRow>();
const liveOf = (env: Env, eid: string) => env.DB.prepare("SELECT * FROM el_sign_requests WHERE election_id = ? AND superseded_at IS NULL").bind(eid).first<ReqRow>();

/** The declared result of an election as it is now: the stored count (totals, ties, turnout), the posts and the accepted candidates, the lists it stands on. No ballot, no register line, no receipt, no name of a voter, no email address. The fingerprint is on exactly this. */
export async function resultOf(env: Env, e0: ElectionRow) {
  const db = env.DB;
  // the version first, then the rows it stands for: a change in between only makes the version older than the rows, which the database refuses later (never the other way round)
  const version = await electionVersion(env, e0.id);
  const e = (await db.prepare("SELECT * FROM el_elections WHERE id = ?").bind(e0.id).first<ElectionRow>()) ?? e0;
  const c = await db.prepare("SELECT count_no, kind, fingerprint, reconciled, result_json FROM el_counts WHERE election_id = ? ORDER BY count_no DESC LIMIT 1").bind(e.id).first<CountRow>();
  if (!c) return null;
  const r = JSON.parse(c.result_json) as { posts: PostResult[]; turnout: unknown };
  const [posts, noms] = await Promise.all([postsOf(env, e.id), nominationsOf(env, e.id)]);
  const nOf = new Map(posts.map((p) => [p.id, p.n]));
  const doc = {
    kind: "election-result", version: 1,
    election: { id: e.id, title: e.title, term: e.term, mode: e.mode, weighting: e.weighting, nota: !!e.nota, tieRule: e.tie_rule, uncontested: e.uncontested, rollFingerprint: e.roll_fingerprint ?? null, rollVoters: e.roll_voters ?? null, candidatesFingerprint: e.candidates_fingerprint ?? null },
    count: { no: c.count_no, kind: c.kind, fingerprint: c.fingerprint, reconciled: !!c.reconciled },
    turnout: r.turnout ?? null,
    posts: posts.map((p) => ({ n: p.n, title: p.title, seats: p.seats, maxVotes: p.max_votes, kind: p.kind })),
    candidates: noms.filter((n) => n.status === "accepted").map((n) => ({ id: n.id, post: nOf.get(n.post_id) ?? null, name: n.name, unit: pubUnit(n.unit) })).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    totals: viewResults(r.posts),
  };
  return { doc, version, countNo: c.count_no, reconciled: !!c.reconciled, fingerprint: await fingerprintOf(doc) };
}

/** Counting finished and agreed: the stage is `counted`, the latest count reconciled, no challenge is open. (Recounts are made in one step here, so there is no half-done recount; a recount after a request changes the version and the request is stale.) */
async function countedOk(env: Env, e: ElectionRow): Promise<boolean> {
  if (e.status !== "counted") return false;
  const open = (await env.DB.prepare("SELECT COUNT(*) AS n FROM el_challenges WHERE election_id = ? AND status = 'open'").bind(e.id).first<{ n: number }>())?.n ?? 0;
  const c = await env.DB.prepare("SELECT reconciled FROM el_counts WHERE election_id = ? ORDER BY count_no DESC LIMIT 1").bind(e.id).first<{ reconciled: number }>();
  return open === 0 && !!c && c.reconciled === 1;
}

// ------------------------------------------------------------------------------------------------------------------ the Organizer's rule
/** The Organizer says how many of which people must confirm the declared result, and how many hours they have once DECLARE has asked. Setting it again replaces it (and an earlier request nobody relies on). */
export async function setSigningRule(ctx: StaffCtx, eid: string, raw: unknown) {
  gate(ctx.env); need(ctx, "elections");
  if (!(await elSignTablesExist(ctx.env))) throw new HttpError(409, EL.signNotReady, "not_ready");
  const e = await getElection(ctx.env, ctx.society.id, eid, ctx.now);
  assertNotCancelled(e);
  if (e.status === "declared") throw new HttpError(409, EL.signRuleLocked, "sign_rule_locked");
  const o = asInput(raw);
  if (!Array.isArray(o.signers) || o.signers.length < 1 || o.signers.length > MAX_SIGNERS) throw new HttpError(400, EL.signRuleBad, "bad_signers");
  const signers: string[] = [];
  for (const s of o.signers) {
    const em = cleanEmail(String(s && typeof s === "object" ? (s as Record<string, unknown>).email ?? "" : s ?? ""));
    if (!em.ok || signers.includes(em.value)) throw new HttpError(400, EL.signRuleBad, "bad_signers");
    signers.push(em.value);
  }
  const threshold = whole(o.threshold, 1, signers.length, EL.signRuleThreshold);
  const hours = whole(o.windowHours, 1, 720, EL.signRuleHours);
  const live = await liveOf(ctx.env, e.id);
  if (live?.status === "FINAL") throw new HttpError(409, EL.signRuleLocked, "sign_rule_locked");
  if (live) { // a live request is replaced only when nobody relies on it: no answer yet, or the result changed, or it can no longer succeed
    const st = await signingStatus(ctx.env, e, tzOf(ctx.society), ctx.now);
    const free = !st || !st.asked || st.rows === 0 || st.stale || st.state === "expired" || st.state === "cannot_reach";
    if (!free) throw new HttpError(409, EL.signRuleLocked, "sign_rule_locked");
  }
  const pid = await pseudonym(ctx.env, ctx.email);
  const db = ctx.env.DB;
  try {
    await commit(ctx.env, ctx.society.id, [
      guardExists(ctx.env, EL.signRuleLocked, "SELECT 1 FROM el_elections WHERE id = ? AND status <> 'declared' AND cancelled_at IS NULL", e.id),
      ...(live ? [db.prepare("UPDATE el_sign_requests SET superseded_at = ? WHERE id = ? AND status = 'OPEN' AND superseded_at IS NULL").bind(ctx.now, live.id)] : []),
      db.prepare("INSERT INTO el_sign_rules (election_id, society_id, threshold, signer_count, signers_json, window_hours, set_by, set_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (election_id) DO UPDATE SET threshold = excluded.threshold, signer_count = excluded.signer_count, signers_json = excluded.signers_json, window_hours = excluded.window_hours, set_by = excluded.set_by, set_at = excluded.set_at")
        .bind(e.id, ctx.society.id, threshold, signers.length, JSON.stringify(signers), hours, pid, ctx.now),
      eventStmt(ctx.env, ctx.society.id, e.id, ctx.now, "election.sign_rule_set", "organizer", `The result will be declared only after ${threshold} of ${signers.length} named people confirm it by email code.`),
    ], "election.sign_rule_set", await staffActor(ctx.env, ctx.email, ctx.role), { election: e.id, threshold, signers: signers.length, windowHours: hours, replaced: live ? live.id : null }, ctx.now);
  } catch (err) {
    if (err instanceof HttpError && err.code === "conflict") {
      // The batch guard says "changed at the same moment". Look again and say what happened: the result was declared (or the election cancelled) between our read and our write. Nothing was written.
      const now2 = await getElection(ctx.env, ctx.society.id, eid, ctx.now); assertNotCancelled(now2);
      if (now2.status === "declared") throw new HttpError(409, EL.signRuleDeclaredNow, "declared");
    }
    if (err instanceof HttpError) throw err;
    if (/guard_failed|signing rule/.test(String((err as Error)?.message ?? err))) throw new HttpError(409, EL.signRuleLocked, "sign_rule_locked");
    throw err;
  }
  return { rule: { threshold, signers: signers.length, windowHours: hours }, text: EL.signRuleDone, words: MSG.signConfirmWords, signing: await signingStatus(ctx.env, e, tzOf(ctx.society), ctx.now) };
}

// ------------------------------------------------------------------------------------------------------------------ what the team and the report show
/** What the team and the report show about signing. No email address and no code, ever: the people are "Signer 1", "Signer 2" in the order the Organizer wrote them. Null when signing is not in use (tables missing, or no rule and no request). */
export async function signingStatus(env: Env, e: ElectionRow, tz: Tz, now: number) {
  if (!(await elSignTablesExist(env))) return null;
  const rule = await ruleOf(env, e.id);
  const live = await liveOf(env, e.id);
  const earlier = (await env.DB.prepare("SELECT COUNT(*) AS n FROM el_sign_requests WHERE election_id = ? AND superseded_at IS NOT NULL").bind(e.id).first<{ n: number }>())?.n ?? 0;
  const ruleView = rule ? { threshold: rule.threshold, signers: rule.signer_count, windowHours: rule.window_hours } : null;
  if (!rule && !live && !earlier) return null;
  if (!live) return { asked: false, rule: ruleView, state: "none", stateText: rule ? EL.signRuleSet : "Signing was asked before and replaced; it has not been asked again.", earlierRequests: earlier, rows: 0, words: MSG.signConfirmWords };
  const invs = (await env.DB.prepare("SELECT seq, person, state, attempts, max_attempts, expires_at FROM el_sign_invitations WHERE request_id = ? ORDER BY seq").bind(live.id).all<Pick<InvRow, "seq" | "person" | "state" | "attempts" | "max_attempts" | "expires_at">>()).results;
  const rows = (await env.DB.prepare("SELECT r.seq, r.action, r.person, r.at, d.reason FROM el_sign_rows r LEFT JOIN el_sign_declines d ON d.request_id = r.request_id AND d.seq = r.seq WHERE r.request_id = ? ORDER BY r.seq").bind(live.id).all<{ seq: number; action: "sign" | "decline"; person: string; at: string; reason: string | null }>()).results;
  const byPerson = new Map(rows.map((r) => [r.person, r]));
  const cur = await resultOf(env, e);
  const current = cur?.fingerprint ?? "";
  const mismatch = live.status === "FINAL" && live.fingerprint !== current;
  const stale = live.status === "OPEN" && (live.fingerprint !== current || live.result_version !== cur?.version);
  const signedN = rows.filter((r) => r.action === "sign").length, declinedN = rows.filter((r) => r.action === "decline").length;
  const pending = invs.filter((v) => v.state === "pending" && !byPerson.has(v.person));
  const lockedN = pending.filter((v) => v.attempts >= v.max_attempts).length;
  const pastDeadline = now >= live.deadline_at;
  const waitingN = pending.filter((v) => v.attempts < v.max_attempts && !pastDeadline).length;
  const canReach = live.status === "FINAL" || signedN + waitingN >= live.threshold;
  const verification = await (await lib()).verifyRequest(new ElSignStore(env, live.society_id, e.id), live.id);
  const state = mismatch ? "mismatch" : live.status === "FINAL" ? "final" : stale ? "stale" : pastDeadline ? "expired" : !canReach ? "cannot_reach" : "open";
  const stateText = {
    mismatch: "Marked final, but the result is not the one that was signed. Do not rely on it; please tell the Organizer's support.",
    final: "Signed and final: the signatures reached the number needed and the result is declared.",
    stale: "The result changed after the request was made, so the earlier signatures no longer count. The inspector of elections must type DECLARE again.",
    expired: "The deadline has passed before enough signatures. The inspector of elections can type DECLARE again.",
    cannot_reach: "Not enough people are left to reach the number needed. The inspector of elections can type DECLARE again.",
    open: EL.signWaiting,
  }[state];
  return {
    asked: true, requestId: live.id, rule: ruleView, state, stateText, final: live.status === "FINAL" && !mismatch, mismatch, stale, threshold: live.threshold, askedCount: live.signer_count,
    counts: { signed: signedN, declined: declinedN, waiting: waitingN, paused: lockedN }, signersCounted: stale ? 0 : signedN,
    deadline: msToLocal(live.deadline_at, tz), deadlineText: usWhen(live.deadline_at, tz), deadlineAt: live.deadline_at, fingerprint: live.fingerprint, currentFingerprint: current, countNo: live.count_no,
    signers: invs.map((v) => {
      const r = byPerson.get(v.person);
      const st = r ? (r.action === "sign" ? "signed" : "declined") : v.attempts >= v.max_attempts ? "paused" : pastDeadline ? "expired" : "waiting";
      return { n: v.seq, label: `Signer ${v.seq}`, state: st, ...(r ? { at: r.at } : {}), ...(r?.action === "decline" ? { reason: r.reason ?? "" } : {}) };
    }),
    rows: live.row_count, head: live.head_hash, earlierRequests: earlier, verification: { ok: verification.ok, problems: verification.problems }, words: MSG.signConfirmWords,
  };
}
export async function showSigning(ctx: StaffCtx, eid: string) {
  gate(ctx.env); need(ctx, "electView");
  const e = await getElection(ctx.env, ctx.society.id, eid, ctx.now);
  return { signing: await signingStatus(ctx.env, e, tzOf(ctx.society), ctx.now) };
}
/** The `signing` part of the staff view and the report: present only when a rule or a request exists, so every older election keeps exactly the shape it had. */
export async function signingPart(env: Env, e: ElectionRow, tz: Tz, now: number): Promise<{ signing?: NonNullable<Awaited<ReturnType<typeof signingStatus>>> }> {
  const s = await signingStatus(env, e, tz, now);
  return s ? { signing: s } : {};
}

// ------------------------------------------------------------------------------------------------------------------ DECLARE with a rule: ask the signers
const composeMail = (society: SocietyRow, e: ElectionRow, threshold: number, count: number, link: string, code: string, deadline: number) => ({
  subject: `Please confirm the result of the election: ${e.title}`.slice(0, 150),
  body: [
    "Hello,", "",
    `The inspector of elections of the election "${e.title}" of ${society.name} asks for a confirmation of the declared result.`,
    `${threshold} of ${count} people are asked to sign. The result is shown on the page before signing.`, "",
    `Personal link: ${link}`, `Six-digit code: ${code}`, "",
    `Open the link, type the code and the email address this message came to, and choose to sign or to decline with a reason. The link works once, until ${usWhen(deadline, tzOf(society))}.`,
    "Please do not forward this message: the link and the code are only for the person it was sent to. If it was not expected, it can be ignored.", "",
    MSG.signConfirmWords,
  ].join("\n"),
});

/** Called by DECLARE (src/elections-count.ts) once every existing check has passed and the election has a signing rule. The inspector of elections typed DECLARE; the signers are asked; the result is declared only when enough of them confirm. */
export async function askForDeclaration(env: Env, now: number, society: SocietyRow, actor: { role: ActorRole; email: string }, e: ElectionRow, origin: string) {
  const rule = await ruleOf(env, e.id);
  if (!rule) throw new HttpError(409, EL.signNotReady, "not_ready");
  const result = await resultOf(env, e);
  if (!result || !(await countedOk(env, e))) throw new HttpError(409, EL.signNotCounted, "not_counted");
  const live = await liveOf(env, e.id);
  if (live?.status === "FINAL") throw new HttpError(409, EL.declared, "declared");
  if (live) {
    const st = (await signingStatus(env, e, tzOf(society), now)) as { rows?: number; stale?: boolean; state?: string } | null;
    const free = !st || st.rows === 0 || st.stale || st.state === "expired" || st.state === "cannot_reach";
    if (!free) throw new HttpError(409, EL.signAlreadyAsked, "already_asked");
  }
  await rateLimit(env, `sign-ask:${society.id}`, 6, HOUR, now); // the free email allowance is small: a burst of asks cannot use it up
  const signers = JSON.parse(rule.signers_json) as string[];
  const dl = now + rule.window_hours * HOUR;
  if (dl < now + MIN_TTL) throw new HttpError(400, EL.signRuleHours, "bad_hours");
  const pid = await pseudonym(env, actor.email);
  const col = new (await import("./meeting-signing-store")).Collector();
  const base = `${origin}/sign/${society.verify_slug}/election/${e.id}`;
  const { messages } = await (await lib()).createRequest({ store: col as never, title: `Result of the election: ${e.title}`.slice(0, 200), docFingerprint: result.fingerprint, signers, threshold: rule.threshold, baseUrl: base, now, ttlMs: dl - now });
  const rq = col.request!;
  const db = env.DB;
  const stmts: D1Stmt[] = [
    guardExists(env, EL.signStale, "SELECT 1 WHERE COALESCE((SELECT v FROM el_sign_versions WHERE election_id = ?), 0) = ?", e.id, result.version), // the result must not have changed while the links were made
    guardExists(env, EL.signNotCounted, "SELECT 1 FROM el_elections e WHERE e.id = ? AND e.status = 'counted' AND e.cancelled_at IS NULL AND NOT EXISTS (SELECT 1 FROM el_challenges c WHERE c.election_id = e.id AND c.status = 'open') AND (SELECT MAX(count_no) FROM el_counts WHERE election_id = e.id) = ?", e.id, result.countNo),
    ...(live ? [db.prepare("UPDATE el_sign_requests SET superseded_at = ? WHERE id = ? AND status = 'OPEN' AND superseded_at IS NULL").bind(now, live.id)] : []),
    db.prepare("INSERT INTO el_sign_requests (id, society_id, election_id, count_no, title, fingerprint, result_version, threshold, signer_count, deadline_at, status, head_hash, row_count, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, 0, ?, ?)")
      .bind(rq.id, society.id, e.id, result.countNo, rq.title, rq.docFingerprint, result.version, rq.threshold, signers.length, dl, rq.headHash, pid, now),
    ...col.invitations.map((v, i) => db.prepare("INSERT INTO el_sign_invitations (token_hash, request_id, society_id, seq, person, code_salt, code_hash, expires_at, attempts, max_attempts, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'pending')")
      .bind(v.tokenHash, rq.id, society.id, i + 1, v.person, v.codeSalt, v.codeHash, v.expiresAt, v.maxAttempts)),
    eventStmt(env, society.id, e.id, now, "election.sign_asked", "inspector of elections", `The inspector of elections asked ${signers.length} people to confirm the result by email code; ${rq.threshold} are needed before it is declared.`),
  ];
  try {
    await commit(env, society.id, stmts, "election.sign_asked", { pid, role: actor.role },
      { election: e.id, request: rq.id, count: result.countNo, fingerprint: rq.docFingerprint, threshold: rq.threshold, asked: signers.length, deadlineAt: dl, replaced: live ? live.id : null }, now);
  } catch (err) {
    if (err instanceof HttpError) throw err;
    if (/counting is not finished/.test(String((err as Error)?.message ?? err))) throw new HttpError(409, EL.signNotCounted, "not_counted");
    throw new HttpError(409, EL.signAlreadyAsked, "already_asked"); // another request for the same election won at the same moment (one live request for each election)
  }
  let notSent = 0;
  for (const msg of messages) {
    const mail = composeMail(society, e, rq.threshold, signers.length, msg.link, msg.code, dl);
    try { await sendMail(env, msg.to, mail.subject, mail.body, "sign-invite", now); } catch { notSent++; }
  }
  const e2 = await getElection(env, society.id, e.id, now);
  return { declared: false, text: EL.signAsked, signing: await signingStatus(env, e2, tzOf(society), now), mailed: signers.length - notSent, notMailed: notSent, ...(notSent ? { notice: EL.signMailTrouble } : {}), replacedEarlier: !!live };
}

// ------------------------------------------------------------------------------------------------------------------ the signers (no sign-in: the link and the code are the proof)
type Reply = { body: Record<string, unknown>; status: number; headers: Record<string, string> };

/** A signer answers with the link token, the 6-digit code and the email address the link was made for. Wrong tries are limited per link (5, counted before the code is looked at) and per address. */
export async function answer(env: Env, society: SocietyRow, eid: string, action: "sign" | "decline", raw: unknown, ip: string, now: number): Promise<Reply> {
  gate(env);
  if (society.erased_at) throw new HttpError(410, EL.erased, "erased");
  const e = await getElection(env, society.id, eid, now); // an election of another list is not found
  assertNotCancelled(e);
  if (!(await elSignTablesExist(env))) throw new HttpError(409, EL.signNotReady, "not_ready");
  await rateLimit(env, `sign-ip:${ip}`, 30, HOUR, now); // the same allowance as the signers of meetings: an address has a small number of tries an hour
  await rateLimit(env, `sign-election:${e.id}`, 300, HOUR, now);
  const o = asInput(raw);
  const token = typeof o.token === "string" ? o.token.trim() : "", code = typeof o.code === "string" ? o.code : typeof o.code === "number" ? String(o.code).padStart(6, "0") : "";
  const em = cleanEmail(typeof o.email === "string" ? o.email : "");
  if (!token || token.length > 100 || code.length > 20 || !em.ok) throw new HttpError(400, MSG.signBadInput, "bad_input");
  let reason: string | null = null;
  if (action === "decline") {
    if (!String(o.reason ?? "").trim()) throw new HttpError(400, MSG.signNeedReason, "reason_needed");
    reason = words(o.reason, "the reason", 3, 300);
  }
  const store = new ElSignStore(env, society.id, e.id, reason);
  const inv = await store.getInvitationByTokenHash((await libHash()).sha256(token));
  const rq = inv ? await env.DB.prepare("SELECT election_id, superseded_at, result_version FROM el_sign_requests WHERE id = ? AND society_id = ?").bind(inv.requestId, society.id).first<{ election_id: string; superseded_at: number | null; result_version: number }>() : null;
  const refuse = (k: RefusalReason, extra: Record<string, unknown> = {}): Reply => ({ body: { error: REFUSAL[k].text, code: REFUSAL[k].code, ...extra }, status: REFUSAL[k].status, headers: NO_STORE });
  if (!inv || !rq || rq.election_id !== e.id) return refuse("invalid-link"); // a link of another election or list is the same as no link
  if (rq.superseded_at !== null) return { body: { error: MSG.signReplaced, code: "sign_replaced" }, status: 409, headers: NO_STORE };
  const nowRes = await resultOf(env, e);
  // a result that changed in any way since the request was made counts as stale, even if it changed back (the version moved); the library compares this with the request's fingerprint after the code is checked
  const current = nowRes && rq.result_version === nowRes.version ? nowRes.fingerprint : "changed-since-request";
  const sdk = await lib();
  let out: Outcome;
  try {
    out = action === "sign"
      ? await sdk.sign({ store, token, code, person: em.value, currentFingerprint: current, now })
      : await sdk.decline({ store, token, code, person: em.value, now });
  } catch (err) {
    if (err instanceof StaleResultError) return refuse("stale-document"); // the database refused the signature: the result changed while this was being checked
    if (err instanceof NotCountedError) return { body: { error: EL.signNotCounted, code: "sign_not_counted" }, status: 409, headers: NO_STORE };
    throw err;
  }
  if (!out.ok) return refuse(out.reason, out.attemptsLeft !== undefined ? { attemptsLeft: out.attemptsLeft } : {});
  const final = out.status === "FINAL";
  return { body: { ok: true, action, status: out.status, final, text: action === "decline" ? MSG.signDeclined : final ? "Thank you. The confirmation was recorded, and with it the result is now declared and final." : MSG.signSigned, words: MSG.signConfirmWords }, status: 200, headers: NO_STORE };
}

/** What a signer's page may fetch with the link token alone (no code, no email address): the declared result to be signed, and only while the link can still be used. The same choice as for meetings (docs/ELECTIONS.md).
 *  It shows the declared totals, ties, candidates and turnout and nothing else: no ballot, no register line, no receipt, no other signer, no email address. It never changes anything, never counts as a try at the code, answers the same for a link of another list or election as for no link, is limited per address, and is never cached. */
export async function showToSigner(env: Env, society: SocietyRow, eid: string, raw: unknown, ip: string, now: number): Promise<Reply> {
  gate(env);
  if (society.erased_at) throw new HttpError(410, EL.erased, "erased");
  const e = await getElection(env, society.id, eid, now);
  assertNotCancelled(e);
  if (!(await elSignTablesExist(env))) throw new HttpError(409, EL.signNotReady, "not_ready");
  await rateLimit(env, `sign-view:${ip}`, 60, HOUR, now);
  await rateLimit(env, `sign-view-election:${e.id}`, 600, HOUR, now);
  const o = asInput(raw);
  const token = typeof o.token === "string" ? o.token.trim() : "";
  if (!token || token.length > 100) throw new HttpError(400, MSG.signBadInput, "bad_input");
  const store = new ElSignStore(env, society.id, e.id);
  const inv = await store.getInvitationByTokenHash((await libHash()).sha256(token));
  const rq = inv ? await env.DB.prepare("SELECT * FROM el_sign_requests WHERE id = ? AND society_id = ?").bind(inv.requestId, society.id).first<ReqRow>() : null;
  if (!inv || !rq || rq.election_id !== e.id) return { body: { error: MSG.signInvalidLink, code: "sign_invalid_link" }, status: 404, headers: NO_STORE };
  const only = (state: string, text: string): Reply => ({ body: { state, text, words: MSG.signConfirmWords }, status: 200, headers: NO_STORE });
  if (inv.state === "used" || inv.state === "declined") return only("used", MSG.signViewUsed);
  if (rq.status === "FINAL") return only("final", MSG.signViewFinal);
  if (rq.superseded_at !== null) return only("replaced", MSG.signViewReplaced);
  if (inv.state === "locked" || inv.attempts >= inv.maxAttempts) return only("locked", MSG.signViewLocked);
  if (now >= inv.expiresAt || now >= rq.deadline_at) return only("expired", MSG.signViewExpired);
  const cur = await resultOf(env, e);
  if (!cur || cur.version !== rq.result_version || cur.fingerprint !== rq.fingerprint) return only("stale", EL.signStale);
  if (!(await countedOk(env, e))) return only("not_counted", EL.signViewNotCounted);
  const { id: _id, ...election } = cur.doc.election; // the election's own id is the address of the page; everything else is exactly what the fingerprint covers
  return {
    body: { state: "open", text: MSG.signViewOpen, words: MSG.signConfirmWords, result: { kind: cur.doc.kind, version: cur.doc.version, election, count: cur.doc.count, turnout: cur.doc.turnout, posts: cur.doc.posts, candidates: cur.doc.candidates, totals: cur.doc.totals }, fingerprint: cur.fingerprint, deadline: msToLocal(rq.deadline_at, tzOf(society)), deadlineText: usWhen(rq.deadline_at, tzOf(society)) },
    status: 200, headers: NO_STORE,
  };
}
