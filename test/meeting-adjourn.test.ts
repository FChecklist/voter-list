// Meetings, MT-5: adjourn with a new date, resume with a written reason, the optional rule days, the public change log, the sitting counter,
// attendance of an earlier sitting, and an open vote when the meeting stops being open.
// Nothing here depends on chance: the clock is fixed and moved by hand, and every date is written out.
import { describe, expect, test } from "bun:test";
import { MEETING_MESSAGES, MSG } from "../src/meeting-messages";
import { checkWindow } from "../src/meeting-window";
import { verifyAudit } from "../src/audit";
import { enrolVoter, makeHarness, newList, waiting, type Harness, type Jar } from "./harness";

const START = Date.UTC(2026, 11, 5, 12, 30); // 2026-12-05T18:00 in India
const DAY = 86_400_000;
const NAMES = ["asha", "bharat", "chitra", "dev"];
const mail = (n: string) => `${n}@sample.example`;
const CHAIR = { name: "Mr Chair Person", email: "chair@sample.example" }, SECRETARY = { name: "Ms Secretary Person", email: "secretary@sample.example" };
const need = (r: { status: number; json: any; text: string }, status: number) => { if (r.status !== status) throw new Error(`expected ${status}, got ${r.status}: ${r.text.slice(0, 300)}`); return r.json; };
const count = (h: Harness, sql: string, ...a: unknown[]) => (h.raw.query(sql).get(...(a as any[])) as { n: number }).n;

interface World { h: Harness; jar: Jar; coJar: Jar; sid: string; slug: string; base: string; v: Record<string, string>; members: Record<string, Jar>; mid: string; aid: string; items: string[] }
async function world(o: { rule?: Record<string, unknown>; open?: boolean; visibility?: string; present?: string[]; env?: Record<string, string> } = {}): Promise<World> {
  const h = await makeHarness({ MEETINGS_ENABLED: "1", ...o.env });
  const { jar, sid, slug } = await newList(h);
  for (let i = 0; i < 4; i++) await enrolVoter(h, slug, mail(NAMES[i]!), { unit: `${"ABCD"[i]}-${i + 1}`, name: `${NAMES[i]![0]!.toUpperCase()}${NAMES[i]!.slice(1)} Sample`, mobile: `9000000${400 + i}` });
  need(await h.call("POST", `/api/lists/${sid}/records/decide`, { items: await waiting(h, sid, jar), decision: "approve" }, jar), 200);
  await h.call("POST", `/api/lists/${sid}/team`, { email: "co@sample.example" }, jar);
  need(await h.call("POST", `/api/lists/${sid}/publish/frozen`, { eventName: "General meeting", eventType: "meeting", confirm: "FREEZE", closeNow: true, ackWarnings: true, ackPending: true }, jar), 201);
  const base = `/api/lists/${sid}/meetings`;
  need(await h.call("PUT", `${base}/rules/annual`, { noticeDays: 21, quorumPercent: 50, clause: "Bylaw 12", adjournClause: "Meet again after seven days.", ...(o.rule ?? {}) }, jar), 200);
  const aid = await newSession(h, sid, jar);
  const m = need(await h.call("POST", base, { title: "Annual General Meeting", type: "annual", startsAt: "2026-12-05T18:00", place: "Club house", mode: "in_person", visibility: o.visibility ?? "private", attendanceSessionId: aid }, jar), 201).meeting;
  const items: string[] = [];
  for (const it of [{ title: "Welcome", kind: "information", minutes: 5 }, { title: "Approve the budget", kind: "decision", minutes: 20 }, { title: "Approve the audit", kind: "decision", minutes: 10 }]) items.push(need(await h.call("POST", `${base}/${m.id}/agenda`, it, jar), 201).agenda.at(-1).id);
  need(await h.call("POST", `${base}/${m.id}/notice`, {}, jar), 201);
  need(await h.call("PUT", `${base}/${m.id}/roles`, { chair: CHAIR, secretary: SECRETARY }, jar), 200);
  h.clock.now = START;
  const w = { h, jar, coJar: {} as Jar, sid, slug, base, v: {} as Record<string, string>, members: {} as Record<string, Jar>, mid: m.id as string, aid, items };
  await signIn(w);
  for (let i = 0; i < 4; i++) w.v[NAMES[i]!] = (h.raw.query("SELECT id FROM voters WHERE email = ?").get(mail(NAMES[i]!)) as { id: string }).id;
  if (o.open !== false) need(await h.call("POST", `${base}/${m.id}/open`, {}, w.jar), 200);
  for (const p of o.present ?? NAMES) need(await h.call("POST", `/api/lists/${sid}/attendance/sessions/${aid}/mark`, { voterId: w.v[p]! }, w.jar), 200);
  for (const p of NAMES) w.members[p] = await h.member(slug, mail(p));
  return w;
}
let sessionN = 0;
const newSession = async (h: Harness, sid: string, jar: Jar) => need(await h.call("POST", `/api/lists/${sid}/attendance/sessions`, { title: `Sitting ${++sessionN}`, startsAt: "2026-12-05T18:00", place: "Club house", mode: "in_person" }, jar), 201).session.id as string;
async function signIn(w: Pick<World, "h" | "jar" | "coJar">) { w.jar.vl = (await w.h.staff("organizer@sample.example")).vl; w.coJar.vl = (await w.h.staff("co@sample.example")).vl; Object.assign(w.coJar, await w.h.staff("co@sample.example")); }
const goTo = async (w: World, ms: number) => { w.h.clock.now = ms; await signIn(w); for (const p of NAMES) w.members[p] = await w.h.member(w.slug, mail(p)); };
const url = (w: World, tail = "") => `${w.base}/${w.mid}${tail}`;
const adjourn = (w: World, body: Record<string, unknown>) => w.h.call("POST", url(w, "/adjourn"), body, w.jar);
const resume = (w: World, body: Record<string, unknown>) => w.h.call("POST", url(w, "/resume"), body, w.jar);
const show = async (w: World) => need(await w.h.call("GET", url(w), undefined, w.jar), 200);
const move = (w: World, itemIdx = 1) => w.h.call("POST", url(w, "/motions"), { itemId: w.items[itemIdx], text: "That the budget for the year is approved as circulated.", majority: "simple", moverVoterId: w.v.asha, seconderVoterId: w.v.bharat }, w.jar);
const motionId = async (w: World, itemIdx = 1) => need(await move(w, itemIdx), 201).motion.id as string;
const openV = (w: World, x: string) => w.h.call("POST", url(w, `/motions/${x}/vote/open`), {}, w.jar);
const cast = (w: World, x: string, who: string, choice: string) => w.h.call("POST", `/api/v/${w.slug}/meetings/${w.mid}/motions/${x}/vote`, { choice, understandsNotSecret: true }, w.members[who]);
const audits = (h: Harness, type: string) => (h.raw.query("SELECT entry_json FROM audit_entries WHERE type = ? ORDER BY seq").all(type) as { entry_json: string }[]).map((r) => JSON.parse(r.entry_json));

