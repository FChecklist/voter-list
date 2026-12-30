// TOWNHALL (CHG-TOWNHALL-20261229-PUBLISHED, unreleased, 29 Dec 2026). What the Organizer publishes is for members only.
//   * A member, Organizer or co-organizer types their email ID; a personal link is mailed to that address and nowhere else. The link is the sign-in.
//   * Through the link: the voter list, the attendance record of a vote (and, after voting closes, who voted and when), the result, and each as a PDF.
//   * Every PDF says which email ID downloaded it, and every download is logged. The secret ballot PDF (poll-vote.ts) carries neither.
//   * No answer here ever holds a choice, a mobile number or an IP address. Email IDs are masked.
import { HttpError, mailConfigured, rateLimit, sendMail } from "./auth";
import { commit, pseudonym, pubUnit } from "./audit";
import { logActivity } from "./activity";
import { cleanEmail } from "./text";
import { msToLocal } from "./lists";
import { tzOf } from "./tz";
import { randomHex, sha256Hex } from "./vendor/crypto";
import { Doc } from "./vendor/pdfdoc";
import { fmtMilli } from "./checks";
import { meetingsOn } from "./meeting-core";
import { electionsOn } from "./elections";
import { presentInSession } from "./elections-links";
import { shown, GONE } from "./publish";
import { attendancePublishedAt, choicesOf, listOf, pollById, pollLines, pollOn, resultOf, type PollRow, type SheetMark } from "./polls";
import { marksOf } from "./first-voter";
import { WHO_VOTED_WHY } from "./secrecy";
import type { Env } from "./db";
import type { SocietyRow } from "./store";

const LINK_DAYS = 30;
export const LINK_MSG = "If that email ID is on this list, a personal link is on its way to it.";
const BAD_LINK = "This link is not valid or has expired. Please ask for a new one.";

/** The owner's mask: ***** then the last 4 characters before @ and the domain; with 4 or fewer characters before @, none of them is shown. */
export function mask4(email: string): string {
  const e = email.trim(), at = e.lastIndexOf("@");
  if (at < 1 || at === e.length - 1) return "*****";
  const local = Array.from(e.slice(0, at));
  return "*****" + (local.length > 4 ? local.slice(-4).join("") : "") + e.slice(at);
}

/** Members of a list: its Organizer and co-organizers, and each person approved on it now. */
export async function isMember(env: Env, societyId: string, email: string): Promise<boolean> {
  return !!(await env.DB.prepare("SELECT 1 AS x FROM memberships WHERE society_id = ? AND lower(email) = ? AND status = 'active' UNION ALL SELECT 1 FROM voters WHERE society_id = ? AND lower(email) = ? AND status <> 'removed' AND (status = 'approved' OR approved_json IS NOT NULL) LIMIT 1")
    .bind(societyId, email, societyId, email).first());
}

// the link is kept (as a hash) with the sign-ins, under its own prefix: it opens the published records and nothing else, and can never be used as a sign-in cookie
const linkId = (env: Env, token: string) => sha256Hex(`${env.PEPPER}|published-link|${token}`);

