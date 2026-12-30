// TOWNHALL, the owner's voting process (29 Dec 2026): mandatory email, one vote per flat, secret agenda voting by the emailed link, and the log.
import { describe, expect, test } from "bun:test";
import { verifyAudit } from "../src/audit";
import { mask4 } from "../src/published";
import { couldShowAChoice, WHO_VOTED_WHY } from "../src/secrecy";
import { Doc } from "../src/vendor/pdfdoc";
import purge from "../cron/ballot-purge/worker";
import { enrolVoter, makeHarness, newList, waiting, type Harness, type Jar } from "./harness";

const START = Date.UTC(2026, 11, 5, 12, 30); // 2026-12-05T18:00 in India
const HOUR = 3_600_000;
const NAMES = ["asha", "bharat", "chitra", "dev", "esha", "farid"];
const mail = (n: string) => `${n}@sample.example`;
const need = (r: { status: number; json: any; text: string }, status: number) => { if (r.status !== status) throw new Error(`expected ${status}, got ${r.status}: ${r.text.slice(0, 300)}`); return r.json; };
const one = <T = any>(h: Harness, sql: string, ...a: unknown[]) => h.raw.query(sql).get(...(a as any[])) as T;
const all = <T = any>(h: Harness, sql: string, ...a: unknown[]) => h.raw.query(sql).all(...(a as any[])) as T[];
const count = (h: Harness, table: string) => one<{ n: number }>(h, `SELECT COUNT(*) AS n FROM ${table}`).n;
/** The unique ID in the newest link of one kind mailed to one address. */
const linkOf = (h: Harness, email: string, key: "v" | "p" | "a" | "g") => {
  for (const m of all<{ body: string }>(h, "SELECT body FROM mail_outbox WHERE to_addr = ? ORDER BY id DESC", email)) { const x = new RegExp(`#${key}=([0-9a-f]{32})`).exec(m.body); if (x) return x[1]!; }
  throw new Error(`no ${key} link for ${email}`);
};

interface World { h: Harness; jar: Jar; sid: string; slug: string; mid: string; aid: string; items: string[]; v: Record<string, string>; pid: string }
async function world(o: { n?: number; present?: string[]; weights?: Record<string, string>; env?: Record<string, string>; poll?: boolean; secondOwner?: boolean } = {}): Promise<World> {
  const n = o.n ?? 4;
  const h = await makeHarness({ MEETINGS_ENABLED: "1", LEGACY_VOTING: "", ...o.env });
  const { jar, sid, slug } = await newList(h, o.weights ? { extra: { weightMode: "unequal" } } : {});
  for (let i = 0; i < n; i++) await enrolVoter(h, slug, mail(NAMES[i]!), { unit: `${"ABCDEF"[i]}-${i + 1}`, name: `${NAMES[i]![0]!.toUpperCase()}${NAMES[i]!.slice(1)} Sample`, mobile: `9000000${400 + i}` });
  if (o.secondOwner) await enrolVoter(h, slug, "second@sample.example", { unit: "A-1", name: "Second Owner", mobile: "9000000499", capacity: "Co-owner" });
  need(await h.call("POST", `/api/lists/${sid}/records/decide`, { items: await waiting(h, sid, jar), decision: "approve" }, jar), 200);
  if (o.secondOwner) for (const e of [mail("asha"), "second@sample.example"]) need(await h.call("POST", `/api/lists/${sid}/units/choose`, { unit: "A-1", voterId: one<{ id: string }>(h, "SELECT id FROM voters WHERE email = ?", e).id, authorized: true }, jar), 200);
  if (o.weights) need(await h.call("PUT", `/api/lists/${sid}/weights`, { items: Object.entries(o.weights).map(([unit, weight]) => ({ unit, weight })) }, jar), 200);
  need(await h.call("POST", `/api/lists/${sid}/publish/frozen`, { eventName: "General meeting", eventType: "meeting", confirm: "FREEZE", closeNow: true, ackWarnings: true, ackPending: true }, jar), 201);
  const base = `/api/lists/${sid}/meetings`;
  need(await h.call("PUT", `${base}/rules/annual`, { noticeDays: 21, quorumPercent: 50, clause: "Bylaw 12", adjournClause: "Meet again after seven days." }, jar), 200);
  const aid = need(await h.call("POST", `/api/lists/${sid}/attendance/sessions`, { title: "Annual meeting", startsAt: "2026-12-05T18:00", place: "Club house", mode: "online" }, jar), 201).session.id as string;
  const mid = need(await h.call("POST", base, { title: "Annual meeting", type: "annual", startsAt: "2026-12-05T18:00", place: "Club house", mode: "online", attendanceSessionId: aid }, jar), 201).meeting.id as string;
  const items: string[] = [];
  for (const it of [{ title: "Welcome", kind: "information", minutes: 5 }, { title: "Approve the budget", kind: "decision", minutes: 20 }, { title: "Approve the audit", kind: "decision", minutes: 10 }]) items.push(need(await h.call("POST", `${base}/${mid}/agenda`, it, jar), 201).agenda.at(-1).id);
  need(await h.call("POST", `${base}/${mid}/notice`, {}, jar), 201);
  h.clock.now = START;
  jar.vl = (await h.staff("organizer@sample.example")).vl;
  const w: World = { h, jar, sid, slug, mid, aid, items, v: {}, pid: "" };
  for (let i = 0; i < n; i++) w.v[NAMES[i]!] = one<{ id: string }>(h, "SELECT id FROM voters WHERE email = ?", mail(NAMES[i]!)).id;
  for (const p of o.present ?? NAMES.slice(0, n)) need(await h.call("POST", `/api/lists/${sid}/attendance/sessions/${aid}/mark`, { voterId: w.v[p]! }, jar), 200);
  if (o.poll !== false) w.pid = need(await setPoll(w), 201).id;
  return w;
}
const setPoll = (w: World, extra: Record<string, unknown> = {}) => w.h.call("POST", `/api/lists/${w.sid}/polls`, { kind: "meeting", refId: w.mid, opensAt: "2026-12-05T18:00", closesAt: "2026-12-07T18:00", ...extra }, w.jar);
const purl = (w: World, tail = "") => `/api/lists/${w.sid}/polls/${w.pid}${tail}`;
const openCode = async (w: World) => { need(await w.h.call("POST", purl(w, "/publish-attendance"), {}, w.jar), 200); need(await w.h.call("POST", purl(w, "/code"), {}, w.jar), 200); return w.h.code("organizer@sample.example"); };
/** Opening, and then the links, which the page asks for next (the answer is the opening's, with what the links answered). */
const open = async (w: World) => {
  const r = await w.h.call("POST", purl(w, "/open"), { code: await openCode(w), ackWarnings: true }, w.jar);
  if (r.status !== 200) return r;
  let sent = 0, waiting = r.json.waiting as number;
  while (waiting > 0) { const x = need(await w.h.call("POST", purl(w, "/links"), {}, w.jar), 200); sent += x.sent; waiting = x.waiting; if (!x.sent) break; }
  return { ...r, json: { ...r.json, sent, waiting } };
};
const viewB = (w: World, v: string) => w.h.call("POST", "/api/ballot/view", { v });
const submit = (w: World, v: string, answers: unknown, confirm: unknown = "FINAL") => w.h.call("POST", "/api/ballot/submit", { v, answers, confirm });
const yna = (w: World, a: string, b: string) => ({ [w.items[1]!]: a, [w.items[2]!]: b });
const end = async (w: World) => { w.h.clock.now = START + 49 * HOUR; w.jar.vl = (await w.h.staff("organizer@sample.example")).vl; };

describe("an email ID is mandatory for every voter", () => {
  test("the database refuses a voter or a published line without one, whoever writes it", async () => {
    const w = await world({ poll: false });
    const v = w.v.asha!;
    for (const bad of ["", "   ", "asha", "asha@nowhere"]) expect(() => w.h.raw.query("UPDATE voters SET email = ? WHERE id = ?").run(bad, v)).toThrow(/Every voter needs an email address/);
    expect(() => w.h.raw.query("INSERT INTO voters (id, society_id, unit, unit_key, name, email, status, source, revision, created_at, updated_at) VALUES ('x', ?, 'Z-1', 'Z1', 'No Mail', '', 'approved', 'host', 1, 1, 1)").run(w.sid)).toThrow(/Every voter needs an email address/);
    const pub = one<{ id: string }>(w.h, "SELECT id FROM publications WHERE kind = 'frozen'").id;
    expect(() => w.h.raw.query("INSERT INTO publication_rows (society_id, publication_id, seq, unit, unit_key, name, capacity, mobile, email, proxy_for, is_voter, weight_milli, can_attend, can_vote) VALUES (?, ?, 99, 'Z', 'Z', 'n', '', '', '', '', 1, 1000, 1, 1)").run(w.sid, pub)).toThrow(/Every voter needs an email address/);
  });
  test("an upload leaves out a line with no email ID and says so; a team member cannot add one without it", async () => {
    const h = await makeHarness();
    const { jar, sid } = await newList(h);
    const r = need(await h.call("POST", `/api/lists/${sid}/records/import`, { format: "paste", text: "Flat,Name,Mobile,Email\nA-1,Has Mail,9000000001,has@sample.example\nA-2,No Mail,9000000002,\n" }, jar), 200);
    expect(r.added).toBe(1); expect(r.skipped.noEmail).toBe(1);
    expect((await h.call("POST", `/api/lists/${sid}/records`, { unit: "A-3", name: "Also No Mail", mobile: "9000000003", capacity: "Owner", email: "" }, jar)).status).toBe(400);
    expect(count(h, "voters")).toBe(1);
  });
});

