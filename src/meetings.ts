// Meetings (first chunks): the rules of each kind of meeting, the meeting, its agenda, the notice, the officers, and the run of the meeting (open, adjourn, resume, close).
// Motions and results are in meeting-motions.ts, minutes and action items in meeting-minutes.ts, the public page, calendar file and report in meeting-report.ts,
// and the shared pieces in meeting-core.ts. Meetings reads the list and Attendance only through their public functions.
import { localText, localZone, tzOf, whenWords, type Tz } from "./tz";
import { HttpError } from "./auth";
import { commit, guardChanged, guardExists, pseudonym, staffActor } from "./audit";
import { uid, type D1Stmt, type Env } from "./db";
import * as attendance from "./attendance";
import { serviceTouched } from "./attendance-service";
import { localToMs, msToLocal } from "./lists";
import { MSG } from "./meeting-messages";
import {
  DAY, ITEM_KINDS, adjournTablesExist, voteTablesExist, MODES, TYPES, TYPE_WORDS, VISIBILITY, fingerprintOf, itemsOf, linkable, meetingOf, needMeet, notErased, oneOf, peopleOf, person, quorumColsExist, quorumOf, ruleOf, tzText, viewItem, viewMeeting, viewPerson, whole, words,
  type ItemRow, type MeetingRow, type NoticeRow, type RuleRow,
} from "./meeting-core";
import { signingPart } from "./meeting-signing";
import { DAY_TYPES, checkWindow, dayNumber, type DayType } from "./meeting-window";
import { buildRoll, localToday, need, seesFull, type StaffCtx } from "./store";
import { maskEmail, maskName } from "./vendor/masking";
import { paidOrder, useOrder } from "./orders";

const actorOf = (ctx: StaffCtx) => staffActor(ctx.env, ctx.email, ctx.role);
type Input = Record<string, unknown>;
const asInput = (v: unknown): Input => (v && typeof v === "object" && !Array.isArray(v) ? (v as Input) : {});

// ------------------------------------------------------------------------------------------------------------------ the rules of each kind of meeting
const DAY_TYPE_WORDS = { none: "Whole 24-hour days from the moment the notice is sent", calendar: "Calendar days", clear: "Clear days: the day the notice is sent and the day of the meeting do not count" } as const;
const viewRule = (r: RuleRow) => ({
  type: r.meeting_type, typeText: TYPE_WORDS[r.meeting_type], set: true, noticeDays: r.notice_days, noticeDaysMax: r.notice_days_max, dayType: r.day_type, dayTypeText: r.day_type === null ? DAY_TYPE_WORDS.none : DAY_TYPE_WORDS[r.day_type], quorumPercent: r.quorum_percent, clause: r.clause, adjournClause: r.adjourn_clause, renoticeDays: r.renotice_days ?? null, reconveneDays: r.reconvene_days ?? null, setAt: r.set_at,
  ...(r.quorum_basis !== undefined ? { quorumBasis: r.quorum_basis, repeatQuorumPercent: r.repeat_quorum_percent ?? null, fallbackMinPersons: r.fallback_min_persons ?? null, failureAction: r.failure_action ?? null, proceedWithoutQuorum: r.proceed_without_quorum === null || r.proceed_without_quorum === undefined ? null : r.proceed_without_quorum === 1 } : {}),
  quorumText: r.quorum_percent === 0 ? MSG.quorumNone : `${r.quorum_percent} percent of the homes that may attend`,
});
export const viewRuleOrNone = (r: RuleRow | null, type: string) => (r ? viewRule(r) : { type, typeText: TYPE_WORDS[type as keyof typeof TYPE_WORDS] ?? type, set: false });

export async function listRules(ctx: StaffCtx) {
  need(ctx, "view"); notErased(ctx.society);
  const rs = (await ctx.env.DB.prepare("SELECT * FROM mtg_rules WHERE society_id = ?").bind(ctx.society.id).all<RuleRow>()).results;
  return { rules: TYPES.map((t) => viewRuleOrNone(rs.find((x) => x.meeting_type === t) ?? null, t)) };
}

/** The notice period and the quorum of one kind of meeting, as the bye-laws say. Nothing is assumed: until the Organizer sets them, no notice can be sent for that kind. */
export async function setRule(ctx: StaffCtx, type: string, raw: unknown) {
  needMeet(ctx, "meetSetup"); notErased(ctx.society);
  const input = asInput(raw);
  const t = oneOf(type, TYPES, MSG.badType);
  const days = whole(input.noticeDays, 0, 365, MSG.badDays);
  const pct = whole(input.quorumPercent, 0, 100, MSG.badQuorum);
  // the window: both are optional, and an absent value is never filled in. No day type = the old count (24-hour days from now) and no latest day.
  const dayType = input.dayType === undefined || input.dayType === null ? null : oneOf(input.dayType, DAY_TYPES, MSG.badDayType);
  const maxDays = input.noticeDaysMax === undefined || input.noticeDaysMax === null ? null : whole(input.noticeDaysMax, 1, 3650, MSG.badMaxDays);
  if (maxDays !== null && dayType === null) throw new HttpError(400, MSG.maxNeedsDayType, "bad_day_type");
  if (maxDays !== null && maxDays < days) throw new HttpError(400, MSG.badMaxDays, "bad_number");
  const clause = words(input.clause, "the bylaw clause", 2, 200, true);
  const adjourn = words(input.adjournClause, "the rule for a meeting without a quorum", 2, 300, true);
  // MT-5: two more optional days, typed by the Organizer; absent = null = nothing is checked (as before). No number is written in the code.
  const renotice = input.renoticeDays === undefined || input.renoticeDays === null ? null : whole(input.renoticeDays, 0, 3650, MSG.badRenotice);
  const reconvene = input.reconveneDays === undefined || input.reconveneDays === null ? null : whole(input.reconveneDays, 0, 3650, MSG.badReconvene);
  // MT-3: five more optional values, typed by the Organizer; absent = null = nothing changes (as before). No law number is in the code.
  const basis = input.quorumBasis === undefined || input.quorumBasis === null ? null : oneOf(input.quorumBasis, ["head", "weight"] as const, MSG.badQuorumBasis);
  const repeatPct = input.repeatQuorumPercent === undefined || input.repeatQuorumPercent === null ? null : whole(input.repeatQuorumPercent, 0, 100, MSG.badRepeatQuorum);
  const fallbackMin = input.fallbackMinPersons === undefined || input.fallbackMinPersons === null ? null : whole(input.fallbackMinPersons, 1, 100000, MSG.badFallbackMin);
  const failureAction = input.failureAction === undefined || input.failureAction === null ? null : (words(input.failureAction, "the next step for a meeting without a quorum", 2, 300, true) || null);
  if (input.proceedWithoutQuorum !== undefined && input.proceedWithoutQuorum !== null && typeof input.proceedWithoutQuorum !== "boolean") throw new HttpError(400, MSG.badProceed, "bad_value");
  const proceed = typeof input.proceedWithoutQuorum === "boolean" ? (input.proceedWithoutQuorum ? 1 : 0) : null;
  if (proceed === 1 && failureAction === null) throw new HttpError(400, MSG.proceedNeedsAction, "bad_value");
  const newQuorum = basis !== null || repeatPct !== null || fallbackMin !== null || failureAction !== null || proceed !== null;
  const ready = await adjournTablesExist(ctx.env);
  const qReady = await quorumColsExist(ctx.env);
  if ((renotice !== null || reconvene !== null) && !ready) throw new HttpError(409, MSG.adjournNotReady, "not_ready");
  if (newQuorum && !qReady) throw new HttpError(409, MSG.quorumRulesNotReady, "not_ready");
  const owner = await pseudonym(ctx.env, ctx.email);
  // one upsert that names only the columns this database has (before migration 0025 or 0026 the older shape is used, as before)
  const cols: Array<[string, unknown]> = [["society_id", ctx.society.id], ["meeting_type", t], ["notice_days", days], ["notice_days_max", maxDays], ["day_type", dayType], ["quorum_percent", pct], ["clause", clause], ["adjourn_clause", adjourn]];
  if (ready) cols.push(["renotice_days", renotice], ["reconvene_days", reconvene]);
  if (qReady) cols.push(["quorum_basis", basis], ["repeat_quorum_percent", repeatPct], ["fallback_min_persons", fallbackMin], ["failure_action", failureAction], ["proceed_without_quorum", proceed]);
  cols.push(["set_by", owner], ["set_at", ctx.now]);
  const names = cols.map((c) => c[0]);
  const upsert = ctx.env.DB.prepare(`INSERT INTO mtg_rules (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")}) ON CONFLICT (society_id, meeting_type) DO UPDATE SET ${names.slice(2).map((n) => `${n} = excluded.${n}`).join(", ")}`).bind(...cols.map((c) => c[1]));
  const seq = await commit(ctx.env, ctx.society.id, [upsert],
    "meeting.rules_set", await actorOf(ctx), { type: t, noticeDays: days, noticeDaysMax: maxDays, dayType, quorumPercent: pct, ...(renotice !== null || reconvene !== null ? { renoticeDays: renotice, reconveneDays: reconvene } : {}), ...(newQuorum ? { quorumBasis: basis, repeatQuorumPercent: repeatPct, fallbackMinPersons: fallbackMin, failureAction: failureAction !== null, proceedWithoutQuorum: proceed === null ? null : proceed === 1 } : {}) }, ctx.now);
  return { rule: viewRule((await ruleOf(ctx.env, ctx.society.id, t))!), audit: seq };
}