/** Mails a personal link to a member. The answer is the same for every address, so nobody can learn who is on a list. */
export async function requestLink(env: Env, now: number, society: SocietyRow, rawEmail: string, ip: string, origin: string): Promise<{ ok: true; message: string }> {
  const em = cleanEmail(rawEmail);
  if (!em.ok) throw new HttpError(400, "Please type a proper email address.", "bad_email");
  if (env.TEST_MODE !== "1" && !mailConfigured(env)) throw new HttpError(503, "Email is not set up on this server yet.", "mail_not_configured");
  const email = em.value.toLowerCase();
  await rateLimit(env, `publink-ip:${ip}`, 60, 3_600_000, now);
  await rateLimit(env, `publink:${society.id}:${email}`, 4, 3_600_000, now, "Several links were sent to this email ID already. Please check the inbox and the spam folder, or try again in an hour.");
  await rateLimit(env, `publink-day:${society.id}:${email}`, 8, 86_400_000, now, "This email ID has had all its links for today. Please try again tomorrow.");
  const send = async () => {
    try {
      if (society.erased_at || !(await isMember(env, society.id, email))) return;
      const token = randomHex(16);
      await env.DB.prepare("INSERT INTO sessions (id, kind, email, society_id, created_at, expires_at) VALUES (?, 'member', ?, ?, ?, ?)").bind(await linkId(env, token), email, society.id, now, now + LINK_DAYS * 86_400_000).run();
      await sendMail(env, email, `Personal link: ${society.name}`,
        `${society.name}\n\nThe personal link to the published voter list, attendance, voting record and result:\n${origin}/published/#list=${society.verify_slug}&l=${token}\n\nIt works for ${LINK_DAYS} days. Please do not forward it: each PDF downloaded through it carries this email ID.\n\nTownhall Records`, "list-link", now, society.id);
    } catch { /* the mail allowance or the provider; the outbox and the log say which */ }
  };
  // the mail goes after the answer where the host allows it, so the time taken says nothing about who is a member
  if (env.waitUntil) env.waitUntil(send()); else await send();
  return { ok: true, message: LINK_MSG };
}

/** The email ID behind a personal link, while it is in date and the person is still a member. */
export async function linkViewer(env: Env, now: number, society: SocietyRow, token: unknown): Promise<string> {
  const bad = new HttpError(401, BAD_LINK, "bad_link");
  const t = String(token ?? "");
  if (!/^[0-9a-f]{32}$/.test(t) || society.erased_at) throw bad;
  const row = await env.DB.prepare("SELECT email, expires_at FROM sessions WHERE id = ? AND kind = 'member' AND society_id = ?").bind(await linkId(env, t), society.id).first<{ email: string; expires_at: number }>();
  if (!row || row.expires_at <= now) throw bad;
  const email = row.email.toLowerCase();
  if (!(await isMember(env, society.id, email))) throw bad;
  return email;
}

const at = (ms: number, society: SocietyRow) => msToLocal(ms, tzOf(society)).replace("T", " ");

// ------------------------------------------------------------------------------------------------------------------ the voter list
export interface ListRecord { label: string; kind: "draft" | "frozen"; pubId: string; rows: Array<{ unit: string; weight: string; name: string; verifiedBy: string; verifiedAt: string; email: string }>; flats: number; totalWeight: string }

/** The published voter list: one line for each verified voter. Nothing is shown until the Organizer publishes. */
export async function voterList(env: Env, society: SocietyRow): Promise<ListRecord | null> {
  const p = await shown(env, society);
  if (!p) return null;
  const lines = (await env.DB.prepare("SELECT unit, unit_key, name, email, weight_milli FROM publication_rows WHERE publication_id = ? AND is_voter = 1 AND can_vote = 1" + (p.kind === "draft" ? GONE : "") + " ORDER BY seq").bind(p.id).all<{ unit: string; unit_key: string; name: string; email: string; weight_milli: number }>()).results;
  // who approved each record, and when, as it stood when this list was published
  const checks = (await env.DB.prepare("SELECT v.unit_key AS k, lower(v.email) AS e, ev.actor_email AS by, ev.actor_role AS role, ev.ts AS ts FROM voters v JOIN voter_events ev ON ev.society_id = v.society_id AND ev.voter_id = v.id WHERE v.society_id = ? AND ev.kind IN ('approved','added') AND ev.undone_by IS NULL AND ev.ts <= ? ORDER BY ev.id")
    .bind(society.id, p.published_at).all<{ k: string; e: string; by: string; role: string; ts: number }>()).results;
  const checked = new Map(checks.map((c) => [`${c.k}|${c.e}`, c]));
  const flats = new Map<string, number>();
  const rows = lines.map((l) => {
    const weight = p.weight_mode === "unequal" ? l.weight_milli : 1000;
    flats.set(l.unit_key, weight);
    const c = checked.get(`${l.unit_key}|${l.email.trim().toLowerCase()}`);
    return { unit: l.unit, weight: fmtMilli(weight), name: l.name, verifiedBy: c && c.by.includes("@") ? `${c.role === "organizer" ? "Organizer" : "Co-organizer"} ${mask4(c.by)}` : "Not recorded", verifiedAt: c ? at(c.ts, society) : "Not recorded", email: mask4(l.email) };
  });
  const label = p.kind === "frozen" ? `Final list ${p.seq}, frozen ${at(p.cutoff_at ?? p.published_at, society)}` : `Provisional list ${p.seq}, published ${at(p.published_at, society)}`;
  return { label, kind: p.kind, pubId: p.id, rows, flats: flats.size, totalWeight: fmtMilli([...flats.values()].reduce((a, b) => a + b, 0)) };
}

