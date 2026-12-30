// TOWNHALL, owner's rule (29 Dec 2026, CHG-TOWNHALL-20261229-SECRETVOTING): where a home has more than one authorized voter, the one whose attendance is marked
// FIRST is the one who votes. The others of that home cannot vote. The log and the signed audit trail say who was marked, when, by whom, and who was thereby left out.
import { commit, pseudonym, pubUnit } from "./audit";
import { logActivity } from "./activity";
import { currentChecks, voteTypes } from "./member-types";
import { msToLocal } from "./lists";
import { tzOf } from "./tz";
import type { Env } from "./db";
import type { SocietyRow } from "./store";

export interface Mark { unitKey: string; email: string; at: number; method: "email" | "organizer"; by: string }

/** Every mark of one session, earliest first. Two marks in the same instant keep the order in which they were stored. */
export const marksOf = async (env: Env, societyId: string, sessionId: string): Promise<Mark[]> =>
  (await env.DB.prepare("SELECT v.unit_key AS unitKey, lower(v.email) AS email, a.marked_at AS at, a.method AS method, a.marked_by AS by FROM att_marks a JOIN voters v ON v.society_id = a.society_id AND v.id = a.voter_id WHERE a.session_id = ? AND a.society_id = ? ORDER BY a.marked_at, a.rowid")
    .bind(sessionId, societyId).all<Mark>()).results;

/** byType: the person votes because of their member type, not because they were marked first. */
export interface Chosen { unit: string; email: string; mark: Mark; excluded: string[]; byType?: boolean }

/** What the signed trail holds for one choice: private codes only, as everywhere in the trail. */
export const trailOf = async (env: Env, c: Chosen) => ({ unit: pubUnit(c.unit), voter: await pseudonym(env, c.email), markedAt: c.mark.at, markedBy: c.mark.by, method: c.mark.method, excluded: await Promise.all(c.excluded.map((e) => pseudonym(env, e))) });

/** The words of the log line for one choice. `marker` is the email ID of whoever marked the attendance. */
export const lineOf = (society: SocietyRow, list: number, c: Chosen, marker: string): string =>
  `${c.byType ? "Authorized voter who goes first by member type" : "First authorized voter present"} for home ${pubUnit(c.unit)} (final voter list ${list}): ${c.email}, marked ${msToLocal(c.mark.at, tzOf(society)).replace("T", " ")} by ${marker}. Cannot vote for this home: ${c.excluded.join(", ")}`;

/** Run after a mark is stored: if it is the first mark among several authorized voters of one home, say so at once. Never turns a stored mark into an error. */
export async function noteFirstMark(env: Env, society: SocietyRow, now: number, sessionId: string, marked: { unitKey: string; unit: string; email: string }, marker: string): Promise<void> {
  if (env.MEETINGS_ENABLED !== "1" && env.ELECTIONS_ENABLED !== "1") return; // the rule belongs to voting, which is switched off
  try {
    const list = await env.DB.prepare("SELECT id, seq FROM publications WHERE society_id = ? AND kind = 'frozen' ORDER BY seq DESC LIMIT 1").bind(society.id).first<{ id: string; seq: number }>();
    if (!list) return;
    const authorized = (await env.DB.prepare("SELECT lower(email) AS email FROM publication_rows WHERE publication_id = ? AND unit_key = ? AND is_voter = 1 AND can_vote = 1 ORDER BY seq").bind(list.id, marked.unitKey).all<{ email: string }>()).results.map((r) => r.email);
    const email = marked.email.trim().toLowerCase();
    if (authorized.length < 2 || !authorized.includes(email)) return;
    // where a type is checked for this home, or types are limited, the order is settled when voting opens (and logged then)
    if ([...(await currentChecks(env, society.id)).values()].some((c) => c.unit_key === marked.unitKey) || (await voteTypes(env, society.id))) return;
    // where the Organizer has already decided who votes for this home, the first mark excludes nobody
    const decided = await env.DB.prepare("SELECT 1 AS x FROM pl_choices c JOIN pl_polls p ON p.id = c.poll_id WHERE p.society_id = ? AND p.attendance_session_id = ? AND c.flat_key = ? AND c.kind <> 'first'").bind(society.id, sessionId, marked.unitKey).first();
    if (decided) return;
    const first = (await marksOf(env, society.id, sessionId)).find((m) => m.unitKey === marked.unitKey && authorized.includes(m.email));
    if (!first || first.email !== email) return;
    const c: Chosen = { unit: marked.unit, email, mark: first, excluded: authorized.filter((e) => e !== email) };
    await commit(env, society.id, [], "attendance.first_voter", { pid: "software", role: "system" }, { session: sessionId, list: list.id, ...(await trailOf(env, c)) }, now);
    await logActivity(env, { ts: now, societyId: society.id, email: marker, ip: env.requestIp, action: lineOf(society, list.seq, c, marker) });
  } catch { console.error("first voter note failed"); }
}
