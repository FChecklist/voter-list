// 0.27.0, round 2 of PR 33 (audit B and audit A): every time a visitor reads is US style (month name, 12-hour clock, the zone of the list), the four sign-link e-mails
// name the zone of the list and not "(UTC)", a list made with no country is a United States list, and a bad time zone sent with an unchanged closing time is a 400 (never a 500).
// Stored values are untouched. Every clock is fixed (the harness clock). The pins that were already in other files (election screens, results, attendance sheet) are changed there.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { makeHarness, newList } from "./harness";
import { START, answer, ask, decidedMeeting, links as mlinks, ok, q as mq, world, type W } from "./meeting-signing-world";
import { staffUrl } from "./elections-world";
import { afterWindow, counted, declare, links as elinks, ok as eok, q as eq, setRule } from "./election-signing-world";

const CHI = "America/Chicago";
/** "until Dec 12, 2026, 6:00 PM CST." (the zone name is the list's own; an older list reads UTC+05:30). */
const untilUs = (zone: string) => new RegExp(`until [A-Z][a-z]{2} \\d{1,2}, \\d{4}, \\d{1,2}:\\d{2} (AM|PM) ${zone.replace("+", "\\+")}\\.`);
const toChicago = (raw: { query: (s: string) => { run: (...a: never[]) => unknown } }) => raw.query("UPDATE societies SET tz_name = 'America/Chicago', tz_offset_min = -360").run();
const bodyOf = (h: { raw: { query: (s: string) => { all: (...a: never[]) => unknown[] } } }, kind: string) => (h.raw.query("SELECT body FROM mail_outbox WHERE kind = ? ORDER BY id LIMIT 1").all(kind as never) as Array<{ body: string }>)[0]!.body;

describe("the e-mail of a sign link names the zone of the list, never (UTC)", () => {
  test("a meeting result: an older list reads UTC+05:30, a Chicago list reads CST", async () => {
    for (const [zone, chicago] of [["UTC+05:30", false], ["CST", true]] as const) {
      const w = await world(); const m = await decidedMeeting(w); if (chicago) toChicago(w.h.raw);
      ok(await ask(w, m.mid), 201);
      const body = bodyOf(w.h, "sign-invite");
      expect(body, zone).toMatch(untilUs(zone)); expect(body).not.toContain("(UTC)");
    }
  });
  test("the page of that signer: the deadline and the start are written US style in the list's zone, and the numeric fields are as they were", async () => {
    const w = await world(); const m = await decidedMeeting(w); toChicago(w.h.raw); ok(await ask(w, m.mid), 201);
    const l = mlinks(w)["ann@sample.example"]!;
    const r = await w.h.call("POST", `/api/v/${w.slug}/meetings/${m.mid}/signing/view`, { token: l.token });
    expect(r.status).toBe(200);
    expect(r.json.deadlineText).toBe("Dec 12, 2026, 6:00 PM CST");        // 2026-12-12T18:00 typed in the list's zone
    expect(r.json.startsAtText).toBe("Dec 5, 2026, 6:30 AM CST");         // the meeting started at 12:30 UTC
    expect(r.json.deadline).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/);       // the stored-style value stays for any program that reads it
    void answer;
  });
  test("an election result", async () => {
    for (const [zone, chicago] of [["UTC+05:30", false], ["CST", true]] as const) {
      const w = await counted(); afterWindow(w); if (chicago) toChicago(w.h.raw);
      eok(await setRule(w), 200); expect((await declare(w)).status).toBe(200);
      const body = (eq(w, "SELECT body FROM mail_outbox WHERE kind = 'sign-invite' ORDER BY id LIMIT 1")[0] as { body: string }).body;
      expect(body, zone).toMatch(untilUs(zone)); expect(body).not.toContain("(UTC)");
      const l = elinks(w)["ann@sample.example"]!;
      const v = await w.h.call("POST", `/api/v/${w.slug}/elections/${w.eid}/signing/view`, { token: l.token });
      expect(v.json.deadlineText).toMatch(chicago ? /^[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2} (AM|PM) CST$/ : /^[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2} (AM|PM) UTC\+05:30$/);
    }
  });
});