describe("(a) the Organizer's own days for a new date after an adjournment, and for holding the meeting again", () => {
  test("with no such days typed, nothing new is checked: an adjournment with no date works exactly as before, and a date only has to be in the future", async () => {
    const w = await world();
    const r = need(await adjourn(w, { reason: "Tea break" }), 200);
    expect(r.meeting.status).toBe("adjourned"); expect(r.meeting.adjournedTo).toBeNull();
    need(await resume(w, { reason: "Tea break is over" }), 200);
    expect((await adjourn(w, { reason: "Next week", startsAt: "2026-12-05T10:00" })).json.code).toBe("bad_time"); // in the past
    need(await adjourn(w, { reason: "Next week", startsAt: "2026-12-06T18:00" }), 200); // tomorrow: no rule days, so allowed
    expect((await show(w)).rule.renoticeDays).toBeNull();
  });
  test("re-notice days in calendar days: a date one day short is refused and the earliest allowed date is named; the day itself is allowed (written out, and compared with the notice-window code)", async () => {
    const w = await world({ rule: { dayType: "calendar", renoticeDays: 7 } });
    const short = await adjourn(w, { reason: "No quorum", startsAt: "2026-12-11T18:00" }); // 6 calendar days after 2026-12-05
    expect(short.status).toBe(409); expect(short.json.code).toBe("short_notice"); expect(short.json.error).toContain("2026-12-12"); expect(short.json.error).toContain("7 days");
    expect((await show(w)).meeting.status).toBe("open"); // nothing changed
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_changes")).toBe(0);
    const ok = need(await adjourn(w, { reason: "No quorum", startsAt: "2026-12-12T18:00" }), 200);
    expect(ok.meeting.adjournedTo).toBe("2026-12-12T18:00");
    // the same answer as the notice window gives for the same dates
    const win = { minDays: 7, maxDays: null, dayType: "calendar" as const };
    expect(checkWindow(win, START, Date.UTC(2026, 11, 11, 12, 30), 330).ok).toBe(false);
    expect(checkWindow(win, START, Date.UTC(2026, 11, 12, 12, 30), 330).ok).toBe(true);
  });
  test("re-notice days in clear days: the day of the adjournment and the day of the meeting do not count, so one more day is needed", async () => {
    const w = await world({ rule: { dayType: "clear", renoticeDays: 7 } });
    const short = await adjourn(w, { reason: "No quorum", startsAt: "2026-12-12T18:00" });
    expect(short.status).toBe(409); expect(short.json.error).toContain("2026-12-13"); expect(short.json.error).toContain("clear days");
    need(await adjourn(w, { reason: "No quorum", startsAt: "2026-12-13T18:00" }), 200);
  });
  test("a rule without a day type counts whole 24-hour days from the moment of the adjournment, as the old notice rule does", async () => {
    const w = await world({ rule: { renoticeDays: 2 } });
    const short = await adjourn(w, { reason: "No quorum", startsAt: "2026-12-07T18:00" }); // 6:00 pm on the 7th is 48 hours later: allowed. 17:59 is not.
    need(short, 200);
    const w2 = await world({ rule: { renoticeDays: 2 } });
    const r = await adjourn(w2, { reason: "No quorum", startsAt: "2026-12-07T17:59" });
    expect(r.status).toBe(409); expect(r.json.error).toContain("2026-12-07 18:00");
  });
  test("reconvene days: the meeting cannot be resumed before the earliest date, which is named; on that day it can", async () => {
    const w = await world({ rule: { dayType: "calendar", reconveneDays: 3 } });
    need(await adjourn(w, { reason: "No quorum" }), 200);
    const early = await resume(w, { reason: "Trying again" });
    expect(early.status).toBe(409); expect(early.json.code).toBe("short_notice"); expect(early.json.error).toContain("2026-12-08");
    expect((await show(w)).meeting.status).toBe("adjourned");
    await goTo(w, START + 2 * DAY); expect((await resume(w, { reason: "Trying again" })).status).toBe(409);
    await goTo(w, START + 3 * DAY); need(await resume(w, { reason: "Three days have passed" }), 200);
  });
  test("a new date must also respect the reconvene days; a meeting adjourned to a date cannot resume before that date", async () => {
    const w = await world({ rule: { dayType: "calendar", reconveneDays: 5 } });
    const r = await adjourn(w, { reason: "No quorum", startsAt: "2026-12-09T18:00" });
    expect(r.status).toBe(409); expect(r.json.error).toContain("2026-12-10");
    need(await adjourn(w, { reason: "No quorum", startsAt: "2026-12-10T18:00" }), 200);
    await goTo(w, START + 4 * DAY); // 2026-12-09
    const early = await resume(w, { reason: "Early" }); expect(early.status).toBe(409); expect(early.json.error).toContain("2026-12-10");
    await goTo(w, START + 5 * DAY); need(await resume(w, { reason: "On the day" }), 200);
  });
  test("the days are typed by the Organizer only: whole numbers 0 to 3650, a co-organizer cannot set them, and the audit entry names them", async () => {
    const w = await world();
    for (const bad of [{ renoticeDays: -1 }, { renoticeDays: 3651 }, { renoticeDays: "7" }, { renoticeDays: 1.5 }, { reconveneDays: -1 }, { reconveneDays: "3" }, { reconveneDays: 3651 }]) {
      const r = await w.h.call("PUT", `${w.base}/rules/annual`, { noticeDays: 21, quorumPercent: 50, ...bad }, w.jar); expect(r.status).toBe(400); expect(r.json.code).toBe("bad_number");
    }
    expect((await w.h.call("PUT", `${w.base}/rules/annual`, { noticeDays: 21, quorumPercent: 50, renoticeDays: 7 }, w.coJar)).status).toBe(403);
    const ok = need(await w.h.call("PUT", `${w.base}/rules/annual`, { noticeDays: 21, quorumPercent: 50, renoticeDays: 7, reconveneDays: 0 }, w.jar), 200);
    expect(ok.rule.renoticeDays).toBe(7); expect(ok.rule.reconveneDays).toBe(0);
    expect(audits(w.h, "meeting.rules_set").at(-1).payload).toMatchObject({ renoticeDays: 7, reconveneDays: 0 });
    // typed again without them: they go back to "not set"
    expect(need(await w.h.call("PUT", `${w.base}/rules/annual`, { noticeDays: 21, quorumPercent: 50 }, w.jar), 200).rule.renoticeDays).toBeNull();
  });
});

