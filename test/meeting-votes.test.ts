// Meetings, MT-2 first slice: open (named, not secret) electronic votes on a motion.
// Nothing here depends on chance: the clock is fixed, the team signs in again after the clock is moved, and every member signs in only after the last move of the clock
// (the sign-in clears old sessions one time in twenty; no session made after the last move is old).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { MEETING_MESSAGES } from "../src/meeting-messages";
import { passes } from "../src/meeting-motions";
import { commitmentOf, weightFor } from "../src/meeting-votes";
import { verifyAudit } from "../src/audit";
import { enrolVoter, makeHarness, newList, waiting, type Harness, type Jar } from "./harness";

const START = Date.UTC(2026, 11, 5, 12, 30); // 2026-12-05T18:00 in India
const NAMES = ["asha", "bharat", "chitra", "dev", "esha", "farid"];
const mail = (n: string) => `${n}@sample.example`;
const CHAIR = { name: "Mr Chair Person", email: "chair@sample.example" }, SECRETARY = { name: "Ms Secretary Person", email: "secretary@sample.example" };

interface World { h: Harness; jar: Jar; coJar: Jar; sid: string; slug: string; base: string; v: Record<string, string>; members: Record<string, Jar>; mid: string; aid: string; items: string[] }
const need = (r: { status: number; json: any; text: string }, status: number) => { if (r.status !== status) throw new Error(`expected ${status}, got ${r.status}: ${r.text.slice(0, 300)}`); return r.json; };
const count = (h: Harness, sql: string, ...a: unknown[]) => (h.raw.query(sql).get(...(a as any[])) as { n: number }).n;

/** A list of `n` enrolled and approved people with a final voter list frozen, one meeting with a 50 percent quorum, the clock at the start, the meeting open, and `present` people marked present. */
async function world(o: { n?: number; weights?: Record<string, string>; present?: string[]; open?: boolean; link?: boolean; rule?: boolean; visibility?: string; env?: Record<string, string>; signIn?: string[]; twoHomes?: boolean } = {}): Promise<World> {
  const n = o.n ?? 4;
  const emailAt = (i: number) => (o.twoHomes && i === 1 ? mail("asha") : mail(NAMES[i]!)); // with twoHomes the second home is also asha's
  const h = await makeHarness({ MEETINGS_ENABLED: "1", ...o.env });
  const { jar, sid, slug } = await newList(h, o.weights ? { extra: { weightMode: "unequal" } } : {});
  for (let i = 0; i < n; i++) await enrolVoter(h, slug, emailAt(i), { unit: `${"ABCDEF"[i]}-${i + 1}`, name: `${NAMES[i]![0]!.toUpperCase()}${NAMES[i]!.slice(1)} Sample`, mobile: `9000000${400 + i}` });
  need(await h.call("POST", `/api/lists/${sid}/records/decide`, { items: await waiting(h, sid, jar), decision: "approve" }, jar), 200);
  await h.call("POST", `/api/lists/${sid}/team`, { email: "co@sample.example" }, jar);
  if (o.weights) need(await h.call("PUT", `/api/lists/${sid}/weights`, { items: Object.entries(o.weights).map(([unit, weight]) => ({ unit, weight })) }, jar), 200);
  need(await h.call("POST", `/api/lists/${sid}/publish/frozen`, { eventName: "General meeting", eventType: "meeting", confirm: "FREEZE", closeNow: true, ackWarnings: true, ackPending: true }, jar), 201);
  const base = `/api/lists/${sid}/meetings`;
  need(await h.call("PUT", `${base}/rules/annual`, { noticeDays: 21, quorumPercent: 50, clause: "Bylaw 12", adjournClause: "Meet again after seven days." }, jar), 200);
  const aid = need(await h.call("POST", `/api/lists/${sid}/attendance/sessions`, { title: "Annual meeting", startsAt: "2026-12-05T18:00", place: "Club house", mode: "in_person" }, jar), 201).session.id as string;
  const m = need(await h.call("POST", base, { title: "Annual meeting", type: "annual", startsAt: "2026-12-05T18:00", place: "Club house", mode: "in_person", visibility: o.visibility ?? "private", ...(o.link === false ? {} : { attendanceSessionId: aid }) }, jar), 201).meeting;
  const items: string[] = [];
  for (const it of [{ title: "Welcome", kind: "information", minutes: 5 }, { title: "Approve the budget", kind: "decision", minutes: 20 }, { title: "Approve the audit", kind: "decision", minutes: 10 }]) items.push(need(await h.call("POST", `${base}/${m.id}/agenda`, it, jar), 201).agenda.at(-1).id);
  need(await h.call("POST", `${base}/${m.id}/notice`, {}, jar), 201);
  need(await h.call("PUT", `${base}/${m.id}/roles`, { chair: CHAIR, secretary: SECRETARY }, jar), 200);
  h.clock.now = START; // the last move of the clock: the team signs in again, then the members
  const w = { h, jar, coJar: {} as Jar, sid, slug, base, v: {} as Record<string, string>, members: {} as Record<string, Jar>, mid: m.id as string, aid, items };
  w.jar.vl = (await h.staff("organizer@sample.example")).vl; w.coJar = await h.staff("co@sample.example");
  for (let i = 0; i < n; i++) w.v[NAMES[i]!] = (h.raw.query("SELECT id FROM voters WHERE email = ? AND unit = ?").get(emailAt(i), `${"ABCDEF"[i]}-${i + 1}`) as { id: string }).id;
  if (o.open !== false) need(await h.call("POST", `${base}/${m.id}/open`, {}, w.jar), 200);
  for (const p of o.present ?? NAMES.slice(0, n)) need(await h.call("POST", `/api/lists/${sid}/attendance/sessions/${aid}/mark`, { voterId: w.v[p]! }, w.jar), 200);
  if (o.rule === false) h.raw.query("DELETE FROM mtg_rules").run(); // a rule that is gone: the quorum cannot be worked out
  for (const p of o.signIn ?? NAMES.slice(0, n)) w.members[p] = await h.member(slug, mail(p));
  return w;
}
const move = (w: World, itemIdx = 1, o: Record<string, unknown> = {}) => w.h.call("POST", `${w.base}/${w.mid}/motions`, { itemId: w.items[itemIdx], text: "That the budget for the year is approved as circulated.", majority: "simple", moverVoterId: w.v.asha, seconderVoterId: w.v.bharat, ...o }, w.jar);
const motionId = async (w: World, itemIdx = 1, o: Record<string, unknown> = {}) => need(await move(w, itemIdx, o), 201).motion.id as string;
const xurl = (w: World, xid: string, tail = "") => `${w.base}/${w.mid}/motions/${xid}${tail}`;
const murl = (w: World, xid: string) => `/api/v/${w.slug}/meetings/${w.mid}/motions/${xid}/vote`;
const openV = (w: World, xid: string, jar: Jar = w.jar) => w.h.call("POST", xurl(w, xid, "/vote/open"), {}, jar);
const closeV = (w: World, xid: string, jar: Jar = w.jar) => w.h.call("POST", xurl(w, xid, "/vote/close"), {}, jar);
const cast = (w: World, xid: string, who: string, choice: string, o: Record<string, unknown> = {}) => w.h.call("POST", murl(w, xid), { choice, understandsNotSecret: true, ...o }, w.members[who]);
const audits = (h: Harness, type: string) => count(h, "SELECT COUNT(*) AS n FROM audit_entries WHERE type = ?", type);

