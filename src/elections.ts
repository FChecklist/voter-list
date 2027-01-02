// Elections (first chunk): set up an election for a voter list, give the notice, take nominations, scrutinise them, publish the final candidate list,
// open and close voting. The ballot itself is in elections-vote.ts, the count and the result in elections-count.ts.
//
// The election READS the final (frozen) voter list of the same list (a row of `publications` with its `publication_rows`); it never changes it.
// Everything that changes is written in one batch with its signed audit entry and one line of the public election trail (el_events).
import { stamp, tzLabel, tzOf, usWhen, whenWords, zoneName, type Tz } from "./tz";
import { HttpError, rateLimit } from "./auth";
import { commit, guardChanged, guardExists, guardMissing, pseudonym, pubUnit, staffActor } from "./audit";
import { uid, type D1Stmt, type Env } from "./db";
import { EL, MODE_WORDS } from "./election-messages";
import { attendanceSessionExists } from "./elections-links";
import { localToMs, msToLocal, noContactDetails } from "./lists";
import { need, type SocietyRow, type StaffCtx } from "./store";
import { cleanEmail, squeeze } from "./text";
import { canonical } from "./vendor/canonical";
import type { PollRow } from "./polls";
import { randomHex, sha256Hex } from "./vendor/crypto";
import { maskEmail } from "./vendor/masking";
import { paidOrder, useOrder } from "./orders";

export const MODES = ["in_person", "online", "offline", "mixed"] as const;
export type ElMode = (typeof MODES)[number];
/** 'cancelled' is read from `cancelled_at` (see migration 0021 and `norm`); the database column `status` keeps the stage the election was in when it was cancelled. */
export type ElStatus = "draft" | "notice" | "candidates_final" | "voting" | "closed" | "counted" | "declared" | "cancelled";
export type OfficialRole = "returning_officer" | "counting_agent" | "observer";
export const MIN_WEIGHT_GROUP = 5;
export const HOUR = 3_600_000;

export interface ElectionRow {
  id: string; society_id: string; title: string; term: string; mode: ElMode; status: ElStatus; weighting: "equal" | "by_list"; nota: number; random_order: number; uncontested: string; tie_rule: string;
  appeal_hours: number; challenge_hours: number; nominations_open_at: number; nominations_close_at: number; withdrawal_close_at: number; voting_open_at: number; voting_close_at: number;
  seal_salt: string; attendance_session_id: string | null; roll_pub_id: string | null; roll_fingerprint: string | null; roll_voters: number | null; roll_weight_milli: number | null;
  candidates_fingerprint: string | null; signoff_json: string | null; created_by: string; created_at: number;
  notice_at: number | null; final_at: number | null; opened_at: number | null; closed_at: number | null; counted_at: number | null; declared_at: number | null;
  notice_version: number; cancelled_at: number | null; cancel_reason: string; cancelled_from: string | null; cancelled_by: string | null;
}
export interface PostRow { id: string; election_id: string; n: number; title: string; seats: number; max_votes: number; kind: "pending" | "contested" | "unopposed" | "vacant" }
export interface NomRow {
  id: string; election_id: string; post_id: string; roll_row_id: number; email: string; name: string; unit: string; proposer_roll_id: number; seconder_roll_id: number; declaration: string; statement: string;
  status: "submitted" | "accepted" | "rejected" | "withdrawn"; decided_at: number | null; decided_by: string | null; decision_reason: string; appeal_text: string | null; appealed_at: number | null;
  appeal_status: "open" | "upheld" | "dismissed" | null; appeal_reason: string; appeal_decided_at: number | null; withdrawn_at: number | null; submitted_at: number;
}
export interface OfficialRow { email: string; role: OfficialRole; name: string }
/** One line of the final voter list that may vote: the election's own view of a voter. `id` is the line's id in `publication_rows`. */
export interface RollLine { id: number; unit: string; unit_key: string; name: string; email: string; weight_milli: number }

// ------------------------------------------------------------------------------------------------------------------ switch, small helpers
/** Elections are dark until the owner switches them on: every Elections address answers "not found" unless ELECTIONS_ENABLED is "1". */
export const electionsOn = (env: Env): boolean => env.ELECTIONS_ENABLED === "1";
export function gate(env: Env): void { if (!electionsOn(env)) throw new HttpError(404, EL.notFound, "not_found"); }

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0); // plain code-point order: the same on every machine, so a fingerprint is the same everywhere
const noControls = (v: unknown) => String(v ?? "").replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, "");
export const clean = (v: unknown, max: number): string => squeeze(noControls(v)).slice(0, max);
export const confirmIs = (v: unknown, word: string) => String(v ?? "").trim().toUpperCase() === word;

/** The one place that turns a stored row into what the rest of the code sees: a cancelled election (`cancelled_at` set) has the status 'cancelled', whatever stage it was cancelled in. */
export const norm = (e: ElectionRow): ElectionRow => (e.cancelled_at !== null && e.cancelled_at !== undefined ? { ...e, status: "cancelled" } : e);
/** A draft is never public, and neither is a draft that was cancelled before its notice. */
export const hiddenDraft = (e: Pick<ElectionRow, "status" | "cancelled_from">): boolean => e.status === "draft" || (e.status === "cancelled" && e.cancelled_from === "draft");
/** Every action that must not touch a cancelled election starts here. */
export function assertNotCancelled(e: Pick<ElectionRow, "status">): void { if (e.status === "cancelled") throw new HttpError(409, EL.cancelled, "cancelled"); }

/** Project TOWNHALL, CHG-TOWNHALL-20270102-VOTERESULTS: the election's opened secret vote by emailed link, if there is one. Its own end time is when voting closes. */
export const linkPollOf = (env: Env, eid: string) => env.DB.prepare("SELECT * FROM pl_polls WHERE kind = 'election' AND ref_id = ? AND state = 'open'").bind(eid).first<PollRow>();

/** What the election screens need about a vote by link: its times and, as the turnout, how many homes have voted (never what). */
async function linkPart(env: Env, e: ElectionRow, now: number) {
  const p = e.status === "cancelled" ? null : await linkPollOf(env, e.id);
  if (!p) return {};
  const n = await env.DB.prepare("SELECT (SELECT COUNT(*) FROM pl_voted WHERE poll_id = ?) AS voted, (SELECT COUNT(*) FROM pl_voters WHERE poll_id = ?) AS eligible").bind(p.id, p.id).first<{ voted: number; eligible: number }>();
  return { linkVote: { id: p.id, ended: now >= p.closes_at }, turnout: { voted: n?.voted ?? 0, eligible: n?.eligible ?? 0 } };
}

/** Reads one election. Voting that has reached its stated closing time is closed here, by itself, before the row is returned (EL-5): see `settleClosing`. */
export async function getElection(env: Env, societyId: string, eid: string, now: number): Promise<ElectionRow> {
  const read = () => env.DB.prepare("SELECT * FROM el_elections WHERE society_id = ? AND id = ?").bind(societyId, String(eid).slice(0, 60)).first<ElectionRow>();
  const first = await read();
  if (!first) throw new HttpError(404, EL.notFound, "not_found");
  let e = norm(first);
  const link = await linkPollOf(env, e.id);
  if (link && (e.status === "candidates_final" || e.status === "voting") && now >= link.closes_at) { await settleClosing(env, societyId, e, now, link.closes_at); e = norm((await read()) ?? e); }
  else if (e.status === "voting" && now >= e.voting_close_at) { await settleClosing(env, societyId, e, now); e = norm((await read()) ?? e); }
  return e;
}

/** The list screens: any election of the list that is past its closing time is closed first, so a list never shows 'voting' for a closed election. */
async function settleAll(env: Env, societyId: string, rs: ElectionRow[], now: number): Promise<ElectionRow[]> {
  const out: ElectionRow[] = [];
  for (const raw of rs) {
    const e = norm(raw);
    if (e.status !== "candidates_final" && (e.status !== "voting" || now < e.voting_close_at)) { out.push(e); continue; }
    try { out.push(await getElection(env, societyId, e.id, now)); } catch { out.push(e); } // one election that cannot be settled never affects the others
  }
  return out;
}

/** There is no scheduled job, so the first request that reads or acts on an election after its closing time closes it, in ONE guarded batch
 *  (`UPDATE ... WHERE status = 'voting' AND voting_close_at <= now`), so it happens once however many requests arrive together.
 *  The close is recorded at the stated closing time (`closed_at = voting_close_at`), with a trail line and a signed audit entry that say it closed by itself.
 *  Fail closed: the rule that stops a manual CLOSE (nobody who can run the election may stand) is checked inside the same batch. If it is broken the election is NOT closed:
 *  it stays 'voting', but no vote is accepted (the clock checks and the ballot guards refuse it) and no count can start (a count needs 'closed') until the rule is mended; the next request then closes it. */