// ------------------------------------------------------------------------------------------------------------------ attendance and voting
export interface AttendanceRow { unit: string; weight: string; present: "Yes" | "No"; name: string; email: string; markedAt: string; verifiedBy: string; note: string; voted: "" | "Yes" | "No"; votedAt: string }
export interface Count { flats: number; weight: string }
export interface AttendanceRecord { id: string; title: string; kind: string; publishedAt: string; frozenAt: string; whoVoted: boolean; why: string; rows: AttendanceRow[]; onList: Count; attended: Count; voted: Count | null }

// the separate Attendance service answers one person at a time; a free request cannot ask about more than this many
const SERVICE_ASKS = 30;
export const SERVICE_LATER = "The attendance is kept by the separate Attendance service. It is shown here once voting opens.";

/**
 * Home by home, yes and no, for the verified voters only. The names and email IDs are those of the published voter list, never of a record waiting to be checked.
 * Once voting is open, what stood at that moment is read from the signed entry that opened it, so no later change to a record can alter it; a mark made later is added and said to be later.
 * Who voted is added only after voting closes, never what was chosen. A fixed, small number of database reads, however many homes there are.
 */
export async function attendanceRecord(env: Env, society: SocietyRow, p: PollRow, publishedAt: number, now: number): Promise<AttendanceRecord> {
  const open = p.state === "open";
  const sheet = open ? await env.DB.prepare("SELECT json_extract(entry_json, '$.payload.attendance') AS a, json_extract(entry_json, '$.payload.listWeighted') AS w FROM audit_entries WHERE society_id = ? AND type = 'poll.opened' AND json_extract(entry_json, '$.payload.poll') = ? ORDER BY seq LIMIT 1").bind(society.id, p.id).first<{ a: string | null; w: number | null }>() : null;
  const list = open ? null : await listOf(env, society.id, p.kind, p.ref_id);
  const pubId = p.pub_id ?? list?.id;
  const lines = pubId && !society.erased_at ? await pollLines(env, p.id, pubId) : [];
  const listWeighted = open ? !!sheet?.w : !!list?.weighted;
  const homes = new Map<string, typeof lines>();
  for (const l of lines) { const h = homes.get(l.unit_key); if (h) h.push(l); else homes.set(l.unit_key, [l]); }
  const decided = await choicesOf(env, p.id);
  const carried = new Map((await env.DB.prepare("SELECT flat_key, weight_milli, email FROM pl_voters WHERE poll_id = ?").bind(p.id).all<{ flat_key: string; weight_milli: number; email: string }>()).results.map((v) => [v.flat_key, v]));
  const team = new Map<string, string>();
  for (const m of (await env.DB.prepare("SELECT email, role FROM memberships WHERE society_id = ?").bind(society.id).all<{ email: string; role: string }>()).results) team.set(await pseudonym(env, m.email.toLowerCase()), `${m.role === "organizer" ? "Organizer" : "Co-organizer"} ${mask4(m.email)}`);

  // the attendees: each is one line of the published list
  interface Seen { line: (typeof lines)[number]; ts: number; by: string; how: string; after: boolean }
  const seen: Seen[] = [];
  if (sheet?.a) {
    const byCode = new Map<string, (typeof lines)[number]>();
    for (const l of lines) byCode.set(`${pubUnit(l.unit)}|${await pseudonym(env, l.email.trim().toLowerCase())}`, l);
    for (const [unit, code, ts, by, how] of JSON.parse(sheet.a) as SheetMark[]) { const line = byCode.get(`${unit}|${code}`); if (line) seen.push({ line, ts, by, how, after: false }); }
  }
  const local = !!(await env.DB.prepare("SELECT 1 AS x FROM att_sessions WHERE id = ? AND society_id = ?").bind(p.attendance_session_id, society.id).first());
  if (local) { // before voting opens: every mark. Afterwards: only those made later
    const byKey = new Map(lines.map((l) => [`${l.unit_key}|${l.email.trim().toLowerCase()}`, l]));
    for (const m of await marksOf(env, society.id, p.attendance_session_id)) {
      if (open && m.at <= p.opened_at!) continue;
      const line = byKey.get(`${m.unitKey}|${m.email}`); if (line) seen.push({ line, ts: m.at, by: m.by, how: m.method, after: open });
    }
  } else if (!open) {
    if (lines.length > SERVICE_ASKS) throw new HttpError(409, SERVICE_LATER, "attendance_later");
    for (const line of lines) if (await presentInSession(env, society.id, p.attendance_session_id, line.unit_key, line.email, line.unit)) seen.push({ line, ts: 0, by: "", how: "service", after: false });
  }

  // who voted: only once voting has closed, and only for a vote that stands or whose result was already written
  const result = await resultOf(env, society, p, now); // null until voting has closed, or when the vote no longer stands
  if (result) p.results_json ??= JSON.stringify(result);
  const voting = !!result;
  const whoVoted = result?.hideWho === false; // anything else, also a result written without the answer, leaves it out
  const voted = new Set<string>(), times = new Map<string, number>();
  if (voting) {
    for (const v of (await env.DB.prepare("SELECT flat_key FROM pl_voted WHERE poll_id = ?").bind(p.id).all<{ flat_key: string }>()).results) voted.add(v.flat_key);
    for (const e of (await env.DB.prepare("SELECT ts, json_extract(entry_json, '$.actor.pid') AS pid, json_extract(entry_json, '$.payload.unit') AS unit FROM audit_entries WHERE society_id = ? AND type = 'poll.vote_submitted' AND json_extract(entry_json, '$.payload.poll') = ?").bind(society.id, p.id).all<{ ts: number; pid: string; unit: string | null }>()).results) times.set(`${e.pid}|${e.unit ?? ""}`, e.ts);
  }

  const rows: AttendanceRow[] = [];
  const weights = { onList: [] as number[], attended: [] as number[], voted: [] as number[] };
  for (const [key, h] of homes) {
    const c = decided.get(key), v = carried.get(key);
    const weight = v?.weight_milli ?? c?.weight_milli ?? (listWeighted ? h[0]!.weight_milli : 1000);
    const unit = pubUnit(h[0]!.unit);
    weights.onList.push(weight);
    if (voting && voted.has(key)) weights.voted.push(weight);
    const didVote: AttendanceRow["voted"] = !whoVoted ? "" : voted.has(key) ? "Yes" : "No";
    let votedAt = "";
    if (didVote === "Yes") {
      const pid = v ? await pseudonym(env, v.email) : "";
      const ts = times.get(`${pid}|${unit}`) ?? times.get(`${pid}|`);
      votedAt = ts === undefined ? "Not recorded" : at(ts, society);
    }
    const blank = { unit, weight: fmtMilli(weight), voted: didVote, votedAt };
    const mine = seen.filter((x) => x.line.unit_key === key);
    for (const m of mine) rows.push({ ...blank, present: "Yes", name: m.line.name, email: mask4(m.line.email), markedAt: m.ts ? at(m.ts, society) : "Not recorded", verifiedBy: m.how === "service" ? "Attendance service" : m.how === "email" ? "Self, by emailed code" : team.get(m.by) ?? "A team member", note: m.after ? "Marked after voting opened" : "" });
    if (mine.some((m) => m.ts < p.closes_at)) weights.attended.push(weight);
    if (!mine.length) rows.push({ ...blank, present: "No", name: "", email: "", markedAt: "", verifiedBy: "", note: "" });
  }
  const count = (w: number[]): Count => ({ flats: w.length, weight: fmtMilli(w.reduce((a, b) => a + b, 0)) });
  // with the record left out, a total of weights that differ could still name who voted, so only the number of units is given
  const votedTotal = !voting ? null : !whoVoted && new Set(weights.onList).size > 1 ? { flats: weights.voted.length, weight: "" } : count(weights.voted);
  return { id: p.id, title: p.title, kind: p.kind, publishedAt: at(publishedAt, society), frozenAt: p.opened_at === null ? "" : at(p.opened_at, society), whoVoted, why: voting && !whoVoted ? WHO_VOTED_WHY : "", rows, onList: count(weights.onList), attended: count(weights.attended), voted: votedTotal };
}

