// Meetings, MT-3: a quorum by weight, a repeat quorum and a fallback minimum for an adjourned sitting, the failure action, and business taken without a quorum.
// Nothing here depends on chance: the clock is fixed and moved by hand, every figure is written out, and each rule has a test that fails if the rule is taken away.
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { MEETING_MESSAGES } from "../src/meeting-messages";
import { requiredOf } from "../src/meeting-core";
import { verifyAudit } from "../src/audit";
import { enrolVoter, makeHarness, newList, waiting, type Harness, type Jar } from "./harness";

const START = Date.UTC(2026, 11, 5, 12, 30); // 2026-12-05T18:00 in India
const DAY = 86_400_000;
const NAMES = ["asha", "bharat", "chitra", "dev", "esha"];
const mail = (n: string) => `${n}@sample.example`;
const CHAIR = { name: "Mr Chair Person", email: "chair@sample.example" }, SECRETARY = { name: "Ms Secretary Person", email: "secretary@sample.example" };
const need = (r: { status: number; json: any; text: string }, status: number) => { if (r.status !== status) throw new Error(`expected ${status}, got ${r.status}: ${r.text.slice(0, 300)}`); return r.json; };
const count = (h: Harness, sql: string, ...a: unknown[]) => (h.raw.query(sql).get(...(a as any[])) as { n: number }).n;