async function settleClosing(env: Env, societyId: string, e: ElectionRow, now: number, linkEnd?: number): Promise<void> {
  const closeAt = linkEnd ?? e.voting_close_at;
  try {
    await commit(env, societyId, [
      guardMissing(env, EL.staffStands, "SELECT 1 FROM el_nominations n WHERE n.election_id = ? AND n.status IN ('submitted','accepted') AND lower(n.email) IN (SELECT lower(email) FROM memberships WHERE society_id = ? AND status = 'active')", e.id, societyId),
      env.DB.prepare("UPDATE el_elections SET status = 'closed', closed_at = ? WHERE id = ? AND status = ? AND ? <= ?").bind(closeAt, e.id, e.status, closeAt, now), guardChanged(env, EL.notStatus),
      eventStmt(env, societyId, e.id, closeAt, "election.voting_closed", "system", "Voting closed by itself at the stated closing time."),
    ], "election.voting_closed_auto", { system: true }, { election: e.id, closedAt: closeAt, auto: 1 }, now);
  } catch (err) {
    if (err instanceof HttpError && err.status === 409) return; // closed by another request at the same moment, or the staff rule is broken: read again and go on
    // The close could not be written (signing key, database error, busy). A read must never fail for that: log a line with no personal data (the election id only)
    // and serve the row as stored. It stays 'voting', so votes are still refused by the clock and nothing that needs 'closed' can start; a later request tries again.
    console.error(`election auto-close not written (election ${e.id}): ${err instanceof HttpError ? `status ${err.status}` : err instanceof Error ? err.name : "unknown error"}`);
  }
}
export const postsOf = async (env: Env, eid: string): Promise<PostRow[]> => (await env.DB.prepare("SELECT * FROM el_posts WHERE election_id = ? ORDER BY n").bind(eid).all<PostRow>()).results;
export const officialsOf = async (env: Env, eid: string): Promise<OfficialRow[]> => (await env.DB.prepare("SELECT email, role, name FROM el_officials WHERE election_id = ? ORDER BY CASE role WHEN 'returning_officer' THEN 0 WHEN 'counting_agent' THEN 1 ELSE 2 END, name").bind(eid).all<OfficialRow>()).results;
export const nominationsOf = async (env: Env, eid: string): Promise<NomRow[]> => (await env.DB.prepare("SELECT * FROM el_nominations WHERE election_id = ? ORDER BY submitted_at, id").bind(eid).all<NomRow>()).results;

const ROLL_COLS = "id, unit, unit_key, name, email, weight_milli";
/** Everyone on the final voter list who may vote (the one authorised voter of a flat or house). */
export async function rollLines(env: Env, e: Pick<ElectionRow, "roll_pub_id">): Promise<RollLine[]> {
  if (!e.roll_pub_id) return [];
  return (await env.DB.prepare(`SELECT ${ROLL_COLS} FROM publication_rows WHERE publication_id = ? AND is_voter = 1 AND can_vote = 1 ORDER BY seq`).bind(e.roll_pub_id).all<RollLine>()).results;
}
export async function rollFor(env: Env, e: Pick<ElectionRow, "roll_pub_id">, email: string): Promise<RollLine[]> {
  if (!e.roll_pub_id) return [];
  return (await env.DB.prepare(`SELECT ${ROLL_COLS} FROM publication_rows WHERE publication_id = ? AND is_voter = 1 AND can_vote = 1 AND lower(email) = ? ORDER BY seq`).bind(e.roll_pub_id, email.trim().toLowerCase()).all<RollLine>()).results;
}
export async function rollRow(env: Env, e: Pick<ElectionRow, "roll_pub_id">, id: number): Promise<RollLine | null> {
  if (!e.roll_pub_id) return null;
  return env.DB.prepare(`SELECT ${ROLL_COLS} FROM publication_rows WHERE publication_id = ? AND is_voter = 1 AND can_vote = 1 AND id = ?`).bind(e.roll_pub_id, id).first<RollLine>();
}
/** The weight a vote carries: 1 for everyone, or the flat's weight on the list. */
export const weightOf = (e: Pick<ElectionRow, "weighting">, line: Pick<RollLine, "weight_milli">): number => (e.weighting === "by_list" ? line.weight_milli : 1000);
/** Weighted votes keep a person's weight on the ballot, so each weight must be shared by at least MIN_WEIGHT_GROUP voters, or the weight could point at one person. */
export function weightGroupsOk(lines: Array<Pick<RollLine, "weight_milli">>): boolean {
  const g = new Map<number, number>(); for (const l of lines) g.set(l.weight_milli, (g.get(l.weight_milli) ?? 0) + 1);
  return [...g.values()].every((n) => n >= MIN_WEIGHT_GROUP);
}

/** One line of the public election trail, written in the same batch as the change it describes. `summary` carries no personal data. */
export function eventStmt(env: Env, societyId: string, eid: string, now: number, type: string, role: string, summary: string, max = 300): D1Stmt {
  return env.DB.prepare("INSERT INTO el_events (election_id, n, ts, type, role, summary, audit_seq) VALUES (?, (SELECT IFNULL(MAX(n), 0) + 1 FROM el_events WHERE election_id = ?), ?, ?, ?, ?, (SELECT IFNULL(MAX(seq), 0) + 1 FROM audit_entries WHERE society_id = ?))")
    .bind(eid, eid, now, type, role, summary.slice(0, max), societyId);
}

// ------------------------------------------------------------------------------------------------------------------ independence
/** Everyone who can run an election of this list now: the Organizer and every active co-organizer (lower case). */
export const staffEmailsOf = async (env: Env, societyId: string, role?: "organizer"): Promise<string[]> =>
  (await env.DB.prepare(`SELECT email FROM memberships WHERE society_id = ? AND status = 'active'${role ? " AND role = 'organizer'" : ""}`).bind(societyId).all<{ email: string }>()).results.map((r) => r.email.toLowerCase());
const officerOf = async (env: Env, eid: string): Promise<string | null> => (await officialsOf(env, eid)).find((o) => o.role === "returning_officer")?.email.toLowerCase() ?? null;

// ------------------------------------------------------------------------------------------------------------------ who is acting
export type ActorRole = "organizer" | "co-organizer" | OfficialRole;
export interface Sessions { staffEmail: string | null; memberEmail: string | null }
/** The role a person acts in for one election: an official named for it, or the Organizer / a co-organizer of the list. `allowed` says which roles the action accepts. */
export async function actorFor(env: Env, society: SocietyRow, e: ElectionRow, s: Sessions, allowed: readonly ActorRole[]): Promise<{ role: ActorRole; email: string }> {
  const emails = [s.staffEmail, s.memberEmail].filter((x): x is string => !!x).map((x) => x.toLowerCase());
  if (!emails.length) throw new HttpError(401, EL.signedOut, "signed_out");
  for (const email of emails) {
    const rs = (await env.DB.prepare("SELECT role FROM el_officials WHERE election_id = ? AND email = ?").bind(e.id, email).all<{ role: OfficialRole }>()).results;
    for (const o of rs) if (allowed.includes(o.role)) return { role: o.role, email };
  }
  if (s.staffEmail) {
    const m = await env.DB.prepare("SELECT role FROM memberships WHERE society_id = ? AND email = ? AND status = 'active'").bind(society.id, s.staffEmail.toLowerCase()).first<{ role: string }>();
    if (m) { const r: ActorRole = m.role === "organizer" ? "organizer" : "co-organizer"; if (allowed.includes(r)) return { role: r, email: s.staffEmail.toLowerCase() }; }
  }
  throw new HttpError(403, EL.forbidden, "forbidden");
}

// ------------------------------------------------------------------------------------------------------------------ the rules in plain words
export function rulesInWords(e: ElectionRow, posts: PostRow[], society: Pick<SocietyRow, "tz_offset_min" | "tz_name" | "name">): string[] {
  const tz = tzOf(society);
  const out: string[] = [];
  out.push(`Election: ${e.title}${e.term ? `, term ${e.term}` : ""}, for ${society.name}.`);
  out.push(`How people vote: ${MODE_WORDS[e.mode].toLowerCase()}.`);
  out.push(e.roll_pub_id ? `Who may vote: each person marked as the voter for a unit or house on the final voter list (${e.roll_voters ?? 0} people), fixed on ${stamp(e.notice_at ?? 0, tz)}.` : "Who may vote: each person marked as the voter for a unit or house on the final voter list. The list is fixed when the notice goes out.");
  out.push("Who may stand: a person who is on the final voter list as a voter. The inspector of elections, the counting agents, the observers, the Organizer and the co-organizers cannot stand.");
  for (const p of posts) out.push(`Post ${p.n}, ${p.title}: ${p.seats} seat${p.seats === 1 ? "" : "s"}; each voter may choose up to ${p.max_votes}.`);
  out.push(e.weighting === "equal" ? "Every vote counts the same." : "A vote counts as many parts as the voter list gives to the unit or house.");
  out.push(e.nota ? "The ballot has a \"none of the above\" choice for each post." : "The ballot has no \"none of the above\" choice.");
  out.push(e.random_order ? "Names are shown in a new random order to each voter." : "Names are shown in alphabetical order.");
  out.push("Each voter gets one ballot. The system keeps who voted apart from what was chosen, and nobody can join the two.");
  out.push("A post with no more candidates than seats is declared elected without a vote.");
  out.push("A tie for the last seat is settled by a draw. The draw is recorded with its number, so anyone can check it.");
  out.push(`Nominations open ${whenWords(e.nominations_open_at, tz)} and close ${whenWords(e.nominations_close_at, tz)}. A candidate can withdraw until ${whenWords(e.withdrawal_close_at, tz)}.`);
  out.push(`A rejected nomination can be appealed within ${e.appeal_hours} hour${e.appeal_hours === 1 ? "" : "s"} of the decision.`);
  out.push(`Voting opens ${whenWords(e.voting_open_at, tz)} and closes ${whenWords(e.voting_close_at, tz)}. A longer time needs a written reason, and everyone can read it.`);
  out.push(`After the count, anyone on the voter list can send a challenge for ${e.challenge_hours} hour${e.challenge_hours === 1 ? "" : "s"}. The result is declared after every challenge has an answer.`);
  return out;
}

