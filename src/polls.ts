// TOWNHALL secret voting by emailed link (CHG-TOWNHALL-20261229-SECRETVOTING, 29 Dec 2026). The Organizer's side.
//   * The Organizer sets voting from (date and time) to (date and time), then opens it by hand with a code emailed to them. There is no other time limit, and no extension.
//   * Only a flat or house that is on the final voter list, may vote, and is marked present gets a link: one for each flat, to its one authorised voter.
//   * What is published is for members only (published.ts). The software adds up the sealed ballots after voting ends; nothing is added up before.
// Dark with the product it belongs to: a meeting's vote needs MEETINGS_ENABLED, an election's needs ELECTIONS_ENABLED.
import { HttpError, rateLimit, sendMail } from "./auth";
import { commit, guardExists, guardMissing, pseudonym, pubUnit, staffActor } from "./audit";
import { lineOf, marksOf, trailOf, type Chosen, type Mark } from "./first-voter";
import { couldShowAChoice, type Figures } from "./secrecy";
import { aesDecrypt, deriveKey32, hmacHex, randomHex, randomInt, sha256Hex, timingSafeEqual } from "./vendor/crypto";
import { assertNotCancelled, electionsOn, getElection, nominationsOf, postsOf } from "./elections";
import { presentInSession } from "./elections-links";
import { pickFor, ranked, standings, typeLimit, typeTablesExist, TYPE_LABEL } from "./member-types";
import { itemsOf, mayGoOn, meetingOf, meetingsOn, quorumOf, ruleOf } from "./meeting-core";
import { passes } from "./meeting-motions";
import { localToMs, msToLocal } from "./lists";
import { cleanEmail } from "./text";
import { logActivity } from "./activity";
import { need, seesFull } from "./store";
import { maskEmail, maskName } from "./vendor/masking";
import { tzOf } from "./tz";
import type { D1Stmt, Env } from "./db";
import type { SocietyRow, StaffCtx } from "./store";

export type PollKind = "meeting" | "election";
export const YNA = ["yes", "no", "abstain"] as const;
export const NOTA = "NOTA";
const BATCH = 4; // links mailed in one call: a free Cloudflare request may make only 50 database queries and calls out
const CLAIM_MS = 60_000; // a link being mailed by one request is not mailed again by another

export type Majority = "simple" | "two_thirds" | "three_quarters";
const MAJORITY_WORDS: Record<Majority, string> = { simple: "simple majority", two_thirds: "two thirds needed", three_quarters: "three quarters needed" };
export type Question =
  | { id: string; type: "yna"; title: string; majority: Majority }
  | { id: string; type: "choose"; title: string; seats: number; max: number; nota: boolean; options: Array<{ id: string; name: string; unit: string; statement: string }> }
  | { id: string; type: "unopposed"; title: string; names: string[] };

export interface PollRow {
  id: string; society_id: string; kind: PollKind; ref_id: string; title: string; opens_at: number; closes_at: number; state: "set" | "open"; attendance_session_id: string;
  majorities_json: string; pub_id: string | null; weight_mode: "equal" | "unequal" | null; questions_json: string | null; seal_salt: string; opened_at: number | null; results_json: string | null; results_at: number | null; source_version: number;
}

export const MSG = {
  notFound: "Not found.",
  kind: "Please choose a meeting or an election.",
  times: "Please give voting from and voting to as date and time, with the end after the start and in the future.",
  opened: "Voting has been opened. It cannot be changed.",
  meetingNotReady: "Send the meeting notice first: the agenda is fixed by the notice.",
  noDecisions: "The agenda has no point marked for a decision, so there is nothing to vote on.",
  noAttendance: "Choose an attendance session first: only voters marked present get a voting link.",
  electionNotReady: "The candidates must be final before the vote can be set.",
  alreadyVoted: "Votes have already been cast in this election another way, so it cannot be moved to voting by link.",
  noFinalList: "Publish the final voter list first.",
  twoVoters: (units: string) => `One home has one vote. More than one authorized voter is marked present for: ${units}, and the attendance service does not say who was first. Please use the attendance of this site, or keep one authorized voter for each.`,
  over: "The voting end time has passed.",
  badCode: "That code is not right, or it has expired. Please ask for a new one.",
  notOpen: "Voting has not been opened.",
  publishAttendance: "Publish the attendance first: members see it before voting begins.",
  organizerOnly: "Only the Organizer can do this.",
} as const;

const notFound = () => new HttpError(404, MSG.notFound, "not_found");
export const pollOn = (env: Env, kind: PollKind): boolean => (kind === "meeting" ? meetingsOn(env) : electionsOn(env));
export function requireOn(env: Env, kind: unknown): asserts kind is PollKind {
  if ((kind !== "meeting" && kind !== "election") || !pollOn(env, kind)) throw notFound();
}
const organizer = (ctx: StaffCtx) => { if (ctx.role !== "organizer") throw new HttpError(403, MSG.organizerOnly, "forbidden"); if (ctx.society.erased_at) throw new HttpError(410, "This list's personal data has been erased.", "erased"); };

export async function pollById(env: Env, societyId: string | null, id: string): Promise<PollRow> {
  const p = await env.DB.prepare("SELECT * FROM pl_polls WHERE id = ?").bind(String(id).slice(0, 60)).first<PollRow>();
  if (!p || (societyId !== null && p.society_id !== societyId)) throw notFound();
  requireOn(env, p.kind);
  return p;
}
/** The notice a meeting's agenda stands on now (an election has one ballot paper, so it is always 0). */
const versionOf = async (env: Env, societyId: string, kind: PollKind, refId: string): Promise<number> => (kind === "meeting" ? (await meetingOf(env, societyId, refId)).notice_version : 0);
const pollByRef = async (env: Env, societyId: string, kind: PollKind, refId: string) =>
  env.DB.prepare("SELECT * FROM pl_polls WHERE society_id = ? AND kind = ? AND ref_id = ? AND source_version = ?").bind(societyId, kind, String(refId).slice(0, 60), await versionOf(env, societyId, kind, refId)).first<PollRow>();
/** False once the meeting or election is cancelled, its notice withdrawn, or a new notice sent: such a vote takes no ballot and publishes no result. */
export async function sourceStands(env: Env, p: PollRow): Promise<boolean> {
  if (p.kind === "meeting") {
    const m = await env.DB.prepare("SELECT status, notice_version FROM mtg_meetings WHERE id = ? AND society_id = ?").bind(p.ref_id, p.society_id).first<{ status: string; notice_version: number }>();
    return !!m && m.status !== "draft" && m.status !== "cancelled" && m.notice_version === p.source_version;
  }
  const e = await env.DB.prepare("SELECT cancelled_at FROM el_elections WHERE id = ? AND society_id = ?").bind(p.ref_id, p.society_id).first<{ cancelled_at: number | null }>();
  return !!e && e.cancelled_at === null;
}