describe("voting is opened by hand, and only those present get a link: one for each flat", () => {
  test("nothing is mailed before the code; a wrong code opens nothing", async () => {
    const w = await world();
    expect(count(w.h, "pl_voters")).toBe(0);
    expect((await w.h.call("POST", purl(w, "/open"), { code: "000000" }, w.jar)).status).toBe(401);
    const code = await openCode(w);
    expect((await w.h.call("POST", purl(w, "/open"), { code: code === "111111" ? "222222" : "111111" }, w.jar)).json.code).toBe("bad_code");
    expect(one<{ state: string }>(w.h, "SELECT state FROM pl_polls").state).toBe("set");
    const r = need(await w.h.call("POST", purl(w, "/open"), { code, ackWarnings: true }, w.jar), 200);
    expect([r.sent, r.waiting]).toEqual([0, 4]); // opening mails nothing, so one request stays inside the free limit
    const x = need(await w.h.call("POST", purl(w, "/links"), {}, w.jar), 200);
    expect([x.sent, x.waiting]).toEqual([4, 0]);
    expect(one<{ opened_at: number }>(w.h, "SELECT opened_at FROM pl_polls").opened_at).toBe(START);
  });
  test("an absent flat gets no link; marked present later, it gets one; members see who was allowed", async () => {
    const w = await world({ present: ["asha", "bharat", "chitra"] });
    need(await open(w), 200);
    expect(() => linkOf(w.h, mail("dev"), "v")).toThrow();
    need(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${w.aid}/mark`, { voterId: w.v.dev }, w.jar), 200);
    expect(need(await w.h.call("POST", purl(w, "/links"), {}, w.jar), 200).sent).toBe(1);
    linkOf(w.h, mail("dev"), "v");
    const pub = need(await w.h.call("GET", `/api/v/${w.slug}/polls/${w.pid}`, undefined, w.jar), 200);
    expect(pub.allowed).toBeUndefined(); // who may vote is for members only
    expect(JSON.stringify(pub)).not.toContain("@sample.example");
    expect((await view(w, await linkFor(w, mail("asha")))).polls[0].rows.map((r: any) => r.unit)).toEqual(["A-1", "B-2", "C-3", "D-4"]);
    expect(pub.result).toBeNull();
  });
  test("a home with two authorized voters: the one marked present first votes, the other cannot, and the log and trail say so", async () => {
    for (const firstIn of ["asha", "second"] as const) {
      const w = await world({ secondOwner: true, present: ["bharat"], poll: false });
      const second = one<{ id: string }>(w.h, "SELECT id FROM voters WHERE email = 'second@sample.example'").id;
      const marks = firstIn === "asha" ? [w.v.asha!, second] : [second, w.v.asha!];
      for (const voterId of marks) { need(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${w.aid}/mark`, { voterId }, w.jar), 200); w.h.clock.now += 1000; }
      const [chosen, left] = firstIn === "asha" ? [mail("asha"), "second@sample.example"] : ["second@sample.example", mail("asha")];
      // said at once, while attendance is being taken
      const at = all<{ action: string; email: string; ip: string }>(w.h, "SELECT action, email, ip FROM activity_log WHERE action LIKE 'First authorized voter%'");
      expect(at.length).toBe(1);
      expect(at[0]!.email).toBe("organizer@sample.example"); expect(at[0]!.ip).toMatch(/^10\./);
      expect(at[0]!.action).toContain("home A-1"); expect(at[0]!.action).toContain(`: ${chosen}, marked `); expect(at[0]!.action).toContain("by organizer@sample.example"); expect(at[0]!.action).toContain(`Cannot vote for this home: ${left}`);
      w.pid = need(await setPoll(w), 201).id;
      need(await open(w), 200);
      expect(all<{ email: string }>(w.h, "SELECT email FROM pl_voters WHERE unit = 'A-1'")).toEqual([{ email: chosen }]);
      linkOf(w.h, chosen, "v");
      expect(() => linkOf(w.h, left, "v")).toThrow();
      expect(all(w.h, "SELECT 1 FROM activity_log WHERE action LIKE 'First authorized voter%'").length).toBe(2);
      expect(one<{ n: number }>(w.h, "SELECT COUNT(*) AS n FROM audit_entries WHERE type = 'attendance.first_voter'").n).toBe(1);
      const openedEntry = one<Record<string, unknown>>(w.h, "SELECT * FROM audit_entries WHERE type = 'poll.opened'");
      expect(JSON.stringify(openedEntry)).toContain("firstVoters"); expect(JSON.stringify(openedEntry)).toContain("excluded");
      expect((await verifyAudit(w.h.env, w.sid)).ok).toBe(true);
      // marked again later or asked for new links: still the same one
      need(await w.h.call("POST", purl(w, "/links"), {}, w.jar), 200);
      expect(count(w.h, "pl_voters")).toBe(2);
    }
  });
  test("if opening fails, neither the voters nor the record of who was left out is kept", async () => {
    const w = await world({ secondOwner: true, present: ["asha"] });
    w.h.raw.exec("CREATE TRIGGER t_fail BEFORE INSERT ON activity_log WHEN NEW.action LIKE 'First authorized%' BEGIN SELECT RAISE(ABORT, 'injected'); END");
    expect((await open(w)).status).toBe(500);
    expect(one<{ state: string }>(w.h, "SELECT state FROM pl_polls").state).toBe("set"); expect(count(w.h, "pl_voters")).toBe(0);
    w.h.raw.exec("DROP TRIGGER t_fail");
    need(await open(w), 200);
    expect(count(w.h, "pl_voters")).toBe(1);
  });
  test("the second of a home arriving after voting opened does not take over the vote", async () => {
    const w = await world({ secondOwner: true, present: ["asha"] });
    need(await open(w), 200);
    need(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${w.aid}/mark`, { voterId: one<{ id: string }>(w.h, "SELECT id FROM voters WHERE email = 'second@sample.example'").id }, w.jar), 200);
    expect(need(await w.h.call("POST", purl(w, "/links"), {}, w.jar), 200).sent).toBe(0);
    expect(all<{ email: string }>(w.h, "SELECT email FROM pl_voters")).toEqual([{ email: mail("asha") }]);
  });
  test("once opened, the times cannot be changed, by the page or in the database", async () => {
    const w = await world(); need(await open(w), 200);
    expect((await setPoll(w, { closesAt: "2026-12-09T18:00" })).json.code).toBe("opened");
    expect(() => w.h.raw.query("UPDATE pl_polls SET closes_at = closes_at + 1").run()).toThrow(/cannot be changed/);
  });
});

describe("the ballot: review, one final submit, once for a flat, secret", () => {
  test("needs every point and the final confirm; a second submit and a second link change nothing", async () => {
    const w = await world(); need(await open(w), 200);
    const v = linkOf(w.h, mail("asha"), "v");
    const b = need(await viewB(w, v), 200);
    expect(b.questions.map((q: any) => q.title)).toEqual(["Approve the budget", "Approve the audit"]);
    expect((await submit(w, v, { [w.items[1]!]: "yes" })).json.code).toBe("incomplete");
    expect((await submit(w, v, yna(w, "yes", "maybe"))).json.code).toBe("bad_choice");
    expect((await submit(w, v, yna(w, "yes", "no"), true)).json.code).toBe("confirm");
    expect(count(w.h, "pl_voted")).toBe(0);
    need(await submit(w, v, yna(w, "yes", "no")), 201);
    expect((await submit(w, v, yna(w, "no", "no"))).json.code).toBe("already_voted");
    expect(need(await viewB(w, v), 200).voted).toBe(true);
    need(await w.h.call("POST", purl(w, "/links"), { unit: "A-1" }, w.jar), 200); // no new link for a flat that voted
    expect(count(w.h, "pl_voted")).toBe(1); expect(count(w.h, "pl_ballots")).toBe(2);
  });
  test("the same link submitted many times at once: exactly one vote", async () => {
    const w = await world(); need(await open(w), 200);
    const v = linkOf(w.h, mail("bharat"), "v");
    const rs = await Promise.all(Array.from({ length: 6 }, () => submit(w, v, yna(w, "yes", "yes"))));
    expect(rs.filter((r) => r.status === 201).length).toBe(1);
    expect(count(w.h, "pl_voted")).toBe(1); expect(count(w.h, "pl_ballots")).toBe(2);
  });
  test("a new link for a flat stops the old one; a made-up link says nothing", async () => {
    const w = await world(); need(await open(w), 200);
    const old = linkOf(w.h, mail("asha"), "v");
    need(await w.h.call("POST", purl(w, "/links"), { unit: "a-1" }, w.jar), 200);
    expect((await viewB(w, old)).status).toBe(404);
    expect((await viewB(w, "0".repeat(32))).status).toBe(404);
    need(await viewB(w, linkOf(w.h, mail("asha"), "v")), 200);
  });
  test("only inside the voting time the Organizer set, however long it is", async () => {
    const w = await world(); w.h.clock.now = START - HOUR; w.jar.vl = (await w.h.staff("organizer@sample.example")).vl;
    need(await open(w), 200);
    const v = linkOf(w.h, mail("asha"), "v");
    expect((await submit(w, v, yna(w, "yes", "yes"))).json.code).toBe("too_early");
    w.h.clock.now = START + 47 * HOUR; // two days later: there is no other time limit
    need(await submit(w, v, yna(w, "yes", "yes")), 201);
    w.h.clock.now = START + 48 * HOUR;
    expect((await submit(w, linkOf(w.h, mail("bharat"), "v"), yna(w, "yes", "yes"))).json.code).toBe("too_late");
  });
  test("no table, log or email joins a voter to a choice", async () => {
    const w = await world(); need(await open(w), 200);
    need(await submit(w, linkOf(w.h, mail("asha"), "v"), yna(w, "yes", "no")), 201);
    need(await submit(w, linkOf(w.h, mail("bharat"), "v"), yna(w, "abstain", "abstain")), 201);
    const cols = (t: string) => all<{ name: string }>(w.h, `SELECT name FROM pragma_table_info('${t}')`).map((c) => c.name);
    expect(cols("pl_voted").sort()).toEqual(["flat_key", "poll_id"]);
    expect(cols("pl_ballots").sort()).toEqual(["id", "poll_id", "question_id", "sealed", "weight_milli"]);
    for (const b of all<{ sealed: string }>(w.h, "SELECT sealed FROM pl_ballots")) expect(b.sealed).not.toMatch(/"(yes|no|abstain)"/); // sealed: the answer is not there in plain words
    const written = JSON.stringify([all(w.h, "SELECT * FROM activity_log"), all(w.h, "SELECT * FROM audit_entries"), all(w.h, "SELECT body FROM mail_outbox WHERE kind = 'ballot-done'")]);
    expect(written).not.toMatch(/\babstain\b|\\"yes\\"|"answers"/i);
  });
  test("the database refuses a second registration and any change to a ballot", async () => {
    const w = await world(); need(await open(w), 200);
    need(await submit(w, linkOf(w.h, mail("asha"), "v"), yna(w, "yes", "no")), 201);
    expect(() => w.h.raw.query("INSERT INTO pl_voted SELECT * FROM pl_voted").run()).toThrow(/UNIQUE/);
    expect(() => w.h.raw.query("UPDATE pl_ballots SET weight_milli = 5").run()).toThrow(/append-only/);
    expect(() => w.h.raw.query("DELETE FROM pl_ballots").run()).toThrow(/append-only/);
    expect(() => w.h.raw.query("DELETE FROM activity_log WHERE society_id <> ''").run()).toThrow(/append-only/);
  });
});

describe("the confirmation email and the ballot PDF", () => {
  test("the email shows no choice; the PDF opens only with the key in the link, for 24 hours, and is then deleted", async () => {
    const w = await world(); need(await open(w), 200);
    const r = need(await submit(w, linkOf(w.h, mail("asha"), "v"), yna(w, "yes", "no")), 201);
    const body = one<{ body: string }>(w.h, "SELECT body FROM mail_outbox WHERE kind = 'ballot-done'").body;
    expect(body).not.toMatch(/\bYes\b|\bNo\b|budget/);
    const p = linkOf(w.h, mail("asha"), "p"); expect(p).toBe(r.pdfKey);
    const pdf = await w.h.call("POST", "/api/ballot/pdf", { p });
    expect(pdf.status).toBe(200); expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(pdf.text).toContain("Approve the budget"); expect(pdf.text).not.toContain("Asha"); expect(pdf.text).not.toContain("A-1"); expect(pdf.text).not.toContain("@");
    expect(one<{ sealed: string }>(w.h, "SELECT sealed FROM pl_pdfs").sealed).not.toContain("budget");
    w.h.clock.now += 24 * HOUR - 1000; expect((await w.h.call("POST", "/api/ballot/pdf", { p })).status).toBe(200);
    w.h.clock.now += 1000; expect((await w.h.call("POST", "/api/ballot/pdf", { p })).status).toBe(404);
    expect(count(w.h, "pl_pdfs")).toBe(0);
  });
});

describe("the result is collated and published by the software after voting ends", () => {
  test("nothing before the end; then totals by flat, written once", async () => {
    const w = await world(); need(await open(w), 200);
    const votes: Record<string, [string, string]> = { asha: ["yes", "no"], bharat: ["yes", "no"], chitra: ["no", "no"], dev: ["abstain", "yes"] };
    for (const [n, [a, b]] of Object.entries(votes)) need(await submit(w, linkOf(w.h, mail(n), "v"), yna(w, a, b)), 201);
    const during = need(await w.h.call("GET", purl(w), undefined, w.jar), 200);
    expect(during.result).toBeNull(); expect(during.voted).toBe(4);
    await end(w);
    const res = need(await w.h.call("GET", `/api/v/${w.slug}/polls/${w.pid}`, undefined, w.jar), 200).result;
    expect(res.voted).toBe(4); expect(res.allowed).toBe(4);
    expect(res.questions[0].figures.map((f: any) => f.votes)).toEqual([2, 1, 1]);
    expect(res.questions[0].outcome).toBe("Passed (simple majority)"); expect(res.questions[1].outcome).toBe("Not passed (simple majority)");
    expect(() => w.h.raw.query("UPDATE pl_polls SET results_json = '{}'").run()).toThrow(/final/);
  });
  test("weighted as the Organizer sets; percentages are published even where only one home has a weight", async () => {
    const w = await world({ weights: { "A-1": "5", "B-2": "1", "C-3": "1", "D-4": "1" } }); need(await open(w), 200);
    for (const [n, a] of [["asha", "yes"], ["bharat", "no"], ["chitra", "no"], ["dev", "no"]] as const) need(await submit(w, linkOf(w.h, mail(n), "v"), yna(w, a, a)), 201);
    await end(w);
    const res = need(await w.h.call("GET", `/api/v/${w.slug}/polls/${w.pid}`, undefined, w.jar), 200).result;
    expect(res.questions[0].outcome).toContain("Passed");
    expect(res.questions[0].figures.map((f: any) => f.percent)).toEqual([62.5, 37.5, 0]);
  });
  test("figures are published however few vote", async () => {
    const w = await world(); need(await open(w), 200);
    need(await submit(w, linkOf(w.h, mail("asha"), "v"), yna(w, "yes", "no")), 201);
    await end(w);
    const res = need(await w.h.call("GET", `/api/v/${w.slug}/polls/${w.pid}`, undefined, w.jar), 200).result;
    expect(res.voted).toBe(1);
    expect(res.questions[0].figures.map((f: any) => f.votes)).toEqual([1, 0, 0]); expect(res.questions[0].outcome).toBe("Passed (simple majority)");
    expect(res.questions[1].figures.map((f: any) => f.votes)).toEqual([0, 1, 0]);
  });
  test("figures are published for one or two votes where weights differ too", async () => {
    const w = await world({ weights: { "A-1": "5", "B-2": "1", "C-3": "1", "D-4": "1" } }); need(await open(w), 200);
    need(await submit(w, linkOf(w.h, mail("asha"), "v"), yna(w, "yes", "yes")), 201);
    need(await submit(w, linkOf(w.h, mail("bharat"), "v"), yna(w, "no", "no")), 201);
    await end(w);
    const res = need(await w.h.call("GET", `/api/v/${w.slug}/polls/${w.pid}`, undefined, w.jar), 200).result;
    expect(res.questions[0].figures.map((f: any) => f.percent)).toEqual([83.3, 16.7, 0]);
  });
});

describe("a home counts once towards the quorum", () => {
  test("two authorized voters of one home, both present, are one home present out of the homes on the list", async () => {
    const w = await world({ n: 4, secondOwner: true, present: ["asha"], poll: false });
    need(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${w.aid}/mark`, { voterId: one<{ id: string }>(w.h, "SELECT id FROM voters WHERE email = 'second@sample.example'").id }, w.jar), 200);
    const q = async () => need(await w.h.call("GET", `/api/lists/${w.sid}/meetings/${w.mid}/quorum`, undefined, w.jar), 200);
    const now = JSON.stringify(await q());
    expect(now).toContain('"eligible":4'); expect(now).toContain('"present":1'); expect(now).toContain('"met":false'); expect(now).toContain("4 homes that may attend");
    need(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${w.aid}/mark`, { voterId: w.v.bharat }, w.jar), 200);
    const then = JSON.stringify(await q());
    expect(then).toContain('"present":2'); expect(then).toContain('"met":true');
    // by weight too: the home's weight once
    w.h.raw.query("UPDATE mtg_rules SET quorum_basis = 'weight'").run();
    w.h.raw.query("UPDATE mtg_meetings SET quorum_pub_id = (SELECT id FROM publications WHERE kind = 'frozen'), status = 'open'").run();
    const weighed = JSON.stringify(await q());
    expect(weighed).toContain('"eligible":4000'); expect(weighed).toContain('"present":2000');
  });
});

describe("what can go wrong", () => {
  test("a point that needs two thirds is judged on two thirds, and saving the times again keeps it", async () => {
    const w = await world();
    need(await setPoll(w, { majorities: { [w.items[1]!]: "two_thirds" } }), 201);
    need(await setPoll(w), 201);
    need(await open(w), 200);
    for (const [n, a] of [["asha", "yes"], ["bharat", "yes"], ["chitra", "yes"], ["dev", "no"]] as const) need(await submit(w, linkOf(w.h, mail(n), "v"), yna(w, a, a)), 201);
    await end(w);
    const res = need(await w.h.call("GET", `/api/v/${w.slug}/polls/${w.pid}`, undefined, w.jar), 200).result;
    expect(res.questions[0].outcome).toBe("Passed (two thirds needed)");
  });
  test("attendance marked after voting closed cannot undo a fallback quorum or the leave to proceed without one", async () => {
    for (const [fallback, proceed, expected] of [[1, 0, "Passed (simple majority)"], [null, 1, "Passed (simple majority), taken without quorum"]] as const) {
      const w = await world({ n: 6, present: ["asha", "bharat", "chitra"] });
      need(await open(w), 200);
      for (const n of ["asha", "bharat", "chitra"]) need(await submit(w, linkOf(w.h, mail(n), "v"), yna(w, "yes", "yes")), 201);
      if (fallback !== null) w.h.raw.query("UPDATE mtg_meetings SET sitting = 2").run();
      w.h.raw.query("UPDATE mtg_rules SET quorum_percent = 100, repeat_quorum_percent = NULL, fallback_min_persons = ?, proceed_without_quorum = ?, failure_action = 'Carry on.'").run(fallback, proceed);
      w.h.raw.query("INSERT INTO att_marks (session_id, society_id, voter_id, method, marked_by, marked_at) VALUES (?, ?, ?, 'organizer', 'x', ?)").run(w.aid, w.sid, w.v.dev!, START + 50 * HOUR);
      await end(w);
      expect(need(await w.h.call("GET", `/api/v/${w.slug}/polls/${w.pid}`, undefined, w.jar), 200).result.questions[0].outcome).toBe(expected);
    }
  });
  test("a cancelled meeting takes no ballot and publishes no result", async () => {
    const w = await world(); need(await open(w), 200);
    const v = linkOf(w.h, mail("asha"), "v");
    w.h.raw.query("UPDATE mtg_meetings SET status = 'cancelled'").run();
    expect((await submit(w, v, yna(w, "yes", "yes"))).json.code).toBe("cancelled");
    await end(w);
    const pub = need(await w.h.call("GET", `/api/v/${w.slug}/polls/${w.pid}`, undefined, w.jar), 200);
    expect(pub.result).toBeNull(); expect(pub.stateText).toContain("Canceled");
  });
  test("a link that cannot be sent does not cancel the one the voter has", async () => {
    const w = await world(); need(await open(w), 200);
    const v = linkOf(w.h, mail("asha"), "v");
    w.h.env.TEST_MODE = "0"; // no mail service is set up: the send fails
    await w.h.call("POST", purl(w, "/links"), { unit: "A-1" }, w.jar);
    w.h.env.TEST_MODE = "1";
    need(await viewB(w, v), 200);
  });
});

describe("the other rules", () => {
  test("there is no open vote and no typed result", async () => {
    const w = await world({ poll: false });
    const m = `/api/lists/${w.sid}/meetings/${w.mid}`;
    need(await w.h.call("PUT", `${m}/roles`, { chair: { name: "Mr Chair Person", email: "chair@sample.example" }, secretary: { name: "Ms Secretary Person", email: "secretary@sample.example" } }, w.jar), 200);
    need(await w.h.call("POST", `${m}/open`, {}, w.jar), 200);
    const xid = need(await w.h.call("POST", `${m}/motions`, { itemId: w.items[1], text: "That the budget for the year is approved as circulated.", majority: "simple", moverVoterId: w.v.asha, seconderVoterId: w.v.bharat }, w.jar), 201).motion.id;
    for (const [path, body] of [["vote/open", {}], ["result", { method: "show_of_hands", for: 3, against: 0, abstain: 0, countedBy: ["A Counter"] }]] as const) {
      const r = await w.h.call("POST", `${m}/motions/${xid}/${path}`, body, w.jar);
      expect(r.status).toBe(409); expect(r.json.code).toBe("secret_link_only");
    }
  });
  test("attendance and agenda emails carry their own unique ID", async () => {
    const w = await world({ present: [], poll: false });
    expect(need(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${w.aid}/links`, {}, w.jar), 200).sent).toBe(4);
    const a = linkOf(w.h, mail("asha"), "a");
    expect(need(await w.h.call("POST", "/api/ballot/attendance", { a, mark: true }), 200).present).toBe(false); // the link marks nobody
    expect(count(w.h, "att_marks")).toBe(0);
    need(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${w.aid}/checkin`, { code: a }, w.jar), 200);
    expect(need(await w.h.call("POST", "/api/ballot/attendance", { a }), 200).present).toBe(true);
    expect(count(w.h, "att_marks")).toBe(1);
    expect(need(await w.h.call("POST", `/api/lists/${w.sid}/meetings/${w.mid}/agenda-links`, {}, w.jar), 200).sent).toBe(4);
    expect(need(await w.h.call("POST", "/api/ballot/agenda", { g: linkOf(w.h, mail("asha"), "g") }), 200).items).toContain("Approve the budget");
  });
  test("every change is logged with date and time, transaction, email ID and IP address", async () => {
    const w = await world(); need(await open(w), 200);
    need(await submit(w, linkOf(w.h, mail("asha"), "v"), yna(w, "yes", "no")), 201);
    const line = one<any>(w.h, "SELECT * FROM activity_log WHERE action = 'POST /api/ballot/submit'");
    expect(line.email).toBe(mail("asha")); expect(line.ip).toMatch(/^10\./); expect(line.ts).toBe(w.h.clock.now); expect(line.society_id).toBe(w.sid);
    const csv = await w.h.call("GET", `/api/lists/${w.sid}/activity.csv`, undefined, w.jar);
    expect(csv.status).toBe(200); expect(csv.text).toContain("POST /api/ballot/submit"); expect(csv.text).toContain("email ballot-link");
  });
  test("switched off, every address of meeting voting says not found", async () => {
    const w = await world(); need(await open(w), 200);
    const v = linkOf(w.h, mail("asha"), "v");
    w.h.env.MEETINGS_ENABLED = undefined;
    expect((await viewB(w, v)).status).toBe(404);
    expect((await w.h.call("GET", purl(w), undefined, w.jar)).status).toBe(404);
    expect((await w.h.call("GET", `/api/v/${w.slug}/polls/${w.pid}`, undefined, w.jar)).status).toBe(404);
  });
});

const setHome = (w: World, body: Record<string, unknown>) => w.h.call("PUT", purl(w, "/homes"), body, w.jar);
const allowed = (w: World) => all<{ unit: string; email: string; weight_milli: number }>(w.h, "SELECT unit, email, weight_milli FROM pl_voters ORDER BY unit");

describe("only the Organizer's side marks attendance", () => {
  test("a voter cannot mark themselves, also at an online meeting", async () => {
    const w = await world({ present: [], poll: false });
    const member = await w.h.member(w.slug, mail("asha"));
    const r = await w.h.call("POST", `/api/v/${w.slug}/attendance/${w.aid}/here`, {}, member);
    expect([r.status, r.json.code]).toEqual([403, "team_marks"]);
    expect(count(w.h, "att_marks")).toBe(0);
  });
  test("the Organizer takes a mark off again until voting opens, and the log says who did it", async () => {
    const w = await world();
    const un = () => w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${w.aid}/unmark`, { voterId: w.v.dev, reason: "Marked by mistake" }, w.jar);
    need(await un(), 200);
    expect(count(w.h, "att_marks")).toBe(3); expect(count(w.h, "att_purge")).toBe(0);
    expect(one<{ action: string }>(w.h, "SELECT action FROM activity_log WHERE action LIKE 'Attendance mark taken off%'").action).toContain(mail("dev"));
    need(await open(w), 200);
    expect(allowed(w).map((x) => x.unit)).toEqual(["A-1", "B-2", "C-3"]);
    expect((await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${w.aid}/unmark`, { voterId: w.v.asha, reason: "Too late now" }, w.jar)).json.code).toBe("opened");
  });
});

describe("the Organizer decides who votes and with what weight, until voting opens", () => {
  test("a proxy, nobody, a weight and a named voter, each logged, and then fixed", async () => {
    const w = await world({ present: ["asha", "bharat", "chitra"] });
    need(await setHome(w, { unit: "D-4", choice: "proxy", name: "Paro Proxy", email: "paro@sample.example" }), 200);
    need(await setHome(w, { unit: "B-2", choice: "none" }), 200);
    need(await setHome(w, { unit: "A-1", choice: "first", weight: "3" }), 200);
    need(await setHome(w, { unit: "C-3", choice: "voter", email: mail("chitra") }), 200);
    expect((await setHome(w, { unit: "C-3", choice: "voter", email: "stranger@sample.example" })).json.code).toBe("not_authorized");
    expect((await setHome(w, { unit: "C-3", choice: "proxy", name: "No Mail" })).json.code).toBe("email_required");
    expect(all(w.h, "SELECT 1 FROM activity_log WHERE action LIKE 'Organizer''s choice for home%'").length).toBe(4);
    expect(one<{ n: number }>(w.h, "SELECT COUNT(*) AS n FROM audit_entries WHERE type = 'poll.home_set'").n).toBe(4);
    need(await open(w), 200);
    expect(allowed(w)).toEqual([{ unit: "A-1", email: mail("asha"), weight_milli: 3000 }, { unit: "C-3", email: mail("chitra"), weight_milli: 1000 }, { unit: "D-4", email: "paro@sample.example", weight_milli: 1000 }]);
    expect((await setHome(w, { unit: "A-1", choice: "none" })).json.code).toBe("opened");
    expect(() => w.h.raw.query("UPDATE pl_choices SET kind = 'none'").run()).toThrow(/cannot be changed/);
    need(await submit(w, linkOf(w.h, "paro@sample.example", "v"), yna(w, "yes", "yes")), 201);
    need(await submit(w, linkOf(w.h, mail("asha"), "v"), yna(w, "no", "no")), 201);
    await end(w);
    const res = need(await w.h.call("GET", `/api/v/${w.slug}/polls/${w.pid}`, undefined, w.jar), 200).result;
    expect(res.questions[0].figures.map((f: any) => f.percent)).toEqual([25, 75, 0]);
  });
  test("saving a home again keeps the weight set for it, and the team can read the homes but not change them", async () => {
    const w = await world();
    need(await setHome(w, { unit: "A-1", choice: "first", weight: "3" }), 200);
    const h = need(await setHome(w, { unit: "A-1", choice: "proxy", name: "Paro Proxy", email: "paro@sample.example", weight: "" }), 200).homes[0];
    expect([h.weight, h.ownWeight]).toEqual([3, true]);
    expect(need(await setHome(w, { unit: "A-1", choice: "first", weight: "list" }), 200).homes[0].ownWeight).toBe(false);
    await w.h.call("POST", `/api/lists/${w.sid}/team`, { email: "co@sample.example" }, w.jar);
    const co = await w.h.staff("co@sample.example");
    const seen = need(await w.h.call("GET", purl(w, "/homes"), undefined, co), 200);
    expect(seen.mayChange).toBe(false); expect(JSON.stringify(seen)).toContain(mail("asha")); // co-organizers see all (30 Dec 2026)
    expect((await w.h.call("PUT", purl(w, "/homes"), { unit: "A-1", choice: "none" }, co)).status).toBe(403);
  });
  test("choosing the second of a home overrides the first marked", async () => {
    const w = await world({ secondOwner: true, present: ["asha"] });
    need(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${w.aid}/mark`, { voterId: one<{ id: string }>(w.h, "SELECT id FROM voters WHERE email = 'second@sample.example'").id }, w.jar), 200);
    need(await setHome(w, { unit: "A-1", choice: "voter", email: "second@sample.example" }), 200);
    need(await open(w), 200);
    expect(allowed(w).map((x) => x.email)).toEqual(["second@sample.example"]);
  });
});