const NEXT: Record<ElStatus, string> = {
  cancelled: "This election was canceled. Nothing more can be done in it: no vote, count or result. The reason is on the public page.",
  draft: "Name the inspector of elections, check the rules, then issue the notice.",
  notice: "Voters send nominations. The inspector of elections accepts or rejects each one with a reason. Then publish the final candidate list.",
  candidates_final: "Open voting when ready. Voters can vote only between the voting open and close times.",
  voting: "Voting is on. It closes by itself at the stated closing time.",
  closed: "Count the votes.",
  counted: "Wait for the challenge time to end and answer every challenge. Then declare the result.",
  declared: "The result is declared. The report can be read by anyone.",
};

// ------------------------------------------------------------------------------------------------------------------ create and change the draft
export interface ElectionInput {
  title?: unknown; term?: unknown; mode?: unknown; posts?: unknown; weighting?: unknown; nota?: unknown; randomOrder?: unknown; appealHours?: unknown; challengeHours?: unknown;
  schedule?: unknown; officials?: unknown; attendanceSessionId?: unknown;
}
interface Parsed { cols: Record<string, string | number | null>; posts?: Array<{ title: string; seats: number; maxVotes: number }>; officials?: OfficialRow[] }
const SCHED: Array<[string, string]> = [["nominationsOpen", "nominations_open_at"], ["nominationsClose", "nominations_close_at"], ["withdrawalClose", "withdrawal_close_at"], ["votingOpen", "voting_open_at"], ["votingClose", "voting_close_at"]];

async function parseDraft(ctx: StaffCtx, input: ElectionInput, base: ElectionRow | null): Promise<Parsed> {
  const tz = tzOf(ctx.society);
  const out: Parsed = { cols: {} };
  if (input.title !== undefined || !base) { const t = clean(input.title, 200); if (t.length < 2 || t.length > 80) throw new HttpError(400, EL.badTitle, "bad_title"); noContactDetails(t, "the title"); out.cols.title = t; }
  if (input.term !== undefined) { const t = clean(input.term, 200); if (t.length > 60) throw new HttpError(400, EL.badTerm, "bad_term"); noContactDetails(t, "the term"); out.cols.term = t; }
  if (input.mode !== undefined || !base) { if (!(MODES as readonly string[]).includes(String(input.mode))) throw new HttpError(400, EL.badMode, "bad_mode"); out.cols.mode = String(input.mode); }
  if (input.weighting !== undefined) { if (input.weighting !== "equal" && input.weighting !== "by_list") throw new HttpError(400, EL.badWeighting, "bad_weighting"); out.cols.weighting = input.weighting; }
  if (input.nota !== undefined) out.cols.nota = input.nota === true ? 1 : 0;
  if (input.randomOrder !== undefined) out.cols.random_order = input.randomOrder === false ? 0 : 1;
  for (const [k, col] of [["appealHours", "appeal_hours"], ["challengeHours", "challenge_hours"]] as const) {
    if (input[k] === undefined) continue;
    const n = Number(input[k]); if (!Number.isInteger(n) || n < 1 || n > 336) throw new HttpError(400, EL.badHours, "bad_hours"); out.cols[col] = n;
  }
  const mode = (out.cols.mode as string | undefined) ?? base?.mode, weighting = (out.cols.weighting as string | undefined) ?? base?.weighting ?? "equal";
  if (weighting === "by_list" && mode !== "online") throw new HttpError(400, EL.weightedOnline, "weighted_online");
  // the five times, typed in the list's own time zone
  const sch = (input.schedule && typeof input.schedule === "object" ? input.schedule : {}) as Record<string, unknown>;
  const t: Record<string, number> = {};
  for (const [k, col] of SCHED) {
    if (sch[k] !== undefined) { const ms = localToMs(String(sch[k]), tz); if (ms === null) throw new HttpError(400, EL.badTime, "bad_time"); t[col] = ms; out.cols[col] = ms; }
    else if (base) t[col] = (base as unknown as Record<string, number>)[col]!;
    else throw new HttpError(400, EL.badTime, "bad_time");
  }
  if (!(t.nominations_open_at! < t.nominations_close_at! && t.nominations_close_at! <= t.withdrawal_close_at! && t.withdrawal_close_at! <= t.voting_open_at! && t.voting_open_at! < t.voting_close_at!)) throw new HttpError(400, EL.badOrder, "bad_order");
  if (input.posts !== undefined || !base) {
    const arr = Array.isArray(input.posts) ? input.posts : [];
    if (!arr.length) throw new HttpError(400, EL.needPosts, "need_posts");
    if (arr.length > 20) throw new HttpError(400, EL.tooManyPosts, "too_many_posts");
    out.posts = arr.map((p) => {
      const o = (p ?? {}) as Record<string, unknown>; const title = clean(o.title, 200); const seats = Number(o.seats); const mv = o.maxVotes === undefined ? seats : Number(o.maxVotes);
      if (title.length < 2 || title.length > 80 || !Number.isInteger(seats) || seats < 1 || seats > 20 || !Number.isInteger(mv) || mv < 1 || mv > seats) throw new HttpError(400, EL.badPost, "bad_post");
      noContactDetails(title, "a post title");
      return { title, seats, maxVotes: mv };
    });
  }
  if (input.officials !== undefined) {
    const o = (input.officials && typeof input.officials === "object" ? input.officials : {}) as Record<string, unknown>;
    const list: OfficialRow[] = [];
    const add = (v: unknown, role: OfficialRole) => {
      const x = (v && typeof v === "object" ? v : {}) as Record<string, unknown>; const em = cleanEmail(String(x.email ?? "")); const name = clean(x.name, 200);
      if (!em.ok || name.length > 80) throw new HttpError(400, EL.badOfficial, "bad_official");
      noContactDetails(name, "the name"); list.push({ email: em.value.toLowerCase(), role, name });
    };
    if (o.returningOfficer !== undefined && o.returningOfficer !== null) add(o.returningOfficer, "returning_officer");
    for (const a of Array.isArray(o.countingAgents) ? o.countingAgents.slice(0, 10) : []) add(a, "counting_agent");
    for (const a of Array.isArray(o.observers) ? o.observers.slice(0, 10) : []) add(a, "observer");
    if (new Set(list.map((x) => x.email)).size !== list.length) throw new HttpError(400, EL.officialTwice, "official_twice");
    const ro = list.find((x) => x.role === "returning_officer");
    if (ro && (await staffEmailsOf(ctx.env, ctx.society.id, "organizer")).includes(ro.email)) throw new HttpError(409, EL.officerIsOrganizer, "officer_is_organizer");
    out.officials = list;
  }
  if (input.attendanceSessionId !== undefined) {
    if (input.attendanceSessionId === null || input.attendanceSessionId === "") out.cols.attendance_session_id = null;
    else { const sid = String(input.attendanceSessionId).slice(0, 60); if (!(await attendanceSessionExists(ctx.env, ctx.society.id, sid, ctx.now))) throw new HttpError(400, EL.badAttendance, "bad_attendance"); out.cols.attendance_session_id = sid; }
  }
  return out;
}

function draftStatements(ctx: StaffCtx, id: string, p: Parsed): D1Stmt[] {
  const db = ctx.env.DB, stmts: D1Stmt[] = [];
  if (p.posts) {
    stmts.push(db.prepare("DELETE FROM el_posts WHERE election_id = ?").bind(id));
    p.posts.forEach((x, i) => stmts.push(db.prepare("INSERT INTO el_posts (id, election_id, n, title, seats, max_votes) VALUES (?, ?, ?, ?, ?, ?)").bind(uid("elp"), id, i + 1, x.title, x.seats, x.maxVotes)));
  }
  if (p.officials) {
    stmts.push(db.prepare("DELETE FROM el_officials WHERE election_id = ?").bind(id));
    for (const o of p.officials) stmts.push(db.prepare("INSERT INTO el_officials (election_id, email, role, name, added_at) VALUES (?, ?, ?, ?, ?)").bind(id, o.email, o.role, o.name, ctx.now));
  }
  return stmts;
}

export async function createElection(ctx: StaffCtx, input: ElectionInput) {
  gate(ctx.env); need(ctx, "elections");
  if (ctx.society.erased_at) throw new HttpError(410, EL.erased, "erased");
  const p = await parseDraft(ctx, input, null);
  const id = uid("elc"), by = await pseudonym(ctx.env, ctx.email);
  const cols = { ...p.cols, id, society_id: ctx.society.id, seal_salt: randomHex(16), created_by: by, created_at: ctx.now } as Record<string, string | number | null>;
  const paid = await paidOrder(ctx, "election", "Each election needs its fee to be paid first. Nothing has been charged.");
  const stmts: D1Stmt[] = [ctx.env.DB.prepare(`INSERT INTO el_elections (${Object.keys(cols).join(", ")}) VALUES (${Object.keys(cols).map(() => "?").join(", ")})`).bind(...Object.values(cols)), ...draftStatements(ctx, id, p), ...(paid ? useOrder(ctx.env, paid, id) : [])];
  stmts.push(eventStmt(ctx.env, ctx.society.id, id, ctx.now, "election.created", "organizer", "The election was set up as a draft."));
  const seq = await commit(ctx.env, ctx.society.id, stmts, "election.created", await staffActor(ctx.env, ctx.email, ctx.role), { election: id, posts: p.posts?.length ?? 0 }, ctx.now);
  return { election: await staffView(ctx, id), audit: seq };
}

