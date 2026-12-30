// Meetings, MT-4 first slice: the notice window (least and most days, calendar or clear days, in the list's time zone), the record of who was entitled to each notice,
// and the by-hand "posted on the notice board" record. No number of days comes from the code: every test types its own rule.
// Nothing here depends on chance: the clock is fixed, the Organizer signs in again after the clock is moved, and the co-organizer is used only at the first clock.
import { describe, expect, test } from "bun:test";
import { checkWindow, dayNumber, type NoticeWindow } from "../src/meeting-window";
import { canonical } from "../src/vendor/canonical";
import { sha256Hex } from "../src/vendor/crypto";
import { enrolVoter, makeHarness, newList, waiting } from "./harness";

const TZ = 330; // India, UTC+05:30, the test list's own time zone
const ist = (y: number, mo: number, d: number, h = 0, mi = 0) => Date.UTC(y, mo - 1, d, h, mi) - TZ * 60_000;
const W = (minDays: number, maxDays: number | null, dayType: NoticeWindow["dayType"]): NoticeWindow => ({ minDays, maxDays, dayType });
/** What a careless version would do: read the date in UTC instead of the list's time zone. Used only to prove the tests can tell the two apart. */
const naiveUtcDay = (ms: number) => Math.floor(ms / 86_400_000);

