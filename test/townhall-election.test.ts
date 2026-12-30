// TOWNHALL, the owner's voting process (29 Dec 2026): an election voted by the emailed link, one vote per flat, published by the software.
import { describe, expect, test } from "bun:test";
import { at, asMember, base, cand, draft, emailOf, staffUrl, toFinal, voterUrl, type World } from "./elections-world";

const need = (r: { status: number; json: any; text: string }, status: number) => { if (r.status !== status) throw new Error(`expected ${status}, got ${r.status}: ${r.text.slice(0, 300)}`); return r.json; };
const linkOf = (w: World, email: string) => {
  for (const m of w.h.raw.query("SELECT body FROM mail_outbox WHERE to_addr = ? ORDER BY id DESC").all(email) as Array<{ body: string }>) { const x = /#v=([0-9a-f]{32})/.exec(m.body); if (x) return x[1]!; }
  throw new Error("no voting link for " + email);
};
const PLAN = [{ title: "President", seats: 1, run: [0, 1] }];

async function world(open = true) {
  const b = await base({ voters: 6, env: { LEGACY_VOTING: "" } });
  const w = await draft(b, { posts: PLAN });
  await toFinal(w, PLAN);
  w.h.clock.now = at("2026-11-20T09:30");
  w.jar = await w.h.staff(w.organizer);
  const aid = need(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions`, { title: "Election day", startsAt: "2026-11-20T10:00", place: "Hall", mode: "offline" }, w.jar), 201).session.id;
  for (const r of w.h.raw.query("SELECT id FROM voters WHERE status = 'approved'").all() as Array<{ id: string }>) need(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${aid}/mark`, { voterId: r.id }, w.jar), 200);
  const pid = need(await w.h.call("POST", `/api/lists/${w.sid}/polls`, { kind: "election", refId: w.eid, opensAt: "2026-11-20T09:00", closesAt: "2026-11-21T18:00", attendanceSessionId: aid }, w.jar), 201).id as string;
  if (!open) return { w, pid, aid };
  need(await w.h.call("POST", `/api/lists/${w.sid}/polls/${pid}/publish-attendance`, {}, w.jar), 200);
  need(await w.h.call("POST", `/api/lists/${w.sid}/polls/${pid}/code`, {}, w.jar), 200);
  need(await w.h.call("POST", `/api/lists/${w.sid}/polls/${pid}/open`, { code: w.h.code(w.organizer), ackWarnings: true }, w.jar), 200);
  need(await w.h.call("POST", `/api/lists/${w.sid}/polls/${pid}/links`, {}, w.jar), 200);
  need(await w.h.call("POST", `/api/lists/${w.sid}/polls/${pid}/links`, {}, w.jar), 200);
  return { w, pid, aid };
}