export async function updateElection(ctx: StaffCtx, eid: string, input: ElectionInput) {
  gate(ctx.env); need(ctx, "elections");
  const e = await getElection(ctx.env, ctx.society.id, eid, ctx.now);
  if (e.status !== "draft") throw new HttpError(409, EL.notDraft, "frozen");
  const p = await parseDraft(ctx, input, e);
  const stmts: D1Stmt[] = [guardExists(ctx.env, EL.notDraft, "SELECT 1 FROM el_elections WHERE id = ? AND status = 'draft'", e.id)];
  const keys = Object.keys(p.cols);
  if (keys.length) stmts.push(ctx.env.DB.prepare(`UPDATE el_elections SET ${keys.map((k) => k + " = ?").join(", ")} WHERE id = ? AND status = 'draft'`).bind(...Object.values(p.cols), e.id), guardChanged(ctx.env, EL.notDraft));
  stmts.push(...draftStatements(ctx, e.id, p));
  stmts.push(eventStmt(ctx.env, ctx.society.id, e.id, ctx.now, "election.updated", "organizer", "The draft was changed."));
  const seq = await commit(ctx.env, ctx.society.id, stmts, "election.updated", await staffActor(ctx.env, ctx.email, ctx.role), { election: e.id, fields: keys.length + (p.posts ? 1 : 0) + (p.officials ? 1 : 0) }, ctx.now);
  return { election: await staffView(ctx, e.id), audit: seq };
}

// ------------------------------------------------------------------------------------------------------------------ views
export async function listElections(ctx: StaffCtx) {
  gate(ctx.env); need(ctx, "electView");
  const rs = await settleAll(ctx.env, ctx.society.id, (await ctx.env.DB.prepare("SELECT * FROM el_elections WHERE society_id = ? ORDER BY created_at DESC, id LIMIT 100").bind(ctx.society.id).all<ElectionRow>()).results, ctx.now);
  return { elections: rs.map((e) => ({ id: e.id, title: e.title, term: e.term, status: e.status, mode: e.mode, votingOpens: msToLocal(e.voting_open_at, tzOf(ctx.society)), votingCloses: msToLocal(e.voting_close_at, tzOf(ctx.society)) })) };
}

const nomView = (n: NomRow, full: boolean) => ({
  id: n.id, post: n.post_id, name: n.name, unit: pubUnit(n.unit), statement: n.statement, status: n.status, submittedAt: n.submitted_at,
  ...(full ? { email: n.email, declaration: n.declaration, decidedAt: n.decided_at, decisionReason: n.decision_reason, appeal: n.appeal_status ? { status: n.appeal_status, text: n.appeal_text, at: n.appealed_at, reason: n.appeal_reason } : null, withdrawnAt: n.withdrawn_at } : {}),
});

async function counts(env: Env, e: ElectionRow) {
  // everyone who has voted, in person, online or by proxy: one figure, never split by how (a proxy total is shown only in the report, and only from 5)
  const voted = ((await env.DB.prepare("SELECT COUNT(*) AS n FROM el_voted WHERE election_id = ?").bind(e.id).first<{ n: number }>())?.n ?? 0)
    + ((await env.DB.prepare("SELECT COUNT(*) AS n FROM el_proxy_voted WHERE election_id = ?").bind(e.id).first<{ n: number }>())?.n ?? 0);
  return { voted, eligible: e.roll_voters ?? 0 };
}

const SCHED_COLS = ["nominations_open_at", "nominations_close_at", "withdrawal_close_at", "voting_open_at", "voting_close_at"] as const;
type Sched = Record<(typeof SCHED_COLS)[number], number>;
/** Every postponement, oldest first: the notice version it made, the dates before and after (in the list's time zone) and the written reason. Nothing here is personal data. */
export async function scheduleHistory(env: Env, eid: string, tz: Tz) {
  const rs = (await env.DB.prepare("SELECT version, ts, reason, from_json, to_json, audit_seq FROM el_schedule WHERE election_id = ? ORDER BY version").bind(eid).all<{ version: number; ts: number; reason: string; from_json: string; to_json: string; audit_seq: number }>()).results;
  const show = (j: string) => Object.fromEntries(Object.entries(JSON.parse(j) as Sched).map(([k, v]) => [SCHED.find((x) => x[1] === k)?.[0] ?? k, msToLocal(v, tz)]));
  return rs.map((r) => ({ noticeVersion: r.version, at: msToLocal(r.ts, tz), reason: r.reason, from: show(r.from_json), to: show(r.to_json), auditSeq: r.audit_seq }));
}

const OVERDUE_PUBLIC = "The voting time is over and no vote is taken. The close is not recorded yet; it is tried again on the next visit.";
/** True when anybody who can run the election (the Organizer or an active co-organizer) has a nomination that still stands: the rule that also stops a manual CLOSE. */
const staffStands = async (env: Env, societyId: string, eid: string): Promise<boolean> => !!(await env.DB.prepare("SELECT 1 AS x FROM el_nominations n WHERE n.election_id = ? AND n.status IN ('submitted','accepted') AND lower(n.email) IN (SELECT lower(email) FROM memberships WHERE society_id = ? AND status = 'active') LIMIT 1").bind(eid, societyId).first());

/** The whole election for the Organizer and co-organizers. A co-organizer sees the officials' email addresses masked. */
export async function staffView(ctx: StaffCtx, eid: string) {
  gate(ctx.env); need(ctx, "electView");
  const e = await getElection(ctx.env, ctx.society.id, eid, ctx.now);
  const [posts, officials, noms] = await Promise.all([postsOf(ctx.env, e.id), officialsOf(ctx.env, e.id), nominationsOf(ctx.env, e.id)]);
  const overdue = e.status === "voting" && ctx.now >= e.voting_close_at;
  return {
    ...baseView(e, posts, ctx.society), next: overdue ? (await staffStands(ctx.env, ctx.society.id, e.id)
      ? "The voting time is over and no vote is taken, but the election has NOT closed: a person who runs this election (the Organizer or a co-organizer) has a nomination that still stands. Remove that person from the team or have the nomination withdrawn; the next visit then closes it at the stated closing time."
      : "The voting time is over and no vote is taken, but the close could not be recorded just now. It is tried again on every visit; if this stays, ask whoever looks after the system.") : NEXT[e.status],
    officials: officials.map((o) => ({ role: o.role, name: o.name, email: ctx.role === "organizer" ? o.email : maskEmail(o.email) })),
    nominations: noms.map((n) => ({ ...nomView(n, true), ...(ctx.role === "organizer" ? {} : { email: maskEmail(n.email) }) })), // a co-organizer sees nominees' email addresses masked, as in nominationsForTeam
    turnout: e.status === "draft" || e.status === "notice" || e.status === "candidates_final" || e.status === "cancelled" ? null : await counts(ctx.env, e),
    scheduleHistory: await scheduleHistory(ctx.env, e.id, tzOf(ctx.society)),
    ...(await linkPart(ctx.env, e, ctx.now)),
    // EL-7: present only when a signing rule or request exists, so every older election keeps exactly the shape it had (the module is loaded only then)
    ...((await (await import("./election-signing-store")).elSignTablesExist(ctx.env)) ? await (await import("./election-signing")).signingPart(ctx.env, e, tzOf(ctx.society), ctx.now) : {}),
  };
}

function baseView(e: ElectionRow, posts: PostRow[], society: Pick<SocietyRow, "tz_offset_min" | "tz_name" | "name">) {
  const tz = tzOf(society), L = (ms: number | null) => (ms === null ? null : msToLocal(ms, tz)), Z = (ms: number | null) => (ms === null ? null : zoneName(tz, ms));
  return {
    id: e.id, title: e.title, term: e.term, mode: e.mode, modeText: MODE_WORDS[e.mode], status: e.status,
    schedule: { timeZone: tzLabel(tz), nominationsOpen: L(e.nominations_open_at), nominationsClose: L(e.nominations_close_at), withdrawalClose: L(e.withdrawal_close_at), votingOpen: L(e.voting_open_at), votingClose: L(e.voting_close_at) },
    // the short zone name on each of those days ("CST" in December, "CDT" in July), so a page can show it instead of the IANA name
    scheduleZones: { nominationsOpen: Z(e.nominations_open_at), nominationsClose: Z(e.nominations_close_at), withdrawalClose: Z(e.withdrawal_close_at), votingOpen: Z(e.voting_open_at), votingClose: Z(e.voting_close_at) },
    rules: { weighting: e.weighting, nota: !!e.nota, randomOrder: !!e.random_order, uncontested: e.uncontested, tieRule: e.tie_rule, appealHours: e.appeal_hours, challengeHours: e.challenge_hours, fixed: e.status !== "draft", words: rulesInWords(e, posts, society) },
    posts: posts.map((p) => ({ id: p.id, n: p.n, title: p.title, seats: p.seats, maxVotes: p.max_votes, kind: p.kind })),
    roll: e.roll_pub_id ? { fingerprint: e.roll_fingerprint, voters: e.roll_voters, weightMilli: e.roll_weight_milli, publication: e.roll_pub_id } : null,
    attendanceSessionId: e.attendance_session_id, candidatesFingerprint: e.candidates_fingerprint,
    noticeVersion: e.notice_version,
    cancelled: e.cancelled_at === null || e.cancelled_at === undefined ? null : { at: e.cancelled_at, reason: e.cancel_reason, from: e.cancelled_from },
    dates: { noticeAt: e.notice_at, finalAt: e.final_at, openedAt: e.opened_at, closedAt: e.closed_at, countedAt: e.counted_at, declaredAt: e.declared_at },
  };
}

