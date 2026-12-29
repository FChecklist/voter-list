// TOWNHALL (CHG-TOWNHALL-20261229-SECRETVOTING, 29 Dec 2026): the attendance and agenda emails. Each carries a unique ID, read by the software from the link.
// Part of the meeting and election products: dark until MEETINGS_ENABLED or ELECTIONS_ENABLED is "1".
import { HttpError, rateLimit, sendMail } from "./auth";
import { commit, staffActor } from "./audit";
import { eligibleLines, markByTeam, markSelf } from "./attendance";
import { randomHex } from "./vendor/crypto";
import { itemsOf, meetingOf, meetingsOn } from "./meeting-core";
import { electionsOn } from "./elections";
import { linkHash } from "./polls";
import { msToLocal } from "./lists";
import { tzOf } from "./tz";
import { need, type SocietyRow, type StaffCtx } from "./store";
import type { Env } from "./db";

const BATCH = 10, TRIES = 15;
const notFound = () => new HttpError(404, "Not found.", "not_found");
const badLink = () => new HttpError(404, "This link is not valid. Please use the newest link sent to you.", "bad_link");
const on = (env: Env) => meetingsOn(env) || electionsOn(env);
const when = (ms: number, s: SocietyRow) => msToLocal(ms, tzOf(s)).replace("T", " ");

interface Sess { id: string; title: string; starts_at: number; place: string; mode: string; status: string }
const sessionOf = async (env: Env, sid: string, id: string): Promise<Sess> => {
  const s = await env.DB.prepare("SELECT id, title, starts_at, place, mode, status FROM att_sessions WHERE id = ? AND society_id = ?").bind(String(id).slice(0, 60), sid).first<Sess>();
  if (!s) throw notFound();
  return s;
};

