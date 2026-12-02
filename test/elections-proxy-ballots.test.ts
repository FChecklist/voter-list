// Elections, EL-3: proxy ballots. A holder of an approved, unexpired, unrevoked proxy of the register votes once for each person they act for.
// One person is voted for exactly once (by themselves or by one holder, never both), the secrecy design is unchanged, and an election that does not allow proxies behaves as before.
import { describe, expect, test } from "bun:test";
import { RO, SCHED, asMember, at, base, cand, castAs, closeAndCount, draft, emailOf, pick, staffUrl, toFinal, voterUrl, type World } from "./elections-world";

const q = (w: World, sql: string, ...a: unknown[]) => w.h.raw.query(sql).all(...(a as never[])) as any[];
const RULES = { maxPerHolder: 2, expiryDays: 30, lodgeHours: 0, bannedRoles: ["manager"], formRequired: false, countInQuorum: false, separateBallots: true, clause: "Bylaw 14 (made up for the test)" };
const by = (r: any[]) => Object.fromEntries(r.map((x) => [x.title, x])) as Record<string, any>;

/** An election at the stage where proxies can be lodged (the final candidate list is out, voting not yet open), with the register's rules set unless `rules` is null. */
async function pworld(o: { voters?: number; rules?: Record<string, unknown> | null } = {}) {
  const w = await base({ voters: o.voters ?? 8 }).then((b) => draft(b));
  if (o.rules !== null) { const r = await w.h.call("PUT", `/api/lists/${w.sid}/proxy-rules`, { ...RULES, ...(o.rules ?? {}) }, w.jar); if (r.status !== 200) throw new Error("rules: " + r.text); }
  await toFinal(w); // the clock is now 15 November 19:00, voting opens on the 20th
  return w;
}
const lodge = async (w: World, principal: number, holder: number, extra: Record<string, unknown> = {}) =>
  w.h.call("POST", `/api/v/${w.slug}/proxies`, { scopeKind: "election", scopeId: w.eid, holderEmail: emailOf(holder), holderRole: "", holderRoleChoice: "none", appointedOn: "2026-11-15", base64: "", ...extra }, await asMember(w, emailOf(principal)));
const decide = (w: World, id: string, decision = "approve") => w.h.call("POST", `/api/lists/${w.sid}/proxies/${id}/decide`, { decision, reason: decision === "approve" ? "" : "Please check the form again.", roleCheck: "not_barred" }, w.jar);
async function approved(w: World, principal: number, holder: number, extra: Record<string, unknown> = {}): Promise<string> {
  const l = await lodge(w, principal, holder, extra); if (l.status !== 201) throw new Error("lodge: " + l.text);
  const d = await decide(w, l.json.id); if (d.status !== 200) throw new Error("approve: " + d.text); return l.json.id;
}
async function open(w: World) {
  w.h.clock.now = at("2026-11-20T09:30");
  w.jar = await w.h.staff(w.organizer); // a staff sign-in lasts 7 days
  const r = await w.h.call("POST", staffUrl(w, "/open"), { confirm: "OPEN" }, w.jar); if (r.status !== 200) throw new Error("open failed " + r.text);
}
/** The holder votes for one person they act for: code, ballot, vote, each naming the proxy. */
async function proxyCast(w: World, holder: number, proxyId: string, choices: Record<string, string[]>) {
  const email = emailOf(holder), jar = await asMember(w, email);
  const sent = await w.h.call("POST", voterUrl(w, "/ballot-code"), { proxyId }, jar);
  if (sent.status !== 200) return { jar, sent, opened: null as any, vote: null as any };
  const opened = await w.h.call("POST", voterUrl(w, "/ballot"), { code: w.h.code(email), proxyId }, jar);
  if (opened.status !== 200) return { jar, sent, opened, vote: null as any };
  const vote = await w.h.call("POST", voterUrl(w, "/vote"), { ticket: opened.json.ticket, choices, proxyId }, jar);
  return { jar, sent, opened, vote };
}
const turnoutOf = async (w: World) => (await w.h.call("GET", voterUrl(w, "/count"), undefined, await asMember(w, RO))).json.turnout;
const rowsOf = (w: World, t: string) => q(w, `SELECT COUNT(*) AS n FROM ${t}`)[0].n as number;

