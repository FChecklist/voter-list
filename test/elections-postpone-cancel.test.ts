// Elections, EL-2 (release 0.13.0): postpone and cancel an election.
//   Postpone: draft, notice, candidates_final, voting. A written reason, the same date checks as when the election was made, a new notice version, a public record of
//   the old and new dates. After voting has opened only the closing time moves, only later, and the ballots already cast stay sealed and valid.
//   Cancel: draft, notice, candidates_final, voting, closed. A written reason and the typed word CANCEL. Final. No vote, count, declaration or result afterwards.
import { describe, expect, test } from "bun:test";
import { scopeFacts } from "../src/proxies";
import { AGENT, RO, asMember, at, base, castAs, closeAndCount, draft, emailOf, pick, staffUrl, standardVotes, toFinal, toVoting, voterUrl, notice, type World } from "./elections-world";

const q = (w: World, sql: string, ...a: unknown[]) => w.h.raw.query(sql).all(...(a as never[])) as any[];
const CLOSE = at("2026-11-20T18:00");
const REASON = "The hall is not free on that day.";
const post = (w: World, schedule: Record<string, string>, reason: unknown = REASON, jar = w.jar) => w.h.call("POST", staffUrl(w, "/postpone"), { schedule, reason }, jar);
const cancel = (w: World, reason: unknown = "The association meeting decided to hold a fresh election.", confirm: unknown = "CANCEL", jar = w.jar) => w.h.call("POST", staffUrl(w, "/cancel"), { confirm, reason }, jar);
const row = (w: World) => q(w, "SELECT status, cancelled_at, cancelled_from, notice_version, voting_close_at, voting_open_at FROM el_elections WHERE id = ?", w.eid)[0];
const audit = (w: World, type: string) => q(w, "SELECT seq FROM audit_entries WHERE type = ?", type).length;
const NEW = { nominationsOpen: "2026-11-13T10:00", nominationsClose: "2026-11-15T18:00", withdrawalClose: "2026-11-16T18:00", votingOpen: "2026-11-22T09:00", votingClose: "2026-11-22T18:00" };

async function drafted(mode = "online") { return draft(await base({ voters: 8 }), { mode }); }
async function noticed() { const w = await drafted(); expect((await notice(w)).status).toBe(200); return w; }
async function voting(votes = 3) {
  const w = await drafted(); await toVoting(w);
  for (let i = 0; i < votes; i++) { const r = await castAs(w, emailOf(i), pick(w, { 1: [1], 2: [3] })); if (r.vote?.status !== 201) throw new Error("vote failed " + JSON.stringify(r.vote?.json ?? r.opened?.json ?? r.sent?.json)); }
  return w;
}
async function closed() { const w = await voting(3); w.h.clock.now = CLOSE + 60_000; expect((await w.h.call("GET", staffUrl(w), undefined, w.jar)).json.status).toBe("closed"); return w; }