// ------------------------------------------------------------------------------------------------------------------ the meeting
export async function createMeeting(ctx: StaffCtx, raw: unknown) {
  needMeet(ctx, "meetSetup"); notErased(ctx.society);
  const input = asInput(raw);
  const title = words(input.title, "the title", 2, 80);
  const type = oneOf(input.type, TYPES, MSG.badType);
  const mode = oneOf(input.mode, MODES, MSG.badMode);
  const place = words(input.place, "the place", 2, 120, true);
  const at = localToMs(String(input.startsAt ?? ""), tzOf(ctx.society)); if (at === null) throw new HttpError(400, MSG.badTime, "bad_time");
  const visibility = input.visibility === undefined ? "private" : oneOf(input.visibility, VISIBILITY, MSG.badVisibility);
  const session = input.attendanceSessionId === undefined || input.attendanceSessionId === null || input.attendanceSessionId === "" ? null : await linkable(ctx.env, ctx.society, input.attendanceSessionId, ctx.now);
  const pid = await pseudonym(ctx.env, ctx.email);
  const paid = await paidOrder(ctx, "meeting", "Each meeting needs its fee to be paid first. Nothing has been charged.");
  for (let attempt = 0; ; attempt++) {
    const id = uid("mtg");
    try {
      const seq = await commit(ctx.env, ctx.society.id, [
        ctx.env.DB.prepare("INSERT INTO mtg_meetings (id, society_id, number, title, meeting_type, starts_at, place, mode, status, visibility, attendance_session_id, notice_version, created_by, created_at) SELECT ?, ?, COALESCE(MAX(number), 0) + 1, ?, ?, ?, ?, ?, 'draft', ?, ?, 0, ?, ? FROM mtg_meetings WHERE society_id = ?")
          .bind(id, ctx.society.id, title, type, at, place, mode, visibility, session, pid, ctx.now, ctx.society.id),
        ...(paid ? useOrder(ctx.env, paid, id) : []),
      ], "meeting.created", await actorOf(ctx), { meeting: id, type, mode, visibility, linked: !!session }, ctx.now);
      return { meeting: viewMeeting(await meetingOf(ctx.env, ctx.society.id, id), tzOf(ctx.society)), audit: seq };
    } catch (e) {
      // two people creating a meeting at the same moment can pick the same number: the loser simply takes the next one
      if (attempt < 3 && /UNIQUE/i.test(String((e as Error)?.message ?? e)) && /mtg_meetings\.(society_id|number)/i.test(String((e as Error)?.message ?? e))) continue;
      throw e;
    }
  }
}

export async function listMeetings(ctx: StaffCtx) {
  need(ctx, "view"); notErased(ctx.society);
  const rs = (await ctx.env.DB.prepare("SELECT m.*, (SELECT COUNT(*) FROM mtg_items i WHERE i.meeting_id = m.id) AS items FROM mtg_meetings m WHERE m.society_id = ? ORDER BY m.starts_at DESC, m.number DESC LIMIT 200").bind(ctx.society.id).all<MeetingRow & { items: number }>()).results;
  return { meetings: rs.map((m) => ({ ...viewMeeting(m, tzOf(ctx.society)), agendaItems: m.items })) };
}

const viewNotice = (n: NoticeRow, tz: Tz) => {
  const snap = JSON.parse(n.snapshot_json) as { agenda?: unknown };
  return { version: n.version, kind: n.kind, issuedAt: n.issued_at, startsAt: msToLocal(n.starts_at, tz), requiredDays: n.required_days, requiredMaxDays: n.required_max_days, dayType: n.day_type, clause: n.clause, reason: n.reason, recipients: n.recipients, fingerprint: n.fingerprint, agenda: snap.agenda ?? [] };
};
const EVENT_WORDS: Record<string, string> = { opened: "Meeting opened", adjourned: "Meeting adjourned", resumed: "Meeting resumed", closed: "Meeting closed", point_of_order: "Point of order", notice_withdrawn: "Notice withdrawn" };
export const noticesOf = async (ctx: Pick<StaffCtx, "env">, meetingId: string) => (await ctx.env.DB.prepare("SELECT * FROM mtg_notices WHERE meeting_id = ? ORDER BY version").bind(meetingId).all<NoticeRow>()).results;
export const eventsOf = async (ctx: Pick<StaffCtx, "env">, meetingId: string) => (await ctx.env.DB.prepare("SELECT kind, text, ts FROM mtg_events WHERE meeting_id = ? ORDER BY id").bind(meetingId).all<{ kind: string; text: string; ts: number }>()).results;
export const viewEvents = (es: { kind: string; text: string; ts: number }[]) => es.map((e) => ({ kind: e.kind, kindText: EVENT_WORDS[e.kind] ?? e.kind, text: e.text, at: e.ts }));
export { viewNotice };

// ------------------------------------------------------------------------------------------------------------------ who was entitled to each notice, and the notice board
export interface Delivery { entitled: number; sent: number; failed: number; notAttempted: number }
const MAIL_WORDS: Record<string, string> = { sent: "Email sent", failed: "Email failed", not_attempted: "Not sent: Meetings does not send email yet" };
/** Counts only, for each notice version of a meeting. Safe for the public page: no name, no email address. */
export async function deliveryOf(env: Env, meetingId: string): Promise<Map<number, Delivery>> {
  const rs = (await env.DB.prepare("SELECT version, status, COUNT(*) AS n FROM mtg_notice_recipients WHERE meeting_id = ? GROUP BY version, status").bind(meetingId).all<{ version: number; status: string; n: number }>()).results;
  const out = new Map<number, Delivery>();
  for (const r of rs) {
    const d = out.get(r.version) ?? { entitled: 0, sent: 0, failed: 0, notAttempted: 0 };
    d.entitled += r.n; if (r.status === "sent") d.sent += r.n; else if (r.status === "failed") d.failed += r.n; else d.notAttempted += r.n;
    out.set(r.version, d);
  }
  return out;
}
export const noDelivery = (): Delivery => ({ entitled: 0, sent: 0, failed: 0, notAttempted: 0 });
interface PostRow { id: string; version: number; posted_on: string; by_email: string; recorded_at: number }
async function noticesWithRecord(ctx: StaffCtx, meetingId: string, tz: Tz, full: boolean) {
  const del = await deliveryOf(ctx.env, meetingId);
  const posts = (await ctx.env.DB.prepare("SELECT id, version, posted_on, by_email, recorded_at FROM mtg_notice_posts WHERE meeting_id = ? ORDER BY recorded_at, rowid").bind(meetingId).all<PostRow>()).results;
  return (await noticesOf(ctx, meetingId)).map((n) => ({
    ...viewNotice(n, tz), delivery: del.get(n.version) ?? noDelivery(),
    postedOnBoard: posts.filter((x) => x.version === n.version).map((x) => ({ postedOn: x.posted_on, recordedBy: full ? x.by_email : maskEmail(x.by_email), recordedAt: x.recorded_at })),
  }));
}