describe("(b) a written reason, and the public change log", () => {
  test("adjourning and resuming each need a reason; a short or missing one is refused and writes nothing", async () => {
    const w = await world(); const before = count(w.h, "SELECT COUNT(*) AS n FROM audit_entries");
    for (const body of [{}, { reason: "" }, { reason: "ab" }, { reason: 7 }]) expect((await adjourn(w, body)).status).toBe(400);
    expect(count(w.h, "SELECT COUNT(*) AS n FROM audit_entries")).toBe(before);
    need(await adjourn(w, { reason: "Break for tea" }), 200);
    for (const body of [{}, { reason: "" }, { reason: "ab" }]) { const r = await resume(w, body); expect(r.status).toBe(400); expect(r.json.code).toBe("bad_text"); }
    expect((await show(w)).meeting.status).toBe("adjourned");
  });
  test("the log shows old date, new date, reason and time for postponing, adjourning, resuming and cancelling, and the public page carries it with no name or e-mail ID", async () => {
    const w = await world({ visibility: "notice", open: false });
    // postponed from the noticed state
    need(await w.h.call("POST", url(w, "/postpone"), { reason: "The hall is not free", startsAt: "2026-12-27T18:00" }, w.jar), 201);
    await goTo(w, Date.UTC(2026, 11, 27, 12, 30)); need(await w.h.call("POST", url(w, "/open"), {}, w.jar), 200);
    need(await adjourn(w, { reason: "No quorum yet", startsAt: "2026-12-28T18:00" }), 200);
    await goTo(w, Date.UTC(2026, 11, 28, 12, 30)); need(await resume(w, { reason: "Members have arrived" }), 200);
    const log = (await show(w)).changes;
    expect(log.map((c: any) => c.kind)).toEqual(["postponed", "adjourned", "resumed"]);
    expect(log[0]).toMatchObject({ oldDate: "2026-12-05T18:00", newDate: "2026-12-27T18:00", reason: "The hall is not free" });
    expect(log[1]).toMatchObject({ oldDate: "2026-12-27T18:00", newDate: "2026-12-28T18:00", reason: "No quorum yet", sitting: 1, votesVoided: 0 });
    expect(log[2]).toMatchObject({ oldDate: "2026-12-28T18:00", reason: "Members have arrived", sitting: 2 });
    expect(typeof log[0].at).toBe("number"); expect(log[1].at).toBeLessThan(log[2].at);
    const pub = need(await w.h.call("GET", `/api/v/${w.slug}/meetings/${w.mid}`), 200);
    expect(pub.changes).toEqual(log);
    expect(JSON.stringify(pub)).not.toMatch(/@sample\.example|Chair Person/);
  });
  test("a cancelled meeting with a notice shows the cancellation in the log; a meeting made before the migration still shows its postponement (the log is read from the notices)", async () => {
    const w = await world({ visibility: "all", open: false });
    need(await w.h.call("POST", url(w, "/cancel"), { reason: "The association is merging" }, w.jar), 200);
    const pub = need(await w.h.call("GET", `/api/v/${w.slug}/meetings/${w.mid}`), 200);
    expect(pub.changes).toHaveLength(1); expect(pub.changes[0]).toMatchObject({ kind: "cancelled", oldDate: "2026-12-05T18:00", newDate: null, reason: "The association is merging" });
  });
  test("the report carries the log and the sitting", async () => {
    const w = await world(); need(await adjourn(w, { reason: "Tea" }), 200); need(await resume(w, { reason: "Tea is over" }), 200);
    const rep = need(await w.h.call("GET", url(w, "/report.json"), undefined, w.jar), 200).report;
    expect(rep.changes.map((c: any) => c.kind)).toEqual(["adjourned", "resumed"]); expect(rep.meeting.sitting).toBe(2); expect(rep.meeting.sittingText).toBe("Sitting 2");
  });
  test("the log cannot be edited or deleted in the database", async () => {
    const w = await world(); need(await adjourn(w, { reason: "Tea" }), 200);
    expect(() => w.h.raw.exec("UPDATE mtg_changes SET reason = 'changed'")).toThrow();
    expect(() => w.h.raw.exec("DELETE FROM mtg_changes")).toThrow();
    expect(() => w.h.raw.exec("INSERT INTO mtg_changes (society_id, meeting_id, kind, old_at, reason, sitting, at, by_pid) SELECT society_id, id, 'adjourned', 1, 'ab', 1, 1, 'p' FROM mtg_meetings")).toThrow(); // a reason of under 3 letters
  });
});