describe("the notice window, as a pure check", () => {
  const NOW = ist(2026, 11, 1, 10, 0); // 1 Nov 10:00 in India

  test("calendar days: both sides of the least and the most", () => {
    const w = W(7, 30, "calendar");
    // least: 7 calendar days after the 1st is the 8th
    expect(checkWindow(w, NOW, ist(2026, 11, 7, 23, 59), TZ)).toMatchObject({ ok: false, code: "short_notice", earliest: "2026-11-08", latest: "2026-12-01" });
    expect(checkWindow(w, NOW, ist(2026, 11, 8, 0, 0), TZ)).toEqual({ ok: true });
    // most: 30 calendar days after the 1st is 1 Dec
    expect(checkWindow(w, NOW, ist(2026, 12, 1, 23, 59), TZ)).toEqual({ ok: true });
    expect(checkWindow(w, NOW, ist(2026, 12, 2, 0, 0), TZ)).toMatchObject({ ok: false, code: "long_notice", earliest: "2026-11-08", latest: "2026-12-01" });
  });

  test("clear days: neither the day of the notice nor the day of the meeting counts, so every edge moves one day", () => {
    const w = W(7, 30, "clear");
    expect(checkWindow(w, NOW, ist(2026, 11, 8, 12, 0), TZ)).toMatchObject({ ok: false, code: "short_notice", earliest: "2026-11-09", latest: "2026-12-02" });
    expect(checkWindow(w, NOW, ist(2026, 11, 9, 0, 0), TZ)).toEqual({ ok: true });
    expect(checkWindow(w, NOW, ist(2026, 12, 2, 23, 59), TZ)).toEqual({ ok: true });
    expect(checkWindow(w, NOW, ist(2026, 12, 3, 0, 0), TZ)).toMatchObject({ ok: false, code: "long_notice" });
  });

  test("the same meeting date is allowed by calendar days and refused by clear days", () => {
    const at = ist(2026, 11, 8, 18, 0);
    expect(checkWindow(W(7, null, "calendar"), NOW, at, TZ).ok).toBe(true);
    expect(checkWindow(W(7, null, "clear"), NOW, at, TZ).ok).toBe(false);
    expect(checkWindow(W(6, null, "clear"), NOW, at, TZ).ok).toBe(true); // 6 clear days = 7 calendar days
  });

  test("time zone edge: ten minutes after local midnight is already the next day, even though it is still yesterday in UTC", () => {
    const justAfter = ist(2026, 11, 2, 0, 10), justBefore = ist(2026, 11, 1, 23, 50);
    expect(new Date(justAfter).toISOString().slice(0, 10)).toBe("2026-11-01"); // UTC still says the 1st
    expect(naiveUtcDay(justAfter)).not.toBe(dayNumber(justAfter, TZ)); // so a UTC reading is a different answer: the test below would catch it
    const w = W(7, 30, "calendar");
    expect(checkWindow(w, justAfter, ist(2026, 11, 8, 18, 0), TZ)).toMatchObject({ ok: false, earliest: "2026-11-09" });
    expect(checkWindow(w, justAfter, ist(2026, 11, 9, 0, 5), TZ)).toEqual({ ok: true });
    expect(checkWindow(w, justBefore, ist(2026, 11, 8, 0, 5), TZ)).toEqual({ ok: true });
    expect(checkWindow(w, justBefore, ist(2026, 11, 7, 23, 55), TZ)).toMatchObject({ ok: false, earliest: "2026-11-08" });
    // the most: the latest date moves with the local day as well
    expect(checkWindow(w, justAfter, ist(2026, 12, 2, 23, 0), TZ)).toEqual({ ok: true });
    expect(checkWindow(w, justAfter, ist(2026, 12, 3, 0, 5), TZ)).toMatchObject({ ok: false, code: "long_notice", latest: "2026-12-02" });
    // the meeting's own date is also read in the list's zone: 00:05 on the 9th local is still the 8th in UTC
    expect(checkWindow(w, justAfter, ist(2026, 11, 9, 0, 5), TZ).ok).toBe(true);
    expect(naiveUtcDay(ist(2026, 11, 9, 0, 5))).toBe(dayNumber(ist(2026, 11, 8, 12, 0), TZ));
    // another zone, west of UTC, so a local day ends after UTC midnight
    const west = -300; // UTC-05:00
    const nowW = Date.UTC(2026, 10, 2, 3, 0); // 2 Nov 03:00 UTC = 1 Nov 22:00 local
    expect(checkWindow(w, nowW, Date.UTC(2026, 10, 8, 4, 59), west)).toMatchObject({ ok: false, earliest: "2026-11-08" }); // 7 Nov 23:59 local
    expect(checkWindow(w, nowW, Date.UTC(2026, 10, 9, 4, 59), west)).toEqual({ ok: true }); // 8 Nov 23:59 local
  });

  test("a meeting time that has already passed is refused whatever the day type", () => {
    expect(checkWindow(W(0, null, "calendar"), NOW, NOW - 60_000, TZ).ok).toBe(false);
    expect(checkWindow(W(0, null, "calendar"), NOW, NOW, TZ).ok).toBe(true);
    expect(checkWindow(W(0, null, null), NOW, NOW - 1, TZ).ok).toBe(false);
  });

  test("no day type: exactly the old count of 24-hour days, the line itself allowed, and no latest day", () => {
    const w = W(21, null, null);
    expect(checkWindow(w, NOW, NOW + 21 * 86_400_000, TZ)).toEqual({ ok: true });
    const r = checkWindow(w, NOW, NOW + 21 * 86_400_000 - 1, TZ);
    expect(r).toMatchObject({ ok: false, code: "short_notice", earliest: "2026-11-22T10:00", latest: null });
    expect((r as { message: string }).message).toBe("This notice is too short. The bylaws need 21 days of notice, so the meeting cannot be earlier than 2026-11-22 10:00 (UTC+05:30). Please move the meeting later, or send the notice sooner.");
    expect(checkWindow(w, NOW, NOW + 3650 * 86_400_000, TZ)).toEqual({ ok: true }); // nothing is invented as a latest day
  });

  test("the plain message names the earliest and the latest allowed date and says how the days are counted", () => {
    const m = (checkWindow(W(7, 30, "clear"), NOW, ist(2026, 11, 3), TZ) as { message: string }).message;
    expect(m).toContain("2026-11-09"); expect(m).toContain("2026-12-02"); expect(m).toContain("clear days"); expect(m).toContain("UTC+05:30");
    const l = (checkWindow(W(7, 30, "calendar"), NOW, ist(2027, 3, 3), TZ) as { message: string }).message;
    expect(l).toContain("2026-11-08"); expect(l).toContain("2026-12-01"); expect(l).toContain("calendar days");
  });
});