describe("postpone before voting opens", () => {
  test("a draft: the dates move with a reason; the order and the reason are checked as when the election was made", async () => {
    const w = await drafted();
    expect((await post(w, { votingClose: "2026-11-21T18:00" }, "short")).json.code).toBe("need_reason");
    expect((await post(w, { votingClose: "2026-11-21T18:00" }, null)).json.code).toBe("need_reason");
    expect((await post(w, {})).json.code).toBe("same_schedule");
    expect((await post(w, { votingClose: "2026-11-20T09:00" })).json.code).toBe("bad_order");          // closes when it opens
    expect((await post(w, { votingOpen: "2026-11-11T09:00" })).json.code).toBe("bad_order");           // opens before the nominations end
    expect((await post(w, { votingOpen: "not a time" })).json.code).toBe("bad_time");
    expect(row(w).notice_version).toBe(1);
    const r = await post(w, { ...NEW }); expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ mailed: false, audit: expect.any(Number), election: { noticeVersion: 2, status: "draft", schedule: { votingOpen: "2026-11-22T09:00", votingClose: "2026-11-22T18:00" } } });
    expect(audit(w, "election.postponed")).toBe(1);
    expect((await w.h.call("GET", voterUrl(w))).status).toBe(404); // a draft is still not public
  });

  test("the notice stage: new dates, a new notice version, one public record with the old and the new dates and the reason, one signed entry; nobody is e-mailed", async () => {
    const w = await noticed(); const mails = q(w, "SELECT COUNT(*) AS n FROM mail_outbox")[0].n;
    const r = await post(w, { ...NEW }); expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ mailed: false, recipients: 8, election: { noticeVersion: 2, status: "notice" } });
    expect(q(w, "SELECT COUNT(*) AS n FROM mail_outbox")[0].n).toBe(mails); // the existing path sends nothing for an election notice, and nothing new is added
    const pub = (await w.h.call("GET", voterUrl(w))).json;
    expect(pub.noticeVersion).toBe(2); expect(pub.schedule).toMatchObject({ votingOpen: "2026-11-22T09:00", nominationsOpen: "2026-11-13T10:00" });
    expect(pub.scheduleHistory).toHaveLength(1);
    expect(pub.scheduleHistory[0]).toMatchObject({ noticeVersion: 2, reason: REASON, from: { votingOpen: "2026-11-20T09:00", votingClose: "2026-11-20T18:00", nominationsOpen: "2026-11-12T10:00" }, to: { votingOpen: "2026-11-22T09:00", votingClose: "2026-11-22T18:00", nominationsOpen: "2026-11-13T10:00" } });
    const ev = (await w.h.call("GET", voterUrl(w, "/trail"))).json.events.filter((e: any) => e.type === "election.postponed");
    expect(ev).toHaveLength(1); expect(ev[0].summary).toContain("2026-11-20 09:00"); expect(ev[0].summary).toContain("2026-11-22 09:00"); expect(ev[0].summary).toContain(REASON); expect(ev[0].summary).toContain("notice version 2");
    expect(audit(w, "election.postponed")).toBe(1);
    expect((await w.h.call("GET", `/api/v/${w.slug}/elections`)).json.elections[0]).toMatchObject({ noticeVersion: 2, votingOpens: "2026-11-22T09:00" });
    // a second one makes version 3 and keeps the first record
    expect((await post(w, { votingClose: "2026-11-23T18:00" }, "Held up again by the hall.")).json.election.noticeVersion).toBe(3);
    expect((await w.h.call("GET", voterUrl(w))).json.scheduleHistory.map((h: any) => h.noticeVersion)).toEqual([2, 3]);
  });

  test("the notice stage: a new date must be in the future, and nominations that have opened cannot be un-opened", async () => {
    const w = await noticed(); w.h.clock.now = at("2026-11-12T11:00"); // nominations are open
    expect((await post(w, { nominationsOpen: "2026-11-13T10:00" })).json.code).toBe("date_passed");
    expect((await post(w, { nominationsClose: "2026-11-12T10:30" })).json.code).toBe("date_in_past");
    expect(row(w).notice_version).toBe(1);
    expect((await post(w, { nominationsClose: "2026-11-16T10:00", withdrawalClose: "2026-11-16T18:00" })).status).toBe(200); // the window may be made longer
    expect(row(w).notice_version).toBe(2);
  });

  test("with the final candidate list published only the voting times move; voting then opens late and a vote before the new start is refused", async () => {
    const w = await drafted(); await toFinal(w);
    expect((await post(w, { nominationsClose: "2026-11-15T10:00" })).json.code).toBe("candidates_fixed");
    expect((await post(w, { votingOpen: "2026-11-15T18:30" })).json.code).toBe("date_in_past");
    const r = await post(w, { votingOpen: "2026-11-22T09:00", votingClose: "2026-11-22T18:00" }); expect(r.status).toBe(200); expect(r.json.election).toMatchObject({ noticeVersion: 2, status: "candidates_final" });
    expect((await w.h.call("POST", staffUrl(w, "/open"), { confirm: "OPEN" }, w.jar)).status).toBe(200);
    expect((await castAs(w, emailOf(0), pick(w, { 1: [1] }))).sent.json.code).toBe("too_early");
    w.h.clock.now = at("2026-11-22T09:30"); const ok = await castAs(w, emailOf(0), pick(w, { 1: [1], 2: [3] })); expect(ok.vote.status).toBe(201);
    w.h.clock.now = at("2026-11-22T18:00"); expect((await castAs(w, emailOf(1), pick(w, { 1: [1] }))).sent.json.code).toBe("too_late");
  });
});