/** The oracle: written from the rule in the bye-law words, with fractions of a whole vote (not thousandths), and not sharing a line with the code under test. */
function oracle(majority: "simple" | "two_thirds" | "three_quarters", votes: Array<{ choice: "for" | "against" | "abstain"; weight: number }>) {
  const sum = (c: string) => votes.filter((v) => v.choice === c).reduce((a, v) => a + v.weight, 0);
  const f = sum("for"), a = sum("against"), ab = sum("abstain");
  const decided = f + a;
  const passed = decided === 0 ? false : majority === "simple" ? f > a : majority === "two_thirds" ? f / decided >= 2 / 3 - 1e-9 : f / decided >= 3 / 4 - 1e-9;
  return { f, a, ab, passed };
}

describe("an open vote is named, says so before the vote, and is final", () => {
  test("the member is told in plain words that the vote is not secret, and cannot vote without confirming it", async () => {
    const w = await world(); const x = await motionId(w);
    need(await openV(w, x), 201);
    const view = need(await w.h.call("GET", murl(w, x), undefined, w.members.asha), 200);
    expect(view.notSecret).toBe(true); expect(view.notice).toContain("This vote is not secret"); expect(view.canVoteNow).toBe(true); expect(view.choices).toEqual(["for", "against", "abstain"]);
    expect(view.howTo).toContain("understandsNotSecret");
    const staffSide = need(await w.h.call("GET", xurl(w, x, "/vote"), undefined, w.jar), 200).vote;
    expect(staffSide.notSecret).toBe(true); expect(staffSide.notice).toContain("not secret");
    for (const body of [{ choice: "for" }, { choice: "for", understandsNotSecret: "yes" }, { choice: "for", understandsNotSecret: false }]) {
      const r = await w.h.call("POST", murl(w, x), body, w.members.asha);
      expect(r.status).toBe(400); expect(r.json.code).toBe("need_acknowledge"); expect(r.json.error).toContain("This vote is not secret");
    }
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_vote_cast")).toBe(0);
    const ok = need(await cast(w, x, "asha", "for"), 201);
    expect(ok.note).toContain("not secret");
    expect(w.h.raw.query("SELECT way, voter_pid FROM mtg_vote_cast").get()).toMatchObject({ way: "for" });
  });

  test("one vote per person and motion, final: a second try, even with another choice, is refused and changes nothing", async () => {
    const w = await world(); const x = await motionId(w);
    need(await openV(w, x), 201);
    need(await cast(w, x, "asha", "for"), 201);
    for (const c of ["for", "against", "abstain"]) { const r = await cast(w, x, "asha", c); expect(r.status).toBe(409); expect(r.json.code).toBe("already_voted"); }
    expect(w.h.raw.query("SELECT way FROM mtg_vote_cast").all()).toEqual([{ way: "for" }]);
    expect(audits(w.h, "vote.cast")).toBe(1);
    expect((await cast(w, x, "bharat", "nonsense")).json.code).toBe("bad_choice");
    expect((await cast(w, x, "bharat", "For")).status).toBe(400);
  });

  test("the same person voting many times at the same moment: exactly one vote is kept, one is answered, the rest are refused", async () => {
    const w = await world(); const x = await motionId(w);
    need(await openV(w, x), 201);
    const rs = await Promise.all(Array.from({ length: 8 }, (_, i) => cast(w, x, "chitra", i % 2 ? "against" : "for")));
    const ok = rs.filter((r) => r.status === 201), no = rs.filter((r) => r.status !== 201);
    expect(ok.length).toBe(1);
    for (const r of no) expect([409]).toContain(r.status);
    expect(no.every((r) => r.json.code === "already_voted" || r.json.code === "conflict")).toBe(true);
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_vote_cast")).toBe(1);
    expect(audits(w.h, "vote.cast")).toBe(1);
    const kept = (w.h.raw.query("SELECT way FROM mtg_vote_cast").get() as { way: string }).way;
    expect(kept).toBe(ok[0]!.json.choice);
  });

  test("different people voting at the same moment all get in, and the signed log stays whole", async () => {
    const w = await world({ n: 6 }); const x = await motionId(w);
    need(await openV(w, x), 201);
    const rs = await Promise.all(NAMES.map((p, i) => cast(w, x, p, ["for", "against", "abstain"][i % 3]!)));
    expect(rs.map((r) => r.status)).toEqual([201, 201, 201, 201, 201, 201]);
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_vote_cast")).toBe(6);
    expect(audits(w.h, "vote.cast")).toBe(6);
    const v = await verifyAudit(w.h.env, w.sid); expect(v.ok).toBe(true);
  });

  test("the database itself refuses a second vote and a vote on a closed vote (not only the code)", async () => {
    const w = await world(); const x = await motionId(w);
    need(await openV(w, x), 201); need(await cast(w, x, "asha", "for"), 201);
    const row = w.h.raw.query("SELECT roll_row_id, society_id FROM mtg_vote_cast").get() as { roll_row_id: number; society_id: string };
    const ins = () => w.h.raw.query("INSERT INTO mtg_vote_cast (motion_id, roll_row_id, society_id, way, weight_milli, voter_pid, voted_at, nonce, commitment) VALUES (?, ?, ?, 'against', 1000, 'p', 1, 'n', 'c')").run(x, row.roll_row_id, row.society_id);
    expect(ins).toThrow(/UNIQUE/);
    expect(() => w.h.raw.query("UPDATE mtg_vote_cast SET way = 'against'").run()).toThrow(/final/);
    expect(() => w.h.raw.query("DELETE FROM mtg_vote_cast").run()).toThrow(/final/);
    need(await closeV(w, x), 200);
    expect(() => w.h.raw.query("INSERT INTO mtg_vote_cast (motion_id, roll_row_id, society_id, way, weight_milli, voter_pid, voted_at, nonce, commitment) VALUES (?, 99999, ?, 'for', 1000, 'p', 1, 'n', 'c')").run(x, row.society_id)).toThrow(/not open/);
  });
});