describe("the e-mails of the minutes (reading link and signing link) name the zone of the list, never (UTC)", () => {
  const RULE = { circulateDays: 14, signRoles: ["chair", "secretary"], signThreshold: 2 };
  const BODY = "Minutes of the annual meeting.\n\nPresent: 3 members. The budget was approved by 3 votes to 0.\n\nThe meeting closed.";
  async function closedWithDraft(w: W) {
    const m = await decidedMeeting(w);
    ok(await w.h.call("PUT", `${w.base}/minutes-rules/annual`, RULE, w.jar), 200);
    w.h.clock.now = START + 3 * 3_600_000;
    ok(await w.h.call("POST", `${w.base}/${m.mid}/close`, {}, w.jar), 200);
    const d = ok(await w.h.call("POST", `${w.base}/${m.mid}/minutes`, { body: BODY, source: "human" }, w.jar), 201).minutes;
    return { mid: m.mid, id: d.id as string };
  }
  test("the reading link and the signing link", async () => {
    for (const [zone, chicago] of [["UTC+05:30", false], ["CST", true]] as const) {
      const w = await world(); const { mid, id } = await closedWithDraft(w); if (chicago) toChicago(w.h.raw);
      ok(await w.h.call("POST", `${w.base}/${mid}/minutes/${id}/signing`, { deadline: "2026-12-12T18:00" }, w.jar), 201);
      ok(await w.h.call("POST", `${w.base}/${mid}/minutes/${id}/circulate`, {}, w.jar), 201);
      const sign = bodyOf(w.h, "sign-minutes"), read = bodyOf(w.h, "minutes-circulate");
      for (const [what, b] of [["sign", sign], ["read", read]] as const) { expect(b, zone + " " + what).toMatch(untilUs(zone)); expect(b).not.toContain("(UTC)"); }
      void mq;
    }
  });
});

describe("a list made with no country is a United States list with a named zone (never India and 330 minutes)", () => {
  test("no country sent: United States, America/New_York, a negative number of minutes next to the name", async () => {
    const h = await makeHarness(); const jar = await h.staff("organizer@sample.example");
    const c = await h.call("POST", "/api/lists", { name: "Sample Oaks HOA", kind: "HOA", regNo: "X-1", ruleCode: 4 }, jar);
    expect(c.status).toBe(201);
    const row = h.raw.query("SELECT country, tz_name, tz_offset_min FROM societies WHERE id = ?").get(c.json.list.id) as { country: string; tz_name: string; tz_offset_min: number };
    expect(row.country).toBe("United States"); expect(row.tz_name).toBe("America/New_York"); expect(row.tz_offset_min).toBeLessThan(0);
  });
  test("a country that is sent is kept as it is (India keeps its fixed number, no name)", async () => {
    const h = await makeHarness(); await newList(h);
    const row = h.raw.query("SELECT country, tz_name, tz_offset_min FROM societies").get() as { country: string; tz_name: string | null; tz_offset_min: number };
    expect(row).toEqual({ country: "India", tz_name: null, tz_offset_min: 330 });
  });
});