describe("an election by the emailed link", () => {
  test("a voter added to the list after the notice can be added to the election until voting opens, is emailed, and votes", async () => {
    const { w, pid, aid } = await world(false);
    const add = (body: unknown) => w.h.call("POST", `/api/lists/${w.sid}/polls/${pid}/voters`, body, w.jar);
    expect((await add({ email: "late@sample.example" })).json.code).toBe("not_on_list");
    w.h.raw.query("UPDATE att_sessions SET status = 'closed'").run();
    expect((await add({ email: "late@sample.example" })).json.code).toBe("session_closed");
    w.h.raw.query("UPDATE att_sessions SET status = 'open'").run();
    need(await w.h.call("POST", `/api/lists/${w.sid}/reopen`, { reason: "A new owner", confirm: "REOPEN" }, w.jar), 200);
    need(await w.h.call("POST", `/api/lists/${w.sid}/records`, { unit: "B-9", name: "Late Owner", mobile: "9000000999", capacity: "Owner", email: "late@sample.example" }, w.jar), 201);
    need(await w.h.call("POST", `/api/lists/${w.sid}/publish/frozen`, { eventName: "Committee election", eventType: "election", confirm: "FREEZE", closeNow: true, ackWarnings: true, ackPending: true }, w.jar), 201);
    const r = need(await add({ email: "late@sample.example" }), 201);
    expect(r.mailed).toBe(true); expect(r.homes.map((h: any) => h.unit)).toContain("B-9");
    expect((await add({ email: "late@sample.example" })).json.code).toBe("exists");
    const body = (w.h.raw.query("SELECT body FROM mail_outbox WHERE to_addr = 'late@sample.example' ORDER BY id DESC").get() as { body: string }).body;
    expect(body).toContain("added this email address as a voter"); expect(body).toMatch(/#a=[0-9a-f]{32}/);
    expect((w.h.raw.query("SELECT COUNT(*) AS n FROM activity_log WHERE action LIKE 'Voter added to the election%'").get() as { n: number }).n).toBe(1);
    const late = (w.h.raw.query("SELECT id FROM voters WHERE email = 'late@sample.example'").get() as { id: string }).id;
    need(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${aid}/mark`, { voterId: late }, w.jar), 200);
    need(await w.h.call("POST", `/api/lists/${w.sid}/polls/${pid}/publish-attendance`, {}, w.jar), 200);
  need(await w.h.call("POST", `/api/lists/${w.sid}/polls/${pid}/code`, {}, w.jar), 200);
    expect(need(await w.h.call("POST", `/api/lists/${w.sid}/polls/${pid}/open`, { code: w.h.code(w.organizer), ackWarnings: true }, w.jar), 200).waiting).toBe(7);
    for (let i = 0; i < 2; i++) need(await w.h.call("POST", `/api/lists/${w.sid}/polls/${pid}/links`, {}, w.jar), 200);
    need(await w.h.call("POST", "/api/ballot/submit", { v: linkOf(w, "late@sample.example"), answers: { [w.posts[0]!.id]: [cand(w, 0)] }, confirm: "FINAL" }), 201);
    expect((await add({ email: emailOf(0) })).json.code).toBe("opened");
  });
  test("candidates are chosen by the rules, one final submit for a flat, and the software publishes who is elected", async () => {
    const { w, pid } = await world();
    const post = w.posts[0]!.id;
    const view = need(await w.h.call("POST", "/api/ballot/view", { v: linkOf(w, emailOf(0)) }), 200);
    expect(view.questions[0].max).toBe(1); expect(view.questions[0].options.length).toBe(2);
    const vote = (i: number, ids: string[]) => w.h.call("POST", "/api/ballot/submit", { v: linkOf(w, emailOf(i)), answers: { [post]: ids }, confirm: "FINAL" });
    expect((await vote(0, [cand(w, 0), cand(w, 1)])).json.code).toBe("too_many");
    expect((await vote(0, ["someone-else"])).json.code).toBe("bad_choice");
    for (const [i, ids] of [[0, [cand(w, 0)]], [1, [cand(w, 0)]], [2, [cand(w, 1)]], [3, []]] as Array<[number, string[]]>) need(await vote(i, ids), 201);
    expect((await vote(0, [cand(w, 1)])).json.code).toBe("already_voted");
    w.h.clock.now = at("2026-11-21T18:00");
    const res = need(await w.h.call("GET", `/api/v/${w.slug}/polls/${pid}`, undefined, w.jar), 200).result;
    expect(res.voted).toBe(4);
    expect(res.questions[0].outcome).toBe("Elected: Asha Sample");
  });
  test("nobody is added to a cancelled election, and nobody is emailed about it", async () => {
    const { w, pid } = await world(false);
    need(await w.h.call("POST", staffUrl(w, "/cancel"), { confirm: "CANCEL", reason: "The hall is not free on that day." }, w.jar), 200);
    const r = await w.h.call("POST", `/api/lists/${w.sid}/polls/${pid}/voters`, { email: emailOf(0) }, w.jar);
    expect([r.status, r.json.code]).toEqual([409, "canceled"]);
    expect((w.h.raw.query("SELECT COUNT(*) AS n FROM mail_outbox WHERE subject LIKE 'Added as a voter%'").get() as { n: number }).n).toBe(0);
  });
  test("the earlier ways of voting and counting by hand are refused", async () => {
    const { w } = await world();
    const jar = await asMember(w, emailOf(0));
    for (const [url, body, j] of [[voterUrl(w, "/ballot-code"), {}, jar], [voterUrl(w, "/ballot"), { code: "123456" }, jar], [voterUrl(w, "/vote"), { ticket: "0".repeat(32), choices: {} }, jar], [staffUrl(w, "/count"), {}, w.jar]] as const) {
      const r = await w.h.call("POST", url, body, j);
      expect([r.status, r.json.code]).toEqual(r.status === 409 ? [409, "secret_link_only"] : [r.status, r.json.code]);
      expect(r.status).toBeGreaterThanOrEqual(400);
    }
    expect((w.h.raw.query("SELECT COUNT(*) AS n FROM el_voted").get() as { n: number }).n).toBe(0);
  });
});