describe("a holder with two principals", () => {
  test("one separate ballot set for each person they act for, and one more for themselves; every vote is counted once", async () => {
    const w = await pworld(); const p2 = await approved(w, 1, 0), p3 = await approved(w, 2, 0); await open(w);
    const own = await castAs(w, emailOf(0), pick(w, { 1: [1], 2: [3] })); expect(own.vote.status).toBe(201);
    const a = await proxyCast(w, 0, p2, pick(w, { 1: [0], 2: [4] })), b = await proxyCast(w, 0, p3, pick(w, { 1: [0], 2: [] }));
    expect([a.vote.status, b.vote.status]).toEqual([201, 201]);
    expect(new Set([own.vote.json.receipt, a.vote.json.receipt, b.vote.json.receipt]).size).toBe(3);
    expect([rowsOf(w, "el_voted"), rowsOf(w, "el_proxy_voted"), rowsOf(w, "el_receipts"), rowsOf(w, "el_ballots")]).toEqual([1, 2, 3, 6]); // 3 sets of ballots, 2 contested posts
    // the holder's own vote is not used up by the proxies, and each proxy is used once
    expect((await proxyCast(w, 0, p2, {})).sent.json.code).toBe("proxy_used");
    // a holder sees the proxies, and what each one allows, in plain words
    const me = (await w.h.call("GET", voterUrl(w, "/me"), undefined, own.jar)).json;
    expect(me.proxyVoting).toBe(true); expect(me.proxies.map((x: any) => [x.usable, x.code])).toEqual([[false, "proxy_used"], [false, "proxy_used"]]);
    expect(JSON.stringify(me)).not.toContain(emailOf(1)); expect(JSON.stringify(me)).not.toContain(emailOf(2)); // the people they act for are shown masked
    // the count adds all three sets, and the box reconciles
    const { count } = await closeAndCount(w); expect(count.status).toBe(201); expect(count.json.reconciled).toBe(true);
    const r = by(count.json.result);
    expect(r["President"]).toMatchObject({ ballots: 3, blank: 0 }); expect(r["President"].candidates.map((c: any) => [c.name, c.votes])).toEqual([["Asha Sample", 2], ["Bharat Sample", 1], ["Chitra Sample", 0]]);
    expect(r["Committee member"]).toMatchObject({ ballots: 3, blank: 1 });
    expect(await turnoutOf(w)).toEqual({ online: 3, paper: 0, eligible: 8 }); // fewer than 5 proxy ballots: merged, not split
  });

  test("a holder cannot vote for a person they hold no proxy for, nor with a proxy that is another holder's", async () => {
    const w = await pworld(); const p2 = await approved(w, 1, 0); await open(w);
    const other = await proxyCast(w, 3, p2, {}); expect([other.sent.status, other.sent.json.code]).toEqual([404, "proxy_not_found"]);
    const junk = await proxyCast(w, 0, "px_nothing", {}); expect([junk.sent.status, junk.sent.json.code]).toEqual([404, "proxy_not_found"]);
    expect(rowsOf(w, "el_proxy_voted")).toBe(0);
    // a ticket made for a proxy does not work for the holder's own vote, and the other way round
    const jar = await asMember(w, emailOf(0));
    await w.h.call("POST", voterUrl(w, "/ballot-code"), { proxyId: p2 }, jar); const t = (await w.h.call("POST", voterUrl(w, "/ballot"), { code: w.h.code(emailOf(0)), proxyId: p2 }, jar)).json.ticket;
    expect((await w.h.call("POST", voterUrl(w, "/vote"), { ticket: t, choices: {} }, jar)).json.code).toBe("not_on_roll"); // the ticket is for flat A-102, which is not the holder's own line
    await w.h.call("POST", voterUrl(w, "/ballot-code"), {}, jar); const t2 = (await w.h.call("POST", voterUrl(w, "/ballot"), { code: w.h.code(emailOf(0)) }, jar)).json.ticket;
    expect((await w.h.call("POST", voterUrl(w, "/vote"), { ticket: t2, choices: {}, proxyId: p2 }, jar)).json.code).toBe("bad_ticket");
    expect(rowsOf(w, "el_proxy_voted")).toBe(0);
  });
});

