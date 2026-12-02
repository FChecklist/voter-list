// Minutes, MT-7 (first slice): the Organizer types the rule (days to circulate, the signing roles, how many signatures), the minutes are circulated to the members, named roles may sign them, and a later meeting approves them.
// WORDS: signing here is an email code confirmation, not a certified electronic signature, and the numbers come from the bye-laws as typed. "Verify with a local lawyer". Nothing here makes a legal claim.
// No law number is in this file: the days, the roles and the threshold are typed by the Organizer. With no rule, nothing is shown, nothing is asked and approval is as it was before.
// The signing rules are the vendored signoff library (src/vendor/signoff, unchanged); the store is src/meeting-minutes-sign-store.ts; the database refuses a signature or an approval if the text moved (migration 0030).
// The signer's page is public/sign/index.html + public/assets/sign.js at /sign/<link>/minutes/<meeting>?t=<token>; the reader's page is the same page at /sign/<link>/minutes-read/<meeting>?t=<token>, so both have the same address rule and the same headers.
// Not built (open items, docs/MEETINGS.md): the regulator filing tracker, sending to people who are not on the roll, reminders, a link that works again after the minutes are approved.
import { offsetAt, tzOf, usDay, usWhen, type Tz } from "./tz";
import { HttpError, rateLimit, sendMail } from "./auth";
import { commit, guardExists, pseudonym, staffActor } from "./audit";
import type { Env } from "./db";
import { localToMs } from "./lists";
import { MSG } from "./meeting-messages";
import { meetingOf, needMeet, notErased, peopleOf, ruleOf, tzText, words, whole, ROLE_WORDS, TYPE_WORDS, type MeetingRow } from "./meeting-core";
import type { MinutesRow } from "./meeting-minutes";
import { Collector } from "./meeting-signing-store";
import { MinutesSignStore, StaleMinutesError, minTablesExist, minutesVersion, type MReqRow } from "./meeting-minutes-sign-store";
import { asInput, lib, libHash, MAX_TTL, MIN_TTL, NO_STORE, REFUSAL, SIGN_BODY_MAX } from "./meeting-signing";
import { buildRoll, need, type SocietyRow, type StaffCtx } from "./store";
import { cleanEmail } from "./text";
import { sha256Hex } from "./vendor/crypto";
import type { Outcome } from "./vendor/signoff/types";

export { SIGN_BODY_MAX };
export const SIGN_ROLES = ["chair", "secretary", "validated_by", "supervised_by"] as const;
const HOUR = 3_600_000, DAY = 86_400_000;
/** At most this many members are sent the minutes by one press of the button; the rest are sent by the next press, later. The mail allowance of the site is small and must also serve sign-in codes. */
export const CIRC_BATCH = 25;
/** How long a reader's link works, in days from the day it was sent. An operating limit, not a rule of law. */
export const LINK_DAYS = 30;

// ------------------------------------------------------------------------------------------------------------------ the rule
export interface MinRuleRow { society_id: string; meeting_type: string; circulate_days: number | null; sign_roles: string | null; sign_threshold: number | null; clause: string; set_by: string; set_at: number }
export const minRuleOf = async (env: Env, societyId: string, type: string): Promise<MinRuleRow | null> => (await minTablesExist(env) ? env.DB.prepare("SELECT * FROM mtg_minutes_rules WHERE society_id = ? AND meeting_type = ?").bind(societyId, type).first<MinRuleRow>() : null);
const rolesOf = (r: MinRuleRow | null): string[] => (r?.sign_roles ? (JSON.parse(r.sign_roles) as string[]) : []);
/** MT-7 follow-up (migration 0031): how many DIFFERENT people who signed this request hold one of the signing roles of the rule as it is now. The database counts the same way inside approval (the trigger and the guard below). */
export async function signersInForce(env: Env, m: MeetingRow, requestId: string, rule: MinRuleRow | null): Promise<number> {
  const roles = rolesOf(rule); if (!roles.length) return 0;
  const holders = new Set((await peopleOf(env, m.id)).filter((p) => roles.includes(p.role)).map((p) => p.email.toLowerCase()));
  const signed = (await env.DB.prepare("SELECT person FROM mtg_msign_rows WHERE request_id = ? AND action = 'sign'").bind(requestId).all<{ person: string }>()).results;
  return new Set(signed.map((x) => x.person.toLowerCase()).filter((x) => holders.has(x))).size;
}
/** The same count as a statement for the batch that approves: it returns a row only when the live FINAL request of these minutes has at least as many such signers as the rule says now. The rule and the signers are both read inside the statement. */
const RULE_MET_SQL = "SELECT 1 FROM mtg_minutes_rules r JOIN mtg_meetings m ON m.society_id = r.society_id AND m.meeting_type = r.meeting_type WHERE m.id = ? AND r.sign_roles IS NOT NULL AND r.sign_threshold IS NOT NULL AND r.sign_threshold <= (SELECT COUNT(*) FROM mtg_msign_rows sr JOIN mtg_msign_requests q ON q.id = sr.request_id WHERE q.minutes_id = ? AND q.status = 'FINAL' AND q.superseded_at IS NULL AND sr.action = 'sign' AND EXISTS (SELECT 1 FROM mtg_people p WHERE p.meeting_id = m.id AND p.email = sr.person AND instr(r.sign_roles, '\"' || p.role || '\"') > 0))";
const shortText = (have: number, need: number) => MSG.minSignShort.replaceAll("{have}", String(have)).replaceAll("{need}", String(need));
export const viewMinRule = (r: MinRuleRow | null, type: string) => (r
  ? { type, typeText: TYPE_WORDS[type as keyof typeof TYPE_WORDS] ?? type, set: true, circulateDays: r.circulate_days, signRoles: rolesOf(r).map((x) => ({ role: x, roleText: ROLE_WORDS[x] ?? x })), signThreshold: r.sign_threshold, clause: r.clause, lawyer: MSG.minRuleLawyer }
  : { type, typeText: TYPE_WORDS[type as keyof typeof TYPE_WORDS] ?? type, set: false, lawyer: MSG.minRuleLawyer });