// ------------------------------------------------------------------------------------------------------------------ through the addresses
const FIRST = ["asha", "bharat", "chitra", "dev"];
async function world(n = 3) {
  const h = await makeHarness({ MEETINGS_ENABLED: "1" }); const { jar, sid, slug } = await newList(h);
  for (let i = 0; i < n; i++) await enrolVoter(h, slug, `${FIRST[i]}@sample.example`, { unit: `${"ABCD"[i]}-${i + 1}`, name: `${FIRST[i]![0]!.toUpperCase()}${FIRST[i]!.slice(1)} Sample`, mobile: `9000000${500 + i}` });
  await h.call("POST", `/api/lists/${sid}/records/decide`, { items: await waiting(h, sid, jar), decision: "approve" }, jar);
  await h.call("POST", `/api/lists/${sid}/team`, { email: "co@sample.example" }, jar);
  const coJar = await h.staff("co@sample.example");
  return { h, jar, coJar, sid, slug, base: `/api/lists/${sid}/meetings` };
}
type Wd = Awaited<ReturnType<typeof world>>;
const need = (r: { status: number; json: any; text: string }, status: number) => { if (r.status !== status) throw new Error(`expected ${status}, got ${r.status}: ${r.text.slice(0, 300)}`); return r.json; };
const rule = (w: Wd, o: Record<string, unknown> = {}, type = "annual") => w.h.call("PUT", `${w.base}/rules/${type}`, { quorumPercent: 0, clause: "Bylaw 12", ...o }, w.jar);
/** A draft with one agenda item and the given start (list time). */
async function draft(w: Wd, startsAt: string, visibility = "private") {
  const mid = need(await w.h.call("POST", w.base, { title: "Annual meeting", type: "annual", startsAt, place: "Club house", mode: "in_person", visibility }, w.jar), 201).meeting.id as string;
  need(await w.h.call("POST", `${w.base}/${mid}/agenda`, { title: "Welcome", kind: "information" }, w.jar), 201);
  return mid;
}
const notice = (w: Wd, mid: string) => w.h.call("POST", `${w.base}/${mid}/notice`, {}, w.jar);
const startAt = (w: Wd, mid: string, startsAt: string) => w.h.call("PATCH", `${w.base}/${mid}`, { startsAt }, w.jar);
const count = (w: Wd, sql: string, ...a: unknown[]) => (w.h.raw.query(sql).get(...(a as any[])) as { n: number }).n;
/** The clock is 2026-11-11 11:30 in India. A calendar rule of 7 to 30 days then allows meeting dates 2026-11-18 to 2026-12-11; clear days 2026-11-19 to 2026-12-12. */

describe("the rules: the window is typed by the Organizer, never filled in", () => {
  test("the least and the most, and how days are counted, are stored and shown; wrong values are refused", async () => {
    const w = await world(2);
    const r = need(await rule(w, { noticeDays: 7, noticeDaysMax: 30, dayType: "clear" }), 200).rule;
    expect(r).toMatchObject({ noticeDays: 7, noticeDaysMax: 30, dayType: "clear" });
    expect(r.dayTypeText).toContain("Clear days");
    for (const bad of [{ noticeDaysMax: 30 }, { noticeDaysMax: 5, dayType: "calendar" }, { noticeDaysMax: 0, dayType: "calendar" }, { noticeDaysMax: 3651, dayType: "calendar" }, { noticeDaysMax: "30", dayType: "calendar" }, { noticeDaysMax: 30.5, dayType: "calendar" }, { dayType: "working" }, { dayType: "Calendar" }, { dayType: 7 }]) {
      const x = await rule(w, { noticeDays: 7, ...bad });
      expect(x.status, JSON.stringify(bad)).toBe(400);
    }
    expect((await w.h.call("PUT", `${w.base}/rules/annual`, { noticeDays: 7, quorumPercent: 0, dayType: "calendar" }, w.coJar)).status).toBe(403);
    // the refused ones changed nothing
    expect((await w.h.call("GET", `${w.base}/rules`, undefined, w.jar)).json.rules[0]).toMatchObject({ noticeDays: 7, noticeDaysMax: 30, dayType: "clear" });
    // typing the least only, with no day type, gives the old count and no latest day: nothing is filled in
    const old = need(await rule(w, { noticeDays: 21 }), 200).rule;
    expect(old).toMatchObject({ noticeDays: 21, noticeDaysMax: null, dayType: null });
    expect(old.dayTypeText).toContain("24-hour");
    expect(count(w, "SELECT COUNT(*) AS n FROM audit_entries WHERE type = 'meeting.rules_set'")).toBe(2);
  });

  test("the database keeps the same rules: a latest day needs a day type and cannot be below the least", async () => {
    const w = await world(1);
    const put = (min: number, max: number | null, dt: string | null) => w.h.raw.query("INSERT INTO mtg_rules (society_id, meeting_type, notice_days, notice_days_max, day_type, quorum_percent, set_by, set_at) VALUES (?, 'special', ?, ?, ?, 0, 'x', 1)").run(w.sid, min, max, dt);
    expect(() => put(7, 30, null)).toThrow(/day type/);
    expect(() => put(7, 5, "calendar")).toThrow(/day type|below/);
    expect(() => put(7, 30, "working")).toThrow();
    put(7, 30, "calendar");
    expect(() => w.h.raw.query("UPDATE mtg_rules SET day_type = NULL WHERE society_id = ? AND meeting_type = 'special'").run(w.sid)).toThrow(/day type/);
  });
});

