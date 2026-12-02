// Elections, EL-6 (0.23.0): the stepwise screens at /election/ for the election team.
// The page is run in a very small browser (test/election-page-run.ts) against the real handler with real migrations on SQLite and the harness's fixed clock.
// The server is the authority: a gate is shown from what the server answers, and a refusal is shown word for word. Guards are proved by a planted variant (falsifiability) in
// election-screens-second-step.test.ts.
import { describe, expect, test } from "bun:test";
import { EL } from "../src/election-messages";
import { AGENT, CO, OBSERVER, OFFICIALS, RO, SCHED, asMember, at, base, closeAndCount, draft, emailOf, nominate, standardVotes, staffUrl, toVoting, voterUrl, castAs, type World } from "./elections-world";
import { runElection, st, stepOpen, posts, type P } from "./election-page-run";

const q = (w: { h: World["h"] }, sql: string, ...a: unknown[]) => w.h.raw.query(sql).all(...(a as never[])) as any[];
const status = (w: World) => q(w, "SELECT status FROM el_elections WHERE id = ?", w.eid)[0].status as string;
const fill = (p: P, v: Record<string, string>) => { for (const [k, x] of Object.entries(v)) p.set(k, x); };
const POSTS = "President | 1 | 1\nCommittee member | 2 | 2\nTreasurer | 1 | 1\nSecretary | 1 | 1";
const DRAFT = { "d-title": "Committee election 2027", "d-term": "2027 to 2029", "d-mode": "mixed", "d-nota": "yes", "d-weight": "equal", "d-no": SCHED.nominationsOpen, "d-nc": SCHED.nominationsClose, "d-wc": SCHED.withdrawalClose, "d-vo": SCHED.votingOpen, "d-vc": SCHED.votingClose,
  "d-posts": POSTS, "d-ro-name": "Ravi Officer", "d-ro-email": RO, "d-agents": "Chitra Agent | " + AGENT, "d-obs": "Om Observer | " + OBSERVER };
const heard = (p: P) => ((p.body as any).children.find((c: any) => c.attrs.id === "live")?.textContent as string) ?? "";

