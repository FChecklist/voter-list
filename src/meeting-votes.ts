// Open (named, not secret) electronic votes inside a meeting, one motion at a time.
//   * The Organizer opens a motion's vote only while the meeting is open and the quorum is met; a motion the bye-laws mark as a secret ballot is refused.
//   * A signed-in member who may vote on the newest final voter list votes for, against or abstains. One vote for each person (line of the list) and motion, final.
//   * Nothing is added up, and no choice or weight can be read by anyone, while the vote is open: the signed entry of a vote holds only a commitment (sha256 over motion, line, choice, weight and a random nonce kept in the database), the team sees only how many have voted, and only the voter sees their own choice.
//     The Organizer closes it; the closing entry carries the per-vote detail (including each nonce) so anyone can recompute every commitment and the totals from the signed trail. The result is marked "counted".
//   * A typed result (a show of hands) and a counted result are never mixed on one motion: a motion with a vote cannot take a typed result, and a typed motion cannot be voted.
// Not here (open items): secret ballots, proxy votes, offline sealed ballots, a recorded vote on request.
import { refuseLegacyVoting } from "./voting-rule";
import { HttpError } from "./auth";
import { commit, guardChanged, guardExists, guardMissing, pseudonym, pubUnit, staffActor } from "./audit";
import { MSG } from "./meeting-messages";
import { gate, mayGoOn, meetingOf, needMeet, notErased, quorumOf, refuseNoQuorum, ruleOf, voteTablesExist, type MeetingRow } from "./meeting-core";
import { passes, rollOf } from "./meeting-motions";
import { rollFor } from "./elections";
import type { MemberCtx } from "./elections";
import { seesFull, need, type StaffCtx } from "./store";
import { maskName } from "./vendor/masking";
import { randomHex, sha256Hex } from "./vendor/crypto";

export const CHOICES = ["for", "against", "abstain"] as const;
export type Choice = (typeof CHOICES)[number];
interface VoteRow { motion_id: string; society_id: string; meeting_id: string; pub_id: string; weight_mode: "equal" | "unequal"; state: "open" | "closed" | "void"; quorum_eligible: number; quorum_required: number; quorum_present: number; opened_at: number; closed_at: number | null; quorum_basis?: "head" | "weight" | null; without_quorum?: number }
interface MotionLite { id: string; number: number; text: string; majority: "simple" | "two_thirds" | "three_quarters"; status: string; secrecy_required: number; meeting_id: string }
interface Tally { for: { people: number; milli: number }; against: { people: number; milli: number }; abstain: { people: number; milli: number }; cast: number }
type Input = Record<string, unknown>;
const asInput = (v: unknown): Input => (v && typeof v === "object" && !Array.isArray(v) ? (v as Input) : {});
const uniqueIn = (err: unknown, what: RegExp) => what.test(String((err as Error)?.message ?? err)) && /UNIQUE/i.test(String((err as Error)?.message ?? err));

/** The weight one person's vote carries: the list's weight for their home when the list gives unequal weight, otherwise 1000 (one whole vote), as the Results product reads the list. */
export const weightFor = (mode: "equal" | "unequal", weightMilli: number): number => (mode === "unequal" ? weightMilli : 1000);

/** The commitment the signed entry of a vote holds: it hides the choice (a random nonce is part of it) and binds it, so the closing entry can reveal and anyone can check. */
export const commitmentOf = (motionId: string, rollRowId: number, way: string, weightMilli: number, nonce: string): Promise<string> => sha256Hex(`voter-list/vote-commit/v1
${motionId}|${rollRowId}|${way}|${weightMilli}|${nonce}`);

/** The votes of one motion added up, by choice: people and weight (in thousandths). */
export async function tallyOf(env: StaffCtx["env"], motionId: string): Promise<Tally> {
  const rs = (await env.DB.prepare("SELECT way, COUNT(*) AS n, IFNULL(SUM(weight_milli), 0) AS w FROM mtg_vote_cast WHERE motion_id = ? GROUP BY way").bind(motionId).all<{ way: Choice; n: number; w: number }>()).results;
  const t: Tally = { for: { people: 0, milli: 0 }, against: { people: 0, milli: 0 }, abstain: { people: 0, milli: 0 }, cast: 0 };
  for (const r of rs) { t[r.way] = { people: r.n, milli: r.w }; t.cast += r.n; }
  return t;
}

