// TOWNHALL member types: who of one home votes, which types may vote, the attendance team, and the site without migration 0035.
import { describe, expect, test } from "bun:test";
import { verifyAudit } from "../src/audit";
import { ranked, type Standing } from "../src/member-types";
import { enrolVoter, makeHarness, newList, waiting, type Jar } from "./harness";

const START = Date.UTC(2026, 11, 5, 12, 30);
const need = (r: { status: number; json: any; text: string }, status: number) => { if (r.status !== status) throw new Error(`expected ${status}, got ${r.status}: ${r.text.slice(0, 300)}`); return r.json; };
const people = [
  { key: "asha", unit: "A-1", name: "Asha Sample", capacity: "Owner" },
  { key: "bharat", unit: "A-1", name: "Bharat Sample", capacity: "Co-owner" },
  { key: "pooja", unit: "A-1", name: "Pooja Sample", capacity: "Proxy" },
  { key: "chitra", unit: "B-2", name: "Chitra Sample", capacity: "Owner" },
];
const mail = (k: string) => `${k}@sample.example`;

async function world(extra: typeof people = []) {
  const h = await makeHarness({ MEETINGS_ENABLED: "1", LEGACY_VOTING: "" });
  const { jar, sid, slug } = await newList(h);
  let i = 0;
  for (const p of [...people, ...extra]) {
    const proxy = p.capacity === "Proxy";
    const e = await enrolVoter(h, slug, mail(p.key), { unit: p.unit, name: p.name, capacity: p.capacity, proxyFor: proxy ? "Asha Sample" : undefined, mobile: `900000050${i++}`, confirm: !proxy });
    if (!proxy) continue;
    need(await h.call("POST", `/api/v/${slug}/records/${e.rec.id}/docs`, { docType: "Proxy Nomination Form", filename: "letter.pdf", mime: "application/pdf", base64: btoa("%PDF-1.4 sample proxy letter") }, e.jar), 201);
    need(await h.call("POST", `/api/v/${slug}/records/${e.rec.id}/confirm`, {}, e.jar), 200);
  }
  need(await h.call("POST", `/api/lists/${sid}/records/decide`, { items: await waiting(h, sid, jar), decision: "approve" }, jar), 200);
  const v: Record<string, string> = {};
  for (const p of people) v[p.key] = (h.raw.query("SELECT id FROM voters WHERE email = ? ORDER BY unit_key").get(mail(p.key)) as { id: string }).id;
  for (const k of ["asha", "bharat", "pooja"]) need(await h.call("POST", `/api/lists/${sid}/units/choose`, { unit: "A-1", voterId: v[k], authorized: true }, jar), 200);
  need(await h.call("POST", `/api/lists/${sid}/publish/frozen`, { eventName: "General meeting", eventType: "meeting", confirm: "FREEZE", closeNow: true, ackWarnings: true, ackPending: true }, jar), 201);
  const base = `/api/lists/${sid}/meetings`;
  need(await h.call("PUT", `${base}/rules/annual`, { noticeDays: 21, quorumPercent: 50, clause: "Bylaw 12", adjournClause: "Meet again after seven days." }, jar), 200);
  const aid = need(await h.call("POST", `/api/lists/${sid}/attendance/sessions`, { title: "Annual meeting", startsAt: "2026-12-05T18:00", place: "Club house", mode: "online" }, jar), 201).session.id as string;
  const mid = need(await h.call("POST", base, { title: "Annual meeting", type: "annual", startsAt: "2026-12-05T18:00", place: "Club house", mode: "online", attendanceSessionId: aid }, jar), 201).meeting.id as string;
  need(await h.call("POST", `${base}/${mid}/agenda`, { title: "Approve the budget", kind: "decision", minutes: 20 }, jar), 201);
  need(await h.call("POST", `${base}/${mid}/notice`, {}, jar), 201);
  h.clock.now = START;
  jar.vl = (await h.staff("organizer@sample.example")).vl;
  const mark = async (k: string, who: Jar = jar) => { h.clock.now += 1000; return h.call("POST", `/api/lists/${sid}/attendance/sessions/${aid}/mark`, { voterId: v[k] }, who); };
  const check = (k: string, body: Record<string, unknown>) => h.call("POST", `/api/lists/${sid}/member-types/${v[k]}`, { proofRef: "File 1", ...body }, jar);
  const proxy = (type: number, extra: Record<string, unknown> = {}) => check("pooja", { type, scopeKind: "meeting", scopeId: mid, validUntil: "2026-12-31", ...extra });
  /** Opens voting and says which email address got the vote of home A-1. */
  const voterOfA1 = async (pick?: Record<string, unknown>, later?: () => Promise<unknown>) => {
    const pid = need(await h.call("POST", `/api/lists/${sid}/polls`, { kind: "meeting", refId: mid, opensAt: "2026-12-05T18:00", closesAt: "2026-12-07T18:00" }, jar), 201).id;
    const purl = `/api/lists/${sid}/polls/${pid}`;
    if (pick) need(await h.call("PUT", `${purl}/homes`, { unit: "A-1", ...pick }, jar), 200);
    if (later) await later();
    need(await h.call("POST", `${purl}/publish-attendance`, {}, jar), 200);
    need(await h.call("POST", `${purl}/code`, {}, jar), 200);
    need(await h.call("POST", `${purl}/open`, { code: h.code("organizer@sample.example") }, jar), 200);
    return (h.raw.query("SELECT email FROM pl_voters WHERE poll_id = ? AND unit = 'A-1'").get(pid) as { email: string } | null)?.email ?? null;
  };
  return { h, jar, sid, slug, aid, mid, v, mark, check, proxy, voterOfA1 };
}

