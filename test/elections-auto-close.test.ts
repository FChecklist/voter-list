// Elections, EL-5 (release 0.12.0): voting closes by itself at the stated closing time. There is no scheduled job, so the first request that reads or acts on
// the election after that time closes it, once, in one guarded batch, with closed_at = the stated time, a trail line and a signed audit entry.
import { describe, expect, test } from "bun:test";
import { RO, asMember, at, base, castAs, draft, emailOf, pick, staffUrl, toVoting, voterUrl, type World } from "./elections-world";

const q = (w: World, sql: string, ...a: unknown[]) => w.h.raw.query(sql).all(...(a as never[])) as any[];
const CLOSE = at("2026-11-20T18:00"); // the stated closing time of the standard set-up
async function story(votes = 3) {
  const w = await base({ voters: 8 }).then((b) => draft(b)); await toVoting(w);
  for (let i = 0; i < votes; i++) { const r = await castAs(w, emailOf(i), pick(w, { 1: [1], 2: [3] })); if (r.vote?.status !== 201) throw new Error("vote failed"); }
  return w;
}
const autoEntries = (w: World) => q(w, "SELECT seq, ts FROM audit_entries WHERE type = 'election.voting_closed_auto'");
const closeEvents = (w: World) => q(w, "SELECT n, ts, role, summary FROM el_events WHERE election_id = ? AND type = 'election.voting_closed'", w.eid);
const row = (w: World) => q(w, "SELECT status, closed_at FROM el_elections WHERE id = ?", w.eid)[0];

describe("the closing time itself", () => {
  test("a ballot one second before the closing time is accepted; at the closing time it is refused", async () => {
    const w = await story(0);
    w.h.clock.now = CLOSE - 1000;
    const ok = await castAs(w, emailOf(0), pick(w, { 1: [1] })); expect(ok.vote.status).toBe(201);
    expect(row(w).status).toBe("voting"); // not closed yet
    const a = await asMember(w, emailOf(1)); const sent = await w.h.call("POST", voterUrl(w, "/ballot-code"), {}, a); expect(sent.status).toBe(200);
    const opened = await w.h.call("POST", voterUrl(w, "/ballot"), { code: w.h.code(emailOf(1)) }, a); expect(opened.status).toBe(200);
    w.h.clock.now = CLOSE; // a ticket made one second ago cannot be used at the closing time
    const late = await w.h.call("POST", voterUrl(w, "/vote"), { ticket: opened.json.ticket, choices: pick(w, { 1: [2] }) }, a);
    expect([late.status, late.json.code]).toEqual([409, "too_late"]);
    expect((await castAs(w, emailOf(2), {})).sent.json.code).toBe("too_late");
    expect(q(w, "SELECT COUNT(*) AS n FROM el_voted")[0]).toEqual({ n: 1 });
  });
});