describe("postpone after voting has opened (verify with a local lawyer)", () => {
  test("only the closing time moves, only later, by at most 48 hours; ballots already cast are untouched and counted once; the same voter cannot vote again", async () => {
    const w = await voting(3);
    const before = JSON.stringify([q(w, "SELECT * FROM el_ballots ORDER BY id"), q(w, "SELECT * FROM el_voted ORDER BY roll_row_id"), q(w, "SELECT * FROM el_receipts ORDER BY receipt_hash")]);
    expect((await post(w, { votingOpen: "2026-11-20T08:00" })).json.code).toBe("voting_dates_fixed");
    expect((await post(w, { votingOpen: "2026-11-20T08:00", votingClose: "2026-11-21T00:00" })).json.code).toBe("voting_dates_fixed");
    expect((await post(w, { votingClose: "2026-11-20T17:00" })).json.code).toBe("bad_until");   // shorter
    expect((await post(w, { votingClose: "2026-11-22T18:01" })).json.code).toBe("bad_until");   // more than 48 hours
    expect((await post(w, { votingClose: "2026-11-20T18:00" })).json.code).toBe("same_schedule");
    expect((await post(w, { votingClose: "2026-11-21T10:00" }, "short")).json.code).toBe("need_reason");
    const r = await post(w, { votingClose: "2026-11-20T23:00" }); expect(r.status).toBe(200); expect(r.json.election).toMatchObject({ noticeVersion: 2, status: "voting", schedule: { votingClose: "2026-11-20T23:00" } });
    expect(JSON.stringify([q(w, "SELECT * FROM el_ballots ORDER BY id"), q(w, "SELECT * FROM el_voted ORDER BY roll_row_id"), q(w, "SELECT * FROM el_receipts ORDER BY receipt_hash")])).toBe(before);
    // the same voter cannot vote again, even in the added time
    w.h.clock.now = at("2026-11-20T18:30");
    const again = await castAs(w, emailOf(0), pick(w, { 1: [2], 2: [4] })); expect(again.vote === null || again.vote.status !== 201).toBe(true);
    expect(q(w, "SELECT COUNT(*) AS n FROM el_voted")[0].n).toBe(3);
    // a new voter can vote in the added time
    expect((await castAs(w, emailOf(3), pick(w, { 1: [1], 2: [3] }))).vote.status).toBe(201);
    // after the new closing time: closed by itself at that time, then counted, with all four ballots once
    w.h.clock.now = at("2026-11-20T23:05");
    expect((await castAs(w, emailOf(4), pick(w, { 1: [1] }))).sent.json.code).toBe("too_late");
    expect((await w.h.call("GET", staffUrl(w), undefined, w.jar)).json).toMatchObject({ status: "closed", dates: { closedAt: at("2026-11-20T23:00") } });
    const count = await w.h.call("POST", voterUrl(w, "/count"), {}, await asMember(w, RO)); expect(count.status).toBe(201); expect(count.json.reconciled).toBe(true);
    expect(q(w, "SELECT COUNT(*) AS n FROM el_voted")[0].n).toBe(4); expect(q(w, "SELECT COUNT(*) AS n FROM el_ballots")[0].n).toBe(8);
    expect(count.json.result.find((p: any) => p.n === 1).ballots).toBe(4);
  });

  test("an election past its closing time, closed, counted or declared cannot be postponed (it closes by itself)", async () => {
    const w = await voting(2); w.h.clock.now = CLOSE; // the closing time itself
    expect((await post(w, { votingClose: "2026-11-21T10:00" })).json.code).toBe("cannot_postpone");
    expect(row(w).status).toBe("closed"); expect(row(w).voting_close_at).toBe(CLOSE);
    expect((await post(w, { votingClose: "2026-11-21T10:00" })).json.code).toBe("cannot_postpone");
    const { count } = await closeAndCount(w); expect(count.status).toBe(201);
    expect((await post(w, { votingClose: "2026-11-21T10:00" })).json.code).toBe("cannot_postpone");
    q(w, "UPDATE el_elections SET status = 'declared' WHERE id = ?", w.eid);
    expect((await post(w, { votingClose: "2026-11-21T10:00" })).json.code).toBe("cannot_postpone");
    expect(row(w).notice_version).toBe(1); expect(q(w, "SELECT COUNT(*) AS n FROM el_schedule")[0].n).toBe(0);
  });

  test("a person who runs the election and stands blocks a postponement while voting, as they block an extension", async () => {
    const w = await voting(1);
    q(w, "UPDATE el_nominations SET email = ? WHERE id = (SELECT id FROM el_nominations LIMIT 1)", w.organizer);
    expect((await post(w, { votingClose: "2026-11-20T23:00" })).json.code).toBe("staff_stands");
  });
});