describe("who of one home votes", () => {
  const s = (o: Partial<Standing>): Standing => ({ court: false, proxy: false, firstOwner: false, mayVote: true, ...o });
  const pick = (...list: Array<Partial<Standing> & { n: string }>) => ranked(list, (x) => s(x))?.n;
  test("first marked, except a court proxy before everyone and the first owner before a proxy", () => {
    expect(pick({ n: "co" }, { n: "owner", firstOwner: true })).toBe("co");
    expect(pick({ n: "proxy", proxy: true }, { n: "co" })).toBe("proxy");
    expect(pick({ n: "proxy", proxy: true }, { n: "co" }, { n: "owner", firstOwner: true })).toBe("owner");
    expect(pick({ n: "owner", firstOwner: true }, { n: "court", court: true, proxy: true })).toBe("court");
    expect(pick({ n: "tenant", mayVote: false }, { n: "co" })).toBe("co");
  });

  test("the first owner goes before a proxy marked earlier", async () => {
    const w = await world();
    need(await w.check("asha", { type: 1 }), 200);
    need(await w.proxy(5, { appointedBy: w.v.asha }), 200);
    need(await w.mark("pooja"), 200); need(await w.mark("asha"), 200);
    expect(await w.voterOfA1()).toBe(mail("asha"));
    expect((await verifyAudit(w.h.env, w.sid)).ok).toBe(true);
  });

  test("a court proxy goes before the first owner", async () => {
    const w = await world();
    need(await w.check("asha", { type: 1 }), 200);
    need(await w.proxy(7), 200);
    need(await w.mark("asha"), 200); need(await w.mark("pooja"), 200);
    expect(await w.voterOfA1()).toBe(mail("pooja"));
  });

  test("a type that may only attend does not vote", async () => {
    const w = await world();
    need(await w.check("asha", { type: 1 }), 200);
    need(await w.check("bharat", { type: 2 }), 200);
    need(await w.h.call("PUT", `/api/lists/${w.sid}/member-types/rules`, { voteTypes: [1] }, w.jar), 200);
    need(await w.mark("bharat"), 200); need(await w.mark("asha"), 200);
    expect(await w.voterOfA1()).toBe(mail("asha"));
  });

  test("the first owner cancels a proxy a co-owner appointed, and it no longer votes; nobody else can", async () => {
    const w = await world();
    need(await w.check("asha", { type: 1 }), 200);
    need(await w.check("bharat", { type: 2 }), 200);
    need(await w.proxy(6, { appointedBy: w.v.bharat }), 200);
    const url = `/api/v/${w.slug}/member-proxies/${w.v.pooja}/cancel`;
    expect((await w.h.call("POST", url, {}, await w.h.member(w.slug, mail("chitra")))).status).toBe(404);
    need(await w.h.call("POST", url, {}, await w.h.member(w.slug, mail("asha"))), 200);
    need(await w.mark("pooja"), 200); need(await w.mark("bharat"), 200);
    expect(await w.voterOfA1()).toBe(mail("bharat"));
  });

  test("a check needs its proof, fits the record, and names one first owner", async () => {
    const w = await world();
    expect((await w.check("asha", { type: 1, proofRef: "" })).status).toBe(400);
    expect((await w.check("asha", { type: 2 })).status).toBe(409);
    need(await w.check("asha", { type: 1 }), 200);
    expect((await w.check("chitra", { type: 1 })).status).toBe(200); // another home
    const row = w.h.raw.query("SELECT checked_by, checked_at FROM member_types WHERE voter_id = ?").get(w.v.asha!) as { checked_by: string; checked_at: number };
    expect(row.checked_by).toBe("organizer@sample.example"); expect(row.checked_at).toBeGreaterThan(0);
    expect(() => w.h.raw.query("UPDATE member_types SET type = 2").run()).toThrow(/append-only/);
  });
});

