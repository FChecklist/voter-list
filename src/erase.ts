// Retention and erasure (DPDP Act 2023: personal data is kept only while the purpose lasts). After the retention period the Organizer can erase every
// person's details, documents and the record histories of a list. What stays: the signed audit trail (pseudonyms and counts only) and each
// publication's fingerprint, so the fact that a list existed and was frozen at a time can still be shown, but not who was on it.
import { HttpError } from "./auth";
import { commit, guardChanged, staffActor } from "./audit";
import { elSignTablesExist } from "./election-signing-store";
import { adjournTablesExist, voteTablesExist } from "./meeting-core";
import { minTablesExist } from "./meeting-minutes-sign-store";
import { signTablesExist } from "./meeting-signing-store";
import { proxyTablesExist } from "./proxy-tables";
import { typeTablesExist } from "./member-types";
import { need, type StaffCtx } from "./store";

/** The owner's rule (13 Nov): voter records are kept always. Erasing is therefore off unless RETENTION_DAYS is set (a whole number of days, at least 30) after a legal review. */
export const retentionDays = (ctx: StaffCtx): number | null => { const n = Number(ctx.env.RETENTION_DAYS); return ctx.env.RETENTION_DAYS && Number.isInteger(n) && n >= 30 ? n : null; };

export async function eraseStatus(ctx: StaffCtx) {
  const f = await ctx.env.DB.prepare("SELECT published_at FROM publications WHERE society_id = ? AND kind = 'frozen' ORDER BY published_at DESC LIMIT 1").bind(ctx.society.id).first<{ published_at: number }>();
  const days = retentionDays(ctx);
  if (days === null) return { erased: !!ctx.society.erased_at, keptAlways: true, retentionDays: null as number | null, allowedFrom: null as number | null, allowedNow: false };
  const allowedFrom = f ? f.published_at + days * 86_400_000 : null;
  return { erased: !!ctx.society.erased_at, keptAlways: false, retentionDays: days as number | null, allowedFrom, allowedNow: !ctx.society.erased_at && (allowedFrom === null || ctx.now >= allowedFrom) };
}