describe("the free plan", () => {
  test("two presses at once mail nobody twice", async () => {
    const w = await world({ n: 6, present: [] });
    need(await open(w), 200);
    for (const p of NAMES) need(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${w.aid}/mark`, { voterId: w.v[p] }, w.jar), 200);
    await Promise.all([w.h.call("POST", purl(w, "/links"), {}, w.jar), w.h.call("POST", purl(w, "/links"), {}, w.jar)]);
    await w.h.call("POST", purl(w, "/links"), {}, w.jar);
    await Promise.all([1, 2].map(() => w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${w.aid}/links`, {}, w.jar)));
    await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${w.aid}/links`, {}, w.jar);
    for (const kind of ["ballot-link", "attendance-link"]) {
      const to = all<{ to_addr: string }>(w.h, "SELECT to_addr FROM mail_outbox WHERE kind = ?", kind).map((x) => x.to_addr);
      expect([kind, to.length, new Set(to).size]).toEqual([kind, 6, 6]);
    }
  });
  test("when the day's allowance is used up the rest wait, are shown as waiting, and go later without repeats", async () => {
    const w = await world({ n: 6 });
    Object.assign(w.h.env, { MAIL_DAILY_CAP: "8", MAIL_STAFF_RESERVE: "2", RESEND_API_KEY: "test-only" });
    const code = await openCode(w);
    const real = globalThis.fetch;
    globalThis.fetch = (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch; // nothing leaves this computer
    w.h.env.TEST_MODE = "0";
    try {
      expect(need(await w.h.call("POST", purl(w, "/open"), { code, ackWarnings: true }, w.jar), 200).waiting).toBe(6);
      const r = need(await w.h.call("POST", purl(w, "/links"), {}, w.jar), 200);
      expect([r.sent, r.waiting]).toEqual([3, 3]); // half of the voters' 6 a day
      expect(need(await w.h.call("POST", purl(w, "/links"), {}, w.jar), 200).sent).toBe(0);
      w.h.clock.now += 24 * HOUR;
      const next = need(await w.h.call("POST", purl(w, "/links"), {}, w.jar), 200);
      expect([next.sent, next.waiting]).toEqual([3, 0]);
      const to = all<{ to_addr: string }>(w.h, "SELECT to_addr FROM mail_outbox WHERE kind = 'ballot-link' AND status = 'sent'").map((x) => x.to_addr);
      expect([to.length, new Set(to).size]).toEqual([6, 6]);
    } finally { globalThis.fetch = real; w.h.env.TEST_MODE = "1"; }
  });
  test("opening voting and each batch of links stay within 50 database queries and calls out with real mail, the free limit of one request", async () => {
    const w = await world({ n: 6, secondOwner: true });
    w.h.env.RESEND_API_KEY = "test-only";
    const code = await openCode(w);
    let queries = 0;
    const db = w.h.env.DB, real = globalThis.fetch;
    const counted = (s: any): any => ({ bind: (...v: unknown[]) => counted(s.bind(...v)), run: () => (queries++, s.run()), all: () => (queries++, s.all()), first: () => (queries++, s.first()), _inner: s });
    w.h.env.DB = { prepare: (q: string) => counted(db.prepare(q)), batch: (xs: any[]) => { queries += xs.length; return db.batch(xs.map((x) => x._inner)); } };
    globalThis.fetch = (async () => (queries++, new Response("{}", { status: 200 }))) as unknown as typeof fetch;
    w.h.env.TEST_MODE = "0";
    const used: number[] = [];
    try {
      for (const [path, body] of [["/open", { code }], ["/links", {}], ["/links", {}]] as const) { queries = 0; need(await w.h.call("POST", purl(w, path), body, w.jar), 200); used.push(queries); }
      queries = 0; need(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${w.aid}/links`, {}, w.jar), 200); used.push(queries);
    } finally { globalThis.fetch = real; w.h.env.TEST_MODE = "1"; w.h.env.DB = db; }
    for (const n of used) expect(n).toBeLessThanOrEqual(50);
  });
});

