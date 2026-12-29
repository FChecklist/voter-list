// Shared pieces of the Meetings product: the kinds and words, the database rows, small checks on what people type, loaders, the quorum, and the way a meeting is shown.
// Meetings reads Attendance only through attendance.publicSession (its public counts). It never reads the attendance tables.
import * as attendance from "./attendance";
import { failure, parseRef, readCounts, serviceTouched } from "./attendance-service";
import { HttpError } from "./auth";
import type { Env } from "./db";
import { msToLocal, noContactDetails } from "./lists";
import { MSG } from "./meeting-messages";
import type { SocietyRow, StaffCtx } from "./store";
import { cleanEmail, squeeze } from "./text";
import { tzLabel, type Tz } from "./tz";
import { maskEmail, maskName } from "./vendor/masking";
import { canonical } from "./vendor/canonical";
import { sha256Hex } from "./vendor/crypto";

export const DAY = 86_400_000;
export const TYPES = ["annual", "special", "committee", "emergency"] as const;
export type MType = (typeof TYPES)[number];
export const TYPE_WORDS: Record<MType, string> = { annual: "Annual meeting", special: "Special meeting", committee: "Committee meeting", emergency: "Emergency meeting" };
export const MODES = ["in_person", "online", "offline"] as const;
export type Mode = (typeof MODES)[number];
export const MODE_WORDS: Record<Mode, string> = { in_person: "In person", online: "Online", offline: "Offline" };
export const VISIBILITY = ["private", "notice", "all"] as const;
export const ITEM_KINDS = ["information", "decision"] as const;
export const MAJORITY = ["simple", "two_thirds", "three_quarters"] as const;
export type Majority = (typeof MAJORITY)[number];
export const MAJORITY_WORDS: Record<Majority, string> = { simple: "More votes for than against", two_thirds: "Two thirds of those voting", three_quarters: "Three quarters of those voting" };
export const METHODS = ["show_of_hands", "online", "secret_ballot", "by_list_rule"] as const;
export type Method = (typeof METHODS)[number];
export const METHOD_WORDS: Record<Method, string> = { show_of_hands: "Show of hands", online: "Online vote", secret_ballot: "Secret ballot", by_list_rule: "By the rule of the list" };
export type Status = "draft" | "noticed" | "open" | "adjourned" | "closed" | "cancelled";
export const STATUS_WORDS: Record<Status, string> = { draft: "Draft: no notice sent yet", noticed: "Notice sent", open: "Open", adjourned: "Adjourned", closed: "Closed", cancelled: "Canceled" };
export const SINGLE_ROLES = ["chair", "secretary", "timekeeper"] as const;

export interface MeetingRow { id: string; society_id: string; number: number; title: string; meeting_type: MType; starts_at: number; place: string; mode: Mode; status: Status; visibility: "private" | "notice" | "all"; attendance_session_id: string | null; notice_version: number; sitting?: number; adjourned_to?: number | null; sessions_from_at?: number | null; sessions_from_rowid?: number | null; quorum_pub_id?: string | null; opened_at: number | null; closed_at: number | null; created_by: string; created_at: number }
export interface RuleRow { society_id: string; meeting_type: MType; notice_days: number; quorum_percent: number; clause: string; adjourn_clause: string; notice_days_max: number | null; day_type: "calendar" | "clear" | null; renotice_days?: number | null; reconvene_days?: number | null; quorum_basis?: "head" | "weight" | null; repeat_quorum_percent?: number | null; fallback_min_persons?: number | null; failure_action?: string | null; proceed_without_quorum?: number | null; set_by: string; set_at: number }
export interface ItemRow { id: string; society_id: string; meeting_id: string; position: number; title: string; note: string; kind: "information" | "decision"; minutes: number | null; created_by: string; created_at: number }
export interface NoticeRow { id: string; society_id: string; meeting_id: string; version: number; kind: "notice" | "postponed" | "cancelled"; issued_at: number; issued_by: string; starts_at: number; required_days: number | null; clause: string; reason: string; snapshot_json: string; fingerprint: string; recipients: number; required_max_days: number | null; day_type: "calendar" | "clear" | null }
export interface PersonRow { society_id: string; meeting_id: string; role: string; name: string; email: string; added_by: string; added_at: number }
export interface Person { name: string; email: string }

