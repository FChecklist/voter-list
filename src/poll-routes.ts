// The addresses of secret voting by emailed link. The rules live in polls.ts, poll-vote.ts and poll-links.ts.
//   Organizer and co-organizers:  /api/lists/:sid/polls..., attendance and agenda links, the activity log (staff sign-in)
//   Holder of an emailed link:    /api/ballot/...   (the unique ID in the link is the proof; it travels in the request body, never in the address)
//   Anyone with the list's link:  /api/v/:slug/polls/:pid  (who was allowed to vote, and the result once voting has ended)
import * as links from "./poll-links";
import { unmark } from "./attendance";
import * as polls from "./polls";
import * as vote from "./poll-vote";
import { activityOf } from "./activity";
import { toCsv } from "./csv";
import { HttpError } from "./auth";
import { meetingsOn } from "./meeting-core";
import { electionsOn } from "./elections";
import { msToLocal } from "./lists";
import { tzOf } from "./tz";
import type { Env } from "./db";

/** TH-15: plain names for the activity file. The technical name stays in its own column. The first match wins. */
const PLAIN: Array<[RegExp, string]> = [
  [/records\/import/, "Uploaded a list"], [/records\/approve-uploaded/, "Approved uploaded people"], [/records\/decide/, "Approved or sent back records"], [/records\/remove/, "Removed records"],
  [/\/confirm$/, "A voter sent a record"], [/\/docs/, "A document was added or removed"], [/\/records/, "A record was added or changed"], [/\/team/, "The team was changed"], [/\/start$/, "A sign-in code was asked for"], [/\/verify$/, "Signed in"], [/\/logout$/, "Signed out"],
  [/publish|freeze/, "The list was published"], [/ballot|poll/, "Voting"], [/attendance/, "Attendance"], [/meetings/, "Meetings"], [/mail|email|otp/i, "An email was handled"], [/^(POST|PATCH) \/api\/lists\/[^/]+$/, "List settings were changed"],
];
const tzLabel = (s: SocietyRow) => s.tz_name || "list time";
const plainAction = (action: string) => PLAIN.find(([re]) => re.test(action))?.[1] ?? "Other activity";
import type { SocietyRow, StaffCtx } from "./store";

export interface PollReq { env: Env; now: number; url: URL; params: Record<string, string>; ip: string; actor: { email?: string; societyId?: string }; body: (maxBytes?: number) => Promise<Record<string, unknown>> }
export interface PollMount {
  route(method: string, path: string, h: (r: PollReq & { req: Request }) => Promise<Response>): void;
  json(data: unknown, status?: number, headers?: Record<string, string>): Response;
  file(body: Uint8Array | string, type: string, filename: string, inline?: boolean): Response;
  staff(r: PollReq & { req: Request }): Promise<StaffCtx>;
  /** Staff of any list, also one made only for attendance from an uploaded sheet. */
  anyList(r: PollReq & { req: Request }): Promise<StaffCtx>;
  slug(r: PollReq & { req: Request }): Promise<SocietyRow>;
}
const NOINDEX = { "x-robots-tag": "noindex" };