describe("the count: by weight, by the server, and checked against an independent oracle", () => {
  const CASES: Array<{ name: string; majority: "simple" | "two_thirds" | "three_quarters"; weights: Record<string, string>; votes: Array<[string, "for" | "against" | "abstain"]> }> = [
    { name: "weight turns a head-count majority round", majority: "simple", weights: { "A-1": "1", "B-2": "1", "C-3": "1", "D-4": "3", "E-5": "2" }, votes: [["asha", "for"], ["bharat", "for"], ["chitra", "for"], ["dev", "against"], ["esha", "against"]] },
    { name: "three quarters with fractions of a vote, just short", majority: "three_quarters", weights: { "A-1": "1.5", "B-2": "2.25", "C-3": "0.5", "D-4": "1.75", "E-5": "4" }, votes: [["asha", "for"], ["bharat", "for"], ["chitra", "against"], ["dev", "abstain"], ["esha", "for"]] },
    { name: "two thirds exactly on the line (4 against 2) passes", majority: "two_thirds", weights: { "A-1": "2", "B-2": "2", "C-3": "1", "D-4": "1", "E-5": "5" }, votes: [["asha", "for"], ["bharat", "for"], ["chitra", "against"], ["dev", "against"], ["esha", "abstain"]] },
    { name: "two thirds just under the line fails", majority: "two_thirds", weights: { "A-1": "2", "B-2": "1.9", "C-3": "1", "D-4": "1", "E-5": "5" }, votes: [["asha", "for"], ["bharat", "for"], ["chitra", "against"], ["dev", "against"], ["esha", "abstain"]] },
    { name: "only abstentions carries nothing", majority: "simple", weights: { "A-1": "1", "B-2": "2", "C-3": "1", "D-4": "1", "E-5": "1" }, votes: [["asha", "abstain"], ["bharat", "abstain"]] },
  ];
  for (const c of CASES) test(c.name, async () => {
    const w = await world({ n: 5, weights: c.weights });
    const x = await motionId(w, 1, { majority: c.majority });
    need(await openV(w, x), 201);
    for (const [who, choice] of c.votes) need(await cast(w, x, who, choice), 201);
    const unitOf = (who: string) => `${"ABCDEF"[NAMES.indexOf(who)]}-${NAMES.indexOf(who) + 1}`;
    const expected = oracle(c.majority, c.votes.map(([who, choice]) => ({ choice, weight: Number(c.weights[unitOf(who)]) })));
    // while the vote is open nothing is added up or shown
    const open = need(await w.h.call("GET", xurl(w, x, "/vote"), undefined, w.jar), 200).vote;
    expect(open.totals).toBeNull(); expect(open.votes).toEqual([]); expect(open.cast).toBe(c.votes.length);
    expect(need(await w.h.call("GET", `${w.base}/${w.mid}/decisions`, undefined, w.jar), 200).motions[0].result).toBeNull();
    const done = need(await closeV(w, x), 200);
    const res = need(await w.h.call("GET", `${w.base}/${w.mid}/decisions`, undefined, w.jar), 200).motions.find((m: any) => m.id === x).result;
    expect(res.basis).toBe("counted"); expect(res.basisText).toContain("Counted from the votes");
    expect(res.weight).toEqual({ for: Math.round(expected.f * 1000), against: Math.round(expected.a * 1000), abstain: Math.round(expected.ab * 1000), unit: "thousandths" });
    expect(res.outcome).toBe(expected.passed ? "passed" : "not_passed");
    expect(res.for).toBe(c.votes.filter(([, ch]) => ch === "for").length); expect(res.against).toBe(c.votes.filter(([, ch]) => ch === "against").length);
    expect(res.countedBy).toEqual([]);
    expect(done.vote.totals.for.milli).toBe(Math.round(expected.f * 1000));
    // the same result through the existing majority logic, from the weights (not the head-count)
    expect(passes(c.majority, res.weight.for, res.weight.against)).toBe(expected.passed);
  });

  test("the weights count: the head-count alone would have decided the first case the other way", () => {
    const heads = [{ choice: "for" as const, weight: 1 }, { choice: "for" as const, weight: 1 }, { choice: "for" as const, weight: 1 }, { choice: "against" as const, weight: 1 }, { choice: "against" as const, weight: 1 }];
    const weighted = [{ choice: "for" as const, weight: 1 }, { choice: "for" as const, weight: 1 }, { choice: "for" as const, weight: 1 }, { choice: "against" as const, weight: 3 }, { choice: "against" as const, weight: 2 }];
    expect(oracle("simple", heads).passed).toBe(true);
    expect(oracle("simple", weighted).passed).toBe(false); // a test that ignored the weight multiply would not tell these two apart
    expect(weightFor("unequal", 2500)).toBe(2500); expect(weightFor("equal", 2500)).toBe(1000);
  });

  test("an equal-weight list counts everyone as one whole vote, whatever number is kept for them", async () => {
    const w = await world({ n: 3 }); const x = await motionId(w);
    need(await openV(w, x), 201);
    need(await cast(w, x, "asha", "for"), 201); need(await cast(w, x, "bharat", "for"), 201); need(await cast(w, x, "chitra", "against"), 201);
    expect(w.h.raw.query("SELECT weight_milli FROM mtg_vote_cast").all().map((r: any) => r.weight_milli)).toEqual([1000, 1000, 1000]);
    need(await closeV(w, x), 200);
    const res = need(await w.h.call("GET", `${w.base}/${w.mid}/decisions`, undefined, w.jar), 200).motions[0].result;
    expect(res.weight).toEqual({ for: 2000, against: 1000, abstain: 0, unit: "thousandths" }); expect(res.outcome).toBe("passed");
  });

  test("the weight kept with a vote is the weight on the final list the vote is pinned to, and the closing count is the sum of what was kept", async () => {
    const w = await world({ n: 3, weights: { "A-1": "2", "B-2": "1", "C-3": "4" } });
    const x = await motionId(w); need(await openV(w, x), 201);
    need(await cast(w, x, "asha", "for"), 201); need(await cast(w, x, "chitra", "abstain"), 201);
    expect(w.h.raw.query("SELECT weight_milli AS w FROM mtg_vote_cast ORDER BY weight_milli").all().map((r: any) => r.w)).toEqual([2000, 4000]);
    expect(() => w.h.raw.query("UPDATE publication_rows SET weight_milli = 9000").run()).toThrow(/immutable/); // the final list cannot change under a vote
    need(await cast(w, x, "bharat", "against"), 201);
    need(await closeV(w, x), 200);
    expect(need(await w.h.call("GET", xurl(w, x, "/vote"), undefined, w.jar), 200).vote.totals).toMatchObject({ for: { people: 1, milli: 2000 }, against: { people: 1, milli: 1000 }, abstain: { people: 1, milli: 4000 } });
  });
});