/** What anyone with the common link may read: the rules, the dates, the final candidates (after they are published), the turnout as a number, and the result once declared. */
export async function publicElections(env: Env, now: number, society: SocietyRow) {
  gate(env);
  const rs = await settleAll(env, society.id, (await env.DB.prepare("SELECT * FROM el_elections WHERE society_id = ? AND status <> 'draft' ORDER BY created_at DESC, id LIMIT 50").bind(society.id).all<ElectionRow>()).results, now);
  return { list: society.name, elections: rs.map((e) => ({ id: e.id, title: e.title, term: e.term, status: e.status, modeText: MODE_WORDS[e.mode], votingOpens: msToLocal(e.voting_open_at, tzOf(society)), votingCloses: msToLocal(e.voting_close_at, tzOf(society)), timeZone: tzLabel(tzOf(society)), noticeVersion: e.notice_version, cancelReason: e.status === "cancelled" ? e.cancel_reason : null })) };
}
export async function publicElection(env: Env, now: number, society: SocietyRow, eid: string) {
  gate(env);
  const e = await getElection(env, society.id, eid, now);
  if (hiddenDraft(e)) throw new HttpError(404, EL.notFound, "not_found"); // a draft is not public, cancelled or not
  const [posts, officials, noms] = await Promise.all([postsOf(env, e.id), officialsOf(env, e.id), nominationsOf(env, e.id)]);
  const final = ["candidates_final", "voting", "closed", "counted", "declared"].includes(e.status);
  const accepted = noms.filter((n) => n.status === "accepted");
  return {
    ...baseView(e, posts, society), next: e.status === "voting" && now >= e.voting_close_at ? OVERDUE_PUBLIC : NEXT[e.status],
    officials: officials.map((o) => ({ role: o.role, name: o.name })),
    nominationsReceived: noms.length,
    scheduleHistory: await scheduleHistory(env, e.id, tzOf(society)),
    candidates: final ? accepted.map((n) => nomView(n, false)) : [],
    turnout: ["voting", "closed", "counted", "declared"].includes(e.status) ? await counts(env, e) : null,
    ...(await linkPart(env, e, now)),
    signoff: e.signoff_json ? JSON.parse(e.signoff_json) : null,
  };
}
export async function publicTrail(env: Env, now: number, society: SocietyRow, eid: string) {
  gate(env);
  const e = await getElection(env, society.id, eid, now);
  if (hiddenDraft(e)) throw new HttpError(404, EL.notFound, "not_found");
  const rs = (await env.DB.prepare("SELECT n, ts, type, role, summary, audit_seq FROM el_events WHERE election_id = ? ORDER BY n").bind(e.id).all<{ n: number; ts: number; type: string; role: string; summary: string; audit_seq: number }>()).results;
  return { election: e.id, events: rs.map((x) => ({ n: x.n, at: msToLocal(x.ts, tzOf(society)), atText: usWhen(x.ts, tzOf(society)), type: x.type, by: x.role, summary: x.summary, auditSeq: x.audit_seq })) };
}

// ------------------------------------------------------------------------------------------------------------------ the notice: the rules are fixed and the final voter list is linked
export async function issueNotice(ctx: StaffCtx, eid: string, input: { confirm?: unknown; rollPublicationId?: unknown }) {
  gate(ctx.env); need(ctx, "elections");
  const e = await getElection(ctx.env, ctx.society.id, eid, ctx.now);
  if (e.status !== "draft") throw new HttpError(409, EL.notDraft, "frozen");
  if (!confirmIs(input.confirm, "NOTICE")) throw new HttpError(400, EL.confirmNotice, "confirm");
  const [posts, officials] = await Promise.all([postsOf(ctx.env, e.id), officialsOf(ctx.env, e.id)]);
  if (!posts.length) throw new HttpError(400, EL.needPosts, "need_posts");
  if (!officials.some((o) => o.role === "returning_officer")) throw new HttpError(400, EL.needOfficer, "need_officer");
  if ((await officerOf(ctx.env, e.id)) && (await staffEmailsOf(ctx.env, ctx.society.id, "organizer")).includes((await officerOf(ctx.env, e.id))!)) throw new HttpError(409, EL.officerIsOrganizer, "officer_is_organizer");
  if (e.weighting === "by_list" && e.mode !== "online") throw new HttpError(400, EL.weightedOnline, "weighted_online");
  const want = input.rollPublicationId === undefined || input.rollPublicationId === null || input.rollPublicationId === "" ? null : String(input.rollPublicationId).slice(0, 80);
  const pub = await (want
    ? ctx.env.DB.prepare("SELECT id, fingerprint FROM publications WHERE society_id = ? AND kind = 'frozen' AND id = ?").bind(ctx.society.id, want)
    : ctx.env.DB.prepare("SELECT id, fingerprint FROM publications WHERE society_id = ? AND kind = 'frozen' ORDER BY seq DESC LIMIT 1").bind(ctx.society.id)).first<{ id: string; fingerprint: string }>();
  if (!pub) throw new HttpError(409, want ? EL.badRoll : EL.noRoll, want ? "bad_roll" : "no_roll");
  const roll = await rollLines(ctx.env, { roll_pub_id: pub.id });
  if (!roll.length) throw new HttpError(409, EL.emptyRoll, "empty_roll");
  if (e.weighting === "by_list" && !weightGroupsOk(roll)) throw new HttpError(409, EL.weightGroup, "weight_group");
  const weight = roll.reduce((a, l) => a + weightOf(e, l), 0);
  const stmts: D1Stmt[] = [
    ctx.env.DB.prepare("UPDATE el_elections SET status = 'notice', notice_at = ?, roll_pub_id = ?, roll_fingerprint = ?, roll_voters = ?, roll_weight_milli = ? WHERE id = ? AND status = 'draft'").bind(ctx.now, pub.id, pub.fingerprint, roll.length, weight, e.id),
    guardChanged(ctx.env, EL.notDraft),
    eventStmt(ctx.env, ctx.society.id, e.id, ctx.now, "election.notice", "organizer", `The notice was issued. The rules and the final voter list are fixed. ${roll.length} people may vote.`),
  ];
  const seq = await commit(ctx.env, ctx.society.id, stmts, "election.notice", await staffActor(ctx.env, ctx.email, ctx.role), { election: e.id, roll: pub.id, rollFingerprint: pub.fingerprint, voters: roll.length, weightMilli: weight }, ctx.now);
  return { election: await staffView(ctx, e.id), audit: seq, mailed: false, note: "The notice is public on the common link. Email to every voter is not part of this version." };
}

// ------------------------------------------------------------------------------------------------------------------ nominations
export interface NominationInput { postId?: unknown; rollId?: unknown; proposerEmail?: unknown; seconderEmail?: unknown; declaration?: unknown; statement?: unknown }
export interface MemberCtx { env: Env; now: number; society: SocietyRow; email: string }

/** The voter-list line a signed-in person acts for. One email address may stand for several flats; then `rollId` says which. */
export async function pickRow(env: Env, e: ElectionRow, email: string, rollId: unknown): Promise<RollLine> {
  const rows = await rollFor(env, e, email);
  if (!rows.length) throw new HttpError(403, EL.notOnRoll, "not_on_roll");
  if (rollId !== undefined && rollId !== null && rollId !== "") { const r = rows.find((x) => x.id === Number(rollId)); if (!r) throw new HttpError(400, EL.badRollId, "bad_roll_id"); return r; }
  if (rows.length > 1) throw new HttpError(400, EL.whichOne, "which_one");
  return rows[0]!;
}