describe("cancel", () => {
  test("it is allowed from draft, notice, candidates_final, voting and closed; each needs a reason and the typed word", async () => {
    const stages: Array<[string, () => Promise<World>]> = [["draft", drafted], ["notice", noticed], ["candidates_final", async () => { const w = await drafted(); await toFinal(w); return w; }], ["voting", () => voting(2)], ["closed", closed]];
    for (const [stage, make] of stages) {
      const w = await make();
      expect([stage, (await cancel(w, "short")).json.code]).toEqual([stage, "need_reason"]);
      expect([stage, (await cancel(w, null)).json.code]).toEqual([stage, "need_reason"]);
      expect([stage, (await cancel(w, "The association meeting decided to hold a fresh election.", "yes")).json.code]).toEqual([stage, "confirm"]);
      expect([stage, (await cancel(w, "The association meeting decided to hold a fresh election.", null)).json.code]).toEqual([stage, "confirm"]);
      expect([stage, row(w).cancelled_at]).toEqual([stage, null]);
      const r = await cancel(w, "The association meeting decided to hold a fresh election.", " cancel "); expect([stage, r.status]).toEqual([stage, 200]);
      expect(r.json).toMatchObject({ mailed: false, election: { status: "cancelled", cancelled: { from: stage, reason: "The association meeting decided to hold a fresh election." }, turnout: null } });
      expect([stage, audit(w, "election.cancelled")]).toEqual([stage, 1]);
      expect([stage, q(w, "SELECT COUNT(*) AS n FROM el_events WHERE type = 'election.cancelled'")[0].n]).toEqual([stage, 1]);
      // final: nothing more, and a second cancel is refused
      expect([stage, (await cancel(w)).json.code]).toEqual([stage, "cancelled"]);
      expect([stage, (await post(w, { votingClose: "2026-11-25T10:00" })).json.code]).toEqual([stage, "cancelled"]);
      expect([stage, audit(w, "election.cancelled")]).toEqual([stage, 1]);
    }
  });

  test("a counted or declared election cannot be cancelled", async () => {
    const w = await voting(0); await standardVotes(w); await closeAndCount(w);
    expect(row(w).status).toBe("counted");
    expect((await cancel(w)).json.code).toBe("cannot_cancel");
    q(w, "UPDATE el_elections SET status = 'declared' WHERE id = ?", w.eid);
    expect((await cancel(w)).json.code).toBe("cannot_cancel");
    expect(row(w).cancelled_at).toBeNull(); expect(audit(w, "election.cancelled")).toBe(0);
  });

  test("only the Organizer of this list: a co-organizer, another list's Organizer, a voter and a request without the page header are refused", async () => {
    const w = await noticed(); const other = await base({ voters: 8, organizer: "other-organizer@sample.example" });
    expect((await cancel(w, undefined, undefined, w.coJar)).status).toBe(403);
    expect((await post(w, { ...NEW }, REASON, w.coJar)).status).toBe(403);
    expect((await w.h.call("POST", staffUrl(w, "/cancel"), { confirm: "CANCEL", reason: REASON }, await asMember(w, emailOf(0)))).status).toBeGreaterThanOrEqual(401);
    expect((await w.h.call("POST", staffUrl(w, "/cancel"), { confirm: "CANCEL", reason: REASON })).status).toBe(401);
    expect((await w.h.call("POST", `/api/lists/${other.sid}/elections/${w.eid}/cancel`, { confirm: "CANCEL", reason: REASON }, other.jar)).status).toBeGreaterThanOrEqual(401); // not this list, not this election
    expect((await w.h.call("POST", `/api/lists/${w.sid}/elections/${w.eid}/postpone`, { schedule: NEW, reason: REASON }, other.jar)).status).toBeGreaterThanOrEqual(401);
    expect((await w.h.call("POST", staffUrl(w, "/cancel"), { confirm: "CANCEL", reason: REASON }, w.jar, { "x-vl": "0" })).status).toBe(403); // no CSRF header
    expect((await w.h.call("POST", staffUrl(w, "/postpone"), { schedule: NEW, reason: REASON }, w.jar, { "x-vl": "0" })).status).toBe(403);
    expect(row(w)).toMatchObject({ cancelled_at: null, notice_version: 1 });
    expect((await cancel(w)).status).toBe(200);
  });
});