describe("status closes by itself", () => {
  test("the first read at the closing time records the close at the stated time, with a trail line and an audit entry that say so", async () => {
    const w = await story(); const nBefore = q(w, "SELECT COUNT(*) AS n FROM audit_entries")[0].n;
    w.h.clock.now = CLOSE - 1; expect((await w.h.call("GET", voterUrl(w))).json.status).toBe("voting");
    w.h.clock.now = CLOSE + 7 * 60_000; // nobody pressed CLOSE; the first look comes seven minutes late
    const pub = await w.h.call("GET", voterUrl(w)); expect(pub.json.status).toBe("closed"); expect(pub.json.dates.closedAt).toBe(CLOSE);
    expect(row(w)).toEqual({ status: "closed", closed_at: CLOSE });
    const ev = closeEvents(w); expect(ev).toHaveLength(1); expect(ev[0]).toMatchObject({ ts: CLOSE, role: "system" }); expect(ev[0].summary).toContain("by itself at the stated closing time");
    const au = autoEntries(w); expect(au).toHaveLength(1); expect(q(w, "SELECT COUNT(*) AS n FROM audit_entries")[0].n).toBe(nBefore + 1);
    const entry = q(w, "SELECT entry_json FROM audit_entries WHERE type = 'election.voting_closed_auto'")[0].entry_json as string; expect(entry).toContain(String(CLOSE));
    const trail = (await w.h.call("GET", voterUrl(w, "/trail"))).json.events; expect(trail.filter((e: any) => e.type === "election.voting_closed")).toHaveLength(1);
    // later reads change nothing and add nothing
    await w.h.call("GET", staffUrl(w), undefined, w.jar); await w.h.call("GET", voterUrl(w)); expect(autoEntries(w)).toHaveLength(1); expect(closeEvents(w)).toHaveLength(1);
  });

  test("every screen agrees: staff list and detail, public list and detail, my page, the count view", async () => {
    const w = await story(); w.h.clock.now = CLOSE + 60_000;
    const list = (await w.h.call("GET", `/api/lists/${w.sid}/elections`, undefined, w.jar)).json.elections; expect(list[0].status).toBe("closed");
    expect((await w.h.call("GET", staffUrl(w), undefined, w.jar)).json).toMatchObject({ status: "closed", next: "Count the votes.", dates: { closedAt: CLOSE } });
    expect((await w.h.call("GET", `/api/v/${w.slug}/elections`)).json.elections[0].status).toBe("closed");
    expect((await w.h.call("GET", voterUrl(w))).json.turnout).toEqual({ voted: 3, eligible: 8 });
    const me = (await w.h.call("GET", voterUrl(w, "/me"), undefined, await asMember(w, emailOf(5)))).json; expect(me.canVoteNow).toBe(false);
    expect(closeEvents(w)).toHaveLength(1);
  });

  test("it happens once under parallel requests", async () => {
    const w = await story(); w.h.clock.now = CLOSE + 1000;
    const ro = await asMember(w, RO), me = await asMember(w, emailOf(4));
    const calls = [
      () => w.h.call("GET", voterUrl(w)), () => w.h.call("GET", voterUrl(w)), () => w.h.call("GET", staffUrl(w), undefined, w.jar), () => w.h.call("GET", `/api/lists/${w.sid}/elections`, undefined, w.jar),
      () => w.h.call("GET", voterUrl(w, "/trail")), () => w.h.call("GET", voterUrl(w, "/me"), undefined, me), () => w.h.call("POST", voterUrl(w, "/count"), {}, ro), () => w.h.call("GET", `/api/v/${w.slug}/elections`),
    ];
    const rs = await Promise.all([...calls, ...calls].map((c) => c()));
    for (const r of rs) expect([200, 201, 409]).toContain(r.status); // no 500 and no 503 for the people who lost the race
    expect(closeEvents(w)).toHaveLength(1); expect(autoEntries(w)).toHaveLength(1);
    const ns = q(w, "SELECT n FROM el_events WHERE election_id = ? ORDER BY n", w.eid).map((x) => x.n); expect(ns).toEqual(ns.map((_, i) => i + 1)); // the trail has no gap and no repeat
    expect(row(w).closed_at).toBe(CLOSE);
  });
});

describe("the count does not need a manual CLOSE", () => {
  test("the inspector of elections counts after the closing time with nobody having pressed CLOSE", async () => {
    const w = await story();
    w.h.clock.now = CLOSE - 1000; const ro = await asMember(w, RO); expect((await w.h.call("POST", voterUrl(w, "/count"), {}, ro)).json.code).toBe("not_closed"); // still open: no count
    expect(row(w).status).toBe("voting");
    w.h.clock.now = CLOSE + 5 * 60_000; const ro2 = await asMember(w, RO);
    const c = await w.h.call("POST", voterUrl(w, "/count"), {}, ro2); expect(c.status).toBe(201);
    expect(row(w).status).toBe("counted"); expect(row(w).closed_at).toBe(CLOSE);
    expect(q(w, "SELECT COUNT(*) AS n FROM audit_entries WHERE type = 'election.voting_closed'")[0].n).toBe(0); // no person closed it
    expect(autoEntries(w)).toHaveLength(1);
  });
});