describe("a notice outside the window is refused", () => {
  test("calendar days, both ends: one minute inside is accepted, one minute outside is refused with the earliest and latest dates, and nothing is written", async () => {
    const w = await world(3);
    need(await rule(w, { noticeDays: 7, noticeDaysMax: 30, dayType: "calendar" }), 200);
    const mid = await draft(w, "2026-11-17T23:59");
    const trail = count(w, "SELECT COUNT(*) AS n FROM audit_entries");
    let r = await notice(w, mid);
    expect(r.status).toBe(409); expect(r.json.code).toBe("short_notice");
    expect(r.json.error).toContain("2026-11-18"); expect(r.json.error).toContain("2026-12-11"); expect(r.json.error).toContain("UTC+05:30");
    expect(count(w, "SELECT COUNT(*) AS n FROM mtg_notices") + count(w, "SELECT COUNT(*) AS n FROM mtg_notice_recipients")).toBe(0);
    expect(count(w, "SELECT COUNT(*) AS n FROM audit_entries")).toBe(trail);
    need(await startAt(w, mid, "2026-12-12T00:00"), 200);
    r = await notice(w, mid);
    expect(r.status).toBe(409); expect(r.json.code).toBe("long_notice");
    expect(r.json.error).toContain("2026-11-18"); expect(r.json.error).toContain("2026-12-11");
    expect(count(w, "SELECT COUNT(*) AS n FROM mtg_notices")).toBe(0);
    need(await startAt(w, mid, "2026-12-11T23:59"), 200);
    expect(need(await notice(w, mid), 201).notice).toMatchObject({ version: 1, requiredDays: 7, requiredMaxDays: 30, dayType: "calendar" });
  });

  test("calendar days: the earliest day itself is accepted", async () => {
    const w = await world(2);
    need(await rule(w, { noticeDays: 7, noticeDaysMax: 30, dayType: "calendar" }), 200);
    const mid = await draft(w, "2026-11-18T00:00");
    expect(need(await notice(w, mid), 201).notice.version).toBe(1);
  });

  test("clear days: the same dates are one day stricter at each end", async () => {
    const w = await world(2);
    need(await rule(w, { noticeDays: 7, noticeDaysMax: 30, dayType: "clear" }), 200);
    const mid = await draft(w, "2026-11-18T23:59"); // fine by calendar days, one day short by clear days
    let r = await notice(w, mid);
    expect(r.json.code).toBe("short_notice"); expect(r.json.error).toContain("2026-11-19"); expect(r.json.error).toContain("2026-12-12"); expect(r.json.error).toContain("clear days");
    need(await startAt(w, mid, "2026-12-13T00:00"), 200);
    r = await notice(w, mid); expect(r.json.code).toBe("long_notice");
    need(await startAt(w, mid, "2026-12-12T23:59"), 200);
    expect(need(await notice(w, mid), 201).notice).toMatchObject({ dayType: "clear", requiredMaxDays: 30 });
  });

  test("time zone near midnight, through the address: after local midnight the earliest date moves a day", async () => {
    const w = await world(2);
    need(await rule(w, { noticeDays: 7, dayType: "calendar" }), 200);
    const mid = await draft(w, "2026-11-19T00:05");
    w.h.clock.now = ist(2026, 11, 12, 0, 10); // 12 Nov 00:10 in India, still 11 Nov in UTC
    w.jar.vl = (await w.h.staff("organizer@sample.example")).vl;
    expect(new Date(w.h.clock.now).toISOString().slice(0, 10)).toBe("2026-11-11");
    need(await startAt(w, mid, "2026-11-18T23:55"), 200);
    const r = await notice(w, mid);
    expect(r.json.code).toBe("short_notice"); expect(r.json.error).toContain("2026-11-19"); // 7 days after the 12th, not after the 11th
    need(await startAt(w, mid, "2026-11-19T00:05"), 200);
    expect(need(await notice(w, mid), 201).notice.version).toBe(1);
  });

  test("a postponement is checked in the same way, at both ends, and the new version is checked too", async () => {
    const w = await world(3);
    need(await rule(w, { noticeDays: 7, noticeDaysMax: 30, dayType: "calendar" }), 200);
    const mid = await draft(w, "2026-11-25T18:00");
    need(await notice(w, mid), 201);
    const post = (startsAt: string) => w.h.call("POST", `${w.base}/${mid}/postpone`, { startsAt, reason: "Hall not free" }, w.jar);
    let r = await post("2026-11-17T23:59");
    expect(r.status).toBe(409); expect(r.json.code).toBe("short_notice"); expect(r.json.error).toContain("2026-11-18"); expect(r.json.error).toContain("2026-12-11");
    r = await post("2026-12-12T00:00");
    expect(r.status).toBe(409); expect(r.json.code).toBe("long_notice"); expect(r.json.error).toContain("2026-12-11");
    expect(count(w, "SELECT COUNT(*) AS n FROM mtg_notices")).toBe(1);
    expect(count(w, "SELECT COUNT(*) AS n FROM mtg_notice_recipients WHERE version = 2")).toBe(0);
    const ok = need(await post("2026-12-11T23:59"), 201);
    expect(ok.notice).toMatchObject({ version: 2, kind: "postponed", dayType: "calendar", requiredMaxDays: 30 });
    // withdraw, then a fresh notice is a new version and meets the window again
    need(await w.h.call("POST", `${w.base}/${mid}/revise`, { reason: "Agenda needs a change" }, w.jar), 200);
    need(await startAt(w, mid, "2026-12-20T18:00"), 200);
    r = await notice(w, mid); expect(r.json.code).toBe("long_notice");
    need(await startAt(w, mid, "2026-11-30T18:00"), 200);
    expect(need(await notice(w, mid), 201).notice.version).toBe(3);
  });

  test("a rule with the least only behaves exactly as before: 24-hour days from now, the line allowed, no latest day, the old words", async () => {
    const w = await world(2);
    need(await rule(w, { noticeDays: 21 }), 200); // 11 Nov 11:30 + 21 days = 2 Dec 11:30
    const mid = await draft(w, "2026-12-02T11:29");
    const r = await notice(w, mid);
    expect(r.status).toBe(409); expect(r.json.code).toBe("short_notice");
    expect(r.json.error).toBe("This notice is too short. The bylaws need 21 days of notice, so the meeting cannot be earlier than 2026-12-02 11:30 (UTC+05:30). Please move the meeting later, or send the notice sooner.");
    need(await startAt(w, mid, "2026-12-02T11:30"), 200);
    const n = need(await notice(w, mid), 201).notice;
    expect(n).toMatchObject({ requiredDays: 21, requiredMaxDays: null, dayType: null });
    // far in the future is fine: there is no latest day unless the Organizer typed one
    const far = await draft(w, "2030-01-01T10:00");
    expect((await notice(w, far)).status).toBe(201);
    // the stored notice states nothing new, so its fingerprint can still be recomputed from the old shape
    const row = w.h.raw.query("SELECT snapshot_json, fingerprint FROM mtg_notices WHERE meeting_id = ?").get(mid) as { snapshot_json: string; fingerprint: string };
    const snap = JSON.parse(row.snapshot_json);
    expect(Object.keys(snap)).not.toContain("dayType"); expect(Object.keys(snap)).not.toContain("requiredMaxDays");
    expect(await sha256Hex(canonical(snap))).toBe(row.fingerprint);
  });

  test("a rule row written before this change (no new columns named) works as it did", async () => {
    const w = await world(2);
    w.h.raw.query("INSERT INTO mtg_rules (society_id, meeting_type, notice_days, quorum_percent, clause, adjourn_clause, set_by, set_at) VALUES (?, 'annual', 14, 0, 'Old', '', 'x', 1)").run(w.sid);
    expect((await w.h.call("GET", `${w.base}/rules`, undefined, w.jar)).json.rules[0]).toMatchObject({ set: true, noticeDays: 14, noticeDaysMax: null, dayType: null });
    const mid = await draft(w, "2026-11-25T11:29");
    expect((await notice(w, mid)).json.code).toBe("short_notice");
    need(await startAt(w, mid, "2026-11-25T11:30"), 200);
    expect((await notice(w, mid)).status).toBe(201);
  });
});