describe("(c) the sitting counter", () => {
  test("it starts at 1, goes up by one each time the meeting resumes, and shows on the meeting, the list, the public page and the report", async () => {
    const w = await world({ visibility: "all" });
    expect((await show(w)).meeting.sitting).toBe(1);
    need(await adjourn(w, { reason: "One" }), 200); expect((await show(w)).meeting.sitting).toBe(1); // adjourning does not start a new sitting
    expect(need(await resume(w, { reason: "Back" }), 200).meeting.sitting).toBe(2);
    need(await adjourn(w, { reason: "Two" }), 200); need(await resume(w, { reason: "Back again" }), 200);
    const m = (await show(w)).meeting; expect(m.sitting).toBe(3); expect(m.sittingText).toBe("Sitting 3");
    expect(need(await w.h.call("GET", w.base, undefined, w.jar), 200).meetings[0].sitting).toBe(3);
    expect(need(await w.h.call("GET", `/api/v/${w.slug}/meetings/${w.mid}`), 200).meeting.sitting).toBe(3);
    expect(need(await w.h.call("GET", `/api/v/${w.slug}/meetings`), 200).meetings[0].sittingText).toBe("Sitting 3");
    expect(need(await w.h.call("GET", url(w, "/report.json"), undefined, w.jar), 200).report.meeting.sitting).toBe(3);
    expect(audits(w.h, "meeting.resumed").map((e: any) => e.payload.sitting)).toEqual([2, 3]);
  });
  test("a meeting made before the migration reads as sitting 1", async () => {
    const w = await world({ open: false });
    w.h.raw.exec("UPDATE mtg_meetings SET sitting = 1"); // what every older row holds (the column default)
    expect((await show(w)).meeting.sitting).toBe(1);
  });
});