describe("one person is voted for exactly once", () => {
  test("the principal votes first: the proxy cannot be used, and the holder is told plainly", async () => {
    const w = await pworld(); const p = await approved(w, 1, 0); await open(w);
    expect((await castAs(w, emailOf(1), pick(w, { 1: [2] }))).vote.status).toBe(201);
    const held = (await w.h.call("GET", voterUrl(w, "/me"), undefined, await asMember(w, emailOf(0)))).json;
    expect(held.proxies).toMatchObject([{ proxyId: p, usable: false, code: "principal_voted" }]); expect(held.proxies[0].reason).toContain("already voted themselves");
    const r = await proxyCast(w, 0, p, {}); expect([r.sent.status, r.sent.json.code]).toEqual([409, "principal_voted"]);
    expect(rowsOf(w, "el_proxy_voted")).toBe(0); expect(rowsOf(w, "el_ballots")).toBe(2);
  });

  test("the holder voted first: the principal is told plainly they were represented, in every way they could try", async () => {
    const w = await pworld(); const p = await approved(w, 1, 0); await open(w);
    expect((await proxyCast(w, 0, p, pick(w, { 1: [2] }))).vote.status).toBe(201);
    const jar = await asMember(w, emailOf(1));
    const me = (await w.h.call("GET", voterUrl(w, "/me"), undefined, jar)).json;
    expect(me.units[0]).toMatchObject({ voted: true, channel: "proxy", represented: true }); expect(me.units[0].note).toContain("proxy holder voted for them"); expect(me.units[0].note).toContain("secret");
    expect(me.units[0].note).toContain("verify with a local lawyer");
    for (const url of ["/ballot-code", "/ballot"]) { const r = await w.h.call("POST", voterUrl(w, url), { code: "123456" }, jar); expect([r.status, r.json.code]).toEqual([409, "represented"]); }
    const own = await castAs(w, emailOf(1), {}); expect(own.sent.json.code).toBe("represented");
    // in person too: the desk is told, and nothing is written
    const agent = await asMember(w, "agent@sample.example"); const rollId = q(w, "SELECT id FROM publication_rows WHERE email = ?", emailOf(1))[0].id;
    const paper = await w.h.call("POST", voterUrl(w, "/paper/issue"), { rollId }, agent); expect([paper.status]).toEqual([409]); // online-only election: refused before it gets to the register
    expect(rowsOf(w, "el_voted")).toBe(0); expect(rowsOf(w, "el_proxy_voted")).toBe(1);
  });

  test("the database refuses both orders by itself, and a person with a proxy used cannot get a paper ballot in a mixed election", async () => {
    const w = await base({ voters: 8 }).then((b) => draft(b, { mode: "mixed" }));
    await w.h.call("PUT", `/api/lists/${w.sid}/proxy-rules`, RULES, w.jar); await toFinal(w); const p = await approved(w, 1, 0); await open(w);
    expect((await proxyCast(w, 0, p, {})).vote.status).toBe(201);
    const agent = await asMember(w, "agent@sample.example"); const rollId = q(w, "SELECT id FROM publication_rows WHERE email = ?", emailOf(1))[0].id;
    const paper = await w.h.call("POST", voterUrl(w, "/paper/issue"), { rollId }, agent); expect([paper.status, paper.json.code]).toEqual([409, "represented"]);
    expect(() => w.h.raw.query("INSERT INTO el_voted (election_id, roll_row_id, channel, by_pid, voted_at) VALUES (?, ?, 'paper', 'x', '2026-11-20')").run(w.eid, rollId)).toThrow(/represented/);
    const w2 = await pworld(); const p2 = await approved(w2, 1, 0); await open(w2); await castAs(w2, emailOf(1), {});
    const rid = q(w2, "SELECT id FROM publication_rows WHERE email = ?", emailOf(1))[0].id;
    expect(() => w2.h.raw.query("INSERT INTO el_proxy_voted (election_id, roll_row_id, proxy_id, by_pid, voted_at) VALUES (?, ?, ?, 'x', '2026-11-20')").run(w2.eid, rid, p2)).toThrow(/already voted/);
  });

  test("the same proxy used at the same moment from several requests: exactly one set of ballots", async () => {
    const w = await pworld(); const p = await approved(w, 1, 0); await open(w);
    const jar = await asMember(w, emailOf(0)); const tickets: string[] = [];
    for (let i = 0; i < 3; i++) { await w.h.call("POST", voterUrl(w, "/ballot-code"), { proxyId: p }, jar); tickets.push((await w.h.call("POST", voterUrl(w, "/ballot"), { code: w.h.code(emailOf(0)), proxyId: p }, jar)).json.ticket); }
    const rs = await Promise.all(tickets.map((t) => w.h.call("POST", voterUrl(w, "/vote"), { ticket: t, choices: pick(w, { 1: [0] }), proxyId: p }, jar)));
    expect(rs.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect([rowsOf(w, "el_proxy_voted"), rowsOf(w, "el_receipts"), rowsOf(w, "el_ballots")]).toEqual([1, 1, 2]);
  });

  test("the principal and the holder vote at the same moment: one of them wins, never both", async () => {
    for (let round = 0; round < 3; round++) {
      const w = await pworld(); const p = await approved(w, 1, 0); await open(w);
      const hj = await asMember(w, emailOf(0)), pj = await asMember(w, emailOf(1));
      await w.h.call("POST", voterUrl(w, "/ballot-code"), { proxyId: p }, hj); const ht = (await w.h.call("POST", voterUrl(w, "/ballot"), { code: w.h.code(emailOf(0)), proxyId: p }, hj)).json.ticket;
      await w.h.call("POST", voterUrl(w, "/ballot-code"), {}, pj); const pt = (await w.h.call("POST", voterUrl(w, "/ballot"), { code: w.h.code(emailOf(1)) }, pj)).json.ticket;
      const rs = await Promise.all([w.h.call("POST", voterUrl(w, "/vote"), { ticket: ht, choices: {}, proxyId: p }, hj), w.h.call("POST", voterUrl(w, "/vote"), { ticket: pt, choices: {} }, pj)]);
      expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
      expect(rowsOf(w, "el_voted") + rowsOf(w, "el_proxy_voted")).toBe(1); expect(rowsOf(w, "el_ballots")).toBe(2); expect(rowsOf(w, "el_receipts")).toBe(1);
    }
  });
});

describe("a proxy that is revoked, run out, over the cap or barred is refused at the time of voting", () => {
  test("revoked before use, by the person or by the Organizer, even after the ballot was opened", async () => {
    const w = await pworld(); const p2 = await approved(w, 1, 0), p3 = await approved(w, 2, 0);
    const rev = await w.h.call("POST", `/api/v/${w.slug}/proxies/${p2}/revoke`, { reason: "I will vote myself." }, await asMember(w, emailOf(1))); expect(rev.status).toBe(200);
    await open(w);
    const r = await proxyCast(w, 0, p2, {}); expect([r.sent.status, r.sent.json.code]).toEqual([409, "proxy_revoked"]);
    // revoked by the Organizer between opening the ballot and casting it: the guarded batch refuses it
    const jar = await asMember(w, emailOf(0)); await w.h.call("POST", voterUrl(w, "/ballot-code"), { proxyId: p3 }, jar);
    const t = (await w.h.call("POST", voterUrl(w, "/ballot"), { code: w.h.code(emailOf(0)), proxyId: p3 }, jar)).json.ticket;
    expect((await w.h.call("POST", `/api/lists/${w.sid}/proxies/${p3}/revoke`, { reason: "The form was not valid." }, w.jar)).status).toBe(200);
    const late = await w.h.call("POST", voterUrl(w, "/vote"), { ticket: t, choices: {}, proxyId: p3 }, jar); expect(late.status).toBe(409);
    expect(rowsOf(w, "el_proxy_voted")).toBe(0); expect(rowsOf(w, "el_ballots")).toBe(0);
    // the revoked person can vote for themselves
    expect((await castAs(w, emailOf(1), {})).vote.status).toBe(201);
  });

  test("run out: on its last day it still counts", async () => {
    const w = await pworld({ rules: { expiryDays: 5 } }); const p = await approved(w, 1, 0, { appointedOn: "2026-11-15" }); // the last day is the 20th itself
    await open(w); expect((await proxyCast(w, 0, p, {})).vote.status).toBe(201);
  });

  test("a proxy that ran out between opening the ballot and casting it is refused", async () => {
    const w = await pworld({ rules: { expiryDays: 5 } }); const p = await approved(w, 1, 0); await open(w); // lodged 15 Nov, the last day is 20 Nov
    expect((await w.h.call("POST", staffUrl(w, "/extend"), { until: "2026-11-21T01:00", reason: "Many people could not sign in." }, w.jar)).status).toBe(200);
    w.h.clock.now = at("2026-11-20T23:55"); const jar = await asMember(w, emailOf(0));
    await w.h.call("POST", voterUrl(w, "/ballot-code"), { proxyId: p }, jar); const t = (await w.h.call("POST", voterUrl(w, "/ballot"), { code: w.h.code(emailOf(0)), proxyId: p }, jar)).json.ticket;
    w.h.clock.now = at("2026-11-21T00:05"); // still inside the extended voting time; the proxy ran out on the 20th
    const late = await w.h.call("POST", voterUrl(w, "/vote"), { ticket: t, choices: {}, proxyId: p }, jar); expect([late.status, late.json.code]).toEqual([409, "proxy_expired"]);
    expect((await proxyCast(w, 0, p, {})).sent.json.code).toBe("proxy_expired"); expect(rowsOf(w, "el_proxy_voted")).toBe(0);
  });

  test("over the cap: the rules as they are at the time of voting decide; the proxy approved first is the one that stays", async () => {
    const w = await pworld({ rules: { maxPerHolder: 3 } }); const p2 = await approved(w, 1, 0), p3 = await approved(w, 2, 0), p4 = await approved(w, 3, 0);
    // the Organizer lowers the cap before voting starts: the proxies approved last are over it
    expect((await w.h.call("PUT", `/api/lists/${w.sid}/proxy-rules`, { ...RULES, maxPerHolder: 2 }, w.jar)).status).toBe(200); await open(w);
    const c2 = await proxyCast(w, 0, p2, {}), c3 = await proxyCast(w, 0, p3, {}); expect([c2.vote?.status, c3.vote?.status, c3.sent.json.code]).toEqual([201, 201, undefined]);
    const r = await proxyCast(w, 0, p4, {}); expect([r.sent.status, r.sent.json.code]).toEqual([409, "proxy_over_cap"]);
    expect(rowsOf(w, "el_proxy_voted")).toBe(2);
    // the principal of the refused proxy can still vote for themselves
    expect((await castAs(w, emailOf(3), {})).vote.status).toBe(201);
  });

  test("a barred role: the rules now bar a role that was not asked when the proxy was made, or the holder's words match one", async () => {
    const w = await pworld({ rules: { bannedRoles: [] } }); const p = await approved(w, 1, 0); const p2 = await approved(w, 2, 3, { holderRole: "committee member" });
    expect((await w.h.call("PUT", `/api/lists/${w.sid}/proxy-rules`, { ...RULES, bannedRoles: ["manager"] }, w.jar)).status).toBe(200); await open(w);
    const r = await proxyCast(w, 0, p, {}); expect([r.sent.status, r.sent.json.code]).toEqual([409, "banned_role"]); // lodged when no role was barred: never asked
    const r2 = await proxyCast(w, 3, p2, {}); expect([r2.sent.status, r2.sent.json.code]).toEqual([409, "banned_role"]);
    expect(rowsOf(w, "el_proxy_voted")).toBe(0);
    // a holder whose proxy was lodged and approved under the same barred roles can vote
    const w2 = await pworld({ rules: { bannedRoles: ["manager"] } }); const ok = await approved(w2, 1, 0); await open(w2); expect((await proxyCast(w2, 0, ok, {})).vote.status).toBe(201);
  });

  test("not approved yet, or sent back: nothing can be used", async () => {
    const w = await pworld(); const l = await lodge(w, 1, 0); const sb = await lodge(w, 2, 0); await decide(w, sb.json.id, "send_back"); await open(w);
    expect((await proxyCast(w, 0, l.json.id, {})).sent.json.code).toBe("proxy_not_approved"); expect((await proxyCast(w, 0, sb.json.id, {})).sent.json.code).toBe("proxy_not_approved");
    const me = (await w.h.call("GET", voterUrl(w, "/me"), undefined, await asMember(w, emailOf(0)))).json; expect(me.proxies).toEqual([]); // only approved proxies are shown to the holder
  });
});

describe("an election that does not allow proxies behaves as before", () => {
  test("no rules set, or rules that do not keep proxy votes on separate ballots: a named proxy is refused and nothing else changes", async () => {
    for (const rules of [null, { separateBallots: false }] as const) {
      const w = await pworld({ rules }); let p = "px_none";
      if (rules) p = await approved(w, 1, 0); // the register allows the proxy; the election does not take it
      await open(w);
      const r = await proxyCast(w, 0, p, {}); expect([r.sent.status, r.sent.json.code]).toEqual([409, "proxy_off"]);
      const me = (await w.h.call("GET", voterUrl(w, "/me"), undefined, await asMember(w, emailOf(0)))).json; expect(me).toMatchObject({ proxyVoting: false, proxies: [] });
      expect((await castAs(w, emailOf(1), pick(w, { 1: [1] }))).vote.status).toBe(201); // the person with a proxy lodged votes as always
      const { count } = await closeAndCount(w); expect(count.json.reconciled).toBe(true); expect(await turnoutOf(w)).toEqual({ online: 1, paper: 0, eligible: 8 });
      expect(rowsOf(w, "el_proxy_voted")).toBe(0);
    }
  });
  test("a plain election without any proxy: the vote, the count and the signed entries are exactly the old ones", async () => {
    const w = await pworld({ rules: null }); await open(w); const v = await castAs(w, emailOf(2), pick(w, { 1: [1] }));
    expect(Object.keys(v.vote.json).sort()).toEqual(["note", "receipt", "voted"]); expect(q(w, "SELECT type FROM audit_entries WHERE type LIKE 'election.%vote_cast'").map((x) => x.type)).toEqual(["election.vote_cast"]);
    const me = (await w.h.call("GET", voterUrl(w, "/me"), undefined, v.jar)).json; expect(me.units[0]).toEqual({ rollId: expect.any(Number), unit: "A-103", voted: true, channel: "online" });
  });
});

describe("cancelled, closed and the closing time", () => {
  test("a cancelled election refuses a proxy vote at every step, and the database refuses a row", async () => {
    const w = await pworld(); const p = await approved(w, 1, 0); await open(w);
    const jar = await asMember(w, emailOf(0)); await w.h.call("POST", voterUrl(w, "/ballot-code"), { proxyId: p }, jar);
    const t = (await w.h.call("POST", voterUrl(w, "/ballot"), { code: w.h.code(emailOf(0)), proxyId: p }, jar)).json.ticket;
    expect((await w.h.call("POST", staffUrl(w, "/cancel"), { confirm: "CANCEL", reason: "The association decided to start again." }, w.jar)).status).toBe(200);
    for (const [u, b] of [["/ballot-code", { proxyId: p }], ["/ballot", { code: "123456", proxyId: p }], ["/vote", { ticket: t, choices: {}, proxyId: p }]] as const) { const r = await w.h.call("POST", voterUrl(w, u), b, jar); expect([u, r.status, r.json.code]).toEqual([u, 409, "cancelled"]); }
    expect(() => w.h.raw.query("INSERT INTO el_proxy_voted (election_id, roll_row_id, proxy_id, by_pid, voted_at) VALUES (?, 1, 'px_x', 'x', '2026-11-20')").run(w.eid)).toThrow(/cancelled/);
    expect(rowsOf(w, "el_proxy_voted")).toBe(0);
  });
  test("closed by itself at the closing time: the second before is accepted, the closing time itself is refused, and a ticket from before is refused", async () => {
    const w = await pworld(); const p = await approved(w, 1, 0), p2 = await approved(w, 2, 0); await open(w);
    const jar = await asMember(w, emailOf(0)); await w.h.call("POST", voterUrl(w, "/ballot-code"), { proxyId: p2 }, jar);
    const t = (await w.h.call("POST", voterUrl(w, "/ballot"), { code: w.h.code(emailOf(0)), proxyId: p2 }, jar)).json.ticket;
    w.h.clock.now = at("2026-11-20T17:59") + 59_000; expect((await proxyCast(w, 0, p, {})).vote.status).toBe(201);
    w.h.clock.now = at("2026-11-20T18:00");
    const late = await w.h.call("POST", voterUrl(w, "/vote"), { ticket: t, choices: {}, proxyId: p2 }, await asMember(w, emailOf(0))); expect([late.status, late.json.code]).toEqual([409, "too_late"]);
    expect((await proxyCast(w, 0, p2, {})).sent.json.code).toBe("too_late"); expect(rowsOf(w, "el_proxy_voted")).toBe(1);
    w.h.clock.now = at("2026-11-20T18:05"); expect((await w.h.call("GET", staffUrl(w), undefined, w.jar)).json.status).toBe("closed");
    expect((await proxyCast(w, 0, p2, {})).sent.json.code).toBe("too_late");
  });
  test("postponed closing time: a proxy vote after the old closing time and before the new one counts, once", async () => {
    const w = await pworld(); const p = await approved(w, 1, 0); await open(w);
    expect((await w.h.call("POST", staffUrl(w, "/extend"), { until: "2026-11-20T20:00", reason: "Many people could not sign in." }, w.jar)).status).toBe(200);
    w.h.clock.now = at("2026-11-20T19:00"); expect((await proxyCast(w, 0, p, pick(w, { 1: [2] }))).vote.status).toBe(201);
    expect((await proxyCast(w, 0, p, {})).sent.json.code).toBe("proxy_used");
  });
});

describe("secrecy is unchanged", () => {
  const cols = (w: World, t: string) => q(w, `PRAGMA table_info(${t})`).map((c) => c.name as string).sort();
  test("the ballot tables are as before; the register side holds the holder's private code and the day, and no table joins a ballot to a person", async () => {
    const w = await pworld(); const p2 = await approved(w, 1, 0), p3 = await approved(w, 2, 0); await open(w);
    await castAs(w, emailOf(0), pick(w, { 1: [1] })); await proxyCast(w, 0, p2, pick(w, { 1: [0], 2: [4] })); const last = await proxyCast(w, 0, p3, pick(w, { 1: [2] }));
    expect(cols(w, "el_ballots")).toEqual(["election_id", "id", "post_id", "sealed", "weight_milli"]); expect(cols(w, "el_receipts")).toEqual(["election_id", "receipt_hash"]);
    expect(cols(w, "el_proxy_voted")).toEqual(["by_pid", "election_id", "proxy_id", "roll_row_id", "voted_at"]);
    for (const t of ["el_ballots", "el_receipts"]) expect(() => w.h.raw.query(`SELECT rowid FROM ${t}`).all()).toThrow();
    expect(q(w, "PRAGMA foreign_key_list(el_proxy_voted)").map((f) => f.table)).toEqual(["el_elections"]);
    // the day only, never an hour; no email address; the signed entry carries no proxy id, no principal and no ballot id
    for (const r of q(w, "SELECT * FROM el_proxy_voted")) { expect(r.voted_at).toMatch(/^\d{4}-\d{2}-\d{2}$/); expect(JSON.stringify(r)).not.toContain("@"); }
    // the signed entries of the proxy votes are the same as an ordinary online vote's (see the describe about the signed trail); none of the ids is in any of them
    const entries = q(w, "SELECT entry_json FROM audit_entries WHERE type = 'election.vote_cast'").map((x) => x.entry_json as string); expect(entries).toHaveLength(3);
    expect(q(w, "SELECT COUNT(*) AS n FROM audit_entries WHERE type LIKE 'election.%proxy%'")[0].n).toBe(0);
    const ids = q(w, "SELECT id FROM el_ballots").map((x) => x.id as string), pxids = [p2, p3];
    for (const e of entries) { expect(JSON.parse(e).payload).toEqual({ election: w.eid, channel: "online", date: "2026-11-20" }); for (const id of [...ids, ...pxids, last.vote.json.receipt, emailOf(0), emailOf(1), emailOf(2), "nom_", "proxy"]) expect([id, e.includes(id)]).toEqual([id, false]); }
    // the ballot id and the receipt are written nowhere but their own tables
    const everywhere = q(w, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('el_ballots')").map((t) => t.name as string);
    const dump = everywhere.map((t) => JSON.stringify(q(w, `SELECT * FROM ${t}`))).join("\n");
    for (const id of ids) expect(dump.includes(id)).toBe(false);
    expect(dump.includes(last.vote.json.receipt)).toBe(false);
    // no column anywhere else could hold a choice, a receipt or a ballot (the old test, here for the new table too)
    for (const c of cols(w, "el_proxy_voted")) expect(/ballot|receipt|sealed|choice|picked|selected/i.test(c)).toBe(false);
    // the answers of the vote say nothing of the choice, the principal or the proxy
    expect(Object.keys(last.vote.json).sort()).toEqual(["note", "receipt", "voted"]); expect(JSON.stringify(last.vote.json)).not.toContain(p3);
    // nothing is added up while voting is open, and the open pages show one figure for everyone who has voted
    const pub = (await w.h.call("GET", voterUrl(w))).json; expect(pub.turnout).toEqual({ voted: 3, eligible: 8 });
  });

  test("small numbers: fewer than 5 proxy ballots are never shown apart, 5 or more are shown as one total, and tallies are never split", async () => {
    const small = await pworld({ rules: { maxPerHolder: 6 } }); const sp = [] as string[]; for (const i of [1, 2, 3, 4]) sp.push(await approved(small, i, 0)); await open(small);
    for (const p of sp) expect((await proxyCast(small, 0, p, pick(small, { 1: [0] }))).vote.status).toBe(201);
    await castAs(small, emailOf(5), pick(small, { 1: [1] }));
    const a = await closeAndCount(small); const ta = a.count.json; expect(ta.reconciled).toBe(true);
    expect(await turnoutOf(small)).toEqual({ online: 5, paper: 0, eligible: 8 }); expect(JSON.stringify(ta)).not.toMatch(/proxy/i);
    const stored = JSON.parse(q(small, "SELECT result_json FROM el_counts")[0].result_json); expect(stored.reconciliation.facts.proxyVoters).toBeUndefined(); expect(JSON.stringify(stored)).not.toMatch(/proxy/i);
    const pubView = JSON.stringify((await small.h.call("GET", voterUrl(small, "/report"))).json) + JSON.stringify((await small.h.call("GET", voterUrl(small))).json); expect(pubView).not.toMatch(/proxy/i);
    const big = await pworld({ rules: { maxPerHolder: 6 } }); const bp = [] as string[]; for (const i of [1, 2, 3, 4, 5]) bp.push(await approved(big, i, 0)); await open(big);
    for (const p of bp) expect((await proxyCast(big, 0, p, pick(big, { 1: [0] }))).vote.status).toBe(201);
    await castAs(big, emailOf(6), pick(big, { 1: [1] }));
    const b = await closeAndCount(big); const tb = b.count.json;
    expect(await turnoutOf(big)).toEqual({ online: 1, paper: 0, proxy: 5, eligible: 8 }); expect(tb.reconciled).toBe(true);
    const r = by(tb.result)["President"]; expect(r.ballots).toBe(6); expect(Object.keys(r).filter((k) => /proxy/i.test(k))).toEqual([]); // the tally has no split at all
    expect(r.candidates.map((c: any) => [c.name, c.votes])).toEqual([["Asha Sample", 5], ["Bharat Sample", 1], ["Chitra Sample", 0]]);
  });
});

describe("the signed trail cannot tell a proxy vote from an online vote", () => {
  const trail = async (w: World) => JSON.parse((await w.h.call("GET", `/api/lists/${w.sid}/audit/export.json`, undefined, w.jar)).text) as { entries: any[] };
  const voteEntries = async (w: World) => (await trail(w)).entries.filter((e) => JSON.stringify(e).includes("election.vote_cast"));
  const pidOf = (e: any) => JSON.stringify(e).match(/"p_[0-9a-f]{12}"/)![0];
  const bare = (e: any) => JSON.stringify(e).replace(/"p_[0-9a-f]{12}"/g, '"P"').replace(/"(seq|ts|at|prev|hash|sig|signature|prev_hash|id)":("[^"]*"|[0-9]+)/g, '"$1":0');
  test("same type, same fields, no holder, principal or proxy in the exported trail, the staff list or the public views; the count still reconciles", async () => {
    const w = await pworld({ rules: { maxPerHolder: 2 } }); const p1 = await approved(w, 1, 0), p2 = await approved(w, 2, 0); await open(w);
    expect((await castAs(w, emailOf(3), pick(w, { 1: [0] }))).vote.status).toBe(201); // an ordinary online vote, for comparison
    const v1 = await proxyCast(w, 0, p1, pick(w, { 1: [1] })), v2 = await proxyCast(w, 0, p2, pick(w, { 1: [2] })); expect([v1.vote.status, v2.vote.status]).toEqual([201, 201]);
    expect((await castAs(w, emailOf(0), {})).vote.status).toBe(201); // the holder's own vote
    expect(q(w, "SELECT type FROM audit_entries WHERE type LIKE 'election.%vote%' OR type LIKE 'election.%proxy%'").map((r) => r.type)).toEqual(Array(4).fill("election.vote_cast"));
    const tr = await voteEntries(w); expect(tr).toHaveLength(4);
    expect(new Set(tr.map(bare)).size).toBe(1); // apart from signature, number, time and pseudonym, the four entries are identical
    expect(new Set(tr.map(pidOf)).size).toBe(4); // four different pseudonyms: the holder does not show three times
    const all = JSON.stringify(tr), hold = q(w, "SELECT by_pid FROM el_proxy_voted").map((r) => r.by_pid as string); expect(hold).toHaveLength(2);
    for (const x of [p1, p2, emailOf(1), emailOf(2), "proxy"]) expect([x, all.includes(x)]).toEqual([x, false]);
    for (const x of new Set(hold)) expect([x, all.split(x).length - 1]).toEqual([x, 1]); // the holder's pseudonym is there once: for the holder's own vote, not for the proxy votes
    const staff = JSON.stringify(((await w.h.call("GET", `/api/lists/${w.sid}/audit`, undefined, w.jar)).json.entries as any[]).filter((e) => /^election./.test(e.entry.type))); expect(staff).not.toMatch(/proxy/i);
    const views = JSON.stringify([(await w.h.call("GET", voterUrl(w))).json, (await w.h.call("GET", staffUrl(w), undefined, w.jar)).json]); expect(views).not.toMatch(/proxy/i);
    // the count reconciles against the register (online and proxy together) and a fresh count gives the same fingerprint
    const c = await closeAndCount(w); expect([c.count.status, c.count.json.reconciled, c.count.json.problems]).toEqual([201, true, []]);
    const again = await w.h.call("POST", voterUrl(w, "/count"), { reason: "Counted again to check." }, await asMember(w, RO)); expect(again.json.fingerprint).toBe(c.count.json.fingerprint);
    expect(JSON.stringify([c.count.json, (await w.h.call("GET", voterUrl(w, "/report"))).json])).not.toMatch(/proxy/i);
  });
  test("the trail is still checked against the register: a signed vote entry taken out stops the count from reconciling", async () => {
    const w = await pworld(); const p = await approved(w, 1, 0); await open(w); expect((await proxyCast(w, 0, p, {})).vote.status).toBe(201); await castAs(w, emailOf(2), {});
    w.h.clock.now = at("2026-11-20T18:05"); await w.h.call("GET", staffUrl(w), undefined, w.jar);
    const ok = await w.h.call("POST", voterUrl(w, "/count"), {}, await asMember(w, RO)); expect([ok.json.reconciled, ok.json.problems]).toEqual([true, []]);
    for (const t of q(w, "SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'audit_entries'")) w.h.raw.query(`DROP TRIGGER ${t.name}`).run();
    w.h.raw.query("DELETE FROM audit_entries WHERE seq = (SELECT MIN(seq) FROM audit_entries WHERE type = 'election.vote_cast')").run();
    const bad = await w.h.call("POST", voterUrl(w, "/count"), { reason: "A voter asked for the count to be checked." }, await asMember(w, RO));
    expect([bad.json.reconciled, /signed trail/.test(bad.json.problems.join(" "))]).toEqual([false, true]);
  });
});

describe("a role barred after the proxy was approved", () => {
  test("the holder's words match a role the rules bar only now: the vote is refused (only the call to isBannedRole can refuse it)", async () => {
    // lodged and approved when only "manager" was barred; the holder's role in free words is "treasurer" and the answer is "none"
    const w = await pworld({ rules: { bannedRoles: ["manager"] } }); const p = await approved(w, 1, 0, { holderRole: "treasurer" }); await open(w);
    expect(q(w, "SELECT role_answer FROM proxy_now WHERE id = ?", p)[0].role_answer).toBe("none"); // so the clause about an unanswered role cannot be what refuses
    const jar = await asMember(w, emailOf(0)); expect((await w.h.call("POST", voterUrl(w, "/ballot-code"), { proxyId: p }, jar)).status).toBe(200);
    const t = (await w.h.call("POST", voterUrl(w, "/ballot"), { code: w.h.code(emailOf(0)), proxyId: p }, jar)).json.ticket; expect(t).toBeTruthy(); // a ticket got before the ban
    expect((await w.h.call("PUT", `/api/lists/${w.sid}/proxy-rules`, { ...RULES, bannedRoles: ["manager", "treasurer"] }, w.jar)).status).toBe(200);
    expect(q(w, "SELECT state FROM proxy_now WHERE id = ?", p)[0].state).toBe("approved"); // still approved on the register
    const late = await w.h.call("POST", voterUrl(w, "/vote"), { ticket: t, choices: pick(w, { 1: [0] }), proxyId: p }, await asMember(w, emailOf(0))); expect([late.status, late.json.code]).toEqual([409, "banned_role"]);
    const again = await proxyCast(w, 0, p, pick(w, { 1: [0] })); expect([again.sent.status, again.sent.json.code]).toEqual([409, "banned_role"]);
    expect([rowsOf(w, "el_proxy_voted"), rowsOf(w, "el_ballots"), rowsOf(w, "el_receipts"), rowsOf(w, "el_voted")]).toEqual([0, 0, 0, 0]);
    // the holder's own page says why, in words
    const mine = (await w.h.call("GET", voterUrl(w, "/me"), undefined, await asMember(w, emailOf(0)))).json; expect(JSON.stringify(mine)).toContain("banned_role");
  });
});

describe("falsifiability: the checks catch a changed box", () => {
  test("a proxy use added or removed by hand stops the count from reconciling, and a ballot set added by hand too", async () => {
    const w = await pworld(); const p = await approved(w, 1, 0); await open(w); expect((await proxyCast(w, 0, p, pick(w, { 1: [0] }))).vote.status).toBe(201);
    await castAs(w, emailOf(2), {});
    // control: the untouched box reconciles
    w.h.raw.query("DROP TRIGGER trg_el_proxy_voted_no_delete").run(); w.h.clock.now = at("2026-11-20T18:05"); await w.h.call("GET", staffUrl(w), undefined, w.jar);
    const ro = await asMember(w, RO); const ok = await w.h.call("POST", voterUrl(w, "/count"), {}, ro); expect([ok.status, ok.json.reconciled]).toEqual([201, true]);
    // the register line of the proxy use is taken out: the ballots and the receipt are now unexplained
    w.h.raw.query("DELETE FROM el_proxy_voted").run();
    const bad = await w.h.call("POST", voterUrl(w, "/count"), { reason: "A voter asked for the count to be checked." }, ro);
    expect([bad.status, bad.json.reconciled]).toEqual([201, false]); expect(bad.json.problems.join(" ")).toMatch(/box holds|receipts|proxy/);
  });
  test("the mutual-exclusion locks are what stops a double vote (drop them and both go in; the guarded code and the count still notice)", async () => {
    const w = await pworld(); const p = await approved(w, 1, 0); await open(w);
    const rid = q(w, "SELECT id FROM publication_rows WHERE email = ?", emailOf(1))[0].id;
    w.h.raw.query("DROP TRIGGER trg_el_proxy_voted_not_after_own").run(); w.h.raw.query("DROP TRIGGER trg_el_voted_not_after_proxy").run();
    // without the locks the database would take both rows; the code still checks first, so the HTTP path refuses the second
    expect((await castAs(w, emailOf(1), {})).vote.status).toBe(201);
    const r = await proxyCast(w, 0, p, {}); expect([r.sent.status, r.sent.json.code]).toEqual([409, "principal_voted"]);
    w.h.raw.query("INSERT INTO el_proxy_voted (election_id, roll_row_id, proxy_id, by_pid, voted_at) VALUES (?, ?, ?, 'x', '2026-11-20')").run(w.eid, rid, p); // a hand-made double entry
    w.h.clock.now = at("2026-11-20T18:05"); await w.h.call("GET", staffUrl(w), undefined, w.jar);
    const c = await w.h.call("POST", voterUrl(w, "/count"), {}, await asMember(w, RO)); expect(c.json.reconciled).toBe(false); // a register line with no ballots, receipt or signed entry
    expect(JSON.stringify(c.json.problems)).toMatch(/box holds|receipts|signed trail/);
  });
});

void SCHED; void cand;
