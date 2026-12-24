// E-mails a meeting notice that has been issued (project TOWNHALL, change 24 Dec 2026).
// Why: issuing a notice only recorded who was entitled to it ("not_attempted"); nothing was ever sent.
// The text comes from the stored notice (exactly what was issued), not from the meeting as it is today.
import { commit, staffActor } from "./audit";
import { HttpError, sendMail } from "./auth";
import { meetingOf, needMeet, notErased } from "./meeting-core";
import { buildRoll, type StaffCtx } from "./store";
import { tzOf, whenWords } from "./tz";

/** People per press: a Cloudflare request may only make about 50 outside calls. */
export const NOTICE_BATCH = 20;
/** A claim with no result after this long belongs to a request that died, and may be taken again. */
const STALE_CLAIM = 600_000;

const tablesExist = async (ctx: StaffCtx) =>
  !!(await ctx.env.DB.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'mtg_notice_mail_claims'").first());

export async function sendNoticeMail(ctx: StaffCtx, meetingId: string, origin: string) {
  needMeet(ctx, "meetSetup"); notErased(ctx.society);
  const m = await meetingOf(ctx.env, ctx.society.id, meetingId);
  if (m.status !== "noticed" && m.status !== "cancelled") throw new HttpError(409, "There is no notice to email for this meeting now.", "no_notice");
  const notice = await ctx.env.DB.prepare("SELECT kind, reason, snapshot_json FROM mtg_notices WHERE meeting_id = ? AND version = ?")
    .bind(m.id, m.notice_version).first<{ kind: string; reason: string; snapshot_json: string }>();
  if (!notice) throw new HttpError(409, "There is no notice to email for this meeting now.", "no_notice");
  if (!(await tablesExist(ctx))) throw new HttpError(409, "Sending notices by email is not switched on for this server yet.", "not_ready");

  const snap = JSON.parse(notice.snapshot_json) as { meeting: { title: string; startsAt: number; place: string; mode: string }; agenda: Array<{ n: number; title: string }> };
  const tz = tzOf(ctx.society);
  const when = whenWords(snap.meeting.startsAt, tz);
  const head = notice.kind === "cancelled" ? "Meeting canceled" : notice.kind === "postponed" ? "New date for a meeting" : "Notice of a meeting";
  const subject = `${head}: ${snap.meeting.title} (${ctx.society.name})`;
  const body = [
    `${head} of ${ctx.society.name}.`, "",
    `Meeting: ${snap.meeting.title}`, `When: ${when}`, ...(snap.meeting.place ? [`Place: ${snap.meeting.place}`] : []),
    ...(notice.reason ? ["", `Reason: ${notice.reason}`] : []),
    ...(notice.kind === "cancelled" ? [] : ["", "Agenda:", ...snap.agenda.map((a) => `${a.n}. ${a.title}`)]),
    ...(ctx.society.verify_slug ? ["", `The voter list page of the association: ${origin}/v/${ctx.society.verify_slug}`] : []),
    "", "Townhall Records",
  ].join("\n");

  const waiting = (await ctx.env.DB.prepare("SELECT r.id, r.voter_id FROM mtg_notice_recipients r LEFT JOIN mtg_notice_mail_claims c ON c.recipient_id = r.id WHERE r.meeting_id = ? AND r.version = ? AND r.status = 'not_attempted' AND (c.at IS NULL OR c.at <= ?) ORDER BY c.at IS NOT NULL, c.at DESC, r.id LIMIT ?")
    .bind(m.id, m.notice_version, ctx.now - STALE_CLAIM, NOTICE_BATCH).all<{ id: number; voter_id: string }>()).results;
  const emails = new Map((await buildRoll(ctx.env, ctx.society.id)).lines.map((l) => [l.voterId, l.row.email] as const));
  const mark = (id: number, status: "sent" | "failed") => ctx.env.DB.prepare("UPDATE mtg_notice_recipients SET status = ?, at = ? WHERE id = ? AND status = 'not_attempted'").bind(status, ctx.now, id).run();

  const release = (id: number) => ctx.env.DB.prepare("UPDATE mtg_notice_mail_claims SET at = ? WHERE recipient_id = ?").bind(-ctx.now, id).run(); // negative = given back; keeps when it was tried, so untried people go first
  let sent = 0, failed = 0, inARow = 0, capped = false;
  for (const r of waiting) {
    const claim = await ctx.env.DB.prepare("INSERT INTO mtg_notice_mail_claims (recipient_id, at) VALUES (?, ?) ON CONFLICT(recipient_id) DO UPDATE SET at = excluded.at WHERE mtg_notice_mail_claims.at <= ?")
      .bind(r.id, ctx.now, ctx.now - STALE_CLAIM).run();
    if ((claim.meta?.changes ?? 0) !== 1) continue; // another press has this person
    const to = emails.get(r.voter_id);
    if (!to) { await mark(r.id, "failed"); failed++; continue; } // no longer on the list, or no address now
    try { await sendMail(ctx.env, to, subject, body, "meeting-notice", ctx.now); }
    catch (e) { // nothing is known to have gone out: give the claim back so the person can be tried again
      await release(r.id);
      const code = (e as HttpError).code;
      if (code === "mail_capped") { capped = true; break; }
      if (code !== "mail_failed") throw e;
      failed++;
      if (++inARow >= 3) break; // the mail provider is not taking messages: stop and let the Organizer try later
      continue;
    }
    inARow = 0; await mark(r.id, "sent"); sent++;
  }
  const left = (await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM mtg_notice_recipients WHERE meeting_id = ? AND version = ? AND status = 'not_attempted'").bind(m.id, m.notice_version).first<{ n: number }>())?.n ?? 0;
  if (sent || failed) await commit(ctx.env, ctx.society.id, [], "meeting.notice_emailed", await staffActor(ctx.env, ctx.email, ctx.role), { meeting: m.id, version: m.notice_version, sent, failed, waiting: left }, ctx.now);
  return { version: m.notice_version, sent, failed, waiting: left, capped };
}