/** What is asked, as the meeting or election stands now, and the attendance session that says who is present. */
async function sourceOf(ctx: StaffCtx, kind: PollKind, refId: string, majorities: Record<string, unknown>): Promise<{ title: string; attendance: string; questions: Question[]; weightedByList: boolean | null; pubId: string | null }> {
  const { env, society } = ctx;
  if (kind === "meeting") {
    const m = await meetingOf(env, society.id, refId);
    if (m.status !== "noticed" && m.status !== "open") throw new HttpError(409, MSG.meetingNotReady, "not_ready");
    const questions: Question[] = (await itemsOf(env, m.id)).filter((i) => i.kind === "decision").map((i) => {
      const w = majorities[i.id];
      return { id: i.id, type: "yna", title: i.title, majority: w === "two_thirds" || w === "three_quarters" ? w : "simple" };
    });
    if (!questions.length) throw new HttpError(409, MSG.noDecisions, "nothing_to_vote");
    return { title: m.title, attendance: m.attendance_session_id ?? "", questions, weightedByList: null, pubId: null };
  }
  const e = await getElection(env, society.id, refId, ctx.now);
  assertNotCancelled(e);
  if (e.status !== "candidates_final" && e.status !== "voting") throw new HttpError(409, MSG.electionNotReady, "not_ready");
  if (await env.DB.prepare("SELECT 1 AS x FROM el_voted WHERE election_id = ?").bind(e.id).first()) throw new HttpError(409, MSG.alreadyVoted, "already_voted");
  const [posts, noms] = await Promise.all([postsOf(env, e.id), nominationsOf(env, e.id)]);
  const questions: Question[] = posts.flatMap((p): Question[] => {
    const cands = noms.filter((n) => n.post_id === p.id && n.status === "accepted");
    if (p.kind === "contested") return [{ id: p.id, type: "choose", title: p.title, seats: p.seats, max: p.max_votes, nota: !!e.nota, options: cands.map((n) => ({ id: n.id, name: n.name, unit: pubUnit(n.unit), statement: n.statement })) }];
    return p.kind === "unopposed" ? [{ id: p.id, type: "unopposed", title: p.title, names: cands.map((n) => n.name) }] : [];
  });
  if (!questions.some((q) => q.type === "choose")) throw new HttpError(409, "No post is contested, so there is nothing to vote on.", "nothing_to_vote");
  return { title: e.title, attendance: e.attendance_session_id ?? "", questions, weightedByList: e.weighting === "by_list", pubId: e.roll_pub_id };
}