export async function listMinRules(ctx: StaffCtx) {
  need(ctx, "view"); notErased(ctx.society);
  if (!(await minTablesExist(ctx.env))) throw new HttpError(409, MSG.minNotReady, "not_ready");
  const rows = (await ctx.env.DB.prepare("SELECT * FROM mtg_minutes_rules WHERE society_id = ?").bind(ctx.society.id).all<MinRuleRow>()).results;
  return { rules: (["annual", "special", "committee", "emergency"] as const).map((t) => viewMinRule(rows.find((r) => r.meeting_type === t) ?? null, t)) };
}

/** The Organizer types the rule for one kind of meeting. Every number is optional: an empty number is no deadline, and empty roles with an empty number is no signing. Nothing is assumed. */
export async function setMinRule(ctx: StaffCtx, type: string, raw: unknown) {
  needMeet(ctx, "meetSetup"); notErased(ctx.society);
  if (!(await minTablesExist(ctx.env))) throw new HttpError(409, MSG.minNotReady, "not_ready");
  if (!["annual", "special", "committee", "emergency"].includes(type)) throw new HttpError(400, "Please choose the kind of meeting: annual, special, committee or emergency.", "bad_type");
  const o = asInput(raw), empty = (v: unknown) => v === undefined || v === null || v === "";
  const days = empty(o.circulateDays) ? null : whole(typeof o.circulateDays === "string" ? Number(o.circulateDays) : o.circulateDays, 0, 365, MSG.minRuleBadDays);
  const rolesIn = empty(o.signRoles) ? [] : o.signRoles;
  if (!Array.isArray(rolesIn) || rolesIn.some((x) => !(SIGN_ROLES as readonly unknown[]).includes(x)) || new Set(rolesIn).size !== rolesIn.length) throw new HttpError(400, MSG.minRuleBadRoles, "bad_roles");
  const roles = SIGN_ROLES.filter((x) => rolesIn.includes(x));
  const threshold = empty(o.signThreshold) ? null : whole(typeof o.signThreshold === "string" ? Number(o.signThreshold) : o.signThreshold, 1, 10, MSG.minRuleBadThreshold);
  if ((roles.length === 0) !== (threshold === null)) throw new HttpError(400, MSG.minRuleBadThreshold, "bad_threshold");
  const clause = words(o.clause, "the clause", 0, 200, true);
  const pid = await pseudonym(ctx.env, ctx.email);
  const seq = await commit(ctx.env, ctx.society.id, [
    ctx.env.DB.prepare("INSERT INTO mtg_minutes_rules (society_id, meeting_type, circulate_days, sign_roles, sign_threshold, clause, set_by, set_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (society_id, meeting_type) DO UPDATE SET circulate_days = excluded.circulate_days, sign_roles = excluded.sign_roles, sign_threshold = excluded.sign_threshold, clause = excluded.clause, set_by = excluded.set_by, set_at = excluded.set_at")
      .bind(ctx.society.id, type, days, roles.length ? JSON.stringify(roles) : null, threshold, clause, pid, ctx.now),
  ], "minutes.rule_set", await staffActor(ctx.env, ctx.email, ctx.role), { type, circulateDays: days, signRoles: roles, signThreshold: threshold }, ctx.now);
  return { rule: viewMinRule(await minRuleOf(ctx.env, ctx.society.id, type), type), audit: seq };
}

// ------------------------------------------------------------------------------------------------------------------ the deadline to circulate
/** The number of whole days since 1970-01-01 of the DATE in the list's own time zone at that moment. Adding days to it and writing it back as a date keeps month ends and leap years right. */
export const localDay = (ms: number, tzMin: Tz) => Math.floor((ms + offsetAt(tzMin, ms) * 60_000) / DAY);
export const dayText = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);
/** A day number as a US date for a sentence ("Dec 10, 2026"); `dayText` stays the ISO day that is stored and compared. */
const dayWords = (n: number) => usDay(n * DAY, 0);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
/** Deadline = the date the meeting ended (in the list's own time zone) + the days the Organizer typed; the day itself is the last day. With no days typed there is no deadline and nothing is shown (null): a number is never invented. */
export function circulationDeadline(o: { days: number | null; endMs: number | null; firstSentAt: number | null; now: number; tz: Tz }) {
  if (o.days === null) return null;
  const rule = `${plural(o.days, "day")} after the meeting ends, counted on dates in the time zone of the list (${tzText(o.tz)}). ${MSG.verifyLawyer}`;
  if (o.endMs === null) return { days: o.days, due: null, state: "not_closed", text: `The minutes are due ${rule} The meeting has not closed yet, so no date is counted.` };
  const due = localDay(o.endMs, o.tz) + o.days, dueOn = dayText(due), dueWords = dayWords(due);
  if (o.firstSentAt !== null) {
    const late = localDay(o.firstSentAt, o.tz) - due;
    return late <= 0
      ? { days: o.days, due: dueOn, state: "circulated_on_time", daysLate: 0, text: `Circulated on ${dayWords(localDay(o.firstSentAt, o.tz))}, on or before the due date ${dueWords}. Due ${rule}` }
      : { days: o.days, due: dueOn, state: "circulated_late", daysLate: late, text: `Circulated on ${dayWords(localDay(o.firstSentAt, o.tz))}, ${plural(late, "day")} after the due date ${dueWords}. Due ${rule}` };
  }
  const left = due - localDay(o.now, o.tz);
  if (left > 0) return { days: o.days, due: dueOn, state: "due", daysLeft: left, text: `Not circulated yet. Due on ${dueWords}, in ${plural(left, "day")}. Due ${rule}` };
  if (left === 0) return { days: o.days, due: dueOn, state: "due_today", daysLeft: 0, text: `Not circulated yet. Due today, ${dueWords}. Due ${rule}` };
  return { days: o.days, due: dueOn, state: "overdue", daysLate: -left, text: `Not circulated yet. It was due on ${dueWords}, ${plural(-left, "day")} ago. Due ${rule}` };
}