/** The totals that go with a result: homes and weight on the list, attended and voted. No voter is in them. */
export async function totals(env: Env, society: SocietyRow, pid: string, now: number) {
  const a = await attendanceRecord(env, society, await pollById(env, society.id, pid), now, now);
  return { totals: { onList: a.onList, attended: a.attended, voted: a.voted }, why: a.why };
}

/** The votes of a list whose attendance the Organizer has published, newest first. One database read for them all. */
export async function publishedPolls(env: Env, society: SocietyRow): Promise<PollRow[]> {
  if (!meetingsOn(env) && !electionsOn(env)) return []; // dark, and the tables may not be there yet
  const polls = (await env.DB.prepare("SELECT p.* FROM pl_polls p WHERE p.society_id = ? AND EXISTS (SELECT 1 FROM audit_entries a WHERE a.society_id = p.society_id AND a.type = 'poll.attendance_published' AND json_extract(a.entry_json, '$.payload.poll') = p.id) ORDER BY p.created_at DESC LIMIT 20").bind(society.id).all<PollRow>()).results;
  return polls.filter((p) => pollOn(env, p.kind));
}

/** One published vote of this list: the page asks for each in its own request, so that one request stays inside what the free plan allows. */
async function publishedPoll(env: Env, society: SocietyRow, pollId: unknown): Promise<{ poll: PollRow; publishedAt: number }> {
  const poll = await pollById(env, society.id, String(pollId ?? ""));
  const publishedAt = await attendancePublishedAt(env, society.id, poll.id);
  if (publishedAt === null) throw new HttpError(404, "Not found.", "not_found");
  return { poll, publishedAt };
}
export async function publishedRecord(env: Env, now: number, society: SocietyRow, pollId: unknown): Promise<AttendanceRecord> {
  const { poll, publishedAt } = await publishedPoll(env, society, pollId);
  return attendanceRecord(env, society, poll, publishedAt, now);
}
export async function publishedResult(env: Env, now: number, society: SocietyRow, pollId: unknown) {
  return { result: await resultOf(env, society, (await publishedPoll(env, society, pollId)).poll, now) };
}