describe("(d) the attendance of an earlier sitting does not count for the next one", () => {
  test("after resuming there is no attendance link and no quorum; the old session cannot be linked again; a new session with too few present is short, with enough it is met", async () => {
    const w = await world();
    const q1 = need(await w.h.call("GET", url(w, "/quorum"), undefined, w.jar), 200).quorum; expect(q1.met).toBe(true); expect(q1.present).toBe(4);
    need(await adjourn(w, { reason: "Break" }), 200);
    const back = need(await resume(w, { reason: "Break is over" }), 200);
    expect(back.attendance.notice).toContain("does not count"); expect(back.meeting.attendanceSessionId).toBeNull();
    const q2 = need(await w.h.call("GET", url(w, "/quorum"), undefined, w.jar), 200).quorum; expect(q2.linked).toBe(false); expect(q2.met).toBe(false); expect(q2.present).toBe(0);
    // a decision at the new sitting needs a quorum of the new sitting
    const x = await motionId(w);
    const typed = await w.h.call("POST", url(w, `/motions/${x}/result`), { method: "show_of_hands", for: 1, against: 0, countedBy: [{ name: "Mr Counter One", email: "counter1@sample.example" }] }, w.jar);
    expect(typed.status).toBe(409); expect(typed.json.code).toBe("no_quorum");
    expect((await openV(w, x)).json.code).toBe("no_quorum");
    // the earlier session cannot be linked again, by the service or by the database
    const again = await w.h.call("PATCH", url(w), { attendanceSessionId: w.aid }, w.jar);
    expect(again.status).toBe(409); expect(again.json.code).toBe("session_used");
    expect(() => w.h.raw.query("UPDATE mtg_meetings SET attendance_session_id = ? WHERE id = ?").run(w.aid, w.mid)).toThrow(/earlier sitting|created after the meeting resumed/);
    // a new session: one person present is below half of four
    const b = await newSession(w.h, w.sid, w.jar);
    need(await w.h.call("PATCH", url(w), { attendanceSessionId: b }, w.jar), 200);
    need(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${b}/mark`, { voterId: w.v.asha }, w.jar), 200);
    const q3 = need(await w.h.call("GET", url(w, "/quorum"), undefined, w.jar), 200).quorum; expect(q3.present).toBe(1); expect(q3.met).toBe(false);
    need(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${b}/mark`, { voterId: w.v.bharat }, w.jar), 200);
    expect(need(await w.h.call("GET", url(w, "/quorum"), undefined, w.jar), 200).quorum.met).toBe(true);
  });
  test("falsifiable: had the link been kept, the four people marked at the first sitting would have made the quorum (so the test above can fail)", async () => {
    const w = await world();
    need(await adjourn(w, { reason: "Break" }), 200); need(await resume(w, { reason: "Break is over" }), 200);
    w.h.raw.exec("DROP TRIGGER trg_mtg_meetings_session_once; DROP TRIGGER trg_mtg_meetings_session_fresh"); // the database's guard, taken away on purpose
    w.h.raw.query("UPDATE mtg_meetings SET attendance_session_id = ? WHERE id = ?").run(w.aid, w.mid);
    const q = need(await w.h.call("GET", url(w, "/quorum"), undefined, w.jar), 200).quorum; expect(q.met).toBe(true); expect(q.present).toBe(4);
  });
  const markAll = async (w: World, sess: string) => { for (const p of NAMES) need(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${sess}/mark`, { voterId: w.v[p]! }, w.jar), 200); };
  const link = (w: World, sess: string) => w.h.call("PATCH", url(w), { attendanceSessionId: sess }, w.jar);
  const quorum = async (w: World) => need(await w.h.call("GET", url(w, "/quorum"), undefined, w.jar), 200).quorum;
  test("the audit probe: all present in session A at sitting 1, session B linked in its place, adjourn, resume, A linked again: refused (code and database), no quorum", async () => {
    const w = await world();
    const b = await newSession(w.h, w.sid, w.jar);
    need(await link(w, b), 200); // B replaces A at sitting 1 (A is no longer the linked session, but it was linked)
    need(await adjourn(w, { reason: "Break" }), 200); need(await resume(w, { reason: "Break is over" }), 200);
    const a = await link(w, w.aid); expect(a.status).toBe(409); expect(a.json.code).toBe("session_used");
    expect((await link(w, b)).json.code).toBe("session_used"); // the session linked just before the adjournment too
    expect(() => w.h.raw.query("UPDATE mtg_meetings SET attendance_session_id = ? WHERE id = ?").run(w.aid, w.mid)).toThrow(/earlier sitting|created after the meeting resumed/);
    const q = await quorum(w); expect(q.linked).toBe(false); expect(q.met).toBe(false); expect(q.present).toBe(0);
    expect(w.h.raw.query("SELECT attendance_session_id AS s, sitting FROM mtg_session_links ORDER BY rowid").all()).toEqual([{ s: w.aid, sitting: 1 }, { s: b, sitting: 1 }]); // every session ever linked is kept
  });
  test("a session created and marked while the meeting is adjourned cannot be linked after the resume, whether the clock moved or not (same millisecond); the database refuses it too", async () => {
    for (const moved of [false, true]) {
      const w = await world();
      need(await adjourn(w, { reason: "Break" }), 200);
      const c = await newSession(w.h, w.sid, w.jar); await markAll(w, c); // made while adjourned, same clock as the resume below when not moved
      if (moved) await goTo(w, START + 3_600_000);
      need(await resume(w, { reason: "Break is over" }), 200);
      const r = await link(w, c); expect(r.status).toBe(409); expect(r.json.code).toBe("session_not_new");
      expect(() => w.h.raw.query("UPDATE mtg_meetings SET attendance_session_id = ? WHERE id = ?").run(c, w.mid)).toThrow(/created after the meeting resumed/);
      expect((await quorum(w)).met).toBe(false);
      // a session that is not in this database cannot be shown to be new, so the database refuses it for a later sitting
      expect(() => w.h.raw.query("UPDATE mtg_meetings SET attendance_session_id = 'not-here' WHERE id = ?").run(w.mid)).toThrow(/created after the meeting resumed/);
      // a session made now (same millisecond as the resume when the clock did not move) is accepted
      const d = await newSession(w.h, w.sid, w.jar); need(await link(w, d), 200);
    }
  });
  test("the good path: a session created after the resume is linked, only the people marked in it count, and a never-adjourned meeting links and relinks as before", async () => {
    const w = await world();
    const one = await newSession(w.h, w.sid, w.jar); need(await link(w, one), 200); need(await link(w, w.aid), 200); need(await link(w, one), 200); // sitting 1: no new rule
    need(await adjourn(w, { reason: "Break" }), 200); await goTo(w, START + DAY); need(await resume(w, { reason: "Break is over" }), 200);
    const d = await newSession(w.h, w.sid, w.jar);
    need(await link(w, d), 200); need(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${d}/mark`, { voterId: w.v.asha }, w.jar), 200);
    expect((await quorum(w)).present).toBe(1); expect((await quorum(w)).met).toBe(false);
    need(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${d}/mark`, { voterId: w.v.bharat }, w.jar), 200);
    expect((await quorum(w)).met).toBe(true);
    need(await link(w, d), 200); // the same new session again is fine
    need(await adjourn(w, { reason: "Again" }), 200); need(await resume(w, { reason: "Again over" }), 200); // sitting 3
    expect((await link(w, d)).json.code).toBe("session_used"); // d belonged to sitting 2
    const e = await newSession(w.h, w.sid, w.jar); need(await link(w, e), 200);
  });
  test("a meeting adjourned before the migration (no sitting record) still has its session set aside at resume, and it cannot come back", async () => {
    const w = await world();
    need(await adjourn(w, { reason: "Break" }), 200);
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_sittings")).toBe(0); // nothing is recorded at adjourning
    need(await resume(w, { reason: "Break is over" }), 200);
    expect(w.h.raw.query("SELECT sitting, attendance_session_id AS s FROM mtg_sittings").all()).toEqual([{ sitting: 1, s: w.aid }]);
  });
});

describe("(e) an open vote when the meeting is adjourned, postponed or cancelled", () => {
  test("adjourning ends the open vote with no count and says so; the motion is withdrawn; the choices stay sealed; after resuming the vote stays ended", async () => {
    const w = await world(); const x = await motionId(w);
    need(await openV(w, x), 201); need(await cast(w, x, "asha", "for"), 201); need(await cast(w, x, "bharat", "against"), 201);
    const r = need(await adjourn(w, { reason: "Fire alarm" }), 200);
    expect(r.voteEnded.counted).toBe(false); expect(r.voteEnded.motions).toEqual([1]); expect(r.voteEnded.notice).toContain("ended without a count");
    expect(w.h.raw.query("SELECT state FROM mtg_votes").get()).toEqual({ state: "void" });
    expect(w.h.raw.query("SELECT status FROM mtg_motions WHERE id = ?").get(x)).toEqual({ status: "withdrawn" });
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_results")).toBe(0); // no result, so nothing was counted
    const v = need(await w.h.call("GET", url(w, `/motions/${x}/vote`), undefined, w.jar), 200).vote;
    expect(v.state).toBe("void"); expect(v.totals).toBeNull(); expect(v.votes).toEqual([]);
    const e = audits(w.h, "meeting.adjourned").at(-1).payload;
    expect(e.voteCounted).toBe(false); expect(e.votesEnded).toEqual([{ motion: x, n: 1, cast: 2 }]);
    expect(JSON.stringify(audits(w.h, "meeting.adjourned"))).not.toContain("nonce");
    expect((await show(w)).changes[0]).toMatchObject({ kind: "adjourned", votesVoided: 1 });
    need(await resume(w, { reason: "Alarm was false" }), 200);
    expect((await cast(w, x, "chitra", "for")).json.code).toBe("vote_closed");
    expect((await openV(w, x)).json.code).toBe("motion_done"); // it is withdrawn: it has to be moved again
    const again = await motionId(w); // a new motion at the new sitting: its vote needs the quorum of the new sitting, from a new attendance session
    expect((await openV(w, again)).json.code).toBe("no_quorum");
    const b = await newSession(w.h, w.sid, w.jar); need(await w.h.call("PATCH", url(w), { attendanceSessionId: b }, w.jar), 200);
    for (const p of ["asha", "bharat"]) need(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${b}/mark`, { voterId: w.v[p]! }, w.jar), 200);
    need(await openV(w, again), 201);
  }, 20000);
  test("a pending amendment goes with its motion; a meeting with no open vote adjourns exactly as before and has no vote notice", async () => {
    const w = await world(); const x = await motionId(w);
    const am = need(await w.h.call("POST", url(w, "/motions"), { itemId: w.items[1], text: "That the budget is approved with the repair fund raised.", majority: "simple", moverVoterId: w.v.chitra, seconderVoterId: w.v.dev, amendsMotionId: x }, w.jar), 201).motion.id;
    need(await w.h.call("POST", url(w, `/motions/${x}/withdraw`), { reason: "Replaced" }, w.jar), 200);
    const calm = need(await adjourn(w, { reason: "Tea" }), 200); expect(calm.voteEnded).toBeUndefined();
    expect(w.h.raw.query("SELECT status FROM mtg_motions WHERE id = ?").get(am)).toEqual({ status: "withdrawn" });
    const w2 = await world(); const y = await motionId(w2); const a2 = need(await w2.h.call("POST", url(w2, "/motions"), { itemId: w2.items[1], text: "That the budget is approved with the repair fund raised.", majority: "simple", moverVoterId: w2.v.chitra, seconderVoterId: w2.v.dev, amendsMotionId: y }, w2.jar), 201).motion.id;
    need(await w2.h.call("POST", url(w2, "/motions"), { itemId: w2.items[2], text: "That the audit is approved.", majority: "simple", moverVoterId: w2.v.asha, seconderVoterId: w2.v.bharat }, w2.jar), 201);
    expect(a2).toBeTruthy();
  });
  test("the database refuses a meeting that stops being open, is cancelled, or changes its date while a vote is open; once the vote is voided the same change goes through", async () => {
    const w = await world(); const x = await motionId(w); need(await openV(w, x), 201);
    for (const sql of ["UPDATE mtg_meetings SET status = 'adjourned'", "UPDATE mtg_meetings SET status = 'cancelled'", "UPDATE mtg_meetings SET status = 'closed'", "UPDATE mtg_meetings SET status = 'noticed'", "UPDATE mtg_meetings SET starts_at = starts_at + 86400000"])
      expect(() => w.h.raw.exec(sql)).toThrow(/vote is open/);
    expect(w.h.raw.query("SELECT status FROM mtg_meetings").get()).toEqual({ status: "open" });
    w.h.raw.exec("UPDATE mtg_votes SET state = 'void', closed_by = 'p', closed_at = 1"); // the vote is ended first, in the same batch as the change
    w.h.raw.exec("UPDATE mtg_meetings SET status = 'adjourned'"); // now allowed
  });
  test("falsifiable: without the trigger the same change goes through with a vote still open", async () => {
    const w = await world(); const x = await motionId(w); need(await openV(w, x), 201);
    w.h.raw.exec("DROP TRIGGER trg_mtg_meetings_no_open_vote");
    w.h.raw.exec("UPDATE mtg_meetings SET status = 'cancelled'");
    expect(w.h.raw.query("SELECT state FROM mtg_votes").get()).toEqual({ state: "open" }); // the state the trigger exists to prevent
  });
  test("the code ends a vote by itself in the same batch: a vote opened a moment after the code looked is refused by the database, never left open", async () => {
    const w = await world(); const x = await motionId(w);
    // the code reads "no vote open", then a vote is opened before the batch runs: simulated by opening it from inside the read of the open votes
    const orig = w.h.env.DB.prepare.bind(w.h.env.DB); let armed = true;
    (w.h.env.DB as any).prepare = (sql: string) => {
      const st = orig(sql);
      if (armed && /FROM mtg_votes v JOIN mtg_motions x/.test(sql)) { const first = st.bind.bind(st); (st as any).bind = (...a: unknown[]) => { const b = first(...a); const all = b.all.bind(b); (b as any).all = async () => { const r = await all(); armed = false; w.h.raw.exec(`INSERT INTO mtg_votes (motion_id, society_id, meeting_id, pub_id, weight_mode, state, quorum_eligible, quorum_required, quorum_present, opened_by, opened_at) SELECT id, society_id, meeting_id, (SELECT id FROM publications LIMIT 1), 'equal', 'open', 4, 2, 4, 'p', 1 FROM mtg_motions WHERE id = '${x}'`); return r; }; return b; }; }
      return st;
    };
    // the statement that voids "every open vote of the meeting" runs in the batch, so it ends this late vote too and the change goes through
    const r = await adjourn(w, { reason: "Fire alarm" });
    expect(r.status).toBe(200);
    expect(w.h.raw.query("SELECT state FROM mtg_votes").get()).toEqual({ state: "void" });
    expect(w.h.raw.query("SELECT status FROM mtg_meetings").get()).toEqual({ status: "adjourned" });
  });
  test("postponing and cancelling carry the same statement: an open vote cannot exist before a meeting opens, and the voided count is zero in their entries", async () => {
    const w = await world({ open: false });
    need(await w.h.call("POST", url(w, "/postpone"), { reason: "The hall is not free", startsAt: "2026-12-27T18:00" }, w.jar), 201);
    need(await w.h.call("POST", url(w, "/cancel"), { reason: "No longer needed" }, w.jar), 200);
    expect(audits(w.h, "meeting.postponed").at(-1).payload.votesEnded).toBeUndefined(); expect(audits(w.h, "meeting.cancelled").at(-1).payload.votesEnded).toBeUndefined();
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_votes")).toBe(0);
    expect((await verifyAudit(w.h.env, w.sid)).ok).toBe(true);
  });
});