// ------------------------------------------------------------------------------------------------------------------ what the Minutes step shows
const liveOf = (env: Env, minutesId: string) => env.DB.prepare("SELECT * FROM mtg_msign_requests WHERE minutes_id = ? AND superseded_at IS NULL").bind(minutesId).first<MReqRow>();
const entitled = async (env: Env, societyId: string) => {
  const seen = new Set<string>(), out: { voterId: string; email: string }[] = [];
  for (const l of (await buildRoll(env, societyId)).lines) { const e = (l.row.email ?? "").trim().toLowerCase(); if (e && !seen.has(e)) { seen.add(e); out.push({ voterId: l.voterId, email: e }); } }
  return out;
};
export async function circulationStatus(env: Env, society: SocietyRow, m: MeetingRow, r: MinutesRow | null, now: number, rule: MinRuleRow | null) {
  const rows = r ? (await env.DB.prepare("SELECT status, COUNT(*) AS n FROM mtg_minutes_recipients WHERE minutes_id = ? GROUP BY status").bind(r.id).all<{ status: string; n: number }>()).results : [];
  const n = (s: string) => rows.find((x) => x.status === s)?.n ?? 0;
  const any = rows.length > 0;
  const first = (await env.DB.prepare("SELECT MIN(at) AS t FROM mtg_minutes_recipients WHERE meeting_id = ? AND status = 'sent'").bind(m.id).first<{ t: number | null }>())?.t ?? null;
  if (!rule?.circulate_days && rule?.circulate_days !== 0 && !any) return null;
  const total = (await entitled(env, society.id)).length;
  return {
    version: r?.version ?? null, entitled: total, sent: n("sent"), failed: n("failed"), pending: n("claimed"), left: Math.max(0, total - n("sent") - n("claimed")),
    ...(rule && rule.circulate_days !== null ? { deadline: circulationDeadline({ days: rule.circulate_days, endMs: m.closed_at, firstSentAt: first, now, tz: tzOf(society) }) } : {}),
    perPress: CIRC_BATCH,
  };
}

export async function minutesSigningStatus(env: Env, m: MeetingRow, r: MinutesRow, tz: Tz, now: number) {
  const live = await liveOf(env, r.id);
  const earlier = (await env.DB.prepare("SELECT COUNT(*) AS n FROM mtg_msign_requests WHERE minutes_id = ? AND superseded_at IS NOT NULL").bind(r.id).first<{ n: number }>())?.n ?? 0;
  if (!live) return earlier ? { asked: false, state: "none", stateText: "Signing was asked before and replaced; it has not been asked again.", earlierRequests: earlier, words: MSG.signConfirmWords } : null;
  const invs = (await env.DB.prepare("SELECT seq, person, state, attempts, max_attempts FROM mtg_msign_invitations WHERE request_id = ? ORDER BY seq").bind(live.id).all<{ seq: number; person: string; state: string; attempts: number; max_attempts: number }>()).results;
  const rows = (await env.DB.prepare("SELECT r.seq, r.action, r.person, r.at, d.reason FROM mtg_msign_rows r LEFT JOIN mtg_msign_declines d ON d.request_id = r.request_id AND d.seq = r.seq WHERE r.request_id = ? ORDER BY r.seq").bind(live.id).all<{ seq: number; action: "sign" | "decline"; person: string; at: string; reason: string | null }>()).results;
  const byPerson = new Map(rows.map((x) => [x.person, x]));
  const counter = await minutesVersion(env, m.id);
  const stale = live.status === "OPEN" && (live.fingerprint !== r.fingerprint || live.text_version !== counter);
  const mismatch = live.status === "FINAL" && live.fingerprint !== r.fingerprint;
  const signedN = rows.filter((x) => x.action === "sign").length, declinedN = rows.filter((x) => x.action === "decline").length;
  const pending = invs.filter((v) => v.state === "pending" && !byPerson.has(v.person));
  const pastDeadline = now >= live.deadline_at;
  const waitingN = pending.filter((v) => v.attempts < v.max_attempts && !pastDeadline).length;
  const canReach = live.status === "FINAL" || signedN + waitingN >= live.threshold;
  const rule = await minRuleOf(env, m.society_id, m.meeting_type);
  const present = live.status === "FINAL" ? await signersInForce(env, m, live.id, rule) : signedN;
  const need = rule?.sign_threshold ?? null;
  const newest = r.status === "draft" && m.status === "closed" && r.version === ((await env.DB.prepare("SELECT MAX(version) AS v FROM mtg_minutes WHERE meeting_id = ?").bind(m.id).first<{ v: number }>())?.v ?? 0); // only minutes that can still be approved can be asked for again; approved, older or reopened ones keep their final request as it is
  const short = live.status === "FINAL" && !mismatch && need !== null && present < need && newest;
  const verification = await (await lib()).verifyRequest(new MinutesSignStore(env, live.society_id, m.id), live.id);
  const state = mismatch ? "mismatch" : short ? "short" : live.status === "FINAL" ? "final" : stale ? "stale" : pastDeadline ? "expired" : !canReach ? "cannot_reach" : "open";
  const stateText = {
    mismatch: "Marked final, but the minutes are not the text that was signed. Do not rely on it; please tell the Organizer's support.",
    short: shortText(present, need ?? 0),
    final: "Signed: the signatures reached the number needed. The minutes can now be approved at a later meeting.",
    stale: "The minutes changed after the request was made, so the earlier signatures no longer count. Ask the signers again.",
    expired: "The deadline has passed before enough signatures. Ask the signers again.",
    cannot_reach: "Not enough people are left to reach the number needed. Ask the signers again.",
    open: "Waiting for signatures.",
  }[state];
  return {
    asked: true, requestId: live.id, state, stateText, final: live.status === "FINAL" && !mismatch && !short, short, needed: need, present, stale, threshold: live.threshold, askedCount: live.signer_count,
    counts: { signed: signedN, declined: declinedN, waiting: waitingN }, signersCounted: stale ? 0 : signedN,
    deadline: new Date(live.deadline_at + offsetAt(tz, live.deadline_at) * 60_000).toISOString().slice(0, 16), deadlineText: usWhen(live.deadline_at, tz), deadlineAt: live.deadline_at, fingerprint: live.fingerprint, currentFingerprint: r.fingerprint,
    signers: invs.map((v) => { const x = byPerson.get(v.person); return { n: v.seq, label: `Signer ${v.seq}`, state: x ? (x.action === "sign" ? "signed" : "declined") : v.attempts >= v.max_attempts ? "paused" : pastDeadline ? "expired" : "waiting", ...(x?.action === "decline" ? { reason: x.reason ?? "" } : {}) }; }),
    rows: live.row_count, verification: { ok: verification.ok, problems: verification.problems }, words: MSG.signConfirmWords,
  };
}