export async function publishedView(env: Env, society: SocietyRow, email: string) {
  return { society: society.name, email, list: await voterList(env, society), polls: (await publishedPolls(env, society)).map((p) => ({ id: p.id, title: p.title })) };
}

// ------------------------------------------------------------------------------------------------------------------ the PDFs
export const downloadedBy = (email: string) => `This PDF has been downloaded by using the following email ID: ${email}`;
const countWords = (name: string, c: Count) => `${name}: ${c.flats} units${c.weight ? `, weight ${c.weight}` : ""}`;

function listPdf(society: SocietyRow, list: ListRecord, email: string): Uint8Array {
  const doc = new Doc(`${society.name} | ${list.label}`, "", downloadedBy(email));
  doc.text("Voter list", { size: 16, font: "F2", gap: 4 });
  doc.text(`${society.name}  |  ${list.label}`, { size: 10 });
  doc.text(`Units ${list.flats}  |  total weight ${list.totalWeight}`, { size: 9 });
  const W = [50, 36, 110, 112, 80, 111];
  doc.row(["Unit", "Weight", "Name of verified voter", "Verified by", "Verified on", "Email ID"], W, { font: "F2", size: 8 }); doc.line();
  for (const r of list.rows) doc.row([r.unit, r.weight, r.name, r.verifiedBy, r.verifiedAt, r.email], W, { size: 8 });
  return doc.bytes();
}