describe("the other actions on a closed election", () => {
  test("extending is impossible once the time has passed, even if nobody had closed it yet; a late CLOSE changes nothing", async () => {
    const w = await story(); w.h.clock.now = CLOSE + 1000;
    const x = await w.h.call("POST", staffUrl(w, "/extend"), { until: "2026-11-20T20:00", reason: "Many people could not sign in." }, w.jar);
    expect([x.status, x.json.code]).toEqual([409, "bad_status"]); expect(row(w)).toEqual({ status: "closed", closed_at: CLOSE });
    const c = await w.h.call("POST", staffUrl(w, "/close"), { confirm: "CLOSE" }, w.jar); expect([c.status, c.json.code]).toEqual([409, "bad_status"]);
    expect(row(w).closed_at).toBe(CLOSE); expect(q(w, "SELECT voting_close_at FROM el_elections")[0].voting_close_at).toBe(CLOSE);
  });

  test("a manual early close with a reason stays as it was: it needs the reason and records its own time", async () => {
    const w = await story(); const early = at("2026-11-20T12:00"); w.h.clock.now = early;
    expect((await w.h.call("POST", staffUrl(w, "/close"), { confirm: "CLOSE" }, w.jar)).json.code).toBe("need_reason");
    const ok = await w.h.call("POST", staffUrl(w, "/close"), { confirm: "CLOSE", reason: "Everyone on the list has voted." }, w.jar); expect(ok.status).toBe(200);
    expect(row(w)).toEqual({ status: "closed", closed_at: early }); expect(autoEntries(w)).toHaveLength(0);
    expect(q(w, "SELECT COUNT(*) AS n FROM audit_entries WHERE type = 'election.voting_closed'")[0].n).toBe(1);
  });

  test("an extension made in time moves the time the election closes by itself", async () => {
    const w = await story();
    expect((await w.h.call("POST", staffUrl(w, "/extend"), { until: "2026-11-20T20:00", reason: "Many people could not sign in." }, w.jar)).status).toBe(200);
    w.h.clock.now = CLOSE + 60_000; expect((await w.h.call("GET", voterUrl(w))).json.status).toBe("voting");
    w.h.clock.now = at("2026-11-20T20:00"); const p = await w.h.call("GET", voterUrl(w)); expect(p.json.status).toBe("closed"); expect(p.json.dates.closedAt).toBe(at("2026-11-20T20:00"));
  });
});

describe("fail closed when the rule that stops a manual CLOSE is broken", () => {
  test("a standing candidate on the team: it is not closed, no late vote, no count, no extension; once mended the next request closes it at the stated time", async () => {
    const w = await story();
    const standing = q(w, "SELECT email FROM el_nominations WHERE status = 'accepted' ORDER BY id LIMIT 1")[0].email as string;
    w.jar = await w.h.staff(w.organizer);
    expect((await w.h.call("POST", `/api/lists/${w.sid}/team`, { email: standing }, w.jar)).status).toBe(201);
    w.h.clock.now = CLOSE + 60_000;
    const v = await w.h.call("GET", voterUrl(w)); expect(v.json.status).toBe("voting"); // not closed by itself: the rule is broken
    expect(autoEntries(w)).toHaveLength(0); expect(closeEvents(w)).toHaveLength(0);
    expect((await castAs(w, emailOf(6), {})).sent.json.code).toBe("too_late"); // but no vote is taken
    expect(q(w, "SELECT COUNT(*) AS n FROM el_voted")[0]).toEqual({ n: 3 });
    const ro = await asMember(w, RO); expect((await w.h.call("POST", voterUrl(w, "/count"), {}, ro)).json.code).toBe("not_closed"); // and nothing is counted
    const x = await w.h.call("POST", staffUrl(w, "/extend"), { until: "2026-11-20T20:00", reason: "More people asked for more time." }, w.jar); expect(x.status).toBe(409);
    expect((await w.h.call("POST", staffUrl(w, "/close"), { confirm: "CLOSE" }, w.jar)).json.code).toBe("staff_stands");
    expect(row(w).status).toBe("voting");
    // mended: the person no longer stands; the very next request closes it, recorded at the stated time
    q(w, "UPDATE el_nominations SET status = 'withdrawn' WHERE email = ?", standing);
    w.h.clock.now = CLOSE + 3 * 3_600_000; expect((await w.h.call("GET", voterUrl(w))).json.status).toBe("closed");
    expect(row(w)).toEqual({ status: "closed", closed_at: CLOSE }); expect(autoEntries(w)).toHaveLength(1);
  });
});