export async function submitNomination(m: MemberCtx, eid: string, input: NominationInput) {
  gate(m.env);
  if (m.society.erased_at) throw new HttpError(410, EL.erased, "erased");
  const e = await getElection(m.env, m.society.id, eid, m.now);
  if (e.status !== "notice" || m.now < e.nominations_open_at || m.now >= e.nominations_close_at) throw new HttpError(409, EL.notNominationTime, "not_nomination_time");
  const post = (await postsOf(m.env, e.id)).find((p) => p.id === String(input.postId ?? ""));
  if (!post) throw new HttpError(404, EL.badPost2, "bad_post");
  await rateLimit(m.env, `elnom:${e.id}:${m.email}`, 10, HOUR, m.now);
  const cand = await pickRow(m.env, e, m.email, input.rollId);
  const pe = cleanEmail(String(input.proposerEmail ?? "")), se = cleanEmail(String(input.seconderEmail ?? ""));
  if (!pe.ok || !se.ok || pe.value === se.value || pe.value === m.email.toLowerCase() || se.value === m.email.toLowerCase()) throw new HttpError(400, EL.proposerNeeded, "need_proposer");
  const [prop] = await rollFor(m.env, e, pe.value), [sec] = await rollFor(m.env, e, se.value);
  if (!prop || !sec) throw new HttpError(400, EL.proposerNotOnRoll, "proposer_not_on_roll");
  const declaration = clean(input.declaration, 400); if (declaration.length < 10 || declaration.length > 300) throw new HttpError(400, EL.badDeclaration, "bad_declaration");
  const statement = clean(input.statement, 1000); if (statement.length > 400) throw new HttpError(400, EL.badStatement, "bad_statement");
  noContactDetails(declaration, "the declaration"); noContactDetails(statement, "the statement");
  const email = m.email.toLowerCase();
  if ((await officialsOf(m.env, e.id)).some((o) => o.email.toLowerCase() === email)) throw new HttpError(409, EL.isOfficial, "is_official");
  if ((await pseudonym(m.env, email)) === e.created_by) throw new HttpError(409, EL.isCreator, "is_creator");
  if ((await staffEmailsOf(m.env, m.society.id)).includes(email)) throw new HttpError(409, EL.isStaff, "is_staff"); // the Organizer and every co-organizer, also one added after the election was made
  if (await m.env.DB.prepare("SELECT 1 AS x FROM el_nominations WHERE election_id = ? AND post_id = ? AND roll_row_id = ?").bind(e.id, post.id, cand.id).first()) throw new HttpError(409, EL.stands, "stands");
  const id = uid("nom");
  const seq = await commit(m.env, m.society.id, [
    m.env.DB.prepare("INSERT INTO el_nominations (id, election_id, post_id, roll_row_id, email, name, unit, proposer_roll_id, seconder_roll_id, declaration, statement, submitted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(id, e.id, post.id, cand.id, email, cand.name, cand.unit, prop.id, sec.id, declaration, statement, m.now),
    guardExists(m.env, EL.notNominationTime, "SELECT 1 FROM el_elections WHERE id = ? AND status = 'notice' AND nominations_open_at <= ? AND nominations_close_at > ?", e.id, m.now, m.now),
    eventStmt(m.env, m.society.id, e.id, m.now, "election.nomination_received", "voter", `A nomination was received for ${post.title}.`),
  ], "election.nomination_received", { pid: await pseudonym(m.env, email), role: "voter" }, { election: e.id, post: post.id, nomination: id }, m.now);
  return { nomination: { id, post: post.id, status: "submitted" }, audit: seq };
}

export async function myNominations(m: MemberCtx, eid: string) {
  gate(m.env);
  const e = await getElection(m.env, m.society.id, eid, m.now);
  const rs = (await m.env.DB.prepare("SELECT * FROM el_nominations WHERE election_id = ? AND email = ? ORDER BY submitted_at").bind(e.id, m.email.toLowerCase()).all<NomRow>()).results;
  return { nominations: rs.map((n) => ({ ...nomView(n, true), appealUntil: n.status === "rejected" && n.decided_at ? n.decided_at + e.appeal_hours * HOUR : null })) };
}

/** The inspector of elections accepts or rejects a nomination. A rejection needs a written reason that the candidate can read. */
export async function decideNomination(env: Env, now: number, society: SocietyRow, actor: { role: ActorRole; email: string }, eid: string, nid: string, input: { decision?: unknown; reason?: unknown }) {
  gate(env);
  const e = await getElection(env, society.id, eid, now);
  if (actor.role !== "returning_officer") throw new HttpError(403, EL.forbidden, "forbidden");
  if (e.status !== "notice") throw new HttpError(409, EL.notStatus, "bad_status");
  const n = await env.DB.prepare("SELECT * FROM el_nominations WHERE election_id = ? AND id = ?").bind(e.id, String(nid).slice(0, 60)).first<NomRow>();
  if (!n) throw new HttpError(404, EL.badNomination, "not_found");
  if (n.status !== "submitted") throw new HttpError(409, EL.decided, "decided");
  const decision = String(input.decision); if (decision !== "accepted" && decision !== "rejected") throw new HttpError(400, EL.notStatus, "bad_decision");
  const reason = clean(input.reason, 400); if (decision === "rejected" && reason.length < 5) throw new HttpError(400, EL.needReason, "need_reason");
  noContactDetails(reason, "the reason");
  const post = (await postsOf(env, e.id)).find((p) => p.id === n.post_id);
  const pid = await pseudonym(env, actor.email);
  const seq = await commit(env, society.id, [
    env.DB.prepare("UPDATE el_nominations SET status = ?, decided_at = ?, decided_by = ?, decision_reason = ? WHERE id = ? AND status = 'submitted'").bind(decision, now, pid, reason, n.id),
    guardChanged(env, EL.decided),
    eventStmt(env, society.id, e.id, now, "election.nomination_decided", "inspector of elections", `A nomination for ${post?.title ?? "a post"} was ${decision}.${decision === "rejected" ? ` Reason: ${reason}` : ""}`),
  ], "election.nomination_decided", { pid, role: actor.role }, { election: e.id, nomination: n.id, decision }, now);
  return { nomination: { id: n.id, status: decision }, audit: seq };
}

export async function withdrawNomination(m: MemberCtx, eid: string, nid: string) {
  gate(m.env);
  const e = await getElection(m.env, m.society.id, eid, m.now);
  if (e.status !== "notice" || m.now >= e.withdrawal_close_at) throw new HttpError(409, EL.withdrawn, "withdrawal_closed");
  const n = await m.env.DB.prepare("SELECT * FROM el_nominations WHERE election_id = ? AND id = ? AND email = ?").bind(e.id, String(nid).slice(0, 60), m.email.toLowerCase()).first<NomRow>();
  if (!n) throw new HttpError(404, EL.badNomination, "not_found");
  if (n.status !== "submitted" && n.status !== "accepted") throw new HttpError(409, EL.decided, "decided");
  const post = (await postsOf(m.env, e.id)).find((p) => p.id === n.post_id);
  const pid = await pseudonym(m.env, m.email);
  const seq = await commit(m.env, m.society.id, [
    m.env.DB.prepare("UPDATE el_nominations SET status = 'withdrawn', withdrawn_at = ? WHERE id = ? AND status IN ('submitted','accepted')").bind(m.now, n.id), guardChanged(m.env, EL.decided),
    eventStmt(m.env, m.society.id, e.id, m.now, "election.nomination_withdrawn", "voter", `A candidate withdrew from ${post?.title ?? "a post"}.`),
  ], "election.nomination_withdrawn", { pid, role: "voter" }, { election: e.id, nomination: n.id }, m.now);
  return { nomination: { id: n.id, status: "withdrawn" }, audit: seq };
}

export async function appealNomination(m: MemberCtx, eid: string, nid: string, input: { text?: unknown }) {
  gate(m.env);
  const e = await getElection(m.env, m.society.id, eid, m.now);
  if (e.status !== "notice") throw new HttpError(409, EL.notStatus, "bad_status");
  const n = await m.env.DB.prepare("SELECT * FROM el_nominations WHERE election_id = ? AND id = ? AND email = ?").bind(e.id, String(nid).slice(0, 60), m.email.toLowerCase()).first<NomRow>();
  if (!n) throw new HttpError(404, EL.badNomination, "not_found");
  if (n.status !== "rejected") throw new HttpError(409, EL.notStatus, "bad_status");
  if (n.appeal_status) throw new HttpError(409, EL.appealOnce, "appeal_once");
  if (m.now > (n.decided_at ?? 0) + e.appeal_hours * HOUR) throw new HttpError(409, EL.appealClosed, "appeal_closed");
  const text = clean(input.text, 800); if (text.length < 10 || text.length > 500) throw new HttpError(400, EL.tooShort, "bad_text");
  noContactDetails(text, "the appeal");
  const pid = await pseudonym(m.env, m.email);
  const seq = await commit(m.env, m.society.id, [
    m.env.DB.prepare("UPDATE el_nominations SET appeal_text = ?, appealed_at = ?, appeal_status = 'open' WHERE id = ? AND status = 'rejected' AND appeal_status IS NULL").bind(text, m.now, n.id), guardChanged(m.env, EL.appealOnce),
    eventStmt(m.env, m.society.id, e.id, m.now, "election.appeal_filed", "voter", "A rejected candidate filed an appeal."),
  ], "election.appeal_filed", { pid, role: "voter" }, { election: e.id, nomination: n.id }, m.now);
  return { nomination: { id: n.id, appeal: "open" }, audit: seq };
}

/** The Organizer decides an appeal (the inspector of elections made the first decision, so a different person decides the second). */
export async function decideAppeal(ctx: StaffCtx, eid: string, nid: string, input: { decision?: unknown; reason?: unknown }) {
  gate(ctx.env); need(ctx, "elections");
  const e = await getElection(ctx.env, ctx.society.id, eid, ctx.now);
  if (e.status !== "notice") throw new HttpError(409, EL.notStatus, "bad_status");
  const n = await ctx.env.DB.prepare("SELECT * FROM el_nominations WHERE election_id = ? AND id = ?").bind(e.id, String(nid).slice(0, 60)).first<NomRow>();
  if (!n) throw new HttpError(404, EL.badNomination, "not_found");
  if (n.appeal_status !== "open") throw new HttpError(409, EL.noAppeal, "no_appeal");
  if (n.decided_by && n.decided_by === (await pseudonym(ctx.env, ctx.email))) throw new HttpError(409, EL.sameDecider, "same_decider");
  if ((await officerOf(ctx.env, e.id)) === ctx.email.toLowerCase()) throw new HttpError(409, EL.officerAppeal, "officer_appeal"); // whoever the inspector of elections is, under any role
  const decision = String(input.decision); if (decision !== "upheld" && decision !== "dismissed") throw new HttpError(400, EL.notStatus, "bad_decision");
  const reason = clean(input.reason, 400); if (reason.length < 5) throw new HttpError(400, EL.needReason, "need_reason");
  noContactDetails(reason, "the reason");
  const post = (await postsOf(ctx.env, e.id)).find((p) => p.id === n.post_id);
  const seq = await commit(ctx.env, ctx.society.id, [
    ctx.env.DB.prepare("UPDATE el_nominations SET appeal_status = ?, appeal_reason = ?, appeal_decided_at = ?, status = CASE WHEN ? = 'upheld' THEN 'accepted' ELSE status END WHERE id = ? AND appeal_status = 'open'").bind(decision, reason, ctx.now, decision, n.id),
    guardChanged(ctx.env, EL.noAppeal),
    eventStmt(ctx.env, ctx.society.id, e.id, ctx.now, "election.appeal_decided", "organizer", `An appeal for ${post?.title ?? "a post"} was ${decision}. Reason: ${reason}`),
  ], "election.appeal_decided", await staffActor(ctx.env, ctx.email, ctx.role), { election: e.id, nomination: n.id, decision }, ctx.now);
  return { nomination: { id: n.id, appeal: decision, status: decision === "upheld" ? "accepted" : n.status }, audit: seq };
}

/** The Organizer's and co-organizers' view of every nomination, with the reasons. A co-organizer sees email addresses masked. */
export async function nominationsForTeam(ctx: StaffCtx, eid: string) {
  gate(ctx.env); need(ctx, "electView");
  const e = await getElection(ctx.env, ctx.society.id, eid, ctx.now);
  return { nominations: (await nominationsOf(ctx.env, e.id)).map((n) => ({ ...nomView(n, true), ...(ctx.role === "organizer" ? {} : { email: maskEmail(n.email) }) })) };
}

/** The people named for the election see every nomination. Only the inspector of elections sees the email addresses in full. */
export async function nominationsForOfficial(env: Env, now: number, society: SocietyRow, actor: { role: ActorRole; email: string }, eid: string) {
  gate(env);
  if (actor.role !== "returning_officer" && actor.role !== "counting_agent" && actor.role !== "observer") throw new HttpError(403, EL.notOfficial, "forbidden");
  const e = await getElection(env, society.id, eid, now);
  return { nominations: (await nominationsOf(env, e.id)).map((n) => ({ ...nomView(n, true), ...(actor.role === "returning_officer" ? {} : { email: maskEmail(n.email) }) })) };
}

// ------------------------------------------------------------------------------------------------------------------ the final candidate list
const candidateFingerprint = async (e: ElectionRow, posts: Array<PostRow & { candidates: NomRow[] }>) =>
  sha256Hex("election-candidates/v1\n" + canonical({ election: e.id, roll: e.roll_fingerprint ?? "", posts: posts.map((p) => ({ post: p.id, seats: p.seats, kind: p.kind, candidates: p.candidates.map((c) => [c.id, c.name, c.unit, c.statement]) })) }));

export async function publishCandidates(ctx: StaffCtx, eid: string, input: { confirm?: unknown }) {
  gate(ctx.env); need(ctx, "elections");
  const e = await getElection(ctx.env, ctx.society.id, eid, ctx.now);
  if (e.status !== "notice") throw new HttpError(409, EL.notStatus, "bad_status");
  if (!confirmIs(input.confirm, "FINAL")) throw new HttpError(400, EL.confirmFinal, "confirm");
  if (ctx.now < e.withdrawal_close_at) throw new HttpError(409, EL.tooEarlyFinal, "too_early");
  const noms = await nominationsOf(ctx.env, e.id);
  if (noms.some((n) => n.status === "submitted")) throw new HttpError(409, EL.undecided, "undecided");
  if (noms.some((n) => n.appeal_status === "open")) throw new HttpError(409, EL.openAppeals, "open_appeals");
  if (noms.some((n) => n.status === "rejected" && !n.appeal_status && ctx.now <= (n.decided_at ?? 0) + e.appeal_hours * HOUR)) throw new HttpError(409, EL.appealTime, "appeal_time");
  const posts = (await postsOf(ctx.env, e.id)).map((p) => {
    const candidates = noms.filter((n) => n.post_id === p.id && n.status === "accepted").sort((a, b) => cmp(a.name, b.name) || cmp(a.id, b.id));
    const kind: PostRow["kind"] = candidates.length === 0 ? "vacant" : candidates.length <= p.seats ? "unopposed" : "contested";
    return { ...p, kind, candidates };
  });
  const fp = await candidateFingerprint(e, posts);
  const stmts: D1Stmt[] = [
    ctx.env.DB.prepare("UPDATE el_elections SET status = 'candidates_final', final_at = ?, candidates_fingerprint = ? WHERE id = ? AND status = 'notice'").bind(ctx.now, fp, e.id), guardChanged(ctx.env, EL.notStatus),
    ...posts.map((p) => ctx.env.DB.prepare("UPDATE el_posts SET kind = ? WHERE id = ?").bind(p.kind, p.id)),
    eventStmt(ctx.env, ctx.society.id, e.id, ctx.now, "election.candidates_final", "organizer", `The final candidate list was published and fixed: ${posts.filter((p) => p.kind === "contested").length} post(s) to vote on, ${posts.filter((p) => p.kind === "unopposed").length} elected without a vote, ${posts.filter((p) => p.kind === "vacant").length} with no candidate.`),
  ];
  const seq = await commit(ctx.env, ctx.society.id, stmts, "election.candidates_final", await staffActor(ctx.env, ctx.email, ctx.role), { election: e.id, fingerprint: fp, contested: posts.filter((p) => p.kind === "contested").length }, ctx.now);
  return { election: await staffView(ctx, e.id), fingerprint: fp, audit: seq };
}

// ------------------------------------------------------------------------------------------------------------------ open, extend and close voting
/** Nobody who can run the election may stand: the Organizer and every active co-organizer against everyone whose nomination still stands. Checked when voting opens and again when it is made longer or closed, because a co-organizer can be added in between. */
async function assertNoStaffStands(env: Env, societyId: string, eid: string): Promise<void> {
  const staff = await staffEmailsOf(env, societyId);
  const standing = (await env.DB.prepare("SELECT email FROM el_nominations WHERE election_id = ? AND status IN ('submitted','accepted')").bind(eid).all<{ email: string }>()).results;
  if (standing.some((n) => staff.includes(n.email.toLowerCase()))) throw new HttpError(409, EL.staffStands, "staff_stands");
}

export async function openVoting(ctx: StaffCtx, eid: string, input: { confirm?: unknown }) {
  gate(ctx.env); need(ctx, "elections");
  const e = await getElection(ctx.env, ctx.society.id, eid, ctx.now);
  if (e.status !== "candidates_final") throw new HttpError(409, EL.notStatus, "bad_status");
  if (!confirmIs(input.confirm, "OPEN")) throw new HttpError(400, EL.confirmOpen, "confirm");
  if (ctx.now >= e.voting_close_at) throw new HttpError(409, EL.tooLate, "too_late");
  // the person who opens the election cannot be a candidate
  if (await ctx.env.DB.prepare("SELECT 1 AS x FROM el_nominations WHERE election_id = ? AND email = ? AND status IN ('submitted','accepted')").bind(e.id, ctx.email.toLowerCase()).first()) throw new HttpError(409, EL.creatorOpens, "opener_is_candidate");
  // nobody who can run the election may stand, checked again now (a co-organizer may have been added after the nomination), and the inspector of elections does not open the voting
  await assertNoStaffStands(ctx.env, ctx.society.id, e.id);
  if ((await officerOf(ctx.env, e.id)) === ctx.email.toLowerCase()) throw new HttpError(409, EL.openerIsOfficer, "opener_is_officer");
  const roll = await rollLines(ctx.env, e);
  if (e.weighting === "by_list" && !weightGroupsOk(roll)) throw new HttpError(409, EL.weightGroup, "weight_group");
  const seq = await commit(ctx.env, ctx.society.id, [
    ctx.env.DB.prepare("UPDATE el_elections SET status = 'voting', opened_at = ? WHERE id = ? AND status = 'candidates_final'").bind(ctx.now, e.id), guardChanged(ctx.env, EL.notStatus),
    eventStmt(ctx.env, ctx.society.id, e.id, ctx.now, "election.voting_opened", "organizer", "Voting was opened. Votes are accepted between the voting open and close times."),
  ], "election.voting_opened", await staffActor(ctx.env, ctx.email, ctx.role), { election: e.id }, ctx.now);
  return { election: await staffView(ctx, e.id), audit: seq };
}

export async function closeVoting(ctx: StaffCtx, eid: string, input: { confirm?: unknown; reason?: unknown }) {
  gate(ctx.env); need(ctx, "elections");
  const e = await getElection(ctx.env, ctx.society.id, eid, ctx.now);
  if (e.status !== "voting") throw new HttpError(409, EL.notStatus, "bad_status");
  if (!confirmIs(input.confirm, "CLOSE")) throw new HttpError(400, EL.confirmClose, "confirm");
  await assertNoStaffStands(ctx.env, ctx.society.id, e.id);
  const early = ctx.now < e.voting_close_at;
  const reason = clean(input.reason, 300);
  if (early && reason.length < 10) throw new HttpError(400, EL.tooEarlyClose, "need_reason");
  noContactDetails(reason, "the reason");
  const seq = await commit(ctx.env, ctx.society.id, [
    ctx.env.DB.prepare("UPDATE el_elections SET status = 'closed', closed_at = ? WHERE id = ? AND status = 'voting'").bind(ctx.now, e.id), guardChanged(ctx.env, EL.notStatus),
    eventStmt(ctx.env, ctx.society.id, e.id, ctx.now, "election.voting_closed", "organizer", early ? `Voting was closed before the stated time. Reason: ${reason}` : "Voting was closed."),
  ], "election.voting_closed", await staffActor(ctx.env, ctx.email, ctx.role), { election: e.id, early: early ? 1 : 0 }, ctx.now);
  return { election: await staffView(ctx, e.id), audit: seq };
}

/** A longer voting time needs a written reason that everyone can read. The time can only move later, by at most 48 hours each time. */
export async function extendVoting(ctx: StaffCtx, eid: string, input: { until?: unknown; reason?: unknown }) {
  gate(ctx.env); need(ctx, "elections");
  const e = await getElection(ctx.env, ctx.society.id, eid, ctx.now);
  if (e.status !== "voting" || ctx.now >= e.voting_close_at) throw new HttpError(409, EL.notStatus, "bad_status");
  await assertNoStaffStands(ctx.env, ctx.society.id, e.id);
  const until = localToMs(String(input.until ?? ""), tzOf(ctx.society));
  if (until === null || until <= e.voting_close_at || until > e.voting_close_at + 48 * HOUR) throw new HttpError(400, EL.badUntil, "bad_until");
  const reason = clean(input.reason, 300); if (reason.length < 10) throw new HttpError(400, EL.tooShort, "need_reason");
  noContactDetails(reason, "the reason");
  const seq = await commit(ctx.env, ctx.society.id, [
    ctx.env.DB.prepare("UPDATE el_elections SET voting_close_at = ? WHERE id = ? AND status = 'voting' AND voting_close_at = ?").bind(until, e.id, e.voting_close_at), guardChanged(ctx.env, EL.notStatus),
    eventStmt(ctx.env, ctx.society.id, e.id, ctx.now, "election.voting_extended", "organizer", `The voting time was made longer, to ${whenWords(until, tzOf(ctx.society))}. Reason: ${reason}`),
  ], "election.voting_extended", await staffActor(ctx.env, ctx.email, ctx.role), { election: e.id, until }, ctx.now);
  return { election: await staffView(ctx, e.id), audit: seq, mailed: false, note: "The new time is on the public page and in the election trail. Email to every voter is not part of this version." };
}

// ------------------------------------------------------------------------------------------------------------------ postpone (EL-2)
const SCHED_KEYS: Array<[string, (typeof SCHED_COLS)[number]]> = [["nominationsOpen", "nominations_open_at"], ["nominationsClose", "nominations_close_at"], ["withdrawalClose", "withdrawal_close_at"], ["votingOpen", "voting_open_at"], ["votingClose", "voting_close_at"]];

/** A new schedule, with a written reason. Allowed while the election is a draft, in the notice stage, with the final candidate list published, and while voting is on.
 *  Before voting opens the dates move with the same checks as when the election was made (their order), every new date must be in the future, and nominations that have
 *  opened cannot be un-opened. Once voting has opened (verify with a local lawyer): ballots already cast stay sealed and valid, nobody can vote twice (the register is
 *  untouched), only the closing time may move, only later and by at most 48 hours, and never once the closing time has passed (the election then closes by itself).
 *  It is one guarded batch: the new dates, a new notice version, the public record of the old and new dates, the trail line and the signed audit entry. */
export async function postponeElection(ctx: StaffCtx, eid: string, input: { schedule?: unknown; reason?: unknown }) {
  gate(ctx.env); need(ctx, "elections");
  const e = await getElection(ctx.env, ctx.society.id, eid, ctx.now);
  assertNotCancelled(e);
  if (!["draft", "notice", "candidates_final", "voting"].includes(e.status) || (e.status === "voting" && ctx.now >= e.voting_close_at)) throw new HttpError(409, EL.cannotPostpone, "cannot_postpone");
  const tz = tzOf(ctx.society);
  const reason = clean(input.reason, 400);
  if (reason.length < 10 || reason.length > 300) throw new HttpError(400, EL.postponeNeedsReason, "need_reason");
  noContactDetails(reason, "the reason");
  const old = Object.fromEntries(SCHED_COLS.map((c) => [c, e[c]])) as Sched, next = { ...old };
  const sch = (input.schedule && typeof input.schedule === "object" ? input.schedule : {}) as Record<string, unknown>;
  for (const [k, col] of SCHED_KEYS) if (sch[k] !== undefined) { const ms = localToMs(String(sch[k]), tz); if (ms === null) throw new HttpError(400, EL.badTime, "bad_time"); next[col] = ms; }
  const changed = SCHED_COLS.filter((c) => next[c] !== old[c]);
  if (!changed.length) throw new HttpError(400, EL.postponeNothing, "same_schedule");
  // the same order of dates as when the election was made
  if (!(next.nominations_open_at < next.nominations_close_at && next.nominations_close_at <= next.withdrawal_close_at && next.withdrawal_close_at <= next.voting_open_at && next.voting_open_at < next.voting_close_at)) throw new HttpError(400, EL.badOrder, "bad_order");
  if (e.status === "voting") {
    // after voting has opened: only the closing time, only later, at most 48 hours, and the same rule as extending (nobody who runs the election may stand)
    if (changed.some((c) => c !== "voting_close_at")) throw new HttpError(400, EL.postponeVotingFixed, "voting_dates_fixed");
    if (next.voting_close_at <= old.voting_close_at || next.voting_close_at > old.voting_close_at + 48 * HOUR) throw new HttpError(400, EL.badUntil, "bad_until");
    await assertNoStaffStands(ctx.env, ctx.society.id, e.id);
  } else if (e.status !== "draft") {
    if (e.status === "candidates_final" && changed.some((c) => c !== "voting_open_at" && c !== "voting_close_at")) throw new HttpError(400, EL.postponeCandidatesFixed, "candidates_fixed");
    for (const c of changed) {
      if (next[c] <= ctx.now) throw new HttpError(400, EL.postponePast, "date_in_past");
      if (c === "nominations_open_at" && old[c] <= ctx.now) throw new HttpError(400, EL.postponeHistory, "date_passed");
    }
  }
  const version = e.notice_version + 1;
  const votingNow = e.status === "voting";
  const sets = changed.map((c) => c + " = ?").join(", ");
  const recipients = e.roll_voters ?? 0;
  const seq = await commit(ctx.env, ctx.society.id, [
    // the guard reads the stage, the notice version and the closing time this request saw: a postponement, an extension, a close or a cancel that landed first makes this one refuse
    ctx.env.DB.prepare(`UPDATE el_elections SET ${sets}, notice_version = ? WHERE id = ? AND status = ? AND cancelled_at IS NULL AND notice_version = ? AND voting_close_at = ?${votingNow ? " AND voting_close_at > ?" : ""}`)
      .bind(...changed.map((c) => next[c]), version, e.id, e.status, e.notice_version, old.voting_close_at, ...(votingNow ? [ctx.now] : [])), guardChanged(ctx.env, EL.cannotPostpone),
    ctx.env.DB.prepare("INSERT INTO el_schedule (election_id, version, ts, reason, from_json, to_json, audit_seq) VALUES (?, ?, ?, ?, ?, ?, (SELECT IFNULL(MAX(seq), 0) + 1 FROM audit_entries WHERE society_id = ?))")
      .bind(e.id, version, ctx.now, reason, JSON.stringify(old), JSON.stringify(next), ctx.society.id),
    eventStmt(ctx.env, ctx.society.id, e.id, ctx.now, "election.postponed", "organizer",
      `The election was postponed (notice version ${version}). ${changed.map((c) => `${SCHED_KEYS.find((k) => k[1] === c)![0]}: ${whenWords(old[c], tz)} to ${whenWords(next[c], tz)}`).join("; ")}. Reason: ${reason}`, 1000),
  ], "election.postponed", await staffActor(ctx.env, ctx.email, ctx.role), { election: e.id, version, from: e.status, old, next, recipients, reason }, ctx.now);
  return { election: await staffView(ctx, e.id), audit: seq, mailed: false, recipients, note: "The new dates are on the public page and in the election trail, as a new notice version. Email to every voter is not part of this version, as for the notice." };
}

// ------------------------------------------------------------------------------------------------------------------ cancel (EL-2)
/** Cancel an election that has no counted result: from draft, notice, candidates_final, voting or closed. It needs a written reason and the typed word CANCEL, and it is final.
 *  The ballots stay in the database sealed and are never tallied or shown; nobody can vote, count, declare or report a result afterwards (the application refuses, and the
 *  database refuses too: migration 0021). */
export async function cancelElection(ctx: StaffCtx, eid: string, input: { confirm?: unknown; reason?: unknown }) {
  gate(ctx.env); need(ctx, "elections");
  const e = await getElection(ctx.env, ctx.society.id, eid, ctx.now);
  assertNotCancelled(e);
  if (!["draft", "notice", "candidates_final", "voting", "closed"].includes(e.status)) throw new HttpError(409, EL.cannotCancel, "cannot_cancel");
  if (!confirmIs(input.confirm, "CANCEL")) throw new HttpError(400, EL.confirmCancel, "confirm");
  const reason = clean(input.reason, 400);
  if (reason.length < 10 || reason.length > 300) throw new HttpError(400, EL.postponeNeedsReason, "need_reason");
  noContactDetails(reason, "the reason");
  const pid = await pseudonym(ctx.env, ctx.email);
  const seq = await commit(ctx.env, ctx.society.id, [
    ctx.env.DB.prepare("UPDATE el_elections SET cancelled_at = ?, cancel_reason = ?, cancelled_from = ?, cancelled_by = ? WHERE id = ? AND status = ? AND cancelled_at IS NULL").bind(ctx.now, reason, e.status, pid, e.id, e.status), guardChanged(ctx.env, EL.cannotCancel),
    eventStmt(ctx.env, ctx.society.id, e.id, ctx.now, "election.cancelled", "organizer", `The election was canceled. No vote will be counted and no result will be declared. Reason: ${reason}`),
  ], "election.cancelled", await staffActor(ctx.env, ctx.email, ctx.role), { election: e.id, from: e.status, reason }, ctx.now);
  return { election: await staffView(ctx, e.id), audit: seq, mailed: false, note: "The cancellation and its reason are on the public page and in the election trail. Email to every voter is not part of this version." };
}
