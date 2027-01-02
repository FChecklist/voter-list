// Project TOWNHALL, change CHG-TOWNHALL-20270102-VOTERESULTS: the two journeys of the owner's process, end to end with fake people.
//   meeting -> secret vote -> result -> minutes -> signatures      and      election -> secret vote -> count -> declare -> report
import { describe, expect, test } from "bun:test";
import { verifyAudit } from "../src/audit";
import { at, asMember, base, cand, draft, emailOf, OFFICIALS, staffUrl, toFinal, voterUrl, type World } from "./elections-world";
import { runElection } from "./election-page-run";
import { runMeeting } from "./meeting-page-run";
import { makeHarness, newList, enrolVoter, waiting, type Harness, type Jar } from "./harness";

const START = Date.UTC(2026, 11, 5, 12, 30); // 2026-12-05T18:00 in India
const HOUR = 3_600_000;
const NAMES = ["asha", "bharat", "chitra"];
const mail = (n: string) => `${n}@sample.example`;
const need = (r: { status: number; json: any; text: string }, status: number) => { if (r.status !== status) throw new Error(`expected ${status}, got ${r.status}: ${r.text.slice(0, 300)}`); return r.json; };
const bodyOf = (h: Harness, email: string, re: RegExp) => {
  for (const m of h.raw.query("SELECT body FROM mail_outbox WHERE to_addr = ? ORDER BY id DESC").all(email) as Array<{ body: string }>) { const x = re.exec(m.body); if (x) return x[1]!; }
  throw new Error("no link for " + email);
};

