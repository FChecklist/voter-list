// TOWNHALL secret voting by emailed link (CHG-TOWNHALL-20261229-SECRETVOTING, 29 Dec 2026). The voter's side.
//   * The link mailed to a voter carries a unique ID for that voter and that vote. It is all that is needed: no password.
//   * One review, then one final submit that cannot be changed. The register keeps WHICH FLAT voted; the box keeps WHAT was chosen, sealed; no column links the two.
//   * After the submit: an email without the choices, and a link to a PDF of the ballot that works for 24 hours. The PDF is sealed with a key that is only in that link.
import { HttpError, rateLimit, sendMail } from "./auth";
import { commit, guardExists, pseudonym, pubUnit } from "./audit";
import { aesDecrypt, aesEncrypt, b64url, deriveKey32, fromB64url, randomHex, sha256Hex } from "./vendor/crypto";
import { Doc } from "./vendor/pdfdoc";
import { NOTA, YNA, linkHash, pollOn, sealKey, sourceStands, type PollRow, type Question } from "./polls";
import { msToLocal } from "./lists";
import { cancelCountSql, proxyStopped } from "./member-types";
import { tzOf } from "./tz";
import type { D1Stmt, Env } from "./db";
import type { SocietyRow } from "./store";

const PDF_LIFE_MS = 24 * 3_600_000, PAD = 8192, PAD_ANSWER = 1024;
export const VOTE_MSG = {
  badLink: "This link is not valid. Please use the newest link sent to you.",
  proxyStopped: "This proxy was canceled or has run out, so this link no longer works.",
  notStarted: "Voting has not started yet.",
  ended: "Voting has ended.",
  cancelled: "This vote was canceled: the meeting or election was canceled or its notice changed.",
  voted: "A vote for this home has already been submitted. It cannot be changed.",
  confirm: "Please review the choices and confirm the final submit.",
  incomplete: "Please choose yes, no or abstain for every point.",
  badChoice: "One of the choices is not allowed. Please reload the page and choose again.",
  tooMany: "More names are chosen than are allowed for one of the posts.",
  pdfGone: "This ballot copy is no longer available. It is kept for 24 hours only.",
} as const;

/** Ballot copies past their 24 hours are deleted for good. Run on every ballot request and with the daily housekeeping. */
export async function purgePdfs(env: Env, now: number): Promise<void> {
  try { await env.DB.prepare("DELETE FROM pl_pdfs WHERE expires_at <= ?").bind(now).run(); }
  catch (e) { if (!/no such table/i.test(String((e as Error)?.message ?? e))) console.error("ballot copy purge failed"); }
}

interface VoterLine { flat_key: string; unit: string; email: string; weight_milli: number }
export interface LinkCtx { poll: PollRow; society: SocietyRow; voter: VoterLine; voted: boolean; cancels?: { sql: string; n: number } }

/** An unused link stops working when the proxy behind it is canceled or runs out. A vote already cast stays. */
async function unusedLink(env: Env, now: number, c: LinkCtx): Promise<LinkCtx> {
  if (c.voted) return c;
  const sql = await cancelCountSql(env);
  const n = sql ? (await env.DB.prepare(`SELECT ${sql} AS n`).bind(c.society.id).first<{ n: number }>())!.n : 0; // counted before the check, so a later cancel shows
  if (await proxyStopped(env, c.society, c.poll.ref_id, c.voter.flat_key, c.voter.email, now)) throw new HttpError(409, VOTE_MSG.proxyStopped, "proxy_stopped");
  return sql ? { ...c, cancels: { sql, n } } : c;
}

/** The voter and vote a link stands for. A wrong, old or switched-off link is the same answer. */
export async function linkContext(env: Env, token: unknown, now?: number): Promise<LinkCtx> {
  const bad = new HttpError(404, VOTE_MSG.badLink, "bad_link");
  const t = String(token ?? "");
  if (!/^[0-9a-f]{32}$/.test(t)) throw bad;
  const row = await env.DB.prepare("SELECT poll_id, flat_key, unit, email, weight_milli FROM pl_voters WHERE link_hash = ?").bind(await linkHash(t)).first<VoterLine & { poll_id: string }>();
  if (!row) throw bad;
  const poll = await env.DB.prepare("SELECT * FROM pl_polls WHERE id = ?").bind(row.poll_id).first<PollRow>();
  if (!poll || poll.state !== "open" || !pollOn(env, poll.kind)) throw bad;
  const society = await env.DB.prepare("SELECT * FROM societies WHERE id = ?").bind(poll.society_id).first<SocietyRow>();
  if (!society || society.erased_at) throw bad;
  if (!(await sourceStands(env, poll))) throw new HttpError(409, VOTE_MSG.cancelled, "cancelled");
  const voted = !!(await env.DB.prepare("SELECT 1 AS x FROM pl_voted WHERE poll_id = ? AND flat_key = ?").bind(poll.id, row.flat_key).first());
  const found = { poll, society, voter: row, voted };
  return now === undefined ? found : unusedLink(env, now, found);
}
const assertWindow = (p: PollRow, now: number) => {
  if (now < p.opens_at) throw new HttpError(409, VOTE_MSG.notStarted, "too_early");
  if (now >= p.closes_at) throw new HttpError(409, VOTE_MSG.ended, "too_late");
};