export interface PollInput { kind?: unknown; refId?: unknown; opensAt?: unknown; closesAt?: unknown; majorities?: unknown; attendanceSessionId?: unknown }
/** Set (or change, until it is opened) the voting times of one meeting or election. */
export async function setPoll(ctx: StaffCtx, input: PollInput) {
  requireOn(ctx.env, input.kind); organizer(ctx);
  const kind = input.kind, refId = String(input.refId ?? "").slice(0, 60);
  const version = await versionOf(ctx.env, ctx.society.id, kind, refId);
  const before = await pollByRef(ctx.env, ctx.society.id, kind, refId);
  // the majority each point needs: what is sent now, or what was saved before
  const majorities = input.majorities && typeof input.majorities === "object" && !Array.isArray(input.majorities) ? (input.majorities as Record<string, unknown>) : before ? (JSON.parse(before.majorities_json) as Record<string, unknown>) : {};
  const src = await sourceOf(ctx, kind, refId, majorities);
  const tz = tzOf(ctx.society);
  const from = localToMs(String(input.opensAt ?? ""), tz), to = localToMs(String(input.closesAt ?? ""), tz);
  if (from === null || to === null || to <= from || to <= ctx.now) throw new HttpError(400, MSG.times, "times");
  const attendance = src.attendance || String(input.attendanceSessionId ?? "").slice(0, 60);
  if (!attendance || !(await ctx.env.DB.prepare("SELECT 1 AS x FROM att_sessions WHERE id = ? AND society_id = ?").bind(attendance, ctx.society.id).first())) throw new HttpError(409, MSG.noAttendance, "no_attendance");
  const old = before;
  if (old?.state === "open") throw new HttpError(409, MSG.opened, "opened");
  const id = old?.id ?? "pl_" + randomHex(12), majJson = JSON.stringify(Object.fromEntries(Object.entries(majorities).filter(([k, v]) => k.length <= 60 && (v === "two_thirds" || v === "three_quarters")).slice(0, 200))) /* only the points that need more than a simple majority */;
  const stmt = old
    ? ctx.env.DB.prepare("UPDATE pl_polls SET title = ?, opens_at = ?, closes_at = ?, attendance_session_id = ?, majorities_json = ? WHERE id = ? AND state = 'set'").bind(src.title, from, to, attendance, majJson, id)
    : ctx.env.DB.prepare("INSERT INTO pl_polls (id, society_id, kind, ref_id, title, opens_at, closes_at, attendance_session_id, majorities_json, seal_salt, created_by, created_at, source_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(id, ctx.society.id, kind, refId, src.title, from, to, attendance, majJson, randomHex(16), await pseudonym(ctx.env, ctx.email), ctx.now, version);
  await commit(ctx.env, ctx.society.id, [stmt], "poll.set", await staffActor(ctx.env, ctx.email, ctx.role), { poll: id, kind, ref: refId, from, to }, ctx.now);
  return showPoll(ctx, id);
}

const codeHash = (env: Env, pid: string, code: string) => hmacHex(env.PEPPER, `pollopen|${pid}|${code}`);
/** A six-digit code to the Organizer's own email address: opening voting is done by hand, by the person who is signed in and can read that mail. */
export async function sendOpenCode(ctx: StaffCtx, pid: string) {
  const p = await pollById(ctx.env, ctx.society.id, pid); organizer(ctx);
  if (p.state === "open") throw new HttpError(409, MSG.opened, "opened");
  if (ctx.now >= p.closes_at) throw new HttpError(409, MSG.over, "too_late");
  await rateLimit(ctx.env, `poll-code:${p.id}`, 5, 3_600_000, ctx.now, "Several codes were sent already. Please check the inbox, or try again in an hour.");
  const code = String(randomInt(1_000_000)).padStart(6, "0");
  await ctx.env.DB.prepare("INSERT INTO pl_codes (poll_id, email, code_hash, expires_at) VALUES (?, ?, ?, ?) ON CONFLICT(poll_id) DO UPDATE SET email = excluded.email, code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0")
    .bind(p.id, ctx.email, await codeHash(ctx.env, p.id, code), ctx.now + 10 * 60_000).run();
  await sendMail(ctx.env, ctx.email, `Code to open voting: ${p.title}`, `The six-digit code to open voting for ${p.title}, ${ctx.society.name}, is ${code}.\n\nIt works for 10 minutes and only once. Voting opens only when you type it.\n\nTownhall Records`, "otp-poll", ctx.now, ctx.society.id);
  return { sent: true, minutes: 10 };
}

interface Line { unit: string; unit_key: string; name: string; email: string; weight_milli: number }
/** The authorized voters on the pinned final list (a home may have more than one). */
const eligibleLines = async (env: Env, pubId: string) =>
  (await env.DB.prepare("SELECT unit, unit_key, name, email, weight_milli FROM publication_rows WHERE publication_id = ? AND is_voter = 1 AND can_vote = 1 ORDER BY seq").bind(pubId).all<Line>()).results;

interface Choice { flat_key: string; unit: string; kind: "first" | "voter" | "proxy" | "none"; name: string; email: string; weight_milli: number | null }
export const choicesOf = async (env: Env, pid: string): Promise<Map<string, Choice>> => new Map((await env.DB.prepare("SELECT flat_key, unit, kind, name, email, weight_milli FROM pl_choices WHERE poll_id = ?").bind(pid).all<Choice>()).results.map((c) => [c.flat_key, c]));
/** An election votes on the list its notice fixed; a meeting on the newest final list. */
export const listOf = async (env: Env, societyId: string, kind: PollKind, refId: string) => {
  if (kind === "election") {
    const e = await env.DB.prepare("SELECT roll_pub_id, weighting FROM el_elections WHERE id = ? AND society_id = ?").bind(refId, societyId).first<{ roll_pub_id: string | null; weighting: string }>();
    return e?.roll_pub_id ? { id: e.roll_pub_id, weighted: e.weighting === "by_list" } : null;
  }
  const l = await latestList(env, societyId);
  return l ? { id: l.id, weighted: l.weight_mode === "unequal" } : null;
};
const latestList = (env: Env, societyId: string) => env.DB.prepare("SELECT id, weight_mode FROM publications WHERE society_id = ? AND kind = 'frozen' ORDER BY seq DESC LIMIT 1").bind(societyId).first<{ id: string; weight_mode: "equal" | "unequal" }>();

/** The voters of one vote: those of its list, and those the Organizer added to an election after its notice. */
export async function pollLines(env: Env, pid: string, pubId: string): Promise<Line[]> {
  const added = (await env.DB.prepare("SELECT unit, flat_key AS unit_key, name, email, weight_milli FROM pl_added WHERE poll_id = ? ORDER BY added_at, email").bind(pid).all<Line>()).results;
  return [...(await eligibleLines(env, pubId)), ...added];
}

/** A home that gets no voter, or where the person the Organizer named is not the one who gets the vote. */
export interface Warning { unit: string; why: string }

/**
 * One voter for each home that gets the vote. The Organizer's choice for a home comes first: a named voter (who must be marked present), a proxy (who gets the home's vote on the
 * Organizer's record), or nobody; and a weight of the Organizer's own. Without a choice, the authorized voter marked present first votes. Any doubt about attendance is an error, never "present".
 * The weight of each line that comes back is the weight that vote carries. `choices` says where the default chose among several.
 */
async function presentVoters(env: Env, societyId: string, pid: string, sessionId: string, lines: Line[], listWeighted: boolean, now: number): Promise<{ voters: Line[]; choices: Chosen[]; missing: string[]; warnings: Warning[] }> {
  const decided = await choicesOf(env, pid);
  const homes = new Map<string, Line[]>();
  for (const l of lines) { const h = homes.get(l.unit_key); if (h) h.push(l); else homes.set(l.unit_key, [l]); }
  const voters: Line[] = [], choices: Chosen[] = [], missing: string[] = [], warnings: Warning[] = [];
  const weighed = (l: Line, c: Choice | undefined): Line => ({ ...l, weight_milli: c?.weight_milli ?? (listWeighted ? l.weight_milli : 1000) });
  const local = !!(await env.DB.prepare("SELECT 1 AS x FROM att_sessions WHERE id = ? AND society_id = ?").bind(sessionId, societyId).first());
  const byHome = new Map<string, Mark[]>();
  if (local) for (const m of await marksOf(env, societyId, sessionId)) { const a = byHome.get(m.unitKey); if (a) a.push(m); else byHome.set(m.unitKey, [m]); }
  const both: string[] = [];
  // member types: who may vote at all, and who goes before whom (member-types.ts). Without them every line stands alike.
  const standing = await standings(env, societyId, pid, now);
  const of = (l: Line) => standing(l.unit_key, l.email);
  const mail = (l: Line) => l.email.trim().toLowerCase();
  for (const [key, h] of homes) {
    const c = decided.get(key);
    if (c?.kind === "none") { warnings.push({ unit: h[0]!.unit, why: "no voter: the Organizer chose that nobody votes" }); continue; }
    // who is marked present, earliest first. The separate Attendance service answers yes or no, without the time.
    const here: Line[] = [];
    if (local) for (const m of byHome.get(key) ?? []) { const l = h.find((x) => mail(x) === m.email); if (l) here.push(l); }
    else for (const l of h) if (await presentInSession(env, societyId, sessionId, l.unit_key, l.email, l.unit)) here.push(l);
    const court = here.find((l) => of(l).court && of(l).mayVote); // a court's proxy goes before any choice of the Organizer
    // a chosen voter or typed proxy the rules do not let vote is passed over, and the home is decided as if nothing had been chosen
    const picked = c?.kind === "voter" ? h.find((l) => mail(l) === c.email.toLowerCase()) : undefined;
    const chosen = picked && of(picked).mayVote ? mail(picked) : "";
    const typed = c?.kind === "proxy" && standing(key, c.email).mayVote;
    const barred = (c?.kind === "voter" && !chosen) || (c?.kind === "proxy" && !typed); // the Organizer's pick cannot be used: always said at opening
    // the first owner goes before a proxy, also one the Organizer picked by hand
    const owner = (typed && !standing(key, c!.email).court) || (chosen && of(picked!).proxy) ? here.find((l) => of(l).firstOwner && of(l).mayVote) : undefined;
    if (typed && !court && !owner) { voters.push(weighed({ ...h[0]!, name: c!.name, email: c!.email }, c)); continue; }
    let line = court ?? owner;
    if (!line && chosen) line = here.find((l) => mail(l) === chosen);
    if (!line && !chosen) {
      const can = here.filter((l) => of(l).mayVote);
      // without times two people of one home cannot be put in order, unless the types alone decide it
      const byType = can.some((l) => of(l).firstOwner) && can.every((l) => of(l).firstOwner || of(l).proxy);
      if (!local && can.length > 1 && !byType) { both.push(can[0]!.unit); continue; }
      line = ranked(here, of);
    }
    const unit = h[0]!.unit, BARRED = "the person named may not vote";
    if (!line) {
      if (chosen) missing.push(unit);
      const why = chosen ? "the voter named is not marked present" : here.length ? "nobody who may vote is marked present" : "nobody is marked present";
      warnings.push({ unit, why: `no voter: ${barred ? `${BARRED}, and ` : ""}${why}` });
      continue;
    }
    voters.push(weighed(line, c));
    const email = mail(line);
    if (barred) warnings.push({ unit, why: `${BARRED}; another person of this unit gets the vote` });
    else if (typed || (chosen && chosen !== email)) warnings.push({ unit, why: "a court's proxy or the first owner goes before the person named" });
    const mark = (byHome.get(key) ?? []).find((m) => m.email === email);
    if (mark && email !== chosen && h.length > 1) choices.push({ unit: line.unit, email, mark, excluded: h.map(mail).filter((e) => e !== email), ...(here[0] === line ? {} : { byType: true }) });
  }
  if (both.length) throw new HttpError(409, MSG.twoVoters(both.slice(0, 20).join(", ")), "two_voters");
  return { voters, choices, missing, warnings };
}

/** Before voting opens: every home of the final list, its authorized voters, who is marked present, and the Organizer's choice. */
export async function listHomes(ctx: StaffCtx, pid: string) {
  const p = await pollById(ctx.env, ctx.society.id, pid); need(ctx, "view");
  const full = seesFull(ctx);
  const list = await listOf(ctx.env, ctx.society.id, p.kind, p.ref_id);
  const pub = p.pub_id ?? list?.id;
  if (!pub) throw new HttpError(409, MSG.noFinalList, "no_final_list");
  const listWeighted = list?.weighted ?? false;
  const decided = await choicesOf(ctx.env, p.id);
  const ids = new Map((await ctx.env.DB.prepare("SELECT id, unit_key, lower(email) AS e FROM voters WHERE society_id = ? AND status <> 'removed'").bind(ctx.society.id).all<{ id: string; unit_key: string; e: string }>()).results.map((v) => [`${v.unit_key}|${v.e}`, v.id]));
  const marks = new Set((await marksOf(ctx.env, ctx.society.id, p.attendance_session_id)).map((m) => `${m.unitKey}|${m.email}`));
  const homes = new Map<string, { unit: string; weight: number; ownWeight: boolean; choice: string; chosen: string; chosenName: string; voters: Array<{ voterId: string; name: string; email: string; present: boolean }> }>();
  for (const l of await pollLines(ctx.env, p.id, pub)) {
    const c = decided.get(l.unit_key);
    const h = homes.get(l.unit_key) ?? { unit: l.unit, weight: (c?.weight_milli ?? (listWeighted ? l.weight_milli : 1000)) / 1000, ownWeight: c?.weight_milli != null, choice: c?.kind ?? "first", chosen: full ? c?.email ?? "" : "", chosenName: full ? c?.name ?? "" : "", voters: [] };
    const k = `${l.unit_key}|${l.email.trim().toLowerCase()}`;
    h.voters.push({ voterId: ids.get(k) ?? "", name: full ? l.name : maskName(l.name), email: full ? l.email : maskEmail(l.email), present: marks.has(k) });
    homes.set(l.unit_key, h);
  }
  // while some types may only attend, a person named by hand may need a type: the page asks for it
  const types = (await typeLimit(ctx.env, ctx.society.id)) ? TYPE_LABEL : null;
  return { types, opened: p.state === "open", mayChange: ctx.role === "organizer" && p.state !== "open", attendanceSessionId: p.attendance_session_id, homes: [...homes.values()] };
}

/**
 * The Organizer adds a voter to an election after its notice, until voting is opened. The person must be an authorized voter on the newest final voter list
 * (the Organizer adds them there, by opening the list again and publishing it). The addition is logged; the caller then emails the person.
 */
export async function addVoter(ctx: StaffCtx, pid: string, input: { email?: unknown; unit?: unknown }) {
  const p = await pollById(ctx.env, ctx.society.id, pid); organizer(ctx);
  if (p.kind !== "election") throw new HttpError(409, "A meeting votes on the newest final voter list, so nobody needs adding here.", "not_election");
  if (p.state === "open") throw new HttpError(409, MSG.opened, "opened");
  if (!(await sourceStands(ctx.env, p))) throw new HttpError(409, "This election was canceled, so no voter can be added.", "canceled");
  if ((await ctx.env.DB.prepare("SELECT status FROM att_sessions WHERE id = ? AND society_id = ?").bind(p.attendance_session_id, ctx.society.id).first<{ status: string }>())?.status === "closed") {
    // an election linked to a session keeps that session, so only an unlinked one can be moved to an open session
    const linked = !!(await ctx.env.DB.prepare("SELECT 1 AS x FROM el_elections WHERE id = ? AND attendance_session_id IS NOT NULL").bind(p.ref_id).first());
    throw new HttpError(409, `The attendance session of this election is closed, so a new voter could not be marked present.${linked ? " No voter can be added." : " Choose an open session and save the voting times again first."}`, "session_closed");
  }
  const em = cleanEmail(String(input.email ?? "")); if (!em.ok) throw new HttpError(400, "Please type the email address of the person who votes.", "email_required");
  const own = await listOf(ctx.env, ctx.society.id, p.kind, p.ref_id), latest = await latestList(ctx.env, ctx.society.id);
  if (!own || !latest) throw new HttpError(409, MSG.noFinalList, "no_final_list");
  const want = String(input.unit ?? "").trim().toUpperCase();
  const found = (await eligibleLines(ctx.env, latest.id)).filter((l) => l.email.trim().toLowerCase() === em.value && (!want || l.unit.toUpperCase() === want));
  if (!found.length) throw new HttpError(404, "That person is not an authorized voter on the newest final voter list. Add them there, publish the final list again, then add them here.", "not_on_list");
  if (found.length > 1) throw new HttpError(400, "This email address is on more than one home. Please give the home as well.", "which_one");
  const l = found[0]!;
  if ((await pollLines(ctx.env, p.id, own.id)).some((x) => x.unit_key === l.unit_key && x.email.trim().toLowerCase() === em.value)) throw new HttpError(409, "That person is already a voter in this election.", "exists");
  await commit(ctx.env, ctx.society.id, [
    ctx.env.DB.prepare("INSERT INTO pl_added (poll_id, flat_key, unit, name, email, weight_milli, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(p.id, l.unit_key, l.unit, l.name, em.value, l.weight_milli, await pseudonym(ctx.env, ctx.email), ctx.now),
    ctx.env.DB.prepare("INSERT INTO activity_log (ts, society_id, action, email, ip) VALUES (?, ?, ?, ?, ?)").bind(ctx.now, ctx.society.id, `Voter added to the election after its notice: ${em.value}, home ${pubUnit(l.unit)}`.slice(0, 600), ctx.email, ctx.env.requestIp ?? ""),
  ], "poll.voter_added", await staffActor(ctx.env, ctx.email, ctx.role), { poll: p.id, unit: pubUnit(l.unit), voter: await pseudonym(ctx.env, em.value), list: latest.id }, ctx.now);
  return { poll: p, unitKey: l.unit_key, email: em.value };
}

/** The Organizer sets or changes, until voting is opened, who votes for one home and with what weight. Each change is logged. */
export async function setHome(ctx: StaffCtx, pid: string, input: { unit?: unknown; choice?: unknown; email?: unknown; name?: unknown; weight?: unknown; type?: unknown; appointment?: unknown }) {
  const p = await pollById(ctx.env, ctx.society.id, pid); organizer(ctx);
  if (p.state === "open") throw new HttpError(409, MSG.opened, "opened");
  const pub = await listOf(ctx.env, ctx.society.id, p.kind, p.ref_id);
  if (!pub) throw new HttpError(409, MSG.noFinalList, "no_final_list");
  const want = String(input.unit ?? "").trim().toUpperCase();
  const lines = (await pollLines(ctx.env, p.id, pub.id)).filter((l) => l.unit.toUpperCase() === want);
  if (!lines.length) throw new HttpError(404, "That home is not on the final voter list.", "not_found");
  const kind = input.choice === "voter" || input.choice === "proxy" || input.choice === "none" ? input.choice : input.choice === "first" || input.choice === undefined ? "first" : null;
  if (!kind) throw new HttpError(400, "Please choose who votes for this home.", "choice");
  let email = "", name = "";
  if (kind === "voter" || kind === "proxy") {
    const em = cleanEmail(String(input.email ?? "")); if (!em.ok) throw new HttpError(400, "Please type the email address of the person who votes.", "email_required");
    email = em.value;
    if (kind === "voter") { const l = lines.find((x) => x.email.trim().toLowerCase() === email); if (!l) throw new HttpError(400, "That person is not an authorized voter of this home. Authorize them on the voter list first.", "not_authorized"); name = l.name; }
    else { name = String(input.name ?? "").trim().slice(0, 80); if (name.length < 2) throw new HttpError(400, "Please type the name of the proxy.", "name"); }
  }
  const typed = await typeTablesExist(ctx.env);
  const pick = typed && (kind === "voter" || kind === "proxy") ? await pickFor(ctx.env, ctx.society.id, lines[0]!.unit_key, email, kind === "proxy", input) : null;
  // a weight is changed only when one is sent; "list" goes back to the list's own
  let weight: number | null = (await choicesOf(ctx.env, p.id)).get(lines[0]!.unit_key)?.weight_milli ?? null;
  if (input.weight === "list") weight = null;
  else if (input.weight !== undefined && input.weight !== null && String(input.weight).trim() !== "") {
    const w = Number(input.weight); if (!Number.isFinite(w) || w <= 0 || w > 1_000_000) throw new HttpError(400, "Please give the weight as a number above 0.", "weight");
    weight = Math.round(w * 1000);
  }
  const by = await pseudonym(ctx.env, ctx.email), unit = lines[0]!.unit;
  const words = kind === "voter" ? `voter ${email}` : kind === "proxy" ? `proxy ${name} (${email})` : kind === "none" ? "nobody votes" : "the authorized voter marked present first";
  await commit(ctx.env, ctx.society.id, [
    ctx.env.DB.prepare("INSERT INTO pl_choices (poll_id, flat_key, unit, kind, name, email, weight_milli, set_by, set_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(poll_id, flat_key) DO UPDATE SET kind = excluded.kind, name = excluded.name, email = excluded.email, weight_milli = excluded.weight_milli, set_by = excluded.set_by, set_at = excluded.set_at")
      .bind(p.id, lines[0]!.unit_key, unit, kind, name, email, weight, by, ctx.now),
    ...(typed ? [ctx.env.DB.prepare("DELETE FROM member_type_picks WHERE poll_id = ? AND flat_key = ?").bind(p.id, lines[0]!.unit_key)] : []),
    ...(pick ? [ctx.env.DB.prepare("INSERT INTO member_type_picks (poll_id, society_id, flat_key, email, type, appointment, set_by, set_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(p.id, ctx.society.id, lines[0]!.unit_key, email, pick.type, pick.appointment, by, ctx.now)] : []),
    ctx.env.DB.prepare("INSERT INTO activity_log (ts, society_id, action, email, ip) VALUES (?, ?, ?, ?, ?)").bind(ctx.now, ctx.society.id, `Organizer's choice for home ${pubUnit(unit)}: ${words}${weight === null ? "" : `, weight ${weight / 1000}`}`.slice(0, 600), ctx.email, ctx.env.requestIp ?? ""),
  ], "poll.home_set", await staffActor(ctx.env, ctx.email, ctx.role), { poll: p.id, unit: pubUnit(unit), choice: kind, ...(email ? { voter: await pseudonym(ctx.env, email) } : {}), ...(weight === null ? {} : { weightMilli: weight }), ...(pick ? { memberType: pick.type } : {}) }, ctx.now);
  return listHomes(ctx, p.id);
}

/**
 * Which voter of a home with several got the vote, and who was left out: written in the same batch as the voters themselves (both or neither),
 * in a fixed number of statements however many homes there are. `trail` goes into the signed entry; `stmts` are the log lines.
 */
async function choiceRecords(ctx: StaffCtx, pubId: string, choices: Chosen[]): Promise<{ trail: Record<string, any>; stmts: D1Stmt[] }> {
  if (!choices.length) return { trail: {}, stmts: [] };
  const team = (await ctx.env.DB.prepare("SELECT email FROM memberships WHERE society_id = ? AND status = 'active'").bind(ctx.society.id).all<{ email: string }>()).results;
  const names = new Map<string, string>();
  for (const t of team) names.set(await pseudonym(ctx.env, t.email.toLowerCase()), t.email);
  const list = (await ctx.env.DB.prepare("SELECT seq FROM publications WHERE id = ?").bind(pubId).first<{ seq: number }>())?.seq ?? 0;
  const lines = choices.map((c) => lineOf(ctx.society, list, c, c.mark.method === "email" ? c.email : names.get(c.mark.by) ?? "a team member").slice(0, 600));
  return {
    trail: { firstVoters: await Promise.all(choices.map((c) => trailOf(ctx.env, c))) },
    // the email ID and address of the line are those of the person doing this now; the line itself names the voters
    stmts: [ctx.env.DB.prepare("INSERT INTO activity_log (ts, society_id, action, email, ip) SELECT ?, ?, j.value, ?, ? FROM json_each(?) j").bind(ctx.now, ctx.society.id, ctx.email, ctx.env.requestIp ?? "", JSON.stringify(lines))],
  };
}

// one statement for hundreds of voters, so a large list stays inside what one request may do
const addVoters = (env: Env, pid: string, lines: Line[], now: number) => Array.from({ length: Math.ceil(lines.length / 400) }, (_, i) =>
  env.DB.prepare("INSERT OR IGNORE INTO pl_voters (poll_id, flat_key, unit, name, email, weight_milli, added_at) SELECT ?, json_extract(j.value,'$[0]'), json_extract(j.value,'$[1]'), json_extract(j.value,'$[2]'), json_extract(j.value,'$[3]'), json_extract(j.value,'$[4]'), ? FROM json_each(?) j")
    .bind(pid, now, JSON.stringify(lines.slice(i * 400, i * 400 + 400).map((l) => [l.unit_key, l.unit, l.name, l.email.trim().toLowerCase(), l.weight_milli]))));

/** One line of the attendance as it stood when voting opened: home, the voter's private code, when marked (0 when the separate service does not say), by whom (private code), and how. */
export type SheetMark = [string, string, number, string, "email" | "organizer" | "service"];
/** Only verified voters of the list this vote stands on: nobody else is kept. */
async function attendanceAtOpening(env: Env, societyId: string, pid: string, sessionId: string, lines: Line[], present: Line[]): Promise<SheetMark[]> {
  const of = async (l: Line, ts: number, by: string, how: SheetMark[4]): Promise<SheetMark> => [pubUnit(l.unit), await pseudonym(env, l.email.trim().toLowerCase()), ts, by, how];
  if (await env.DB.prepare("SELECT 1 AS x FROM att_sessions WHERE id = ? AND society_id = ?").bind(sessionId, societyId).first()) {
    const byKey = new Map(lines.map((l) => [`${l.unit_key}|${l.email.trim().toLowerCase()}`, l]));
    const out: SheetMark[] = [];
    for (const m of await marksOf(env, societyId, sessionId)) { const l = byKey.get(`${m.unitKey}|${m.email}`); if (l) out.push(await of(l, m.at, m.by, m.method)); }
    return out;
  }
  const proxied = new Set([...(await choicesOf(env, pid)).values()].filter((c) => c.kind === "proxy").map((c) => c.flat_key));
  return Promise.all(present.filter((l) => !proxied.has(l.unit_key)).map((l) => of(l, 0, "", "service")));
}

/** When the Organizer published the attendance of a vote, or null. Kept in the signed trail, so it cannot be changed or taken back. */
export const attendancePublishedAt = async (env: Env, societyId: string, pid: string): Promise<number | null> =>
  (await env.DB.prepare("SELECT ts FROM audit_entries WHERE society_id = ? AND type = 'poll.attendance_published' AND json_extract(entry_json, '$.payload.poll') = ? ORDER BY seq LIMIT 1").bind(societyId, pid).first<{ ts: number }>())?.ts ?? null;

/** The Organizer publishes the attendance to members, before voting begins. What they see follows the marks until voting is opened, and is frozen then. */
export async function publishAttendance(ctx: StaffCtx, pid: string) {
  const p = await pollById(ctx.env, ctx.society.id, pid); organizer(ctx);
  if ((await attendancePublishedAt(ctx.env, ctx.society.id, p.id)) !== null) return showPoll(ctx, p.id);
  if (p.state === "open") throw new HttpError(409, MSG.opened, "opened");
  if (!(await listOf(ctx.env, ctx.society.id, p.kind, p.ref_id))) throw new HttpError(409, MSG.noFinalList, "no_final_list");
  await commit(ctx.env, ctx.society.id, [], "poll.attendance_published", await staffActor(ctx.env, ctx.email, ctx.role), { poll: p.id }, ctx.now);
  await logActivity(ctx.env, { ts: ctx.now, societyId: ctx.society.id, email: ctx.email, ip: ctx.env.requestIp, action: `Attendance published to members: ${p.title}` });
  return showPoll(ctx, p.id);
}

/** The Organizer types the code: voting is opened, what is asked is fixed, the list of who is allowed is drawn from attendance, and the first links are mailed. */
export async function openPoll(ctx: StaffCtx, pid: string, input: { code?: unknown; ackWarnings?: unknown }) {
  const p = await pollById(ctx.env, ctx.society.id, pid); organizer(ctx);
  const { env, society } = ctx;
  if (p.state === "open") throw new HttpError(409, MSG.opened, "opened");
  if (ctx.now >= p.closes_at) throw new HttpError(409, MSG.over, "too_late");
  const row = await env.DB.prepare("SELECT code_hash, expires_at, attempts FROM pl_codes WHERE poll_id = ? AND email = ?").bind(p.id, ctx.email).first<{ code_hash: string; expires_at: number; attempts: number }>();
  const code = String(input.code ?? "").replace(/\s/g, "");
  const bad = new HttpError(401, MSG.badCode, "bad_code");
  if (!row || row.expires_at <= ctx.now || row.attempts >= 5) throw bad;
  if (!/^\d{6}$/.test(code) || !timingSafeEqual(row.code_hash, await codeHash(env, p.id, code))) { await env.DB.prepare("UPDATE pl_codes SET attempts = attempts + 1 WHERE poll_id = ?").bind(p.id).run(); throw bad; }

  if ((await attendancePublishedAt(env, society.id, p.id)) === null) throw new HttpError(409, MSG.publishAttendance, "publish_attendance");
  const src = await sourceOf(ctx, p.kind, p.ref_id, JSON.parse(p.majorities_json) as Record<string, unknown>);
  const pub = await listOf(env, society.id, p.kind, p.ref_id);
  if (!pub) throw new HttpError(409, MSG.noFinalList, "no_final_list");
  const listWeighted = pub.weighted;
  // the choices as read now: if one is changed at the same moment, the opening is refused and asked again
  // read as the database writes it and handed back unchanged: large sums must never pass through a JavaScript number
  const stamp = await env.DB.prepare("SELECT (SELECT COUNT(*) || ':' || IFNULL(MAX(set_at), 0) || ':' || IFNULL(SUM(IFNULL(weight_milli, 0) + length(kind) + length(email)), 0) FROM pl_choices WHERE poll_id = ?) AS v").bind(p.id).first<{ v: string }>();
  const marks = await env.DB.prepare("SELECT (SELECT COUNT(*) || ':' || IFNULL(SUM(marked_at), 0) FROM att_marks WHERE session_id = ?) AS v").bind(p.attendance_session_id).first<{ v: string }>();
  const lines = await pollLines(env, p.id, pub.id);
  const { voters: present, choices, missing, warnings } = await presentVoters(env, society.id, p.id, p.attendance_session_id, lines, listWeighted, ctx.now);
  // choices cannot be changed once voting is open, so every home that loses its vote or its named person is said first, and the Organizer goes on knowingly
  if (warnings.length && input.ackWarnings !== true) throw new HttpError(409, `Please check before voting opens. ${warnings.map((w) => `${w.unit}: ${w.why}.`).join(" ")}`, "open_warnings");
  const attendance = await attendanceAtOpening(env, society.id, p.id, p.attendance_session_id, lines, present);
  // weighted when the list says so, or when the Organizer gave some home a weight of its own
  const weighted = listWeighted || [...(await choicesOf(env, p.id)).values()].some((c) => c.weight_milli !== null && c.weight_milli !== 1000);
  const told = await choiceRecords(ctx, pub.id, choices);
  await commit(env, society.id, [
    guardExists(env, MSG.opened, "SELECT 1 FROM pl_polls WHERE id = ? AND state = 'set'", p.id),
    guardExists(env, MSG.badCode, "SELECT 1 FROM pl_codes WHERE poll_id = ? AND code_hash = ?", p.id, row.code_hash),
    ...(p.kind === "election" ? [guardMissing(env, MSG.alreadyVoted, "SELECT 1 FROM el_voted WHERE election_id = ?", p.ref_id)] : []),
    env.DB.prepare("DELETE FROM pl_codes WHERE poll_id = ?").bind(p.id),
    guardExists(env, "A choice for a home was changed at the same moment. Please open voting again.", "SELECT 1 WHERE (SELECT COUNT(*) || ':' || IFNULL(MAX(set_at), 0) || ':' || IFNULL(SUM(IFNULL(weight_milli, 0) + length(kind) + length(email)), 0) FROM pl_choices WHERE poll_id = ?) = ?", p.id, stamp!.v),
    guardExists(env, "Attendance was changed at the same moment. Please open voting again.", "SELECT 1 WHERE (SELECT COUNT(*) || ':' || IFNULL(SUM(marked_at), 0) FROM att_marks WHERE session_id = ?) = ?", p.attendance_session_id, marks!.v),
    ...addVoters(env, p.id, present, ctx.now),
    ...told.stmts,
    env.DB.prepare("UPDATE pl_polls SET state = 'open', title = ?, pub_id = ?, source_version = ?, weight_mode = ?, questions_json = ?, opened_at = ?, opened_by = ? WHERE id = ? AND state = 'set'")
      .bind(src.title, pub.id, await versionOf(env, society.id, p.kind, p.ref_id), weighted ? "unequal" : "equal", JSON.stringify(src.questions), ctx.now, await pseudonym(env, ctx.email), p.id),
  ], "poll.opened", await staffActor(env, ctx.email, ctx.role), { poll: p.id, kind: p.kind, ref: p.ref_id, list: pub.id, allowed: present.length, listWeighted, attendance, ...told.trail }, ctx.now);
  return { opened: true, sent: 0, waiting: present.length, noLink: missing, warnings };
}

export const linkHash = (token: string) => sha256Hex(`voter-list/link/v1|${token}`);
const when = (ms: number, society: SocietyRow) => msToLocal(ms, tzOf(society)).replace("T", " ");

/** Mails the unique voting link to allowed voters who have none yet (at most a batch in one call). A link is stored only as a hash. */
async function mailLinks(env: Env, society: SocietyRow, p: PollRow, origin: string, now: number, onlyFlat?: string) {
  const rows = (await env.DB.prepare(`SELECT flat_key, unit, email FROM pl_voters v WHERE v.poll_id = ? AND ${onlyFlat === undefined ? "v.sent_at IS NULL" : "v.flat_key = ?"} AND NOT EXISTS (SELECT 1 FROM pl_voted d WHERE d.poll_id = v.poll_id AND d.flat_key = v.flat_key) ORDER BY IFNULL(v.tried_at, 0), v.unit LIMIT ${BATCH}`)
    .bind(...(onlyFlat === undefined ? [p.id] : [p.id, onlyFlat])).all<{ flat_key: string; unit: string; email: string }>()).results;
  let sent = 0, problem = "";
  const results = `${origin}/results/#list=${society.verify_slug}&vote=${p.id}`;
  for (const r of rows) {
    const token = randomHex(16);
    const claim = onlyFlat === undefined
      ? await env.DB.prepare("UPDATE pl_voters SET tried_at = ? WHERE poll_id = ? AND flat_key = ? AND sent_at IS NULL AND (tried_at IS NULL OR tried_at <= ?)").bind(now, p.id, r.flat_key, now - CLAIM_MS).run()
      : await env.DB.prepare("UPDATE pl_voters SET tried_at = ? WHERE poll_id = ? AND flat_key = ?").bind(now, p.id, r.flat_key).run();
    if (!claim.meta?.changes) continue;
    try {
      await sendMail(env, r.email, `Voting link: ${p.title}`,
        `${society.name}\n${p.title}\nHome: ${r.unit}\n\nVoting is from ${when(p.opens_at, society)} to ${when(p.closes_at, society)}.\n\nThe personal voting link (do not forward it; whoever has it can vote for this home):\n${origin}/ballot/#v=${token}\n\nThe vote is secret. The choices are shown once more before the final submit, and after that they cannot be changed.\n\nWho was allowed to vote, and the result after voting ends:\n${results}\n\nTownhall Records`, "ballot-link", now, society.id);
    } catch (e) {
      problem = e instanceof HttpError ? e.message : "The email could not be sent.";
      if (e instanceof HttpError && e.code === "mail_failed") continue; // one address that fails does not hold up the others
      await env.DB.prepare("UPDATE pl_voters SET tried_at = NULL WHERE poll_id = ? AND flat_key = ?").bind(p.id, r.flat_key).run(); // the day's allowance: still waiting
      break;
    }
    // only now does the new link replace an earlier one: a link that could not be sent never cancels the one the voter has
    await env.DB.prepare("UPDATE pl_voters SET link_hash = ?, sent_at = ? WHERE poll_id = ? AND flat_key = ?").bind(await linkHash(token), now, p.id, r.flat_key).run();
    sent++;
  }
  const waiting = (await env.DB.prepare("SELECT COUNT(*) AS n FROM pl_voters v WHERE v.poll_id = ? AND v.sent_at IS NULL AND NOT EXISTS (SELECT 1 FROM pl_voted d WHERE d.poll_id = v.poll_id AND d.flat_key = v.flat_key)").bind(p.id).first<{ n: number }>())?.n ?? 0;
  return { sent, waiting, ...(problem ? { problem } : {}) };
}

/** While voting is open: add the flats marked present since, and mail every allowed voter who has no link yet. With `unit`, mail that one flat a new link (the old one stops working). */
export async function sendLinks(ctx: StaffCtx, pid: string, input: { unit?: unknown }, origin: string) {
  const p = await pollById(ctx.env, ctx.society.id, pid); organizer(ctx);
  if (p.state !== "open") throw new HttpError(409, MSG.notOpen, "not_open");
  if (ctx.now >= p.closes_at) throw new HttpError(409, MSG.over, "too_late");
  const src = p.kind === "election" ? (await getElection(ctx.env, ctx.society.id, p.ref_id, ctx.now)).weighting === "by_list" : (await ctx.env.DB.prepare("SELECT weight_mode FROM publications WHERE id = ?").bind(p.pub_id).first<{ weight_mode: string }>())?.weight_mode === "unequal";
  const { voters: present, choices } = await presentVoters(ctx.env, ctx.society.id, p.id, p.attendance_session_id, await pollLines(ctx.env, p.id, p.pub_id!), src, ctx.now);
  const have = new Set((await ctx.env.DB.prepare("SELECT flat_key FROM pl_voters WHERE poll_id = ?").bind(p.id).all<{ flat_key: string }>()).results.map((r) => r.flat_key));
  const fresh = present.filter((l) => !have.has(l.unit_key));
  if (fresh.length) {
    const told = await choiceRecords(ctx, p.pub_id!, choices.filter((c) => fresh.some((l) => l.unit === c.unit && l.email.trim().toLowerCase() === c.email)));
    await commit(ctx.env, ctx.society.id, [...addVoters(ctx.env, p.id, fresh, ctx.now), ...told.stmts], "poll.voters_added", await staffActor(ctx.env, ctx.email, ctx.role), { poll: p.id, added: fresh.length, ...told.trail }, ctx.now);
  }
  let flat: string | undefined;
  if (input.unit !== undefined && input.unit !== "") {
    const r = await ctx.env.DB.prepare("SELECT flat_key FROM pl_voters WHERE poll_id = ? AND upper(unit) = upper(?)").bind(p.id, String(input.unit).slice(0, 40)).first<{ flat_key: string }>();
    if (!r) throw new HttpError(404, "That home is not on the list of allowed voters.", "not_found");
    flat = r.flat_key;
    await rateLimit(ctx.env, `poll-relink:${p.id}:${flat}`, 3, 3_600_000, ctx.now);
  }
  return mailLinks(ctx.env, ctx.society, p, origin, ctx.now, flat);
}

// ------------------------------------------------------------------------------------------------------------------ the result
export const sealKey = (env: Env, p: Pick<PollRow, "id" | "seal_salt">) => deriveKey32(env.PEPPER, `poll-seal/${p.id}/${p.seal_salt}`);

interface Figure { label: string; votes?: number; percent: number | null }
export interface QuestionResult { id: string; title: string; type: Question["type"]; outcome: string; figures: Figure[] }
export interface PollResult { allowed: number; voted: number; note: string; questions: QuestionResult[]; hideWho?: boolean /* the figures could show how a unit voted, so who voted is not published (secrecy.ts) */ }

/** Adds up the sealed ballots. Only ever called after voting has ended, and its answer is written once. */
async function collate(env: Env, society: SocietyRow, p: PollRow, now: number): Promise<PollResult> {
  const questions = JSON.parse(p.questions_json!) as Question[];
  const allowed = (await env.DB.prepare("SELECT COUNT(*) AS n FROM pl_voters WHERE poll_id = ?").bind(p.id).first<{ n: number }>())?.n ?? 0;
  const voted = (await env.DB.prepare("SELECT COUNT(*) AS n FROM pl_voted WHERE poll_id = ?").bind(p.id).first<{ n: number }>())?.n ?? 0;
  const ballots = (await env.DB.prepare("SELECT id, question_id, weight_milli, sealed FROM pl_ballots WHERE poll_id = ?").bind(p.id).all<{ id: string; question_id: string; weight_milli: number; sealed: string }>()).results;
  const key = await sealKey(env, p);
  const opened: Array<{ q: string; w: number; s: string[] }> = [];
  for (const b of ballots) {
    let s: unknown;
    try { s = JSON.parse((await aesDecrypt(key, b.sealed, `${p.id}|${b.question_id}|${b.id}`)).trim()); }
    catch { throw new HttpError(500, "A ballot could not be read, so no result is published. Nothing is lost.", "ballot_unreadable"); }
    opened.push({ q: b.question_id, w: b.weight_milli, s: s as string[] });
  }
  const weighted = p.weight_mode === "unequal";
  // a meeting's decisions need the quorum the Organizer set for that kind of meeting
  let quorum: "met" | "not_met" | "without" | "none" = "none";
  if (p.kind === "meeting") {
    try {
      const m = await meetingOf(env, society.id, p.ref_id);
      const rule = await ruleOf(env, society.id, m.meeting_type);
      if (rule) {
        const q = await quorumOf(env, society, m, rule, now);
        let met = q.met;
        if (met) { // attendance marked after voting closed does not count towards it
          const late = await env.DB.prepare("SELECT 1 AS x FROM att_marks WHERE session_id = ? AND marked_at >= ?").bind(m.attendance_session_id, p.closes_at).first();
          if (late) {
            const inTime = (await env.DB.prepare("SELECT v.unit_key AS k, lower(v.email) AS e FROM att_marks a JOIN voters v ON v.society_id = a.society_id AND v.id = a.voter_id WHERE a.session_id = ? AND a.society_id = ? AND a.marked_at < ?").bind(m.attendance_session_id, society.id, p.closes_at).all<{ k: string; e: string }>()).results;
            const homesInTime = new Set(inTime.map((x) => x.k)).size; // a home counts once
            const lines = q.basis === "weight" ? await eligibleLines(env, p.pub_id!) : [];
            const weights = new Map(lines.filter((l) => inTime.some((x) => x.k === l.unit_key && x.e === l.email.trim().toLowerCase())).map((l) => [l.unit_key, p.weight_mode === "unequal" ? l.weight_milli : 1000]));
            const present = q.basis === "weight" ? [...weights.values()].reduce((t, w) => t + w, 0) : homesInTime;
            // the Organizer's fallback for a later sitting is counted in people, as in the meeting's own quorum
            met = (q.required !== null && present >= q.required) || (q.fallbackMin != null && homesInTime >= q.fallbackMin);
          }
        }
        quorum = met ? "met" : mayGoOn({ ...q, met }) ? "without" : "not_met";
      }
    } catch { quorum = "not_met"; }
  }
  const results: QuestionResult[] = questions.map((q) => {
    if (q.type === "unopposed") return { id: q.id, title: q.title, type: q.type, outcome: `Elected without a vote: ${q.names.join(", ")}`, figures: [] };
    const mine = opened.filter((b) => b.q === q.id);
    const labels: Array<[string, string]> = q.type === "yna" ? [["yes", "Yes"], ["no", "No"], ["abstain", "Abstain"]] : [...q.options.map((o): [string, string] => [o.id, o.name]), ...(q.nota ? [[NOTA, "None of the above"] as [string, string]] : [])];
    const tally = labels.map(([id, label]) => ({ id, label, n: mine.filter((b) => b.s.includes(id)).length, w: mine.filter((b) => b.s.includes(id)).reduce((a, b) => a + b.w, 0) }));
    const totalW = mine.reduce((a, b) => a + b.w, 0);
    const figures: Figure[] = tally.map((t) => ({ label: t.label, percent: totalW ? Math.round((t.w / totalW) * 1000) / 10 : 0, ...(weighted ? {} : { votes: t.n }) }));
    let outcome: string;
    if (quorum === "not_met") outcome = "Not decided: the quorum was not met.";
    else if (q.type === "yna") { const y = tally[0]!.w, n = tally[1]!.w; outcome = `${passes(q.majority, y, n) ? "Passed" : "Not passed"} (${MAJORITY_WORDS[q.majority]})${quorum === "without" ? ", taken without quorum" : ""}`; }
    else {
      const ranked = tally.filter((t) => t.id !== NOTA).sort((a, b) => b.w - a.w || a.label.localeCompare(b.label));
      const cut = ranked[q.seats - 1], next = ranked[q.seats];
      const tied = cut && next && cut.w === next.w ? ranked.filter((t) => t.w === cut.w) : [];
      const sure = ranked.slice(0, q.seats).filter((t) => t.w > 0 && !tied.includes(t)).map((t) => t.label);
      outcome = [sure.length ? `Elected: ${sure.join(", ")}` : "", tied.length ? `Tie, to be decided by draw: ${tied.map((t) => t.label).join(", ")}` : ""].filter(Boolean).join(". ") || "Nobody is elected.";
    }
    return { id: q.id, title: q.title, type: q.type, outcome, figures };
  });
  // decided once, with the figures, from the figures and the weights of those who voted
  const asked = questions.flatMap((q, k): Figures[] => {
    if (q.type === "unopposed") return [];
    const percent = results[k]!.figures.map((f) => f.percent ?? 0);
    return [q.type === "yna" ? { options: 3, max: 1, alone: -1, blank: false, percent } : { options: percent.length, max: q.max, alone: q.nota ? q.options.length : -1, blank: true, percent }];
  });
  const first = questions.find((q) => q.type !== "unopposed");
  let hideWho = true; // the check must never stand between the votes and the saved result: whatever goes wrong, who voted is left out
  try { hideWho = couldShowAChoice(opened.filter((b) => b.q === first?.id).map((b) => b.w), asked); } catch { console.error("who-voted check failed"); }
  return { hideWho, allowed, voted, note: weighted ? "Figures are shares of the weight of the votes." : "Figures are numbers of votes, one for each home.", questions: results };
}

/** The published result: null until voting has ended. The first read after the end makes the software add up and write it, once. */
export async function resultOf(env: Env, society: SocietyRow, p: PollRow, now: number): Promise<PollResult | null> {
  if (p.state !== "open" || now < p.closes_at) return null;
  if (p.results_json) return JSON.parse(p.results_json) as PollResult;
  if (!(await sourceStands(env, p))) return null;
  const result = await collate(env, society, p, now);
  try {
    await commit(env, society.id, [
      guardExists(env, "The result was published already.", "SELECT 1 FROM pl_polls WHERE id = ? AND results_json IS NULL", p.id),
      guardExists(env, "A vote arrived while the result was being added up.", "SELECT 1 WHERE (SELECT COUNT(*) FROM pl_voted WHERE poll_id = ?) = ?", p.id, result.voted),
      env.DB.prepare("UPDATE pl_polls SET results_json = ?, results_at = ? WHERE id = ?").bind(JSON.stringify(result), now, p.id),
    ], "poll.results", { pid: "software", role: "system" }, { poll: p.id, voted: result.voted, allowed: result.allowed, fingerprint: await sha256Hex(JSON.stringify(result)) /* the text that is stored; shares of a weight have decimals */ }, now);
  } catch (e) {
    const again = await pollById(env, society.id, p.id);
    if (again.results_json) return JSON.parse(again.results_json) as PollResult;
    throw e;
  }
  return result;
}

const CANCELLED = "Canceled: the meeting or election was canceled or its notice changed";
const stateText = (p: PollRow, now: number) => (p.state !== "open" ? (now >= p.closes_at ? "Ended without being opened" : "Not opened yet") : now < p.opens_at ? "Opened; voting has not started" : now < p.closes_at ? "Open for votes" : "Ended");
const times = (p: PollRow, society: SocietyRow) => ({ opensAt: msToLocal(p.opens_at, tzOf(society)), closesAt: msToLocal(p.closes_at, tzOf(society)), openedAt: p.opened_at });

const linkCounts = async (env: Env, p: PollRow) => {
  const n = async (kind: string, ref: string) => (await env.DB.prepare("SELECT COUNT(*) AS n FROM pl_links WHERE kind = ? AND ref_id = ? AND sent_at > 0").bind(kind, ref).first<{ n: number }>())?.n ?? 0;
  return { attendance: await n("attendance", p.attendance_session_id), agenda: p.kind === "meeting" ? await n("agenda", p.ref_id) : 0 };
};
/** What the Organizer sees. While voting is open: how many are allowed, mailed and have voted. Never who voted for what. */
export async function showPoll(ctx: StaffCtx, pid: string) {
  const p = await pollById(ctx.env, ctx.society.id, pid);
  const n = await ctx.env.DB.prepare("SELECT COUNT(*) AS allowed, COUNT(v.sent_at) AS mailed, SUM(CASE WHEN v.sent_at IS NULL THEN 1 ELSE 0 END) AS waiting, (SELECT COUNT(*) FROM pl_voted d WHERE d.poll_id = ?) AS voted FROM pl_voters v WHERE v.poll_id = ?").bind(p.id, p.id).first<{ allowed: number; mailed: number; voted: number; waiting: number }>();
  const stands = !!p.results_json || (await sourceStands(ctx.env, p));
  const link = `/results/#list=${ctx.society.verify_slug}&vote=${p.id}`;
  return { id: p.id, link, membersLink: `/published/#list=${ctx.society.verify_slug}`, attendancePublished: (await attendancePublishedAt(ctx.env, ctx.society.id, p.id)) !== null, kind: p.kind, refId: p.ref_id, attendanceSessionId: p.attendance_session_id, title: p.title, state: p.state, stateText: stands ? stateText(p, ctx.now) : CANCELLED, ...times(p, ctx.society), allowed: n?.allowed ?? 0, mailed: n?.mailed ?? 0, voted: n?.voted ?? 0, waiting: n?.waiting ?? 0, links: await linkCounts(ctx.env, p), result: await resultOf(ctx.env, ctx.society, p, ctx.now) };
}
export async function findPoll(ctx: StaffCtx, kind: unknown, refId: string) {
  requireOn(ctx.env, kind);
  const p = await pollByRef(ctx.env, ctx.society.id, kind, refId);
  const majorities = p ? (JSON.parse(p.majorities_json) as Record<string, string>) : {};
  const points = kind === "meeting" ? (await itemsOf(ctx.env, (await meetingOf(ctx.env, ctx.society.id, refId)).id)).filter((i) => i.kind === "decision").map((i) => ({ id: i.id, title: i.title, majority: majorities[i.id] ?? "simple" })) : [];
  // the attendance session already linked to the meeting or election: it is used as it is, so the page shows it and offers no other
  const src = await ctx.env.DB.prepare(`SELECT attendance_session_id AS a FROM ${kind === "meeting" ? "mtg_meetings" : "el_elections"} WHERE id = ? AND society_id = ?`).bind(String(refId).slice(0, 60), ctx.society.id).first<{ a: string | null }>();
  return { poll: p ? await showPoll(ctx, p.id) : null, points, linkedSessionId: src?.a ?? "" };
}

/** For the signed-in team (members read the result through their personal link): the times and, once voting has ended, the result. No voter data: who may vote, attendance and who voted are for members (published.ts). */
export async function publicPoll(env: Env, society: SocietyRow, pid: string, now: number) {
  const p = await pollById(env, society.id, pid);
  if (p.state !== "open") throw notFound();
  const stands = !!p.results_json || (await sourceStands(env, p));
  return { society: society.name, title: p.title, kind: p.kind, stateText: stands ? stateText(p, now) : CANCELLED, ...times(p, society), membersLink: `/published/#list=${society.verify_slug}`, result: await resultOf(env, society, p, now) };
}