function attendancePdf(society: SocietyRow, a: AttendanceRecord, email: string): Uint8Array {
  const doc = new Doc(`${society.name} | ${a.title}`, "", downloadedBy(email));
  doc.text(a.whoVoted ? "Attendance and voting record" : "Attendance", { size: 16, font: "F2", gap: 4 });
  doc.text(`${society.name}  |  ${a.title}`, { size: 10 });
  doc.text(`Published ${a.publishedAt}${a.frozenAt ? `. Frozen when voting opened, ${a.frozenAt}` : ""}`, { size: 9 });
  doc.text([countWords("On the list", a.onList), countWords("attended", a.attended), ...(a.voted ? [countWords("voted", a.voted)] : [])].join("  |  "), { size: 9 });
  if (a.why) doc.text(a.why, { size: 9 });
  const W = a.whoVoted ? [34, 28, 28, 66, 82, 52, 66, 66, 28, 49] : [44, 32, 32, 80, 104, 62, 88, 57];
  doc.row(["Unit", "Weight", "Present", "Attendee", "Email ID", "Marked on", "Verified by", "Note", ...(a.whoVoted ? ["Voted", "Voted on"] : [])], W, { font: "F2", size: 7 }); doc.line();
  for (const r of a.rows) doc.row([r.unit, r.weight, r.present, r.name, r.email, r.markedAt, r.verifiedBy, r.note, ...(a.whoVoted ? [r.voted, r.votedAt] : [])], W, { size: 7 });
  return doc.bytes();
}

/** The result holds no voter: the points and their votes, the posts and the candidates' votes, and the totals. */
function resultPdf(society: SocietyRow, a: AttendanceRecord, result: NonNullable<Awaited<ReturnType<typeof resultOf>>>, email: string): Uint8Array {
  const doc = new Doc(`${society.name} | ${a.title}`, "", downloadedBy(email));
  doc.text("Result", { size: 16, font: "F2", gap: 4 });
  doc.text(`${society.name}  |  ${a.title}`, { size: 10 });
  for (const [name, c] of [["On the list", a.onList], ["Attended", a.attended], ["Voted", a.voted]] as const) if (c) doc.text(countWords(name, c), { size: 9 });
  if (a.why) doc.text(a.why, { size: 9 });
  doc.text(result.note, { size: 9 });
  for (const q of result.questions) {
    doc.h(q.title, 11); doc.text(q.outcome, { size: 10 });
    for (const f of q.figures) doc.text(`${f.label}: ${f.votes === undefined ? "" : `${f.votes} votes, `}${f.percent}%`, { size: 10, indent: 18 });
  }
  return doc.bytes();
}

/** One download: built for the email ID of the link, limited in number, and logged. */
export async function download(env: Env, now: number, society: SocietyRow, email: string, what: "list" | "attendance" | "result", pollId: unknown, ip: string): Promise<{ bytes: Uint8Array; filename: string }> {
  await rateLimit(env, `pubpdf:${society.id}:${email}`, 40, 3_600_000, now);
  let bytes: Uint8Array, detail: string, ref: string;
  if (what === "list") {
    const list = await voterList(env, society);
    if (!list) throw new HttpError(404, "The list has not been published yet.", "not_published");
    bytes = listPdf(society, list, email); detail = list.label; ref = list.pubId;
  } else {
    const { poll: p, publishedAt } = await publishedPoll(env, society, pollId);
    const a = await attendanceRecord(env, society, p, publishedAt, now);
    if (what === "attendance") bytes = attendancePdf(society, a, email);
    else {
      const result = await resultOf(env, society, p, now);
      if (!result) throw new HttpError(404, "The result is published after voting ends.", "not_published");
      bytes = resultPdf(society, a, result, email);
    }
    detail = p.title; ref = p.id;
  }
  await commit(env, society.id, [], "published.download", { pid: await pseudonym(env, email), role: "member" }, { what, ref }, now);
  await logActivity(env, { ts: now, societyId: society.id, email, ip, action: `PDF downloaded: ${what} (${detail}) by ${email}` });
  return { bytes, filename: what === "list" ? "voter-list.pdf" : `${what}.pdf` };
}