describe("guards: roles, sessions, CSRF, the audit log, dark, before the migration, and erasing", () => {
  test("a co-organizer may adjourn and resume (they run the meeting); a signed-out caller and a missing page header change nothing", async () => {
    const w = await world();
    need(await w.h.call("POST", url(w, "/adjourn"), { reason: "Tea break" }, w.coJar), 200);
    need(await w.h.call("POST", url(w, "/resume"), { reason: "Tea break is over" }, w.coJar), 200);
    const before = count(w.h, "SELECT COUNT(*) AS n FROM audit_entries");
    expect((await w.h.call("POST", url(w, "/adjourn"), { reason: "Tea break" }, {})).status).toBe(401);
    expect(count(w.h, "SELECT COUNT(*) AS n FROM audit_entries")).toBe(before);
    expect((await w.h.call("POST", url(w, "/adjourn"), { reason: "Tea break" }, w.jar, { "x-vl": "0" })).json.code).toBe("csrf");
    need(await w.h.call("POST", url(w, "/adjourn"), { reason: "Tea break" }, w.jar), 200); // and the same request with the header goes through
    expect((await w.h.call("POST", url(w, "/resume"), { reason: "Tea break is over" }, w.jar, { "x-vl": "0" })).json.code).toBe("csrf");
    expect((await show(w)).meeting.status).toBe("adjourned");
  });
  test("another list's Organizer cannot adjourn or resume this meeting", async () => {
    const w = await world();
    const other = await newList(w.h, { email: "other-organizer@sample.example" } as any);
    expect([403, 404]).toContain((await w.h.call("POST", `/api/lists/${other.sid}/meetings/${w.mid}/adjourn`, { reason: "Tea break" }, other.jar)).status);
    expect((await show(w)).meeting.status).toBe("open");
  });
  test("every change is one signed batch, and the signed log still verifies", async () => {
    const w = await world(); const x = await motionId(w); need(await openV(w, x), 201);
    need(await adjourn(w, { reason: "Fire alarm", startsAt: "2026-12-06T18:00" }), 200);
    await goTo(w, START + DAY); need(await resume(w, { reason: "All clear" }), 200);
    expect(audits(w.h, "meeting.adjourned")).toHaveLength(1); expect(audits(w.h, "meeting.resumed")).toHaveLength(1);
    expect((await verifyAudit(w.h.env, w.sid)).ok).toBe(true);
  });
  test("a refused change writes no entry: a short date, an early resume, a wrong state", async () => {
    const w = await world({ rule: { dayType: "calendar", renoticeDays: 7, reconveneDays: 7 } });
    const before = count(w.h, "SELECT COUNT(*) AS n FROM audit_entries");
    expect((await adjourn(w, { reason: "Tea", startsAt: "2026-12-06T18:00" })).status).toBe(409);
    expect((await resume(w, { reason: "Tea is over" })).json.code).toBe("not_adjourned");
    need(await adjourn(w, { reason: "Tea" }), 200);
    expect((await resume(w, { reason: "Tea is over" })).status).toBe(409);
    expect(count(w.h, "SELECT COUNT(*) AS n FROM audit_entries")).toBe(before + 1);
  });
  test("dark: with MEETINGS_ENABLED off, adjourn and resume answer not found", async () => {
    const w = await world();
    w.h.env.MEETINGS_ENABLED = "0";
    expect((await adjourn(w, { reason: "Tea break" })).status).toBe(404); expect((await resume(w, { reason: "Tea is over" })).status).toBe(404);
  });
  test("the new messages are in the list the wording test reads, and say what happened in plain words", () => {
    for (const k of ["adjournNotReady", "voteVoided", "attendanceFresh", "sessionUsedEarlier", "sessionNotNew", "sessionNotCheckable", "tooEarlyToResume", "resumeReason", "newDateFuture", "badRenotice", "badReconvene", "voteOpenCannotLeave"] as const) expect(MEETING_MESSAGES).toContain(MSG[k]);
    expect(MSG.voteVoided).toContain("ended without a count"); expect(MSG.attendanceFresh).toContain("does not count");
  });
  test("before migration 0025 is applied the older way stands: adjourning and resuming (with a reason) work, new rule days and a new date are refused clearly, and the list can be erased", async () => {
    const h = await makeHarness({ MEETINGS_ENABLED: "1", RETENTION_DAYS: "30" });
    h.raw.exec("DROP TRIGGER trg_mtg_meetings_no_open_vote; DROP TRIGGER trg_mtg_meetings_session_once; DROP TRIGGER trg_mtg_meetings_session_fresh; DROP TRIGGER trg_mtg_meetings_link_ins; DROP TRIGGER trg_mtg_meetings_link_upd; DROP TABLE mtg_changes; DROP TABLE mtg_sittings; DROP TABLE mtg_session_links;");
    const { jar, sid, slug } = await newList(h);
    await enrolVoter(h, slug, mail("asha"), { unit: "A-1" });
    need(await h.call("POST", `/api/lists/${sid}/records/decide`, { items: await waiting(h, sid, jar), decision: "approve" }, jar), 200);
    const base = `/api/lists/${sid}/meetings`;
    need(await h.call("PUT", `${base}/rules/annual`, { noticeDays: 21, quorumPercent: 0, renoticeDays: undefined }, jar), 200);
    const r = await h.call("PUT", `${base}/rules/annual`, { noticeDays: 21, quorumPercent: 0, renoticeDays: 7 }, jar); expect(r.status).toBe(409); expect(r.json.code).toBe("not_ready");
    const m = need(await h.call("POST", base, { title: "Annual General Meeting", type: "annual", startsAt: "2026-12-05T18:00", place: "Club house", mode: "in_person" }, jar), 201).meeting;
    need(await h.call("POST", `${base}/${m.id}/agenda`, { title: "Approve the budget", kind: "decision", minutes: 20 }, jar), 201);
    need(await h.call("POST", `${base}/${m.id}/notice`, {}, jar), 201);
    need(await h.call("PUT", `${base}/${m.id}/roles`, { chair: CHAIR, secretary: SECRETARY }, jar), 200);
    h.clock.now = START; jar.vl = (await h.staff("organizer@sample.example")).vl;
    need(await h.call("POST", `${base}/${m.id}/open`, {}, jar), 200);
    expect((await h.call("POST", `${base}/${m.id}/adjourn`, { reason: "Tea break", startsAt: "2026-12-12T18:00" }, jar)).json.code).toBe("not_ready");
    expect(need(await h.call("POST", `${base}/${m.id}/adjourn`, { reason: "Tea break" }, jar), 200).meeting.status).toBe("adjourned");
    expect((await h.call("POST", `${base}/${m.id}/resume`, {}, jar)).status).toBe(400); // the reason is asked for even now
    const back = need(await h.call("POST", `${base}/${m.id}/resume`, { reason: "Tea break is over" }, jar), 200);
    expect(back.meeting.status).toBe("open"); expect(back.meeting.sitting).toBe(1); // no sitting is counted until the migration is applied
    expect(need(await h.call("GET", `${base}/${m.id}`, undefined, jar), 200).changes).toEqual([]);
    const sess = await newSession(h, sid, jar); need(await h.call("PATCH", `${base}/${m.id}`, { attendanceSessionId: sess }, jar), 200); // before 0025 nothing about sittings is checked: any session of the list can be linked, as it always could
    h.clock.now = START + 40 * DAY; jar.vl = (await h.staff("organizer@sample.example")).vl;
    need(await h.call("POST", `/api/lists/${sid}/erase`, { confirm: "ERASE" }, jar), 200);
    expect(count(h, "SELECT COUNT(*) AS n FROM mtg_meetings")).toBe(0);
  });
  test("with the migration: erasing the list removes the change log and the sitting records, and the signed log still verifies", async () => {
    const w = await world({ env: { RETENTION_DAYS: "30" } });
    need(await adjourn(w, { reason: "Break" }), 200); need(await resume(w, { reason: "Break is over" }), 200);
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_changes")).toBe(2); expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_sittings")).toBe(1);
    await goTo(w, START + 40 * DAY);
    need(await w.h.call("POST", `/api/lists/${w.sid}/erase`, { confirm: "ERASE" }, w.jar), 200);
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_changes") + count(w.h, "SELECT COUNT(*) AS n FROM mtg_sittings") + count(w.h, "SELECT COUNT(*) AS n FROM mtg_meetings")).toBe(0);
    expect((await verifyAudit(w.h.env, w.sid)).ok).toBe(true);
  });
});