describe("EL-6: the whole election through the screens", () => {
  test("set up, notice, nominations, final list, voting, count, challenge, declare, report", async () => {
    const b = await base({ voters: 8 });
    const h = b.h;
    // ---- Step 1: the Organizer sets the draft up. No inspector of elections yet: the notice is refused in the server's words.
    let org = await runElection(h, b.jar, { hash: `#/${b.sid}` });
    expect(st(org, "setup")).toBe("Status: Not started");
    expect(org.by("e-none")?.textContent).toContain("No election has been set up");
    fill(org, { ...DRAFT, "d-ro-name": "", "d-ro-email": "" }); await org.press("d-go");
    const eid = q(b, "SELECT id FROM el_elections")[0].id as string;
    expect(q(b, "SELECT status FROM el_elections")[0].status).toBe("draft");
    expect(st(org, "setup")).toBe("Status: In progress");
    expect(org.text()).toContain("Committee election 2027");
    // round 3: the schedule names the short zone of each day, never the IANA name or a bracket with it
    expect(org.text()).toMatch(/Nominations open: [A-Z][a-z]{2} \d{1,2}, 2026, \d{1,2}:\d{2} (AM|PM) UTC\+05:30(?!\))/);
    expect(org.must("lawyer").textContent).toMatch(/verify with a local lawyer/i);
    await stepOpen(org, "notice"); await org.press("notice-go"); await org.press("notice-yes");
    expect(st(org, "notice")).toBe("Status: Blocked: " + EL.needOfficer); expect(q(b, "SELECT status FROM el_elections")[0].status).toBe("draft");
    // the draft is changed (the officials are named), then the notice goes out after the second step
    await stepOpen(org, "setup"); fill(org, DRAFT); await org.press("d-go"); /* the fake page does not read a chosen option, so every field is typed again */
    expect(q(b, "SELECT COUNT(*) AS n FROM el_officials")[0].n).toBe(3);
    await stepOpen(org, "notice"); await org.press("notice-go"); await org.press("notice-yes");
    expect(q(b, "SELECT status FROM el_elections WHERE id = ?", eid)[0].status).toBe("notice"); expect(org.step("notice")).toContain("Done");
    expect(heard(org)).toContain("The notice was issued.");
    const w: World = { h, jar: b.jar, coJar: b.coJar, organizer: b.organizer, sid: b.sid, slug: b.slug, eid, posts: q(b, "SELECT id, n, title FROM el_posts WHERE election_id = ? ORDER BY n", eid), cand: {}, voters: 8 };

    // ---- Step 3: voters send nominations (not on this page); the inspector of elections decides them on the page. A rejection needs a reason, in the server's words.
    h.clock.now = at("2026-11-12T11:00");
    for (const [p, plan] of [[0, [0, 1, 2]], [1, [3, 4, 5, 6]], [2, [7]]] as const) for (const who of plan) expect((await nominate(w, who, p)).status).toBe(201);
    const ro = await runElection(h, await asMember(w, RO), { hash: `#/v/${w.slug}/${eid}` });
    expect(ro.by("sign-in-top")).toBeNull(); // signed in: no sign-in button
    await stepOpen(ro, "nominations");
    expect(ro.must("nom-count").textContent).toBe("8 nominations received.");
    const noms = q(b, "SELECT id, name FROM el_nominations ORDER BY submitted_at, id");
    await ro.press("nm-rej-" + noms[0].id); expect(st(ro, "nominations")).toBe("Status: Blocked: " + EL.needReason);
    for (const n of noms) { await ro.press("nm-acc-" + n.id); w.cand[n.name.split(" ")[0]] = n.id; }
    expect(q(b, "SELECT COUNT(*) AS n FROM el_nominations WHERE status = 'accepted'")[0].n).toBe(8);
    expect(st(ro, "nominations")).toBe("Status: In progress: every nomination is decided");

    // ---- Step 4: the final list. Too early is refused in the server's words; then it is published after the second step.
    h.clock.now = at("2026-11-13T10:00"); org = await runElection(h, w.jar, { hash: `#/${w.sid}/${eid}` });
    await stepOpen(org, "final"); await org.press("final-go"); await org.press("final-yes");
    expect(st(org, "final")).toBe("Status: Blocked: " + EL.tooEarlyFinal);
    h.clock.now = at("2026-11-15T19:00"); await org.press("final-yes");
    expect(status(w)).toBe("candidates_final"); expect(org.step("voting")).toContain("Not started"); await stepOpen(org, "final"); expect(org.text()).toContain("Fingerprint:");
    expect(q(b, "SELECT kind FROM el_posts ORDER BY n").map((r) => r.kind)).toEqual(["contested", "contested", "unopposed", "vacant"]);

    // ---- Step 5: voting is opened after the second step (the staff sign-in lasts 7 days: sign in again, as in real life)
    h.clock.now = at("2026-11-20T09:30"); w.jar = await h.staff(w.organizer); w.coJar = await h.staff(CO);
    org = await runElection(h, w.jar, { hash: `#/${w.sid}/${eid}` });
    await stepOpen(org, "voting"); await org.press("open-go"); await org.press("open-yes");
    expect(status(w)).toBe("voting"); expect(org.step("voting")).toContain("In progress");
    await standardVotes(w); // seven online votes
    await org.press("open-go").catch(() => {}); // the button is gone; nothing happens
    org = await runElection(h, w.jar, { hash: `#/${w.sid}/${eid}` }); await stepOpen(org, "voting");
    expect(org.must("turnout").textContent).toContain("7 of 8 people have voted.");
    // the desk: a counting agent gives a paper ballot to the eighth voter, after the second step
    const agent = await runElection(h, await asMember(w, AGENT), { hash: `#/v/${w.slug}/${eid}` }); await stepOpen(agent, "voting");
    agent.set("v-find", "A-101"); await agent.press("v-find-go"); expect(agent.must("v-results").textContent).toContain("Has already voted.");
    agent.set("v-find", "A-108"); await agent.press("v-find-go");
    const rollId = (q(b, "SELECT id FROM publication_rows WHERE unit = 'A-108'")[0].id) as number;
    await agent.press("pp-go-" + rollId); expect(agent.must("paper-ask").textContent).toContain("Committee election 2027"); expect(q(b, "SELECT COUNT(*) AS n FROM el_voted WHERE channel = 'paper'")[0].n).toBe(0);
    await agent.press("paper-yes"); expect(q(b, "SELECT COUNT(*) AS n FROM el_voted WHERE channel = 'paper'")[0].n).toBe(1);
    expect(agent.must("v-results").textContent).toContain("Has already voted.");
    // SECRECY: no step of this page read a count, a result, a ballot or a receipt while voting was on
    for (const p of [org, agent, ro]) expect(p.calls.filter((c) => /\/(count|results|report|ballot|vote|receipt)/.test(c.url) && c.method === "GET").map((c) => c.url)).toEqual([]);

    // ---- Step 6: voting closed by itself; the count. The paper counts are needed: without them the server refuses in its words.
    h.clock.now = at("2026-11-20T18:05");
    const rop = await runElection(h, await asMember(w, RO), { hash: `#/v/${w.slug}/${eid}` });
    expect(rop.step("count")).toContain("Not started"); await stepOpen(rop, "count");
    await rop.press("count-go"); await rop.press("count-yes");
    expect(st(rop, "count")).toBe("Status: Blocked: " + EL.badPaper);
    await rop.press("count-back"); await rop.press("paper-toggle");
    const [p1, p2] = w.posts; const cid = (i: number) => w.cand[["Asha", "Bharat", "Chitra", "Dev", "Esha", "Farid", "Gita", "Hari"][i]!]!;
    fill(rop, { "n-b-1": "1", "n-bl-1": "0", "n-i-1": "0", "n-nt-1": "0", ["n-c-1-" + cid(0)]: "1", "n-b-2": "2", "n-bl-2": "0", "n-i-2": "0", "n-nt-2": "0" });
    await rop.press("count-go"); await rop.press("count-yes");
    expect(st(rop, "count")).toBe("Status: Blocked: " + EL.paperTotals); // 2 paper ballots were typed but 1 was given out
    await rop.press("count-back"); expect(rop.must("n-b-2").value).toBe("2"); // what was typed is still there
    fill(rop, { "n-b-2": "1", "n-bl-2": "1" });
    await rop.press("count-go"); await rop.press("count-yes");
    expect(status(w)).toBe("counted"); expect(rop.step("count")).toContain("Done"); await stepOpen(rop, "count"); expect(rop.must("count-line").textContent).toContain("Count 1 (first).");
    expect(rop.text()).toContain("signed trail match");
    void p1; void p2;
    // an observer reads the same count, and cannot count
    const obs = await runElection(h, await asMember(w, OBSERVER), { hash: `#/v/${w.slug}/${eid}` }); await stepOpen(obs, "count");
    expect(obs.must("count-line").textContent).toContain("Count 1"); expect(obs.by("count-go")).toBeNull();
    // round 2: a recount adds a line "Count 2 (recount) at <US time and zone>" to the page (it was a stored ISO time before)
    expect((await w.h.call("POST", voterUrl(w, "/count"), { reason: "A voter asked for the count to be checked." }, await asMember(w, RO))).status).toBe(201);
    const obs2 = await runElection(h, await asMember(w, OBSERVER), { hash: `#/v/${w.slug}/${eid}` }); await stepOpen(obs2, "count");
    expect(obs2.text()).toMatch(/Count 2 \(recount\) at [A-Z][a-z]{2} \d{1,2}, 2026, \d{1,2}:\d{2} (AM|PM) UTC\+05:30\. Reason: A voter asked/);
    // the Organizer's page never asks for the count at all
    const org2 = await runElection(h, w.jar, { hash: `#/${w.sid}/${eid}` }); await stepOpen(org2, "count");
    expect(org2.calls.filter((c) => /\/count$/.test(c.url))).toEqual([]); expect(org2.text()).toContain("Counting is done by the inspector of elections");

    // ---- Step 7 and 8: a challenge is sent by a voter (not on this page); declaring too early is refused in the server's words; the answer is typed by the inspector of elections
    expect((await w.h.call("POST", voterUrl(w, "/challenges"), { text: "Please explain the blank ballots in the committee post." }, await asMember(w, emailOf(0)))).status).toBe(201);
    const ro2 = await runElection(h, await asMember(w, RO), { hash: `#/v/${w.slug}/${eid}` }); await stepOpen(ro2, "declare");
    await ro2.press("declare-go"); expect(ro2.must("declare-ask").textContent).toContain("cannot be undone"); await ro2.press("declare-yes");
    expect(st(ro2, "declare")).toBe("Status: Blocked: " + EL.challengeWindow);
    await ro2.press("declare-back"); await stepOpen(ro2, "challenge");
    expect(ro2.must("chal-count").textContent).toBe("1 challenge.");
    ro2.set("ch-a-1", "short"); await ro2.press("ch-go-1"); expect(st(ro2, "challenge")).toBe("Status: Blocked: " + EL.challengeNeeds);
    ro2.set("ch-a-1", "The blank ballots are voters who left that post empty."); await ro2.press("ch-go-1");
    expect(q(b, "SELECT status FROM el_challenges")[0].status).toBe("answered"); expect(ro2.must("ch-ans-1").textContent).toContain("The blank ballots");
    // round 2 (audit B of PR 33): the times a visitor reads are US style (month name, 12-hour time, the zone), never a stored ISO value
    expect(ro2.text()).toMatch(/Sent [A-Z][a-z]{2} \d{1,2}, 2026, \d{1,2}:\d{2} (AM|PM) UTC\+05:30\. Answered [A-Z][a-z]{2} \d{1,2}, 2026, \d{1,2}:\d{2} (AM|PM) UTC\+05:30\./);
    expect(ro2.text()).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
    h.clock.now = at("2026-11-21T18:06"); // a sign-in of the inspector of elections lasts hours, not a day: signed in again
    const ro3 = await runElection(h, await asMember(w, RO), { hash: `#/v/${w.slug}/${eid}` }); await stepOpen(ro3, "declare"); await ro3.press("declare-go"); await ro3.press("declare-yes");
    expect(status(w)).toBe("declared"); expect(ro3.step("declare")).toContain("Done");
    // ---- Step 10: the report, on every page
    w.jar = await h.staff(w.organizer);
    const fin = await runElection(h, w.jar, { hash: `#/${w.sid}/${eid}` }); await stepOpen(fin, "report");
    expect(fin.must("report-line").textContent).toContain("Result of Committee election 2027");
    expect(fin.must("report-line").textContent).toMatch(/, declared [A-Z][a-z]{2} \d{1,2}, 2026, \d{1,2}:\d{2} (AM|PM) UTC\+05:30\.$/);
    for (const li of fin.must("trail").children as any[]) expect(li.textContent as string).toMatch(/^[A-Z][a-z]{2} \d{1,2}, 20\d\d, \d{1,2}:\d{2} (AM|PM) UTC\+05:30: /);
    expect(fin.text()).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/); expect(fin.text()).toContain("Asha Sample");
    expect(fin.must("trail-count").textContent).toMatch(/^\d+ of \d+ lines shown\.$/);
    await stepOpen(fin, "sign"); expect(fin.must("sign-state").textContent).toContain("No signing rule is set"); expect(st(fin, "sign")).toBe("Status: Not used");
    expect(fin.by("g-go")).toBeNull(); // nothing to set once the result is declared
  }, 60_000);
});