describe("after a cancellation nothing happens", () => {
  test("no ballot code, no ballot, no vote (not even with a ticket opened before), no paper ballot, no count, no declaration, no challenge, no result, no receipt check", async () => {
    const w = await drafted("mixed"); await toVoting(w);
    expect((await castAs(w, emailOf(0), pick(w, { 1: [1], 2: [3] }))).vote.status).toBe(201);
    const jar = await asMember(w, emailOf(5)); await w.h.call("POST", voterUrl(w, "/ballot-code"), {}, jar);
    const opened = await w.h.call("POST", voterUrl(w, "/ballot"), { code: w.h.code(emailOf(5)) }, jar); expect(opened.status).toBe(200);
    const receipt = (await castAs(w, emailOf(1), pick(w, { 1: [1], 2: [3] }))).vote.json.receipt as string;
    const ballots = JSON.stringify([q(w, "SELECT * FROM el_ballots ORDER BY id"), q(w, "SELECT * FROM el_voted ORDER BY roll_row_id"), q(w, "SELECT * FROM el_receipts ORDER BY receipt_hash")]);
    expect((await cancel(w)).status).toBe(200);
    const ro = await asMember(w, RO), agent = await asMember(w, AGENT);
    const refused = async (label: string, p: Promise<{ status: number; json: any }>) => { const r = await p; expect([label, r.status, r.json.code]).toEqual([label, 409, "cancelled"]); };
    await refused("ballot code", w.h.call("POST", voterUrl(w, "/ballot-code"), {}, await asMember(w, emailOf(6))));
    await refused("ballot", w.h.call("POST", voterUrl(w, "/ballot"), { code: "000000" }, jar));
    await refused("vote with a ticket opened before", w.h.call("POST", voterUrl(w, "/vote"), { ticket: opened.json.ticket, choices: pick(w, { 1: [2] }) }, jar));
    await refused("paper", w.h.call("POST", voterUrl(w, "/paper/issue"), { rollId: 1 }, agent));
    await refused("count", w.h.call("POST", voterUrl(w, "/count"), {}, ro));
    await refused("count view", w.h.call("GET", voterUrl(w, "/count"), undefined, ro));
    await refused("declare", w.h.call("POST", voterUrl(w, "/declare"), { confirm: "DECLARE" }, ro));
    await refused("challenge", w.h.call("POST", voterUrl(w, "/challenges"), { text: "Please check the count once more." }, jar));
    await refused("answer", w.h.call("POST", voterUrl(w, "/challenges/1/answer"), { answer: "It was checked and is the same." }, ro));
    await refused("results", w.h.call("GET", voterUrl(w, "/results")));
    await refused("report", w.h.call("GET", voterUrl(w, "/report")));
    await refused("challenge list", w.h.call("GET", voterUrl(w, "/challenges")));
    await refused("receipt", w.h.call("GET", voterUrl(w, `/receipt/${receipt}`)));
    for (const [label, path, body] of [["close early", "/close", { confirm: "CLOSE", reason: "Closing early for a good reason." }], ["extend", "/extend", { until: "2026-11-21T10:00", reason: "Added time for a good reason." }]] as const) { const r = await w.h.call("POST", staffUrl(w, path), body, w.jar); expect([label, r.status]).toEqual([label, 409]); }
    expect((await w.h.call("POST", staffUrl(w, "/open"), { confirm: "OPEN" }, w.jar)).status).toBe(409);
    expect((await w.h.call("POST", staffUrl(w, "/notice"), { confirm: "NOTICE" }, w.jar)).status).toBe(409);
    expect((await w.h.call("PATCH", staffUrl(w), { title: "Another title" }, w.jar)).status).toBe(409);
    // the ballots, the register and the receipts are exactly as they were: sealed, never tallied, never shown
    expect(JSON.stringify([q(w, "SELECT * FROM el_ballots ORDER BY id"), q(w, "SELECT * FROM el_voted ORDER BY roll_row_id"), q(w, "SELECT * FROM el_receipts ORDER BY receipt_hash")])).toBe(ballots);
    expect(q(w, "SELECT COUNT(*) AS n FROM el_counts")[0].n).toBe(0);
    expect(q(w, "SELECT status, cancelled_at IS NOT NULL AS c FROM el_elections")[0]).toMatchObject({ status: "voting", c: 1 }); // the stored stage is where it stopped; every reader sees 'cancelled'
  });

  test("the public pages say cancelled with the reason: no candidates, no turnout, no result; the lists and the trail agree; a cancelled draft stays hidden", async () => {
    const w = await drafted(); await toFinal(w); await w.h.call("POST", staffUrl(w, "/open"), { confirm: "OPEN" }, w.jar); // candidates are public now
    expect((await w.h.call("GET", voterUrl(w))).json.candidates.length).toBeGreaterThan(0);
    await cancel(w, "The committee found an error in the voter list.");
    const pub = (await w.h.call("GET", voterUrl(w))).json;
    expect(pub).toMatchObject({ status: "cancelled", cancelled: { reason: "The committee found an error in the voter list.", from: "voting" }, candidates: [], turnout: null });
    expect(pub.next).toContain("cancelled");
    const list = (await w.h.call("GET", `/api/v/${w.slug}/elections`)).json.elections[0]; expect(list).toMatchObject({ status: "cancelled", cancelReason: "The committee found an error in the voter list." });
    expect((await w.h.call("GET", `/api/lists/${w.sid}/elections`, undefined, w.jar)).json.elections[0].status).toBe("cancelled");
    const staff = (await w.h.call("GET", staffUrl(w), undefined, w.jar)).json; expect(staff).toMatchObject({ status: "cancelled", turnout: null }); expect(staff.next).toContain("cancelled");
    const ev = (await w.h.call("GET", voterUrl(w, "/trail"))).json.events.filter((e: any) => e.type === "election.cancelled"); expect(ev).toHaveLength(1); expect(ev[0].summary).toContain("The committee found an error");
    expect((await w.h.call("GET", voterUrl(w, "/me"), undefined, await asMember(w, emailOf(2)))).json).toMatchObject({ election: { status: "cancelled" }, canVoteNow: false });
    // a draft that was cancelled was never public
    const d = await drafted(); expect((await cancel(d)).status).toBe(200);
    expect((await d.h.call("GET", voterUrl(d))).status).toBe(404); expect((await d.h.call("GET", voterUrl(d, "/trail"))).status).toBe(404);
    expect((await d.h.call("GET", `/api/v/${d.slug}/elections`)).json.elections).toEqual([]);
    expect((await d.h.call("GET", voterUrl(d, "/me"), undefined, await asMember(d, emailOf(2)))).status).toBe(404);
  });

  test("a cancelled election in the voting stage past its closing time does not close by itself; the proxy register treats it as over; erasing the list still works", async () => {
    const w = await voting(2); await cancel(w);
    w.h.clock.now = CLOSE + 3_600_000;
    expect((await w.h.call("GET", voterUrl(w))).json.status).toBe("cancelled"); await w.h.call("GET", staffUrl(w), undefined, w.jar);
    expect(audit(w, "election.voting_closed_auto")).toBe(0); expect(q(w, "SELECT status FROM el_elections")[0].status).toBe("voting");
    expect((await scopeFacts(w.h.env, w.sid, "election", w.eid, w.h.clock.now))!.over).toBe(true);
    const v = await drafted(); await toFinal(v);
    expect((await scopeFacts(v.h.env, v.sid, "election", v.eid, v.h.clock.now))!.over).toBe(false);
    await cancel(v); expect((await scopeFacts(v.h.env, v.sid, "election", v.eid, v.h.clock.now))!.over).toBe(true);
  });

  test("erasing the list after the retention time removes the votes of a cancelled election like any other and keeps the rules and the public trail", async () => {
    const w = await draft(await base({ voters: 8, env: { RETENTION_DAYS: "30" } })); await toVoting(w);
    for (let i = 0; i < 2; i++) expect((await castAs(w, emailOf(i), pick(w, { 1: [1], 2: [3] }))).vote.status).toBe(201);
    expect((await cancel(w)).status).toBe(200); expect(q(w, "SELECT COUNT(*) AS n FROM el_ballots")[0].n).toBe(4);
    w.h.clock.now += 400 * 86_400_000; const jar = await w.h.staff(w.organizer);
    expect((await w.h.call("POST", `/api/lists/${w.sid}/erase`, { confirm: "ERASE" }, jar)).status).toBe(200);
    for (const t of ["el_voted", "el_ballots", "el_receipts", "el_nominations", "el_officials"]) expect([t, q(w, `SELECT COUNT(*) AS n FROM ${t}`)[0].n]).toEqual([t, 0]);
    expect(q(w, "SELECT COUNT(*) AS n FROM el_elections")[0].n).toBe(1); expect(q(w, "SELECT COUNT(*) AS n FROM el_events WHERE type = 'election.cancelled'")[0].n).toBe(1);
  });
});

