// Project TOWNHALL, change CHG-TOWNHALL-20270102-VOTERESULTS (2 Jan 2027).
// Purpose: a meeting's secret vote by emailed link publishes at its own address. This carries that same published result, unchanged, into the meeting's
// record (minutes, report, public page, signatures). The figures come only from the sealed ballots the software added up; nothing here is typed by a person.
import { resultOf, type PollResult, type PollRow } from "./polls";
import type { Env } from "./db";
import type { SocietyRow } from "./store";
import type { MeetingRow } from "./meeting-core";

export interface SecretVote { running: boolean; result: PollResult | null }

/** The vote of this meeting under its current notice. `running` is true while it is open and its end time has not come. The first read after the end adds the ballots up. */
export async function secretVoteOf(env: Env, m: Pick<MeetingRow, "id" | "society_id" | "notice_version">, now: number): Promise<SecretVote> {
  const p = await env.DB.prepare("SELECT * FROM pl_polls WHERE society_id = ? AND kind = 'meeting' AND ref_id = ? AND source_version = ? AND state = 'open'").bind(m.society_id, m.id, m.notice_version).first<PollRow>();
  if (!p) return { running: false, result: null };
  if (now < p.closes_at) return { running: true, result: null };
  const society = await env.DB.prepare("SELECT * FROM societies WHERE id = ?").bind(m.society_id).first<SocietyRow>();
  return { running: false, result: society ? await resultOf(env, society, p, now) : null };
}

/** The first line of the block the software writes into the minutes. Anything typed from this line down is replaced by the software's own figures. */
export const VOTE_MARK = "--- Result of the secret vote (added by the software from the ballots) ---";

export function voteText(r: PollResult): string {
  const lines = r.questions.map((q, i) => `${i + 1}. ${q.title}: ${q.outcome}. ${q.figures.map((f) => `${f.label} ${f.votes ?? `${f.percent}%`}`).join(", ")}.`);
  return [VOTE_MARK, `Homes allowed to vote: ${r.allowed}. Voted: ${r.voted}. ${r.note}`, ...lines].join("\n");
}