describe("a very large attendance", () => {
  test("opening is not refused because the sum of the mark times is larger than a JavaScript number holds exactly", async () => {
    const w = await world({ present: ["asha", "bharat", "chitra"] });
    // the largest exact whole number: with the other mark times added, the sum is beyond what JavaScript holds exactly
    w.h.raw.exec(`INSERT INTO att_marks (session_id, society_id, voter_id, method, marked_by, marked_at) VALUES ('${w.aid}', '${w.sid}', '${w.v.dev}', 'organizer', 'x', 9007199254740991)`);
    need(await open(w), 200);
  });
});

describe("what the terms say about the log is true with voting switched off", () => {
  test("emails about a list are under it, sign-in codes under none, and erasing the list leaves no line of it", async () => {
    const h = await makeHarness({ LEGACY_VOTING: "", RETENTION_DAYS: "30" });
    const { jar, sid } = await newList(h);
    need(await h.call("POST", `/api/lists/${sid}/team`, { email: "co@sample.example" }, jar), 201);
    const under = () => all<{ action: string }>(h, "SELECT action FROM activity_log WHERE society_id = ?", sid).map((x) => x.action);
    expect(under().some((a) => a.startsWith("email ") && !a.includes("otp"))).toBe(true);
    expect(under()).toContain("POST /api/lists");
    expect(all(h, "SELECT 1 FROM activity_log WHERE society_id <> '' AND action LIKE 'email otp%'").length).toBe(0);
    expect((await h.call("GET", `/api/lists/${sid}/activity.csv`, undefined, jar)).status).toBe(200);
    need(await h.call("POST", `/api/lists/${sid}/erase`, { confirm: "ERASE" }, jar), 200);
    expect(under()).toEqual([]);
  });
  test("an attendance list made from an uploaded sheet has its own log, which its Organizer can download", async () => {
    const h = await makeHarness({ LEGACY_VOTING: "" });
    const jar = await h.staff("organizer@sample.example");
    const x = need(await h.call("POST", "/api/attendance/rosters", { title: "Hall list", country: "India", format: "paste", text: "Flat,Name,Email\nA-1,Asha Sample,asha@sample.example\n" }, jar), 201);
    expect(one<{ society_id: string }>(h, "SELECT society_id FROM activity_log WHERE action = 'POST /api/attendance/rosters'").society_id).toBe(x.list.id);
    const csv = await h.call("GET", `/api/lists/${x.list.id}/activity.csv`, undefined, jar);
    expect(csv.status).toBe(200); expect(csv.text).toContain("POST /api/attendance/rosters");
  });
});

