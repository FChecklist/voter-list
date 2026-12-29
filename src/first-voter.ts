// TOWNHALL, owner's rule (29 Dec 2026, CHG-TOWNHALL-20261229-SECRETVOTING): where a home has more than one authorized voter, the one whose attendance is marked
// FIRST is the one who votes. The others of that home cannot vote. The log and the signed audit trail say who was marked, when, by whom, and who was thereby left out.
import { commit, pseudonym, pubUnit } from "./audit";
import { logActivity } from "./activity";
import { msToLocal } from "./lists";
import { tzOf } from "./tz";
import type { Env } from "./db";
import type { SocietyRow } from "./store";

export interface Mark { unitKey: string; email: string; at: number; method: "email" | "organizer"; by: string }

/** Every mark of one session, earliest first. Two marks in the same instant keep the order in which they were stored. */
export const marksOf = async (env: Env, societyId: string, sessionId: string): Promise<Mark[]> =>
  (await env.DB.prepare("SELECT v.unit_key AS unitKey, lower(v.email) AS email, a.marked_at AS at, a.method AS method, a.marked_by AS by FROM att_marks a JOIN voters v ON v.society_id = a.society_id AND v.id = a.voter_id WHERE a.session_id = ? AND a.society_id = ? ORDER BY a.marked_at, a.rowid")
    .bind(sessionId, societyId).all<Mark>()).results;

export interface Chosen { unit: string; email: string; mark: Mark; excluded: string[] }

/** Writes the two records of one choice. `marker` is the email ID of whoever marked the attendance. */
export async function recordFirstVoter(env: Env, society: SocietyRow, now: number, where: { type: string; ref: Record<string, unknown> }, c: Chosen, marker: string): Promise<void> {
  const excluded = await Promise.all(c.excluded.map((e) => pseudonym(env, e)));
  await commit(env, society.id, [], where.type, { pid: "software", role: "system" }, { ...where.ref, unit: pubUnit(c.unit), voter: await pseudonym(env, c.email), markedAt: c.mark.at, markedBy: c.mark.by, method: c.mark.method, excluded }, now);
  const when = msToLocal(c.mark.at, tzOf(society)).replace("T", " ");
  await logActivity(env, {
    ts: now, societyId: society.id, email: c.email, ip: env.requestIp,
    action: `First authorized voter present for home ${pubUnit(c.unit)}: ${c.email}, marked ${when} by ${marker}. Cannot vote for this home: ${c.excluded.join(", ")}`,
  });
}

/** Run after a mark is stored: if it is the first mark among several authorized voters of one home, say so at once. Never turns a stored mark into an error. */
export async function noteFirstMark(env: Env, society: SocietyRow, now: number, sessionId: string, marked: { unitKey: string; unit: string; email: string }, marker: string): Promise<void> {
  if (env.MEETINGS_ENABLED !== "1" && env.ELECTIONS_ENABLED !== "1") return; // the rule belongs to voting, which is switched off
  try {
    const authorized = (await env.DB.prepare("SELECT lower(email) AS email FROM publication_rows WHERE publication_id = (SELECT id FROM publications WHERE society_id = ? AND kind = 'frozen' ORDER BY seq DESC LIMIT 1) AND unit_key = ? AND is_voter = 1 AND can_vote = 1 ORDER BY seq")
      .bind(society.id, marked.unitKey).all<{ email: string }>()).results.map((r) => r.email);
    const email = marked.email.trim().toLowerCase();
    if (authorized.length < 2 || !authorized.includes(email)) return;
    const first = (await marksOf(env, society.id, sessionId)).find((m) => m.unitKey === marked.unitKey && authorized.includes(m.email));
    if (!first || first.email !== email) return;
    await recordFirstVoter(env, society, now, { type: "attendance.first_voter", ref: { session: sessionId } }, { unit: marked.unit, email, mark: first, excluded: authorized.filter((e) => e !== email) }, marker);
  } catch { console.error("first voter note failed"); }
}