describe("opening needs the quorum, never a secret motion, and one open vote at a time", () => {
  test("no quorum: refused with the reason, nothing written; with the quorum met it opens", async () => {
    const w = await world({ n: 4, present: ["asha"] }); const x = await motionId(w);
    const r = await openV(w, x);
    expect(r.status).toBe(409); expect(r.json.code).toBe("no_quorum"); expect(r.json.error).toContain("quorum");
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_votes")).toBe(0); expect(audits(w.h, "vote.opened")).toBe(0);
    need(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${w.aid}/mark`, { voterId: w.v.bharat }, w.jar), 200); // 2 of 4 is the 50 percent
    need(await openV(w, x), 201);
    expect(w.h.raw.query("SELECT quorum_eligible AS e, quorum_required AS r, quorum_present AS p FROM mtg_votes").get()).toEqual({ e: 4, r: 2, p: 2 });
  });

  test("if the quorum cannot be worked out (no rule, or no attendance link) the vote is refused", async () => {
    const a = await world({ rule: false }); const xa = await motionId(a);
    const ra = await openV(a, xa); expect(ra.status).toBe(409); expect(ra.json.code).toBe("no_quorum");
    const b = await world({ link: false }); const xb = await motionId(b);
    const rb = await openV(b, xb); expect(rb.status).toBe(409); expect(rb.json.code).toBe("no_quorum");
    expect(count(a.h, "SELECT COUNT(*) AS n FROM mtg_votes") + count(b.h, "SELECT COUNT(*) AS n FROM mtg_votes")).toBe(0);
  });

  test("the attendance service set up wrongly (so its counts cannot be read) refuses the vote", async () => {
    const w = await world(); const x = await motionId(w);
    (w.h.env as any).ATTENDANCE_URL = "http://not-https.invalid"; // set up wrongly: no attendance figure is used and no quorum is assumed
    const r = await openV(w, x); expect(r.status).toBe(409); expect(r.json.code).toBe("no_quorum");
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_votes")).toBe(0);
  });

  test("a motion the bylaws mark as a secret ballot is refused an open vote, and still takes a typed result by secret ballot", async () => {
    const w = await world(); const x = await motionId(w, 1, { secretBallot: true });
    expect((await move(w, 1, { secretBallot: "yes" })).status).toBe(400);
    const r = await openV(w, x); expect(r.status).toBe(409); expect(r.json.code).toBe("secret_needed"); expect(r.json.error).toContain("secret ballot");
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_votes")).toBe(0);
    expect(need(await w.h.call("GET", `${w.base}/${w.mid}/decisions`, undefined, w.jar), 200).motions[0].secretBallot).toBe(true);
    const typed = need(await w.h.call("POST", xurl(w, x, "/result"), { method: "secret_ballot", for: 2, against: 1, abstain: 0, countedBy: [{ name: "Mr Counter One", email: "counter1@sample.example" }] }, w.jar), 201);
    expect(typed.motion.result.basis).toBe("typed");
  });

  test("only one motion is open for votes at a time, even when two are opened at the same moment", async () => {
    const w = await world(); const x1 = await motionId(w, 1), x2 = await motionId(w, 2);
    const rs = await Promise.all([openV(w, x1), openV(w, x2)]);
    expect(rs.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_votes WHERE state = 'open'")).toBe(1);
    const open = (w.h.raw.query("SELECT motion_id FROM mtg_votes").get() as { motion_id: string }).motion_id;
    const other = open === x1 ? x2 : x1;
    expect((await openV(w, other)).json.code).toBe("vote_open_elsewhere");
    need(await closeV(w, open), 200);
    need(await openV(w, other), 201); // closed, so the next one may open
    expect((await openV(w, other)).json.code).toBe("vote_exists");
  });
});

describe("typed counts and counted votes are never mixed on one motion", () => {
  test("a motion with a vote refuses a typed result; a motion with a typed result refuses a vote; both are labelled", async () => {
    const w = await world();
    const a = await motionId(w, 1), b = await motionId(w, 2);
    need(await openV(w, a), 201);
    const typedOnVoted = await w.h.call("POST", xurl(w, a, "/result"), { method: "show_of_hands", for: 3, against: 1, abstain: 0, countedBy: [{ name: "Mr Counter One", email: "counter1@sample.example" }] }, w.jar);
    expect(typedOnVoted.status).toBe(409); expect(typedOnVoted.json.code).toBe("vote_counted");
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_results")).toBe(0);
    need(await cast(w, a, "asha", "for"), 201); need(await closeV(w, a), 200);
    // the other motion is decided by typed counts
    need(await w.h.call("POST", xurl(w, b, "/result"), { method: "show_of_hands", for: 3, against: 1, abstain: 0, countedBy: [{ name: "Mr Counter One", email: "counter1@sample.example" }] }, w.jar), 201);
    const r = await openV(w, b); expect(r.status).toBe(409); expect(r.json.code).toBe("motion_done");
    expect((await cast(w, b, "asha", "for")).json.code).toBe("no_vote");
    const ms = need(await w.h.call("GET", `${w.base}/${w.mid}/decisions`, undefined, w.jar), 200).motions;
    expect(ms.find((m: any) => m.id === a).result.basis).toBe("counted");
    const typed = ms.find((m: any) => m.id === b).result; expect(typed.basis).toBe("typed"); expect(typed.basisText).toContain("Typed"); expect(typed.weight).toBeUndefined();
    expect(w.h.raw.query("SELECT motion_id, basis FROM mtg_results ORDER BY basis").all().length).toBe(2);
  });

  test("the typed-result guard also holds inside the guarded batch: a vote opened between the check and the write stops the typed result", async () => {
    const w = await world(); const x = await motionId(w);
    const typed = w.h.call("POST", xurl(w, x, "/result"), { method: "show_of_hands", for: 2, against: 1, abstain: 0, countedBy: [{ name: "Mr Counter One", email: "counter1@sample.example" }] }, w.jar);
    const opened = openV(w, x);
    const [t, o] = await Promise.all([typed, opened]);
    const bothWon = t.status === 201 && o.status === 201;
    expect(bothWon).toBe(false); // one of the two, never both
    const kinds = w.h.raw.query("SELECT (SELECT COUNT(*) FROM mtg_results) AS r, (SELECT COUNT(*) FROM mtg_votes) AS v").get() as { r: number; v: number };
    expect(kinds.r + kinds.v).toBeGreaterThanOrEqual(1);
    if (kinds.v === 1) expect(kinds.r).toBe(0);
  });
});

describe("closed, cancelled, postponed and adjourned meetings; a closed vote", () => {
  test("a closed vote takes no more votes, cannot be opened again or closed again, and a vote not yet opened takes none", async () => {
    const w = await world(); const x = await motionId(w);
    expect((await cast(w, x, "asha", "for")).json.code).toBe("no_vote"); // not opened yet
    expect(need(await w.h.call("GET", xurl(w, x, "/vote"), undefined, w.jar), 200).vote).toBeNull();
    expect((await w.h.call("GET", murl(w, x), undefined, w.members.asha)).status).toBe(404);
    expect((await closeV(w, x)).json.code).toBe("no_vote");
    need(await openV(w, x), 201); need(await cast(w, x, "asha", "for"), 201); need(await closeV(w, x), 200);
    const late = await cast(w, x, "bharat", "for"); expect(late.status).toBe(409); expect(late.json.code).toBe("vote_closed");
    expect((await closeV(w, x)).status).toBe(409);
    expect((await openV(w, x)).status).toBe(409);
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_vote_cast")).toBe(1);
    expect((await w.h.call("GET", murl(w, x), undefined, w.members.bharat)).json.canVoteNow).toBe(false);
  });

  test("an adjourned meeting takes no vote until it resumes; a meeting that was never opened, or is cancelled, cannot open a vote", async () => {
    const w = await world(); const x = await motionId(w);
    need(await openV(w, x), 201);
    need(await w.h.call("POST", `${w.base}/${w.mid}/adjourn`, { reason: "Short break for refreshments" }, w.jar), 200);
    expect((await cast(w, x, "asha", "for")).json.code).toBe("not_open");
    expect((await closeV(w, x)).json.code).toBe("not_open");
    // MT-5: the vote that was open when the meeting was adjourned was ended with no count, so it stays ended after the meeting resumes
    need(await w.h.call("POST", `${w.base}/${w.mid}/resume`, { reason: "Break is over" }, w.jar), 200);
    expect((await cast(w, x, "asha", "for")).json.code).toBe("vote_closed");
    const n = await world({ open: false }); // noticed, not opened
    const refuse = await n.h.call("POST", `${n.base}/${n.mid}/motions/none/vote/open`, {}, n.jar);
    expect(refuse.status).toBe(409); expect(refuse.json.code).toBe("not_open");
    need(await n.h.call("POST", `${n.base}/${n.mid}/cancel`, { reason: "The hall is not available" }, n.jar), 200);
    expect((await n.h.call("POST", `${n.base}/${n.mid}/motions/none/vote/open`, {}, n.jar)).json.code).toBe("not_open");
    expect(count(n.h, "SELECT COUNT(*) AS n FROM mtg_votes")).toBe(0);
  });

  test("a postponed meeting (notice withdrawn and moved) is not open, so no vote", async () => {
    const w = await world({ open: false });
    const p = await w.h.call("POST", `${w.base}/${w.mid}/postpone`, { startsAt: "2027-02-20T18:00", reason: "The hall is not available" }, w.jar);
    expect([200, 201], p.text).toContain(p.status);
    expect((await w.h.call("POST", `${w.base}/${w.mid}/motions/none/vote/open`, {}, w.jar)).json.code).toBe("not_open");
  });

  test("withdrawing a motion ends its open vote, and the vote cannot be closed into a result", async () => {
    const w = await world(); const x = await motionId(w);
    need(await openV(w, x), 201); need(await cast(w, x, "asha", "for"), 201);
    need(await w.h.call("POST", xurl(w, x, "/withdraw"), { reason: "The mover took it back" }, w.jar), 200);
    expect((w.h.raw.query("SELECT state FROM mtg_votes").get() as { state: string }).state).toBe("void");
    expect((await cast(w, x, "bharat", "for")).json.code).toBe("vote_closed");
    expect((await closeV(w, x)).status).toBe(409);
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_results")).toBe(0);
    expect(need(await w.h.call("GET", xurl(w, x, "/vote"), undefined, w.jar), 200).vote.state).toBe("void");
  });

  test("losing the quorum while the vote is open stops it being closed into a decision", async () => {
    const w = await world({ n: 4, present: ["asha", "bharat"] }); const x = await motionId(w);
    need(await openV(w, x), 201); need(await cast(w, x, "asha", "for"), 201);
    need(await w.h.call("PUT", `${w.base}/rules/annual`, { noticeDays: 21, quorumPercent: 100, clause: "Bylaw 12" }, w.jar), 200); // the rule changes while the vote is open: 2 of 4 is no longer enough
    const r = await closeV(w, x); expect(r.status).toBe(409); expect(r.json.code).toBe("no_quorum");
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_results")).toBe(0);
    expect((w.h.raw.query("SELECT state FROM mtg_votes").get() as { state: string }).state).toBe("open");
    need(await w.h.call("PUT", `${w.base}/rules/annual`, { noticeDays: 21, quorumPercent: 50, clause: "Bylaw 12" }, w.jar), 200);
    need(await closeV(w, x), 200);
  });
});

describe("who may do what", () => {
  test("only the Organizer opens and closes; the co-organizer may look; a signed-out person and a stranger get nothing", async () => {
    const w = await world(); const x = await motionId(w);
    expect((await openV(w, x, w.coJar)).status).toBe(403);
    expect((await openV(w, x, {})).status).toBe(401);
    need(await openV(w, x), 201);
    expect((await closeV(w, x, w.coJar)).status).toBe(403);
    expect((await closeV(w, x, {})).status).toBe(401);
    expect((await w.h.call("GET", xurl(w, x, "/vote"), undefined, w.coJar)).status).toBe(200);
    expect((await w.h.call("GET", xurl(w, x, "/vote"), undefined, {})).status).toBe(401);
    // a signed-out person cannot see or cast; a member of another list is not signed in on this one
    expect((await w.h.call("GET", murl(w, x), undefined, {})).status).toBe(401);
    expect((await w.h.call("POST", murl(w, x), { choice: "for", understandsNotSecret: true }, {})).status).toBe(401);
    const other = await world({ n: 2 });
    expect((await w.h.call("POST", murl(w, x), { choice: "for", understandsNotSecret: true }, other.members.asha)).status).toBe(401);
    // signed in with an email address that is not on the final list
    const stranger = await w.h.member(w.slug, "stranger@sample.example");
    const r = await w.h.call("POST", murl(w, x), { choice: "for", understandsNotSecret: true }, stranger);
    expect(r.status).toBe(403); expect(r.json.code).toBe("not_on_list");
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_vote_cast")).toBe(0);
  });

  test("the request must come from the page: without the page's header every changing address answers 403 and writes nothing", async () => {
    const w = await world(); const x = await motionId(w);
    expect((await w.h.call("POST", xurl(w, x, "/vote/open"), {}, w.jar, { "x-vl": "0" })).json.code).toBe("csrf");
    need(await openV(w, x), 201);
    expect((await w.h.call("POST", murl(w, x), { choice: "for", understandsNotSecret: true }, w.members.asha, { "x-vl": "0" })).json.code).toBe("csrf");
    expect((await w.h.call("POST", xurl(w, x, "/vote/close"), {}, w.jar, { "x-vl": "0" })).json.code).toBe("csrf");
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_vote_cast")).toBe(0);
  });

  test("the people kept out: a declared interest bars the vote, and a person with two homes must say which", async () => {
    const w = await world({ n: 3, twoHomes: true }); const x = await motionId(w);
    need(await w.h.call("POST", xurl(w, x, "/interests"), { voterId: w.v.chitra, note: "Owns the contractor" }, w.jar), 201);
    need(await openV(w, x), 201);
    expect((await cast(w, x, "chitra", "for")).json.code).toBe("interest");
    // one email address (asha) stands for two homes on the final list
    const view = need(await w.h.call("GET", murl(w, x), undefined, w.members.asha), 200);
    expect(view.homes.length).toBe(2);
    const which = await cast(w, x, "asha", "against"); expect(which.status).toBe(400); expect(which.json.code).toBe("which_one");
    need(await cast(w, x, "asha", "for", { rollId: view.homes[0].rollId }), 201);
    const other = view.homes[1];
    expect((await cast(w, x, "asha", "against", { rollId: 999999 })).json.code).toBe("bad_roll_id");
    need(await cast(w, x, "asha", "against", { rollId: other.rollId }), 201);
    expect((await cast(w, x, "asha", "against", { rollId: other.rollId })).json.code).toBe("already_voted");
  });

  test("Meetings is dark: without MEETINGS_ENABLED every vote address answers not found, signed in or not", async () => {
    const w = await world(); const x = await motionId(w);
    for (const key of ["MEETINGS_ENABLED"]) (w.h.env as any)[key] = "0";
    for (const [m, p, j] of [["POST", xurl(w, x, "/vote/open"), w.jar], ["POST", xurl(w, x, "/vote/close"), w.jar], ["GET", xurl(w, x, "/vote"), w.jar], ["GET", murl(w, x), w.members.asha], ["POST", murl(w, x), w.members.asha], ["GET", murl(w, x), {}]] as const) {
      const r = await w.h.call(m, p, m === "POST" ? { choice: "for", understandsNotSecret: true } : undefined, j as Jar);
      expect(r.status, `${m} ${p}`).toBe(404);
    }
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_votes")).toBe(0);
  });
});

describe("what the public sees, the signed log, and erasing the list", () => {
  test("the public page shows totals only, only after the vote closes, and never a name, an email address or a unit", async () => {
    const w = await world({ visibility: "all" }); const x = await motionId(w);
    need(await openV(w, x), 201);
    need(await cast(w, x, "asha", "for"), 201); need(await cast(w, x, "bharat", "for"), 201); need(await cast(w, x, "chitra", "against"), 201);
    const pub = () => w.h.call("GET", `/api/v/${w.slug}/meetings/${w.mid}`);
    const during = await pub(); expect(during.status).toBe(200);
    expect(during.json.decisions).toEqual([]); // the motion is still waiting: no count, no number of votes
    expect(during.text).not.toMatch(/"for"|"against"|abstain/i);
    need(await closeV(w, x), 200);
    const after = await pub();
    expect(after.json.decisions.length).toBe(1);
    expect(after.json.decisions[0].result).toMatchObject({ basis: "counted", for: 2, against: 1, abstain: 0, outcomeText: "Passed", weight: { for: 2000, against: 1000, abstain: 0 } });
    for (const s of ["asha", "Asha", "Bharat", "Chitra", "sample.example", "A-1", "B-2", "C-3", "voter_pid", "roll"]) expect(after.text, s).not.toContain(s);
    const staff = need(await w.h.call("GET", xurl(w, x, "/vote"), undefined, w.jar), 200).vote;
    expect(staff.votes.map((v: any) => [v.name, v.choice])).toEqual([["Asha Sample", "for"], ["Bharat Sample", "for"], ["Chitra Sample", "against"]]); // the Organizer sees who voted which way: it is not secret
    const co = need(await w.h.call("GET", xurl(w, x, "/vote"), undefined, w.coJar), 200).vote;
    expect(co.votes.map((v: any) => v.name)).toEqual(["Asha Sample", "Bharat Sample", "Chitra Sample"]); // co-organizers see all (30 Dec 2026)
  });

  test("every step is one signed entry, the chain verifies, and no entry holds an email address", async () => {
    const w = await world(); const x = await motionId(w);
    need(await openV(w, x), 201); need(await cast(w, x, "asha", "for"), 201); need(await cast(w, x, "bharat", "against"), 201); need(await closeV(w, x), 200);
    expect([audits(w.h, "vote.opened"), audits(w.h, "vote.cast"), audits(w.h, "vote.closed")]).toEqual([1, 2, 1]);
    expect((await verifyAudit(w.h.env, w.sid)).ok).toBe(true);
    const all = (w.h.raw.query("SELECT entry_json FROM audit_entries WHERE type LIKE 'vote.%'").all() as { entry_json: string }[]).map((r) => r.entry_json).join("\n");
    expect(all).not.toContain("sample.example"); expect(all).toContain('"secret":false');
    // a refused try writes no entry
    const before = count(w.h, "SELECT COUNT(*) AS n FROM audit_entries");
    await cast(w, x, "chitra", "for"); await closeV(w, x);
    expect(count(w.h, "SELECT COUNT(*) AS n FROM audit_entries")).toBe(before);
  });

  test("erasing the list removes the votes and the votes tables' rows, and the log still verifies", async () => {
    const w = await world({ env: { RETENTION_DAYS: "30" } }); const x = await motionId(w);
    need(await openV(w, x), 201); need(await cast(w, x, "asha", "for"), 201); need(await closeV(w, x), 200);
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_vote_cast")).toBe(1);
    w.h.clock.now = START + 40 * 86_400_000; w.jar.vl = (await w.h.staff("organizer@sample.example")).vl; // past the retention period the owner set
    need(await w.h.call("POST", `/api/lists/${w.sid}/erase`, { confirm: "ERASE" }, w.jar), 200);
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_vote_cast") + count(w.h, "SELECT COUNT(*) AS n FROM mtg_votes") + count(w.h, "SELECT COUNT(*) AS n FROM mtg_results")).toBe(0);
    // after erasure nothing about it answers
    const g = await w.h.call("GET", murl(w, x), undefined, w.members.asha); expect([401, 410, 404]).toContain(g.status);
    expect((await verifyAudit(w.h.env, w.sid)).ok).toBe(true);
  });

  test("before migration 0024 is applied (no vote tables) the list can still be erased and the older Meetings features work", async () => {
    const h = await makeHarness({ MEETINGS_ENABLED: "1", RETENTION_DAYS: "30" });
    h.raw.exec("DROP TABLE mtg_vote_cast; DROP TABLE mtg_votes;");
    const { jar, sid, slug } = await newList(h);
    await enrolVoter(h, slug, mail("asha"), { unit: "A-1" });
    need(await h.call("PUT", `/api/lists/${sid}/meetings/rules/annual`, { noticeDays: 21, quorumPercent: 50 }, jar), 200);
    expect((await h.call("GET", `/api/lists/${sid}/meetings`, undefined, jar)).status).toBe(200);
    const m = need(await h.call("POST", `/api/lists/${sid}/meetings`, { title: "Annual meeting", type: "annual", startsAt: "2026-12-05T18:00", place: "Club house", mode: "in_person" }, jar), 201).meeting;
    const it = need(await h.call("POST", `/api/lists/${sid}/meetings/${m.id}/agenda`, { title: "Approve the budget", kind: "decision", minutes: 20 }, jar), 201).agenda.at(-1).id;
    expect(it).toBeTruthy();
    expect((await h.call("POST", `/api/lists/${sid}/meetings/${m.id}/motions/none/vote/open`, {}, jar)).json.code).toBe("not_ready");
    need(await h.call("POST", `/api/lists/${sid}/erase`, { confirm: "ERASE" }, jar), 200);
    expect(count(h, "SELECT COUNT(*) AS n FROM mtg_meetings")).toBe(0);
  });
});

const RAW_AMENDMENT = "INSERT INTO mtg_motions (id, society_id, meeting_id, item_id, number, text, mover_voter_id, seconder_voter_id, majority, amends_motion_id, status, withdrawn_reason, created_by, created_at, secrecy_required) SELECT ?, society_id, meeting_id, item_id, 99, text, mover_voter_id, seconder_voter_id, majority, id, 'moved', '', created_by, created_at, ? FROM mtg_motions WHERE id = ?";
const RAW_VOTE = "INSERT INTO mtg_votes (motion_id, society_id, meeting_id, pub_id, weight_mode, state, quorum_eligible, quorum_required, quorum_present, opened_by, opened_at) SELECT id, society_id, meeting_id, (SELECT id FROM publications LIMIT 1), 'equal', 'open', 1, 1, 1, 'p', 1 FROM mtg_motions WHERE id = ?";
const entries = (h: Harness, type: string) => (h.raw.query("SELECT entry_json FROM audit_entries WHERE type = ? ORDER BY seq").all(type) as { entry_json: string }[]).map((r) => JSON.parse(r.entry_json));
const AM = { text: "That the budget is approved with the repair fund raised." };

describe("audit fixes: nothing readable shows choices while the vote is open (B1)", () => {
  test("the signed vote.cast entry holds a commitment only; staff, co-organizer, export and member views show no choice or weight while open", async () => {
    const w = await world({ weights: { "A-1": "2", "B-2": "1", "C-3": "1", "D-4": "1" } }); const x = await motionId(w);
    need(await openV(w, x), 201); need(await cast(w, x, "asha", "for"), 201); need(await cast(w, x, "bharat", "against"), 201);
    const casts = entries(w.h, "vote.cast");
    expect(casts.length).toBe(2);
    for (const e of casts) {
      const d = JSON.stringify(e);
      expect(d).not.toMatch(/choice|weight|"way"|"for"|"against"|"abstain"/i);
      expect(d).toMatch(/[0-9a-f]{64}/);
      for (const way of ["for", "against", "abstain"]) for (const wt of [1000, 2000, 4000]) for (const row of [1, 2, 3, 4]) expect(d).not.toContain(await commitmentOf(x, row, way, wt, "")); // not guessable without the nonce
    }
    const exp = await w.h.call("GET", `/api/lists/${w.sid}/audit/export.json`, undefined, w.jar);
    for (const view of [await w.h.call("GET", xurl(w, x, "/vote"), undefined, w.jar), await w.h.call("GET", xurl(w, x, "/vote"), undefined, w.coJar), exp, await w.h.call("GET", `/api/lists/${w.sid}/audit?limit=200`, undefined, w.coJar)]) {
      expect(view.status).toBe(200);
      const open = view.json?.vote;
      if (open) { expect(open.totals).toBeNull(); expect(open.votes).toEqual([]); expect(open.cast).toBe(2); }
      expect(view.text).not.toMatch(/"choice":|WeightMilli|"weightMilli":(1000|2000)/);
    }
    // the voter still sees their own vote, and nobody else's
    expect(need(await w.h.call("GET", murl(w, x), undefined, w.members.asha), 200).homes[0]).toMatchObject({ voted: true, choice: "for" });
    expect(need(await w.h.call("GET", murl(w, x), undefined, w.members.chitra), 200).homes[0]).toMatchObject({ voted: false, choice: null });
  });

  test("after the close, the closing entry lets anyone recompute every commitment and the totals from the signed trail", async () => {
    const w = await world({ weights: { "A-1": "2", "B-2": "1", "C-3": "1", "D-4": "1" } }); const x = await motionId(w);
    need(await openV(w, x), 201); need(await cast(w, x, "asha", "for"), 201); need(await cast(w, x, "bharat", "against"), 201); need(await cast(w, x, "chitra", "abstain"), 201);
    need(await closeV(w, x), 200);
    const closed = entries(w.h, "vote.closed")[0]; const cs = entries(w.h, "vote.cast").map((e) => e.payload.commitment as string);
    const votes = closed.payload.votes as Array<{ line: number; choice: string; weightMilli: number; nonce: string; commitment: string }>;
    expect(votes.length).toBe(3);
    for (const v of votes) { expect(await commitmentOf(x, v.line, v.choice, v.weightMilli, v.nonce)).toBe(v.commitment); expect(cs).toContain(v.commitment); }
    expect([...cs].sort()).toEqual(votes.map((v) => v.commitment).sort());
    const sum = (c: string) => votes.filter((v) => v.choice === c).reduce((a, v) => a + v.weightMilli, 0);
    expect([sum("for"), sum("against"), sum("abstain")]).toEqual([closed.payload.forWeightMilli, closed.payload.againstWeightMilli, closed.payload.abstainWeightMilli]);
    expect((await verifyAudit(w.h.env, w.sid)).ok).toBe(true);
  });
});

describe("audit fixes: amendments of a secret-ballot motion (B2)", () => {
  test("an amendment inherits the secret flag whatever the request says, and cannot be opened for an open vote", async () => {
    const w = await world(); const x = await motionId(w, 1, { secretBallot: true });
    const am = need(await move(w, 1, { amendsMotionId: x, ...AM, moverVoterId: w.v.chitra, seconderVoterId: w.v.dev, secretBallot: false }), 201).motion;
    expect(am.secretBallot).toBe(true);
    expect(count(w.h, "SELECT secrecy_required AS n FROM mtg_motions WHERE id = ?", am.id)).toBe(1);
    const r = await openV(w, am.id); expect(r.status).toBe(409); expect(r.json.code).toBe("secret_needed");
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_votes")).toBe(0);
    const y = await motionId(w, 2); const am2 = need(await move(w, 2, { amendsMotionId: y, ...AM, moverVoterId: w.v.chitra, seconderVoterId: w.v.dev }), 201).motion;
    expect(am2.secretBallot).toBe(false); // an amendment of an ordinary motion is not secret
  });
  test("the database refuses an amendment (or an amendment of an amendment) with another flag, and a changed flag", async () => {
    const w = await world(); const x = await motionId(w, 1, { secretBallot: true });
    expect(() => w.h.raw.query(RAW_AMENDMENT).run("mot_raw", 0, x)).toThrow(/keeps the secret-ballot flag/);
    w.h.raw.query(RAW_AMENDMENT).run("mot_raw", 1, x); // the same flag is allowed
    expect(() => w.h.raw.query(RAW_AMENDMENT.replace("99,", "100,")).run("mot_raw2", 0, "mot_raw")).toThrow(/keeps the secret-ballot flag/); // an amendment of an amendment
    expect(() => w.h.raw.query("UPDATE mtg_motions SET secrecy_required = 0 WHERE id = ?").run(x)).toThrow(/cannot be changed/);
  });
  test("the database refuses an open vote for a secret-ballot motion", async () => {
    const w = await world(); const x = await motionId(w, 1, { secretBallot: true });
    expect(() => w.h.raw.query(RAW_VOTE).run(x)).toThrow(/secret-ballot motion cannot have an open vote/);
  });
});

describe("audit fixes: amendments and an open vote (B3)", () => {
  test("no new amendment while the vote of the motion is open, in the code and in the database", async () => {
    const w = await world(); const x = await motionId(w);
    need(await openV(w, x), 201);
    const before = count(w.h, "SELECT COUNT(*) AS n FROM mtg_motions");
    const r = await move(w, 1, { amendsMotionId: x, ...AM, moverVoterId: w.v.chitra, seconderVoterId: w.v.dev });
    expect(r.status).toBe(409); expect(r.json.code).toBe("vote_open");
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_motions")).toBe(before);
    expect(() => w.h.raw.query(RAW_AMENDMENT).run("mot_raw", 0, x)).toThrow(/no new amendment/);
  });
  test("closing refuses to decide the motion while an amendment is pending (code, guarded batch, database); the vote stays open and withdrawing ends it", async () => {
    const w = await world(); const x = await motionId(w);
    need(await openV(w, x), 201); need(await cast(w, x, "asha", "for"), 201);
    w.h.raw.exec("DROP TRIGGER trg_mtg_motions_no_amend_while_voting"); // an amendment that slipped in at the same moment as the vote opened
    w.h.raw.query(RAW_AMENDMENT).run("mot_raw", 0, x);
    const r = await closeV(w, x); expect(r.status).toBe(409); expect(r.json.code).toBe("amendments_first"); expect(r.text).toMatch(/Decide the amendments first/);
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_results")).toBe(0);
    expect((w.h.raw.query("SELECT status FROM mtg_motions WHERE id = ?").get(x) as any).status).toBe("moved");
    expect((w.h.raw.query("SELECT state FROM mtg_votes WHERE motion_id = ?").get(x) as any).state).toBe("open");
    expect(() => w.h.raw.query("UPDATE mtg_votes SET state = 'closed', closed_by = 'p', closed_at = 1 WHERE motion_id = ?").run(x)).toThrow(/amendments are decided before the motion/);
    need(await w.h.call("POST", xurl(w, x, "/withdraw"), { reason: "Taken back for now" }, w.jar), 200);
    expect((w.h.raw.query("SELECT state FROM mtg_votes WHERE motion_id = ?").get(x) as any).state).toBe("void");
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_results")).toBe(0);
  });
  test("a vote is not opened in the database while an amendment is pending", async () => {
    const w = await world(); const x = await motionId(w);
    need(await move(w, 1, { amendsMotionId: x, ...AM, moverVoterId: w.v.chitra, seconderVoterId: w.v.dev }), 201);
    expect(() => w.h.raw.query(RAW_VOTE).run(x)).toThrow(/amendments are decided before the motion/);
  });
});

describe("the words and the files", () => {
  test("every new message follows the owner's wording rules", () => {
    for (const m of MEETING_MESSAGES) {
      expect(m, m).not.toMatch(/\b(my|mine|your|yours)\b/i); expect(m, m).not.toMatch(/\bhosts?\b/i); expect(m.length, m).toBeLessThan(260); expect(m.endsWith("."), m).toBe(true);
    }
  });
  test("the migration is additive only and every new object carries the mtg_ prefix", () => {
    const sql = readFileSync("migrations/0024_meeting_votes.sql", "utf8").replace(/--.*$/gm, "");
    expect(sql).not.toMatch(/\b(DROP|DELETE\s+FROM|RENAME)\b/i);
    expect(sql).not.toMatch(/\bCREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX|TRIGGER)(?:\s+IF\s+NOT\s+EXISTS)?\s+(?!mtg_|idx_mtg_|trg_mtg_|uq_mtg_)\w+/i);
    expect(sql).not.toMatch(/REFERENCES\s+(voters|att_sessions|att_marks)\b/i);
  });
});
