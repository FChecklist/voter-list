// TOWNHALL (CHG-TOWNHALL-20261229-SECRETVOTING, 29 Dec 2026): the owner's rule that every transaction is logged with date, time, what was done, IP address and email ID.
// A line says WHO did WHAT and WHEN. It never holds the contents of a request, so it can never hold a choice in a vote.
import type { Env } from "./db";

export interface Activity { ts: number; societyId?: string; action: string; email?: string; ip?: string; status?: number }

/** Writes one line. A database that has not had migration 0034 yet, or a passing fault, must not turn a finished action into an error. */
export async function logActivity(env: Env, a: Activity): Promise<void> {
  try {
    await env.DB.prepare("INSERT INTO activity_log (ts, society_id, action, email, ip, status) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(a.ts, a.societyId ?? "", a.action.slice(0, 160), (a.email ?? "").slice(0, 200), (a.ip ?? "").slice(0, 64), a.status ?? 0).run();
  } catch (e) {
    if (!/no such table/i.test(String((e as Error)?.message ?? e))) console.error("activity log failed");
  }
}

export interface ActivityLine { ts: number; action: string; email: string; ip: string; status: number }
export const activityOf = async (env: Env, societyId: string): Promise<ActivityLine[]> =>
  (await env.DB.prepare("SELECT ts, action, email, ip, status FROM activity_log WHERE society_id = ? ORDER BY id DESC LIMIT 20000").bind(societyId).all<ActivityLine>()).results;