describe("the time comparison is at-or-after, in both places", () => {
  test("at exactly the closing time the first read closes it; one millisecond before it does not (fails if the guarded close became strictly-after)", async () => {
    const w = await story(1);
    w.h.clock.now = CLOSE - 1; expect((await w.h.call("GET", voterUrl(w))).json.status).toBe("voting"); expect(row(w).status).toBe("voting");
    w.h.clock.now = CLOSE; expect((await w.h.call("GET", voterUrl(w))).json.status).toBe("closed");
    expect(row(w)).toEqual({ status: "closed", closed_at: CLOSE }); expect(autoEntries(w)).toHaveLength(1);
  });
});

describe("a close that cannot be written never breaks a read (the audit blocker)", () => {
  const reads = (w: World, jar = w.jar) => [
    () => w.h.call("GET", voterUrl(w)), () => w.h.call("GET", voterUrl(w, "/trail")), () => w.h.call("GET", `/api/v/${w.slug}/elections`),
    () => w.h.call("GET", staffUrl(w), undefined, jar), () => w.h.call("GET", `/api/lists/${w.sid}/elections`, undefined, jar),
  ];
  test("a broken signing key: every read answers 200 with the row as stored, votes are refused, nothing is counted, and once the key is mended the next request closes it", async () => {
    const w = await story(); const good = w.h.env.SIGNING_KEY; const nTrail = q(w, "SELECT COUNT(*) AS n FROM el_events")[0].n;
    w.h.clock.now = CLOSE + 60_000; const ro = await asMember(w, RO), me = await asMember(w, emailOf(5));
    w.h.env.SIGNING_KEY = "not a key";
    const logged: string[] = []; const orig = console.error; console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };
    try {
      for (const call of reads(w)) { const r = await call(); expect(r.status).toBe(200); }
      expect((await w.h.call("GET", voterUrl(w))).json.status).toBe("voting"); // as stored
      expect((await w.h.call("GET", `/api/lists/${w.sid}/elections`, undefined, w.jar)).json.elections[0].status).toBe("voting");
      expect((await w.h.call("GET", voterUrl(w, "/me"), undefined, me)).json.canVoteNow).toBe(false);
      expect((await castAs(w, emailOf(6), {})).sent.json.code).toBe("too_late"); // the clock still refuses votes
      const c = await w.h.call("POST", voterUrl(w, "/count"), {}, ro); expect([c.status, c.json.code]).toEqual([409, "not_closed"]); // a plain error, no result
      expect([409]).toContain((await w.h.call("POST", staffUrl(w, "/extend"), { until: "2026-11-20T20:00", reason: "More time was asked for." }, w.jar)).status);
    } finally { console.error = orig; }
    expect(logged.length).toBeGreaterThan(0); for (const l of logged) { expect(l).not.toContain("sample.example"); expect(l).toContain(w.eid); }
    expect(row(w).status).toBe("voting"); expect(q(w, "SELECT COUNT(*) AS n FROM el_voted")[0]).toEqual({ n: 3 }); expect(q(w, "SELECT COUNT(*) AS n FROM el_events")[0].n).toBe(nTrail);
    expect((await w.h.call("POST", voterUrl(w, "/declare"), {}, ro)).status).toBeGreaterThanOrEqual(400);
    w.h.env.SIGNING_KEY = good; // mended: the next request retries and closes it at the stated time
    expect((await w.h.call("GET", voterUrl(w))).json.status).toBe("closed"); expect(row(w)).toEqual({ status: "closed", closed_at: CLOSE });
  });

  test("one broken election beside a good one: the lists and the good election are unaffected, the broken one is served as stored", async () => {
    const b = await base({ voters: 8 }); const w1 = await draft(b); const w2 = await draft(b, { body: { title: "Second election 2027" } });
    await toVoting(w1); w2.h.clock.now = at("2026-11-10T10:00"); w2.jar = await w2.h.staff(w2.organizer); w2.coJar = await w2.h.staff("co@sample.example"); await toVoting(w2); w1.jar = w2.jar = await w2.h.staff(w2.organizer);
    q(w1, `CREATE TRIGGER boom BEFORE UPDATE ON el_elections WHEN NEW.id = '${w1.eid}' AND NEW.status = 'closed' BEGIN SELECT RAISE(ABORT, 'disk failure'); END`);
    w1.h.clock.now = CLOSE + 1000; const logged: string[] = []; const orig = console.error; console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };
    try {
      const pub = await w1.h.call("GET", `/api/v/${w1.slug}/elections`); expect(pub.status).toBe(200);
      const st = Object.fromEntries(pub.json.elections.map((e: any) => [e.id, e.status])); expect(st).toEqual({ [w1.eid]: "voting", [w2.eid]: "closed" });
      const sl = await w1.h.call("GET", `/api/lists/${w1.sid}/elections`, undefined, w1.jar); expect(sl.status).toBe(200); expect(sl.json.elections).toHaveLength(2);
      expect((await w1.h.call("GET", voterUrl(w1))).status).toBe(200); expect((await w1.h.call("GET", voterUrl(w1, "/trail"))).status).toBe(200); expect((await w1.h.call("GET", staffUrl(w1), undefined, w1.jar)).status).toBe(200);
      expect((await w2.h.call("GET", voterUrl(w2))).json.status).toBe("closed");
    } finally { console.error = orig; }
    expect(logged.length).toBeGreaterThan(0); expect(logged.join("\n")).not.toContain("sample.example");
    expect(q(w1, "SELECT id, status FROM el_elections ORDER BY id").find((r) => r.id === w1.eid)!.status).toBe("voting");
  });
});