const ready = async (env: StaffCtx["env"]) => { if (!(await voteTablesExist(env))) throw new HttpError(409, MSG.votesNotReady, "not_ready"); };
async function motionOf(env: StaffCtx["env"], m: MeetingRow, id: string): Promise<MotionLite> {
  const x = await env.DB.prepare("SELECT id, number, text, majority, status, secrecy_required, meeting_id FROM mtg_motions WHERE id = ? AND meeting_id = ?").bind(String(id).slice(0, 60), m.id).first<MotionLite>();
  if (!x) throw new HttpError(404, MSG.motionNotFound, "not_found");
  return x;
}
const voteOf = (env: StaffCtx["env"], motionId: string) => env.DB.prepare("SELECT * FROM mtg_votes WHERE motion_id = ?").bind(motionId).first<VoteRow>();
/** The existing quorum check. Any doubt (an error, a missing rule, no attendance link, a service that cannot be read) refuses. A quorum that is not met refuses with the next step the Organizer wrote, unless the Organizer wrote expressly that business may go on without one: then the vote goes on and is marked "taken without quorum". */
async function quorumNow(ctx: StaffCtx, m: MeetingRow, marked = false) { // marked: the vote was opened without a quorum, so it may be closed (and is marked) even when the rule is different now
  let q;
  try { q = await quorumOf(ctx.env, ctx.society, m, await ruleOf(ctx.env, ctx.society.id, m.meeting_type), ctx.now); }
  catch { throw new HttpError(409, MSG.quorumUnknown, "quorum_unknown"); }
  const without = mayGoOn(q);
  if (!q.met && !without && !marked) throw refuseNoQuorum(q);
  return Object.assign(q, { without });
}