/** The parts of the Minutes step that exist only when the Organizer typed a rule or something was sent or signed. Every older meeting keeps exactly the shape it had. */
export async function minutesExtras(ctx: StaffCtx, m: MeetingRow, latest: MinutesRow | null) {
  if (!(await minTablesExist(ctx.env))) return {};
  const rule = await minRuleOf(ctx.env, ctx.society.id, m.meeting_type);
  const circulation = m.status === "closed" ? await circulationStatus(ctx.env, ctx.society, m, latest, ctx.now, rule) : null;
  const signing = latest ? await minutesSigningStatus(ctx.env, m, latest, tzOf(ctx.society), ctx.now) : null;
  const needSigning = !!rule?.sign_roles;
  return { ...(rule ? { rule: viewMinRule(rule, m.meeting_type) } : {}), ...(circulation ? { circulation } : {}), ...(signing || needSigning ? { signing: signing ?? { asked: false, state: "none", stateText: "Signing is asked for by the rule of this kind of meeting. It has not been asked yet.", words: MSG.signConfirmWords } } : {}) };
}

// ------------------------------------------------------------------------------------------------------------------ approval
/** The check approval makes when the rule of the list asks for signatures: a request for exactly this text is FINAL and the text has not moved. Returns the statement that says the same inside the approving batch. With no rule: nothing, and approval is as it was. */
export async function approvalGate(ctx: StaffCtx, m: MeetingRow, r: MinutesRow) {
  if (!(await minTablesExist(ctx.env))) return [];
  const rule = await minRuleOf(ctx.env, ctx.society.id, m.meeting_type);
  if (!rule?.sign_roles) return [];
  const live = await liveOf(ctx.env, r.id);
  const counter = await minutesVersion(ctx.env, m.id);
  if (!live || live.status !== "FINAL" || live.fingerprint !== r.fingerprint || live.text_version !== counter) {
    const st = await minutesSigningStatus(ctx.env, m, r, tzOf(ctx.society), ctx.now);
    const have = st && st.asked && !st.stale ? ` So far ${(st as { signersCounted: number }).signersCounted} of ${rule.sign_threshold}.` : "";
    throw new HttpError(409, `${MSG.minSignNeeded}${have}`, "sign_needed");
  }
  const have = await signersInForce(ctx.env, m, live.id, rule); // the rule as it is NOW, not as it was when the request was made
  if (rule.sign_threshold !== null && have < rule.sign_threshold) throw new HttpError(409, shortText(have, rule.sign_threshold), "sign_short");
  return [guardExists(ctx.env, MSG.minSignRuleMoved, RULE_MET_SQL, m.id, r.id), // and again inside the approving batch: a rule raised at this very moment is read there, so it cannot slip through
    guardExists(ctx.env, MSG.minSignStale, "SELECT 1 FROM mtg_msign_requests q WHERE q.minutes_id = ? AND q.status = 'FINAL' AND q.superseded_at IS NULL AND q.fingerprint = ? AND q.text_version = COALESCE((SELECT v FROM mtg_minutes_versions WHERE meeting_id = ?), 0)", r.id, r.fingerprint, m.id)];
}