describe("a bad time zone sent with an unchanged closing time is a 400 (bad_tz), never a 500 (audit A)", () => {
  test("a name that is not a zone, a text for the minutes, and a number out of range", async () => {
    const h = await makeHarness(); const { jar, sid } = await newList(h, { extra: { country: "United States", state: "Texas", kind: "HOA", tzName: CHI } });
    expect((await h.call("PATCH", `/api/lists/${sid}`, { cutoff: "2026-11-15T18:00" }, jar)).status).toBe(200);
    const same = (await h.call("GET", `/api/lists/${sid}`, undefined, jar)).json.list.cutoffLocal as string;
    expect(same).toBe("2026-11-15T18:00");
    const before = h.raw.query("SELECT tz_name, tz_offset_min, cutoff_at FROM societies WHERE id = ?").get(sid);
    for (const bad of [{ tzName: "Mars/Olympus" }, { tzOffsetMin: "abc" }, { tzOffsetMin: 99999 }, { tzOffsetMin: 1.5 }, { tzName: 5 }, { tzName: null, tzOffsetMin: "abc" }]) {
      const r = await h.call("PATCH", `/api/lists/${sid}`, { cutoff: same, ...bad }, jar);
      expect([JSON.stringify(bad), r.status, r.json.code]).toEqual([JSON.stringify(bad), 400, "bad_tz"]);
    }
    expect(h.raw.query("SELECT tz_name, tz_offset_min, cutoff_at FROM societies WHERE id = ?").get(sid)).toEqual(before as never); // nothing was changed
    // a good zone with the same closing time still works, and is read in that zone
    const good = await h.call("PATCH", `/api/lists/${sid}`, { cutoff: same, tzName: "America/Denver" }, jar);
    expect(good.status).toBe(200); expect(good.json.list.tzName).toBe("America/Denver");
  });
});

describe("the page scripts", () => {
  const sign = readFileSync("public/assets/sign.js", "utf8"), ui = readFileSync("public/assets/ui.js", "utf8");
  test("the signer's page shows the server's words for a time and never builds a day-month-year date", () => {
    expect(sign).toContain("v.deadlineText"); expect(sign).toContain("v.startsAtText");
    expect(sign).not.toMatch(/\$\{m\[3\]\}-\$\{m\[2\]\}-\$\{m\[1\]\}/);
  });
  test("VL.fmtDate writes the day without a zero, the time 12-hour and the zone, in the list's zone when a page sets one", () => {
    const win: any = {}; const g: any = globalThis;
    const saved = { Element: g.Element, document: g.document };
    g.Element = class { append() { /* stub */ } }; g.document = {};
    try { new Function("window", ui)(win); } finally { g.Element = saved.Element; g.document = saved.document; }
    const ms = Date.UTC(2026, 11, 5, 0, 0);                       // midnight UTC = 6:00 PM on Dec 4 in Chicago
    expect(win.VL.fmtDate(ms, CHI)).toBe("Dec 4, 2026, 6:00 PM CST");
    win.VL.zone = "America/Los_Angeles"; expect(win.VL.fmtDate(ms)).toBe("Dec 4, 2026, 4:00 PM PST");
    expect(win.VL.fmtDate(0)).toBe(""); expect(win.VL.fmtDate(ms, "Mars/Olympus")).toMatch(/^[A-Z][a-z]{2} \d{1,2}, 20\d\d, \d{1,2}:\d\d (AM|PM) /); // a bad zone never throws
  });
});

describe("round 3: calendar days, the minutes deadline sentences and the election schedule zone", () => {
  const load = () => {
    const win: any = {}; const g: any = globalThis; const saved = { Element: g.Element, document: g.document };
    g.Element = class { append() { /* stub */ } }; g.document = {};
    try { new Function("window", readFileSync("public/assets/ui.js", "utf8"))(win); } finally { g.Element = saved.Element; g.document = saved.document; }
    return win.VL;
  };
  test("VL.fmtDay writes Dec 5, 2026 (no zero, never shifted by the browser's zone); a value that is not a day is shown as it came", () => {
    const VL = load();
    expect(VL.fmtDay("2026-12-05")).toBe("Dec 5, 2026"); expect(VL.fmtDay("2026-12-10")).toBe("Dec 10, 2026"); expect(VL.fmtDay("2027-01-01")).toBe("Jan 1, 2027");
    expect(VL.fmtDay("")).toBe(""); expect(VL.fmtDay(undefined)).toBe(""); expect(VL.fmtDay("soon")).toBe("soon");
  });
  test("the proxy screens use VL.fmtDay for Form dated, counts until and the two table columns", () => {
    const v = readFileSync("public/assets/proxy-voter.js", "utf8"), o = readFileSync("public/assets/proxy-organizer.js", "utf8");
    expect(v).toContain("Form dated ${window.VL.fmtDay(p.appointedOn)}; counts until ${window.VL.fmtDay(p.expiresOn)}.");
    expect(v).toContain("until ${window.VL.fmtDay(p.expiresOn)}.");
    expect(o).toContain("window.VL.fmtDay(p.appointedOn)"); expect(o).toContain("window.VL.fmtDay(p.expiresOn)");
  });
  test("the election schedule names the short zone of each day (CST in November, an older list UTC+05:30), beside the unchanged schedule", async () => {
    for (const [zone, chicago] of [["UTC+05:30", false], ["CST", true]] as const) {
      const w = await counted(); if (chicago) toChicago(w.h.raw);
      const j = eok(await w.h.call("GET", staffUrl(w), undefined, w.jar), 200); const e = j;
      expect(e.scheduleZones).toEqual({ nominationsOpen: zone, nominationsClose: zone, withdrawalClose: zone, votingOpen: zone, votingClose: zone });
      expect(e.schedule.votingOpen).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/);
    }
  });
});