export async function eraseList(ctx: StaffCtx, input: { confirm?: string }) {
  need(ctx, "reopen");
  const st = await eraseStatus(ctx);
  if (st.erased) throw new HttpError(409, "This list has already been erased.", "erased");
  if (st.keptAlways) throw new HttpError(409, "Voter records are kept safely with the list, always, with no end date. To correct a detail, please edit the record.", "kept");
  if (!st.allowedNow) throw new HttpError(409, `The final list is kept for ${st.retentionDays} days after it was frozen, in case it is questioned. Erasing becomes possible after that.`, "retention");
  if (String(input.confirm ?? "").trim().toUpperCase() !== "ERASE") throw new HttpError(400, "Please type ERASE to confirm. This cannot be undone.", "confirm");
  const db = ctx.env.DB, sid = ctx.society.id;
  const n = (await db.prepare("SELECT COUNT(*) AS n FROM voters WHERE society_id = ?").bind(sid).first<{ n: number }>())?.n ?? 0;
  const pollTables = !!(await db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'pl_polls'").first());
  const proxyTables = await proxyTablesExist(ctx.env);
  const typeTables = await typeTablesExist(ctx.env); // migration 0035
  const voteTables = await voteTablesExist(ctx.env);
  const adjournTables = await adjournTablesExist(ctx.env);
  const signTables = await signTablesExist(ctx.env);
  const minTables = await minTablesExist(ctx.env); // migration 0030 (minutes: circulation and signing); before it is applied these tables do not exist, and erasing must still work
  const elSignTables = await elSignTablesExist(ctx.env);
  await commit(ctx.env, sid, [
    db.prepare("UPDATE societies SET erased_at = ?, phase = 'frozen' WHERE id = ? AND erased_at IS NULL").bind(ctx.now, sid), guardChanged(ctx.env, "This list was already erased."),
    db.prepare("DELETE FROM voter_docs WHERE society_id = ?").bind(sid),
    // secret voting by link (migration 0034), children first, then the activity log (its lines hold email IDs and IP addresses)
    ...(pollTables ? [
      db.prepare("DELETE FROM mail_outbox WHERE kind IN ('ballot-link','ballot-done') AND to_addr IN (SELECT v.email FROM pl_voters v JOIN pl_polls p ON p.id = v.poll_id WHERE p.society_id = ? UNION SELECT c.email FROM pl_choices c JOIN pl_polls p ON p.id = c.poll_id WHERE p.society_id = ?)").bind(sid, sid),
      ...["pl_ballots", "pl_voted", "pl_voters", "pl_choices", "pl_added", "pl_codes"].map((t) => db.prepare(`DELETE FROM ${t} WHERE poll_id IN (SELECT id FROM pl_polls WHERE society_id = ?)`).bind(sid)),
      ...["pl_polls", "pl_pdfs", "pl_links", "activity_log"].map((t) => db.prepare(`DELETE FROM ${t} WHERE society_id = ?`).bind(sid)),
      db.prepare("DELETE FROM mail_outbox WHERE kind IN ('ballot-link','ballot-done','attendance-link','agenda-link','list-link') AND to_addr IN (SELECT email FROM voters WHERE society_id = ?)").bind(sid),
    ] : []),
    // the proxy register (forms, history, then the proxies); its append-only triggers allow this only because erased_at is set above, in this same batch. The rules hold no personal data and stay.
    // Before migration 0020 is applied these tables do not exist, and erasing must still work.
    ...(proxyTables ? ["proxy_docs", "proxy_events", "proxies"].map((t) => db.prepare(`DELETE FROM ${t} WHERE society_id = ?`).bind(sid)) : []),
    ...(typeTables ? ["member_type_cancels", "member_types", "att_team", "member_type_rules", "member_type_picks"].map((t) => db.prepare(`DELETE FROM ${t} WHERE society_id = ?`).bind(sid)) : []),
    db.prepare("UPDATE voter_events SET before_json = NULL, after_json = NULL, actor_email = '(erased)' WHERE society_id = ?").bind(sid),
    db.prepare("DELETE FROM mail_outbox WHERE to_addr IN (SELECT email FROM voters WHERE society_id = ?)").bind(sid), // notes mailed to voters carry their reason text
    // the Meetings tables, children first; their append-only triggers allow this only because erased_at is set above, in this same batch
    // the signing of results (migration 0027): the emailed links of the signers go first (they are mail to people who may not be voters), then the tables, children first; before 0027 these do not exist, and erasing must still work
    ...(signTables ? [
      db.prepare("DELETE FROM mail_outbox WHERE kind = 'sign-invite' AND to_addr IN (SELECT person FROM mtg_sign_invitations WHERE society_id = ?)").bind(sid),
      ...["mtg_sign_declines", "mtg_sign_rows", "mtg_sign_invitations", "mtg_sign_requests"].map((t) => db.prepare(`DELETE FROM ${t} WHERE society_id = ?`).bind(sid)),
    ] : []),
    // the votes of Meetings (migration 0024); before it is applied these tables do not exist, and erasing must still work
    ...(voteTables ? ["mtg_vote_cast", "mtg_votes"].map((t) => db.prepare(`DELETE FROM ${t} WHERE society_id = ?`).bind(sid)) : []),
    // the change log and the sitting records of Meetings (migration 0025); before it is applied these tables do not exist, and erasing must still work
    ...(adjournTables ? ["mtg_changes", "mtg_sittings", "mtg_session_links"].map((t) => db.prepare(`DELETE FROM ${t} WHERE society_id = ?`).bind(sid)) : []),
    db.prepare("DELETE FROM mtg_results WHERE society_id = ?").bind(sid),
    db.prepare("DELETE FROM mtg_interests WHERE society_id = ?").bind(sid),
    db.prepare("DELETE FROM mtg_motions WHERE society_id = ?").bind(sid),
    ...(signTables ? [db.prepare("DELETE FROM mtg_result_versions WHERE society_id = ?").bind(sid)] : []), // after the motions and results: deleting them bumps the counter
    // minutes circulation and signing (migration 0030): the emailed links go first, then the tables, children first, before the minutes they point at; the text counter last (deleting the minutes bumps it)
    ...(minTables ? [
      db.prepare("DELETE FROM mail_outbox WHERE kind = 'sign-minutes' AND to_addr IN (SELECT person FROM mtg_msign_invitations WHERE society_id = ?)").bind(sid),
      ...["mtg_msign_declines", "mtg_msign_rows", "mtg_msign_invitations", "mtg_msign_requests", "mtg_minutes_recipients"].map((t) => db.prepare(`DELETE FROM ${t} WHERE society_id = ?`).bind(sid)),
    ] : []),
    db.prepare("DELETE FROM mtg_minutes WHERE society_id = ?").bind(sid),
    ...(minTables ? ["mtg_minutes_versions", "mtg_minutes_rules"].map((t) => db.prepare(`DELETE FROM ${t} WHERE society_id = ?`).bind(sid)) : []),
    db.prepare("DELETE FROM mtg_actions WHERE society_id = ?").bind(sid),
    db.prepare("DELETE FROM mtg_events WHERE society_id = ?").bind(sid),
    db.prepare("DELETE FROM mtg_people WHERE society_id = ?").bind(sid),
    db.prepare("DELETE FROM mtg_notice_recipients WHERE society_id = ?").bind(sid),
    db.prepare("DELETE FROM mtg_notice_posts WHERE society_id = ?").bind(sid),
    db.prepare("DELETE FROM mtg_notices WHERE society_id = ?").bind(sid),
    db.prepare("DELETE FROM mtg_items WHERE society_id = ?").bind(sid),
    db.prepare("DELETE FROM mtg_meetings WHERE society_id = ?").bind(sid),
    db.prepare("DELETE FROM mtg_rules WHERE society_id = ?").bind(sid),
    db.prepare("DELETE FROM att_marks WHERE society_id = ?").bind(sid), // the trigger allows this only because erased_at is set above, in this same batch
    db.prepare("DELETE FROM att_sessions WHERE society_id = ?").bind(sid),
    // Elections: everything that names a person or holds a vote goes; the election's own rules, posts and public trail stay (they hold no personal data)
    ...["el_ballots", "el_receipts", "el_voted", "el_proxy_voted", "el_tickets", "el_codes", "el_challenges", "el_nominations", "el_officials", "el_counts"].map((t) => db.prepare(`DELETE FROM ${t} WHERE election_id IN (SELECT id FROM el_elections WHERE society_id = ?)`).bind(sid)),
    // the signing of election results (migration 0029): the emailed links of the signers go first, then the tables, children first (the version counter last: deleting the counts and nominations above bumps it); before 0029 these do not exist, and erasing must still work
    ...(elSignTables ? [
      db.prepare("DELETE FROM mail_outbox WHERE kind = 'sign-invite' AND to_addr IN (SELECT person FROM el_sign_invitations WHERE society_id = ?)").bind(sid),
      ...["el_sign_declines", "el_sign_rows", "el_sign_invitations", "el_sign_requests", "el_sign_rules", "el_sign_versions"].map((t) => db.prepare(`DELETE FROM ${t} WHERE society_id = ?`).bind(sid)),
    ] : []),
    db.prepare("DELETE FROM res_results WHERE society_id = ?").bind(sid), // declared results and their closings go with the list (the triggers allow it only because erased_at is set above)
    db.prepare("DELETE FROM res_closings WHERE society_id = ?").bind(sid),
    db.prepare("DELETE FROM voters WHERE society_id = ?").bind(sid),
    db.prepare("DELETE FROM publication_rows WHERE society_id = ?").bind(sid),
    db.prepare("DELETE FROM sessions WHERE society_id = ?").bind(sid),
    db.prepare("DELETE FROM otp_codes WHERE society_id = ?").bind(sid),
  ], "list.erased", await staffActor(ctx.env, ctx.email, ctx.role), { records: n }, ctx.now);
  return { erased: true, records: n };
}