/** The people entitled to one notice version and what happened to the email for each. For the team only: the Organizer sees names and email addresses, a co-organizer sees them masked. */
export async function noticeRecipients(ctx: StaffCtx, meetingId: string, version?: unknown) {
  need(ctx, "view"); notErased(ctx.society);
  const m = await meetingOf(ctx.env, ctx.society.id, meetingId);
  const v = version === undefined || version === null || version === "" ? m.notice_version : Number(version);
  if (!Number.isInteger(v) || v < 1) throw new HttpError(404, MSG.notFound, "not_found");
  if (!(await ctx.env.DB.prepare("SELECT 1 AS x FROM mtg_notices WHERE meeting_id = ? AND version = ?").bind(m.id, v).first())) throw new HttpError(404, MSG.notFound, "not_found");
  const rows = (await ctx.env.DB.prepare("SELECT voter_id, status, at FROM mtg_notice_recipients WHERE meeting_id = ? AND version = ? ORDER BY id").bind(m.id, v).all<{ voter_id: string; status: string; at: number }>()).results;
  const roll = new Map((await buildRoll(ctx.env, ctx.society.id)).lines.map((l) => [l.voterId, l.row] as const));
  const full = seesFull(ctx);
  return {
    version: v, delivery: (await deliveryOf(ctx.env, m.id)).get(v) ?? noDelivery(),
    recipients: rows.map((r) => { const p = roll.get(r.voter_id); return { name: p ? (full ? p.name : maskName(p.name)) : "(no longer on the list)", email: p ? (full ? p.email : maskEmail(p.email)) : "", status: r.status, statusText: MAIL_WORDS[r.status] ?? r.status, at: r.at }; }),
  };
}

/** The Organizer records by hand that the notice was posted on the notice board: the date it went up, and who recorded it. The date is a date of the list's time zone; it cannot be in the future,
 *  before the notice was issued, or after the day of the meeting. Whether posting counts towards the notice is for the bye-laws (verify with a local lawyer); this only keeps the record. */