/** Control characters are removed before anything else is looked at. */
export const noControls = (v: unknown) => String(v ?? "").replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, "");

/** Spaces and tabs taken off the end of every line, in one pass. The pattern it replaces (a run of spaces or tabs followed by a line break, global) read to the end of a long run of spaces for every space in it:
 *  time grew with the SQUARE of the run (100,000 spaces took 8 seconds, the 12 MB a request may hold, hours). The text it gives is the same. */
export function trimLineEnds(s: string): string {
  const lines = s.split("\n");
  for (let i = 0; i < lines.length - 1; i++) { const l = lines[i]!; let e = l.length; while (e > 0 && (l.charCodeAt(e - 1) === 32 || l.charCodeAt(e - 1) === 9)) e--; if (e < l.length) lines[i] = l.slice(0, e); }
  return lines.join("\n");
}

/** Longer text with paragraphs (minutes): line breaks stay, control characters go, no phone numbers or email addresses, and more than one blank line is squeezed. */
export function longText(v: unknown, what: string, min: number, max: number): string {
  const t = trimLineEnds(noControls(v)).replace(/\n{3,}/g, "\n\n").trim();
  if (t.length < min || t.length > max) throw new HttpError(400, `Please write ${what} in ${min} to ${max} letters.`, "bad_text");
  noContactDetails(t, what);
  return t;
}
/** Free text: control characters out, white space squeezed, no phone numbers or email addresses, and a length rule that says how to fix it. */
export function words(v: unknown, what: string, min: number, max: number, optional = false): string {
  const t = squeeze(noControls(v));
  if (!t && optional) return "";
  if (t.length < min || t.length > max) throw new HttpError(400, `Please write ${what} in ${min} to ${max} letters.`, "bad_text");
  noContactDetails(t, what);
  return t;
}
/** One of the allowed values, or a clear refusal. An unknown value is never turned into a default. */
export function oneOf<T extends string>(v: unknown, list: readonly T[], msg: string): T {
  if (typeof v !== "string" || !(list as readonly string[]).includes(v)) throw new HttpError(400, msg, "bad_value");
  return v as T;
}
/** A whole number inside a range. A number written as text is refused, not guessed. */
export function whole(v: unknown, min: number, max: number, msg: string): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < min || v > max) throw new HttpError(400, msg, "bad_number");
  return v;
}
/** A person who is not necessarily on the list (an officer, a counter, an observer): a name and an email address. */
export function person(v: unknown, what: string): Person {
  const o = (v && typeof v === "object" && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
  const name = words(o.name, `the name of the ${what}`, 2, 60);
  const em = cleanEmail(String(o.email ?? ""));
  if (!em.ok) throw new HttpError(400, `Please type a proper email address for the ${what}.`, "bad_email");
  return { name, email: em.value };
}
export const notErased = (s: SocietyRow) => { if (s.erased_at) throw new HttpError(410, MSG.erased, "erased"); };

/** Meetings stay dark until the owner switches them on: every Meetings address answers "not found" unless MEETINGS_ENABLED is "1", exactly as an address that does not exist would. */
export const meetingsOn = (env: Env): boolean => env.MEETINGS_ENABLED === "1";
export function gate(env: Env): void { if (!meetingsOn(env)) throw new HttpError(404, MSG.notFound, "not_found"); }

/** What each role may do in Meetings. It is kept in this product's own file, so the shared permission table of the list stays as it is. The Organizer sets the rules, sends notices and approves; a co-organizer also runs the meeting. */
const MEET_CAN = { meetSetup: ["organizer"], meetRun: ["organizer", "host"] } as const;
export function needMeet(ctx: Pick<StaffCtx, "role">, action: keyof typeof MEET_CAN): void {
  if (!(MEET_CAN[action] as readonly string[]).includes(ctx.role)) throw new HttpError(403, "This role cannot do this. Please ask the Organizer.", "forbidden");
}
export const tzText = (tz: Tz) => tzLabel(tz);
export const fingerprintOf = (v: unknown): Promise<string> => sha256Hex(canonical(v));

export async function meetingOf(env: Env, societyId: string, id: string): Promise<MeetingRow> {
  const m = await env.DB.prepare("SELECT * FROM mtg_meetings WHERE society_id = ? AND id = ?").bind(societyId, String(id).slice(0, 60)).first<MeetingRow>();
  if (!m) throw new HttpError(404, MSG.notFound, "not_found");
  return m;
}
export async function ruleOf(env: Env, societyId: string, type: string): Promise<RuleRow | null> {
  return env.DB.prepare("SELECT * FROM mtg_rules WHERE society_id = ? AND meeting_type = ?").bind(societyId, type).first<RuleRow>();
}
export async function itemsOf(env: Env, meetingId: string): Promise<ItemRow[]> {
  return (await env.DB.prepare("SELECT * FROM mtg_items WHERE meeting_id = ? ORDER BY position, id").bind(meetingId).all<ItemRow>()).results;
}
export async function peopleOf(env: Env, meetingId: string): Promise<PersonRow[]> {
  return (await env.DB.prepare("SELECT * FROM mtg_people WHERE meeting_id = ? ORDER BY role, added_at, email").bind(meetingId).all<PersonRow>()).results;
}

/** An attendance session of this same list, checked through Attendance's public function. A session of another list answers "not found". */
export async function linkable(env: Env, society: SocietyRow, id: unknown, now: number = Date.now()): Promise<string> {
  const sid = String(id ?? "").slice(0, 60);
  if (serviceTouched(env)) { // the separate Attendance service is set up (or half set up): its signed counts decide, this database's Attendance tables are not asked
    const v = await readCounts(env, sid, now);
    if (!v.ok) throw v.kind === "missing" ? new HttpError(404, MSG.noSession, "no_session") : failure(v);
    return sid.trim();
  }
  try { await attendance.publicSession(env, society, sid); }
  catch (e) { if (e instanceof HttpError && e.status === 404) throw new HttpError(404, MSG.noSession, "no_session"); throw e; }
  return sid;
}

/** The words before the next step the Organizer wrote (kept out of the message list: it is the start of a sentence, not a message). */
export const FAILURE_NEXT = "The next step written by the Organizer:";
export interface Quorum {
  ruleSet: boolean; percent: number | null; linked: boolean; eligible: number; present: number; required: number; met: boolean; words: string;
  // MT-3. Present only when the Organizer typed any of the new quorum values; a rule without them gives exactly the shape above.
  basis?: "head" | "weight"; unit?: "people" | "thousandths"; sitting?: number; source?: "rule" | "repeat_percent" | "fallback"; heads?: number; fallbackMin?: number | null;
  failureAction?: string | null; mayProceedWithoutQuorum?: boolean; doubt?: boolean;
}
/** Whole people or whole thousandths needed: the percent of the total rounded UP, and at least 1 when a percent is asked. Integer arithmetic only (no fractions), so the boundary is exact. */
export const requiredOf = (total: number, percent: number): number => (percent === 0 ? 0 : Math.max(1, Number((BigInt(total) * BigInt(percent) + 99n) / 100n))); // BigInt: a large weight stays exact, the product is never rounded as a float
const hasQuorumRules = (r: RuleRow) => r.quorum_basis != null || r.repeat_quorum_percent != null || r.fallback_min_persons != null || r.failure_action != null || r.proceed_without_quorum != null;
const milliText = (n: number) => `${Math.floor(n / 1000)}.${String(n % 1000).padStart(3, "0")}`;

/** Code may be deployed a moment before migration 0026 is applied (the new quorum settings). Until then nothing about them is read or written, and the older Meetings features and the erasing of a list go on working.
 *  A positive answer is remembered for that database; a negative one is asked again every time. */
const quorumColsSeen = new WeakSet<object>();
export async function quorumColsExist(env: Env): Promise<boolean> {
  if (quorumColsSeen.has(env.DB)) return true;
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM pragma_table_info('mtg_rules') WHERE name IN ('quorum_basis', 'repeat_quorum_percent', 'fallback_min_persons', 'failure_action', 'proceed_without_quorum')").first<{ n: number }>();
  if ((r?.n ?? 0) === 5) quorumColsSeen.add(env.DB);
  return quorumColsSeen.has(env.DB);
}

/** A home counts once towards a quorum, however many of its people may attend or are present (the owner's rule, 29 Dec 2026). Null when the session is not in this database
 *  (a session of the separate Attendance service, which gives only a count of people). */
export async function homeCounts(env: Env, society: SocietyRow, sessionId: string): Promise<{ eligible: number; present: number } | null> {
  const here = await attendance.presentPeople(env, society.id, sessionId);
  if (here === null) return null;
  const eligible = society.erased_at ? [] : await attendance.eligibleLines(env, society.id);
  return { eligible: new Set(eligible.map((l) => l.row.unitKey)).size, present: new Set(here.map((p) => p.unitKey)).size };
}

/** The weight of the homes present now, from the final voter list pinned when the meeting opened. The total is the weight of every line of that list that may vote; the present weight is the weight of the lines of the people marked present in the linked session
 *  (a person is matched to a line by flat key and email address; a line counts once, and a person who matches no line adds nothing, so the figure can only be too low, never too high). Thousandths. A string is the plain reason there is no figure. */
async function weightedCounts(env: Env, society: SocietyRow, m: MeetingRow): Promise<{ eligible: number; present: number } | string> {
  if (!m.quorum_pub_id) return MSG.weightNoPin;
  const pub = await env.DB.prepare("SELECT weight_mode FROM publications WHERE id = ? AND society_id = ? AND kind = 'frozen'").bind(m.quorum_pub_id, society.id).first<{ weight_mode: "equal" | "unequal" }>();
  if (!pub) return MSG.weightNoPin;
  const rows = (await env.DB.prepare("SELECT id, unit_key AS unitKey, lower(email) AS email, weight_milli AS w FROM publication_rows WHERE publication_id = ? AND society_id = ? AND is_voter = 1 AND can_vote = 1 ORDER BY seq, id").bind(m.quorum_pub_id, society.id).all<{ id: number; unitKey: string; email: string; w: number }>()).results;
  const weight = (w: number) => (pub.weight_mode === "unequal" ? w : 1000);
  const here = await attendance.presentPeople(env, society.id, m.attendance_session_id!);
  if (here === null) return MSG.weightNoSession;
  const byKey = new Map<string, typeof rows>();
  for (const r of rows) { const k = `${r.unitKey}\u0000${r.email}`; const l = byKey.get(k); if (l) l.push(r); else byKey.set(k, [r]); }
  // one weight for each home, also where two of its people are authorized (their lines carry the home's weight)
  const homes = new Map<string, number>(); for (const r of rows) if (!homes.has(r.unitKey)) homes.set(r.unitKey, weight(r.w));
  const claimed = new Set<string>(); let present = 0;
  for (const p of here) { const line = byKey.get(`${p.unitKey}\u0000${p.email}`)?.[0]; if (line && !claimed.has(line.unitKey)) { claimed.add(line.unitKey); present += homes.get(line.unitKey)!; } }
  return { eligible: [...homes.values()].reduce((a, w) => a + w, 0), present };
}

/** The quorum for a meeting, as of now: the rule of its kind and the attendance of the linked session (which, for a sitting after the first, is that sitting's own: see MT-5).
 *  Without the new settings the rule counts people from the public counts, exactly as before. With them (all typed by the Organizer): the basis may be the weight on the pinned final list; a sitting after the first may use its own percent;
 *  a fallback minimum of people present can meet the quorum of such a sitting. */
export async function quorumOf(env: Env, society: SocietyRow, m: MeetingRow, rule: RuleRow | null, now: number = Date.now()): Promise<Quorum> {
  if (!rule) return { ruleSet: false, percent: null, linked: !!m.attendance_session_id, eligible: 0, present: 0, required: 0, met: false, words: MSG.noQuorumRule };
  const extra = hasQuorumRules(rule);
  const sitting = m.sitting ?? 1;
  const repeat = sitting > 1 && rule.repeat_quorum_percent != null;
  const p = repeat ? rule.repeat_quorum_percent! : rule.quorum_percent;
  const basis: "head" | "weight" = rule.quorum_basis === "weight" ? "weight" : "head";
  const fb = sitting > 1 ? rule.fallback_min_persons ?? null : null;
  const dress = (q: Quorum, source: "rule" | "repeat_percent" | "fallback" = repeat ? "repeat_percent" : "rule", heads: number = q.present, doubt = false): Quorum => !extra ? q : {
    ...q, basis, unit: basis === "weight" ? "thousandths" : "people", sitting, source, heads, fallbackMin: fb, failureAction: rule.failure_action ?? null, mayProceedWithoutQuorum: rule.proceed_without_quorum === 1, ...(doubt ? { doubt: true } : {}),
  };
  if (!m.attendance_session_id) return dress({ ruleSet: true, percent: p, linked: false, eligible: 0, present: 0, required: 0, met: p === 0, words: p === 0 ? MSG.quorumNone : MSG.needAttendance }, undefined, 0);
  if (p === 0 && basis === "weight") { // no quorum is asked, so no weight is read and none is made up (the weight figures stay 0); the people present are still counted, because the typed counts are held to them
    let here: number;
    if (serviceTouched(env)) {
      const v = await readCounts(env, m.attendance_session_id, now);
      if (!v.ok) return dress({ ruleSet: true, percent: p, linked: true, eligible: 0, present: 0, required: 0, met: false, words: v.text }, undefined, 0, true); // as for a head rule: the link cannot be checked, so no figure and no quorum
      here = v.value.counts.present;
    } else {
      const k = (await attendance.publicSession(env, society, m.attendance_session_id)).body.session.counts;
      here = (await homeCounts(env, society, m.attendance_session_id))?.present ?? k.present;
    }
    return dress({ ruleSet: true, percent: p, linked: true, eligible: 0, present: 0, required: 0, met: true, words: MSG.quorumNone }, undefined, here);
  }
  let c: { eligible: number; present: number }, heads: number;
  if (serviceTouched(env)) { // signed counts from the separate service; any doubt = no figure and no quorum (met stays false, even for a rule that asks for 0 percent, because the link cannot be checked)
    const v = await readCounts(env, m.attendance_session_id, now);
    if (!v.ok) return dress({ ruleSet: true, percent: p, linked: true, eligible: 0, present: 0, required: 0, met: false, words: v.text }, undefined, 0, true);
    if (basis === "weight") return dress({ ruleSet: true, percent: p, linked: true, eligible: 0, present: 0, required: 0, met: false, words: MSG.weightNeedsLocal }, undefined, v.value.counts.present, true);
    // that service counts people on its own list and says nothing about homes, so no percent quorum is worked out from it (a home counts once).
    // The earlier count of people stays reachable only for the tests of that service on a developer machine, like the earlier ways of voting (voting-rule.ts).
    if (p > 0 && !(env.TEST_MODE === "1" && env.LEGACY_VOTING === "1")) return dress({ ruleSet: true, percent: p, linked: true, eligible: 0, present: 0, required: 0, met: false, words: MSG.homesNeedLocal }, undefined, v.value.counts.present, true);
    c = v.value.counts; heads = c.present;
  } else {
    const k = (await attendance.publicSession(env, society, m.attendance_session_id)).body.session.counts; // the answer is { body: { list, session }, personal } since attendance 0.3.3
    c = (await homeCounts(env, society, m.attendance_session_id)) ?? k; heads = c.present;
    if (basis === "weight") {
      const w = await weightedCounts(env, society, m);
      if (typeof w === "string") return dress({ ruleSet: true, percent: p, linked: true, eligible: 0, present: 0, required: 0, met: false, words: w }, undefined, heads, true);
      c = w;
    }
  }
  const required = requiredOf(c.eligible, p);
  let met = c.present >= required, source: "rule" | "repeat_percent" | "fallback" = repeat ? "repeat_percent" : "rule";
  const verdict = () => (met ? "The quorum is met." : "The quorum is not met.");
  let words = p === 0 ? MSG.quorumNone
    : basis === "weight" ? `Quorum: ${p} percent of the ${milliText(c.eligible)} total weight of the final list, which is ${milliText(required)}. Present now: ${milliText(c.present)}. ${verdict()}`
    : `Quorum: ${p} percent of the ${c.eligible} homes that may attend, which is ${required}. Present now: ${c.present}. ${verdict()}`;
  if (!met && fb !== null && heads >= fb) { met = true; source = "fallback"; words = `${words.replace(" The quorum is not met.", "")} The fallback minimum written by the Organizer for a sitting after the first is ${fb} ${fb === 1 ? "home" : "homes"}, and ${heads} ${heads === 1 ? "is" : "are"} present, so the quorum is met on that minimum.`; }
  return dress({ ruleSet: true, percent: p, linked: true, eligible: c.eligible, present: c.present, required, met, words }, source, heads);
}
/** A refusal for a missing quorum, with the failure action the Organizer wrote (when there is one) and the reminder to check the legal effect. */
export function refuseNoQuorum(q: Pick<Quorum, "ruleSet" | "linked" | "failureAction">): HttpError {
  const base = !q.ruleSet ? MSG.noQuorumRule : !q.linked ? MSG.needAttendance : MSG.noQuorum;
  return new HttpError(409, q.failureAction ? `${base} ${FAILURE_NEXT} ${q.failureAction} ${MSG.verifyLawyer}` : base, "no_quorum");
}
/** True when the quorum is not met but the Organizer wrote, expressly, that business may go on without one. A doubt about the figure (a service that cannot be read, a missing list) never allows it. */
export const mayGoOn = (q: Pick<Quorum, "met" | "ruleSet" | "mayProceedWithoutQuorum" | "doubt">): boolean => !q.met && q.ruleSet && q.mayProceedWithoutQuorum === true && q.doubt !== true;
/** What the bye-laws allow when there is no quorum. The text is the Organizer's own, from the quorum settings; the system adds nothing. */
export const noQuorumNext = (rule: RuleRow | null) => ({
  options: [
    { action: "adjourn", text: "Adjourn the meeting and write the reason." },
    { action: "hold_again", text: rule?.adjourn_clause ? `Hold the meeting again as the bylaws say: ${rule.adjourn_clause}` : "Hold the meeting again as the bylaws allow. The Organizer can write that rule in the quorum settings." },
    ...(rule?.failure_action ? [{ action: "failure_action", text: `${FAILURE_NEXT} ${rule.failure_action} ${MSG.verifyLawyer}` }] : []),
  ],
});

export const viewMeeting = (m: MeetingRow, tz: Tz) => ({
  id: m.id, number: m.number, title: m.title, type: m.meeting_type, typeText: TYPE_WORDS[m.meeting_type], startsAt: msToLocal(m.starts_at, tz), timeZone: tzText(tz), place: m.place,
  mode: m.mode, modeText: MODE_WORDS[m.mode], status: m.status, statusText: STATUS_WORDS[m.status], visibility: m.visibility, attendanceSessionId: m.attendance_session_id,
  noticeVersion: m.notice_version, openedAt: m.opened_at, closedAt: m.closed_at,
  sitting: m.sitting ?? 1, sittingText: `Sitting ${m.sitting ?? 1}`, adjournedTo: m.adjourned_to ? msToLocal(m.adjourned_to, tz) : null,
});
export const ROLE_WORDS: Record<string, string> = { chair: "Chair", secretary: "Secretary", timekeeper: "Timekeeper", observer: "Observer", validated_by: "Validated by", supervised_by: "Supervised by" };
/** A named person of a meeting. The Organizer sees the name and email address; a co-organizer sees them masked. */
export const viewPerson = (p: PersonRow, full: boolean) => ({ role: p.role, roleText: ROLE_WORDS[p.role] ?? p.role, name: full ? p.name : maskName(p.name), email: full ? p.email : maskEmail(p.email), addedAt: p.added_at });
export const viewItem = (i: ItemRow, n: number) => ({ id: i.id, n, title: i.title, note: i.note, kind: i.kind, kindText: i.kind === "decision" ? "For decision" : "For information", minutes: i.minutes });

/** Code may be deployed a moment before migration 0024 is applied (the vote tables). Until then nothing about votes exists, and the older Meetings features and the erasing of a list must go on working.
 *  A positive answer is remembered for that database, because tables do not go away; a negative one is asked again every time. */
const voteSeen = new WeakSet<object>();
export async function voteTablesExist(env: Env): Promise<boolean> {
  if (voteSeen.has(env.DB)) return true;
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('mtg_votes', 'mtg_vote_cast')").first<{ n: number }>();
  if ((r?.n ?? 0) === 2) voteSeen.add(env.DB);
  return voteSeen.has(env.DB);
}

/** Code may be deployed a moment before migration 0025 is applied (sittings, the change log, the rule days). Until then the older way stands and nothing new is written.
 *  A positive answer is remembered for that database; a negative one is asked again every time. */
const adjournSeen = new WeakSet<object>();
export async function adjournTablesExist(env: Env): Promise<boolean> {
  if (adjournSeen.has(env.DB)) return true;
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('mtg_changes', 'mtg_sittings', 'mtg_session_links')").first<{ n: number }>();
  if ((r?.n ?? 0) === 3) adjournSeen.add(env.DB);
  return adjournSeen.has(env.DB);
}