describe("round 3: the minutes deadline sentences write US days, and the day that is stored stays ISO", () => {
  const T = 330, at = (y: number, mo: number, d: number, h = 6) => Date.UTC(y, mo - 1, d, h, 0);
  test("due, due today, overdue, circulated on time and circulated late", async () => {
    const { circulationDeadline } = await import("../src/meeting-minutes-sign");
    const dl = (firstSentAt: number | null, now: number) => circulationDeadline({ days: 5, endMs: at(2026, 12, 5), firstSentAt, now, tz: T }) as any;
    const due = dl(null, at(2026, 12, 5)); expect(due.due).toBe("2026-12-10"); expect(due.text).toContain("Due on Dec 10, 2026, in 5 days.");
    expect(dl(null, at(2026, 12, 10)).text).toContain("Due today, Dec 10, 2026.");
    expect(dl(null, at(2026, 12, 15)).text).toContain("It was due on Dec 10, 2026, 5 days ago.");
    expect(dl(at(2026, 12, 8), at(2026, 12, 9)).text).toContain("Circulated on Dec 8, 2026, on or before the due date Dec 10, 2026.");
    expect(dl(at(2026, 12, 12), at(2026, 12, 13)).text).toContain("Circulated on Dec 12, 2026, 2 days after the due date Dec 10, 2026.");
    for (const x of [due, dl(null, at(2026, 12, 15)), dl(at(2026, 12, 8), at(2026, 12, 9))]) expect(x.text).not.toMatch(/\d{4}-\d\d-\d\d/);
  });
});

describe("round 3 (audit A): saving a list with the same country does not reset its zone", () => {
  test("a Chicago list that is saved again with country United States and no zone keeps America/Chicago; a real change of country still sets the default zone", async () => {
    const h = await makeHarness(); const { jar, sid } = await newList(h, { extra: { country: "United States", state: "Texas", kind: "HOA", tzName: CHI } });
    const row = () => h.raw.query("SELECT country, tz_name, tz_offset_min FROM societies WHERE id = ?").get(sid) as { country: string; tz_name: string | null; tz_offset_min: number };
    expect(row()).toMatchObject({ country: "United States", tz_name: CHI, tz_offset_min: -360 });
    expect((await h.call("PATCH", `/api/lists/${sid}`, { country: "United States", state: "Texas" }, jar)).status).toBe(200);
    expect(row()).toMatchObject({ country: "United States", tz_name: CHI, tz_offset_min: -360 });   // unchanged: the form sends the country with every save
    expect((await h.call("PATCH", `/api/lists/${sid}`, { country: "India" }, jar)).status).toBe(200);
    expect(row()).toMatchObject({ country: "India", tz_name: null, tz_offset_min: 330 });          // a real change of country: that country's own zone
    expect((await h.call("PATCH", `/api/lists/${sid}`, { country: "United States" }, jar)).status).toBe(200);
    expect(row()).toMatchObject({ country: "United States", tz_name: "America/New_York" });        // and back: the default US zone
  });
});