describe("the rules bind", () => {
  const limit = (w: Awaited<ReturnType<typeof world>>, voteTypes: number[]) => w.h.call("PUT", `/api/lists/${w.sid}/member-types/rules`, { voteTypes }, w.jar);
  const cancel = (w: Awaited<ReturnType<typeof world>>) => w.h.call("POST", `/api/lists/${w.sid}/member-types/${w.v.pooja}/cancel`, {}, w.jar);

  test("once types are limited, an unchecked person and an unchecked proxy do not vote; with all seven allowed nothing is limited", async () => {
    for (const [types, got] of [[[1], null], [[1, 2, 3, 4, 5, 6, 7], mail("pooja")]] as const) {
      const w = await world();
      need(await limit(w, [...types]), 200);
      need(await w.mark("pooja"), 200); need(await w.mark("bharat"), 200);
      expect(await w.voterOfA1()).toBe(got);
    }
  });

  test("a canceled proxy never votes, also when the Organizer picked it", async () => {
    const w = await world();
    need(await w.proxy(7), 200); need(await cancel(w), 200);
    need(await w.mark("pooja"), 200); need(await w.mark("bharat"), 200);
    expect(await w.voterOfA1({ choice: "voter", email: mail("pooja") })).toBe(mail("bharat"));
  });

  test("an expired proxy never votes, also when typed by hand", async () => {
    const w = await world();
    need(await w.proxy(7, { validUntil: "2026-12-05" }), 200);
    need(await w.mark("pooja"), 200);
    w.h.clock.now += 24 * 3_600_000;
    w.jar.vl = (await w.h.staff("organizer@sample.example")).vl;
    expect(await w.voterOfA1({ choice: "proxy", name: "Pooja Sample", email: mail("pooja") })).toBeNull();
  });

  test("a type that may only attend does not vote even when picked", async () => {
    const w = await world();
    need(await w.check("asha", { type: 1 }), 200); need(await w.check("bharat", { type: 2 }), 200);
    need(await limit(w, [1]), 200);
    need(await w.mark("bharat"), 200); need(await w.mark("asha"), 200);
    expect(await w.voterOfA1({ choice: "voter", email: mail("bharat") })).toBe(mail("asha"));
  });

  test("the first owner and a court proxy go before a proxy picked by hand", async () => {
    const picks = [{ choice: "voter", email: mail("pooja") }, { choice: "proxy", name: "Paro Proxy", email: "paro@sample.example" }];
    for (const pick of picks) {
      const w = await world();
      need(await w.check("asha", { type: 1 }), 200); need(await w.proxy(5, { appointedBy: w.v.asha }), 200);
      need(await w.mark("pooja"), 200); need(await w.mark("asha"), 200);
      expect(await w.voterOfA1(pick)).toBe(mail("asha"));
    }
    const w = await world();
    need(await w.proxy(7), 200);
    need(await w.mark("bharat"), 200); need(await w.mark("pooja"), 200);
    expect(await w.voterOfA1(picks[1])).toBe(mail("pooja"));
  });

  test("a first owner cancels a co-owner's proxy of their own unit only", async () => {
    const w = await world([{ key: "bharat", unit: "B-2", name: "Bharat Sample", capacity: "Co-owner" }]);
    // the co-owner of A-1 is also the co-owner of B-2, whose first owner is chitra
    need(await w.check("asha", { type: 1 }), 200); need(await w.check("chitra", { type: 1 }), 200); need(await w.check("bharat", { type: 2 }), 200);
    w.v.bharatB = (w.h.raw.query("SELECT id FROM voters WHERE email = ? AND unit = 'B-2'").get(mail("bharat")) as { id: string }).id;
    need(await w.check("bharatB", { type: 2 }), 200);
    w.h.clock.now = START - 5 * 86_400_000;
    w.jar.vl = (await w.h.staff("organizer@sample.example")).vl;
    need(await w.h.call("PUT", `/api/lists/${w.sid}/proxy-rules`, { maxPerHolder: 2, expiryDays: 90, lodgeHours: 0, bannedRoles: [], formRequired: false, countInQuorum: true, separateBallots: false, clause: "Bylaw 9" }, w.jar), 200);
    const px = need(await w.h.call("POST", `/api/v/${w.slug}/proxies`, { scopeKind: "meeting", scopeId: w.mid, holderEmail: "holder@sample.example", appointedOn: "2026-11-30" }, await w.h.member(w.slug, mail("bharat"))), 201);
    const other = await w.h.member(w.slug, mail("chitra"));
    expect(need(await w.h.call("GET", `/api/v/${w.slug}/proxies`, undefined, other), 200).coOwnerProxies).toEqual([]);
    expect((await w.h.call("POST", `/api/v/${w.slug}/proxies/${px.id}/cancel`, {}, other)).status).toBe(404);
    need(await w.h.call("POST", `/api/v/${w.slug}/proxies/${px.id}/cancel`, {}, await w.h.member(w.slug, mail("asha"))), 200);
  });

  test("the member cannot delete the document that was checked as proof, and erasing removes the voting rule", async () => {
    const w = await world();
    const member = await w.h.member(w.slug, mail("pooja"));
    const doc = (w.h.raw.query("SELECT id FROM voter_docs WHERE voter_id = ?").get(w.v.pooja!) as { id: string }).id;
    w.h.raw.query("UPDATE voters SET status = 'sent_back' WHERE id = ?").run(w.v.pooja!);
    w.h.raw.query("UPDATE societies SET phase = 'open', cutoff_at = NULL").run();
    need(await w.proxy(7, { proofDocId: doc }), 200);
    const r = await w.h.call("DELETE", `/api/v/${w.slug}/records/${w.v.pooja}/docs/${doc}`, undefined, member);
    expect([r.status, r.json.code]).toEqual([409, "checked_proof"]);
    need(await w.h.call("POST", `/api/v/${w.slug}/records/${w.v.pooja}/withdraw`, {}, member), 200);
    expect((w.h.raw.query("SELECT COUNT(*) AS n FROM voter_docs WHERE id = ?").get(doc) as { n: number }).n).toBe(1);
  });
});

