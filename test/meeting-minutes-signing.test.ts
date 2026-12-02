// Meetings, MT-7 (first slice, 0.24.0): minutes are circulated to the members, signed by named signing roles, approved at the next meeting, then frozen.
// Every clock is fixed (the harness clock). Each guard is proved by a planted variant without it (falsifiability): the database triggers are dropped and the same step then goes wrong.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { MSG } from "../src/meeting-messages";
import { CIRC_BATCH, circulationDeadline, dayText, localDay } from "../src/meeting-minutes-sign";
import { makeHarness, newList } from "./harness";
import { START, decidedMeeting, ok, one, q, world, type W } from "./meeting-signing-world";

const IST = 330, HOUR = 3_600_000, DAY = 86_400_000;
const BODY = "Minutes of the annual meeting.\n\nPresent: 3 members. The budget was approved by 3 votes to 0.\n\nThe meeting closed.";
const RULE = { circulateDays: 14, signRoles: ["chair", "secretary"], signThreshold: 2 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A closed meeting (one decided motion, chair and secretary named), with the rule of the minutes typed (or none), at a fixed time. */
async function closed(w: W, rule: object | null = RULE) {
  const m = await decidedMeeting(w);
  if (rule) ok(await w.h.call("PUT", `${w.base}/minutes-rules/annual`, rule, w.jar), 200);
  w.h.clock.now = START + 3 * HOUR;
  ok(await w.h.call("POST", `${w.base}/${m.mid}/close`, {}, w.jar), 200);
  return m.mid;
}
/** Move the fixed clock and sign the Organizer in again (a sign-in does not last across days). */
const at = async (w: W, ms: number) => { w.h.clock.now = ms; w.jar.vl = (await w.h.staff("organizer@sample.example")).vl; w.coJar.vl = (await w.h.staff("co@sample.example")).vl; };
const draft = async (w: W, mid: string, body = BODY, extra: Record<string, unknown> = {}, jar = w.jar) => ok(await w.h.call("POST", `${w.base}/${mid}/minutes`, { body, source: "human", ...extra }, jar), 201).minutes;
const correct = (w: W, mid: string, body: string) => w.h.call("POST", `${w.base}/${mid}/minutes`, { body, source: "human", reason: "Corrected the count of votes." }, w.jar);
const mins = async (w: W, mid: string, jar = w.jar) => ok(await w.h.call("GET", `${w.base}/${mid}/minutes`, undefined, jar), 200);
const circulate = (w: W, mid: string, id: string, jar = w.jar) => w.h.call("POST", `${w.base}/${mid}/minutes/${id}/circulate`, {}, jar);
const askSign = (w: W, mid: string, id: string, o: Record<string, unknown> = {}, jar = w.jar) => w.h.call("POST", `${w.base}/${mid}/minutes/${id}/signing`, { deadline: "2026-12-12T18:00", ...o }, jar);
const approve = (w: W, mid: string, id: string, inMeeting: string, jar = w.jar) => w.h.call("POST", `${w.base}/${mid}/minutes/${id}/approve`, { approvedInMeetingId: inMeeting }, jar);
/** A later meeting that has started (the one that approves the minutes). */
async function later(w: W) {
  const id = ok(await w.h.call("POST", w.base, { title: "Next general meeting", type: "annual", startsAt: "2027-01-20T18:00", place: "Club house", mode: "in_person", visibility: "private" }, w.jar), 201).meeting.id as string;
  w.h.raw.query("UPDATE mtg_meetings SET status = 'open' WHERE id = ?").run(id);
  return id;
}
const signMails = (w: W) => { const out: Record<string, { link: string; code: string; token: string }> = {}; for (const r of q(w.h, "SELECT to_addr, body FROM mail_outbox WHERE kind = 'sign-minutes' ORDER BY id")) { const link = /Personal link: (\S+)/.exec(r.body)![1]!; out[r.to_addr] = { link, code: /Six-digit code: (\d{6})/.exec(r.body)![1]!, token: new URL(link).searchParams.get("t")! }; } return out; };
const readMails = (w: W) => q(w.h, "SELECT to_addr, body FROM mail_outbox WHERE kind = 'minutes-circulate' ORDER BY id").map((r) => { const link = /Link to the minutes: (\S+)/.exec(r.body)![1]!; return { to: r.to_addr as string, link, token: new URL(link).searchParams.get("t")! }; });
const sign = (w: W, mid: string, kind: "sign" | "decline", who: string, o: Record<string, unknown> = {}, slug = w.slug) => { const l = signMails(w)[who]!; return w.h.call("POST", `/api/v/${slug}/meetings/${mid}/minutes-signing/${kind}`, { token: l.token, code: l.code, email: who, ...(kind === "decline" ? { reason: "The vote count is not what was said." } : {}), ...o }); };
const sview = (w: W, mid: string, who: string, slug = w.slug) => w.h.call("POST", `/api/v/${slug}/meetings/${mid}/minutes-signing/view`, { token: signMails(w)[who]!.token });
const rview = (w: W, mid: string, token: string, slug = w.slug) => w.h.call("POST", `/api/v/${slug}/meetings/${mid}/minutes-read/view`, { token });
const sstatus = async (w: W, mid: string, id: string) => ok(await w.h.call("GET", `${w.base}/${mid}/minutes/${id}/signing`, undefined, w.jar), 200).signing;
const count = (w: W, t: string) => q(w.h, `SELECT COUNT(*) AS n FROM ${t}`)[0].n as number;
const MIGRATION = readFileSync("migrations/0030_meeting_minutes_circulation_signing.sql", "utf8");
const MIGRATION_31 = readFileSync("migrations/0031_meeting_minutes_rule_in_force.sql", "utf8"); // 0.26.0: one new trigger, and two of 0030 replaced under the same names
const TRIGGERS = [...new Set([...(MIGRATION + MIGRATION_31).matchAll(/CREATE TRIGGER (\w+)/g)].map((x) => x[1]!))];
const drop = (w: W, ...names: string[]) => { for (const n of names) w.h.raw.exec(`DROP TRIGGER ${n}`); };

describe("MT-7: the deadline to circulate (pure, fixed clocks)", () => {
  const at = (y: number, mo: number, d: number, h = 12, mi = 0) => Date.UTC(y, mo - 1, d, h, mi);
  const dl = (days: number | null, endMs: number | null, now: number, tz = IST, firstSentAt: number | null = null) => circulationDeadline({ days, endMs, now, tz, firstSentAt }) as any;
  test("no number typed: no deadline, nothing is shown, nothing is invented", () => { expect(dl(null, at(2026, 12, 5), at(2027, 1, 1))).toBeNull(); });
  test("month ends, a leap year and the year end are counted on dates", () => {
    expect(dl(30, at(2026, 1, 31, 6), at(2026, 1, 31, 6)).due).toBe("2026-03-02");
    expect(dl(1, at(2027, 2, 28, 6), at(2027, 2, 28, 6)).due).toBe("2027-03-01");
    expect(dl(1, at(2028, 2, 28, 6), at(2028, 2, 28, 6)).due).toBe("2028-02-29");
    expect(dl(2, at(2028, 2, 28, 6), at(2028, 2, 28, 6)).due).toBe("2028-03-01");
    expect(dl(1, at(2026, 12, 31, 6), at(2026, 12, 31, 6)).due).toBe("2027-01-01");
    expect(dl(0, at(2026, 12, 5, 6), at(2026, 12, 5, 6)).due).toBe("2026-12-05");
    expect(dl(365, at(2026, 12, 5, 6), at(2026, 12, 5, 6)).due).toBe("2027-12-05");
  });
  test("the date is the date of the list's own time zone (IST is 5:30 ahead of UTC): a meeting that ends at 20:00 UTC on 31 March ended on 1 April in India", () => {
    const end = at(2026, 3, 31, 20, 0);
    expect(dl(10, end, end, IST).due).toBe("2026-04-11");
    expect(dl(10, end, end, 0).due).toBe("2026-04-10");
    expect(dl(10, at(2026, 3, 31, 18, 29), end, IST).due).toBe("2026-04-10"); // 23:59 IST on 31 March is still 31 March
    expect(dl(10, at(2026, 3, 31, 18, 30), end, IST).due).toBe("2026-04-11"); // 00:00 IST on 1 April
    expect(dayText(localDay(at(2026, 3, 31, 18, 30), IST))).toBe("2026-04-01");
  });
  test("due, due today, overdue; the whole due day is allowed (late on the due day is not late)", () => {
    const end = at(2026, 12, 5, 12, 30); // 18:00 IST, 5 December
    expect(dl(14, end, at(2026, 12, 6, 0)).state).toBe("due"); expect(dl(14, end, at(2026, 12, 6, 0)).daysLeft).toBe(13);
    expect(dl(14, end, at(2026, 12, 19, 18, 29)).state).toBe("due_today"); // 23:59 IST on 19 December
    expect(dl(14, end, at(2026, 12, 19, 18, 30)).state).toBe("overdue"); expect(dl(14, end, at(2026, 12, 19, 18, 30)).daysLate).toBe(1); // 00:00 IST on 20 December
    expect(dl(14, end, at(2027, 1, 3, 12)).daysLate).toBe(15);
    expect(dl(14, null, at(2027, 1, 3, 12))).toMatchObject({ state: "not_closed", due: null });
  });
  test("once circulated it says when, and whether that was on time; the words say verify with a local lawyer and never 'your'", () => {
    const end = at(2026, 12, 5, 12, 30);
    expect(dl(14, end, at(2027, 2, 1), IST, at(2026, 12, 19, 18, 29))).toMatchObject({ state: "circulated_on_time", due: "2026-12-19" });
    expect(dl(14, end, at(2027, 2, 1), IST, at(2026, 12, 19, 18, 30))).toMatchObject({ state: "circulated_late", daysLate: 1 });
    for (const x of [dl(14, end, end), dl(14, end, at(2027, 1, 3)), dl(14, null, end), dl(14, end, at(2027, 2, 1), IST, end)]) { expect(x.text).toContain("Verify with a local lawyer"); expect(x.text).not.toMatch(/\b(my|mine|your|yours)\b/i); }
  });
  test("the code carries no law number: the days come only from the rule typed", () => {
    for (const f of ["src/meeting-minutes-sign.ts", "migrations/0030_meeting_minutes_circulation_signing.sql"]) expect(readFileSync(f, "utf8")).not.toMatch(/\b(30|45|60|90)\s*days\b|\bsection\s+\d+|\bact\s+of\s+\d{4}/i);
  });
});

describe("MT-7: the rule and the deadline on the Minutes step", () => {
  test("only the Organizer types the rule; every number is optional; bad values are refused with a plain reason; the answer says verify with a local lawyer", async () => {
    const w = await world(); const put = (b: unknown, jar = w.jar, t = "annual") => w.h.call("PUT", `${w.base}/minutes-rules/${t}`, b, jar);
    expect((await put(RULE, w.coJar)).status).toBe(403);
    for (const bad of [{ circulateDays: 366 }, { circulateDays: -1 }, { circulateDays: "x" }, { circulateDays: 1.5 }, { signRoles: ["observer"], signThreshold: 1 }, { signRoles: ["chair", "chair"], signThreshold: 1 }, { signRoles: ["chair"] }, { signThreshold: 2 }, { signRoles: ["chair"], signThreshold: 11 }]) {
      const r = await put(bad); expect(r.status, JSON.stringify(bad)).toBe(400); expect(JSON.stringify(r.json)).not.toMatch(/\b(my|mine|your|yours)\b/i);
    }
    expect((await put(RULE, w.jar, "nonsense")).status).toBe(400);
    const r = ok(await put(RULE), 200).rule; expect(r).toMatchObject({ set: true, circulateDays: 14, signThreshold: 2, signRoles: [{ role: "chair", roleText: "Chair" }, { role: "secretary", roleText: "Secretary" }] }); expect(r.lawyer).toContain("verify with a local lawyer");
    expect(ok(await put({}), 200).rule).toMatchObject({ set: true, circulateDays: null, signThreshold: null, signRoles: [] }); // everything empty: no deadline, no signing
    const all = ok(await w.h.call("GET", `${w.base}/minutes-rules`, undefined, w.jar), 200).rules; expect(all.map((x: any) => x.type)).toEqual(["annual", "special", "committee", "emergency"]); expect(all[0].set).toBe(true); expect(all[1].set).toBe(false);
    expect(q(w.h, "SELECT type FROM audit_entries WHERE type = 'minutes.rule_set'").length).toBe(2);
  });

  test("with a rule the deadline is shown honestly from the end of the meeting; with no rule nothing is shown and the answer has exactly the shape it had", async () => {
    const w = await world(); const mid = await closed(w, null);
    await draft(w, mid);
    expect(Object.keys(await mins(w, mid)).sort()).toEqual(["approved", "latest", "versions"]);
    ok(await w.h.call("PUT", `${w.base}/minutes-rules/annual`, { circulateDays: 14 }, w.jar), 200);
    let c = (await mins(w, mid)).circulation; // the meeting closed at 3 hours after the start: 5 December, 21:30 IST
    expect(c.deadline).toMatchObject({ days: 14, due: "2026-12-19", state: "due", daysLeft: 14 });
    await at(w, Date.UTC(2026, 11, 19, 12)); c = (await mins(w, mid)).circulation; expect(c.deadline.state).toBe("due_today");
    await at(w, Date.UTC(2026, 11, 22, 12)); c = (await mins(w, mid)).circulation; expect(c.deadline).toMatchObject({ state: "overdue", daysLate: 3 }); expect(c.deadline.text).toContain("Verify with a local lawyer");
    expect((await mins(w, mid)).signing).toBeUndefined(); // no signing asked for: no part about it
    ok(await w.h.call("PUT", `${w.base}/minutes-rules/annual`, {}, w.jar), 200); expect((await mins(w, mid)).circulation).toBeUndefined(); // days removed: nothing shown
  });

  test("a deadline is not shown before the meeting has closed, and the minutes cannot be written or circulated before then", async () => {
    const w = await world(); const m = await decidedMeeting(w);
    ok(await w.h.call("PUT", `${w.base}/minutes-rules/annual`, RULE, w.jar), 200);
    expect((await mins(w, m.mid)).circulation).toBeUndefined();
    const r = await circulate(w, m.mid, "min_none"); expect([404, 409]).toContain(r.status);
  });
});

describe("MT-7: circulation to the members", () => {
  test("a draft goes to every member with an email address, once; a repeat sends nothing; the mail has only a link to these minutes", async () => {
    const w = await world(); const mid = await closed(w); const d = await draft(w, mid);
    const r = ok(await circulate(w, mid, d.id), 201);
    expect(r).toMatchObject({ sent: 4, failed: 0 }); expect(r.circulation).toMatchObject({ entitled: 4, sent: 4, left: 0, perPress: CIRC_BATCH });
    expect(r.circulation.deadline).toMatchObject({ state: "circulated_on_time" });
    const mails = readMails(w); expect(mails.length).toBe(4); expect(new Set(mails.map((x) => x.to)).size).toBe(4);
    for (const x of mails) { expect(x.link).toContain(`/sign/${w.slug}/minutes-read/${mid}?t=`); expect(x.token.length).toBeGreaterThanOrEqual(30); }
    const body = q(w.h, "SELECT body FROM mail_outbox WHERE kind = 'minutes-circulate' LIMIT 1")[0].body as string;
    expect(body).not.toContain("budget"); expect(body).not.toMatch(/\b(my|mine|your|yours)\b/i); expect(body).not.toContain("Six-digit"); // the text of the minutes is not in the mail
    const again = await circulate(w, mid, d.id); expect(again.status).toBe(409); expect(again.json).toEqual({ error: MSG.minAllSent, code: "all_sent" });
    expect(count(w, "mail_outbox WHERE kind = 'minutes-circulate'")).toBe(4); expect(count(w, "mtg_minutes_recipients")).toBe(4);
    expect((await circulate(w, mid, d.id, w.coJar)).status).toBe(403);
    expect(one(w.h, "SELECT type, entry_json FROM audit_entries WHERE type = 'minutes.circulated'").entry_json).not.toContain("sample.example");
  });

  test("a new version is a new send: it goes to the same people again, each once; an old version is refused", async () => {
    const w = await world(); const mid = await closed(w); const d1 = await draft(w, mid); ok(await circulate(w, mid, d1.id), 201);
    const d2 = ok(await correct(w, mid, BODY + "\n\nCorrected: the vote was 3 to 0."), 201).minutes;
    expect((await circulate(w, mid, d1.id)).json.code).toBe("not_latest");
    ok(await circulate(w, mid, d2.id), 201); expect(count(w, "mtg_minutes_recipients")).toBe(8); expect((await circulate(w, mid, d2.id)).json.code).toBe("all_sent");
  });

  test("two presses at the same moment: nobody is sent the same version twice", async () => {
    for (const delay of [0, 2, 6]) {
      const w = await world(); const mid = await closed(w); const d = await draft(w, mid);
      const rs = await Promise.all([circulate(w, mid, d.id), sleep(delay).then(() => circulate(w, mid, d.id))]);
      for (const r of rs) expect([201, 409]).toContain(r.status);
      expect(count(w, "mtg_minutes_recipients")).toBe(4); expect(count(w, "mail_outbox WHERE kind = 'minutes-circulate'")).toBe(4);
      expect(q(w.h, "SELECT to_addr, COUNT(*) AS n FROM mail_outbox WHERE kind = 'minutes-circulate' GROUP BY to_addr").every((x) => x.n === 1)).toBe(true);
    }
  });

  test("rate limited: a fifth press within the hour is refused, and a press sends at most one batch; mail is switched off with the other Meetings mail", async () => {
    const w = await world(); const mid = await closed(w); const d = await draft(w, mid);
    for (let i = 0; i < 4; i++) w.h.raw.query("INSERT INTO rate_hits (k, ts) VALUES (?, ?)").run(`min-circ:${w.sid}`, w.h.clock.now);
    const r = await circulate(w, mid, d.id); expect(r.status).toBe(429); expect(count(w, "mtg_minutes_recipients")).toBe(0); expect(count(w, "mail_outbox WHERE kind = 'minutes-circulate'")).toBe(0);
    expect(CIRC_BATCH).toBeLessThanOrEqual(25);
    const off = await makeHarness({ MEETINGS_ENABLED: "0" }); const x = await off.call("POST", "/api/lists/soc_x/meetings/mtg_x/minutes/min_x/circulate", {}); expect(x.status).toBe(404);
    expect(q(w.h, "SELECT 1 FROM mail_outbox WHERE kind = 'minutes-circulate'").length).toBe(0);
  });

  test("a mail that cannot be sent is kept as not sent; asking again sends only those, with a fresh link, and the old link stops working", async () => {
    const w = await world(); const mid = await closed(w); const d = await draft(w, mid);
    w.h.env.TEST_MODE = "0"; const r1 = ok(await circulate(w, mid, d.id), 201); w.h.env.TEST_MODE = "1";
    expect(r1).toMatchObject({ sent: 0, failed: 4, notice: MSG.minCircMailTrouble });
    const old = q(w.h, "SELECT token_hash FROM mtg_minutes_recipients ORDER BY id").map((x) => x.token_hash);
    const r2 = ok(await circulate(w, mid, d.id), 201); expect(r2).toMatchObject({ sent: 4, failed: 0 });
    expect(q(w.h, "SELECT token_hash FROM mtg_minutes_recipients ORDER BY id").map((x) => x.token_hash).some((h) => old.includes(h))).toBe(false);
    expect(count(w, "mail_outbox WHERE kind = 'minutes-circulate' AND status = 'queued'")).toBe(4);
    expect((await circulate(w, mid, d.id)).json.code).toBe("all_sent");
  });

  test("the reader's link shows only these minutes: no email address, no name, no code, no other link, no action item; never cached; the same for another list or meeting as for no link", async () => {
    const w = await world(); const mid = await closed(w); const d = await draft(w, mid);
    ok(await w.h.call("POST", `${w.base}/${mid}/actions`, { text: "Fix the gate before March", ownerName: "Mr Gate Owner", ownerEmail: "gate.owner@sample.example", dueDate: "2027-03-01" }, w.jar), 201);
    ok(await askSign(w, mid, d.id), 201);
    ok(await circulate(w, mid, d.id), 201);
    const t = readMails(w)[0]!; const v = await rview(w, mid, t.token); expect(v.status).toBe(200);
    expect(v.headers.get("cache-control")).toBe("no-store"); expect(v.headers.get("referrer-policy")).toBe("no-referrer"); expect(v.headers.get("x-content-type-options")).toBe("nosniff");
    expect(v.json).toMatchObject({ state: "open", meeting: { number: 1, title: "Annual meeting", type: "annual" }, minutes: { version: 1, body: d.body, status: "draft", fingerprint: d.fingerprint }, signing: { needed: 2, signed: 0 } });
    const shown = JSON.stringify(v.json);
    const forbidden = [...q(w.h, "SELECT email FROM voters").map((x) => x.email), ...q(w.h, "SELECT name FROM voters").map((x) => x.name), ...q(w.h, "SELECT email, name FROM mtg_people").flatMap((x) => [x.email, x.name]), "gate.owner", "Mr Gate Owner", "Fix the gate",
      ...Object.values(signMails(w)).flatMap((x) => [x.token, x.code]), ...readMails(w).map((x) => x.token), ...q(w.h, "SELECT token_hash FROM mtg_minutes_recipients").map((x) => x.token_hash), ...q(w.h, "SELECT token_hash FROM mtg_msign_invitations").map((x) => x.token_hash), "sample.example", "Counter One"];
    for (const f of forbidden) expect(shown.includes(f), String(f).slice(0, 14)).toBe(false);
    const keys = new Set<string>(); const walk = (x: any) => { if (Array.isArray(x)) x.forEach(walk); else if (x && typeof x === "object") for (const [k, y] of Object.entries(x)) { keys.add(k); walk(y); } }; walk(v.json);
    expect([...keys].sort()).toEqual(["body", "fingerprint", "meeting", "minutes", "needed", "number", "signed", "signing", "sourceText", "startsAtLocal", "startsAtText", "state", "status", "text", "title", "type", "version", "words"]);
    // a link that is wrong, from another meeting, or from another list: the same answer as no link
    const nope = await rview(w, mid, "x".repeat(40)); expect(nope.status).toBe(404);
    const m2 = ok(await w.h.call("POST", w.base, { title: "Second", type: "annual", startsAt: "2027-02-20T18:00", place: "Club house", mode: "in_person", visibility: "private" }, w.jar), 201).meeting.id;
    const other = await rview(w, m2, t.token); expect(other.status).toBe(404); expect(other.json).toEqual(nope.json);
    const b = await newList(w.h, { email: "second@sample.example" }); const cross = await w.h.call("POST", `/api/v/${b.slug}/meetings/${mid}/minutes-read/view`, { token: t.token }); expect([404, 410]).toContain(cross.status); expect(JSON.stringify(cross.json)).not.toContain(d.body.slice(0, 20));
    expect((await w.h.call("POST", `/api/v/${w.slug}/meetings/${mid}/minutes-read/view`, {})).status).toBe(400);
    expect((await w.h.call("POST", `/api/v/${w.slug}/meetings/${mid}/minutes-read/view`, { token: "t".repeat(101) })).status).toBe(400);
  });

  test("the link runs out after its days; a newer version is said to be newer; after approval it says so and the text stays the one that was approved", async () => {
    const w = await world(); const mid = await closed(w, { circulateDays: 14 }); const d = await draft(w, mid); ok(await circulate(w, mid, d.id), 201);
    const t = readMails(w)[0]!.token;
    ok(await correct(w, mid, BODY + "\n\nCorrected."), 201); const v = await rview(w, mid, t); expect(v.json.text).toContain(MSG.minViewNewer); expect(v.json.minutes.version).toBe(1); expect(v.json.minutes.body).not.toContain("Corrected.");
    await at(w, w.h.clock.now + 31 * DAY); const e = await rview(w, mid, t); expect(e.json).toMatchObject({ state: "expired", text: MSG.minViewExpired }); expect(JSON.stringify(e.json)).not.toContain("budget");
  });

  test("an AI draft is circulated only after a person accepted it; approved minutes are never circulated", async () => {
    const w = await world(); const mid = await closed(w, null); const d = ok(await w.h.call("POST", `${w.base}/${mid}/minutes`, { body: BODY, source: "ai" }, w.jar), 201).minutes;
    expect((await circulate(w, mid, d.id)).json.code).toBe("need_accept"); expect(count(w, "mtg_minutes_recipients")).toBe(0);
    ok(await w.h.call("POST", `${w.base}/${mid}/minutes/${d.id}/accept`, {}, w.jar), 200); ok(await circulate(w, mid, d.id), 201);
    const l = await later(w); ok(await approve(w, mid, d.id, l), 200);
    expect((await circulate(w, mid, d.id)).json.code).toBe("done"); expect(() => w.h.raw.query("INSERT INTO mtg_minutes_recipients (society_id, meeting_id, minutes_id, voter_id, pid, token_hash, status, claimed_at, expires_at, at) VALUES (?, ?, ?, 'v', 'p', 'h', 'claimed', 1, 2, 1)").run(w.sid, mid, d.id)).toThrow(/draft/);
    const t = readMails(w)[0]!.token; expect((await rview(w, mid, t)).json).toMatchObject({ state: "approved", text: MSG.minViewApproved });
  });

  test("a copy that was sent is never changed or deleted by anything but the erase of the list", async () => {
    const w = await world(); const mid = await closed(w, null); const d = await draft(w, mid); ok(await circulate(w, mid, d.id), 201);
    expect(() => w.h.raw.query("UPDATE mtg_minutes_recipients SET status = 'failed'").run()).toThrow(/never sent again/);
    expect(() => w.h.raw.query("UPDATE mtg_minutes_recipients SET status = 'claimed', token_hash = 'z'").run()).toThrow(/never sent again/);
    expect(() => w.h.raw.query("DELETE FROM mtg_minutes_recipients").run()).toThrow(/append-only/);
    expect(() => w.h.raw.query("INSERT INTO mtg_minutes_recipients (society_id, meeting_id, minutes_id, voter_id, pid, token_hash, claimed_at, expires_at, at) SELECT society_id, meeting_id, minutes_id, voter_id, 'other', 'h2', 1, 2, 1 FROM mtg_minutes_recipients LIMIT 1").run()).toThrow(/UNIQUE/); // the same person for the same version, under another code
  });
});

describe("MT-7: signing blocks approval until the threshold of distinct signers", () => {
  test("no rule for signing: approval is exactly as before, with nothing about signing in the way", async () => {
    const w = await world(); const mid = await closed(w, { circulateDays: 14 }); const d = await draft(w, mid); const l = await later(w);
    expect((await askSign(w, mid, d.id)).json.code).toBe("no_rule");
    const r = ok(await approve(w, mid, d.id, l), 200); expect(r.minutes.status).toBe("approved");
  });

  test("with a rule: approval is refused with a plain reason and the count so far, until two different signers have signed this exact text; then it works and everything is frozen", async () => {
    const w = await world(); const mid = await closed(w); const d = await draft(w, mid); const l = await later(w);
    const r0 = await approve(w, mid, d.id, l); expect(r0.status).toBe(409); expect(r0.json.code).toBe("sign_needed"); expect(r0.json.error).toContain(MSG.minSignNeeded);
    expect((await askSign(w, mid, d.id, {}, w.coJar)).status).toBe(403);
    expect((await askSign(w, mid, d.id, { deadline: "2026-12-05T21:40" })).json.code).toBe("bad_deadline"); // less than an hour away
    const a = ok(await askSign(w, mid, d.id), 201); expect(a).toMatchObject({ mailed: 2, notMailed: 0 }); expect(a.signing).toMatchObject({ asked: true, state: "open", threshold: 2, askedCount: 2, fingerprint: d.fingerprint });
    expect(JSON.stringify(a)).not.toContain("sample.example");
    expect(Object.keys(signMails(w)).sort()).toEqual(["chair@sample.example", "secretary@sample.example"]);
    const view = await sview(w, mid, "chair@sample.example"); expect(view.json).toMatchObject({ state: "open", fingerprint: d.fingerprint, minutes: { version: 1, body: d.body } });
    expect(JSON.stringify(view.json)).not.toContain("sample.example"); expect(view.headers.get("cache-control")).toBe("no-store");
    const s1 = await sign(w, mid, "sign", "chair@sample.example"); expect(s1.status).toBe(200); expect(s1.json).toMatchObject({ ok: true, final: false });
    expect((await askSign(w, mid, d.id)).json.code).toBe("already_asked"); // one has answered and nothing changed: it is not replaced
    const r1 = await approve(w, mid, d.id, l); expect(r1.json.code).toBe("sign_needed"); expect(r1.json.error).toContain("So far 1 of 2");
    expect((await sign(w, mid, "sign", "chair@sample.example")).status).toBe(409); // the same person twice
    const s2 = await sign(w, mid, "sign", "secretary@sample.example"); expect(s2.json).toMatchObject({ ok: true, final: true });
    expect(await sstatus(w, mid, d.id)).toMatchObject({ state: "final", final: true, counts: { signed: 2 }, verification: { ok: true } });
    expect(one(w.h, "SELECT status FROM mtg_msign_requests WHERE status = 'FINAL'")).toBeTruthy();
    const ok2 = ok(await approve(w, mid, d.id, l), 200); expect(ok2.minutes.status).toBe("approved");
    // frozen together: the minutes, the requests, the signatures
    expect(() => w.h.raw.query("UPDATE mtg_minutes SET body = 'changed text of the minutes here'").run()).toThrow(/immutable/);
    expect(() => w.h.raw.query("DELETE FROM mtg_msign_rows").run()).toThrow(/append-only/);
    expect(() => w.h.raw.query("UPDATE mtg_msign_requests SET status = 'OPEN', row_count = row_count").run()).toThrow(/final exactly|immutable/);
    expect((await askSign(w, mid, d.id)).json.code).toBe("done"); expect((await circulate(w, mid, d.id)).json.code).toBe("done");
    expect((await sview(w, mid, "chair@sample.example")).json.state).toBe("used");
    expect(count(w, "mtg_msign_rows")).toBe(2); expect(q(w.h, "SELECT type FROM audit_entries WHERE type IN ('minutes.signed','minutes.sign_asked','minutes.approved') ORDER BY seq").map((x) => x.type)).toEqual(["minutes.sign_asked", "minutes.signed", "minutes.signed", "minutes.approved"]);
  });

  test("a threshold of one: one signature is enough; a decline does not count and is kept with its reason; the same person cannot be counted twice", async () => {
    const w = await world(); const mid = await closed(w, { signRoles: ["chair", "secretary"], signThreshold: 1 }); const d = await draft(w, mid); const l = await later(w);
    ok(await askSign(w, mid, d.id), 201);
    ok(await sign(w, mid, "decline", "chair@sample.example"), 200);
    expect((await approve(w, mid, d.id, l)).json.code).toBe("sign_needed");
    const st = await sstatus(w, mid, d.id); expect(st).toMatchObject({ counts: { signed: 0, declined: 1 } }); expect(st.signers.find((x: any) => x.state === "declined")).toMatchObject({ reason: "The vote count is not what was said." }); expect(st.signers.map((x: any) => x.label).sort()).toEqual(["Signer 1", "Signer 2"]);
    ok(await sign(w, mid, "sign", "secretary@sample.example"), 200); ok(await approve(w, mid, d.id, l), 200);
  });

  test("the signers are the people named in the roles of the rule; too few named people is refused; the roles chosen decide who is asked", async () => {
    const w = await world(); const mid = await closed(w, { signRoles: ["chair", "validated_by"], signThreshold: 2 }); const d = await draft(w, mid);
    expect((await askSign(w, mid, d.id)).json.code).toBe("no_people"); // nobody is named as 'validated by' yet
    ok(await w.h.call("POST", `${w.base}/${mid}/people`, { role: "validated_by", name: "Ms Validator Person", email: "validator@sample.example" }, w.jar), 201);
    ok(await askSign(w, mid, d.id), 201); expect(Object.keys(signMails(w)).sort()).toEqual(["chair@sample.example", "validator@sample.example"]);
  });

  test("the text changed after the request: nothing signed counts; a correction needs fresh signatures; the old version can no longer be approved", async () => {
    const w = await world(); const mid = await closed(w); const d1 = await draft(w, mid); const l = await later(w);
    ok(await askSign(w, mid, d1.id), 201); ok(await sign(w, mid, "sign", "chair@sample.example"), 200);
    const d2 = ok(await correct(w, mid, BODY + "\n\nCorrected: three votes for."), 201).minutes;
    expect(await sstatus(w, mid, d1.id)).toMatchObject({ stale: true, state: "stale", signersCounted: 0 });
    expect((await sview(w, mid, "secretary@sample.example")).json.state).toBe("stale"); expect(JSON.stringify((await sview(w, mid, "secretary@sample.example")).json)).not.toContain("budget");
    const late = await sign(w, mid, "sign", "secretary@sample.example"); expect(late.status).toBe(409); expect(late.json.code).toBe("sign_stale"); expect(late.json.error).toBe(MSG.minSignStale); expect(count(w, "mtg_msign_rows")).toBe(1);
    expect((await approve(w, mid, d1.id, l)).json.code).toBe("not_latest"); expect((await approve(w, mid, d2.id, l)).json.code).toBe("sign_needed");
    expect((await askSign(w, mid, d1.id)).json.code).toBe("not_latest");
    ok(await askSign(w, mid, d2.id), 201); // a fresh request for the new text (the first one had an answer, but it is out of date, so it is replaced)
    expect(count(w, "mtg_msign_requests")).toBe(2); expect(count(w, "mtg_msign_requests WHERE superseded_at IS NULL")).toBe(2); // the old text keeps its own request; the new text has one of its own
  });

  test("change and sign at the same moment: either the signature is taken before the new version (and approval of the new version still needs fresh signatures) or it is refused; never a signature on text that moved", async () => {
    let took = 0, refused = 0;
    for (const delay of [0, 2, 5, 10, 20, 40]) {
      const w = await world(); const mid = await closed(w); const d1 = await draft(w, mid); const l = await later(w);
      ok(await askSign(w, mid, d1.id), 201); ok(await sign(w, mid, "sign", "chair@sample.example"), 200);
      const [s, c] = await Promise.all([sign(w, mid, "sign", "secretary@sample.example"), sleep(delay).then(() => correct(w, mid, BODY + "\n\nCorrected in the same moment."))]);
      expect(c.status).toBe(201); // the new version is always written (a correction is never blocked by signing)
      const rows = count(w, "mtg_msign_rows"), seqOf = (t: string) => q(w.h, "SELECT seq FROM audit_entries WHERE type = ? ORDER BY seq DESC LIMIT 1", t)[0]?.seq as number;
      if (s.status === 200) { took++; expect(rows).toBe(2); expect(seqOf("minutes.signed")).toBeLessThan(seqOf("minutes.drafted")); expect(one(w.h, "SELECT status FROM mtg_msign_requests").status).toBe("FINAL"); }
      else { refused++; expect(s.status).toBe(409); expect(s.json.code).toBe("sign_stale"); expect(rows).toBe(1); expect(one(w.h, "SELECT status FROM mtg_msign_requests").status).toBe("OPEN"); }
      expect((await approve(w, mid, d1.id, l)).status).toBe(409); // version 1 is no longer the newest
      const v2 = (await mins(w, mid)).latest; expect((await approve(w, mid, v2.id, l)).json.code).toBe("sign_needed"); // the new text has no signatures of its own
      expect(count(w, "mtg_minutes WHERE status = 'approved'")).toBe(0);
    }
    expect(took + refused).toBe(6);
  });

  test("approval and a correction at the same moment: whatever wins, minutes that are approved were signed and unchanged", async () => {
    for (const delay of [0, 3, 8, 20]) {
      const w = await world(); const mid = await closed(w); const d1 = await draft(w, mid); const l = await later(w);
      ok(await askSign(w, mid, d1.id), 201); ok(await sign(w, mid, "sign", "chair@sample.example"), 200); ok(await sign(w, mid, "sign", "secretary@sample.example"), 200);
      const [a] = await Promise.all([approve(w, mid, d1.id, l), sleep(delay).then(() => correct(w, mid, BODY + "\n\nCorrected as it was approved."))]);
      const approved = q(w.h, "SELECT id, fingerprint FROM mtg_minutes WHERE status = 'approved'");
      if (a.status === 200) { expect(approved.length).toBe(1); expect(approved[0].fingerprint).toBe(d1.fingerprint); expect(one(w.h, "SELECT status FROM mtg_msign_requests").status).toBe("FINAL"); }
      else { expect(a.status).toBe(409); expect(approved.length).toBe(0); }
    }
  });

  test("another list: a link of this list's minutes does not work under another list, a meeting of this list is not found by the other list's team, and the other team cannot circulate or ask", async () => {
    const w = await world(); const mid = await closed(w); const d = await draft(w, mid); ok(await askSign(w, mid, d.id), 201);
    const b = await newList(w.h, { email: "second@sample.example" });
    const x = await sign(w, mid, "sign", "chair@sample.example", {}, b.slug); expect([404, 410]).toContain(x.status); expect(count(w, "mtg_msign_rows")).toBe(0);
    expect(((await sview(w, mid, "chair@sample.example", b.slug)).json)).not.toHaveProperty("minutes");
    const base2 = `/api/lists/${b.sid}/meetings`;
    for (const [m, p, body] of [["POST", `${base2}/${mid}/minutes/${d.id}/circulate`, {}], ["POST", `${base2}/${mid}/minutes/${d.id}/signing`, { deadline: "2026-12-12T18:00" }], ["GET", `${base2}/${mid}/minutes/${d.id}/signing`, undefined]] as const) expect((await w.h.call(m, p, body, b.jar)).status, p).toBe(404);
    expect(count(w, "mtg_minutes_recipients")).toBe(0);
  });
});

describe("MT-7: the database says the same, and each guard is falsifiable", () => {
  test("every trigger of the migration is listed, and the list is the whole set", async () => {
    const w = await world(); const have = q(w.h, "SELECT name FROM sqlite_master WHERE type = 'trigger' AND (name LIKE 'trg_mtg_mv_%' OR name LIKE 'trg_mtg_msign_%' OR name LIKE 'trg_mtg_minutes_recipients_%' OR name LIKE 'trg_mtg_minutes_approve_%') ORDER BY name").map((x) => x.name as string);
    expect(have).toEqual([...TRIGGERS].sort());
    expect(TRIGGERS.length).toBe(26); // 25 of 0030 plus the one new trigger of 0031
    const doc = readFileSync("docs/MEETINGS.md", "utf8"); for (const t of TRIGGERS) expect(doc, t).toContain(t);
  });

  test("the text counter is bumped by every insert, change and delete of a minutes row (and only by those)", async () => {
    const w = await world(); const mid = await closed(w, null); const v = () => (q(w.h, "SELECT v FROM mtg_minutes_versions WHERE meeting_id = ?", mid)[0]?.v ?? 0) as number;
    expect(v()).toBe(0); const d = await draft(w, mid); expect(v()).toBe(1);
    w.h.raw.query("UPDATE mtg_minutes SET accepted_by = 'x', accepted_at = 5").run(); expect(v()).toBe(1); // accepting changes nothing about the text
    ok(await correct(w, mid, BODY + "\n\nTwo."), 201); expect(v()).toBe(2);
    drop(w, "trg_mtg_minutes_frozen", "trg_mtg_minutes_no_delete");
    w.h.raw.query("UPDATE mtg_minutes SET body = 'The text was changed by another writer.' WHERE version = 2").run(); expect(v()).toBe(3);
    w.h.raw.query("UPDATE mtg_minutes SET fingerprint = ? WHERE version = 2").run("f".repeat(64)); expect(v()).toBe(4);
    w.h.raw.query("DELETE FROM mtg_minutes WHERE version = 2").run(); expect(v()).toBe(5);
  });

  test("FALSIFIABLE (the text counter): with its trigger dropped a correction no longer makes the request stale and an old text is still signed; with it, the signature is refused", async () => {
    for (const planted of [false, true]) {
      const w = await world(); const mid = await closed(w); const d1 = await draft(w, mid);
      ok(await askSign(w, mid, d1.id), 201);
      if (planted) drop(w, "trg_mtg_mv_ins", "trg_mtg_msign_rows_version");
      ok(await correct(w, mid, BODY + "\n\nCorrected after the request."), 201);
      const st = await sstatus(w, mid, d1.id); const s = await sign(w, mid, "sign", "chair@sample.example");
      if (!planted) { expect(st.stale).toBe(true); expect(s.json.code).toBe("sign_stale"); expect(count(w, "mtg_msign_rows")).toBe(0); }
      else { expect(st.stale).toBe(false); expect(s.status).toBe(200); expect(count(w, "mtg_msign_rows")).toBe(1); } // without the counter a signature is written for a text that a newer version has replaced: that is what the trigger prevents
    }
  });

  test("FALSIFIABLE (a row, any writer): a signature row written straight into the table is refused when the text moved, and is accepted once the trigger is dropped", async () => {
    for (const planted of [false, true]) {
      const w = await world(); const mid = await closed(w); const d1 = await draft(w, mid); ok(await askSign(w, mid, d1.id), 201);
      const rq = one(w.h, "SELECT * FROM mtg_msign_requests"); const inv = one(w.h, "SELECT * FROM mtg_msign_invitations WHERE seq = 1");
      w.h.raw.query("UPDATE mtg_msign_invitations SET state = 'used', attempts = 1 WHERE token_hash = ?").run(inv.token_hash);
      ok(await correct(w, mid, BODY + "\n\nCorrected after the request."), 201);
      if (planted) drop(w, "trg_mtg_msign_rows_version");
      const ins = () => w.h.raw.query("INSERT INTO mtg_msign_rows (request_id, society_id, seq, action, person, at, doc_fingerprint, code_proof, prev_hash, hash) VALUES (?, ?, 0, 'sign', ?, 'x', ?, 'p', ?, 'h')").run(rq.id, w.sid, inv.person, rq.fingerprint, rq.head_hash);
      if (!planted) expect(ins).toThrow(/minutes changed since this request was made/); else expect(ins).not.toThrow();
    }
  });

  test("FALSIFIABLE (the text changed under the request): a body changed by another writer makes the request stale and refuses the signature; it also moves the counter", async () => {
    const w = await world(); const mid = await closed(w); const d1 = await draft(w, mid); ok(await askSign(w, mid, d1.id), 201);
    drop(w, "trg_mtg_minutes_frozen"); w.h.raw.query("UPDATE mtg_minutes SET body = 'A different text, written by another writer.'").run();
    expect(await sstatus(w, mid, d1.id)).toMatchObject({ stale: true, state: "stale" });
    const s = await sign(w, mid, "sign", "chair@sample.example"); expect(s.json.code).toBe("sign_stale"); expect(count(w, "mtg_msign_rows")).toBe(0);
    w.h.raw.query("UPDATE mtg_minutes SET body = ?").run(d1.body); // changed back: the counter has still moved, so it is still stale
    expect((await sstatus(w, mid, d1.id)).stale).toBe(true);
  });

  test("FALSIFIABLE (approval): with a rule that asks for signatures the database refuses approval without a FINAL request for the same text; with the trigger dropped it does not", async () => {
    for (const planted of [false, true]) {
      const w = await world(); const mid = await closed(w); const d = await draft(w, mid); const l = await later(w);
      if (planted) drop(w, "trg_mtg_minutes_approve_needs_signing");
      const up = () => w.h.raw.query("UPDATE mtg_minutes SET status = 'approved', approved_by = 'x', approved_at = 1, approved_in_meeting_id = ? WHERE id = ?").run(l, d.id);
      if (!planted) expect(up).toThrow(/enough signatures on exactly this text/); else expect(up).not.toThrow();
    }
  });

  test("FALSIFIABLE (approval after the text moved): a FINAL request for a text that has since moved never lets the minutes be approved, whatever the rule says now", async () => {
    for (const planted of [false, true]) {
      const w = await world(); const mid = await closed(w); const d = await draft(w, mid); const l = await later(w);
      ok(await askSign(w, mid, d.id), 201); ok(await sign(w, mid, "sign", "chair@sample.example"), 200); ok(await sign(w, mid, "sign", "secretary@sample.example"), 200);
      w.h.raw.query("UPDATE mtg_minutes_versions SET v = v + 1").run(); // the text moved in some way after the signatures
      ok(await w.h.call("PUT", `${w.base}/minutes-rules/annual`, {}, w.jar), 200); // and the rule no longer asks for signing
      drop(w, "trg_mtg_minutes_approve_needs_signing"); if (planted) drop(w, "trg_mtg_minutes_approve_text_moved");
      const up = () => w.h.raw.query("UPDATE mtg_minutes SET status = 'approved', approved_by = 'x', approved_at = 1, approved_in_meeting_id = ? WHERE id = ?").run(l, d.id);
      if (!planted) expect(up).toThrow(/changed after it was signed/); else expect(up).not.toThrow();
    }
  });

  test("a request is refused for minutes that are not the newest draft of a closed meeting, without a rule, or for a threshold other than the rule's; FINAL needs the signatures and the unchanged text", async () => {
    const w = await world(); const mid = await closed(w); const d = await draft(w, mid);
    const mk = (o: Record<string, unknown> = {}) => { const r = { id: "r1", society_id: w.sid, meeting_id: mid, minutes_id: d.id, title: "Minutes", fingerprint: d.fingerprint, text_version: 1, threshold: 2, signer_count: 2, deadline_at: 9, status: "OPEN", head_hash: "h", row_count: 0, created_by: "c", created_at: 1, ...o }; return () => w.h.raw.query(`INSERT INTO mtg_msign_requests (${Object.keys(r).join(",")}) VALUES (${Object.keys(r).map(() => "?").join(",")})`).run(...(Object.values(r) as never[])); };
    expect(mk({ threshold: 1 })).toThrow(/newest draft|rule/); expect(mk({ text_version: 0 })).toThrow(); expect(mk({ fingerprint: "a".repeat(64) })).toThrow(); expect(mk({ status: "FINAL" })).toThrow();
    expect(mk()).not.toThrow();
    expect(() => w.h.raw.query("UPDATE mtg_msign_requests SET status = 'FINAL', row_count = 1").run()).toThrow();
  });
});

describe("MT-7: erasing a list, with and without the migration", () => {
  const erase = (w: W) => w.h.call("POST", `/api/lists/${w.sid}/erase`, { confirm: "ERASE" }, w.jar);
  test("with the tables: circulation, signatures, rules and counters go with the list, and so do the mailed links", async () => {
    const w = await world({ RETENTION_DAYS: "30" }); const mid = await closed(w); const d = await draft(w, mid); const l = await later(w);
    ok(await circulate(w, mid, d.id), 201); ok(await askSign(w, mid, d.id), 201); ok(await sign(w, mid, "sign", "chair@sample.example"), 200); ok(await sign(w, mid, "sign", "secretary@sample.example"), 200); ok(await approve(w, mid, d.id, l), 200);
    const r = await erase(w); expect(r.status, r.text).toBe(200);
    for (const t of ["mtg_minutes_rules", "mtg_minutes_versions", "mtg_minutes_recipients", "mtg_msign_requests", "mtg_msign_invitations", "mtg_msign_rows", "mtg_msign_declines", "mtg_minutes"]) expect(count(w, t), t).toBe(0);
    expect(q(w.h, "SELECT 1 FROM mail_outbox WHERE kind IN ('sign-minutes', 'minutes-circulate')").length).toBe(0);
  });
  test("without the migration (its objects not there): approval is as it was, nothing about minutes signing is read, and the list can still be erased", async () => {
    const w = await world({ RETENTION_DAYS: "30" }); const mid = await closed(w, null); const d = await draft(w, mid); const l = await later(w);
    for (const t of TRIGGERS) w.h.raw.exec(`DROP TRIGGER IF EXISTS ${t}`);
    for (const t of ["mtg_msign_declines", "mtg_msign_rows", "mtg_msign_invitations", "mtg_msign_requests", "mtg_minutes_recipients", "mtg_minutes_versions", "mtg_minutes_rules"]) w.h.raw.exec(`DROP TABLE ${t}`);
    expect(Object.keys(await mins(w, mid)).sort()).toEqual(["approved", "latest", "versions"]);
    expect((await circulate(w, mid, d.id)).json.code).toBe("not_ready"); expect((await askSign(w, mid, d.id)).json.code).toBe("not_ready");
    ok(await approve(w, mid, d.id, l), 200);
    const r = await erase(w); expect(r.status, r.text).toBe(200); expect(count(w, "mtg_minutes")).toBe(0);
  });
});

describe("MT-7: words, headers and the page", () => {
  test("what the outbox keeps: a reader's link and a signer's link and code are mailed, never stored (outside a developer machine)", async () => {
    const { outboxText } = await import("../src/auth"); const env = { TEST_MODE: "" } as any;
    expect(outboxText(env, "minutes-circulate", "Link to the minutes: https://x.example/sign/ab/minutes-read/m?t=AbC_-123")).toBe("Link to the minutes: https://x.example/sign/ab/minutes-read/m?t=[link not stored]");
    expect(outboxText(env, "sign-minutes", "Personal link: https://x/sign/a/minutes/m?t=ZZ9 Six-digit code: 123456")).toBe("Personal link: https://x/sign/a/minutes/m?t=[link not stored] Six-digit code: [code not stored]");
  });
  test("every new message is gentle: no 'your', no tick box; the pages say verify with a local lawyer", () => {
    const mine = Object.entries(MSG).filter(([k]) => /^min/.test(k)).map(([, v]) => v as string);
    expect(mine.length).toBeGreaterThan(25);
    for (const t of mine) { expect(t).not.toMatch(/\b(my|mine|your|yours)\b/i); expect(t).not.toMatch(/check ?box|tick/i); }
    const js = readFileSync("public/assets/meeting.js", "utf8"), sg = readFileSync("public/assets/sign.js", "utf8");
    expect(js).not.toMatch(/type: "checkbox"/); expect(sg).not.toMatch(/[.]innerHTML|type: "checkbox"/);
  });
  test("the reader's and the signer's page are the signer page: the same address rule, the same headers, no resource of another site, and the token is taken out of the address", () => {
    expect(readFileSync("public/_redirects", "utf8")).toMatch(/\/sign\/\*\s+\/sign\/index\.html\s+200/);
    const sg = readFileSync("public/assets/sign.js", "utf8");
    expect(sg).toContain('"minutes-read"'); expect(sg).toContain("history.replaceState"); expect(sg).not.toMatch(/https?:\/\//);
    expect(sg).toMatch(/minutes-signing/); expect(sg).toMatch(/minutes-read/);
    expect(readFileSync("public/_headers", "utf8")).toMatch(/Content-Security-Policy: default-src 'self'/);
  });
});

describe("MT-7: every address the pages call is a real route", () => {
  test("the reader's and the signer's page, and the Minutes step, call routes that exist; a mistyped one does not", async () => {
    const { routeTable } = await import("../src/handler"); const table = routeTable(); const has = (m: string, p: string) => table.some((r) => r.method === m && r.re.test(p));
    const base = "/api/v/0123456789abcdef/meetings/mtg_1";
    for (const k of ["view", "sign", "decline"]) expect(has("POST", `${base}/minutes-signing/${k}`), k).toBe(true);
    expect(has("POST", `${base}/minutes-read/view`)).toBe(true); expect(has("POST", `${base}/minutes-read/views`)).toBe(false); expect(has("POST", `${base}/minutes-reads/view`)).toBe(false);
    const b = "/api/lists/soc_1/meetings";
    expect(has("PUT", `${b}/minutes-rules/annual`)).toBe(true); expect(has("GET", `${b}/minutes-rules`)).toBe(true);
    for (const [m, p] of [["POST", `${b}/mtg_1/minutes/min_1/circulate`], ["POST", `${b}/mtg_1/minutes/min_1/signing`], ["GET", `${b}/mtg_1/minutes/min_1/signing`]] as const) expect(has(m, p), p).toBe(true);
    const sg = readFileSync("public/assets/sign.js", "utf8"); expect(sg).toContain("minutes-signing"); expect(sg).toContain("minutes-read");
  });
});

// ---------------------------------------------------------------------------------------------------------------- 0.26.0: approval needs the signing rule IN FORCE NOW (migration 0031)
const putRule = (w: W, rule: object) => w.h.call("PUT", `${w.base}/minutes-rules/annual`, rule, w.jar);
const addPerson = async (w: W, mid: string, role: string, email: string) => ok(await w.h.call("POST", `${w.base}/${mid}/people`, { role, name: "Ms Added Person", email }, w.jar), 201);
/** Minutes drafted, signed by the chair and the secretary under the first rule (two must sign), request FINAL, and a later meeting ready. */
async function signedFinal() {
  const w = await world(); const mid = await closed(w); const d = await draft(w, mid); const l = await later(w);
  ok(await askSign(w, mid, d.id), 201); ok(await sign(w, mid, "sign", "chair@sample.example"), 200); ok(await sign(w, mid, "sign", "secretary@sample.example"), 200);
  expect(one(w.h, "SELECT status FROM mtg_msign_requests").status).toBe("FINAL");
  return { w, mid, d, l };
}
const APPROVE_SQL = "UPDATE mtg_minutes SET status = 'approved', approved_by = 'x', approved_at = 1, approved_in_meeting_id = ? WHERE id = ?";
const THREE = { circulateDays: 14, signRoles: ["chair", "secretary", "validated_by"], signThreshold: 3 };

describe("MT-7 follow-up: a rule raised after FINAL is rechecked at approval", () => {
  test("REPRODUCTION: two signed under a rule of two; the Organizer then asks for three; approval is refused with the numbers and the way forward (before 0.26.0 it went through)", async () => {
    const { w, mid, d, l } = await signedFinal();
    await addPerson(w, mid, "validated_by", "validator@sample.example");
    ok(await putRule(w, THREE), 200);
    const r = await approve(w, mid, d.id, l);
    expect(r.status).toBe(409); expect(r.json.code).toBe("sign_short");
    expect(r.json.error).toContain("2 signature"); expect(r.json.error).toContain("now ask for 3"); expect(r.json.error).toContain("Ask the signers again"); expect(r.json.error).not.toMatch(/\byour\b/i);
    expect(count(w, "mtg_minutes WHERE status = 'approved'")).toBe(0);
    // the screen shows the same truth
    const st = await sstatus(w, mid, d.id); expect(st).toMatchObject({ state: "short", final: false, short: true, needed: 3, present: 2 }); expect(st.stateText).toBe(r.json.error);
    expect((await mins(w, mid)).signing).toMatchObject({ state: "short", needed: 3, present: 2 });
  });

  test("the way out exists: ask again (a FINAL request that is short is replaced), the people sign again, three signatures, and approval works", async () => {
    const { w, mid, d, l } = await signedFinal();
    await addPerson(w, mid, "validated_by", "validator@sample.example");
    ok(await putRule(w, THREE), 200);
    const a = ok(await askSign(w, mid, d.id), 201); expect(a.replacedEarlier).toBe(true); expect(a.signing).toMatchObject({ state: "open", threshold: 3, askedCount: 3 });
    expect(q(w.h, "SELECT status, superseded_at IS NOT NULL AS sup FROM mtg_msign_requests ORDER BY created_at, rowid").map((x) => `${x.status}${x.sup ? "+replaced" : ""}`)).toEqual(["FINAL+replaced", "OPEN"]);
    expect((await approve(w, mid, d.id, l)).json.code).toBe("sign_needed");
    for (const who of ["chair@sample.example", "secretary@sample.example"]) ok(await sign(w, mid, "sign", who), 200);
    expect((await approve(w, mid, d.id, l)).json.code).toBe("sign_needed"); // two of three on the new request
    ok(await sign(w, mid, "sign", "validator@sample.example"), 200);
    expect(ok(await approve(w, mid, d.id, l), 200).minutes.status).toBe("approved");
    expect(count(w, "mtg_msign_rows")).toBe(5); // the old signatures are kept; nothing is deleted
  });

  test("a FINAL request that still satisfies the rule is not replaced, and signing cannot be asked again without cause", async () => {
    const { w, mid, d } = await signedFinal();
    expect((await askSign(w, mid, d.id)).json.code).toBe("sign_final");
    ok(await putRule(w, { circulateDays: 14, signRoles: ["chair", "secretary"], signThreshold: 1 }), 200); // lowered
    expect((await askSign(w, mid, d.id)).json.code).toBe("sign_final");
  });

  test("the required roles changed: signers who no longer hold a signing role of the rule do not count, even when the number is the same", async () => {
    const { w, mid, d, l } = await signedFinal();
    await addPerson(w, mid, "validated_by", "validator@sample.example");
    ok(await putRule(w, { circulateDays: 14, signRoles: ["chair", "validated_by"], signThreshold: 2 }), 200); // the secretary's role is no longer a signing role
    const r = await approve(w, mid, d.id, l); expect(r.json.code).toBe("sign_short"); expect(r.json.error).toContain("1 signature");
    ok(await askSign(w, mid, d.id), 201); ok(await sign(w, mid, "sign", "chair@sample.example"), 200); ok(await sign(w, mid, "sign", "validator@sample.example"), 200);
    expect(ok(await approve(w, mid, d.id, l), 200).minutes.status).toBe("approved");
  });

  test("raising the number with nobody left to ask: the refusal says to name more people; asking is refused plainly; naming them unsticks the minutes", async () => {
    const { w, mid, d, l } = await signedFinal();
    ok(await putRule(w, THREE), 200);
    const r = await approve(w, mid, d.id, l); expect(r.json.code).toBe("sign_short"); expect(r.json.error).toContain("name them first");
    expect((await askSign(w, mid, d.id)).json.code).toBe("no_people");
    expect(count(w, "mtg_msign_requests WHERE superseded_at IS NOT NULL")).toBe(0); // the refused ask changed nothing
    await addPerson(w, mid, "validated_by", "validator@sample.example"); ok(await askSign(w, mid, d.id), 201);
    for (const who of ["chair@sample.example", "secretary@sample.example", "validator@sample.example"]) ok(await sign(w, mid, "sign", who), 200);
    expect(ok(await approve(w, mid, d.id, l), 200).minutes.status).toBe("approved");
  });

  test("lowering the number after FINAL: the signatures present still satisfy it and approval works; with a request still open it keeps its own number until it is asked again", async () => {
    const a = await signedFinal();
    ok(await putRule(a.w, { circulateDays: 14, signRoles: ["chair", "secretary"], signThreshold: 1 }), 200);
    expect(ok(await approve(a.w, a.mid, a.d.id, a.l), 200).minutes.status).toBe("approved");
    const w = await world(); const mid = await closed(w, THREE); await addPerson(w, mid, "validated_by", "validator@sample.example");
    const d = await draft(w, mid); const l = await later(w);
    ok(await askSign(w, mid, d.id), 201); ok(await sign(w, mid, "sign", "chair@sample.example"), 200); ok(await sign(w, mid, "sign", "secretary@sample.example"), 200);
    ok(await putRule(w, { ...THREE, signThreshold: 2 }), 200);
    expect((await approve(w, mid, d.id, l)).json.code).toBe("sign_needed");
    expect(ok(await askSign(w, mid, d.id), 201).signing).toMatchObject({ threshold: 2 }); // allowed because the number moved
    for (const who of ["chair@sample.example", "secretary@sample.example"]) ok(await sign(w, mid, "sign", who), 200);
    expect(ok(await approve(w, mid, d.id, l), 200).minutes.status).toBe("approved");
  });

  test("the rule removed after FINAL: no signing requirement, as before", async () => {
    const { w, mid, d, l } = await signedFinal();
    ok(await putRule(w, {}), 200);
    expect(ok(await approve(w, mid, d.id, l), 200).minutes.status).toBe("approved");
  });

  test("RACE: the rule is raised at the very moment of approval, after the code looked at it; the approving batch reads the rule itself and refuses; nothing is approved", async () => {
    const { w, mid, d, l } = await signedFinal(); await addPerson(w, mid, "validated_by", "validator@sample.example");
    const DB = w.h.env.DB as any, batch = DB.batch.bind(DB); let raised = 0;
    DB.batch = async (stmts: unknown[]) => { if (!raised) { raised++; w.h.raw.query("UPDATE mtg_minutes_rules SET sign_roles = '[\"chair\",\"secretary\",\"validated_by\"]', sign_threshold = 3").run(); } return batch(stmts); };
    const r = await approve(w, mid, d.id, l); DB.batch = batch;
    expect(raised).toBe(1); expect(r.status).toBe(409); expect(MSG.minSignRuleMoved).toContain(r.json.error); expect(r.json.error).toContain("changed while these minutes were being approved");
    expect(count(w, "mtg_minutes WHERE status = 'approved'")).toBe(0);
    expect(count(w, "audit_entries WHERE type = 'minutes.approved'")).toBe(0);
  });

  test("RACE (timing): approval and a rule change started together; whichever wins, approved minutes had the signatures the rule asked for at that moment, and a loser is refused", async () => {
    for (const delay of [0, 2, 6, 15]) {
      const { w, mid, d, l } = await signedFinal(); await addPerson(w, mid, "validated_by", "validator@sample.example");
      const [a, p] = await Promise.all([approve(w, mid, d.id, l), sleep(delay).then(() => putRule(w, THREE))]);
      expect(p.status).toBe(200);
      if (a.status === 200) expect(count(w, "mtg_minutes WHERE status = 'approved'")).toBe(1); // the approval came first, under the rule of two
      else { expect(a.status).toBe(409); expect(count(w, "mtg_minutes WHERE status = 'approved'")).toBe(0); }
    }
  });

  test("FALSIFIABLE (the database): with a raised rule the approving row is refused by the trigger of 0031; with that trigger dropped it goes through", async () => {
    for (const planted of [false, true]) {
      const { w, mid, l, d } = await signedFinal(); await addPerson(w, mid, "validated_by", "validator@sample.example");
      ok(await putRule(w, THREE), 200);
      if (planted) drop(w, "trg_mtg_minutes_approve_rule_in_force");
      const up = () => w.h.raw.query(APPROVE_SQL).run(l, d.id);
      if (!planted) expect(up).toThrow(/now asks for more signatures/); else expect(up).not.toThrow();
    }
  });

  test("the database: a FINAL request is replaced only when the rule asks for more than it has; a satisfied one stays immutable; once replaced it never changes, and a new request is allowed but never a second live one", async () => {
    const { w, mid, d } = await signedFinal();
    const sup = () => w.h.raw.query("UPDATE mtg_msign_requests SET superseded_at = 5 WHERE status = 'FINAL'").run();
    expect(sup).toThrow(/immutable/); // the rule is still two and two signed
    await addPerson(w, mid, "validated_by", "validator@sample.example");
    ok(await putRule(w, THREE), 200);
    expect(() => w.h.raw.query("UPDATE mtg_msign_requests SET title = 'another title for it', superseded_at = 5 WHERE status = 'FINAL'").run()).toThrow(/immutable/); // nothing else about it may change
    expect(sup).not.toThrow();
    expect(() => w.h.raw.query("UPDATE mtg_msign_requests SET superseded_at = 6").run()).toThrow(/immutable/);
    ok(await askSign(w, mid, d.id), 201); expect(count(w, "mtg_msign_requests WHERE superseded_at IS NULL")).toBe(1);
  });

  const SUP = "UPDATE mtg_msign_requests SET superseded_at = 5 WHERE status = 'FINAL'";
  test("APPROVED minutes stay frozen: after approval and a later raised rule, a direct write that marks the FINAL request replaced is refused (the audit finding), and so is asking again through the route; nothing changes", async () => {
    const { w, mid, d, l } = await signedFinal();
    ok(await approve(w, mid, d.id, l), 200);
    await addPerson(w, mid, "validated_by", "validator@sample.example");
    ok(await putRule(w, THREE), 200);
    const before = q(w.h, "SELECT id, status, superseded_at, head_hash, row_count FROM mtg_msign_requests");
    expect(() => w.h.raw.query(SUP).run()).toThrow(/immutable/);
    const r = await askSign(w, mid, d.id); expect(r.status).toBeGreaterThanOrEqual(400); expect(r.status).toBeLessThan(500);
    expect(q(w.h, "SELECT id, status, superseded_at, head_hash, row_count FROM mtg_msign_requests")).toEqual(before);
    expect(count(w, "mtg_minutes WHERE status = 'approved'")).toBe(1);
    const st = await sstatus(w, mid, d.id); expect(st.state).not.toBe("short"); expect(st.short).not.toBe(true);
  });

  test("an OLDER version stays frozen: a newer draft exists, the rule is raised, the old FINAL request cannot be marked replaced; a meeting that is no longer closed also freezes it", async () => {
    const { w, mid } = await signedFinal();
    ok(await correct(w, mid, BODY + "\n\nCorrected."), 201);
    await addPerson(w, mid, "validated_by", "validator@sample.example");
    ok(await putRule(w, THREE), 200);
    expect(() => w.h.raw.query(SUP).run()).toThrow(/immutable/);
    const x = await signedFinal(); await addPerson(x.w, x.mid, "validated_by", "validator@sample.example"); ok(await putRule(x.w, THREE), 200);
    x.w.h.raw.query("UPDATE mtg_meetings SET status = 'open' WHERE id = ?").run(x.mid);
    expect(() => x.w.h.raw.query(SUP).run()).toThrow(/immutable/);
  });

  test("the draft case still works: a draft FINAL request that is short may be marked replaced directly, and the route replaces it", async () => {
    const { w, mid } = await signedFinal(); await addPerson(w, mid, "validated_by", "validator@sample.example"); ok(await putRule(w, THREE), 200);
    expect(() => w.h.raw.query(SUP).run()).not.toThrow();
    const y = await signedFinal(); await addPerson(y.w, y.mid, "validated_by", "validator@sample.example"); ok(await putRule(y.w, THREE), 200);
    expect(ok(await askSign(y.w, y.mid, y.d.id), 201).replacedEarlier).toBe(true);
  });

  test("the screen: the page code shows the numbers and offers Ask the signers again; the messages are gentle", async () => {
    const js = readFileSync("public/assets/meeting.js", "utf8"); expect(js).toContain("sg.short"); expect(js).toContain("Ask the signers again");
    expect(MSG.minSignShort).toContain("Ask the signers again"); expect(MSG.minSignShort).not.toMatch(/\byour\b/i); expect(MSG.minSignRuleMoved).not.toMatch(/\byour\b/i);
  });
});