export function mountPolls(m: PollMount) {
  const { route, json, file } = m;
  // switched off means "not found", before even a sign-in is looked at
  const gated = (on: (env: Env) => boolean) => async (x: PollReq & { req: Request }) => { if (!on(x.env)) throw new HttpError(404, "Not found.", "not_found"); return m.staff(x); };
  const either = (env: Env) => meetingsOn(env) || electionsOn(env);
  const staff = gated(either), meetingStaff = gated(meetingsOn);
  const L = "/api/lists/:sid";
  route("POST", `${L}/polls`, async (r) => { const c = await staff(r); return json(await polls.setPoll(c, await r.body()), 201); });
  route("GET", `${L}/polls`, async (r) => json(await polls.findPoll(await staff(r), r.url.searchParams.get("kind"), r.url.searchParams.get("ref") ?? "")));
  route("GET", `${L}/polls/:pid`, async (r) => json(await polls.showPoll(await staff(r), r.params.pid!)));
  route("POST", `${L}/polls/:pid/code`, async (r) => { const c = await staff(r); await r.body(); return json(await polls.sendOpenCode(c, r.params.pid!)); });
  route("POST", `${L}/polls/:pid/open`, async (r) => { const c = await staff(r); return json(await polls.openPoll(c, r.params.pid!, await r.body())); });
  route("POST", `${L}/polls/:pid/links`, async (r) => { const c = await staff(r); return json(await polls.sendLinks(c, r.params.pid!, await r.body(), r.url.origin)); });
  route("POST", `${L}/attendance/sessions/:aid/unmark`, async (r) => { const c = await staff(r); const b = await r.body(); return json(await unmark(c, r.params.aid!, b.voterId, b.reason)); });
  route("POST", `${L}/polls/:pid/voters`, async (r) => {
    const c = await staff(r); const x = await polls.addVoter(c, r.params.pid!, await r.body());
    return json({ added: true, mailed: await links.mailAdded(c, x.poll, x.unitKey, x.email, r.url.origin), ...(await polls.listHomes(c, x.poll.id)) }, 201);
  });
  route("GET", `${L}/polls/:pid/homes`, async (r) => json(await polls.listHomes(await staff(r), r.params.pid!)));
  route("PUT", `${L}/polls/:pid/homes`, async (r) => { const c = await staff(r); return json(await polls.setHome(c, r.params.pid!, await r.body())); });
  route("POST", `${L}/attendance/sessions/:aid/links`, async (r) => { const c = await staff(r); await r.body(); return json(await links.sendAttendanceLinks(c, r.params.aid!, r.url.origin)); });
  route("POST", `${L}/attendance/sessions/:aid/checkin`, async (r) => { const c = await staff(r); return json(await links.checkInByTeam(c, r.params.aid!, (await r.body()).code)); });
  route("POST", `${L}/meetings/:mid/agenda-links`, async (r) => { const c = await meetingStaff(r); await r.body(); return json(await links.sendAgendaLinks(c, r.params.mid!, r.url.origin)); });
  route("GET", `${L}/activity.csv`, async (r) => {
    const c = await m.anyList(r);
    if (c.role !== "organizer") throw new HttpError(403, "Only the Organizer can do this.", "forbidden");
    const rows = (await activityOf(c.env, c.society.id)).map((a) => [new Date(a.ts).toISOString().slice(0, 19).replace("T", " "), plainAction(a.action), msToLocal(a.ts, tzOf(c.society)).replace("T", " "), a.action, a.email, a.ip, a.status || ""]);
    return file(toCsv([["Date and time (UTC)", "What happened", `Date and time (${tzLabel(c.society)})`, "Transaction", "Email", "IP address", "Status"], ...rows]), "text/csv; charset=utf-8", "activity-log.csv");
  });

  // the holder of a voting link
  const byLink = async (r: PollReq, token: unknown) => { await vote.purgePdfs(r.env, r.now); const c = await vote.linkContext(r.env, token); r.actor.email = c.voter.email; r.actor.societyId = c.society.id; return c; };
  route("POST", "/api/ballot/view", async (r) => { const b = await r.body(); return json(await vote.viewBallot(await byLink(r, b.v), r.now), 200, NOINDEX); });
  route("POST", "/api/ballot/submit", async (r) => { const b = await r.body(); const c = await byLink(r, b.v); return json(await vote.submitBallot(r.env, r.now, c, String(b.v), b, r.url.origin), 201, NOINDEX); });
  route("POST", "/api/ballot/pdf", async (r) => {
    const body = await r.body();
    const x = await vote.openPdf(r.env, r.now, body.p);
    r.actor.societyId = x.societyId;
    try { r.actor.email = (await vote.linkContext(r.env, body.v)).voter.email; } catch { /* the copy opens with its own key; without a current voting link the log line has no email ID */ }
    return file(x.bytes, "application/pdf", "ballot.pdf");
  });
  route("POST", "/api/ballot/attendance", async (r) => {
    const x = await links.checkIn(r.env, (await r.body()).a);
    r.actor.email = x.email; r.actor.societyId = x.societyId;
    const { email: _e, societyId: _s, ...shown } = x;
    return json(shown, 200, NOINDEX);
  });
  route("POST", "/api/ballot/agenda", async (r) => {
    const x = await links.agendaByLink(r.env, (await r.body()).g);
    r.actor.email = x.email; r.actor.societyId = x.societyId;
    const { email: _e, societyId: _s, ...shown } = x;
    return json(shown, 200, NOINDEX);
  });

  route("GET", "/api/v/:slug/polls/:pid", async (r) => json(await polls.publicPoll(r.env, await m.slug(r), r.params.pid!, r.now), 200, NOINDEX));
}