/** Mails one link each to the people who may attend and have none yet (at most a batch in one call). */
async function mailAll(ctx: StaffCtx, kind: "attendance" | "agenda", refId: string, message: (token: string) => { subject: string; body: string }) {
  const { env, society, now } = ctx;
  if (society.erased_at) throw new HttpError(410, "This list's personal data has been erased.", "erased");
  const sent = new Set((await env.DB.prepare("SELECT voter_id FROM pl_links WHERE kind = ? AND ref_id = ?").bind(kind, refId).all<{ voter_id: string }>()).results.map((r) => r.voter_id));
  // addresses that failed before go last, so they never hold up the rest
  const failed = new Set((await env.DB.prepare("SELECT lower(to_addr) AS e FROM mail_outbox WHERE kind = ? AND status = 'failed'").bind(`${kind}-link`).all<{ e: string }>()).results.map((r) => r.e));
  const todo = (await eligibleLines(env, society.id)).filter((l) => !sent.has(l.voterId)).sort((a, b) => Number(failed.has(a.row.email.trim().toLowerCase())) - Number(failed.has(b.row.email.trim().toLowerCase())));
  let n = 0, problem = "";
  let tried = 0;
  for (const l of todo) {
    if (n >= BATCH || tried++ >= TRIES) break;
    const token = randomHex(16), m = message(token), email = l.row.email.trim().toLowerCase();
    try { await sendMail(env, email, m.subject, m.body, `${kind}-link`, now, society.id); }
    catch (e) {
      problem = e instanceof HttpError ? e.message : "The email could not be sent.";
      if (e instanceof HttpError && e.code === "mail_failed") continue; // one address that fails does not hold up the others
      break;
    }
    await env.DB.prepare("INSERT OR REPLACE INTO pl_links (link_hash, society_id, kind, ref_id, voter_id, email, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(await linkHash(token), society.id, kind, refId, l.voterId, email, now).run();
    n++;
  }
  await commit(env, society.id, [], `${kind}.links_sent`, await staffActor(env, ctx.email, ctx.role), { ref: refId, sent: n }, now);
  return { sent: n, waiting: todo.length - n, ...(problem ? { problem } : {}) };
}

export async function sendAttendanceLinks(ctx: StaffCtx, sessionId: string, origin: string) {
  if (!on(ctx.env)) throw notFound();
  need(ctx, "attendSetup");
  const s = await sessionOf(ctx.env, ctx.society.id, sessionId);
  if (s.status !== "open") throw new HttpError(409, "This attendance session is closed.", "closed");
  await rateLimit(ctx.env, `att-links:${s.id}`, 40, 3_600_000, ctx.now);
  return mailAll(ctx, "attendance", s.id, (token) => ({
    subject: `Attendance: ${s.title}`,
    body: `${ctx.society.name}\n${s.title}\n${when(s.starts_at, ctx.society)}${s.place ? `, ${s.place}` : ""}\n\n${s.mode === "online" ? "To mark yourself present, open the personal link from 15 minutes before the start" : "Show the personal link to the list team at the venue; they will mark you present"}:\n${origin}/ballot/#a=${token}\n\nOnly those marked present get a voting link.\n\nTownhall Records`,
  }));
}

export async function sendAgendaLinks(ctx: StaffCtx, meetingId: string, origin: string) {
  if (!meetingsOn(ctx.env)) throw notFound();
  if (ctx.role !== "organizer") throw new HttpError(403, "Only the Organizer can do this.", "forbidden");
  const m = await meetingOf(ctx.env, ctx.society.id, meetingId);
  if (m.status !== "noticed" && m.status !== "open") throw new HttpError(409, "Send the meeting notice first: the agenda is fixed by the notice.", "not_ready");
  const items = (await itemsOf(ctx.env, m.id)).map((i, n) => `${n + 1}. ${i.title}`).join("\n");
  await rateLimit(ctx.env, `agenda-links:${m.id}`, 40, 3_600_000, ctx.now);
  return mailAll(ctx, "agenda", m.id, (token) => ({
    subject: `Agenda: ${m.title}`,
    body: `${ctx.society.name}\n${m.title}\n${when(m.starts_at, ctx.society)}${m.place ? `, ${m.place}` : ""}\n\nAgenda\n${items}\n\nThe personal copy of the agenda:\n${origin}/ballot/#g=${token}\n\nTownhall Records`,
  }));
}

interface LinkRow { society_id: string; ref_id: string; voter_id: string; email: string }
async function linkOf(env: Env, kind: "attendance" | "agenda", token: unknown): Promise<{ link: LinkRow; society: SocietyRow }> {
  const t = String(token ?? "");
  if (!on(env) || !/^[0-9a-f]{32}$/.test(t)) throw badLink();
  const link = await env.DB.prepare("SELECT society_id, ref_id, voter_id, email FROM pl_links WHERE link_hash = ? AND kind = ?").bind(await linkHash(t), kind).first<LinkRow>();
  if (!link) throw badLink();
  const society = await env.DB.prepare("SELECT * FROM societies WHERE id = ?").bind(link.society_id).first<SocietyRow>();
  if (!society || society.erased_at) throw badLink();
  return { link, society };
}

/** The attendance link. For an online session it marks the voter present (in the usual time window). For a session at a venue the team marks the person, so the page only says so. */
export async function checkIn(env: Env, now: number, token: unknown, mark: boolean) {
  const { link, society } = await linkOf(env, "attendance", token);
  const s = await sessionOf(env, society.id, link.ref_id);
  const present = !!(await env.DB.prepare("SELECT 1 AS x FROM att_marks WHERE session_id = ? AND voter_id = ?").bind(s.id, link.voter_id).first());
  const head = { society: society.name, title: s.title, startsAt: when(s.starts_at, society), place: s.place, online: s.mode === "online", email: link.email, societyId: society.id };
  if (present || !mark || s.mode !== "online") return { ...head, present };
  await markSelf(env, now, society, link.email, s.id, link.voter_id);
  return { ...head, present: true };
}

/** The team marks the person whose attendance link (or the ID in it) is shown at the venue. */
export async function checkInByTeam(ctx: StaffCtx, sessionId: string, code: unknown) {
  if (!on(ctx.env)) throw notFound();
  const found = /[0-9a-f]{32}/.exec(String(code ?? ""));
  const link = found ? await ctx.env.DB.prepare("SELECT voter_id FROM pl_links WHERE link_hash = ? AND kind = 'attendance' AND ref_id = ? AND society_id = ?").bind(await linkHash(found[0]), String(sessionId).slice(0, 60), ctx.society.id).first<{ voter_id: string }>() : null;
  if (!link) throw badLink();
  return markByTeam(ctx, sessionId, link.voter_id);
}

export async function agendaByLink(env: Env, token: unknown) {
  const { link, society } = await linkOf(env, "agenda", token);
  if (!meetingsOn(env)) throw badLink();
  const m = await meetingOf(env, society.id, link.ref_id);
  return { society: society.name, title: m.title, startsAt: when(m.starts_at, society), place: m.place, items: (await itemsOf(env, m.id)).map((i) => i.title), email: link.email, societyId: society.id };
}