describe("the 24 hour timer", () => {
  test("deletes a ballot copy once its time is over, and no other", async () => {
    const w = await world(); need(await open(w), 200);
    need(await submit(w, linkOf(w.h, mail("asha"), "v"), yna(w, "yes", "no")), 201);
    w.h.raw.query("UPDATE pl_pdfs SET expires_at = ?").run(Date.now() + HOUR);
    await purge.scheduled(null, { DB: w.h.env.DB });
    expect(count(w.h, "pl_pdfs")).toBe(1);
    w.h.raw.query("UPDATE pl_pdfs SET expires_at = ?").run(Date.now() - 1);
    await purge.scheduled(null, { DB: w.h.env.DB });
    expect(count(w.h, "pl_pdfs")).toBe(0);
  });
});

// TOWNHALL (CHG-TOWNHALL-20261229-PUBLISHED): what is published is for members only.
const tokenOf = (h: Harness, email: string) => {
  const m = one<{ body: string } | null>(h, "SELECT body FROM mail_outbox WHERE to_addr = ? AND kind = 'list-link' ORDER BY id DESC", email);
  const x = m && /&l=([0-9a-f]{32})/.exec(m.body); if (!x) throw new Error(`no personal link for ${email}`); return x[1]!;
};
const linkFor = async (w: World, email: string) => { need(await w.h.call("POST", `/api/v/${w.slug}/published/link`, { email }), 200); return tokenOf(w.h, email); };
const ask = async (w: World, path: string, body: unknown) => need(await w.h.call("POST", `/api/v/${w.slug}/published/${path}`, body), 200);
/** What the page puts together: the list, then each published vote with its result, one request each. */
const view = async (w: World, l: string) => { const v = await ask(w, "view", { l }); return { ...v, polls: await Promise.all(v.polls.map(async (x: any) => ({ ...(await ask(w, "vote", { l, poll: x.id })), ...(await ask(w, "result", { l, poll: x.id })) }))) }; };
/** Counts the database statements of one request, each statement of a batch counted by itself. */
const statements = async (w: World, run: () => Promise<{ status: number }>) => {
  const db = w.h.env.DB; let n = 0;
  const wrap = (s: any): any => ({ ...s, bind: (...v: unknown[]) => wrap(s.bind(...v)), run: () => (n++, s.run()), all: () => (n++, s.all()), first: () => (n++, s.first()) });
  w.h.env.DB = { prepare: (q) => wrap(db.prepare(q)), batch: (xs) => (n += xs.length, db.batch(xs)) };
  try { const r = await run(); expect(r.status).toBe(200); return n; } finally { w.h.env.DB = db; }
};
const pdf = (w: World, what: string, l: string, poll?: string) => w.h.call("POST", `/api/v/${w.slug}/published/${what}.pdf`, { l, poll });
const DOWNLOADED = "This PDF has been downloaded by using the following email ID: ";