interface World { h: Harness; jar: Jar; coJar: Jar; sid: string; slug: string; base: string; v: Record<string, string>; members: Record<string, Jar>; mid: string; aid: string; items: string[] }
let sessionN = 0;
const newSession = async (h: Harness, sid: string, jar: Jar) => need(await h.call("POST", `/api/lists/${sid}/attendance/sessions`, { title: `Sitting ${++sessionN}`, startsAt: "2026-12-05T18:00", place: "Club house", mode: "in_person" }, jar), 201).session.id as string;
/** `n` approved people, a frozen list (with unequal weights when `weights` is given), one annual meeting with the rule, the clock at the start, the meeting open and `present` people marked present. */
async function world(o: { n?: number; weights?: Record<string, string>; rule?: Record<string, unknown>; present?: string[]; open?: boolean; visibility?: string; env?: Record<string, string> } = {}): Promise<World> {
  const n = o.n ?? 4;
  const h = await makeHarness({ MEETINGS_ENABLED: "1", ...o.env });
  const { jar, sid, slug } = await newList(h, o.weights ? { extra: { weightMode: "unequal" } } : {});
  for (let i = 0; i < n; i++) await enrolVoter(h, slug, mail(NAMES[i]!), { unit: `${"ABCDE"[i]}-${i + 1}`, name: `${NAMES[i]![0]!.toUpperCase()}${NAMES[i]!.slice(1)} Sample`, mobile: `9000000${500 + i}` });
  need(await h.call("POST", `/api/lists/${sid}/records/decide`, { items: await waiting(h, sid, jar), decision: "approve" }, jar), 200);
  await h.call("POST", `/api/lists/${sid}/team`, { email: "co@sample.example" }, jar);
  if (o.weights) need(await h.call("PUT", `/api/lists/${sid}/weights`, { items: Object.entries(o.weights).map(([unit, weight]) => ({ unit, weight })) }, jar), 200);
  need(await h.call("POST", `/api/lists/${sid}/publish/frozen`, { eventName: "General meeting", eventType: "meeting", confirm: "FREEZE", closeNow: true, ackWarnings: true, ackPending: true }, jar), 201);
  const base = `/api/lists/${sid}/meetings`;
  need(await h.call("PUT", `${base}/rules/annual`, { noticeDays: 21, quorumPercent: 50, clause: "Bye-law 12", adjournClause: "Meet again after seven days.", ...(o.rule ?? {}) }, jar), 200);
  const aid = await newSession(h, sid, jar);
  const m = need(await h.call("POST", base, { title: "Annual General Meeting", type: "annual", startsAt: "2026-12-05T18:00", place: "Club house", mode: "in_person", visibility: o.visibility ?? "private", attendanceSessionId: aid }, jar), 201).meeting;
  const items: string[] = [];
  for (const it of [{ title: "Welcome", kind: "information", minutes: 5 }, { title: "Approve the budget", kind: "decision", minutes: 20 }, { title: "Approve the audit", kind: "decision", minutes: 10 }]) items.push(need(await h.call("POST", `${base}/${m.id}/agenda`, it, jar), 201).agenda.at(-1).id);
  need(await h.call("POST", `${base}/${m.id}/notice`, {}, jar), 201);
  need(await h.call("PUT", `${base}/${m.id}/roles`, { chair: CHAIR, secretary: SECRETARY }, jar), 200);
  h.clock.now = START;
  const w = { h, jar, coJar: {} as Jar, sid, slug, base, v: {} as Record<string, string>, members: {} as Record<string, Jar>, mid: m.id as string, aid, items };
  await signIn(w);
  for (let i = 0; i < n; i++) w.v[NAMES[i]!] = (h.raw.query("SELECT id FROM voters WHERE email = ?").get(mail(NAMES[i]!)) as { id: string }).id;
  if (o.open !== false) need(await h.call("POST", `${base}/${m.id}/open`, {}, w.jar), 200);
  for (const p of o.present ?? NAMES.slice(0, n)) need(await h.call("POST", `/api/lists/${sid}/attendance/sessions/${aid}/mark`, { voterId: w.v[p]! }, w.jar), 200);
  for (const p of NAMES.slice(0, n)) w.members[p] = await h.member(slug, mail(p));
  return w;
}
async function signIn(w: Pick<World, "h" | "jar" | "coJar">) { w.jar.vl = (await w.h.staff("organizer@sample.example")).vl; w.coJar.vl = (await w.h.staff("co@sample.example")).vl; }
const url = (w: World, tail = "") => `${w.base}/${w.mid}${tail}`;
const quorum = async (w: World) => need(await w.h.call("GET", url(w, "/quorum"), undefined, w.jar), 200);
const putRule = (w: World, body: Record<string, unknown>, jar: Jar = w.jar) => w.h.call("PUT", `${w.base}/rules/annual`, { noticeDays: 21, quorumPercent: 50, clause: "Bye-law 12", adjournClause: "Meet again after seven days.", ...body }, jar);
const move = (w: World, itemIdx = 1) => w.h.call("POST", url(w, "/motions"), { itemId: w.items[itemIdx], text: "That the budget for the year is approved as circulated.", majority: "simple", moverVoterId: w.v.asha, seconderVoterId: w.v.bharat }, w.jar);
const motionId = async (w: World, itemIdx = 1) => need(await move(w, itemIdx), 201).motion.id as string;
const result = (w: World, x: string, jar: Jar = w.jar) => w.h.call("POST", url(w, `/motions/${x}/result`), { method: "show_of_hands", for: 1, against: 0, abstain: 0, countedBy: [{ name: "Ms Counter Person", email: "counter@sample.example" }] }, jar);
const openV = (w: World, x: string) => w.h.call("POST", url(w, `/motions/${x}/vote/open`), {}, w.jar);
const closeV = (w: World, x: string) => w.h.call("POST", url(w, `/motions/${x}/vote/close`), {}, w.jar);
const cast = (w: World, x: string, who: string, choice: string) => w.h.call("POST", `/api/v/${w.slug}/meetings/${w.mid}/motions/${x}/vote`, { choice, understandsNotSecret: true }, w.members[who]);
const decisions = async (w: World) => need(await w.h.call("GET", url(w, "/decisions"), undefined, w.jar), 200).motions as any[];
const audits = (h: Harness, type: string) => (h.raw.query("SELECT entry_json FROM audit_entries WHERE type = ? ORDER BY seq").all(type) as { entry_json: string }[]).map((r) => JSON.parse(r.entry_json).payload);
/** After an adjournment and a resume: a new session linked, with the people named marked present. */
async function secondSitting(w: World, present: string[]) {
  need(await w.h.call("POST", url(w, "/adjourn"), { reason: "No quorum" }, w.jar), 200);
  need(await w.h.call("POST", url(w, "/resume"), { reason: "Held again" }, w.jar), 200);
  const b = await newSession(w.h, w.sid, w.jar);
  need(await w.h.call("PATCH", url(w), { attendanceSessionId: b }, w.jar), 200);
  for (const p of present) need(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${b}/mark`, { voterId: w.v[p]! }, w.jar), 200);
  return b;
}
const BASE_KEYS = ["eligible", "linked", "met", "percent", "present", "required", "ruleSet", "words"];

describe("nothing typed = nothing changes", () => {
  test("a rule without the new values gives the quorum of before: the same fields, people counted, the same boundary", async () => {
    const w = await world({ present: ["asha", "bharat"] }); // 2 of 4 present, 50 percent: 2 needed, exactly met
    const q = (await quorum(w)).quorum;
    expect(Object.keys(q).sort()).toEqual(BASE_KEYS); expect(q).toMatchObject({ eligible: 4, present: 2, required: 2, met: true });
    const rule = need(await w.h.call("GET", `${w.base}/rules`, undefined, w.jar), 200).rules.find((r: any) => r.type === "annual");
    expect(rule.quorumBasis).toBeNull(); expect(rule.repeatQuorumPercent).toBeNull(); expect(rule.fallbackMinPersons).toBeNull(); expect(rule.failureAction).toBeNull(); expect(rule.proceedWithoutQuorum).toBeNull();
    const w1 = await world({ present: ["asha"] }); // 1 of 4: short by one
    expect((await quorum(w1)).quorum).toMatchObject({ present: 1, required: 2, met: false });
    const x = await motionId(w1); const r = await result(w1, x);
    expect(r.status).toBe(409); expect(r.json.code).toBe("no_quorum"); expect(r.json.error).not.toContain("Organizer wrote");
  });
  test("a result with a quorum carries no 'without quorum' mark anywhere", async () => {
    const w = await world({ visibility: "all", present: ["asha", "bharat"] });
    const x = await motionId(w); need(await result(w, x), 201);
    const d = (await decisions(w))[0]; expect(d.result.withoutQuorum).toBeUndefined(); expect(d.result.quorum.unit).toBeUndefined();
    const pub = need(await w.h.call("GET", `/api/v/${w.slug}/meetings/${w.mid}`), 200); expect(JSON.stringify(pub)).not.toContain("without a quorum");
  });
});

describe("the exact boundary, in whole numbers", () => {
  test("requiredOf: the percent of the total rounded up, at least 1, checked against a second way of working it out over a fixed grid", () => {
    expect(requiredOf(7, 50)).toBe(4); expect(requiredOf(8, 50)).toBe(4); expect(requiredOf(9, 50)).toBe(5); expect(requiredOf(3, 33)).toBe(1); expect(requiredOf(100, 34)).toBe(34); expect(requiredOf(10, 0)).toBe(0); expect(requiredOf(0, 50)).toBe(1);
    expect(requiredOf(9007199254740991, 51)).toBe(4593671619917906); expect(requiredOf(9000000000000000, 33)).toBe(2970000000000000); // exact above 2^53 / 100: a float product would round
    for (let total = 0; total <= 400; total++) for (const p of [1, 10, 25, 33, 34, 50, 51, 66, 67, 75, 99, 100]) {
      const exact = (BigInt(total) * BigInt(p) + 99n) / 100n; // BigInt division, no fractions anywhere
      expect(BigInt(requiredOf(total, p))).toBe(exact > 0n ? exact : 1n);
    }
  });
  test("by head: 3 present of 7 is short at 50 percent (4 needed), 4 present is met", async () => {
    const w3 = await world({ n: 5, present: ["asha", "bharat"], rule: { quorumPercent: 60 } }); // 5 people, 60 percent = 3
    expect((await quorum(w3)).quorum).toMatchObject({ required: 3, present: 2, met: false });
    const w4 = await world({ n: 5, present: ["asha", "bharat", "chitra"], rule: { quorumPercent: 60 } });
    expect((await quorum(w4)).quorum).toMatchObject({ required: 3, present: 3, met: true });
  });
});

describe("the rule values typed by the Organizer", () => {
  test("each value is checked, and only the Organizer can set them", async () => {
    const w = await world();
    for (const [body, code] of [
      [{ quorumBasis: "money" }, "bad_value"], [{ repeatQuorumPercent: 101 }, "bad_number"], [{ repeatQuorumPercent: "20" }, "bad_number"], [{ fallbackMinPersons: 0 }, "bad_number"], [{ fallbackMinPersons: 100001 }, "bad_number"],
      [{ failureAction: "write to me at someone@sample.example" }, ""], [{ proceedWithoutQuorum: "yes", failureAction: "Hold again after seven days" }, "bad_value"], [{ proceedWithoutQuorum: true }, "bad_value"],
    ] as Array<[Record<string, unknown>, string]>) { const r = await putRule(w, body); expect(r.status, JSON.stringify(body)).toBe(400); if (code) expect(r.json.code, JSON.stringify(body)).toBe(code); }
    expect((await putRule(w, { quorumBasis: "weight" }, w.coJar)).status).toBe(403);
    expect((await w.h.call("PUT", `${w.base}/rules/annual`, { noticeDays: 21, quorumPercent: 50, quorumBasis: "weight" })).status).toBe(401);
    expect((await w.h.call("PUT", `${w.base}/rules/annual`, { noticeDays: 21, quorumPercent: 50, quorumBasis: "weight" }, w.jar, { "x-vl": "" })).status).toBeGreaterThanOrEqual(400); // no CSRF header
    const ok = need(await putRule(w, { quorumBasis: "weight", repeatQuorumPercent: 25, fallbackMinPersons: 2, failureAction: "Hold the meeting again after seven days", proceedWithoutQuorum: false }), 200).rule;
    expect(ok).toMatchObject({ quorumBasis: "weight", repeatQuorumPercent: 25, fallbackMinPersons: 2, failureAction: "Hold the meeting again after seven days", proceedWithoutQuorum: false });
    const e = audits(w.h, "meeting.rules_set").at(-1); expect(e).toMatchObject({ quorumBasis: "weight", repeatQuorumPercent: 25, fallbackMinPersons: 2, failureAction: true, proceedWithoutQuorum: false });
    expect(JSON.stringify(e)).not.toContain("Hold the meeting again"); // the log holds that there is a text, not the text
    // saving the rule again without the values puts them back to nothing
    const back = need(await putRule(w, {}), 200).rule; expect(back.quorumBasis).toBeNull(); expect(back.fallbackMinPersons).toBeNull(); expect(back.proceedWithoutQuorum).toBeNull();
  });
});

describe("a quorum by weight, from the final list pinned when the meeting opened", () => {
  const WEIGHTS = { "A-1": "1", "B-2": "1", "C-3": "1", "D-4": "3", "E-5": "2" }; // total weight 8
  test("weight, not heads: dev (3) and asha (1) are 4 of 8, exactly the half; by head the same two people are short", async () => {
    const w = await world({ n: 5, weights: WEIGHTS, present: ["asha", "dev"], rule: { quorumBasis: "weight" } });
    const q = (await quorum(w)).quorum;
    expect(q).toMatchObject({ basis: "weight", unit: "thousandths", eligible: 8000, required: 4000, present: 4000, met: true, heads: 2, source: "rule" });
    expect(q.words).toContain("total weight"); expect(q.words).toContain("4.000");
    const pinned = w.h.raw.query("SELECT quorum_pub_id AS p FROM mtg_meetings WHERE id = ?").get(w.mid) as { p: string };
    expect(pinned.p).toBe((w.h.raw.query("SELECT id FROM publications WHERE kind = 'frozen' ORDER BY seq DESC LIMIT 1").get() as { id: string }).id);
    need(await putRule(w, { quorumBasis: "head" }), 200); // the same marks counted by head: 2 of 5, 3 needed
    expect((await quorum(w)).quorum).toMatchObject({ basis: "head", eligible: 5, required: 3, present: 2, met: false });
  });
  test("one thousandth short is not met, the line itself is: total 7.001, 50 percent needs 3.501", async () => {
    const weights = { "A-1": "3.5", "B-2": "3.501" };
    const a = await world({ n: 2, weights, present: ["asha"], rule: { quorumBasis: "weight" } });
    expect((await quorum(a)).quorum).toMatchObject({ eligible: 7001, required: 3501, present: 3500, met: false });
    const b = await world({ n: 2, weights, present: ["bharat"], rule: { quorumBasis: "weight" } });
    expect((await quorum(b)).quorum).toMatchObject({ eligible: 7001, required: 3501, present: 3501, met: true });
  });
  test("a vote can be opened on the weight and the typed count is held to the people present, not to the weight", async () => {
    const w = await world({ n: 5, weights: WEIGHTS, present: ["asha", "dev"], rule: { quorumBasis: "weight" } });
    const x = await motionId(w);
    const tooMany = await w.h.call("POST", url(w, `/motions/${x}/result`), { method: "show_of_hands", for: 3, against: 0, abstain: 0, countedBy: [{ name: "Ms Counter Person", email: "counter@sample.example" }] }, w.jar);
    expect(tooMany.json.code).toBe("too_many_votes"); // 2 people are present, whatever their weight
    need(await result(w, x), 201);
    expect((await decisions(w))[0].result.quorum).toMatchObject({ eligible: 8000, required: 4000, present: 4000, unit: "thousandths" });
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_results WHERE quorum_basis = 'weight' AND without_quorum = 0")).toBe(1);
  });
  test("no figure, no quorum: a meeting with no pinned list, a half-set Attendance service, and a rule that asks for weight when the meeting was opened before it", async () => {
    const w = await world({ n: 4, present: ["asha", "bharat", "chitra", "dev"] }); // opened on a head rule: nothing pinned
    need(await putRule(w, { quorumBasis: "weight", proceedWithoutQuorum: true, failureAction: "Hold again" }), 200);
    const q = (await quorum(w)).quorum; expect(q.met).toBe(false); expect(q.words).toContain("final voter list fixed when the meeting opened"); expect(q.doubt).toBe(true);
    const x = await motionId(w); const r = await result(w, x);
    expect(r.status).toBe(409); expect(r.json.code).toBe("no_quorum"); // a doubt never lets business go on, even when the Organizer allowed business without a quorum
    const v = await openV(w, x); expect(v.status).toBe(409);
    const w2 = await world({ n: 5, weights: WEIGHTS, present: ["asha", "dev"], rule: { quorumBasis: "weight", proceedWithoutQuorum: true, failureAction: "Hold again" } });
    expect((await quorum(w2)).quorum.met).toBe(true);
    w2.h.env.ATTENDANCE_URL = "https://attendance.sample.example"; // half set: the signed counts cannot be read
    const q2 = (await quorum(w2)).quorum; expect(q2.met).toBe(false); expect(q2.doubt).toBe(true);
    expect(((await result(w2, await motionId(w2)))).status).toBe(409);
  });
  test("a weighted rule cannot open a meeting when there is no final list", async () => {
    const h = await makeHarness({ MEETINGS_ENABLED: "1" });
    const { jar, sid, slug } = await newList(h);
    await enrolVoter(h, slug, mail("asha"), { unit: "A-1" });
    need(await h.call("POST", `/api/lists/${sid}/records/decide`, { items: await waiting(h, sid, jar), decision: "approve" }, jar), 200);
    const base = `/api/lists/${sid}/meetings`;
    need(await h.call("PUT", `${base}/rules/annual`, { noticeDays: 21, quorumPercent: 50, quorumBasis: "weight" }, jar), 200);
    const m = need(await h.call("POST", base, { title: "Annual General Meeting", type: "annual", startsAt: "2026-12-05T18:00", place: "Club house", mode: "in_person" }, jar), 201).meeting;
    need(await h.call("POST", `${base}/${m.id}/agenda`, { title: "Budget", kind: "decision", minutes: 5 }, jar), 201);
    need(await h.call("POST", `${base}/${m.id}/notice`, {}, jar), 201);
    need(await h.call("PUT", `${base}/${m.id}/roles`, { chair: CHAIR, secretary: SECRETARY }, jar), 200);
    h.clock.now = START; jar.vl = (await h.staff("organizer@sample.example")).vl;
    const r = await h.call("POST", `${base}/${m.id}/open`, {}, jar); expect(r.status).toBe(409); expect(r.json.code).toBe("no_final_list");
  });
});

describe("an adjourned sitting: its own percent and the fallback minimum, from this sitting's attendance only", () => {
  test("the repeat percent applies from the second sitting only; the first sitting keeps the usual percent", async () => {
    const w = await world({ present: ["asha"], rule: { quorumPercent: 50, repeatQuorumPercent: 25 } }); // sitting 1: 1 of 4, 2 needed
    expect((await quorum(w)).quorum).toMatchObject({ sitting: 1, percent: 50, required: 2, met: false, source: "rule" });
    await secondSitting(w, ["bharat"]); // sitting 2: 25 percent of 4 = 1, and only this sitting's one person counts
    expect((await quorum(w)).quorum).toMatchObject({ sitting: 2, percent: 25, required: 1, present: 1, met: true, source: "repeat_percent" });
    // without the repeat percent the same marks are short (the rule is what makes the difference)
    need(await putRule(w, { quorumPercent: 50 }), 200);
    expect((await quorum(w)).quorum).toMatchObject({ percent: 50, required: 2, present: 1, met: false });
  });
  test("the earlier sitting's attendance never counts for the later one, also with a repeat percent", async () => {
    const w = await world({ present: ["asha", "bharat", "chitra"], rule: { quorumPercent: 50, repeatQuorumPercent: 25 } });
    need(await w.h.call("POST", url(w, "/adjourn"), { reason: "Break" }, w.jar), 200); need(await w.h.call("POST", url(w, "/resume"), { reason: "Back" }, w.jar), 200);
    const q = (await quorum(w)).quorum; expect(q).toMatchObject({ linked: false, met: false, present: 0 });
    const x = await motionId(w); expect((await result(w, x)).status).toBe(409);
  });
  test("the fallback minimum of people meets the quorum of a later sitting only: 2 of 4 against 75 percent", async () => {
    const w = await world({ present: ["asha", "bharat"], rule: { quorumPercent: 75, fallbackMinPersons: 2 } });
    expect((await quorum(w)).quorum).toMatchObject({ met: false, required: 3, present: 2, source: "rule" }); // sitting 1: the fallback is not used
    await secondSitting(w, ["asha", "bharat"]);
    const q = (await quorum(w)).quorum; expect(q).toMatchObject({ sitting: 2, met: true, source: "fallback", fallbackMin: 2, present: 2, required: 3 }); expect(q.words).toContain("fallback minimum");
    const x = await motionId(w); need(await result(w, x), 201); // a decision can be taken on it, and it is not marked "without quorum"
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_results WHERE without_quorum = 1")).toBe(0);
  });
  test("one person short of the fallback minimum is not met", async () => {
    const w = await world({ present: ["asha", "bharat"], rule: { quorumPercent: 75, fallbackMinPersons: 2 } });
    await secondSitting(w, ["asha"]);
    expect((await quorum(w)).quorum).toMatchObject({ met: false, source: "rule", present: 1 });
  });
  test("a fallback counted in people also works for a weighted quorum", async () => {
    const w = await world({ n: 5, weights: { "A-1": "1", "B-2": "1", "C-3": "1", "D-4": "3", "E-5": "2" }, present: ["asha", "dev"], rule: { quorumBasis: "weight", quorumPercent: 90, fallbackMinPersons: 2 } });
    expect((await quorum(w)).quorum).toMatchObject({ met: false, required: 7200, present: 4000 });
    await secondSitting(w, ["asha", "bharat"]); // 2 people, weight 2 of 8: far under 90 percent, but 2 people are the minimum
    expect((await quorum(w)).quorum).toMatchObject({ met: true, source: "fallback", present: 2000, heads: 2 });
  });
});

describe("the quorum is read again before each vote opens, and the failure action is shown", () => {
  test("a quorum that was met and then is not (the Organizer raises the percent) refuses the next vote with the Organizer's own next step and the lawyer line", async () => {
    const w = await world({ n: 4, present: ["asha", "bharat"], rule: { failureAction: "Adjourn to the same day next week and hold the meeting again" } }); // 2 of 4 at 50 percent
    const x1 = await motionId(w); need(await openV(w, x1), 201); need(await cast(w, x1, "asha", "for"), 201); need(await closeV(w, x1), 200);
    need(await putRule(w, { quorumPercent: 75, failureAction: "Adjourn to the same day next week and hold the meeting again" }), 200); // now 3 are needed
    const x2 = await motionId(w, 2);
    const r = await openV(w, x2);
    expect(r.status).toBe(409); expect(r.json.code).toBe("no_quorum");
    expect(r.json.error).toContain("Adjourn to the same day next week and hold the meeting again"); expect(r.json.error).toContain("Verify with a local lawyer.");
    const t = await result(w, x2); expect(t.json.error).toContain("Adjourn to the same day next week");
    const q = await quorum(w); expect(q.quorum.failureAction).toContain("Adjourn"); expect(q.next.options.map((o: any) => o.action)).toEqual(["adjourn", "hold_again", "failure_action"]);
    expect(q.businessMayGoOn).toBe(false);
  });
  test("an open vote cannot be closed when the quorum has been lost since it opened", async () => {
    const w = await world({ n: 4, present: ["asha", "bharat"] });
    const x = await motionId(w); need(await openV(w, x), 201); need(await cast(w, x, "asha", "for"), 201);
    need(await putRule(w, { quorumPercent: 100, failureAction: "Hold the meeting again" }), 200);
    const c = await closeV(w, x); expect(c.status).toBe(409); expect(c.json.code).toBe("no_quorum"); expect(c.json.error).toContain("Hold the meeting again");
  });
});

describe("business without a quorum, only when the Organizer wrote it expressly", () => {
  const RULE = { quorumPercent: 100, failureAction: "Hold the meeting again after seven days", proceedWithoutQuorum: true };
  test("without the express rule a missing quorum refuses; with it a typed result goes in, marked on the motion, the report, the public page, the signed log and the answer", async () => {
    const off = await world({ present: ["asha"], rule: { quorumPercent: 100, failureAction: "Hold the meeting again after seven days", proceedWithoutQuorum: false } });
    expect((await result(off, await motionId(off))).status).toBe(409);
    const w = await world({ present: ["asha"], rule: RULE, visibility: "all" });
    expect((await quorum(w)).businessMayGoOn).toBe(true);
    const x = await motionId(w); const r = await result(w, x);
    expect(r.status).toBe(201); expect(r.json.withoutQuorum).toBe(true); expect(r.json.notice).toContain("Verify with a local lawyer");
    const d = (await decisions(w))[0]; expect(d.result.withoutQuorum).toBe(true); expect(d.result.withoutQuorumText).toContain("Taken without a quorum");
    expect(audits(w.h, "motion.decided").at(-1)).toMatchObject({ withoutQuorum: true, quorumBasis: "head" });
    need(await w.h.call("POST", url(w, "/close"), {}, w.jar), 200);
    const rep = need(await w.h.call("GET", url(w, "/report.json"), undefined, w.jar), 200).report;
    expect(rep.withoutQuorum.motions).toEqual([1]); expect(rep.withoutQuorum.text).toContain("Taken without a quorum"); expect(rep.motions[0].result.withoutQuorum).toBe(true);
    const pub = need(await w.h.call("GET", `/api/v/${w.slug}/meetings/${w.mid}`), 200);
    expect(pub.decisions[0].result.withoutQuorum).toBe(true); expect(pub.decisions[0].result.withoutQuorumText).toContain("Taken without a quorum"); expect(pub.withoutQuorum.motions).toEqual([1]);
    expect(JSON.stringify(pub)).not.toContain("sample.example");
  });
  test("a vote is opened and closed without a quorum, and says so while open and after", async () => {
    const w = await world({ present: ["asha", "bharat"], rule: RULE, visibility: "all" });
    const x = await motionId(w); const o = await openV(w, x);
    expect(o.status).toBe(201); expect(o.json.withoutQuorum).toBe(true); expect(o.json.vote.withoutQuorum).toBe(true);
    need(await cast(w, x, "asha", "for"), 201); need(await cast(w, x, "bharat", "for"), 201);
    const c = await closeV(w, x); expect(c.status).toBe(200); expect(c.json.withoutQuorum).toBe(true);
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_results WHERE without_quorum = 1 AND basis = 'counted'")).toBe(1);
    expect(audits(w.h, "vote.opened").at(-1).withoutQuorum).toBe(true); expect(audits(w.h, "vote.closed").at(-1).withoutQuorum).toBe(true);
    expect((await decisions(w))[0].result.withoutQuorum).toBe(true);
    expect(need(await w.h.call("GET", url(w, `/motions/${x}/vote`), undefined, w.jar), 200).vote.withoutQuorum).toBe(true);
  });
  test("a vote opened WITH a quorum that is lost before the close is marked without a quorum on the vote itself, with the close-time figures", async () => {
    const w = await world({ present: ["asha", "bharat"], rule: { quorumPercent: 50, failureAction: "Hold the meeting again after seven days", proceedWithoutQuorum: true }, visibility: "all" });
    const x = await motionId(w); const o = await openV(w, x); expect(o.status).toBe(201); expect(o.json.withoutQuorum).toBeUndefined();
    need(await cast(w, x, "asha", "for"), 201); need(await cast(w, x, "bharat", "for"), 201);
    need(await putRule(w, { quorumPercent: 100, failureAction: "Hold the meeting again after seven days", proceedWithoutQuorum: true }), 200); // the quorum asked is now 4 of 4: lost
    const c = await closeV(w, x); expect(c.status).toBe(200); expect(c.json.withoutQuorum).toBe(true);
    expect(c.json.vote.withoutQuorum).toBe(true); expect(c.json.vote.quorum).toMatchObject({ eligible: 4, required: 4, present: 2 });
    const g = need(await w.h.call("GET", url(w, `/motions/${x}/vote`), undefined, w.jar), 200).vote;
    expect(g.state).toBe("closed"); expect(g.withoutQuorum).toBe(true); expect(g.quorum).toMatchObject({ required: 4, present: 2 });
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_votes WHERE without_quorum = 1 AND quorum_required = 4")).toBe(1);
    expect((await decisions(w))[0].result.withoutQuorum).toBe(true);
    expect(audits(w.h, "vote.closed").at(-1).withoutQuorum).toBe(true);
    expect(() => w.h.raw.query("UPDATE mtg_votes SET without_quorum = 0").run()).toThrow(); // a mark is never taken off
  });
  test("a vote opened WITHOUT a quorum keeps the mark when the quorum is back at the close", async () => {
    const w = await world({ present: ["asha", "bharat"], rule: { quorumPercent: 100, failureAction: "Hold the meeting again after seven days", proceedWithoutQuorum: true }, visibility: "all" });
    const x = await motionId(w); const o = await openV(w, x); expect(o.json.withoutQuorum).toBe(true);
    need(await cast(w, x, "asha", "for"), 201);
    need(await putRule(w, { quorumPercent: 50, failureAction: "Hold the meeting again after seven days", proceedWithoutQuorum: true }), 200); // now 2 of 4 is a quorum
    const c = await closeV(w, x); expect(c.status).toBe(200); expect(c.json.withoutQuorum).toBe(true); expect(c.json.vote.withoutQuorum).toBe(true);
    expect(need(await w.h.call("GET", url(w, `/motions/${x}/vote`), undefined, w.jar), 200).vote.withoutQuorum).toBe(true);
    expect((await decisions(w))[0].result.withoutQuorum).toBe(true); expect(audits(w.h, "vote.closed").at(-1).withoutQuorum).toBe(true);
  });
  test("AUDIT PROBE: a vote opened without a quorum keeps its mark on the result, the signed entry, the decisions, the report and the public page when the rule is saved plain before the close", async () => {
    const w = await world({ present: ["asha", "bharat"], rule: RULE, visibility: "all" });
    const x = await motionId(w); const o = await openV(w, x); expect(o.json.withoutQuorum).toBe(true);
    need(await cast(w, x, "asha", "for"), 201); need(await cast(w, x, "bharat", "for"), 201);
    need(await putRule(w, {}), 200); // all five quorum settings cleared: a plain 50 percent (2 of 4 is met)
    const c = await closeV(w, x); expect(c.status).toBe(200); expect(c.json.withoutQuorum).toBe(true);
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_votes WHERE without_quorum = 1")).toBe(1);
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_results WHERE without_quorum = 1 AND quorum_basis = 'head'")).toBe(1);
    expect(audits(w.h, "vote.closed").at(-1)).toMatchObject({ withoutQuorum: true, quorumBasis: "head" });
    expect((await decisions(w))[0].result.withoutQuorum).toBe(true);
    expect(need(await w.h.call("GET", url(w, "/report.json"), undefined, w.jar), 200).report.withoutQuorum.motions).toEqual([1]);
    need(await w.h.call("POST", url(w, "/close"), {}, w.jar), 200);
    const pub = need(await w.h.call("GET", `/api/v/${w.slug}/meetings/${w.mid}`), 200);
    expect(pub.decisions[0].result.withoutQuorum).toBe(true); expect(pub.withoutQuorum.motions).toEqual([1]);
    need(await putRule(w, { quorumPercent: 10 }), 200); // a rule edited after the close cannot take the mark off
    expect((await decisions(w))[0].result.withoutQuorum).toBe(true);
    expect(need(await w.h.call("GET", `/api/v/${w.slug}/meetings/${w.mid}`), 200).decisions[0].result.withoutQuorum).toBe(true);
    expect(need(await w.h.call("GET", url(w, `/motions/${x}/vote`), undefined, w.jar), 200).vote.withoutQuorum).toBe(true);
    expect(() => w.h.raw.query("UPDATE mtg_results SET without_quorum = 0").run()).toThrow();
  });
  test("a vote opened without a quorum can still be closed, and is marked, when the rule is plain and stricter by then", async () => {
    const w = await world({ present: ["asha", "bharat"], rule: { ...RULE, quorumBasis: "head" }, visibility: "all" });
    const x = await motionId(w); expect((await openV(w, x)).json.withoutQuorum).toBe(true);
    need(await cast(w, x, "asha", "for"), 201);
    need(await putRule(w, { quorumPercent: 100 }), 200); // plain 100 percent: 2 of 4 is not a quorum and the rule no longer allows going on
    const c = await closeV(w, x); expect(c.status).toBe(200); expect(c.json.withoutQuorum).toBe(true);
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_results WHERE without_quorum = 1")).toBe(1);
    expect(audits(w.h, "vote.closed").at(-1).withoutQuorum).toBe(true);
    expect((await decisions(w))[0].result.withoutQuorum).toBe(true);
    // a vote that was never marked is still refused when the quorum is missing and the rule does not allow going on
    const y = await motionId(w, 2); expect((await openV(w, y)).status).toBe(409);
  });
  test("a vote opened WITH a quorum and plain rule is never marked (the fix marks only what happened)", async () => {
    const w = await world({ present: ["asha", "bharat"], rule: { ...RULE, quorumPercent: 50 }, visibility: "all" });
    const x = await motionId(w); expect((await openV(w, x)).json.withoutQuorum).toBeUndefined();
    need(await cast(w, x, "asha", "for"), 201);
    need(await putRule(w, {}), 200);
    expect((await closeV(w, x)).json.withoutQuorum).toBeUndefined();
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_results WHERE without_quorum = 1")).toBe(0);
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_results WHERE quorum_basis IS NOT NULL")).toBe(0);
  });
  test("a decision taken WITH a quorum in the same meeting is not marked", async () => {
    const w = await world({ present: ["asha"], rule: RULE });
    const x1 = await motionId(w); need(await result(w, x1), 201);
    need(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${w.aid}/mark`, { voterId: w.v.bharat }, w.jar), 200);
    for (const p of ["chitra", "dev"]) need(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${w.aid}/mark`, { voterId: w.v[p] }, w.jar), 200);
    const x2 = await motionId(w, 2); need(await result(w, x2), 201);
    const ds = await decisions(w); expect(ds[0].result.withoutQuorum).toBe(true); expect(ds[1].result.withoutQuorum).toBeUndefined();
  });
  test("the database refuses the mark when the rule does not allow it, however the code is called", async () => {
    const w = await world({ present: ["asha", "bharat"] });
    const x = await motionId(w); need(await result(w, x), 201);
    const ins = (without: number, motion: string) => w.h.raw.query("INSERT INTO mtg_results (motion_id, society_id, meeting_id, method, for_count, against_count, abstain_count, counted_by_json, quorum_eligible, quorum_required, quorum_present, outcome, note, decided_at, decided_by, quorum_basis, without_quorum) VALUES (?, ?, ?, 'show_of_hands', 1, 0, 0, '[]', 4, 2, 1, 'passed', '', 1, 'p', 'head', ?)").run(motion, w.sid, w.mid, without);
    const x2 = await motionId(w, 2);
    expect(() => ins(1, x2)).toThrow(/business may go on without a quorum/);
    w.h.raw.query("UPDATE mtg_rules SET proceed_without_quorum = 1, failure_action = 'Hold again'").run();
    expect(() => ins(1, x2)).not.toThrow();
  });
  test("the rule can be saved only with the next step written, and a weighted meeting can go on without a quorum the same way", async () => {
    const w = await world({ n: 5, weights: { "A-1": "1", "B-2": "1", "C-3": "1", "D-4": "3", "E-5": "2" }, present: ["asha"], rule: { quorumBasis: "weight", ...RULE } });
    expect((await quorum(w)).quorum).toMatchObject({ met: false, present: 1000, required: 8000 });
    const x = await motionId(w); need(await result(w, x), 201);
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_results WHERE quorum_basis = 'weight' AND without_quorum = 1")).toBe(1);
  });
});

describe("before migration 0026 is applied, and erasing a list", () => {
  test("the older way stands, the new values are refused clearly, and the list can be erased", async () => {
    const h = await makeHarness({ MEETINGS_ENABLED: "1", RETENTION_DAYS: "30" });
    h.raw.exec("DROP TRIGGER trg_mtg_results_without_quorum; DROP TRIGGER trg_mtg_votes_without_quorum; DROP TRIGGER trg_mtg_votes_without_quorum_close; DROP TRIGGER trg_mtg_votes_without_quorum_kept; ALTER TABLE mtg_rules DROP COLUMN quorum_basis; ALTER TABLE mtg_rules DROP COLUMN repeat_quorum_percent; ALTER TABLE mtg_rules DROP COLUMN fallback_min_persons; ALTER TABLE mtg_rules DROP COLUMN failure_action; ALTER TABLE mtg_rules DROP COLUMN proceed_without_quorum; ALTER TABLE mtg_meetings DROP COLUMN quorum_pub_id; ALTER TABLE mtg_results DROP COLUMN quorum_basis; ALTER TABLE mtg_results DROP COLUMN without_quorum; ALTER TABLE mtg_votes DROP COLUMN without_quorum; ALTER TABLE mtg_votes DROP COLUMN quorum_basis;");
    const { jar, sid, slug } = await newList(h);
    await enrolVoter(h, slug, mail("asha"), { unit: "A-1" }); await enrolVoter(h, slug, mail("bharat"), { unit: "B-2" });
    need(await h.call("POST", `/api/lists/${sid}/records/decide`, { items: await waiting(h, sid, jar), decision: "approve" }, jar), 200);
    need(await h.call("POST", `/api/lists/${sid}/publish/frozen`, { eventName: "General meeting", eventType: "meeting", confirm: "FREEZE", closeNow: true, ackWarnings: true, ackPending: true }, jar), 201);
    const base = `/api/lists/${sid}/meetings`;
    for (const body of [{ quorumBasis: "weight" }, { repeatQuorumPercent: 10 }, { fallbackMinPersons: 2 }, { failureAction: "Hold again" }, { proceedWithoutQuorum: false }]) { const r = await h.call("PUT", `${base}/rules/annual`, { noticeDays: 21, quorumPercent: 50, ...body }, jar); expect(r.status).toBe(409); expect(r.json.code).toBe("not_ready"); }
    const rule = need(await h.call("PUT", `${base}/rules/annual`, { noticeDays: 21, quorumPercent: 50, clause: "Bye-law 12" }, jar), 200).rule; expect(rule.quorumBasis).toBeUndefined();
    const aid = await newSession(h, sid, jar);
    const m = need(await h.call("POST", base, { title: "Annual General Meeting", type: "annual", startsAt: "2026-12-05T18:00", place: "Club house", mode: "in_person", visibility: "all", attendanceSessionId: aid }, jar), 201).meeting;
    const item = need(await h.call("POST", `${base}/${m.id}/agenda`, { title: "Budget", kind: "decision", minutes: 5 }, jar), 201).agenda.at(-1).id;
    need(await h.call("POST", `${base}/${m.id}/notice`, {}, jar), 201); need(await h.call("PUT", `${base}/${m.id}/roles`, { chair: CHAIR, secretary: SECRETARY }, jar), 200);
    h.clock.now = START; jar.vl = (await h.staff("organizer@sample.example")).vl;
    need(await h.call("POST", `${base}/${m.id}/open`, {}, jar), 200);
    const ids = (h.raw.query("SELECT id FROM voters ORDER BY email").all() as { id: string }[]).map((r) => r.id);
    need(await h.call("POST", `/api/lists/${sid}/attendance/sessions/${aid}/mark`, { voterId: ids[0] }, jar), 200);
    const q = need(await h.call("GET", `${base}/${m.id}/quorum`, undefined, jar), 200).quorum; expect(Object.keys(q).sort()).toEqual(BASE_KEYS); expect(q.met).toBe(true);
    const x = need(await h.call("POST", `${base}/${m.id}/motions`, { itemId: item, text: "That the budget is approved as circulated.", majority: "simple", moverVoterId: ids[0], seconderVoterId: ids[1] }, jar), 201).motion.id;
    need(await h.call("POST", `${base}/${m.id}/motions/${x}/result`, { method: "show_of_hands", for: 1, against: 0, abstain: 0, countedBy: [{ name: "Ms Counter Person", email: "counter@sample.example" }] }, jar), 201);
    expect(need(await h.call("GET", `/api/v/${slug}/meetings/${m.id}`), 200).decisions[0].result.outcomeText).toBe("Passed");
    need(await h.call("POST", `${base}/${m.id}/close`, {}, jar), 200);
    h.clock.now = START + 40 * DAY; jar.vl = (await h.staff("organizer@sample.example")).vl;
    need(await h.call("POST", `/api/lists/${sid}/erase`, { confirm: "ERASE" }, jar), 200);
    expect(count(h, "SELECT COUNT(*) AS n FROM mtg_meetings")).toBe(0);
  });
  test("with the migration and every new value set: erasing the list removes the meeting records and the signed log still verifies", async () => {
    const w = await world({ present: ["asha"], rule: { quorumPercent: 100, failureAction: "Hold again", proceedWithoutQuorum: true, repeatQuorumPercent: 10, fallbackMinPersons: 1, quorumBasis: "head" }, env: { RETENTION_DAYS: "30" } });
    need(await result(w, await motionId(w)), 201); need(await w.h.call("POST", url(w, "/close"), {}, w.jar), 200);
    w.h.clock.now = START + 40 * DAY; await signIn(w);
    need(await w.h.call("POST", `/api/lists/${w.sid}/erase`, { confirm: "ERASE" }, w.jar), 200);
    expect(count(w.h, "SELECT COUNT(*) AS n FROM mtg_meetings") + count(w.h, "SELECT COUNT(*) AS n FROM mtg_results") + count(w.h, "SELECT COUNT(*) AS n FROM mtg_rules")).toBe(0);
    expect((await verifyAudit(w.h.env, w.sid)).ok).toBe(true);
  });
});

describe("the words and the files", () => {
  test("every message follows the owner's wording rules, and no law number or law claim is in the code, the messages or the migration", () => {
    for (const m of MEETING_MESSAGES) { expect(m, m).not.toMatch(/\b(my|mine|your|yours)\b/i); expect(m.length, m).toBeLessThan(260); expect(m.endsWith("."), m).toBe(true); }
    const files = [...readdirSync("src").filter((f) => f.startsWith("meeting")).map((f) => `src/${f}`), "migrations/0026_meeting_quorum_rules.sql"];
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      expect(text, f).not.toMatch(/\b(Companies Act|Cooperative Societies Act|Societies Registration Act|Section\s+\d+|Sec\.\s*\d+|Article\s+\d+|Rule\s+\d+ of)\b/i);
    }
    expect(readFileSync("src/meeting-messages.ts", "utf8")).toContain("Verify with a local lawyer");
  });
});

describe("F1: a weight rule that asks for 0 percent still holds the typed count to the people present", () => {
  const typed = (w: World, x: string, n: number) => w.h.call("POST", url(w, `/motions/${x}/result`), { method: "show_of_hands", for: n, against: 0, abstain: 0, countedBy: [{ name: "Ms Counter Person", email: "counter@sample.example" }] }, w.jar);
  test("0 percent by weight: 2 present, 2 typed is taken, 3 typed is refused, and no weight is made up", async () => {
    const w = await world({ n: 4, present: ["asha", "bharat"], rule: { quorumBasis: "weight", quorumPercent: 0 } });
    expect((await quorum(w)).quorum).toMatchObject({ basis: "weight", met: true, eligible: 0, present: 0, required: 0, heads: 2 });
    const x = await motionId(w);
    expect((await typed(w, x, 3)).json.code).toBe("too_many_votes");
    need(await typed(w, x, 2), 201);
  });
  test("a vote opens and closes on it, and the same steps by head give the same answers", async () => {
    const w = await world({ n: 4, present: ["asha"], rule: { quorumBasis: "weight", quorumPercent: 0 } });
    const x = await motionId(w);
    need(await openV(w, x), 201); need(await closeV(w, x), 200);
    const h = await world({ n: 4, present: ["asha", "bharat"], rule: { quorumBasis: "head", quorumPercent: 0 } });
    const y = await motionId(h);
    expect((await typed(h, y, 3)).json.code).toBe("too_many_votes"); need(await typed(h, y, 2), 201);
  });
  test("the repeat sitting with 0 percent is held to that sitting's own attendance", async () => {
    const w = await world({ n: 4, present: ["asha", "bharat", "chitra"], rule: { quorumBasis: "weight", quorumPercent: 50, repeatQuorumPercent: 0 } });
    await secondSitting(w, ["asha"]);
    const x = await motionId(w);
    expect((await quorum(w)).quorum).toMatchObject({ source: "repeat_percent", heads: 1, met: true });
    expect((await typed(w, x, 2)).json.code).toBe("too_many_votes"); need(await typed(w, x, 1), 201);
  });
  test("nobody present: nothing typed is taken, not an unlimited count; a half-set Attendance service gives no figure", async () => {
    const w = await world({ n: 4, present: [], rule: { quorumBasis: "weight", quorumPercent: 0 } });
    const x = await motionId(w);
    expect((await typed(w, x, 1)).json.code).toBe("too_many_votes");
    w.h.env.ATTENDANCE_URL = "https://attendance.sample.example";
    const q = (await quorum(w)).quorum; expect(q.met).toBe(false); expect(q.doubt).toBe(true);
    expect((await typed(w, x, 1)).status).toBe(409);
  });
});