describe("what the staff are told when the close is blocked", () => {
  test("a standing candidate on the team: the staff view says why it has not closed and what to do, not that it closes by itself", async () => {
    const w = await story();
    const standing = q(w, "SELECT email FROM el_nominations WHERE status = 'accepted' ORDER BY id LIMIT 1")[0].email as string;
    w.jar = await w.h.staff(w.organizer); await w.h.call("POST", `/api/lists/${w.sid}/team`, { email: standing }, w.jar);
    w.h.clock.now = CLOSE - 60_000; expect((await w.h.call("GET", staffUrl(w), undefined, w.jar)).json.next).toContain("closes by itself");
    w.h.clock.now = CLOSE + 60_000; const v = (await w.h.call("GET", staffUrl(w), undefined, w.jar)).json;
    expect(v.status).toBe("voting"); expect(v.next).toContain("NOT closed"); expect(v.next).toContain("Remove that person"); expect(v.next).not.toContain("closes by itself");
    expect((await w.h.call("GET", voterUrl(w))).json.next).not.toContain("closes by itself");
  });
});

describe("the proxy register treats an election past its closing time as over", () => {
  test("scopeFacts says over for a voting election at or after the closing time, even while it is not recorded closed", async () => {
    const { scopeFacts } = await import("../src/proxies");
    const w = await story(0);
    expect((await scopeFacts(w.h.env, w.sid, "election", w.eid, CLOSE - 1))!.over).toBe(false);
    expect((await scopeFacts(w.h.env, w.sid, "election", w.eid, CLOSE))!.over).toBe(true);
  });
});