async function meeting(weights?: Record<string, string>) {
  const h = await makeHarness({ MEETINGS_ENABLED: "1", LEGACY_VOTING: "" });
  const { jar, sid, slug } = await newList(h, weights ? { extra: { weightMode: "unequal" } } : {});
  for (let i = 0; i < 3; i++) await enrolVoter(h, slug, mail(NAMES[i]!), { unit: ["A-1", "B-2", "C-3"][i]!, name: ["Asha Sample", "Bharat Sample", "Chitra Sample"][i]!, mobile: `900000000${i}` });
  need(await h.call("POST", `/api/lists/${sid}/records/decide`, { items: await waiting(h, sid, jar), decision: "approve" }, jar), 200);
  if (weights) need(await h.call("PUT", `/api/lists/${sid}/weights`, { items: Object.entries(weights).map(([unit, weight]) => ({ unit, weight })) }, jar), 200);
  need(await h.call("POST", `/api/lists/${sid}/publish/frozen`, { eventName: "General meeting", eventType: "meeting", confirm: "FREEZE", closeNow: true, ackWarnings: true, ackPending: true }, jar), 201);
  const url = `/api/lists/${sid}/meetings`;
  need(await h.call("PUT", `${url}/rules/annual`, { noticeDays: 21, quorumPercent: 50, clause: "Bylaw 12", adjournClause: "Meet again after seven days." }, jar), 200);
  const aid = need(await h.call("POST", `/api/lists/${sid}/attendance/sessions`, { title: "Annual meeting", startsAt: "2026-12-05T18:00", place: "Club house", mode: "online" }, jar), 201).session.id as string;
  const mid = need(await h.call("POST", url, { title: "Annual meeting", type: "annual", startsAt: "2026-12-05T18:00", place: "Club house", mode: "online", visibility: "all", attendanceSessionId: aid }, jar), 201).meeting.id as string;
  const item = need(await h.call("POST", `${url}/${mid}/agenda`, { title: "Approve the budget", kind: "decision", minutes: 20 }, jar), 201).agenda.at(-1).id as string;
  need(await h.call("POST", `${url}/${mid}/notice`, {}, jar), 201);
  h.clock.now = START;
  jar.vl = (await h.staff("organizer@sample.example")).vl;
  for (const r of h.raw.query("SELECT id FROM voters").all() as Array<{ id: string }>) need(await h.call("POST", `/api/lists/${sid}/attendance/sessions/${aid}/mark`, { voterId: r.id }, jar), 200);
  const pid = need(await h.call("POST", `/api/lists/${sid}/polls`, { kind: "meeting", refId: mid, opensAt: "2026-12-05T18:00", closesAt: "2026-12-06T18:00" }, jar), 201).id as string;
  need(await h.call("PUT", `${url}/${mid}/roles`, { chair: { name: "Mr Chair Person", email: "chair@sample.example" }, secretary: { name: "Ms Secretary Person", email: "secretary@sample.example" } }, jar), 200);
  need(await h.call("POST", `${url}/${mid}/open`, {}, jar), 200);
  need(await h.call("POST", `/api/lists/${sid}/polls/${pid}/code`, {}, jar), 200);
  need(await h.call("POST", `/api/lists/${sid}/polls/${pid}/open`, { code: h.code("organizer@sample.example") }, jar), 200);
  need(await h.call("POST", `/api/lists/${sid}/polls/${pid}/links`, {}, jar), 200);
  const vote = async (who: string, way: string) => need(await h.call("POST", "/api/ballot/submit", { v: bodyOf(h, mail(who), /#v=([0-9a-f]{32})/), answers: { [item]: way }, confirm: "FINAL" }), 201);
  const end = async () => { h.clock.now = START + 25 * HOUR; jar.vl = (await h.staff("organizer@sample.example")).vl; };
  return { h, jar, sid, slug, url, mid, vote, end };
}
type Page = Awaited<ReturnType<typeof runMeeting>>;
const openStep = async (p: Page, n: number, key: string) => { const b = p.all().find((e) => e.tagName === "button" && new RegExp(`^(Open|Change): Step ${n}\\.`).test(e.attrs["aria-label"] ?? "")); if (b) await p.fire(b, "click"); else p.must("h-" + key); };
const DEADLINE = "2026-12-12T18:00";
const SIGNERS = ["signer1@sample.example", "signer2@sample.example"];

describe("meeting -> secret vote -> result -> minutes -> signatures", () => {
  test("the ballots' result reaches the minutes and the signed result", async () => {
    const w = await meeting();
    const { h, jar, url, mid } = w;
    await w.vote("asha", "yes"); await w.vote("bharat", "yes");
    // while voting is open nothing is drafted or signed, and nothing is shown
    expect((await h.call("POST", `${url}/${mid}/signing`, { signers: SIGNERS, threshold: 2, deadline: DEADLINE }, jar)).json.code).toBe("vote_open");
    expect((await h.call("GET", `${url}/${mid}/minutes`, undefined, jar)).json.secretVote).toBeUndefined();
    need(await h.call("POST", `${url}/${mid}/close`, {}, jar), 200);
    expect((await h.call("POST", `${url}/${mid}/minutes`, { body: "The meeting was held at the club house.", source: "human" }, jar)).json.code).toBe("vote_open");
    await w.end();
    const seen = need(await h.call("GET", `${url}/${mid}/minutes`, undefined, jar), 200).secretVote;
    expect(seen.voted).toBe(2);
    expect(seen.questions[0].outcome).toBe("Passed (simple majority)");
    // typed figures below the software's heading are thrown away
    const first = need(await h.call("POST", `${url}/${mid}/minutes`, { body: "The meeting was held at the club house.\n\n--- Result of the secret vote (added by the software from the ballots) ---\nYes 99", source: "human" }, jar), 201).minutes.body as string;
    expect(first).toContain("1. Approve the budget: Passed (simple majority). Yes 2, No 0, Abstain 0.");
    expect(first).not.toContain("99");
    const second = need(await h.call("POST", `${url}/${mid}/minutes`, { body: first.replace("Yes 2", "Yes 7"), source: "human", reason: "A spelling" }, jar), 201).minutes.body as string;
    expect(second).toBe(first);
    need(await h.call("POST", `${url}/${mid}/signing`, { signers: SIGNERS, threshold: 2, deadline: DEADLINE }, jar), 201);
    for (const who of SIGNERS) {
      const link = bodyOf(h, who, /Personal link: (\S+)/), code = bodyOf(h, who, /Six-digit code: (\d{6})/), token = new URL(link).searchParams.get("t")!;
      expect(need(await h.call("POST", `/api/v/${w.slug}/meetings/${mid}/signing/view`, { token }), 200).result.secretVote.voted).toBe(2);
      need(await h.call("POST", `/api/v/${w.slug}/meetings/${mid}/signing/sign`, { token, code, email: who }), 200);
    }
    const s = need(await h.call("GET", `${url}/${mid}/signing`, undefined, jar), 200).signing;
    expect([s.state, s.final]).toEqual(["final", true]);
    expect((await verifyAudit(h.env, w.sid)).ok).toBe(true);
  });
  test("on the Meetings screens: the result, the minutes with the result under them, and the signature form", async () => {
    const w = await meeting();
    await w.vote("asha", "yes");
    need(await w.h.call("POST", `${w.url}/${w.mid}/close`, {}, w.jar), 200);
    await w.end();
    const p = await runMeeting(w.h, w.jar, { hash: `#/${w.sid}/${w.mid}` });
    await openStep(p, 7, "result");
    expect(p.must("secret-result").textContent).toContain("Approve the budget: Passed (simple majority). Yes 1, No 0, Abstain 0.");
    await openStep(p, 8, "minutes");
    p.set("min-text", "The meeting was held at the club house."); p.set("min-src", "human"); await p.press("min-go");
    expect(p.must("min-body").textContent).toContain("Result of the secret vote");
    await openStep(p, 9, "sign");
    expect(p.must("s-emails")).toBeTruthy();
  });
  test("with unequal weights only the shares are carried, as on the published result", async () => {
    const w = await meeting({ "A-1": "3", "B-2": "1", "C-3": "1" });
    await w.vote("asha", "no"); await w.vote("bharat", "yes");
    need(await w.h.call("POST", `${w.url}/${w.mid}/close`, {}, w.jar), 200);
    await w.end();
    const body = need(await w.h.call("POST", `${w.url}/${w.mid}/minutes`, { body: "The meeting was held at the club house.", source: "human" }, w.jar), 201).minutes.body as string;
    expect(body).toContain("Not passed (simple majority). Yes 25%, No 75%, Abstain 0%.");
  });
});

const PLAN = [{ title: "President", seats: 1, run: [0, 1] }];
async function election(): Promise<{ w: World; vote: (i: number, who: number) => Promise<any> }> {
  const b = await base({ voters: 6, env: { LEGACY_VOTING: "" } });
  const w = await draft(b, { posts: PLAN });
  await toFinal(w, PLAN);
  w.h.clock.now = at("2026-11-20T09:30");
  w.jar = await w.h.staff(w.organizer);
  const aid = need(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions`, { title: "Election day", startsAt: "2026-11-20T10:00", place: "Hall", mode: "offline" }, w.jar), 201).session.id;
  for (const r of w.h.raw.query("SELECT id FROM voters WHERE status = 'approved'").all() as Array<{ id: string }>) need(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${aid}/mark`, { voterId: r.id }, w.jar), 200);
  const pid = need(await w.h.call("POST", `/api/lists/${w.sid}/polls`, { kind: "election", refId: w.eid, opensAt: "2026-11-20T09:00", closesAt: "2026-11-21T18:00", attendanceSessionId: aid }, w.jar), 201).id as string;
  need(await w.h.call("POST", `/api/lists/${w.sid}/polls/${pid}/code`, {}, w.jar), 200);
  need(await w.h.call("POST", `/api/lists/${w.sid}/polls/${pid}/open`, { code: w.h.code(w.organizer) }, w.jar), 200);
  for (let i = 0; i < 2; i++) need(await w.h.call("POST", `/api/lists/${w.sid}/polls/${pid}/links`, {}, w.jar), 200);
  const vote = async (i: number, who: number) => need(await w.h.call("POST", "/api/ballot/submit", { v: bodyOf(w.h, emailOf(i), /#v=([0-9a-f]{32})/), answers: { [w.posts[0]!.id]: [cand(w, who)] }, confirm: "FINAL" }), 201);
  return { w, vote };
}

describe("election -> secret vote -> count -> declare -> report", () => {
  test("the software counts the sealed ballots; no typed number is taken; the result is declared and reported", async () => {
    const { w, vote } = await election();
    await vote(0, 0); await vote(1, 0); await vote(2, 1);
    const ro = () => asMember(w, OFFICIALS.returningOfficer.email);
    const post = async (tail: string, body: unknown, jar?: Jar) => w.h.call("POST", voterUrl(w, tail), body, jar ?? (await ro()));
    // not before the vote's own end
    expect((await post("/count", {})).json.code).toBe("not_closed");
    w.h.clock.now = at("2026-11-21T18:00");
    // the election has closed by itself at that time
    expect(need(await w.h.call("GET", voterUrl(w)), 200).status).toBe("closed");
    const typed = { [w.posts[0]!.id]: { ballots: 50, blank: 0, invalid: 0, candidates: { [cand(w, 1)]: 50 } } };
    expect((await post("/count", { paper: typed })).json.code).toBe("no_paper");
    const c = need(await post("/count", {}), 201);
    expect([c.reconciled, c.problems]).toEqual([true, []]);
    expect(c.result[0].candidates.map((x: any) => [x.id, x.votes, x.elected])).toEqual([[cand(w, 0), 2, true], [cand(w, 1), 1, false]]);
    w.h.clock.now += 100 * HOUR;
    need(await post("/declare", { confirm: "DECLARE" }), 200);
    const report = need(await w.h.call("GET", voterUrl(w, "/report")), 200);
    expect(report.result.result[0].elected).toEqual([cand(w, 0)]);
    expect(report.result.turnout.online).toBe(3);
    const staff = await w.h.staff(w.organizer);
    expect(need(await w.h.call("GET", staffUrl(w), undefined, staff), 200).turnout).toEqual({ voted: 3, eligible: 6 });
    expect((await verifyAudit(w.h.env, w.sid)).ok).toBe(true);
  });
  test("on the Elections screens the counting team counts and declares", async () => {
    const { w, vote } = await election();
    await vote(0, 0);
    w.h.clock.now = at("2026-11-21T18:00");
    const hash = `#/v/${w.slug}/${w.eid}`;
    const p = await runElection(w.h, await asMember(w, OFFICIALS.returningOfficer.email), { hash });
    await openStep(p, 6, "count");
    expect(p.by("paper-toggle")).toBeNull();
    await p.press("count-go"); await p.press("count-yes");
    await openStep(p, 6, "count");
    expect(p.must("count-line").textContent).toContain("The register, the ballots and the signed trail match.");
    w.h.clock.now += 100 * HOUR;
    const q = await runElection(w.h, await asMember(w, OFFICIALS.returningOfficer.email), { hash });
    await openStep(q, 8, "declare");
    await q.press("declare-go"); await q.press("declare-yes");
    expect((w.h.raw.query("SELECT status FROM el_elections").get() as { status: string }).status).toBe("declared");
  });
  test("a register that does not match the box is found, and the result cannot be declared", async () => {
    const { w, vote } = await election();
    await vote(0, 0); await vote(1, 1);
    w.h.clock.now = at("2026-11-21T18:00");
    w.h.raw.exec("INSERT INTO pl_voted (poll_id, flat_key) SELECT poll_id, flat_key FROM pl_voters v WHERE NOT EXISTS (SELECT 1 FROM pl_voted d WHERE d.flat_key = v.flat_key) LIMIT 1"); // a home marked as voted with no ballot in the box
    const c = need(await w.h.call("POST", voterUrl(w, "/count"), {}, await asMember(w, OFFICIALS.returningOfficer.email)), 201);
    expect(c.reconciled).toBe(false);
    w.h.clock.now += 100 * HOUR;
    expect((await w.h.call("POST", voterUrl(w, "/declare"), { confirm: "DECLARE" }, await asMember(w, OFFICIALS.returningOfficer.email))).json.code).toBe("mismatch");
  });
});