describe("the database holds the same rules", () => {
  test("a cancelled election takes no vote, ballot, receipt, count, challenge, code, ticket or nomination, and cannot change; with the lock dropped the same insert goes through", async () => {
    const w = await voting(1); await cancel(w); const raw = w.h.raw;
    const ins = {
      el_voted: "INSERT INTO el_voted (election_id, roll_row_id, channel, by_pid, voted_at) VALUES (?, 99, 'online', 'p', '2026-11-20')",
      el_ballots: "INSERT INTO el_ballots (id, election_id, post_id, weight_milli, sealed) VALUES ('b1', ?, 'x', 1000, 's')",
      el_receipts: "INSERT INTO el_receipts (election_id, receipt_hash) VALUES (?, 'h')",
      el_counts: "INSERT INTO el_counts (election_id, count_no, kind, paper_json, result_json, fingerprint, reconciled, counted_by, counted_at, audit_seq) VALUES (?, 1, 'first', '{}', '{}', 'f', 1, 'p', 1, 1)",
      el_challenges: "INSERT INTO el_challenges (election_id, n, roll_row_id, text, filed_at) VALUES (?, 1, 1, 'Please check the count once more.', 1)",
      el_codes: "INSERT INTO el_codes (election_id, roll_row_id, code_hash, created_at, expires_at) VALUES (?, 1, 'c', 1, 2)",
      el_tickets: "INSERT INTO el_tickets (id, election_id, roll_row_id, expires_at) VALUES ('t', ?, 1, 2)",
    } as Record<string, string>;
    for (const [t, sql] of Object.entries(ins)) { let msg = ""; try { raw.query(sql).run(w.eid); } catch (e) { msg = String((e as Error).message); } expect([t, /cancelled/.test(msg)]).toEqual([t, true]); }
    for (const sql of ["UPDATE el_elections SET title = 'x'", "UPDATE el_elections SET status = 'counted'"]) expect(() => raw.query(sql).run()).toThrow();
    for (const sql of ["UPDATE el_elections SET status = 'closed'", "UPDATE el_elections SET cancelled_at = NULL", "UPDATE el_elections SET voting_close_at = voting_close_at + 1000"]) expect(() => raw.query(sql).run()).toThrow(/cancelled/);
    expect(() => raw.query(ins.el_voted!).run(w.eid)).toThrow(/cancelled/);
    expect(q(w, "SELECT COUNT(*) AS n FROM el_voted")[0].n).toBe(1);
    raw.query("DROP TRIGGER trg_el_cancelled_no_voted").run(); raw.query(ins.el_voted!).run(w.eid); // the test really exercised the lock
    expect(q(w, "SELECT COUNT(*) AS n FROM el_voted")[0].n).toBe(2);
  });

  test("the dates move only with a new notice version and only before voting opens; the closing time never shortens once voting has opened; a counted election cannot be cancelled", async () => {
    const w = await noticed(); const raw = w.h.raw;
    expect(() => raw.query("UPDATE el_elections SET voting_open_at = voting_open_at + 1000").run()).toThrow(/postponement/);
    expect(() => raw.query("UPDATE el_elections SET voting_close_at = voting_close_at + 1000").run()).toThrow(/postponement|voting time/);
    expect(() => raw.query("UPDATE el_elections SET nominations_close_at = nominations_close_at + 1000").run()).toThrow(/postponement|fixed/);
    expect(() => raw.query("UPDATE el_elections SET notice_version = notice_version + 2").run()).toThrow(/postponement/);
    expect(() => raw.query("UPDATE el_elections SET title = 'x'").run()).toThrow(/fixed/); // the rules stay fixed
    raw.query("UPDATE el_elections SET voting_open_at = voting_open_at + 1000, notice_version = notice_version + 1").run();
    expect(row(w).notice_version).toBe(2);
    expect(() => raw.query("UPDATE el_elections SET cancelled_at = 1, cancelled_from = 'notice', cancel_reason = 'short'").run()).toThrow(/cannot be cancelled/);
    expect(() => raw.query("UPDATE el_elections SET cancelled_at = 1, cancelled_from = 'draft', cancel_reason = 'A reason that is long enough.'").run()).toThrow(/cannot be cancelled/);
    expect(() => raw.query("UPDATE el_schedule SET reason = 'x'").run()).not.toThrow(); // no rows yet
    const v = await voting(1);
    expect(() => v.h.raw.query("UPDATE el_elections SET voting_close_at = voting_close_at - 1000").run()).toThrow(/never shorter|voting time/);
    v.h.raw.query("UPDATE el_elections SET voting_close_at = voting_close_at + 1000").run(); // later is allowed while voting (an extension)
    const c = await voting(0); await standardVotes(c); await closeAndCount(c);
    expect(() => c.h.raw.query("UPDATE el_elections SET cancelled_at = 1, cancelled_from = 'counted', cancel_reason = 'A reason that is long enough.'").run()).toThrow(/cannot be cancelled/);
    expect(() => c.h.raw.query("UPDATE el_elections SET voting_close_at = voting_close_at + 1000").run()).toThrow(/voting time/);
    // the record of the schedule is append-only
    const p = await noticed(); await post(p, { ...NEW });
    expect(() => p.h.raw.query("UPDATE el_schedule SET reason = 'changed afterwards'").run()).toThrow(/append-only/);
    expect(() => p.h.raw.query("DELETE FROM el_schedule").run()).toThrow(/append-only/);
  });
});