describe("who was entitled to each notice, and what happened to the email", () => {
  test("one row for each person on the roll with an email address, per version; Meetings sends no email, so each says not attempted", async () => {
    const w = await world(3);
    need(await rule(w, { noticeDays: 7, noticeDaysMax: 30, dayType: "calendar" }), 200);
    const mid = await draft(w, "2026-11-25T18:00");
    const outbox = count(w, "SELECT COUNT(*) AS n FROM mail_outbox");
    const n = need(await notice(w, mid), 201);
    expect(n.notice.recipients).toBe(3);
    expect(count(w, "SELECT COUNT(*) AS n FROM mail_outbox")).toBe(outbox); // not one email was queued, sent or capped
    const v1 = need(await w.h.call("GET", `${w.base}/${mid}/notice-recipients`, undefined, w.jar), 200);
    expect(v1.version).toBe(1); expect(v1.delivery).toEqual({ entitled: 3, sent: 0, failed: 0, notAttempted: 3 });
    expect(v1.recipients.map((x: any) => x.status)).toEqual(["not_attempted", "not_attempted", "not_attempted"]);
    expect(v1.recipients.map((x: any) => x.email).sort()).toEqual(["asha@sample.example", "bharat@sample.example", "chitra@sample.example"]);
    expect(v1.recipients[0].statusText).toContain("does not send email");
    // a postponement is a new version with its own record, the first is untouched
    need(await w.h.call("POST", `${w.base}/${mid}/postpone`, { startsAt: "2026-11-26T18:00", reason: "Hall not free" }, w.jar), 201);
    const v2 = need(await w.h.call("GET", `${w.base}/${mid}/notice-recipients`, undefined, w.jar), 200);
    expect(v2.version).toBe(2); expect(v2.delivery.entitled).toBe(3);
    expect(need(await w.h.call("GET", `${w.base}/${mid}/notice-recipients?version=1`, undefined, w.jar), 200).delivery.entitled).toBe(3);
    // a cancellation is a notice version too
    need(await w.h.call("POST", `${w.base}/${mid}/cancel`, { reason: "Cancelled for lack of a hall" }, w.jar), 200);
    expect(need(await w.h.call("GET", `${w.base}/${mid}/notice-recipients`, undefined, w.jar), 200)).toMatchObject({ version: 3, delivery: { entitled: 3 } });
    expect(count(w, "SELECT COUNT(*) AS n FROM mtg_notice_recipients")).toBe(9);
    expect(count(w, "SELECT COUNT(*) AS n FROM mail_outbox")).toBe(outbox);
    for (const bad of ["0", "9", "x", "-1"]) expect((await w.h.call("GET", `${w.base}/${mid}/notice-recipients?version=${bad}`, undefined, w.jar)).status).toBe(404);
  });

  test("the whole send is one batch: if the notice is refused no recipient row is left behind", async () => {
    const w = await world(2);
    need(await rule(w, { noticeDays: 7, noticeDaysMax: 30, dayType: "calendar" }), 200);
    const mid = await draft(w, "2026-11-12T18:00");
    expect((await notice(w, mid)).status).toBe(409);
    expect(count(w, "SELECT COUNT(*) AS n FROM mtg_notice_recipients")).toBe(0);
  });

  test("the team sees who; a co-organizer sees them masked; the public sees counts only and never a name or an email address", async () => {
    const w = await world(3);
    need(await rule(w, { noticeDays: 7, noticeDaysMax: 30, dayType: "calendar" }), 200);
    const mid = await draft(w, "2026-11-25T18:00", "notice");
    need(await notice(w, mid), 201);
    const full = (await w.h.call("GET", `${w.base}/${mid}/notice-recipients`, undefined, w.jar)).text;
    expect(full).toContain("asha@sample.example"); expect(full).toContain("Asha Sample");
    const masked = (await w.h.call("GET", `${w.base}/${mid}/notice-recipients`, undefined, w.coJar)).text;
    expect(masked).toContain("asha@sample.example"); expect(masked).toContain("Asha Sample"); expect(masked).toContain("delivery"); // co-organizers see all (30 Dec 2026)
    const shown = await w.h.call("GET", `${w.base}/${mid}`, undefined, w.coJar);
    expect(shown.json.notices[0].delivery).toEqual({ entitled: 3, sent: 0, failed: 0, notAttempted: 3 });
    expect(shown.text).not.toContain("asha@sample.example");
    const pub = await w.h.call("GET", `/api/v/${w.slug}/meetings/${mid}`);
    expect(pub.status).toBe(200);
    expect(pub.json.notice.delivery).toEqual({ entitled: 3, sent: 0, failed: 0, notAttempted: 3 });
    for (const t of ["sample.example", "Asha", "bharat", "voter_id"]) expect(pub.text, t).not.toContain(t);
    expect((await w.h.call("GET", `/api/v/${w.slug}/meetings/${mid}/notice-recipients`)).status).toBe(404); // there is no public address for the list
    expect((await w.h.call("GET", `${w.base}/${mid}/notice-recipients`)).status).toBe(401);
  });

  test("sent and failed are kept apart in the counts, a row moves once from not attempted, and the record cannot be deleted or re-pointed", async () => {
    const w = await world(3);
    need(await rule(w, { noticeDays: 7, dayType: "calendar" }), 200);
    const mid = await draft(w, "2026-11-25T18:00");
    need(await notice(w, mid), 201);
    const ids = (w.h.raw.query("SELECT id FROM mtg_notice_recipients ORDER BY id").all() as { id: number }[]).map((x) => x.id);
    w.h.raw.query("UPDATE mtg_notice_recipients SET status = 'sent' WHERE id = ?").run(ids[0]!);
    w.h.raw.query("UPDATE mtg_notice_recipients SET status = 'failed' WHERE id = ?").run(ids[1]!);
    expect((await w.h.call("GET", `${w.base}/${mid}/notice-recipients`, undefined, w.jar)).json.delivery).toEqual({ entitled: 3, sent: 1, failed: 1, notAttempted: 1 });
    expect(() => w.h.raw.query("UPDATE mtg_notice_recipients SET status = 'failed' WHERE id = ?").run(ids[0]!)).toThrow(/append-only/);
    expect(() => w.h.raw.query("UPDATE mtg_notice_recipients SET voter_id = 'other' WHERE id = ?").run(ids[2]!)).toThrow(/append-only/);
    expect(() => w.h.raw.query("UPDATE mtg_notice_recipients SET status = 'bounced' WHERE id = ?").run(ids[2]!)).toThrow();
    expect(() => w.h.raw.query("DELETE FROM mtg_notice_recipients WHERE id = ?").run(ids[2]!)).toThrow(/append-only/);
    expect(() => w.h.raw.query("INSERT INTO mtg_notice_recipients (society_id, meeting_id, version, voter_id, at) SELECT society_id, meeting_id, version, voter_id, at FROM mtg_notice_recipients WHERE id = ?").run(ids[2]!)).toThrow(/UNIQUE/);
    const pub = await w.h.call("GET", `/api/v/${w.slug}/meetings/${mid}`); // private meeting: nothing shown at all
    expect(pub.status).toBe(404);
  });
});