describe("the published records are for members only", () => {
  test("the mask: the last 4 characters before the @, and none of them when there are 4 or fewer", () => {
    expect(mask4("asha.sample@gmail.com")).toBe("*****mple@gmail.com");
    expect(mask4("abcde@x.example")).toBe("*****bcde@x.example");
    for (const short of ["abcd@gmail.com", "ab@gmail.com", "a@gmail.com"]) expect(mask4(short)).toBe("*****@gmail.com");
  });
  test("without a sign-in there is no list, and a link is mailed only to a member, with the same answer for anyone", async () => {
    const w = await world({ poll: false });
    for (const p of ["list", "list.pdf", "list.csv"]) expect((await w.h.call("GET", `/api/v/${w.slug}/${p}`)).status).toBe(401);
    expect((await w.h.call("GET", `/api/v/${w.slug}/list`, undefined, await w.h.member(w.slug, mail("asha")))).status).toBe(401);
    for (const l of [undefined, "0".repeat(32)]) expect((await w.h.call("POST", `/api/v/${w.slug}/published/view`, { l })).status).toBe(401);
    const stranger = need(await w.h.call("POST", `/api/v/${w.slug}/published/link`, { email: "stranger@sample.example" }), 200);
    const member = need(await w.h.call("POST", `/api/v/${w.slug}/published/link`, { email: mail("asha") }), 200);
    expect(stranger).toEqual(member);
    expect(() => tokenOf(w.h, "stranger@sample.example")).toThrow();
    const l = tokenOf(w.h, mail("asha"));
    const v = await view(w, l);
    expect(v.list.rows.map((r: any) => r.unit)).toEqual(["A-1", "B-2", "C-3", "D-4"]);
    expect(Object.keys(v.list.rows[0]).sort()).toEqual(["email", "name", "unit", "verifiedAt", "verifiedBy", "weight"]);
    expect(v.list.rows[0].email).toBe("*****@sample.example");
    expect(v.list.rows[1].email).toBe("*****arat@sample.example");
    expect(v.list.rows[0].verifiedBy).toBe("Organizer *****izer@sample.example");
    expect(v.list.rows[0].verifiedAt).not.toBe("Not recorded");
    expect(v.polls).toEqual([]);
    // the link stops with the membership, and with time
    w.h.raw.query("UPDATE voters SET status = 'removed' WHERE email = ?").run(mail("asha"));
    expect((await w.h.call("POST", `/api/v/${w.slug}/published/view`, { l })).status).toBe(401);
    const b = await linkFor(w, mail("bharat"));
    w.h.clock.now += 31 * 24 * HOUR;
    expect((await w.h.call("POST", `/api/v/${w.slug}/published/view`, { l: b })).status).toBe(401);
  });
  test("attendance is published before voting, frozen at opening, and who voted only after it closes; no choice and no address anywhere", async () => {
    const w = await world({ present: ["asha", "bharat"] });
    const l = await linkFor(w, mail("chitra"));
    expect((await view(w, l)).polls).toEqual([]);
    expect((await pdf(w, "attendance", l, w.pid)).status).toBe(404);
    need(await w.h.call("POST", purl(w, "/code"), {}, w.jar), 200);
    const early = await w.h.call("POST", purl(w, "/open"), { code: w.h.code("organizer@sample.example"), ackWarnings: true }, w.jar);
    expect(early.json.code).toBe("publish_attendance");
    need(await open(w), 200);
    let p = (await view(w, l)).polls[0];
    expect(p.rows.map((r: any) => [r.unit, r.present])).toEqual([["A-1", "Yes"], ["B-2", "Yes"], ["C-3", "No"], ["D-4", "No"]]);
    expect([p.onList.flats, p.attended.flats, p.whoVoted, p.voted]).toEqual([4, 2, false, null]);
    expect(p.rows.every((r: any) => r.voted === "" && r.votedAt === "")).toBe(true);
    expect((await pdf(w, "result", l, w.pid)).status).toBe(404);
    w.h.clock.now += HOUR;
    need(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${w.aid}/mark`, { voterId: w.v.chitra }, w.jar), 200);
    expect((await view(w, l)).polls[0].rows.find((r: any) => r.unit === "C-3").note).toBe("Marked after voting opened");
    expect(one<{ n: number }>(w.h, "SELECT COUNT(*) AS n FROM activity_log WHERE action LIKE 'Attendance marked after voting opened%'").n).toBe(1);
    for (const [who, a, b] of [["asha", "yes", "no"], ["bharat", "no", "yes"], ["chitra", "yes", "yes"]] as const) {
      if (who === "bharat" || who === "chitra") need(await w.h.call("POST", purl(w, "/links"), {}, w.jar), 200);
      need(await submit(w, linkOf(w.h, mail(who), "v"), yna(w, a, b)), 201);
    }
    await end(w);
    const v = await view(w, l);
    p = v.polls[0];
    expect([p.whoVoted, p.why]).toEqual([true, ""]);
    expect(p.rows.map((r: any) => [r.unit, r.voted, r.votedAt !== ""])).toEqual([["A-1", "Yes", true], ["B-2", "Yes", true], ["C-3", "Yes", true], ["D-4", "No", false]]);
    expect(p.rows[0].votedAt).not.toBe("Not recorded");
    expect(p.voted).toEqual({ flats: 3, weight: "3" });
    expect(p.result.questions.length).toBe(2);
    expect(need(await w.h.call("GET", `/api/v/${w.slug}/polls/${w.pid}`, undefined, w.jar), 200).totals).toEqual({ onList: { flats: 4, weight: "4" }, attended: { flats: 3, weight: "3" }, voted: { flats: 3, weight: "3" } });
    expect(JSON.stringify(v)).not.toMatch(/10\.0\.\d|abstain.*A-1|"sealed"|"ip"/);
    const pub = need(await w.h.call("GET", `/api/v/${w.slug}/polls/${w.pid}`, undefined, w.jar), 200);
    expect(pub.allowed).toBeUndefined();
    expect(JSON.stringify(pub)).not.toMatch(/@|A-1|Asha/i);
  });
  test("frozen means frozen: a later change to a record, or its removal, alters nothing; only verified voters and only the owner's columns", async () => {
    const w = await world({ present: ["asha", "bharat"] });
    need(await w.h.call("PUT", purl(w, "/homes"), { unit: "C-3", choice: "proxy", name: "Pat Proxy", email: "pat.proxy@sample.example" }, w.jar), 200);
    const l = await linkFor(w, mail("dev"));
    w.h.raw.query("UPDATE voters SET name = 'Unchecked Change' WHERE email = ?").run(mail("asha"));
    need(await open(w), 200);
    const before = (await view(w, l)).polls[0].rows;
    expect(JSON.stringify(before)).not.toMatch(/Unchecked|Pat Proxy|roxy/);
    expect(Object.keys(before[0]).sort()).toEqual(["email", "markedAt", "name", "note", "present", "unit", "verifiedBy", "voted", "votedAt", "weight"]);
    w.h.clock.now += HOUR;
    w.h.raw.query("UPDATE voters SET name = 'Later Name', unit = 'Z-9', unit_key = 'Z9' WHERE email = ?").run(mail("asha"));
    w.h.raw.query("INSERT INTO att_purge (society_id, voter_id) VALUES (?, ?)").run(w.sid, w.v.bharat!);
    w.h.raw.query("DELETE FROM att_marks WHERE voter_id = ?").run(w.v.bharat!);
    expect((await view(w, l)).polls[0].rows).toEqual(before);
  });
  test("who voted is left out when the figures could show a choice: too few, all alike, or weights that give it away", async () => {
    const run = async (votes: Array<[string, string, string]>, weights?: Record<string, string>) => {
      const w = await world({ weights });
      need(await open(w), 200);
      for (const [who, a, b] of votes) need(await submit(w, linkOf(w.h, mail(who), "v"), yna(w, a, b)), 201);
      await end(w);
      const l = await linkFor(w, mail("dev"));
      const p = (await view(w, l)).polls[0];
      const pub = need(await w.h.call("GET", `/api/v/${w.slug}/polls/${w.pid}`, undefined, w.jar), 200);
      const pdfs = await Promise.all(["attendance", "result"].map(async (x) => (await pdf(w, x, l, w.pid)).text));
      expect(p.result.questions[0].figures.every((f: any) => typeof f.percent === "number")).toBe(true); // percentages stay
      return { p, pub, pdfs };
    };
    const hidden = (x: Awaited<ReturnType<typeof run>>) => {
      expect([x.p.whoVoted, x.p.why, x.pub.why]).toEqual([false, WHO_VOTED_WHY, WHO_VOTED_WHY]);
      expect(x.p.rows.every((r: any) => r.voted === "" && r.votedAt === "")).toBe(true);
      for (const t of x.pdfs) { expect(t).toContain("Who voted is not shown for this vote"); expect(t).not.toContain("(Voted)"); }
    };
    const two = await run([["asha", "yes", "no"], ["bharat", "no", "yes"]]);
    hidden(two); expect(two.p.voted).toEqual({ flats: 2, weight: "2" });
    hidden(await run([["asha", "yes", "no"], ["bharat", "yes", "yes"], ["chitra", "yes", "abstain"]])); // the first point is unanimous
    const heavy = await run([["asha", "yes", "yes"], ["bharat", "no", "no"], ["chitra", "no", "no"]], { "A-1": "5" });
    hidden(heavy); // 71.4% can only be the unit of weight 5
    expect([heavy.p.voted, heavy.pub.totals.voted, heavy.p.onList.weight]).toEqual([{ flats: 3, weight: "" }, { flats: 3, weight: "" }, "8"]);
    const open4 = await run([["asha", "yes", "no"], ["bharat", "no", "yes"], ["chitra", "yes", "yes"], ["dev", "no", "no"]], { "A-1": "2", "B-2": "2", "C-3": "1", "D-4": "1" });
    expect(typeof open4.p.whoVoted).toBe("boolean");
  });
  test("the result is for members only: the personal link or a team sign-in, nothing without", async () => {
    const w = await world();
    need(await open(w), 200);
    for (const who of ["asha", "bharat", "chitra"]) need(await submit(w, linkOf(w.h, mail(who), "v"), yna(w, "yes", "no")), 201);
    await end(w);
    const url = `/api/v/${w.slug}/polls/${w.pid}`;
    for (const jar of [undefined, await w.h.member(w.slug, mail("dev"))]) {
      const r = await w.h.call("GET", url, undefined, jar);
      expect([r.status, r.json.result]).toEqual([401, undefined]);
    }
    expect((await w.h.call("GET", url, undefined, (await newList(w.h, { email: "other.org@sample.example" })).jar)).status).toBe(404);
    expect(need(await w.h.call("GET", url, undefined, w.jar), 200).result.voted).toBe(3);
    for (const path of ["result", "result.pdf", "vote"]) expect([path, (await w.h.call("POST", `/api/v/${w.slug}/published/${path}`, { poll: w.pid })).status]).toEqual([path, 401]);
    const l = await linkFor(w, mail("dev"));
    expect((await ask(w, "result", { l, poll: w.pid })).result.voted).toBe(3);
    expect((await pdf(w, "result", l, w.pid)).status).toBe(200);
  });
  test("a blank choice that is the only one that fits is a choice: the auditor's case, and every small weighted post", () => {
    const post = (max: number, percent: number[]) => ({ options: percent.length, max, alone: -1, blank: true, percent });
    expect(couldShowAChoice([5000, 1000, 1000], [post(1, [14.3, 14.3])])).toBe(true); // the weight of 5 can only have left the post blank
    // checked against every way of voting: whenever the guard shows, no voter has just one filling-in that fits the figures
    const all = [[1, 1, 2], [1, 1, 5], [1, 2, 3], [1, 2, 4], [2, 2, 3], [1, 1, 1, 2], [1, 2, 2, 3]];
    for (const [names, max] of [[2, 1], [3, 2]] as const) {
      const ballots: number[][] = [[]];
      for (let m = 1; m < 1 << names; m++) { const b = [...Array(names).keys()].filter((o) => m & (1 << o)); if (b.length <= max) ballots.push(b); }
      for (const w of all) {
        const total = w.reduce((a, b) => a + b, 0), seen = new Map<string, Array<Set<number>>>();
        const go = (i: number, chosen: number[]) => {
          if (i < w.length) { ballots.forEach((_, k) => go(i + 1, [...chosen, k])); return; }
          const key = [...Array(names).keys()].map((o) => Math.round((chosen.reduce((t, k, v) => t + (ballots[k]!.includes(o) ? w[v]! : 0), 0) / total) * 1000) / 10).join(",");
          const at = seen.get(key) ?? w.map(() => new Set<number>()); chosen.forEach((k, v) => at[v]!.add(k)); seen.set(key, at);
        };
        go(0, []);
        for (const [key, at] of seen) if (!couldShowAChoice(w.map((x) => x * 1000), [post(max, key.split(",").map(Number))])) expect([w, key, at.every((s) => s.size > 1)]).toEqual([w, key, true]);
      }
    }
  });
  test("the check takes a few thousandths of a second at the very most, whatever the vote", () => {
    const yn = (percent: number[]) => ({ options: 3, max: 1, alone: -1, blank: false, percent });
    const post = (percent: number[]) => ({ options: percent.length, max: 3, alone: -1, blank: true, percent });
    const cases: Array<[number[], ReturnType<typeof yn>[]]> = [];
    for (const n of [3, 5, 7, 8, 9, 10, 20, 300]) cases.push([Array.from({ length: n }, (_, i) => 1000 + i * 137), Array(3).fill(yn([40, 35, 25]))]);
    for (const n of [7, 20, 100, 300]) cases.push([Array.from({ length: n }, (_, i) => [850, 1000, 1200][i % 3]!), Array(3).fill(yn([55.5, 44.5, 0]))]);
    for (const n of [3, 5, 7]) cases.push([Array.from({ length: n }, (_, i) => 1000 + i * 137), [post([50, 40, 30, 20, 10, 10])]]);
    cases.push([[1000, 2000, 3000], Array(100).fill(yn([50, 50, 0]))]);
    for (const [w, q] of cases) {
      let best = Infinity; // the best of several runs: a busy test machine must not decide it
      for (let i = 0; i < 5; i++) { const from = performance.now(); couldShowAChoice(w, q); best = Math.min(best, performance.now() - from); }
      expect([w.length, q.length, best < 8]).toEqual([w.length, q.length, true]);
    }
    expect(couldShowAChoice(Array(5000).fill(1000), [yn([60, 40, 0])])).toBe(false); // equal weights stay exact at any size
    expect(couldShowAChoice(Array.from({ length: 8 }, (_, i) => (i % 2 ? 2000 : 1000)), [yn([50, 50, 0])])).toBe(true);
  });
  test("the check itself: what gives a choice away and what does not", () => {
    const yn = (...percent: number[]) => ({ options: 3, max: 1, alone: -1, blank: false, percent });
    expect(couldShowAChoice([1000, 1000], [yn(50, 50, 0)])).toBe(true);
    expect(couldShowAChoice([1000, 1000, 1000], [yn(66.7, 33.3, 0)])).toBe(false);
    expect(couldShowAChoice([1000, 1000, 1000], [yn(66.7, 33.3, 0), yn(0, 100, 0)])).toBe(true);
    expect(couldShowAChoice([5000, 1000, 1000], [yn(71.4, 28.6, 0)])).toBe(true);
    // 2, 2, 1, 1 split in halves: {2,1} or {2,1} the other way round, or {2} against {2,...}: nobody is pinned
    expect(couldShowAChoice([2000, 2000, 1000, 1000], [yn(50, 50, 0)])).toBe(false);
    // 3, 2, 1: a share of one half is the 3 alone or the 2 with the 1, on either side
    expect(couldShowAChoice([3000, 2000, 1000], [yn(50, 50, 0)])).toBe(false);
    // 4, 2, 2: one half is the 4 against both 2s, or the other way round, or ... a 2 can never be alone on a side
    expect(couldShowAChoice([4000, 2000, 2000], [yn(75, 25, 0)])).toBe(true);
    const post = (max: number, ...percent: number[]) => ({ options: percent.length, max, alone: -1, blank: true, percent });
    expect(couldShowAChoice([1000, 1000, 1000], [post(1, 33.3, 33.3)])).toBe(false);
    expect(couldShowAChoice([1000, 1000, 1000], [post(2, 100, 33.3)])).toBe(true);
    expect(couldShowAChoice([1000, 1000, 1000], [post(1, 0, 0)])).toBe(true); // all left blank
    expect(couldShowAChoice([5000, 1000, 1000], [post(1, 71.4, 28.6)])).toBe(true);
    // too much to check is left out
    expect(couldShowAChoice(Array.from({ length: 60 }, (_, i) => 1000 + i * 37), [yn(40, 35, 25)])).toBe(true);
  });
  test("each request of the members' page stays inside the free plan, however many votes are published", async () => {
    const w = await world();
    need(await open(w), 200);
    need(await submit(w, linkOf(w.h, mail("asha"), "v"), yna(w, "yes", "no")), 201);
    for (let i = 0; i < 6; i++) w.h.raw.query("INSERT INTO pl_polls SELECT id || ?, society_id, kind, ref_id, title, opens_at, closes_at, state, attendance_session_id, majorities_json, pub_id, weight_mode, questions_json, seal_salt, opened_at, opened_by, results_json, results_at, source_version + ?, created_by, created_at FROM pl_polls WHERE id = ?").run(`_${i}`, i + 1, w.pid);
    for (let i = 0; i < 6; i++) w.h.raw.query("INSERT INTO audit_entries SELECT society_id, -1 - ?, ts, type, hash, sig, replace(entry_json, ?, ?) FROM audit_entries WHERE type = 'poll.attendance_published' AND seq > 0 ORDER BY seq LIMIT 1").run(i, w.pid, `${w.pid}_${i}`);
    const l = await linkFor(w, mail("bharat"));
    const post = (path: string, body: unknown) => () => w.h.call("POST", `/api/v/${w.slug}/published/${path}`, body);
    expect((await ask(w, "view", { l })).polls.length).toBe(7);
    expect(await statements(w, post("view", { l }))).toBeLessThan(20);
    await end(w);
    const l2 = await linkFor(w, mail("bharat"));
    // the first read after the end also adds up and writes the result
    expect(await statements(w, () => w.h.call("GET", `/api/v/${w.slug}/polls/${w.pid}`, undefined, w.jar))).toBeLessThan(50);
    for (const path of ["view", "vote", "result", "list.pdf", "attendance.pdf", "result.pdf"]) expect([path, (await statements(w, post(path, { l: l2, poll: w.pid }))) < 40]).toEqual([path, true]);
  });
  test("the first members' request after the end also stays inside the free plan", async () => {
    const w = await world();
    need(await open(w), 200);
    for (const who of ["asha", "bharat", "chitra"]) need(await submit(w, linkOf(w.h, mail(who), "v"), yna(w, "yes", "no")), 201);
    await end(w);
    const l = await linkFor(w, mail("bharat"));
    expect(await statements(w, () => w.h.call("POST", `/api/v/${w.slug}/published/vote`, { l, poll: w.pid }))).toBeLessThan(50);
  });
  test("a link works for its own list only, is limited in number, and its mail never takes the day's voter allowance", async () => {
    const w = await world({ poll: false });
    const l = await linkFor(w, mail("asha"));
    const other = await newList(w.h, { email: "other.org@sample.example" });
    expect((await w.h.call("POST", `/api/v/${other.slug}/published/view`, { l })).status).toBe(401);
    for (let i = 0; i < 3; i++) await linkFor(w, mail("asha"));
    expect((await w.h.call("POST", `/api/v/${w.slug}/published/link`, { email: mail("asha") })).status).toBe(429);
    w.h.env.TEST_MODE = "0"; w.h.env.RESEND_API_KEY = "test-only"; w.h.env.MAIL_DAILY_CAP = "40"; // voters' pool 20, so links get 5
    w.h.clock.now += 24 * HOUR;
    const real = globalThis.fetch;
    globalThis.fetch = (async () => new Response("{}")) as any;
    try {
      for (const n of NAMES.slice(0, 4)) for (let i = 0; i < 3; i++) need(await w.h.call("POST", `/api/v/${w.slug}/published/link`, { email: mail(n) }), 200);
    } finally { globalThis.fetch = real; w.h.env.TEST_MODE = "1"; }
    const by = (status: string) => one<{ n: number }>(w.h, "SELECT COUNT(*) AS n FROM mail_outbox WHERE kind = 'list-link' AND status = ? AND created_at >= ?", status, w.h.clock.now).n;
    expect([by("sent"), by("capped")]).toEqual([5, 7]);
  });
  test("a result already written still shows its totals if the meeting notice changes later", async () => {
    const w = await world();
    need(await open(w), 200);
    await end(w);
    const first = need(await w.h.call("GET", `/api/v/${w.slug}/polls/${w.pid}`, undefined, w.jar), 200);
    w.h.raw.query("UPDATE mtg_meetings SET notice_version = notice_version + 1").run();
    expect(need(await w.h.call("GET", `/api/v/${w.slug}/polls/${w.pid}`, undefined, w.jar), 200).totals).toEqual(first.totals);
    expect(first.totals.voted).toEqual({ flats: 0, weight: "0" });
  });
  test("a very long email ID stays on the page of a PDF", () => {
    const doc = new Doc("footer", "", "This PDF has been downloaded by using the following email ID: " + "a".repeat(200) + "@sample.example");
    for (let i = 0; i < 100; i++) doc.text("line");
    const text = new TextDecoder().decode(doc.bytes());
    const said = [...text.matchAll(/BT \/F2 8\.5 Tf 48 \d+ Td \(([^)]*)\) Tj ET/g)].map((m) => m[1]!);
    expect(Math.max(...said.map((s) => s.length))).toBeLessThanOrEqual(104);
    expect(said.join("")).toContain("@sample.example");
  });
  test("each PDF names the email ID it was downloaded with and is logged; the ballot copy names nobody", async () => {
    const w = await world();
    need(await open(w), 200);
    const ballot = need(await submit(w, linkOf(w.h, mail("asha"), "v"), yna(w, "yes", "no")), 201);
    const copy = await w.h.call("POST", "/api/ballot/pdf", { p: ballot.pdfKey });
    expect(copy.status).toBe(200);
    expect(copy.text).not.toContain("downloaded by");
    expect(copy.text).not.toContain("@sample.example");
    await end(w);
    for (const who of [mail("bharat"), "organizer@sample.example"]) {
      const l = await linkFor(w, who);
      for (const what of ["list", "attendance", "result"]) {
        const r = await pdf(w, what, l, w.pid);
        expect([what, r.status, r.headers.get("content-type")]).toEqual([what, 200, "application/pdf"]);
        expect(r.text).toContain(DOWNLOADED + who);
        expect(r.text).not.toContain("10.0.");
      }
      expect(all(w.h, "SELECT 1 FROM activity_log WHERE email = ? AND action LIKE 'PDF downloaded:%'", who).length).toBe(3);
    }
    expect((await pdf(w, "list", "f".repeat(32))).status).toBe(401);
    const team = await w.h.call("GET", `/api/v/${w.slug}/list.pdf`, undefined, w.jar);
    expect(team.text).toContain(DOWNLOADED + "organizer@sample.example");
  });
});