/** The ballot, for the voter's own screen. Candidates are shown in a new order each time. */
export async function viewBallot(c: LinkCtx, now: number) {
  const { poll, society, voter } = c, tz = tzOf(society);
  const head = { society: society.name, title: poll.title, kind: poll.kind, unit: voter.unit, opensAt: msToLocal(poll.opens_at, tz), closesAt: msToLocal(poll.closes_at, tz) };
  if (c.voted) return { ...head, voted: true, questions: [] as Question[] };
  assertWindow(poll, now);
  const questions = (JSON.parse(poll.questions_json!) as Question[]).map((q) => (q.type === "choose" ? { ...q, options: shuffle(q.options) } : q));
  return { ...head, voted: false, questions };
}
function shuffle<T>(xs: T[]): T[] {
  const a = [...xs]; const r = globalThis.crypto.getRandomValues(new Uint32Array(a.length));
  for (let i = a.length - 1; i > 0; i--) { const j = r[i]! % (i + 1); [a[i], a[j]] = [a[j]!, a[i]!]; }
  return a;
}

/** Every answer checked against what is asked; nothing is guessed or dropped. */
function readAnswers(questions: Question[], raw: unknown): Array<{ q: Question; chosen: string[]; words: string }> {
  const a = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  const bad = () => new HttpError(400, VOTE_MSG.badChoice, "bad_choice");
  if (!a) throw bad();
  const asked = questions.filter((q) => q.type !== "unopposed");
  for (const k of Object.keys(a)) if (!asked.some((q) => q.id === k)) throw bad();
  return asked.map((q) => {
    const v = a[q.id];
    if (q.type === "yna") {
      if (v === undefined || v === null || v === "") throw new HttpError(400, VOTE_MSG.incomplete, "incomplete");
      if (typeof v !== "string" || !(YNA as readonly string[]).includes(v)) throw bad();
      return { q, chosen: [v], words: v === "yes" ? "Yes" : v === "no" ? "No" : "Abstain" };
    }
    if (q.type !== "choose") throw bad();
    if (v !== undefined && !Array.isArray(v)) throw bad();
    const ids = (v ?? []) as unknown[];
    if (ids.some((x) => typeof x !== "string") || new Set(ids).size !== ids.length) throw bad();
    const chosen = ids as string[];
    if (chosen.includes(NOTA)) { if (!q.nota || chosen.length > 1) throw bad(); return { q, chosen, words: "None of the above" }; }
    const names = chosen.map((x) => q.options.find((o) => o.id === x)?.name);
    if (names.some((n) => n === undefined)) throw bad();
    if (chosen.length > q.max) throw new HttpError(400, VOTE_MSG.tooMany, "too_many");
    return { q, chosen: [...chosen].sort(), words: names.length ? [...names].sort().join(", ") : "Left blank" };
  });
}

/** The printable ballot. It carries no name, home or email address: a printed paper must not show who voted how. */
function ballotPdf(society: SocietyRow, p: PollRow, answers: ReturnType<typeof readAnswers>): Uint8Array {
  const ref = randomHex(8).toUpperCase(); // printed only; not stored anywhere
  const doc = new Doc(`${p.title} | ballot ${ref}`);
  doc.text("Secret ballot", { size: 16, font: "F2", gap: 4 });
  doc.text(`${society.name}  |  ${p.title}`, { size: 11 });
  doc.text("This paper is a copy to keep. The vote that was counted is the one submitted on screen.", { size: 9 });
  doc.line();
  answers.forEach((x, i) => { doc.text(`${i + 1}. ${x.q.title}`, { size: 11, font: "F2" }); doc.text(x.words, { size: 11, indent: 18, gap: 8 }); });
  doc.text(`Ballot reference ${ref}`, { size: 8 });
  return doc.bytes();
}

const pdfKey = (env: Env, secret: string) => deriveKey32(env.PEPPER, `poll-pdf/${secret}`);
const pdfId = (secret: string) => sha256Hex(`voter-list/ballot-pdf/v1|${secret}`);