/** The Organizer opens the vote of one motion. */
export async function openVote(ctx: StaffCtx, meetingId: string, motionId: string) {
  refuseLegacyVoting(ctx.env);
  needMeet(ctx, "meetSetup"); notErased(ctx.society);
  await ready(ctx.env);
  const m = await meetingOf(ctx.env, ctx.society.id, meetingId);
  if (m.status !== "open") throw new HttpError(409, MSG.voteMeetingNotOpen, "not_open");
  const x = await motionOf(ctx.env, m, motionId);
  if (x.status !== "moved") throw new HttpError(409, MSG.motionDone, "motion_done");
  if (x.secrecy_required) throw new HttpError(409, MSG.secretNeeded, "secret_needed"); // the open vote is never used for a secret ballot
  if (await voteOf(ctx.env, x.id)) throw new HttpError(409, MSG.voteExists, "vote_exists");
  if ((await ctx.env.DB.prepare("SELECT 1 AS x FROM mtg_results WHERE motion_id = ?").bind(x.id).first())) throw new HttpError(409, MSG.motionDone, "motion_done");
  const pending = (await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM mtg_motions WHERE amends_motion_id = ? AND status = 'moved'").bind(x.id).first<{ n: number }>())?.n ?? 0;
  if (pending) throw new HttpError(409, MSG.amendmentsFirst, "amendments_first");
  if (await ctx.env.DB.prepare("SELECT 1 AS x FROM mtg_votes WHERE meeting_id = ? AND state = 'open'").bind(m.id).first()) throw new HttpError(409, MSG.voteOpenElsewhere, "vote_open_elsewhere");
  const pub = await ctx.env.DB.prepare("SELECT id, weight_mode FROM publications WHERE society_id = ? AND kind = 'frozen' ORDER BY seq DESC LIMIT 1").bind(ctx.society.id).first<{ id: string; weight_mode: "equal" | "unequal" }>();
  if (!pub) throw new HttpError(409, MSG.needNoList, "no_final_list");
  const q = await quorumNow(ctx, m);
  const pid = await pseudonym(ctx.env, ctx.email);
  try {
    const seq = await commit(ctx.env, ctx.society.id, [
      guardExists(ctx.env, MSG.voteMeetingNotOpen, "SELECT 1 FROM mtg_meetings WHERE id = ? AND status = 'open'", m.id),
      guardExists(ctx.env, MSG.motionDone, "SELECT 1 FROM mtg_motions WHERE id = ? AND status = 'moved' AND secrecy_required = 0", x.id),
      guardMissing(ctx.env, MSG.voteOpenElsewhere, "SELECT 1 FROM mtg_votes WHERE meeting_id = ? AND state = 'open'", m.id),
      guardMissing(ctx.env, MSG.voteElsewhere, "SELECT 1 FROM mtg_results WHERE motion_id = ?", x.id),
      ctx.env.DB.prepare(`INSERT INTO mtg_votes (motion_id, society_id, meeting_id, pub_id, weight_mode, state, quorum_eligible, quorum_required, quorum_present, opened_by, opened_at${q.basis ? ", quorum_basis, without_quorum" : ""}) VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?${q.basis ? ", ?, ?" : ""})`)
        .bind(x.id, ctx.society.id, m.id, pub.id, pub.weight_mode, q.eligible, q.required, q.present, pid, ctx.now, ...(q.basis ? [q.basis, q.without ? 1 : 0] : [])),
    ], "vote.opened", await staffActor(ctx.env, ctx.email, ctx.role), { meeting: m.id, motion: x.id, n: x.number, list: pub.id, weighting: pub.weight_mode, quorum: { eligible: q.eligible, required: q.required, present: q.present }, secret: false, ...(q.basis ? { quorumBasis: q.basis, withoutQuorum: q.without } : {}) }, ctx.now);
    return { vote: await staffView(ctx, m, x), notice: MSG.notSecret, ...(q.without ? { withoutQuorum: true, quorumNotice: MSG.withoutQuorumWords } : {}), audit: seq };
  } catch (e) {
    if (uniqueIn(e, /uq_mtg_votes_one_open|mtg_votes\.meeting_id/)) throw new HttpError(409, MSG.voteOpenElsewhere, "vote_open_elsewhere");
    if (uniqueIn(e, /mtg_votes\.motion_id/)) throw new HttpError(409, MSG.voteExists, "vote_exists");
    throw e;
  }
}

/** The Organizer closes the vote: the server adds up the weights, the existing majority logic gives the outcome, and the motion is decided with the result marked "counted from votes". */
export async function closeVote(ctx: StaffCtx, meetingId: string, motionId: string) {
  needMeet(ctx, "meetSetup"); notErased(ctx.society);
  await ready(ctx.env);
  const m = await meetingOf(ctx.env, ctx.society.id, meetingId);
  if (m.status !== "open") throw new HttpError(409, MSG.voteMeetingNotOpen, "not_open");
  const x = await motionOf(ctx.env, m, motionId);
  const pid = await pseudonym(ctx.env, ctx.email);
  for (let attempt = 0; ; attempt++) {
    const v = await voteOf(ctx.env, x.id);
    if (!v) throw new HttpError(404, MSG.voteNotOpen, "no_vote");
    if (v.state !== "open") throw new HttpError(409, MSG.voteClosedNow, "vote_closed");
    const q = await quorumNow(ctx, m, v.without_quorum === 1); // a decision needs the quorum, now as when the vote was opened
    const without = q.without || v.without_quorum === 1; // opened without a quorum, or lost it by now: the vote and its result say so
    const basis = q.basis ?? (without ? "head" : undefined); // what is written depends on what happened (a mark earned at the opening or by the close), never on whether the rule has settings today: a rule edited meanwhile cannot take the mark off
    if ((await ctx.env.DB.prepare("SELECT 1 AS x FROM mtg_motions WHERE amends_motion_id = ? AND status = 'moved'").bind(x.id).first())) throw new HttpError(409, MSG.voteAmendmentsPending, "amendments_first"); // the same rule as the typed path: amendments first
    const cast = (await ctx.env.DB.prepare("SELECT roll_row_id, way, weight_milli, voter_pid, nonce, commitment FROM mtg_vote_cast WHERE motion_id = ? ORDER BY roll_row_id").bind(x.id).all<{ roll_row_id: number; way: Choice; weight_milli: number; voter_pid: string; nonce: string; commitment: string }>()).results;
    const t = await tallyOf(ctx.env, x.id);
    const outcome = passes(x.majority, t.for.milli, t.against.milli) ? "passed" : "not_passed";
    try {
      const seq = await commit(ctx.env, ctx.society.id, [
        guardExists(ctx.env, MSG.voteMeetingNotOpen, "SELECT 1 FROM mtg_meetings WHERE id = ? AND status = 'open'", m.id),
        guardMissing(ctx.env, MSG.voteAmendmentsPending, "SELECT 1 FROM mtg_motions WHERE amends_motion_id = ? AND status = 'moved'", x.id), // an amendment moved at the same moment stops the close (the database refuses it as well)
        guardExists(ctx.env, MSG.conflict, "SELECT 1 WHERE (SELECT COUNT(*) FROM mtg_vote_cast WHERE motion_id = ?) = ? AND (SELECT IFNULL(SUM(weight_milli), 0) FROM mtg_vote_cast WHERE motion_id = ?) = ?", x.id, t.cast, x.id, t.for.milli + t.against.milli + t.abstain.milli), // a vote that landed after the count was read makes this try again
        (basis // the closed vote carries the quorum as it stood at the close, and keeps the mark if it was opened without a quorum: a vote opened or closed without a quorum is marked everywhere
          ? ctx.env.DB.prepare("UPDATE mtg_votes SET state = 'closed', closed_by = ?, closed_at = ?, quorum_eligible = ?, quorum_required = ?, quorum_present = ?, quorum_basis = ?, without_quorum = ? WHERE motion_id = ? AND state = 'open'").bind(pid, ctx.now, q.eligible, q.required, q.present, basis, without ? 1 : 0, x.id)
          : ctx.env.DB.prepare("UPDATE mtg_votes SET state = 'closed', closed_by = ?, closed_at = ? WHERE motion_id = ? AND state = 'open'").bind(pid, ctx.now, x.id)), guardChanged(ctx.env, MSG.voteClosedNow),
        ctx.env.DB.prepare("UPDATE mtg_motions SET status = 'decided', closed_at = ? WHERE id = ? AND status = 'moved'").bind(ctx.now, x.id), guardChanged(ctx.env, MSG.motionDone),
        ctx.env.DB.prepare(`INSERT INTO mtg_results (motion_id, society_id, meeting_id, method, for_count, against_count, abstain_count, counted_by_json, quorum_eligible, quorum_required, quorum_present, outcome, note, decided_at, decided_by, basis, for_weight_milli, against_weight_milli, abstain_weight_milli${basis ? ", quorum_basis, without_quorum" : ""}) VALUES (?, ?, ?, 'online', ?, ?, ?, '[]', ?, ?, ?, ?, 'Counted from the recorded votes.', ?, ?, 'counted', ?, ?, ?${basis ? ", ?, ?" : ""})`)
          .bind(x.id, ctx.society.id, m.id, t.for.people, t.against.people, t.abstain.people, q.eligible, q.required, q.present, outcome, ctx.now, pid, t.for.milli, t.against.milli, t.abstain.milli, ...(basis ? [basis, without ? 1 : 0] : [])),
      ], "vote.closed", await staffActor(ctx.env, ctx.email, ctx.role), {
        meeting: m.id, motion: x.id, n: x.number, basis: "counted", majority: x.majority, outcome, cast: t.cast,
        for: t.for.people, against: t.against.people, abstain: t.abstain.people, forWeightMilli: t.for.milli, againstWeightMilli: t.against.milli, abstainWeightMilli: t.abstain.milli,
        quorum: { eligible: q.eligible, required: q.required, present: q.present }, ...(basis ? { quorumBasis: basis, withoutQuorum: without } : {}),
        // the per-vote detail is written only now, when the vote is closed; each line can be checked against its vote.cast entry with commitmentOf(motion, line, choice, weight, nonce)
        votes: cast.map((c) => ({ line: c.roll_row_id, pid: c.voter_pid, choice: c.way, weightMilli: c.weight_milli, nonce: c.nonce, commitment: c.commitment })),
      }, ctx.now);
      return { vote: await staffView(ctx, m, x), ...(without ? { withoutQuorum: true, quorumNotice: MSG.withoutQuorumWords } : {}), audit: seq };
    } catch (e) { if (attempt < 3 && e instanceof HttpError && e.code === "conflict") continue; throw e; }
  }
}

/** What the team sees. While the vote is open: only how many have voted (no choice, no weight, no total). After it closes: the totals and who voted which way (names masked for a co-organizer). Nothing is added up before then. */
async function staffView(ctx: Pick<StaffCtx, "env" | "society" | "role">, m: MeetingRow, x: MotionLite) {
  const v = await voteOf(ctx.env, x.id);
  if (!v) return null;
  const eligible = (await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM publication_rows WHERE publication_id = ? AND is_voter = 1 AND can_vote = 1").bind(v.pub_id).first<{ n: number }>())?.n ?? 0;
  const cast = (await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM mtg_vote_cast WHERE motion_id = ?").bind(x.id).first<{ n: number }>())?.n ?? 0;
  const base = { motionId: x.id, n: x.number, state: v.state, stateText: v.state === "open" ? "Open for votes" : v.state === "closed" ? "Closed" : "Ended without a count", notSecret: true, notice: MSG.notSecret, weighting: v.weight_mode, openedAt: v.opened_at, closedAt: v.closed_at, quorum: { eligible: v.quorum_eligible, required: v.quorum_required, present: v.quorum_present, ...(v.quorum_basis === "weight" ? { unit: "thousandths" } : {}) }, ...(v.without_quorum ? { withoutQuorum: true, withoutQuorumText: MSG.withoutQuorumWords } : {}), mayVote: eligible, cast };
  if (v.state !== "closed") return { ...base, totals: null, votes: [] };
  const t = await tallyOf(ctx.env, x.id), full = seesFull(ctx);
  const rows = (await ctx.env.DB.prepare("SELECT c.way, c.weight_milli, r.name, r.unit FROM mtg_vote_cast c JOIN publication_rows r ON r.id = c.roll_row_id WHERE c.motion_id = ? ORDER BY r.seq").bind(x.id).all<{ way: Choice; weight_milli: number; name: string; unit: string }>()).results;
  return {
    ...base, totals: { for: t.for, against: t.against, abstain: t.abstain, unit: "thousandths" },
    votes: rows.map((r) => ({ name: full ? r.name : maskName(r.name), unit: pubUnit(r.unit), choice: r.way, weightMilli: r.weight_milli })),
  };
}
export async function showVote(ctx: StaffCtx, meetingId: string, motionId: string) {
  need(ctx, "view"); notErased(ctx.society);
  const m = await meetingOf(ctx.env, ctx.society.id, meetingId);
  const x = await motionOf(ctx.env, m, motionId);
  return { vote: (await voteTablesExist(ctx.env)) ? await staffView(ctx, m, x) : null };
}

// ------------------------------------------------------------------------------------------------------------------ the member's side
/** Everything about the vote that a signed-in person needs, and the plain words that it is not secret, before they vote. */
async function memberContext(m: MemberCtx, meetingId: string, motionId: string) {
  gate(m.env);
  if (m.society.erased_at) throw new HttpError(410, MSG.erased, "erased");
  await ready(m.env);
  const meeting = await meetingOf(m.env, m.society.id, meetingId);
  const x = await motionOf(m.env, meeting, motionId);
  const v = await voteOf(m.env, x.id);
  if (!v) throw new HttpError(404, MSG.voteNotOpen, "no_vote");
  return { meeting, x, v };
}
export async function memberVoteView(m: MemberCtx, meetingId: string, motionId: string) {
  const { meeting, x, v } = await memberContext(m, meetingId, motionId);
  const homes = await rollFor(m.env, { roll_pub_id: v.pub_id }, m.email);
  const mine = new Map((await m.env.DB.prepare("SELECT roll_row_id, way FROM mtg_vote_cast WHERE motion_id = ? AND voter_pid = ?").bind(x.id, await pseudonym(m.env, m.email)).all<{ roll_row_id: number; way: Choice }>()).results.map((r) => [r.roll_row_id, r.way] as const)); // only this person's own votes are read back to them
  const open = v.state === "open" && meeting.status === "open";
  return {
    motion: { n: x.number, text: x.text }, state: v.state, notSecret: true, notice: MSG.notSecret, choices: [...CHOICES],
    howTo: "To vote, send choice (for, against or abstain) and understandsNotSecret: true. If this email address stands for more than one home, also send rollId. A vote is final.",
    onList: homes.length > 0, canVoteNow: open, homes: homes.map((h) => ({ rollId: h.id, unit: pubUnit(h.unit), voted: mine.has(h.id), choice: mine.get(h.id) ?? null })),
  };
}
export async function castVote(m: MemberCtx, meetingId: string, motionId: string, raw: unknown) {
  const input = asInput(raw);
  const { meeting, x, v } = await memberContext(m, meetingId, motionId);
  if (meeting.status !== "open") throw new HttpError(409, MSG.voteMeetingNotOpen, "not_open");
  if (v.state !== "open") throw new HttpError(409, MSG.voteClosedNow, "vote_closed");
  if (input.understandsNotSecret !== true) throw new HttpError(400, `${MSG.notSecret} ${MSG.needAcknowledge}`, "need_acknowledge");
  if (typeof input.choice !== "string" || !(CHOICES as readonly string[]).includes(input.choice)) throw new HttpError(400, MSG.voteBadChoice, "bad_choice");
  const choice = input.choice as Choice;
  const homes = await rollFor(m.env, { roll_pub_id: v.pub_id }, m.email);
  if (!homes.length) throw new HttpError(403, MSG.voteNotEntitled, "not_on_list");
  let line = homes[0]!;
  if (input.rollId !== undefined && input.rollId !== null && input.rollId !== "") {
    const f = homes.find((h) => h.id === Number(input.rollId));
    if (!f) throw new HttpError(400, MSG.voteBadRoll, "bad_roll_id");
    line = f;
  } else if (homes.length > 1) throw new HttpError(400, MSG.voteWhich, "which_one");
  // a person with a declared interest in this motion is kept out of its vote (the interest is recorded against the current list, so it is matched by home and email address)
  const roll = await rollOf({ env: m.env, society: m.society });
  const interested = (await m.env.DB.prepare("SELECT voter_id FROM mtg_interests WHERE motion_id = ?").bind(x.id).all<{ voter_id: string }>()).results.map((r) => r.voter_id);
  if (interested.some((id) => { const l = roll.get(id); return !!l && l.row.unitKey === line.unit_key && l.row.email.trim().toLowerCase() === line.email.trim().toLowerCase(); })) throw new HttpError(409, MSG.voteInterest, "interest");
  const weight = weightFor(v.weight_mode, line.weight_milli), pid = await pseudonym(m.env, m.email);
  const nonce = randomHex(16), commitment = await commitmentOf(x.id, line.id, choice, weight, nonce);
  try {
    await commit(m.env, m.society.id, [
      guardExists(m.env, MSG.voteMeetingNotOpen, "SELECT 1 FROM mtg_meetings WHERE id = ? AND status = 'open'", meeting.id),
      guardExists(m.env, MSG.voteClosedNow, "SELECT 1 FROM mtg_votes WHERE motion_id = ? AND state = 'open'", x.id),
      m.env.DB.prepare("INSERT INTO mtg_vote_cast (motion_id, roll_row_id, society_id, way, weight_milli, voter_pid, voted_at, nonce, commitment) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(x.id, line.id, m.society.id, choice, weight, pid, m.now, nonce, commitment),
    ], "vote.cast", { pid, role: "voter" }, { meeting: meeting.id, motion: x.id, n: x.number, commitment, secret: false } /* no choice and no weight: they are revealed in the closing entry */, m.now);
  } catch (e) {
    if (uniqueIn(e, /mtg_vote_cast/)) throw new HttpError(409, MSG.voteDone, "already_voted");
    if (/this vote is not open/i.test(String((e as Error)?.message ?? e))) throw new HttpError(409, MSG.voteClosedNow, "vote_closed");
    throw e;
  }
  return { voted: true, choice, note: "The vote was recorded. It is final and cannot be changed. This vote is not secret: the name is kept with the choice." };
}