describe("posted on the notice board, recorded by hand", () => {
  async function noticed(w: Wd, startsAt = "2026-11-25T18:00") {
    need(await rule(w, { noticeDays: 7, noticeDaysMax: 30, dayType: "calendar" }), 200);
    const mid = await draft(w, startsAt, "notice");
    need(await notice(w, mid), 201);
    return mid;
  }
  const post = (w: Wd, mid: string, postedOn: unknown, jar = w.jar) => w.h.call("POST", `${w.base}/${mid}/notice-board`, { postedOn }, jar);

  test("the date and the person who recorded it are kept, shown to the team, masked for a co-organizer, and never public", async () => {
    const w = await world(2);
    const mid = await noticed(w);
    const r = need(await post(w, mid, "2026-11-11"), 201);
    expect(r.notices[0].postedOnBoard).toEqual([{ postedOn: "2026-11-11", recordedBy: "organizer@sample.example", recordedAt: w.h.clock.now }]);
    expect(count(w, "SELECT COUNT(*) AS n FROM audit_entries WHERE type = 'meeting.notice_posted'")).toBe(1);
    const entry = (w.h.raw.query("SELECT entry_json FROM audit_entries WHERE type = 'meeting.notice_posted'").get() as { entry_json: string }).entry_json;
    expect(entry).not.toContain("sample.example"); expect(entry).toContain("2026-11-11");
    need(await post(w, mid, "2026-11-11"), 201); // a second posting is another record; none is overwritten
    expect(need(await w.h.call("GET", `${w.base}/${mid}`, undefined, w.jar), 200).notices[0].postedOnBoard.map((x: any) => x.postedOn)).toEqual(["2026-11-11", "2026-11-11"]);
    const co = await w.h.call("GET", `${w.base}/${mid}`, undefined, w.coJar);
    expect(co.json.notices[0].postedOnBoard[0].recordedBy).toBe("organizer@sample.example"); // co-organizers see all (30 Dec 2026)
    const pub = await w.h.call("GET", `/api/v/${w.slug}/meetings/${mid}`);
    expect(pub.status).toBe(200); expect(pub.text).not.toContain("organizer@sample.example"); expect(pub.text).not.toContain("postedOnBoard");
    expect(() => w.h.raw.query("UPDATE mtg_notice_posts SET posted_on = '2026-01-01'").run()).toThrow(/append-only/);
    expect(() => w.h.raw.query("DELETE FROM mtg_notice_posts").run()).toThrow(/append-only/);
  });

  test("only the Organizer records it, and only with the request header; the date must make sense", async () => {
    const w = await world(2);
    const mid = await noticed(w);
    expect((await post(w, mid, "2026-11-11", w.coJar)).status).toBe(403);
    expect((await w.h.call("POST", `${w.base}/${mid}/notice-board`, { postedOn: "2026-11-11" }, w.jar, { "x-vl": "0" })).status).toBe(403);
    expect((await w.h.call("POST", `${w.base}/${mid}/notice-board`, { postedOn: "2026-11-11" })).status).toBe(401);
    for (const bad of [undefined, "", "11-11-2026", "2026-02-30", "2026-13-01", 20261111, "2026-11-11T10:00", "tomorrow"]) expect((await post(w, mid, bad)).status, String(bad)).toBe(400);
    expect((await post(w, mid, "2026-11-12")).status).toBe(400); // tomorrow, in India: not yet
    expect((await post(w, mid, "2026-11-10")).status).toBe(400); // before the notice was issued
    expect((await post(w, mid, "2026-11-10")).json.error).toContain("before the day it was issued");
    expect(count(w, "SELECT COUNT(*) AS n FROM mtg_notice_posts")).toBe(0);
    expect((await w.h.call("POST", `${w.base}/${mid}/notice-board`, { postedOn: "2026-11-11" }, w.jar, { "x-vl": "1" })).status).toBe(201);
  });

  test("it needs a notice that is out: a draft and a cancelled meeting are refused, and a posting is for the current version", async () => {
    const w = await world(2);
    need(await rule(w, { noticeDays: 7, dayType: "calendar" }), 200);
    const mid = await draft(w, "2026-11-25T18:00");
    let r = await post(w, mid, "2026-11-11"); expect(r.status).toBe(409); expect(r.json.code).toBe("no_notice");
    need(await notice(w, mid), 201);
    need(await post(w, mid, "2026-11-11"), 201);
    need(await w.h.call("POST", `${w.base}/${mid}/postpone`, { startsAt: "2026-11-26T18:00", reason: "Hall not free" }, w.jar), 201);
    need(await post(w, mid, "2026-11-11"), 201);
    expect(w.h.raw.query("SELECT version FROM mtg_notice_posts ORDER BY rowid").all()).toEqual([{ version: 1 }, { version: 2 }]);
    need(await w.h.call("POST", `${w.base}/${mid}/cancel`, { reason: "Cancelled for lack of a hall" }, w.jar), 200);
    r = await post(w, mid, "2026-11-11"); expect(r.status).toBe(409);
    expect((await post(w, "nope", "2026-11-11")).status).toBe(404);
  });

  test("the date cannot be after the day of the meeting", async () => {
    const w = await world(1);
    need(await rule(w, { noticeDays: 0, dayType: "calendar" }), 200);
    const mid = await draft(w, "2026-11-11T20:00", "notice"); // today, in the evening
    need(await notice(w, mid), 201);
    need(await post(w, mid, "2026-11-11"), 201);
    w.h.clock.now = ist(2026, 11, 12, 9, 0); w.jar.vl = (await w.h.staff("organizer@sample.example")).vl;
    expect((await post(w, mid, "2026-11-12")).status).toBe(400);
    expect((await post(w, mid, "2026-11-12")).json.error).toContain("after the day of the meeting");
  });
});