/** The final submit. It is taken once for a flat, inside the voting time, and can never be changed. */
export async function submitBallot(env: Env, now: number, c: LinkCtx, token: string, input: { answers?: unknown; confirm?: unknown }, origin: string) {
  const { poll, society, voter } = c;
  if (c.voted) throw new HttpError(409, VOTE_MSG.voted, "already_voted");
  assertWindow(poll, now);
  if (input.confirm !== "FINAL") throw new HttpError(400, VOTE_MSG.confirm, "confirm");
  await rateLimit(env, `poll-submit:${poll.id}:${voter.flat_key}`, 30, 3_600_000, now);
  const answers = readAnswers(JSON.parse(poll.questions_json!) as Question[], input.answers);
  const key = await sealKey(env, poll), db = env.DB;
  const ballots = await Promise.all(answers.map(async (x) => {
    const id = randomHex(16);
    return { id, q: x.q.id, sealed: await aesEncrypt(key, JSON.stringify(x.chosen).padEnd(PAD_ANSWER, " "), `${poll.id}|${x.q.id}|${id}`) };
  }));
  const secret = randomHex(16);
  const plain = JSON.stringify({ pdf: b64url(ballotPdf(society, poll, answers)) });
  const sealedPdf = await aesEncrypt(await pdfKey(env, secret), plain.padEnd(Math.ceil(plain.length / PAD) * PAD, " "), "ballot-pdf");
  const stmts: D1Stmt[] = [
    guardExists(env, VOTE_MSG.ended, "SELECT 1 FROM pl_polls WHERE id = ? AND state = 'open' AND opens_at <= ? AND closes_at > ? AND results_json IS NULL", poll.id, now, now),
    guardExists(env, VOTE_MSG.badLink, "SELECT 1 FROM pl_voters WHERE poll_id = ? AND flat_key = ? AND link_hash = ?", poll.id, voter.flat_key, await linkHash(token)),
    // a proxy canceled at the same moment: the submit is refused and the link is checked again on the next try
    ...(c.cancels ? [guardExists(env, "Something changed at the same moment. Please try again.", `SELECT 1 WHERE ${c.cancels.sql} = ?2`, society.id, c.cancels.n)] : []),
    db.prepare("INSERT INTO pl_voted (poll_id, flat_key) VALUES (?, ?)").bind(poll.id, voter.flat_key),
    ...ballots.map((b) => db.prepare("INSERT INTO pl_ballots (id, poll_id, question_id, weight_milli, sealed) VALUES (?, ?, ?, ?, ?)").bind(b.id, poll.id, b.q, voter.weight_milli, b.sealed)),
    db.prepare("INSERT INTO pl_pdfs (id, society_id, sealed, expires_at) VALUES (?, ?, ?, ?)").bind(await pdfId(secret), society.id, sealedPdf, now + PDF_LIFE_MS),
  ];
  try { await commit(env, society.id, stmts, "poll.vote_submitted", { pid: await pseudonym(env, voter.email), role: "voter" }, { poll: poll.id, unit: pubUnit(voter.unit) /* for the record of who voted and when; never a choice */ }, now); }
  catch (e) { if (/UNIQUE constraint failed: pl_voted/i.test(String((e as Error)?.message ?? e))) throw new HttpError(409, VOTE_MSG.voted, "already_voted"); throw e; }
  const link = `${origin}/ballot/#p=${secret}${token}`; // the second half says who is downloading, for the log; it is not kept with the copy
  let mailed = true;
  try {
    await sendMail(env, voter.email, `Vote received: ${poll.title}`,
      `${society.name}\n${poll.title}\nHome: ${voter.unit}\n\nThe vote was received. It is secret and cannot be changed. This email does not show the choices.\n\nWho was allowed to vote, and the result after voting ends:\n${origin}/results/#list=${society.verify_slug}&vote=${poll.id}\n\nA copy of the ballot as a PDF, to print, is here for 24 hours:\n${link}\n\nAfter 24 hours it is deleted for good.\n\nTownhall Records`, "ballot-done", now, society.id);
  } catch { mailed = false; } // the vote is in; the page still shows the link
  return { voted: true, mailed, pdfKey: secret, note: "The vote was received. It is final." };
}

/** The ballot copy behind a confirmation link, for 24 hours. */
export async function openPdf(env: Env, now: number, rawSecret: unknown): Promise<{ bytes: Uint8Array; societyId: string }> {
  const gone = new HttpError(404, VOTE_MSG.pdfGone, "gone");
  const secret = String(rawSecret ?? "");
  if (!/^[0-9a-f]{32}$/.test(secret)) throw gone;
  await purgePdfs(env, now);
  const row = await env.DB.prepare("SELECT society_id, sealed FROM pl_pdfs WHERE id = ? AND expires_at > ?").bind(await pdfId(secret), now).first<{ society_id: string; sealed: string }>();
  if (!row) throw gone;
  const j = JSON.parse((await aesDecrypt(await pdfKey(env, secret), row.sealed, "ballot-pdf")).trim()) as { pdf: string };
  return { bytes: fromB64url(j.pdf), societyId: row.society_id };
}