// ------------------------------------------------------------------------------------------------------------------ circulation
const minutesById = (env: Env, meetingId: string, id: string) => env.DB.prepare("SELECT * FROM mtg_minutes WHERE id = ? AND meeting_id = ?").bind(String(id).slice(0, 60), meetingId).first<MinutesRow>();
async function draftOf(ctx: StaffCtx, meetingId: string, minutesId: string, needClosed = true) {
  const m = await meetingOf(ctx.env, ctx.society.id, meetingId);
  if (needClosed && m.status !== "closed") throw new HttpError(409, MSG.minNotClosed, "not_closed");
  const r = await minutesById(ctx.env, m.id, minutesId);
  if (!r) throw new HttpError(404, MSG.minutesNotFound, "not_found");
  if (r.status === "approved") throw new HttpError(409, MSG.minNotDraft, "done");
  const latest = (await ctx.env.DB.prepare("SELECT MAX(version) AS v FROM mtg_minutes WHERE meeting_id = ?").bind(m.id).first<{ v: number }>())?.v ?? 0;
  if (r.version !== latest) throw new HttpError(409, MSG.minNotNewest, "not_latest");
  if (r.source === "ai" && !r.accepted_at) throw new HttpError(409, MSG.needAccept, "need_accept");
  return { m, r };
}
const tokenOf = () => btoa(String.fromCharCode(...globalThis.crypto.getRandomValues(new Uint8Array(24)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const isUnique = (e: unknown) => /UNIQUE|constraint/i.test(String((e as Error)?.message ?? e));

/** The Organizer sends the link of one version of the minutes to the members on the roll who have an email address. A person is sent one version once: the row is claimed first, in one statement, and a row that was sent is never touched again. */
export async function circulateMinutes(ctx: StaffCtx, meetingId: string, minutesId: string, origin: string) {
  needMeet(ctx, "meetSetup"); notErased(ctx.society);
  if (!(await minTablesExist(ctx.env))) throw new HttpError(409, MSG.minNotReady, "not_ready");
  const { m, r } = await draftOf(ctx, meetingId, minutesId);
  const people = await entitled(ctx.env, ctx.society.id);
  if (!people.length) throw new HttpError(409, MSG.minNobody, "no_recipients");
  const have = new Map((await ctx.env.DB.prepare("SELECT id, voter_id, pid, status FROM mtg_minutes_recipients WHERE minutes_id = ?").bind(r.id).all<{ id: number; voter_id: string; pid: string; status: string }>()).results.map((x) => [x.voter_id, x] as const));
  const withPid = await Promise.all(people.map(async (p) => ({ ...p, pid: await pseudonym(ctx.env, p.email) })));
  const taken = new Set([...have.values()].map((x) => x.pid));
  const todo = withPid.filter((p) => { const h = have.get(p.voterId); return h ? h.status === "failed" : !taken.has(p.pid); }).slice(0, CIRC_BATCH);
  if (!todo.length) throw new HttpError(409, MSG.minAllSent, "all_sent");
  await rateLimit(ctx.env, `min-circ:${ctx.society.id}`, 4, HOUR, ctx.now, "Minutes were sent several times in the last hour. Please wait a little before sending more.");
  const db = ctx.env.DB, expires = ctx.now + LINK_DAYS * DAY;
  let sent = 0, failed = 0, skipped = 0;
  for (const p of todo) {
    const token = tokenOf(), hash = await sha256Hex(token), h = have.get(p.voterId);
    let id: number | null = null;
    try {
      if (h) { const u = await db.prepare("UPDATE mtg_minutes_recipients SET status = 'claimed', token_hash = ?, claimed_at = ?, expires_at = ?, at = ? WHERE id = ? AND status = 'failed'").bind(hash, ctx.now, expires, ctx.now, h.id).run(); if ((u.meta?.changes ?? 0) === 1) id = h.id; }
      else { const i = await db.prepare("INSERT INTO mtg_minutes_recipients (society_id, meeting_id, minutes_id, voter_id, pid, token_hash, status, claimed_at, expires_at, at) VALUES (?, ?, ?, ?, ?, ?, 'claimed', ?, ?, ?)").bind(ctx.society.id, m.id, r.id, p.voterId, p.pid, hash, ctx.now, expires, ctx.now).run(); id = Number(i.meta?.last_row_id ?? 0) || null; }
    } catch (e) { if (isUnique(e) && !/guard_failed/.test(String((e as Error).message))) { skipped++; continue; } throw e; } // another press claimed this person at the same moment: they are sent once
    if (id === null) { skipped++; continue; }
    const mail = composeCircMail(ctx.society, m, r, `${origin}/sign/${ctx.society.verify_slug}/minutes-read/${m.id}?t=${token}`, expires);
    let st: "sent" | "failed" = "sent";
    try { await sendMail(ctx.env, p.email, mail.subject, mail.body, "minutes-circulate", ctx.now); } catch { st = "failed"; }
    await db.prepare("UPDATE mtg_minutes_recipients SET status = ?, at = ? WHERE id = ? AND status = 'claimed'").bind(st, ctx.now, id).run();
    if (st === "sent") sent++; else failed++;
  }
  const seq = await commit(ctx.env, ctx.society.id, [], "minutes.circulated", await staffActor(ctx.env, ctx.email, ctx.role), { meeting: m.id, version: r.version, sent, failed, skipped, fingerprint: r.fingerprint }, ctx.now);
  const rule = await minRuleOf(ctx.env, ctx.society.id, m.meeting_type);
  return { circulation: await circulationStatus(ctx.env, ctx.society, m, r, ctx.now, rule), sent, failed, ...(failed ? { notice: MSG.minCircMailTrouble } : {}), audit: seq };
}
const composeCircMail = (society: SocietyRow, m: MeetingRow, r: MinutesRow, link: string, expires: number) => ({
  subject: `Minutes of the meeting: ${m.title}`.slice(0, 150),
  body: [
    "Hello,", "",
    `The minutes (version ${r.version}) of meeting number ${m.number}, "${m.title}", of ${society.name} are ready to read. They are a draft until a later meeting approves them.`, "",
    `Link to the minutes: ${link}`, "",
    `The link shows only these minutes and works until ${usWhen(expires, tzOf(society))}.`,
    "Please do not forward this message: the link is only for the person it was sent to. If it was not expected, it can be ignored.",
  ].join("\n"),
});

/** What a reader's link shows, with the link token alone: these minutes (the version that was sent), the meeting's title, number, kind and date, and how many signatures are asked and given. Never an email address, a name, a code, another link,
 *  the people of the meeting, the action items, a decline reason or what the staff report holds back. It changes nothing, is limited per address, is never cached, and answers the same for another list or meeting as for no link. */
export async function showToReader(env: Env, society: SocietyRow, meetingId: string, raw: unknown, ip: string, now: number): Promise<{ body: Record<string, unknown>; status: number; headers: Record<string, string> }> {
  notErased(society);
  const m = await meetingOf(env, society.id, meetingId);
  if (!(await minTablesExist(env))) throw new HttpError(409, MSG.minNotReady, "not_ready");
  await rateLimit(env, `min-view:${ip}`, 60, HOUR, now);
  await rateLimit(env, `min-view-meeting:${m.id}`, 600, HOUR, now);
  const o = asInput(raw), token = typeof o.token === "string" ? o.token.trim() : "";
  if (!token || token.length > 100) throw new HttpError(400, MSG.signBadInput, "bad_input");
  const rc = await env.DB.prepare("SELECT * FROM mtg_minutes_recipients WHERE token_hash = ? AND society_id = ?").bind(await sha256Hex(token), society.id).first<{ meeting_id: string; minutes_id: string; status: string; expires_at: number }>();
  if (!rc || rc.meeting_id !== m.id || rc.status === "failed") return { body: { error: MSG.minViewGone, code: "link_invalid" }, status: 404, headers: NO_STORE };
  if (now >= rc.expires_at) return { body: { state: "expired", text: MSG.minViewExpired, words: MSG.verifyLawyer }, status: 200, headers: NO_STORE };
  const r = await minutesById(env, m.id, rc.minutes_id);
  if (!r) return { body: { error: MSG.minViewGone, code: "link_invalid" }, status: 404, headers: NO_STORE };
  const newest = (await env.DB.prepare("SELECT MAX(version) AS v FROM mtg_minutes WHERE meeting_id = ?").bind(m.id).first<{ v: number }>())?.v ?? r.version;
  const req = await env.DB.prepare("SELECT threshold, status, id FROM mtg_msign_requests WHERE minutes_id = ? AND superseded_at IS NULL").bind(r.id).first<{ threshold: number; status: string; id: string }>();
  const signed = req ? (await env.DB.prepare("SELECT COUNT(*) AS n FROM mtg_msign_rows WHERE request_id = ? AND action = 'sign'").bind(req.id).first<{ n: number }>())?.n ?? 0 : 0;
  const at = new Date(m.starts_at + offsetAt(tzOf(society), m.starts_at) * 60_000).toISOString().slice(0, 16);
  return {
    body: {
      state: r.status === "approved" ? "approved" : "open", text: r.status === "approved" ? MSG.minViewApproved : newest > r.version ? `${MSG.minViewOpen} ${MSG.minViewNewer}` : MSG.minViewOpen, words: MSG.verifyLawyer,
      meeting: { number: m.number, title: m.title, type: m.meeting_type, startsAtLocal: at },
      startsAtText: usWhen(m.starts_at, tzOf(society)),
      minutes: { version: r.version, body: r.body, sourceText: r.source === "ai" ? "Written by an AI helper" : "Written by a person", status: r.status, fingerprint: r.fingerprint },
      ...(req ? { signing: { needed: req.threshold, signed } } : {}),
    },
    status: 200, headers: NO_STORE,
  };
}

// ------------------------------------------------------------------------------------------------------------------ signing
const composeSignMail = (society: SocietyRow, m: MeetingRow, threshold: number, count: number, link: string, code: string, deadline: number) => ({
  subject: `Please confirm the minutes of the meeting: ${m.title}`.slice(0, 150),
  body: [
    "Hello,", "",
    `The Organizer of ${society.name} asks for a confirmation of the minutes of meeting number ${m.number}, "${m.title}".`,
    `${threshold} of ${count} people are asked to sign. The minutes are shown on the page before signing.`, "",
    `Personal link: ${link}`, `Six-digit code: ${code}`, "",
    `Open the link, type the code and the email address this message came to, and choose to sign or to decline with a reason. The link works once, until ${usWhen(deadline, tzOf(society))}.`,
    "Please do not forward this message: the link and the code are only for the person it was sent to. If it was not expected, it can be ignored.", "",
    MSG.signConfirmWords,
  ].join("\n"),
});

/** The Organizer asks the people named in the signing roles of this meeting to sign the newest draft as it is now. How many must sign comes from the rule; the deadline is typed. */
export async function askMinutesSigners(ctx: StaffCtx, meetingId: string, minutesId: string, raw: unknown, origin: string) {
  needMeet(ctx, "meetSetup"); notErased(ctx.society);
  if (!(await minTablesExist(ctx.env))) throw new HttpError(409, MSG.minNotReady, "not_ready");
  const o = asInput(raw);
  const dl = typeof o.deadline === "string" ? localToMs(o.deadline, tzOf(ctx.society)) : null;
  if (dl === null || dl < ctx.now + MIN_TTL || dl > ctx.now + MAX_TTL) throw new HttpError(400, MSG.signBadDeadline, "bad_deadline");
  const version = await minutesVersion(ctx.env, meetingId); // the counter first, then the text it stands for: a change in between only makes the counter older than the text, which the database refuses later
  const { m, r } = await draftOf(ctx, meetingId, minutesId);
  const rule = await minRuleOf(ctx.env, ctx.society.id, m.meeting_type);
  if (!rule?.sign_roles || rule.sign_threshold === null) throw new HttpError(409, MSG.minSignNoRule, "no_rule");
  const roles = rolesOf(rule), signers: string[] = [];
  for (const p of await peopleOf(ctx.env, m.id)) if (roles.includes(p.role)) { const e = cleanEmail(p.email); if (e.ok && !signers.includes(e.value)) signers.push(e.value); }
  if (signers.length < rule.sign_threshold) throw new HttpError(409, MSG.minSignNoPeople, "no_people");
  if (signers.length > 10) throw new HttpError(409, MSG.minSignTooMany, "too_many");
  const live = await liveOf(ctx.env, r.id);
  const finalShort = live?.status === "FINAL" && rule.sign_threshold !== null && (await signersInForce(ctx.env, m, live.id, rule)) < rule.sign_threshold; // the rule was raised after FINAL: the signatures may be asked for again
  if (live?.status === "FINAL" && !finalShort) throw new HttpError(409, MSG.minSignFinal, "sign_final");
  if (live && !finalShort) {
    const st = (await minutesSigningStatus(ctx.env, m, r, tzOf(ctx.society), ctx.now)) as { rows?: number; stale?: boolean; state?: string } | null;
    if (!(!st || st.rows === 0 || st.stale || st.state === "expired" || st.state === "cannot_reach" || live.threshold !== rule.sign_threshold)) throw new HttpError(409, MSG.minSignAlreadyAsked, "already_asked");
  }
  await rateLimit(ctx.env, `msign-ask:${ctx.society.id}`, 6, HOUR, ctx.now);
  const pid = await pseudonym(ctx.env, ctx.email), col = new Collector();
  const { messages } = await (await lib()).createRequest({ store: col as never, title: `Minutes of meeting ${m.number}: ${m.title}`.slice(0, 200), docFingerprint: r.fingerprint, signers, threshold: rule.sign_threshold, baseUrl: `${origin}/sign/${ctx.society.verify_slug}/minutes/${m.id}`, now: ctx.now, ttlMs: dl - ctx.now });
  const rq = col.request!, db = ctx.env.DB;
  try {
    await commit(ctx.env, ctx.society.id, [
      guardExists(ctx.env, MSG.minSignStale, "SELECT 1 WHERE COALESCE((SELECT v FROM mtg_minutes_versions WHERE meeting_id = ?), 0) = ?", m.id, version), // the text must not have changed while the links were made
      guardExists(ctx.env, MSG.minNotNewest, "SELECT 1 FROM mtg_minutes WHERE id = ? AND status = 'draft' AND fingerprint = ? AND version = (SELECT MAX(version) FROM mtg_minutes WHERE meeting_id = ?)", r.id, r.fingerprint, m.id),
      ...(live ? [db.prepare("UPDATE mtg_msign_requests SET superseded_at = ? WHERE id = ? AND status IN ('OPEN', 'FINAL') AND superseded_at IS NULL").bind(ctx.now, live.id)] : []),
      db.prepare("INSERT INTO mtg_msign_requests (id, society_id, meeting_id, minutes_id, title, fingerprint, text_version, threshold, signer_count, deadline_at, status, head_hash, row_count, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, 0, ?, ?)")
        .bind(rq.id, ctx.society.id, m.id, r.id, rq.title, rq.docFingerprint, version, rq.threshold, signers.length, dl, rq.headHash, pid, ctx.now),
      ...col.invitations.map((v, i) => db.prepare("INSERT INTO mtg_msign_invitations (token_hash, request_id, society_id, seq, person, code_salt, code_hash, expires_at, attempts, max_attempts, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'pending')").bind(v.tokenHash, rq.id, ctx.society.id, i + 1, v.person, v.codeSalt, v.codeHash, v.expiresAt, v.maxAttempts)),
    ], "minutes.sign_asked", await staffActor(ctx.env, ctx.email, ctx.role), { meeting: m.id, minutes: r.id, version: r.version, request: rq.id, fingerprint: rq.docFingerprint, threshold: rq.threshold, asked: signers.length, deadlineAt: dl, replaced: live ? live.id : null }, ctx.now);
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(409, MSG.minSignAlreadyAsked, "already_asked");
  }
  let notSent = 0;
  for (const msg of messages) { const mail = composeSignMail(ctx.society, m, rq.threshold, signers.length, msg.link, msg.code, dl); try { await sendMail(ctx.env, msg.to, mail.subject, mail.body, "sign-minutes", ctx.now); } catch { notSent++; } }
  return { signing: await minutesSigningStatus(ctx.env, m, (await minutesById(ctx.env, m.id, r.id))!, tzOf(ctx.society), ctx.now), mailed: signers.length - notSent, notMailed: notSent, ...(notSent ? { notice: MSG.signMailTrouble } : {}), replacedEarlier: !!live };
}

export async function showMinutesSigning(ctx: StaffCtx, meetingId: string, minutesId: string) {
  need(ctx, "view"); notErased(ctx.society);
  if (!(await minTablesExist(ctx.env))) throw new HttpError(409, MSG.minNotReady, "not_ready");
  const m = await meetingOf(ctx.env, ctx.society.id, meetingId);
  const r = await minutesById(ctx.env, m.id, minutesId);
  if (!r) throw new HttpError(404, MSG.minutesNotFound, "not_found");
  return { signing: await minutesSigningStatus(ctx.env, m, r, tzOf(ctx.society), ctx.now) };
}

const REFUSE = { ...REFUSAL, "stale-document": { ...REFUSAL["stale-document"], text: MSG.minSignStale } };
/** A named signer answers with the link token, the 6-digit code and the email address the link was made for. The same rules as the signing of a result; the text is the minutes. */
export async function answerMinutes(env: Env, society: SocietyRow, meetingId: string, action: "sign" | "decline", raw: unknown, ip: string, now: number): Promise<{ body: Record<string, unknown>; status: number; headers: Record<string, string> }> {
  notErased(society);
  const m = await meetingOf(env, society.id, meetingId);
  if (!(await minTablesExist(env))) throw new HttpError(409, MSG.minNotReady, "not_ready");
  await rateLimit(env, `sign-ip:${ip}`, 30, HOUR, now);
  await rateLimit(env, `msign-meeting:${m.id}`, 300, HOUR, now);
  const o = asInput(raw);
  const token = typeof o.token === "string" ? o.token.trim() : "", code = typeof o.code === "string" ? o.code : typeof o.code === "number" ? String(o.code).padStart(6, "0") : "";
  const em = cleanEmail(typeof o.email === "string" ? o.email : "");
  if (!token || token.length > 100 || code.length > 20 || !em.ok) throw new HttpError(400, MSG.signBadInput, "bad_input");
  let reason: string | null = null;
  if (action === "decline") { if (!String(o.reason ?? "").trim()) throw new HttpError(400, MSG.signNeedReason, "reason_needed"); reason = words(o.reason, "the reason", 3, 300); }
  const store = new MinutesSignStore(env, society.id, m.id, reason);
  const inv = await store.getInvitationByTokenHash((await libHash()).sha256(token));
  const rq = inv ? await env.DB.prepare("SELECT * FROM mtg_msign_requests WHERE id = ? AND society_id = ?").bind(inv.requestId, society.id).first<MReqRow>() : null;
  const refuse = (k: keyof typeof REFUSE, extra: Record<string, unknown> = {}) => ({ body: { error: REFUSE[k].text, code: REFUSE[k].code, ...extra }, status: REFUSE[k].status, headers: NO_STORE });
  if (!inv || !rq || rq.meeting_id !== m.id) return refuse("invalid-link");
  if (rq.superseded_at !== null) return { body: { error: MSG.minSignReplaced, code: "sign_replaced" }, status: 409, headers: NO_STORE };
  const r = await minutesById(env, m.id, rq.minutes_id);
  if (!r) return refuse("invalid-link");
  if (r.status === "approved") return { body: { error: MSG.minSignViewFrozen, code: "sign_frozen" }, status: 409, headers: NO_STORE };
  const current = rq.text_version === (await minutesVersion(env, m.id)) ? r.fingerprint : "changed-since-request"; // a text that changed in any way since the request counts as stale, even if it changed back
  const sdk = await lib();
  let out: Outcome;
  try {
    out = action === "sign" ? await sdk.sign({ store, token, code, person: em.value, currentFingerprint: current, now }) : await sdk.decline({ store, token, code, person: em.value, now });
  } catch (e) {
    if (e instanceof StaleMinutesError) return refuse("stale-document");
    throw e;
  }
  if (!out.ok) return refuse(out.reason, out.attemptsLeft !== undefined ? { attemptsLeft: out.attemptsLeft } : {});
  const final = out.status === "FINAL";
  return { body: { ok: true, action, status: out.status, final, text: action === "decline" ? MSG.signDeclined : final ? "Thank you. The confirmation was recorded, and with it the minutes have the signatures they need." : MSG.signSigned, words: MSG.signConfirmWords }, status: 200, headers: NO_STORE };
}

/** What a signer's page may fetch with the link token alone (no code, no email address): the minutes to be signed, only while the link can still be used. The same choice as for a result (docs/MEETINGS.md): the token is 128 random bits kept only as a hash,
 *  and the code to sign is in the same message, so whoever holds the message can already sign. A link that was used, replaced, paused, expired, or whose minutes changed shows only a sentence and never the text. */
export async function showMinutesToSigner(env: Env, society: SocietyRow, meetingId: string, raw: unknown, ip: string, now: number): Promise<{ body: Record<string, unknown>; status: number; headers: Record<string, string> }> {
  notErased(society);
  const m = await meetingOf(env, society.id, meetingId);
  if (!(await minTablesExist(env))) throw new HttpError(409, MSG.minNotReady, "not_ready");
  await rateLimit(env, `sign-view:${ip}`, 60, HOUR, now);
  await rateLimit(env, `msign-view-meeting:${m.id}`, 600, HOUR, now);
  const o = asInput(raw), token = typeof o.token === "string" ? o.token.trim() : "";
  if (!token || token.length > 100) throw new HttpError(400, MSG.signBadInput, "bad_input");
  const store = new MinutesSignStore(env, society.id, m.id);
  const inv = await store.getInvitationByTokenHash((await libHash()).sha256(token));
  const rq = inv ? await env.DB.prepare("SELECT * FROM mtg_msign_requests WHERE id = ? AND society_id = ?").bind(inv.requestId, society.id).first<MReqRow>() : null;
  if (!inv || !rq || rq.meeting_id !== m.id) return { body: { error: MSG.signInvalidLink, code: "sign_invalid_link" }, status: 404, headers: NO_STORE };
  const only = (state: string, text: string) => ({ body: { state, text, words: MSG.signConfirmWords }, status: 200, headers: NO_STORE });
  const r = await minutesById(env, m.id, rq.minutes_id);
  if (inv.state === "used" || inv.state === "declined") return only("used", MSG.signViewUsed);
  if (rq.status === "FINAL") return only("final", MSG.minSignViewFinal);
  if (rq.superseded_at !== null) return only("replaced", MSG.signViewReplaced);
  if (r && r.status === "approved") return only("frozen", MSG.minSignViewFrozen);
  if (inv.state === "locked" || inv.attempts >= inv.maxAttempts) return only("locked", MSG.signViewLocked);
  if (now >= inv.expiresAt || now >= rq.deadline_at) return only("expired", MSG.signViewExpired);
  if (!r || r.fingerprint !== rq.fingerprint || rq.text_version !== (await minutesVersion(env, m.id))) return only("stale", MSG.minSignViewStale);
  const at = (ms: number) => new Date(ms + offsetAt(tzOf(society), ms) * 60_000).toISOString().slice(0, 16);
  return {
    body: { state: "open", text: MSG.minSignViewOpen, words: MSG.signConfirmWords, minutes: { version: r.version, body: r.body }, meeting: { number: m.number, title: m.title, type: m.meeting_type, startsAtLocal: at(m.starts_at) }, startsAtText: usWhen(m.starts_at, tzOf(society)), fingerprint: r.fingerprint, deadline: at(rq.deadline_at), deadlineText: usWhen(rq.deadline_at, tzOf(society)) },
    status: 200, headers: NO_STORE,
  };
}