describe("the attendance team", () => {
  test("sees full details only while marking is open, is logged, and opens nothing else", async () => {
    const w = await world();
    const url = `/api/lists/${w.sid}/attendance/sessions`;
    need(await w.h.call("POST", `/api/lists/${w.sid}/attendance-team`, { email: "helper@sample.example" }, w.jar), 200);
    const helper = await w.h.staff("helper@sample.example");
    const lists = need(await w.h.call("GET", "/api/attendance/lists", undefined, helper), 200).lists;
    expect(lists.map((l: any) => l.role)).toEqual(["attendance-team"]);
    const seen = need(await w.h.call("GET", `${url}/${w.aid}`, undefined, helper), 200).people.find((p: any) => p.name === "Asha Sample");
    expect([seen.email, seen.type, /500$/.test(seen.mobile)]).toEqual([mail("asha"), "Owner / 1st Name in Registration", true]);
    expect((w.h.raw.query("SELECT COUNT(*) AS n FROM activity_log WHERE email = 'helper@sample.example' AND action LIKE 'Full details opened%'").get() as { n: number }).n).toBe(1);
    need(await w.mark("asha", helper), 200);
    // before the start time, and 24 hours after it, the team sees and marks nothing
    const started = w.h.clock.now;
    for (const t of [START - 60_000, START + 24 * 3_600_000 + 60_000]) {
      w.h.clock.now = t;
      const h2 = await w.h.staff("helper@sample.example");
      expect((await w.h.call("GET", `${url}/${w.aid}`, undefined, h2)).status).toBe(403);
      expect((await w.h.call("POST", `${url}/${w.aid}/mark`, { voterId: w.v.bharat }, h2)).status).toBe(403);
      expect(need(await w.h.call("GET", url, undefined, h2), 200).sessions).toEqual([]);
    }
    w.h.clock.now = started;
    for (const path of [`${url}/${w.aid}/sheet.csv`, `/api/lists/${w.sid}/records`, `/api/lists/${w.sid}/member-types`, `/api/lists/${w.sid}/attendance-team`]) expect((await w.h.call("GET", path, undefined, helper)).status).toBeGreaterThanOrEqual(403);
    need(await w.h.call("POST", `${url}/${w.aid}/close`, {}, w.jar), 200);
    expect((await w.h.call("GET", `${url}/${w.aid}`, undefined, helper)).status).toBe(403);
    expect(need(await w.h.call("GET", url, undefined, helper), 200).sessions).toEqual([]);
    need(await w.h.call("POST", `/api/lists/${w.sid}/attendance-team/remove`, { email: "helper@sample.example" }, w.jar), 200);
    expect((await w.h.call("GET", url, undefined, helper)).status).toBe(404);
  });
});

describe("before migration 0035 is applied", () => {
  test("the older pages and the vote work, and the new addresses say so", async () => {
    const w = await world();
    for (const t of ["member_type_cancels", "member_types", "member_type_rules", "att_team"]) w.h.raw.exec(`DROP TABLE ${t}`);
    need(await w.h.call("GET", "/api/attendance/lists", undefined, w.jar), 200);
    need(await w.h.call("GET", `/api/lists/${w.sid}/attendance/sessions/${w.aid}`, undefined, w.jar), 200);
    expect(need(await w.h.call("GET", `/api/lists/${w.sid}/member-types`, undefined, w.jar), 200).ready).toBe(false);
    expect((await w.check("asha", { type: 1 })).status).toBe(409);
    need(await w.h.call("GET", `/api/v/${w.slug}/proxies`, undefined, await w.h.member(w.slug, mail("asha"))), 200);
    need(await w.mark("pooja"), 200); need(await w.mark("asha"), 200);
    expect(await w.voterOfA1()).toBe(mail("pooja"));
  });
});