export async function recordNoticeBoard(ctx: StaffCtx, meetingId: string, raw: unknown) {
  needMeet(ctx, "meetSetup"); notErased(ctx.society);
  const input = asInput(raw);
  const on = typeof input.postedOn === "string" ? input.postedOn.trim() : "";
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(on);
  if (!d || new Date(Date.UTC(+d[1]!, +d[2]! - 1, +d[3]!)).toISOString().slice(0, 10) !== on) throw new HttpError(400, MSG.badPostedOn, "bad_date");
  const m = await meetingOf(ctx.env, ctx.society.id, meetingId);
  if (!["noticed", "open", "adjourned", "closed"].includes(m.status) || m.notice_version < 1) throw new HttpError(409, MSG.noNoticeVersion, "no_notice");
  const n = (await noticesOf(ctx, m.id)).find((x) => x.version === m.notice_version);
  if (!n || n.kind === "cancelled") throw new HttpError(409, MSG.noNoticeVersion, "no_notice");
  const tz = tzOf(ctx.society);
  if (on > localToday(ctx.now, tz)) throw new HttpError(400, MSG.postedFuture, "bad_date");
  if (on < localToday(n.issued_at, tz)) throw new HttpError(400, MSG.postedBeforeNotice, "bad_date");
  if (on > msToLocal(n.starts_at, tz).slice(0, 10)) throw new HttpError(400, MSG.postedAfterMeeting, "bad_date");
  const pid = await pseudonym(ctx.env, ctx.email), id = uid("ntp");
  const seq = await commit(ctx.env, ctx.society.id, [
    guardExists(ctx.env, MSG.conflict, "SELECT 1 FROM mtg_meetings WHERE id = ? AND notice_version = ? AND status IN ('noticed','open','adjourned','closed')", m.id, n.version),
    ctx.env.DB.prepare("INSERT INTO mtg_notice_posts (id, society_id, meeting_id, version, posted_on, by_pid, by_email, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(id, ctx.society.id, m.id, n.version, on, pid, ctx.email, ctx.now),
  ], "meeting.notice_posted", await actorOf(ctx), { meeting: m.id, version: n.version, postedOn: on, by: pid }, ctx.now);
  return { notices: await noticesWithRecord(ctx, m.id, tz, seesFull(ctx)), audit: seq };
}

// ------------------------------------------------------------------------------------------------------------------ the change log (public) and what happens to an open vote
const CHANGE_WORDS: Record<string, string> = { postponed: "Postponed to a new date", cancelled: "Canceled", adjourned: "Adjourned", resumed: "Resumed" };
/** Every change of date or state of a meeting, oldest first: old date, new date, reason, when. Postponing and cancelling come from the notices (they have always been kept there, so older meetings have them),
 *  adjourning and resuming from the change log table of migration 0025. No name and no email address: this is safe for the public page. */
export async function changeLogOf(env: Env, m: MeetingRow, tz: Tz) {
  const notices = (await env.DB.prepare("SELECT version, kind, issued_at, starts_at, reason FROM mtg_notices WHERE meeting_id = ? ORDER BY version").bind(m.id).all<{ version: number; kind: string; issued_at: number; starts_at: number; reason: string }>()).results;
  const out: { kind: string; kindText: string; oldDate: string | null; newDate: string | null; reason: string; at: number; sitting: number | null; votesVoided: number; order: number }[] = [];
  notices.forEach((n, i) => {
    if (n.kind === "postponed") out.push({ kind: "postponed", kindText: CHANGE_WORDS.postponed!, oldDate: i > 0 ? msToLocal(notices[i - 1]!.starts_at, tz) : null, newDate: msToLocal(n.starts_at, tz), reason: n.reason, at: n.issued_at, sitting: null, votesVoided: 0, order: n.version });
    else if (n.kind === "cancelled") out.push({ kind: "cancelled", kindText: CHANGE_WORDS.cancelled!, oldDate: msToLocal(n.starts_at, tz), newDate: null, reason: n.reason, at: n.issued_at, sitting: null, votesVoided: 0, order: n.version });
  });
  if (await adjournTablesExist(env)) {
    const rs = (await env.DB.prepare("SELECT id, kind, old_at, new_at, reason, sitting, votes_voided, at FROM mtg_changes WHERE meeting_id = ? ORDER BY id").bind(m.id).all<{ id: number; kind: string; old_at: number; new_at: number | null; reason: string; sitting: number; votes_voided: number; at: number }>()).results;
    for (const r of rs) out.push({ kind: r.kind, kindText: CHANGE_WORDS[r.kind] ?? r.kind, oldDate: msToLocal(r.old_at, tz), newDate: r.new_at === null ? null : msToLocal(r.new_at, tz), reason: r.reason, at: r.at, sitting: r.sitting, votesVoided: r.votes_voided, order: 1_000_000 + r.id });
  }
  // a draft that was cancelled never had a notice, so it is not here: nothing was announced; the signed log has it
  return out.sort((a, b) => a.at - b.at || a.order - b.order).map(({ order: _o, ...x }) => x);
}

/** The statements that end an open vote of this meeting with no count: the vote is voided, and its motion (with the pending amendments) is withdrawn so nothing is left half done.
 *  They go first in the batch of every change that makes a meeting stop being open or changes its date; the database refuses such a change while a vote is still open (trigger trg_mtg_meetings_no_open_vote). */
async function endOpenVotes(ctx: StaffCtx, meetingId: string, pid: string): Promise<{ stmts: D1Stmt[]; ended: { motion: string; n: number; cast: number }[] }> {
  if (!(await voteTablesExist(ctx.env))) return { stmts: [], ended: [] };
  const open = (await ctx.env.DB.prepare("SELECT v.motion_id AS motion, x.number AS n, (SELECT COUNT(*) FROM mtg_vote_cast c WHERE c.motion_id = v.motion_id) AS cast FROM mtg_votes v JOIN mtg_motions x ON x.id = v.motion_id WHERE v.meeting_id = ? AND v.state = 'open'").bind(meetingId).all<{ motion: string; n: number; cast: number }>()).results;
  const voided = "SELECT motion_id FROM mtg_votes WHERE meeting_id = ? AND state = 'void' AND closed_at = ? AND closed_by = ?";
  return {
    ended: open,
    stmts: [
      ctx.env.DB.prepare("UPDATE mtg_votes SET state = 'void', closed_by = ?, closed_at = ? WHERE meeting_id = ? AND state = 'open'").bind(pid, ctx.now, meetingId),
      ctx.env.DB.prepare(`UPDATE mtg_motions SET status = 'withdrawn', withdrawn_reason = ?, closed_at = ? WHERE meeting_id = ? AND status = 'moved' AND (id IN (${voided}) OR amends_motion_id IN (${voided}))`)
        .bind("The vote was ended without a count because the meeting stopped being open. The motion must be moved again.", ctx.now, meetingId, meetingId, ctx.now, pid, meetingId, ctx.now, pid),
    ],
  };
}

/** One meeting for the team: the facts, the rule that applies, the agenda, the officers, every notice, what happened in the room, and the quorum as it stands. */
export async function showMeeting(ctx: StaffCtx, id: string) {
  need(ctx, "view"); notErased(ctx.society);
  const m = await meetingOf(ctx.env, ctx.society.id, id);
  const tz = tzOf(ctx.society);
  const rule = await ruleOf(ctx.env, ctx.society.id, m.meeting_type);
  const full = seesFull(ctx);
  const quorum = await quorumOf(ctx.env, ctx.society, m, rule, ctx.now);
  return {
    meeting: viewMeeting(m, tz), rule: viewRuleOrNone(rule, m.meeting_type),
    agenda: (await itemsOf(ctx.env, m.id)).map((i, k) => viewItem(i, k + 1)),
    people: (await peopleOf(ctx.env, m.id)).map((p) => viewPerson(p, full)),
    notices: await noticesWithRecord(ctx, m.id, tz, full),
    events: viewEvents(await eventsOf(ctx, m.id)), quorum, changes: await changeLogOf(ctx.env, m, tz),
    ...await signingPart(ctx, m),
  };
}

/** Title, kind, date, place and mode can change only while no notice is out. Who may read the page and the linked attendance session can change until the meeting is closed. */
export async function patchMeeting(ctx: StaffCtx, id: string, raw: unknown) {
  needMeet(ctx, "meetSetup"); notErased(ctx.society);
  const input = asInput(raw);
  const m = await meetingOf(ctx.env, ctx.society.id, id);
  const sets: string[] = [], binds: unknown[] = [], fields: string[] = [];
  const touchesFixed = ["title", "type", "mode", "place", "startsAt"].some((k) => input[k] !== undefined);
  if (touchesFixed && m.status !== "draft") throw new HttpError(409, MSG.agendaFixed, "fixed");
  if (input.title !== undefined) { sets.push("title = ?"); binds.push(words(input.title, "the title", 2, 80)); fields.push("title"); }
  if (input.type !== undefined) { sets.push("meeting_type = ?"); binds.push(oneOf(input.type, TYPES, MSG.badType)); fields.push("type"); }
  if (input.mode !== undefined) { sets.push("mode = ?"); binds.push(oneOf(input.mode, MODES, MSG.badMode)); fields.push("mode"); }
  if (input.place !== undefined) { sets.push("place = ?"); binds.push(words(input.place, "the place", 2, 120, true)); fields.push("place"); }
  if (input.startsAt !== undefined) { const at = localToMs(String(input.startsAt), tzOf(ctx.society)); if (at === null) throw new HttpError(400, MSG.badTime, "bad_time"); sets.push("starts_at = ?"); binds.push(at); fields.push("startsAt"); }
  if (input.visibility !== undefined) { sets.push("visibility = ?"); binds.push(oneOf(input.visibility, VISIBILITY, MSG.badVisibility)); fields.push("visibility"); }
  if (input.attendanceSessionId !== undefined) {
    if (m.status === "closed" || m.status === "cancelled") throw new HttpError(409, MSG.closedFixed, "closed");
    if (typeof input.attendanceSessionId === "string" && input.attendanceSessionId !== "" && (await adjournTablesExist(ctx.env))) await freshForSitting(ctx.env, m, input.attendanceSessionId.slice(0, 60).trim()); // the database refuses it too
    sets.push("attendance_session_id = ?"); binds.push(input.attendanceSessionId === null || input.attendanceSessionId === "" ? null : await linkable(ctx.env, ctx.society, input.attendanceSessionId, ctx.now)); fields.push("attendanceSessionId");
  }
  if (!sets.length) throw new HttpError(400, MSG.noChange, "no_change");
  const seq = await commit(ctx.env, ctx.society.id, [
    ctx.env.DB.prepare(`UPDATE mtg_meetings SET ${sets.join(", ")} WHERE id = ? AND status = ?`).bind(...binds, m.id, m.status), guardChanged(ctx.env, MSG.conflict),
  ], "meeting.updated", await actorOf(ctx), { meeting: m.id, fields }, ctx.now);
  return { meeting: viewMeeting(await meetingOf(ctx.env, ctx.society.id, m.id), tzOf(ctx.society)), audit: seq };
}

// ------------------------------------------------------------------------------------------------------------------ the agenda (fixed once a notice is out)
const MAX_ITEMS = 100;
export async function addItem(ctx: StaffCtx, meetingId: string, raw: unknown) {
  needMeet(ctx, "meetSetup"); notErased(ctx.society);
  const input = asInput(raw);
  const m = await meetingOf(ctx.env, ctx.society.id, meetingId);
  if (m.status !== "draft") throw new HttpError(409, MSG.agendaFixed, "fixed");
  const title = words(input.title, "the title", 2, 120);
  const note = words(input.note, "the note", 2, 1000, true);
  const kind = oneOf(input.kind, ITEM_KINDS, MSG.badKind);
  const minutes = input.minutes === undefined || input.minutes === null ? null : whole(input.minutes, 1, 600, MSG.badMinutes);
  const n = (await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM mtg_items WHERE meeting_id = ?").bind(m.id).first<{ n: number }>())?.n ?? 0;
  if (n >= MAX_ITEMS) throw new HttpError(409, MSG.tooManyItems, "too_many");
  const id = uid("itm");
  const seq = await commit(ctx.env, ctx.society.id, [
    guardExists(ctx.env, MSG.agendaFixed, "SELECT 1 FROM mtg_meetings WHERE id = ? AND status = 'draft'", m.id),
    ctx.env.DB.prepare("INSERT INTO mtg_items (id, society_id, meeting_id, position, title, note, kind, minutes, created_by, created_at) SELECT ?, ?, ?, COALESCE(MAX(position), 0) + 1, ?, ?, ?, ?, ?, ? FROM mtg_items WHERE meeting_id = ?")
      .bind(id, ctx.society.id, m.id, title, note, kind, minutes, await pseudonym(ctx.env, ctx.email), ctx.now, m.id),
  ], "meeting.item_added", await actorOf(ctx), { meeting: m.id, item: id, kind }, ctx.now);
  const items = await itemsOf(ctx.env, m.id);
  return { agenda: items.map((i, k) => viewItem(i, k + 1)), audit: seq };
}

export async function editItem(ctx: StaffCtx, meetingId: string, itemId: string, raw: unknown) {
  needMeet(ctx, "meetSetup"); notErased(ctx.society);
  const input = asInput(raw);
  const m = await meetingOf(ctx.env, ctx.society.id, meetingId);
  if (m.status !== "draft") throw new HttpError(409, MSG.agendaFixed, "fixed");
  const sets: string[] = [], binds: unknown[] = [], fields: string[] = [];
  if (input.title !== undefined) { sets.push("title = ?"); binds.push(words(input.title, "the title", 2, 120)); fields.push("title"); }
  if (input.note !== undefined) { sets.push("note = ?"); binds.push(words(input.note, "the note", 2, 1000, true)); fields.push("note"); }
  if (input.kind !== undefined) { sets.push("kind = ?"); binds.push(oneOf(input.kind, ITEM_KINDS, MSG.badKind)); fields.push("kind"); }
  if (input.minutes !== undefined) { sets.push("minutes = ?"); binds.push(input.minutes === null ? null : whole(input.minutes, 1, 600, MSG.badMinutes)); fields.push("minutes"); }
  if (!sets.length) throw new HttpError(400, MSG.noChange, "no_change");
  if (!(await ctx.env.DB.prepare("SELECT 1 AS x FROM mtg_items WHERE id = ? AND meeting_id = ?").bind(String(itemId).slice(0, 60), m.id).first())) throw new HttpError(404, MSG.notFound, "not_found");
  const seq = await commit(ctx.env, ctx.society.id, [
    guardExists(ctx.env, MSG.agendaFixed, "SELECT 1 FROM mtg_meetings WHERE id = ? AND status = 'draft'", m.id),
    ctx.env.DB.prepare(`UPDATE mtg_items SET ${sets.join(", ")} WHERE id = ? AND meeting_id = ?`).bind(...binds, String(itemId).slice(0, 60), m.id), guardChanged(ctx.env, MSG.notFound),
  ], "meeting.item_changed", await actorOf(ctx), { meeting: m.id, item: String(itemId).slice(0, 60), fields }, ctx.now);
  return { agenda: (await itemsOf(ctx.env, m.id)).map((i, k) => viewItem(i, k + 1)), audit: seq };
}

export async function removeItem(ctx: StaffCtx, meetingId: string, itemId: string) {
  needMeet(ctx, "meetSetup"); notErased(ctx.society);
  const m = await meetingOf(ctx.env, ctx.society.id, meetingId);
  if (m.status !== "draft") throw new HttpError(409, MSG.agendaFixed, "fixed");
  if (!(await ctx.env.DB.prepare("SELECT 1 AS x FROM mtg_items WHERE id = ? AND meeting_id = ?").bind(String(itemId).slice(0, 60), m.id).first())) throw new HttpError(404, MSG.notFound, "not_found");
  const seq = await commit(ctx.env, ctx.society.id, [
    guardExists(ctx.env, MSG.agendaFixed, "SELECT 1 FROM mtg_meetings WHERE id = ? AND status = 'draft'", m.id),
    ctx.env.DB.prepare("DELETE FROM mtg_items WHERE id = ? AND meeting_id = ?").bind(String(itemId).slice(0, 60), m.id), guardChanged(ctx.env, MSG.notFound),
  ], "meeting.item_removed", await actorOf(ctx), { meeting: m.id, item: String(itemId).slice(0, 60) }, ctx.now);
  return { agenda: (await itemsOf(ctx.env, m.id)).map((i, k) => viewItem(i, k + 1)), audit: seq };
}

// ------------------------------------------------------------------------------------------------------------------ the notice
/** Everything a notice states, exactly as sent. Its SHA-256 is the notice's fingerprint, so the agenda and date can be proven later. */
function snapshotOf(m: MeetingRow, items: ItemRow[], rule: RuleRow, version: number, startsAt: number, place: string, mode: string) {
  return {
    version, meeting: { number: m.number, title: m.title, type: m.meeting_type, startsAt, place, mode }, requiredDays: rule.notice_days, clause: rule.clause,
    ...(rule.day_type ? { dayType: rule.day_type, requiredMaxDays: rule.notice_days_max } : {}), // only a notice made under a rule with a day type states them, so an older notice's fingerprint can still be recomputed
    agenda: items.map((i, k) => ({ n: k + 1, title: i.title, note: i.note, kind: i.kind, minutes: i.minutes })),
  };
}
const agendaKey = (items: ItemRow[]) => items.map((i) => [i.id, i.position, i.title, i.note, i.kind, i.minutes ?? ""].join("|")).join("\n");
const AGENDA_KEY_SQL = "SELECT 1 WHERE COALESCE((SELECT group_concat(x, char(10)) FROM (SELECT id || '|' || position || '|' || title || '|' || note || '|' || kind || '|' || COALESCE(minutes, '') AS x FROM mtg_items WHERE meeting_id = ? ORDER BY position, id)), '') = ?";
/** The people entitled to a notice: everyone on the roll now who has an email address. Read only through the list's own roll function. */
const recipientsOf = async (ctx: StaffCtx) => (await buildRoll(ctx.env, ctx.society.id)).lines.filter((l) => l.row.email).map((l) => l.voterId);
/** One row per entitled person for this notice version, written in the same batch as the notice. Meetings sends no email today, so every row says "not attempted". */
function recipientStmts(ctx: StaffCtx, meetingId: string, version: number, voterIds: string[]): D1Stmt[] {
  const out: D1Stmt[] = [];
  for (let i = 0; i < voterIds.length; i += 15) {
    const part = voterIds.slice(i, i + 15);
    out.push(ctx.env.DB.prepare(`INSERT INTO mtg_notice_recipients (society_id, meeting_id, version, voter_id, status, at) VALUES ${part.map(() => "(?, ?, ?, ?, 'not_attempted', ?)").join(", ")}`).bind(...part.flatMap((v) => [ctx.society.id, meetingId, version, v, ctx.now])));
  }
  return out;
}
const windowOf = (rule: RuleRow) => ({ minDays: rule.notice_days, maxDays: rule.notice_days_max, dayType: rule.day_type as DayType | null });

/** The bye-laws' notice window. With no day type (an older rule) it is the old count: whole 24-hour days from the moment the notice is sent. With a day type it is counted on the dates of the list's own time zone,
 *  and a latest day may apply. A notice outside the window is refused with the earliest and the latest allowed date. The same check runs for a first notice, a new version and a postponement. */
function checkNoticePeriod(ctx: StaffCtx, rule: RuleRow, startsAt: number) {
  const v = checkWindow(windowOf(rule), ctx.now, startsAt, tzOf(ctx.society));
  if (!v.ok) throw new HttpError(409, v.message, v.code);
}

export async function issueNotice(ctx: StaffCtx, meetingId: string) {
  needMeet(ctx, "meetSetup"); notErased(ctx.society);
  const m = await meetingOf(ctx.env, ctx.society.id, meetingId);
  if (m.status === "noticed") throw new HttpError(409, MSG.alreadyNoticed, "already_noticed");
  if (m.status !== "draft") throw new HttpError(409, MSG.notDraft, "not_draft");
  const rule = await ruleOf(ctx.env, ctx.society.id, m.meeting_type);
  if (!rule) throw new HttpError(409, MSG.noRule, "no_rule");
  const items = await itemsOf(ctx.env, m.id);
  if (!items.length) throw new HttpError(400, MSG.noAgenda, "no_agenda");
  checkNoticePeriod(ctx, rule, m.starts_at);
  const roll = await recipientsOf(ctx), recipients = roll.length;
  if (!recipients) throw new HttpError(409, MSG.noRecipients, "no_recipients");
  const version = m.notice_version + 1;
  const snap = snapshotOf(m, items, rule, version, m.starts_at, m.place, m.mode);
  const fp = await fingerprintOf(snap);
  const id = uid("ntc");
  const seq = await commit(ctx.env, ctx.society.id, [
    guardExists(ctx.env, MSG.conflict, AGENDA_KEY_SQL, m.id, agendaKey(items)), // the agenda is exactly the one the notice states
    ctx.env.DB.prepare("UPDATE mtg_meetings SET status = 'noticed', notice_version = ? WHERE id = ? AND status = 'draft' AND notice_version = ?").bind(version, m.id, m.notice_version), guardChanged(ctx.env, MSG.conflict),
    ctx.env.DB.prepare("INSERT INTO mtg_notices (id, society_id, meeting_id, version, kind, issued_at, issued_by, starts_at, required_days, required_max_days, day_type, clause, reason, snapshot_json, fingerprint, recipients) VALUES (?, ?, ?, ?, 'notice', ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?)")
      .bind(id, ctx.society.id, m.id, version, ctx.now, await pseudonym(ctx.env, ctx.email), m.starts_at, rule.notice_days, rule.notice_days_max, rule.day_type, rule.clause, JSON.stringify(snap), fp, recipients),
    ...recipientStmts(ctx, m.id, version, roll),
  ], "meeting.notice_issued", await actorOf(ctx), { meeting: m.id, version, kind: "notice", startsAt: m.starts_at, requiredDays: rule.notice_days, requiredMaxDays: rule.notice_days_max, dayType: rule.day_type, items: items.length, recipients, mail: "not_attempted", fingerprint: fp }, ctx.now);
  return { notice: viewNotice((await noticesOf(ctx, m.id)).find((n) => n.version === version)!, tzOf(ctx.society)), meeting: viewMeeting(await meetingOf(ctx.env, ctx.society.id, m.id), tzOf(ctx.society)), audit: seq };
}

/** Take the notice back so the date, place or agenda can change. The notice stays in the record, and so does the reason; the next notice is a new version. */
export async function withdrawNotice(ctx: StaffCtx, meetingId: string, raw: unknown) {
  needMeet(ctx, "meetSetup"); notErased(ctx.society);
  const reason = words(asInput(raw).reason, "the reason", 3, 200);
  const m = await meetingOf(ctx.env, ctx.society.id, meetingId);
  if (m.status !== "noticed") throw new HttpError(409, MSG.notNoticed, "not_noticed");
  const pid = await pseudonym(ctx.env, ctx.email);
  const seq = await commit(ctx.env, ctx.society.id, [
    ctx.env.DB.prepare("UPDATE mtg_meetings SET status = 'draft' WHERE id = ? AND status = 'noticed'").bind(m.id), guardChanged(ctx.env, MSG.conflict),
    ctx.env.DB.prepare("INSERT INTO mtg_events (society_id, meeting_id, kind, text, ts, by_pid) VALUES (?, ?, 'notice_withdrawn', ?, ?, ?)").bind(ctx.society.id, m.id, reason, ctx.now, pid),
  ], "meeting.notice_withdrawn", await actorOf(ctx), { meeting: m.id, version: m.notice_version, reason }, ctx.now);
  return { meeting: viewMeeting(await meetingOf(ctx.env, ctx.society.id, m.id), tzOf(ctx.society)), audit: seq };
}

/** A new date (and, if the Organizer says so, a new place) for a meeting whose notice is out. It is a new notice, and the notice period is checked again from now. */
export async function postponeMeeting(ctx: StaffCtx, meetingId: string, raw: unknown) {
  needMeet(ctx, "meetSetup"); notErased(ctx.society);
  const input = asInput(raw);
  const reason = words(input.reason, "the reason", 3, 200);
  const m = await meetingOf(ctx.env, ctx.society.id, meetingId);
  if (m.status !== "noticed") throw new HttpError(409, MSG.cannotPostpone, "cannot_postpone");
  const at = localToMs(String(input.startsAt ?? ""), tzOf(ctx.society)); if (at === null) throw new HttpError(400, MSG.badTime, "bad_time");
  if (at === m.starts_at) throw new HttpError(400, MSG.samePostpone, "same_time");
  const place = input.place === undefined || input.place === null ? m.place : words(input.place, "the place", 2, 120, true);
  const rule = await ruleOf(ctx.env, ctx.society.id, m.meeting_type); if (!rule) throw new HttpError(409, MSG.noRule, "no_rule");
  checkNoticePeriod(ctx, rule, at);
  const items = await itemsOf(ctx.env, m.id);
  const roll = await recipientsOf(ctx), recipients = roll.length;
  const version = m.notice_version + 1;
  const snap = snapshotOf(m, items, rule, version, at, place, m.mode);
  const fp = await fingerprintOf(snap);
  const ov = await endOpenVotes(ctx, m.id, await pseudonym(ctx.env, ctx.email)); // no vote can be open before a meeting opens; the statement is here, and the database says so too
  const seq = await commit(ctx.env, ctx.society.id, [
    ...ov.stmts,
    ctx.env.DB.prepare("UPDATE mtg_meetings SET starts_at = ?, place = ?, notice_version = ? WHERE id = ? AND status = 'noticed' AND notice_version = ?").bind(at, place, version, m.id, m.notice_version), guardChanged(ctx.env, MSG.conflict),
    ctx.env.DB.prepare("INSERT INTO mtg_notices (id, society_id, meeting_id, version, kind, issued_at, issued_by, starts_at, required_days, required_max_days, day_type, clause, reason, snapshot_json, fingerprint, recipients) VALUES (?, ?, ?, ?, 'postponed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(uid("ntc"), ctx.society.id, m.id, version, ctx.now, await pseudonym(ctx.env, ctx.email), at, rule.notice_days, rule.notice_days_max, rule.day_type, rule.clause, reason, JSON.stringify(snap), fp, recipients),
    ...recipientStmts(ctx, m.id, version, roll),
  ], "meeting.postponed", await actorOf(ctx), { meeting: m.id, version, kind: "postponed", from: m.starts_at, startsAt: at, requiredDays: rule.notice_days, requiredMaxDays: rule.notice_days_max, dayType: rule.day_type, recipients, mail: "not_attempted", reason, fingerprint: fp, ...(ov.ended.length ? { votesEnded: ov.ended.length } : {}) }, ctx.now);
  return { notice: viewNotice((await noticesOf(ctx, m.id)).find((n) => n.version === version)!, tzOf(ctx.society)), meeting: viewMeeting(await meetingOf(ctx.env, ctx.society.id, m.id), tzOf(ctx.society)), audit: seq };
}

/** Cancel a meeting that has not started. If a notice is out, the cancellation is itself a notice with the reason; a draft is simply marked cancelled. */
export async function cancelMeeting(ctx: StaffCtx, meetingId: string, raw: unknown) {
  needMeet(ctx, "meetSetup"); notErased(ctx.society);
  const reason = words(asInput(raw).reason, "the reason", 3, 200);
  const m = await meetingOf(ctx.env, ctx.society.id, meetingId);
  if (m.status !== "draft" && m.status !== "noticed") throw new HttpError(409, MSG.cannotCancel, "cannot_cancel");
  const ov = await endOpenVotes(ctx, m.id, await pseudonym(ctx.env, ctx.email));
  const stmts: D1Stmt[] = [...ov.stmts];
  let version = m.notice_version, fp: string | null = null, recipients = 0, roll: string[] = [];
  if (m.status === "noticed") {
    const rule = await ruleOf(ctx.env, ctx.society.id, m.meeting_type);
    const items = await itemsOf(ctx.env, m.id);
    version = m.notice_version + 1; roll = await recipientsOf(ctx); recipients = roll.length;
    const snap = { ...snapshotOf(m, items, rule ?? { notice_days: 0, clause: "" } as RuleRow, version, m.starts_at, m.place, m.mode), requiredDays: null as number | null, cancelled: true };
    fp = await fingerprintOf(snap);
    stmts.push(
      ctx.env.DB.prepare("UPDATE mtg_meetings SET status = 'cancelled', notice_version = ? WHERE id = ? AND status = 'noticed' AND notice_version = ?").bind(version, m.id, m.notice_version), guardChanged(ctx.env, MSG.conflict),
      ctx.env.DB.prepare("INSERT INTO mtg_notices (id, society_id, meeting_id, version, kind, issued_at, issued_by, starts_at, required_days, clause, reason, snapshot_json, fingerprint, recipients) VALUES (?, ?, ?, ?, 'cancelled', ?, ?, ?, NULL, '', ?, ?, ?, ?)")
        .bind(uid("ntc"), ctx.society.id, m.id, version, ctx.now, await pseudonym(ctx.env, ctx.email), m.starts_at, reason, JSON.stringify(snap), fp, recipients),
      ...recipientStmts(ctx, m.id, version, roll),
    );
  } else {
    stmts.push(ctx.env.DB.prepare("UPDATE mtg_meetings SET status = 'cancelled' WHERE id = ? AND status = 'draft'").bind(m.id), guardChanged(ctx.env, MSG.conflict));
  }
  const seq = await commit(ctx.env, ctx.society.id, stmts, "meeting.cancelled", await actorOf(ctx), { meeting: m.id, from: m.status, version, recipients, reason, fingerprint: fp, ...(ov.ended.length ? { votesEnded: ov.ended.length } : {}) }, ctx.now);
  return { meeting: viewMeeting(await meetingOf(ctx.env, ctx.society.id, m.id), tzOf(ctx.society)), audit: seq };
}

// ------------------------------------------------------------------------------------------------------------------ the officers and the names at the end
/** The chair, the secretary and the timekeeper of one meeting. A name given again replaces the earlier one; the change stays in the signed log. */
export async function setRoles(ctx: StaffCtx, meetingId: string, raw: unknown) {
  needMeet(ctx, "meetSetup"); notErased(ctx.society);
  const input = asInput(raw);
  const m = await meetingOf(ctx.env, ctx.society.id, meetingId);
  if (m.status === "closed" || m.status === "cancelled") throw new HttpError(409, MSG.closedFixed, "closed");
  const stmts: D1Stmt[] = [guardExists(ctx.env, MSG.closedFixed, "SELECT 1 FROM mtg_meetings WHERE id = ? AND status NOT IN ('closed','cancelled')", m.id)];
  const log: Record<string, string | null> = {};
  const pid = await pseudonym(ctx.env, ctx.email);
  for (const role of ["chair", "secretary", "timekeeper"] as const) {
    if (input[role] === undefined) continue;
    stmts.push(ctx.env.DB.prepare("DELETE FROM mtg_people WHERE meeting_id = ? AND role = ?").bind(m.id, role));
    if (input[role] === null) { if (role !== "timekeeper") throw new HttpError(400, MSG.badPeople, "bad_people"); log[role] = null; continue; }
    const p = person(input[role], role);
    stmts.push(ctx.env.DB.prepare("INSERT INTO mtg_people (society_id, meeting_id, role, name, email, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(ctx.society.id, m.id, role, p.name, p.email, pid, ctx.now));
    log[role] = await pseudonym(ctx.env, p.email);
  }
  if (Object.keys(log).length === 0) throw new HttpError(400, MSG.noChange, "no_change");
  const seq = await commit(ctx.env, ctx.society.id, stmts, "meeting.roles_set", await actorOf(ctx), { meeting: m.id, ...log }, ctx.now);
  return { people: (await peopleOf(ctx.env, m.id)).map((p) => viewPerson(p, seesFull(ctx))), audit: seq };
}

const ADDABLE = ["observer", "validated_by", "supervised_by"] as const;
/** Observers, and at the end of the meeting the names of who validated and who supervised it. Names are added, never removed. */
export async function addPerson(ctx: StaffCtx, meetingId: string, raw: unknown) {
  needMeet(ctx, "meetSetup"); notErased(ctx.society);
  const input = asInput(raw);
  const role = oneOf(input.role, ADDABLE, MSG.badRole);
  const m = await meetingOf(ctx.env, ctx.society.id, meetingId);
  if (m.status === "cancelled" || m.status === "draft") throw new HttpError(409, MSG.notRunning, "not_running");
  if (role !== "observer" && m.status !== "closed") throw new HttpError(409, MSG.signoffAfterClose, "not_closed");
  const p = person(input, role === "observer" ? "observer" : role === "validated_by" ? "person who validated the meeting" : "person who supervised the meeting");
  const n = (await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM mtg_people WHERE meeting_id = ? AND role = ?").bind(m.id, role).first<{ n: number }>())?.n ?? 0;
  if (n >= 20) throw new HttpError(409, MSG.tooManyPeople, "too_many");
  const seq = await commit(ctx.env, ctx.society.id, [
    ctx.env.DB.prepare("INSERT OR IGNORE INTO mtg_people (society_id, meeting_id, role, name, email, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(ctx.society.id, m.id, role, p.name, p.email, await pseudonym(ctx.env, ctx.email), ctx.now),
    guardChanged(ctx.env, MSG.personDone),
  ], "meeting.person_added", await actorOf(ctx), { meeting: m.id, role, person: await pseudonym(ctx.env, p.email) }, ctx.now);
  return { people: (await peopleOf(ctx.env, m.id)).map((x) => viewPerson(x, seesFull(ctx))), audit: seq };
}

// ------------------------------------------------------------------------------------------------------------------ the run of the meeting
const haveRole = async (ctx: StaffCtx, meetingId: string, role: string) => !!(await ctx.env.DB.prepare("SELECT 1 AS x FROM mtg_people WHERE meeting_id = ? AND role = ?").bind(meetingId, role).first());
const eventStmt = (ctx: StaffCtx, meetingId: string, kind: string, text: string, pid: string) => ctx.env.DB.prepare("INSERT INTO mtg_events (society_id, meeting_id, kind, text, ts, by_pid) VALUES (?, ?, ?, ?, ?, ?)").bind(ctx.society.id, meetingId, kind, text, ctx.now, pid);

/** Open the meeting. Not before the time in the notice, and only once the chair and the secretary are named. The quorum gates decisions, not the opening. */
export async function startMeeting(ctx: StaffCtx, meetingId: string) {
  needMeet(ctx, "meetRun"); notErased(ctx.society);
  const m = await meetingOf(ctx.env, ctx.society.id, meetingId);
  if (m.status !== "noticed") throw new HttpError(409, MSG.notNoticed, "not_noticed");
  if (ctx.now < m.starts_at) throw new HttpError(409, MSG.tooEarlyToOpen, "too_early");
  if (!(await haveRole(ctx, m.id, "chair")) || !(await haveRole(ctx, m.id, "secretary"))) throw new HttpError(409, MSG.needOfficers, "need_officers");
  const pid = await pseudonym(ctx.env, ctx.email);
  const rule = await ruleOf(ctx.env, ctx.society.id, m.meeting_type);
  // MT-3: a quorum by weight reads the newest final voter list, pinned now so it cannot change under the meeting. No final list = the meeting is not opened on that rule.
  let pin: string | null = null;
  if (rule?.quorum_basis === "weight" && (await quorumColsExist(ctx.env))) {
    pin = (await ctx.env.DB.prepare("SELECT id FROM publications WHERE society_id = ? AND kind = 'frozen' ORDER BY seq DESC LIMIT 1").bind(ctx.society.id).first<{ id: string }>())?.id ?? null;
    if (!pin) throw new HttpError(409, MSG.weightNoList, "no_final_list");
  }
  const seq = await commit(ctx.env, ctx.society.id, [
    ctx.env.DB.prepare("UPDATE mtg_meetings SET status = 'open', opened_at = ? WHERE id = ? AND status = 'noticed'").bind(ctx.now, m.id), guardChanged(ctx.env, MSG.conflict),
    ...(pin ? [ctx.env.DB.prepare("UPDATE mtg_meetings SET quorum_pub_id = ? WHERE id = ? AND quorum_pub_id IS NULL").bind(pin, m.id)] : []),
    eventStmt(ctx, m.id, "opened", "", pid),
  ], "meeting.opened", await actorOf(ctx), { meeting: m.id, version: m.notice_version, ...(pin ? { quorumList: pin } : {}) }, ctx.now);
  const fresh = await meetingOf(ctx.env, ctx.society.id, m.id);
  return { meeting: viewMeeting(fresh, tzOf(ctx.society)), quorum: await quorumOf(ctx.env, ctx.society, fresh, rule, ctx.now), audit: seq };
}

/** The new date of an adjourned sitting, checked against the Organizer's own rule days (if any) with the same day logic as the notice window. Nothing is assumed: with no rule days the date only has to be in the future. */
function checkAdjournDate(ctx: StaffCtx, rule: RuleRow | null, at: number) {
  const tz = tzOf(ctx.society);
  if (at <= ctx.now) throw new HttpError(400, MSG.newDateFuture, "bad_time");
  const w = (minDays: number) => ({ minDays, maxDays: null, dayType: (rule?.day_type ?? null) as DayType | null });
  if (rule?.renotice_days != null) {
    const v = checkWindow(w(rule.renotice_days), ctx.now, at, tz);
    if (!v.ok) throw new HttpError(409, `The new date is too soon after the adjournment. The rule for this kind of meeting needs at least ${rule.renotice_days} day${rule.renotice_days === 1 ? "" : "s"} of notice of the new date after an adjournment (${rule.day_type === "clear" ? "clear days" : rule.day_type === "calendar" ? "calendar days" : "whole 24-hour days"}). The earliest allowed date is ${localText(v.earliest, tz)} (${localZone(v.earliest, tz)}). Please pick a later date.`, "short_notice");
  }
  if (rule?.reconvene_days != null) {
    const v = checkWindow(w(rule.reconvene_days), ctx.now, at, tz);
    if (!v.ok) throw new HttpError(409, `The new date is too soon for holding the meeting again. The rule for this kind of meeting needs at least ${rule.reconvene_days} day${rule.reconvene_days === 1 ? "" : "s"} between the adjournment and the next sitting. The earliest allowed date is ${localText(v.earliest, tz)} (${localZone(v.earliest, tz)}). Please pick a later date.`, "short_notice");
  }
}

/** Adjourn an open meeting. The reason is written down. A new date may be given: it is checked against the rule days the Organizer typed (if any), and it goes into the public change log.
 *  A vote that is open at that moment is ended with no count and the motion is withdrawn, and the answer, the signed log and the change log say so. */
export async function adjournMeeting(ctx: StaffCtx, meetingId: string, raw: unknown) {
  needMeet(ctx, "meetRun"); notErased(ctx.society);
  const input = asInput(raw);
  const reason = words(input.reason, "the reason", 3, 200);
  const m = await meetingOf(ctx.env, ctx.society.id, meetingId);
  if (m.status !== "open") throw new HttpError(409, MSG.notOpen, "not_open");
  const ready = await adjournTablesExist(ctx.env);
  let to: number | null = null;
  if (input.startsAt !== undefined && input.startsAt !== null && input.startsAt !== "") {
    if (!ready) throw new HttpError(409, MSG.adjournNotReady, "not_ready");
    to = localToMs(String(input.startsAt), tzOf(ctx.society)); if (to === null) throw new HttpError(400, MSG.badTime, "bad_time");
    checkAdjournDate(ctx, await ruleOf(ctx.env, ctx.society.id, m.meeting_type), to);
  }
  const pid = await pseudonym(ctx.env, ctx.email);
  const ov = await endOpenVotes(ctx, m.id, pid);
  const sitting = m.sitting ?? 1;
  const seq = await commit(ctx.env, ctx.society.id, [
    ...ov.stmts,
    ctx.env.DB.prepare(ready ? "UPDATE mtg_meetings SET status = 'adjourned', adjourned_to = ? WHERE id = ? AND status = 'open'" : "UPDATE mtg_meetings SET status = 'adjourned' WHERE id = ? AND status = 'open'").bind(...(ready ? [to, m.id] : [m.id])), guardChanged(ctx.env, MSG.conflict), eventStmt(ctx, m.id, "adjourned", reason, pid),
    ...(ready ? [ctx.env.DB.prepare("INSERT INTO mtg_changes (society_id, meeting_id, kind, old_at, new_at, reason, sitting, votes_voided, at, by_pid) VALUES (?, ?, 'adjourned', ?, ?, ?, ?, ?, ?, ?)").bind(ctx.society.id, m.id, m.starts_at, to, reason, sitting, ov.ended.length, ctx.now, pid)] : []),
  ], "meeting.adjourned", await actorOf(ctx), { meeting: m.id, reason, ...(ready ? { sitting, newDate: to } : {}), ...(ov.ended.length ? { votesEnded: ov.ended.map((e) => ({ motion: e.motion, n: e.n, cast: e.cast })), voteCounted: false } : {}) }, ctx.now);
  return {
    meeting: viewMeeting(await meetingOf(ctx.env, ctx.society.id, m.id), tzOf(ctx.society)), audit: seq,
    ...(ov.ended.length ? { voteEnded: { motions: ov.ended.map((e) => e.n), counted: false, notice: MSG.voteVoided } } : {}),
  };
}

/** For a sitting after the first, only an attendance session that never belonged to this meeting at an earlier sitting and was created after the latest resume may be linked.
 *  The creation time is read from this database's own session row (the signed counts of the separate Attendance service carry no creation time, so for a later sitting such a session cannot be checked and is refused).
 *  A session created in the same millisecond as the resume counts as new only if its row came after every session that existed at the resume. Sitting 1 is not touched. */
async function freshForSitting(env: Env, m: MeetingRow, sid: string) {
  if ((m.sitting ?? 1) <= 1) return;
  if ((await env.DB.prepare("SELECT 1 AS x FROM mtg_session_links WHERE meeting_id = ? AND attendance_session_id = ? AND sitting < ?").bind(m.id, sid, m.sitting).first())
    || (await env.DB.prepare("SELECT 1 AS x FROM mtg_sittings WHERE meeting_id = ? AND attendance_session_id = ? AND sitting < ?").bind(m.id, sid, m.sitting).first())) throw new HttpError(409, MSG.sessionUsedEarlier, "session_used");
  const s = serviceTouched(env) ? null : await attendance.sessionBirth(env, m.society_id, sid);
  if (!s) { if (serviceTouched(env)) throw new HttpError(409, MSG.sessionNotCheckable, "session_not_checkable"); return; } // an unknown session is refused by linkable() with its own answer
  if (m.sessions_from_at == null || m.sessions_from_rowid == null || s.createdAt < m.sessions_from_at || s.row <= m.sessions_from_rowid) throw new HttpError(409, MSG.sessionNotNew, "session_not_new");
}

/** Resume an adjourned meeting as the next sitting. The reason is written down and goes into the public change log. If the Organizer typed a rule for holding a meeting again, the day must be on or after the earliest allowed date;
 *  a meeting adjourned to a date cannot resume before that date. The attendance of the earlier sitting is set aside: the next sitting needs its own attendance session, and the earlier one can never be linked again. */
export async function resumeMeeting(ctx: StaffCtx, meetingId: string, raw: unknown) {
  needMeet(ctx, "meetRun"); notErased(ctx.society);
  const reason = words(asInput(raw).reason, "the reason", 3, 200);
  const m = await meetingOf(ctx.env, ctx.society.id, meetingId);
  if (m.status !== "adjourned") throw new HttpError(409, MSG.notAdjourned, "not_adjourned");
  const ready = await adjournTablesExist(ctx.env);
  const tz = tzOf(ctx.society);
  if (ready) {
    if (m.adjourned_to != null && dayNumber(ctx.now, tz) < dayNumber(m.adjourned_to, tz)) throw new HttpError(409, `${MSG.tooEarlyToResume} The date is ${whenWords(m.adjourned_to, tz)}.`, "too_early");
    const rule = await ruleOf(ctx.env, ctx.society.id, m.meeting_type);
    const when = (await ctx.env.DB.prepare("SELECT ts FROM mtg_events WHERE meeting_id = ? AND kind = 'adjourned' ORDER BY id DESC LIMIT 1").bind(m.id).first<{ ts: number }>())?.ts ?? null;
    if (rule?.reconvene_days != null && when !== null) {
      const v = checkWindow({ minDays: rule.reconvene_days, maxDays: null, dayType: rule.day_type as DayType | null }, when, ctx.now, tz);
      if (!v.ok) throw new HttpError(409, `It is too soon to hold the meeting again. The rule for this kind of meeting needs at least ${rule.reconvene_days} day${rule.reconvene_days === 1 ? "" : "s"} between the adjournment and the next sitting. The earliest allowed date is ${localText(v.earliest, tz)} (${localZone(v.earliest, tz)}).`, "short_notice");
    }
  }
  const pid = await pseudonym(ctx.env, ctx.email);
  const sitting = m.sitting ?? 1;
  const seq = await commit(ctx.env, ctx.society.id, ready ? [
    guardExists(ctx.env, MSG.conflict, "SELECT 1 FROM mtg_meetings WHERE id = ? AND status = 'adjourned' AND sitting = ?", m.id, sitting),
    ctx.env.DB.prepare("INSERT OR IGNORE INTO mtg_sittings (meeting_id, society_id, sitting, attendance_session_id, recorded_at) SELECT id, society_id, sitting, attendance_session_id, ? FROM mtg_meetings WHERE id = ? AND status = 'adjourned' AND attendance_session_id IS NOT NULL").bind(ctx.now, m.id),
    ctx.env.DB.prepare("INSERT OR IGNORE INTO mtg_session_links (meeting_id, society_id, attendance_session_id, sitting) SELECT id, society_id, attendance_session_id, sitting FROM mtg_meetings WHERE id = ? AND status = 'adjourned' AND attendance_session_id IS NOT NULL").bind(m.id),
    ctx.env.DB.prepare(`UPDATE mtg_meetings SET status = 'open', sitting = sitting + 1, attendance_session_id = NULL, adjourned_to = NULL, sessions_from_at = ?, sessions_from_rowid = ${attendance.NEWEST_SESSION_ROW_SQL} WHERE id = ? AND status = 'adjourned' AND sitting = ?`).bind(ctx.now, m.id, sitting), guardChanged(ctx.env, MSG.conflict),
    eventStmt(ctx, m.id, "resumed", reason, pid),
    ctx.env.DB.prepare("INSERT INTO mtg_changes (society_id, meeting_id, kind, old_at, new_at, reason, sitting, votes_voided, at, by_pid) VALUES (?, ?, 'resumed', ?, ?, ?, ?, 0, ?, ?)").bind(ctx.society.id, m.id, m.adjourned_to ?? m.starts_at, ctx.now, reason, sitting + 1, ctx.now, pid),
  ] : [
    ctx.env.DB.prepare("UPDATE mtg_meetings SET status = 'open' WHERE id = ? AND status = 'adjourned'").bind(m.id), guardChanged(ctx.env, MSG.conflict), eventStmt(ctx, m.id, "resumed", reason, pid),
  ], "meeting.resumed", await actorOf(ctx), { meeting: m.id, reason, ...(ready ? { sitting: sitting + 1 } : {}) }, ctx.now);
  return {
    meeting: viewMeeting(await meetingOf(ctx.env, ctx.society.id, m.id), tz), audit: seq,
    ...(ready ? { attendance: { fresh: true, notice: MSG.attendanceFresh } } : {}),
  };
}

/** Close the meeting. Every motion must have its result or its withdrawal first, so nothing is left hanging. */
export async function closeMeeting(ctx: StaffCtx, meetingId: string) {
  needMeet(ctx, "meetSetup"); notErased(ctx.society);
  const m = await meetingOf(ctx.env, ctx.society.id, meetingId);
  if (m.status !== "open" && m.status !== "adjourned") throw new HttpError(409, MSG.notRunning, "not_running");
  const pid = await pseudonym(ctx.env, ctx.email);
  const seq = await commit(ctx.env, ctx.society.id, [
    guardExists(ctx.env, MSG.openMotions, "SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM mtg_motions WHERE meeting_id = ? AND status = 'moved')", m.id),
    ctx.env.DB.prepare("UPDATE mtg_meetings SET status = 'closed', closed_at = ? WHERE id = ? AND status IN ('open','adjourned')").bind(ctx.now, m.id), guardChanged(ctx.env, MSG.conflict), eventStmt(ctx, m.id, "closed", "", pid),
  ], "meeting.closed", await actorOf(ctx), { meeting: m.id }, ctx.now);
  return { meeting: viewMeeting(await meetingOf(ctx.env, ctx.society.id, m.id), tzOf(ctx.society)), audit: seq };
}

/** A point of order raised in the meeting, logged with the time. */
export async function pointOfOrder(ctx: StaffCtx, meetingId: string, raw: unknown) {
  needMeet(ctx, "meetRun"); notErased(ctx.society);
  const text = words(asInput(raw).text, "the point of order", 3, 300);
  const m = await meetingOf(ctx.env, ctx.society.id, meetingId);
  if (m.status !== "open") throw new HttpError(409, MSG.notOpen, "not_open");
  const pid = await pseudonym(ctx.env, ctx.email);
  const seq = await commit(ctx.env, ctx.society.id, [
    guardExists(ctx.env, MSG.notOpen, "SELECT 1 FROM mtg_meetings WHERE id = ? AND status = 'open'", m.id), eventStmt(ctx, m.id, "point_of_order", text, pid),
  ], "meeting.point_of_order", await actorOf(ctx), { meeting: m.id, length: text.length }, ctx.now);
  return { events: viewEvents(await eventsOf(ctx, m.id)), audit: seq };
}