describe("races", () => {
  test("eight postponements at once: one wins, the rest are refused, one record and one signed entry", async () => {
    const w = await voting(2);
    const rs = await Promise.all(Array.from({ length: 8 }, (_, i) => post(w, { votingClose: `2026-11-20T19:${10 + i}` }, `Held up by the hall, try number ${i}.`)));
    const won = rs.filter((r) => r.status === 200); expect(won).toHaveLength(1);
    for (const r of rs.filter((x) => x.status !== 200)) expect([r.status, ["cannot_postpone", "conflict"].includes(r.json.code)]).toEqual([409, true]);
    expect(row(w).notice_version).toBe(2); expect(q(w, "SELECT COUNT(*) AS n FROM el_schedule")[0].n).toBe(1); expect(audit(w, "election.postponed")).toBe(1);
    expect(q(w, "SELECT COUNT(*) AS n FROM el_events WHERE type = 'election.postponed'")[0].n).toBe(1);
  });

  test("six cancellations at once: one wins; one record, one entry", async () => {
    const w = await voting(2);
    const rs = await Promise.all(Array.from({ length: 6 }, () => cancel(w)));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    for (const r of rs.filter((x) => x.status !== 200)) expect([r.status, ["cancelled", "cannot_cancel", "conflict"].includes(r.json.code)]).toEqual([409, true]);
    expect(audit(w, "election.cancelled")).toBe(1); expect(q(w, "SELECT COUNT(*) AS n FROM el_events WHERE type = 'election.cancelled'")[0].n).toBe(1);
  });

  test("postpone and cancel at once: whichever order, the end is a cancelled election, and a postponement counted as done is in the record", async () => {
    for (let round = 0; round < 3; round++) {
      const w = await voting(1);
      const rs = await Promise.all([post(w, { votingClose: "2026-11-20T22:00" }), cancel(w), post(w, { votingClose: "2026-11-20T23:00" }), cancel(w)]);
      for (const r of rs) expect([200, 409]).toContain(r.status);
      expect(rs.filter((r, i) => (i === 1 || i === 3) && r.status === 200)).toHaveLength(1);
      expect(row(w).cancelled_at).not.toBeNull();
      expect(q(w, "SELECT COUNT(*) AS n FROM el_schedule")[0].n).toBe(rs.filter((r, i) => (i === 0 || i === 2) && r.status === 200).length);
      expect(row(w).notice_version).toBe(1 + q(w, "SELECT COUNT(*) AS n FROM el_schedule")[0].n);
      // a postponement that was refused left no trace, and none can be written after the cancellation
      expect((await post(w, { votingClose: "2026-11-20T21:00" })).json.code).toBe("cancelled");
    }
  });

  test("votes and a cancellation at once: every vote that was accepted is complete in the register, the ballots and the receipts; nothing is added after; the end is cancelled", async () => {
    const w = await voting(0); const tickets: Array<{ jar: any; ticket: string }> = [];
    for (let i = 0; i < 6; i++) { const jar = await asMember(w, emailOf(i)); await w.h.call("POST", voterUrl(w, "/ballot-code"), {}, jar); const o = await w.h.call("POST", voterUrl(w, "/ballot"), { code: w.h.code(emailOf(i)) }, jar); tickets.push({ jar, ticket: o.json.ticket }); }
    const rs = await Promise.all([...tickets.map((t) => w.h.call("POST", voterUrl(w, "/vote"), { ticket: t.ticket, choices: pick(w, { 1: [1], 2: [3] }) }, t.jar)), cancel(w), cancel(w)]);
    const votes = rs.slice(0, 6), accepted = votes.filter((r) => r.status === 201).length;
    for (const r of votes.filter((x) => x.status !== 201)) expect([r.status, ["cancelled", "too_late"].includes(r.json.code) || r.status === 409]).toEqual([409, true]);
    expect(rs.slice(6).filter((r) => r.status === 200)).toHaveLength(1);
    expect(q(w, "SELECT COUNT(*) AS n FROM el_voted")[0].n).toBe(accepted); expect(q(w, "SELECT COUNT(*) AS n FROM el_receipts")[0].n).toBe(accepted * 2); expect(q(w, "SELECT COUNT(*) AS n FROM el_ballots")[0].n).toBe(accepted * 2);
    expect(row(w).cancelled_at).not.toBeNull();
    const n = q(w, "SELECT COUNT(*) AS n FROM el_voted")[0].n;
    expect((await castAs(w, emailOf(7), pick(w, { 1: [1] }))).sent.json.code).toBe("cancelled"); expect(q(w, "SELECT COUNT(*) AS n FROM el_voted")[0].n).toBe(n);
  });

  test("votes and a postponement at once: every vote is accepted once, one postponement lands, nobody votes twice", async () => {
    const w = await voting(0); const tickets: Array<{ jar: any; ticket: string }> = [];
    for (let i = 0; i < 5; i++) { const jar = await asMember(w, emailOf(i)); await w.h.call("POST", voterUrl(w, "/ballot-code"), {}, jar); const o = await w.h.call("POST", voterUrl(w, "/ballot"), { code: w.h.code(emailOf(i)) }, jar); tickets.push({ jar, ticket: o.json.ticket }); }
    const vote = (t: { jar: any; ticket: string }) => w.h.call("POST", voterUrl(w, "/vote"), { ticket: t.ticket, choices: pick(w, { 1: [1], 2: [3] }) }, t.jar);
    const rs = await Promise.all([...tickets.map(vote), ...tickets.slice(0, 2).map(vote), post(w, { votingClose: "2026-11-20T22:00" }), post(w, { votingClose: "2026-11-20T23:00" })]);
    // tickets 0 and 1 were sent twice at once: exactly one of each pair is accepted, the other is refused; the other three are accepted
    expect(rs.slice(0, 7).filter((r) => r.status === 201)).toHaveLength(5); expect(rs.slice(0, 7).filter((r) => r.status === 409)).toHaveLength(2);
    for (const [a, b] of [[0, 5], [1, 6]] as const) expect([rs[a]!.status, rs[b]!.status].sort()).toEqual([201, 409]);
    for (const i of [2, 3, 4]) expect(rs[i]!.status).toBe(201);
    expect(rs.slice(7).filter((r) => r.status === 200)).toHaveLength(1);
    expect(q(w, "SELECT COUNT(*) AS n FROM el_voted")[0].n).toBe(5); expect(q(w, "SELECT COUNT(*) AS n FROM el_ballots")[0].n).toBe(10); expect(row(w).notice_version).toBe(2);
  });

  test("a count and a cancellation of a closed election at once: never a counted and cancelled election", async () => {
    for (let round = 0; round < 3; round++) {
      const w = await closed(); const ro = await asMember(w, RO);
      const rs = await Promise.all([w.h.call("POST", voterUrl(w, "/count"), {}, ro), cancel(w), w.h.call("POST", voterUrl(w, "/count"), {}, ro), cancel(w)]);
      for (const r of rs) expect([200, 201, 409]).toContain(r.status);
      const e = q(w, "SELECT status, cancelled_at, counted_at FROM el_elections")[0];
      if (e.cancelled_at !== null) { expect(e.status).toBe("closed"); expect(q(w, "SELECT COUNT(*) AS n FROM el_counts")[0].n).toBe(0); expect(rs[0]!.status === 201 || rs[2]!.status === 201).toBe(false); }
      else { expect(e.status).toBe("counted"); expect(rs.filter((r, i) => (i === 1 || i === 3) && r.status === 200)).toHaveLength(0); }
    }
  });
});
