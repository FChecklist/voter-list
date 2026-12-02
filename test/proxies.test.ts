// Proxy register (VL-3), through the real handler, the real migrations on SQLite and a fake clock.
// Cases: the cap per holder, a proxy that has run out, a late lodging, a barred role, revoke then appoint again, who may see what, the snapshot field proxyFor, and lists frozen before this change.
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { migrate } from "../src/db-sqlite";
import { verifySnapshot } from "../src/checks";
import { enrolVoter, makeHarness, newList, waiting, type Harness, type Jar } from "./harness";

const pdf = (tag = "form") => btoa("%PDF-1.4 proxy " + tag + " 0123456789");
const DAY = 86_400_000, HOUR = 3_600_000;
const schemaV1 = JSON.parse(readFileSync("docs/snapshot-v1.json", "utf8"));
const schemaV2 = JSON.parse(readFileSync("docs/snapshot-v2.json", "utf8"));
/** a small JSON Schema checker: just the parts the snapshot schemas use */
function check(v: any, s: any, at = "$"): string[] {
  const out: string[] = [];
  if ("const" in s && v !== s.const) return [`${at}: expected ${JSON.stringify(s.const)}`];
  if (s.enum && !s.enum.includes(v)) return [`${at}: not one of ${JSON.stringify(s.enum)}`];
  if (s.type) { const types: string[] = Array.isArray(s.type) ? s.type : [s.type]; const t = v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v; if (!types.includes(t) && !(t === "integer" && types.includes("number"))) return [`${at}: type ${t}`]; }
  if (typeof v === "string") { if (s.pattern && !new RegExp(s.pattern).test(v)) out.push(`${at}: pattern`); if (s.minLength && v.length < s.minLength) out.push(`${at}: too short`); }
  if (Array.isArray(v) && s.items) v.forEach((x, i) => out.push(...check(x, s.items, `${at}[${i}]`)));
  if (v && typeof v === "object" && !Array.isArray(v) && s.properties) {
    for (const k of s.required ?? []) if (!(k in v)) out.push(`${at}.${k}: missing`);
    for (const k of Object.keys(v)) { if (s.properties[k]) out.push(...check(v[k], s.properties[k], `${at}.${k}`)); else if (s.additionalProperties === false) out.push(`${at}.${k}: not in the contract`); }
  }
  return out;
}

const RULES = { maxPerHolder: 1, expiryDays: 30, lodgeHours: 24, bannedRoles: ["manager", "developer", "employee", "board"], formRequired: true, countInQuorum: true, separateBallots: false, clause: "Bylaw 14 (made up for the test)" };
const VOTERS = ["p1", "p2", "p3", "p4", "h1", "h2"].map((n, i) => ({ email: `${n}@sample.example`, unit: `${i < 4 ? "A" : "B"}-10${i + 1}`, name: `${n.toUpperCase()} Sample`, mobile: `90000007${10 + i}` }));
const E = (n: string) => `${n}@sample.example`;

/** a frozen list of six people, an Organizer, a co-organizer, and one noticed meeting ten days away */
async function world(o: { rules?: Record<string, unknown> | null; meetingIn?: number } = {}) {
  const h = await makeHarness();
  const { jar, sid, slug } = await newList(h);
  for (const v of VOTERS) await enrolVoter(h, slug, v.email, { unit: v.unit, name: v.name, mobile: v.mobile });
  await h.call("POST", `/api/lists/${sid}/team`, { email: "host1@sample.example" }, jar);
  const hostJar = await h.staff("host1@sample.example");
  const ok = await h.call("POST", `/api/lists/${sid}/records/decide`, { items: await waiting(h, sid, hostJar), decision: "approve" }, hostJar); if (ok.status !== 200) throw new Error(ok.text);
  const f = await h.call("POST", `/api/lists/${sid}/publish/frozen`, { eventName: "Annual general meeting", eventType: "meeting", confirm: "FREEZE", closeNow: true, ackWarnings: true, ackPending: true }, jar); if (f.status !== 201) throw new Error("freeze: " + f.text);
  const meeting = (id: string, inMs: number, status = "noticed") => h.raw.query("INSERT INTO mtg_meetings (id, society_id, number, title, meeting_type, starts_at, place, mode, status, visibility, created_by, created_at) VALUES (?, ?, ?, ?, 'annual', ?, '', 'in_person', ?, 'private', 'p_x', ?)").run(id, sid, Number(id.replace(/\D/g, "") || 1), "Annual general meeting " + id, h.clock.now + inMs, status, h.clock.now);
  meeting("m1", o.meetingIn ?? 10 * DAY);
  if (o.rules !== null) { const r = await h.call("PUT", `/api/lists/${sid}/proxy-rules`, { ...RULES, ...(o.rules ?? {}) }, jar); if (r.status !== 200) throw new Error("rules: " + r.text); }
  const key = (await h.call("GET", "/api/public-key")).json.publicKey as string;
  const voterJar: Record<string, { jar: Jar; at: number }> = {};
  const as = async (n: string) => { const c = voterJar[n]; if (c && h.clock.now - c.at < 2 * HOUR) return c.jar; const jar = await h.member(slug, E(n)); voterJar[n] = { jar, at: h.clock.now }; return jar; }; // a sign-in lasts hours, so a test that moves the clock days signs in again
  const today = "2026-11-11";
  /** lodge a proxy as a voter */
  const lodge = async (principal: string, holder: string, extra: Record<string, unknown> = {}) => h.call("POST", `/api/v/${slug}/proxies`, { scopeKind: "meeting", scopeId: "m1", holderEmail: E(holder), holderRole: "", holderRoleChoice: "none", appointedOn: today, filename: "form.pdf", mime: "application/pdf", base64: pdf(principal), ...extra }, await as(principal));
  const decide = (pid: string, decision: "approve" | "send_back", reason = "", j: Jar = jar, roleCheck: unknown = "not_barred") => h.call("POST", `/api/lists/${sid}/proxies/${pid}/decide`, { decision, reason, ...(roleCheck === null ? {} : { roleCheck }) }, j); // roleCheck null = the Organizer gave no answer
  const snap = (asOf: string, q = "", j: Jar = jar) => h.call("GET", `/api/v/${slug}/snapshot?asOf=${asOf}${q}`, undefined, j);
  /** the snapshot that names the meeting: the only one that carries proxy data (version 2) */
  const snapP = (asOf: string, event = "m1", j: Jar = jar) => snap(asOf, `&proxyEvent=${event}`, j);
  const approved = async (principal: string, holder: string, extra: Record<string, unknown> = {}) => { const l = await lodge(principal, holder, extra); if (l.status !== 201) throw new Error("lodge: " + l.text); const d = await decide(l.json.id, "approve"); if (d.status !== 200) throw new Error("approve: " + d.text); return l.json.id as string; };
  return { h, jar, hostJar, sid, slug, key, as, lodge, decide, snap, snapP, approved, meeting, today };
}
const holderLine = (s: any, n: string) => s.people.find((p: any) => p.emailId === E(n));
const dayAfter = (w: { h: Harness }, days: number) => new Date(w.h.clock.now + days * DAY).toISOString().slice(0, 10);

describe("VL-3 proxy register: the rules come from the Organizer, never from the code", () => {
  test("nothing can be lodged until the Organizer sets the rules; a co-organizer cannot set them; a missing value is named, not filled in", async () => {
    const w = await world({ rules: null });
    const none = await w.lodge("p1", "h1"); expect([none.status, none.json.code]).toEqual([409, "no_rules"]);
    expect((await w.h.call("GET", `/api/v/${w.slug}/proxies`, undefined, await w.as("p1"))).json).toMatchObject({ open: false, rules: null, events: [] });
    const host = await w.h.call("PUT", `/api/lists/${w.sid}/proxy-rules`, RULES, w.hostJar); expect([host.status, host.json.code]).toEqual([403, "forbidden"]);
    const part = await w.h.call("PUT", `/api/lists/${w.sid}/proxy-rules`, { maxPerHolder: 2, clause: "x clause" }, w.jar);
    expect([part.status, part.json.code]).toEqual([400, "rules_missing"]);
    for (const word of ["days after signing", "hours before the event", "roles that may not hold"]) expect(part.json.error).toContain(word);
    expect((await w.h.call("GET", `/api/lists/${w.sid}/proxy-rules`, undefined, w.jar)).json.set).toBe(false); // nothing was stored
    const noSource = await w.h.call("PUT", `/api/lists/${w.sid}/proxy-rules`, { ...RULES, clause: "" }, w.jar); expect([noSource.status, noSource.json.code]).toEqual([400, "rules_source"]);
    const noConf = await w.h.call("PUT", `/api/lists/${w.sid}/proxy-rules`, { ...RULES, clause: "", sourceUrl: "https://example.org/pack" }, w.jar); expect([noConf.status, noConf.json.code]).toEqual([400, "rules_confidence"]);
    // a rule pack's own proxy_* names are accepted as they are, with their source and confidence
    const pack = await w.h.call("PUT", `/api/lists/${w.sid}/proxy-rules`, { proxy_max_per_holder: 2, proxy_expiry_days: 90, proxy_lodge_hours: 48, proxy_banned_roles: ["Manager"], proxy_form_required: false, proxy_count_in_quorum: true, proxy_separate_ballots: true, sourceUrl: "https://example.org/pack", confidence: "medium" }, w.jar);
    expect(pack.status).toBe(200); expect(pack.json.rules).toMatchObject({ maxPerHolder: 2, expiryDays: 90, lodgeHours: 48, bannedRoles: ["manager"], formRequired: false, separateBallots: true, confidence: "medium" });
    expect((await w.lodge("p1", "h1", { base64: "" })).status).toBe(201); // the form is not required under these rules
  });
});

describe("VL-3 proxy register: the limits", () => {
  test("cap per holder: the second person cannot name a holder who is full; a bigger cap lets the next one in; the database says the same", async () => {
    const w = await world({ rules: { maxPerHolder: 1 } });
    expect((await w.lodge("p1", "h1")).status).toBe(201);
    const full = await w.lodge("p2", "h1"); expect([full.status, full.json.code]).toEqual([409, "holder_unavailable"]);
    expect((await w.lodge("p2", "h2")).status).toBe(201); // another holder is fine
    await w.h.call("PUT", `/api/lists/${w.sid}/proxy-rules`, { ...RULES, maxPerHolder: 2 }, w.jar);
    expect((await w.lodge("p3", "h1")).status).toBe(201);
    const third = await w.lodge("p4", "h1"); expect([third.status, third.json.code]).toEqual([409, "holder_unavailable"]);
    // the database itself refuses a row that gets past the code (two requests at the same moment)
    const insert = () => w.h.raw.query("INSERT INTO proxies (id, society_id, scope_kind, scope_id, principal_email, principal_unit, holder_email, holder_role, appointed_on, expires_on, lodged_at, event_at) VALUES ('px_raw', ?, 'meeting', 'm1', ?, 'A-104', ?, '', ?, ?, 1, 2)").run(w.sid, E("p4"), E("h1"), w.today, dayAfter(w, 30));
    expect(insert).toThrow(/cannot take a proxy for this one/);
    // approving cannot go over the cap either: lower the cap after two were lodged, then approve both
    const list = (await w.h.call("GET", `/api/lists/${w.sid}/proxies`, undefined, w.jar)).json.proxies as any[];
    const toH1 = list.filter((p) => p.holderEmail === E("h1"));
    expect(toH1).toHaveLength(2);
    await w.h.call("PUT", `/api/lists/${w.sid}/proxy-rules`, { ...RULES, maxPerHolder: 1 }, w.jar);
    expect((await w.decide(toH1[0].id, "approve")).status).toBe(200);
    const over = await w.decide(toH1[1].id, "approve"); expect([over.status, over.json.code]).toEqual([409, "cap_full"]);
  });

  test("a proxy that has run out cannot be lodged, shows as expired, and is ignored by the snapshot after its last day", async () => {
    const w = await world({ rules: { expiryDays: 30 }, meetingIn: DAY }); // the meeting is tomorrow, so a proxy whose last day is tomorrow still reaches it
    const old = await w.lodge("p1", "h1", { appointedOn: dayAfter(w, -31) }); expect([old.status, old.json.code]).toEqual([409, "run_out"]);
    const future = await w.lodge("p1", "h1", { appointedOn: dayAfter(w, 1) }); expect([future.status, future.json.code]).toEqual([400, "bad_date"]);
    const junk = await w.lodge("p1", "h1", { appointedOn: "2026-02-30" }); expect(junk.json.code).toBe("bad_date");
    const pid = await w.approved("p1", "h1", { appointedOn: dayAfter(w, -29) }); // runs out after day 1 from today (29 + 1 = 30)
    const last = dayAfter(w, 1), after = dayAfter(w, 2);
    expect((await w.h.call("GET", `/api/lists/${w.sid}/proxies`, undefined, w.jar)).json.proxies[0]).toMatchObject({ id: pid, state: "approved", expiresOn: last });
    expect(holderLine((await w.snapP(w.today)).json, "h1").proxyFor).toBe(E("p1"));
    expect(holderLine((await w.snapP(last)).json, "h1").proxyFor).toBe(E("p1")); // the last day still counts
    const gone = (await w.snapP(after)).json; expect(holderLine(gone, "h1").proxyFor).toBeNull(); // the day after it does not
    expect(gone.people.every((p: any) => p.proxyFor === null)).toBe(true);
    w.h.clock.now += 3 * DAY; // the page shows it as run out
    expect((await w.h.call("GET", `/api/lists/${w.sid}/proxies`, undefined, w.jar)).json).toMatchObject({ proxies: [{ id: pid, state: "expired", stateText: "Run out" }], counts: { expired: 1, approved: 0 } });
    // a waiting proxy that runs out cannot be approved
    const w2 = await world({ rules: { expiryDays: 30 }, meetingIn: DAY });
    const l = await w2.lodge("p1", "h1", { appointedOn: dayAfter(w2, -29) }); expect(l.status).toBe(201);
    w2.h.clock.now += 3 * DAY;
    const d = await w2.decide(l.json.id, "approve"); expect([d.status, d.json.code]).toEqual([409, "run_out"]);
  });

  test("late lodging is refused: the deadline is the hours before the event, and exactly on the deadline is still in time", async () => {
    const w = await world({ rules: { lodgeHours: 48 }, meetingIn: 40 * HOUR }); // starts in 40 hours: the deadline was 8 hours ago
    const late = await w.lodge("p1", "h1"); expect([late.status, late.json.code]).toEqual([409, "late"]);
    expect(late.json.error).toContain("deadline");
    const mine = (await w.h.call("GET", `/api/v/${w.slug}/proxies`, undefined, await w.as("p1"))).json; expect(mine.events).toEqual([]); // the page does not offer it either
    w.meeting("m2", 60 * HOUR); // starts in 60 hours: 12 hours to go until the deadline
    expect((await w.lodge("p1", "h1", { scopeId: "m2" })).status).toBe(201);
    w.meeting("m3", 48 * HOUR); // the deadline is exactly now
    expect((await w.lodge("p2", "h2", { scopeId: "m3" })).status).toBe(201);
    w.meeting("m4", 48 * HOUR - 1); // one millisecond late
    expect((await w.lodge("p3", "h2", { scopeId: "m4" })).json.code).toBe("late");
    // a closed or unknown meeting is refused too
    w.meeting("m5", 10 * DAY, "closed"); expect((await w.lodge("p4", "h2", { scopeId: "m5" })).json.code).toBe("scope_over");
    expect((await w.lodge("p4", "h2", { scopeId: "nope" })).json.code).toBe("scope_gone");
    expect((await w.lodge("p4", "h2", { scopeKind: "party" })).json.code).toBe("bad_scope");
  });

  test("a barred role is refused (whole words, any case), also again at approval if the rules changed, and a form is needed when the rules say so", async () => {
    const w = await world();
    for (const role of ["Manager", "association MANAGER", "developer", "Board member", "employee"]) { const r = await w.lodge("p1", "h1", { holderRole: role }); expect([role, r.status, r.json.code]).toEqual([role, 409, "banned_role"]); }
    expect((await w.lodge("p1", "h1", { holderRole: "neighbour" })).status).toBe(201); // not on the list of barred roles
    expect((await w.lodge("p2", "h2", { holderRole: "boarding school teacher" })).status).toBe(201); // "board" is a word, not a prefix
    const noForm = await w.lodge("p3", "h2", { base64: "" }); expect([noForm.status, noForm.json.code]).toEqual([400, "need_form"]);
    const badForm = await w.lodge("p3", "h2", { base64: btoa("<html>not a pdf at all</html>") }); expect(badForm.status).toBe(400);
    const own = await w.lodge("p3", "p3"); expect([own.status, own.json.code]).toEqual([400, "own_holder"]);
    expect((await w.lodge("p3", "h2", { holderEmail: "not an address" })).json.code).toBe("bad_holder");
    // the rules change after the lodging: approval reads the rules as they are now
    const list = (await w.h.call("GET", `/api/lists/${w.sid}/proxies`, undefined, w.jar)).json.proxies as any[];
    await w.h.call("PUT", `/api/lists/${w.sid}/proxy-rules`, { ...RULES, bannedRoles: ["neighbour"] }, w.jar);
    const stale = list.find((p) => p.holderRole === "neighbour");
    const d = await w.decide(stale.id, "approve"); expect([d.status, d.json.code]).toEqual([409, "banned_role"]);
  });

  test("a person who is not on the approved list, or may not vote, cannot appoint; a waiting record has nothing to hand over", async () => {
    const w = await world();
    const stranger = await w.h.member(w.slug, "stranger@sample.example");
    const r = await w.h.call("POST", `/api/v/${w.slug}/proxies`, { scopeKind: "meeting", scopeId: "m1", holderEmail: E("h1"), appointedOn: w.today, filename: "f.pdf", mime: "application/pdf", base64: pdf() }, stranger);
    expect([r.status, r.json.code]).toEqual([409, "not_on_list"]);
    w.h.raw.query("UPDATE voters SET can_vote = 0 WHERE email = ?").run(E("p2"));
    expect((await w.lodge("p2", "h1")).json.code).toBe("cannot_vote");
  });
});

describe("VL-3 proxy register: revoke, approve, send back, and appoint again", () => {
  test("revoke then re-appoint: one live proxy at a time; revoking is a new row; the old row stays; the snapshot follows the dates", async () => {
    const w = await world();
    const first = await w.approved("p1", "h1");
    const again = await w.lodge("p1", "h2"); expect([again.status, again.json.code]).toEqual([409, "already_have"]); // one live proxy per person
    expect(holderLine((await w.snapP(w.today)).json, "h1").proxyFor).toBe(E("p1"));
    const rows = () => w.h.raw.query("SELECT kind, actor_role FROM proxy_events WHERE proxy_id = ? ORDER BY id").all(first) as Array<{ kind: string; actor_role: string }>;
    expect(rows().map((x) => x.kind)).toEqual(["approved"]);
    w.h.clock.now += 2 * DAY;
    const rv = await w.h.call("POST", `/api/v/${w.slug}/proxies/${first}/revoke`, { reason: "I will go myself" }, await w.h.member(w.slug, E("p1"))); // a new sign-in: the old one ended with the two days
    expect(rv.status).toBe(200); expect(rv.json.state).toBe("revoked");
    expect(rows()).toEqual([{ kind: "approved", actor_role: "organizer" }, { kind: "revoked", actor_role: "principal" }]); // appended, nothing edited
    expect(w.h.raw.query("SELECT COUNT(*) AS n FROM proxies WHERE id = ?").get(first)).toEqual({ n: 1 }); // the appointment itself is still there
    const twice = await w.h.call("POST", `/api/v/${w.slug}/proxies/${first}/revoke`, {}, await w.h.member(w.slug, E("p1"))); expect([twice.status, twice.json.code]).toEqual([409, "decided"]);
    // appoint again, someone else; the first holder is free again, and the old row does not count against the cap
    const second = await w.approved("p1", "h2", { appointedOn: dayAfter(w, 0) });
    expect(second).not.toBe(first);
    expect((await w.lodge("p2", "h1")).status).toBe(201); // h1 is free: the revoked one does not use the cap
    const s = (await w.snapP(dayAfter(w, 3))).json;
    expect(holderLine(s, "h1").proxyFor).toBeNull(); expect(holderLine(s, "h2").proxyFor).toBe(E("p1"));
    // the snapshot for a date before the revocation still shows the first one (the register is read as of the date asked for)
    expect(holderLine((await w.snapP(w.today)).json, "h1").proxyFor).toBe(E("p1"));
    // the rows cannot be edited or deleted, whatever the code does
    expect(() => w.h.raw.query("UPDATE proxies SET holder_email = 'x@sample.example' WHERE id = ?").run(first)).toThrow(/append-only/);
    expect(() => w.h.raw.query("DELETE FROM proxy_events WHERE proxy_id = ?").run(first)).toThrow(/append-only/);
    expect(() => w.h.raw.query("UPDATE proxy_events SET kind = 'approved' WHERE proxy_id = ?").run(first)).toThrow(/append-only/);
    expect(() => w.h.raw.query("INSERT INTO proxy_events (society_id, proxy_id, ts, kind, actor_email, actor_role) VALUES (?, ?, 1, 'approved', 'x', 'organizer')").run(w.sid, first)).toThrow(/already been decided/); // a revoked proxy never comes back
  });

  test("approve and send back follow the records: a reason is needed, a co-organizer cannot decide, a decided proxy is not decided twice, and a sent-back proxy is not on the snapshot", async () => {
    const w = await world();
    const a = (await w.lodge("p1", "h1")).json.id, b = (await w.lodge("p2", "h2")).json.id;
    const sentBack0 = await w.decide(b, "send_back", ""); expect([sentBack0.status, sentBack0.json.code]).toEqual([400, "need_reason"]);
    expect((await w.decide(a, "approve", "", w.hostJar)).status).toBe(403); // a co-organizer
    expect((await w.decide(a, "maybe" as never)).json.code).toBe("bad_decision");
    expect((await w.decide(b, "send_back", "The signature is missing on the form")).json).toMatchObject({ state: "sent_back", reason: "The signature is missing on the form" });
    expect((await w.decide(a, "approve")).json).toMatchObject({ state: "approved" });
    expect((await w.decide(a, "approve")).json.code).toBe("decided");
    expect((await w.decide(b, "approve")).json.code).toBe("decided");
    const mine = (await w.h.call("GET", `/api/v/${w.slug}/proxies`, undefined, await w.as("p2"))).json.made[0]; expect(mine).toMatchObject({ state: "sent_back", reason: "The signature is missing on the form" }); // the person reads why
    const s = (await w.snapP(w.today)).json;
    expect(holderLine(s, "h1").proxyFor).toBe(E("p1")); expect(holderLine(s, "h2").proxyFor).toBeNull();
    // a sent-back proxy frees the person to lodge a new one
    expect((await w.lodge("p2", "h2")).status).toBe(201);
  });

  test("the Organizer can revoke with a reason (for example on a written request); it is a new row and the proxy leaves the snapshot", async () => {
    const w = await world();
    const pid = await w.approved("p1", "h1");
    expect((await w.h.call("POST", `/api/lists/${w.sid}/proxies/${pid}/revoke`, {}, w.jar)).json.code).toBe("need_reason");
    expect((await w.h.call("POST", `/api/lists/${w.sid}/proxies/${pid}/revoke`, { reason: "Asked in writing" }, w.hostJar)).status).toBe(403);
    w.h.clock.now += DAY;
    const r = await w.h.call("POST", `/api/lists/${w.sid}/proxies/${pid}/revoke`, { reason: "Asked in writing" }, w.jar); expect(r.json).toMatchObject({ state: "revoked", reason: "Asked in writing" });
    expect(holderLine((await w.snapP(dayAfter(w, 0))).json, "h1").proxyFor).toBeNull();
  });
});

describe("VL-3 proxy register: who can see what", () => {
  test("the form is personal data: only the Organizer and the person who appointed can open it; everyone else is refused and nothing is shown", async () => {
    const w = await world();
    const pid = await w.approved("p1", "h1");
    const url = `/api/v/${w.slug}/proxies/${pid}/form`, staffUrl = `/api/lists/${w.sid}/proxies/${pid}/form`;
    const own = await w.h.call("GET", url, undefined, await w.as("p1")); expect(own.status).toBe(200); expect(own.text.startsWith("%PDF")).toBe(true);
    const org = await w.h.call("GET", staffUrl, undefined, w.jar); expect(org.status).toBe(200); expect(org.text.startsWith("%PDF")).toBe(true);
    // the holder, another voter, a signed-out visitor, a co-organizer, a voter on the staff address, an Organizer of another list
    const holder = await w.h.call("GET", url, undefined, await w.as("h1")); expect([holder.status, holder.json.code]).toEqual([404, "not_found"]);
    expect((await w.h.call("GET", url, undefined, await w.as("p2"))).status).toBe(404);
    expect((await w.h.call("GET", url, undefined, {})).status).toBe(401);
    const host = await w.h.call("GET", staffUrl, undefined, w.hostJar); expect([host.status, host.json.code]).toEqual([403, "forbidden"]);
    expect((await w.h.call("GET", staffUrl, undefined, await w.as("p1"))).status).toBe(401); // a voter's sign-in is not a staff sign-in
    expect((await w.h.call("GET", staffUrl, undefined, {})).status).toBe(401);
    const other = await w.h.staff("another.organizer@sample.example");
    await w.h.call("POST", "/api/lists", { name: "Other Association", kind: "RWA", country: "India", state: "Karnataka", ruleCode: 4 }, other);
    expect((await w.h.call("GET", staffUrl, undefined, other)).status).toBe(404);
    for (const r of [holder, host]) expect(r.text).not.toContain("%PDF");
    // the Organizer's opening is one signed audit line with ids only, no email address and no name
    const lines = w.h.raw.query("SELECT entry_json FROM audit_entries WHERE type = 'proxy.form_opened'").all() as Array<{ entry_json: string }>;
    expect(lines).toHaveLength(1); expect(lines[0]!.entry_json).not.toContain("sample.example"); expect(lines[0]!.entry_json).toContain(pid);
  });

  test("the list of proxies and the decisions are the Organizer's: a co-organizer, a voter and a stranger get nothing; another voter cannot revoke", async () => {
    const w = await world();
    const pid = await w.approved("p1", "h1");
    const seen = (r: { text: string }) => expect(r.text).not.toContain("sample.example");
    const host = await w.h.call("GET", `/api/lists/${w.sid}/proxies`, undefined, w.hostJar); expect(host.status).toBe(403); seen(host);
    const hr = await w.h.call("GET", `/api/lists/${w.sid}/proxy-rules`, undefined, w.hostJar); expect(hr.status).toBe(403);
    const voter = await w.h.call("GET", `/api/lists/${w.sid}/proxies`, undefined, await w.as("p1")); expect(voter.status).toBe(401); seen(voter);
    const out = await w.h.call("GET", `/api/lists/${w.sid}/proxies`, undefined, {}); expect(out.status).toBe(401); seen(out);
    expect((await w.h.call("POST", `/api/v/${w.slug}/proxies/${pid}/revoke`, {}, await w.as("p2"))).status).toBe(404); // someone else's proxy looks like one that does not exist
    expect((await w.h.call("POST", `/api/v/${w.slug}/proxies/${pid}/revoke`, {}, await w.as("h1"))).status).toBe(404); // the holder cannot revoke it either
    expect((await w.h.call("POST", `/api/v/${w.slug}/proxies`, {}, {})).status).toBe(401);
    expect((await w.h.call("GET", `/api/v/${w.slug}/proxies`, undefined, {})).status).toBe(401);
    // the holder sees that they hold one, without the form and with the appointer's email address masked
    const held = (await w.h.call("GET", `/api/v/${w.slug}/proxies`, undefined, await w.as("h1"))).json.held[0];
    expect(held).toMatchObject({ id: pid, state: "approved", principalUnit: "A-101", hasForm: true, formName: null }); expect(held.principalEmail).not.toBe(E("p1")); expect(JSON.stringify(held)).not.toContain(E("p1"));
    // the signed log carries ids and counts, never an email address
    const log = (w.h.raw.query("SELECT entry_json FROM audit_entries WHERE type LIKE 'proxy.%'").all() as Array<{ entry_json: string }>).map((x) => x.entry_json).join("\n");
    expect(log).toContain("proxy.lodged"); expect(log).not.toContain("sample.example");
    // an erased list answers gone, and its proxies and forms are removed with it
    w.h.env.RETENTION_DAYS = "30"; w.h.clock.now += 40 * DAY;
    const again = await w.h.staff("organizer@sample.example");
    const er = await w.h.call("POST", `/api/lists/${w.sid}/erase`, { confirm: "ERASE" }, again); expect(er.status).toBe(200);
    for (const t of ["proxies", "proxy_events", "proxy_docs"]) expect([t, w.h.raw.query(`SELECT COUNT(*) AS n FROM ${t}`).get()]).toEqual([t, { n: 0 }]);
    expect((await w.h.call("GET", `/api/lists/${w.sid}/proxies`, undefined, again)).status).toBe(410);
  });
});

describe("VL-3 proxy register: the snapshot (version 1 unchanged; proxy data only in version 2, when a meeting or election is named)", () => {
  const V1_PERSON_KEYS = ["arrears", "canAttend", "canVote", "capacity", "emailId", "proxyFor", "unit", "weightBasis", "weightMilli"];
  const V1_BODY_KEYS = ["asOf", "counts", "event", "frozenList", "issuedAt", "listId", "people", "rules", "signature", "snapshotFingerprint", "snapshotVersion"];

  test("B2: a request without proxyEvent is the version 1 file it always was: same shape, never 409, no proxy data, even when proxies and two events exist", async () => {
    const w = await world({ rules: { maxPerHolder: 2 } });
    w.meeting("m2", 12 * DAY);
    await w.approved("p1", "h1"); await w.approved("p2", "h1"); await w.approved("p3", "h2", { scopeId: "m2" }); // a holder with two proxies, and proxies for two events
    const r = await w.snap(w.today);
    expect(r.status).toBe(200); // before this fix: 409 proxy_event
    const s = r.json;
    expect(s.snapshotVersion).toBe(1);
    expect(Object.keys(s).sort()).toEqual(V1_BODY_KEYS);
    for (const p of s.people) { expect(Object.keys(p).sort()).toEqual(V1_PERSON_KEYS); expect(p.proxyFor).toBeNull(); } // no proxiesFor, no proxy data at all
    expect(check(s, schemaV1)).toEqual([]); // strict version 1 validation passes (before this fix: proxiesFor was refused by the schema)
    expect(await verifySnapshot(s, w.key)).toEqual({ ok: true, problem: "" });
    const line = JSON.parse((w.h.raw.query("SELECT entry_json FROM audit_entries WHERE type = 'snapshot.issued' ORDER BY seq DESC LIMIT 1").get() as any).entry_json).payload;
    expect(Object.keys(line).sort()).toEqual(["asOf", "inArrears", "people", "pub", "snapshot"]); // the audit line is the old one too
  });

  test("B2: the plain snapshot does not read the proxy tables at all (it works with them missing, which is also what a server before migration 0020 looks like)", async () => {
    const w = await world({ rules: null });
    w.h.raw.exec("DROP VIEW proxy_now; DROP TABLE proxy_docs; DROP TABLE proxy_events; DROP TABLE proxies; DROP TABLE proxy_rules; DELETE FROM _migrations WHERE name = '0020_proxies.sql'");
    const r = await w.snap(w.today);
    expect([r.status, r.json.snapshotVersion]).toEqual([200, 1]); // before this fix: 500 "no such table: proxy_now"
    expect(await verifySnapshot(r.json, w.key)).toEqual({ ok: true, problem: "" });
    const named = await w.snapP(w.today); expect([named.status, named.json.code]).toEqual([409, "proxy_not_ready"]); // a plain answer, not a crash
  });

  test("B2: naming a meeting or election gives version 2: proxyFor is the first, proxiesFor lists all, proxyEvent says which, and the file verifies and is tamper-proof", async () => {
    const w = await world({ rules: { maxPerHolder: 3 } });
    await w.approved("p2", "h1"); await w.approved("p1", "h1"); await w.approved("p3", "h1");
    await w.lodge("p4", "h2"); // waiting: not shown
    const r = await w.snapP(w.today); expect(r.status).toBe(200);
    const s = r.json, line = holderLine(s, "h1");
    expect(s.snapshotVersion).toBe(2); expect(s.proxyEvent).toBe("m1");
    expect(line.proxyFor).toBe(E("p1")); expect(line.proxiesFor).toEqual([E("p1"), E("p2"), E("p3")]);
    expect(holderLine(s, "h2")).not.toHaveProperty("proxiesFor"); expect(holderLine(s, "h2").proxyFor).toBeNull();
    expect(check(s, schemaV2)).toEqual([]); expect(check(s, schemaV1)).not.toEqual([]); // each file has its own schema
    expect(await verifySnapshot(s, w.key)).toEqual({ ok: true, problem: "" });
    const t = (f: (x: any) => void) => { const c = JSON.parse(JSON.stringify(s)); f(c); return verifySnapshot(c, w.key); };
    expect((await t((c) => { holderLine(c, "h1").proxyFor = E("p2"); })).ok).toBe(false); // the first one changed
    expect((await t((c) => { holderLine(c, "h1").proxiesFor.pop(); })).problem).toBe("fingerprint does not match the content"); // one dropped: the undercount a v1 reader could not see
    expect((await t((c) => { delete holderLine(c, "h1").proxiesFor; })).ok).toBe(false);
    expect((await t((c) => { c.snapshotVersion = 1; })).ok).toBe(false); // relabelled as version 1
    expect((await t((c) => { c.proxyEvent = "m2"; })).ok).toBe(false);
    const audit = JSON.parse((w.h.raw.query("SELECT entry_json FROM audit_entries WHERE type = 'snapshot.issued' ORDER BY seq DESC LIMIT 1").get() as any).entry_json);
    expect(audit.payload).toMatchObject({ proxies: 1, proxyEvent: "m1" }); expect(JSON.stringify(audit)).not.toContain("sample.example");
  });

  test("B2: a snapshot with no proxy on the day, or with a revoked or run-out proxy, is still version 2 when an event is named; people not on the final list or who may not vote are ignored", async () => {
    const w = await world();
    const none = (await w.snapP(w.today)).json; expect(none.snapshotVersion).toBe(2); expect(none.people.every((p: any) => p.proxyFor === null && !("proxiesFor" in p))).toBe(true);
    expect(check(none, schemaV2)).toEqual([]);
    const w2 = await world();
    await w2.approved("p1", "h1");
    w2.h.raw.exec("DROP TRIGGER trg_pub_rows_immutable_u"); w2.h.raw.query("UPDATE publication_rows SET can_vote = 0 WHERE email = ?").run(E("p1"));
    expect(holderLine((await w2.snapP(w2.today)).json, "h1").proxyFor).toBeNull(); // the person who appointed may not vote on the final list
    const w3 = await world();
    await w3.approved("p1", "h1", { holderEmail: "outsider@sample.example" });
    const s3 = (await w3.snapP(w3.today)).json; expect(s3.people.every((p: any) => p.proxyFor === null)).toBe(true); expect(s3.people).toHaveLength(6); // a holder who is not on the list has no line
  });

  test("B2: an unknown, empty or foreign proxyEvent is refused (400); two events each give their own proxies; version 1 callers are never asked for one", async () => {
    const w = await world();
    w.meeting("m2", 12 * DAY);
    await w.approved("p1", "h1"); await w.approved("p2", "h2", { scopeId: "m2" });
    expect((await w.snap(w.today)).status).toBe(200);
    const one = (await w.snapP(w.today, "m1")).json, two = (await w.snapP(w.today, "m2")).json;
    expect(holderLine(one, "h1").proxyFor).toBe(E("p1")); expect(holderLine(one, "h2").proxyFor).toBeNull();
    expect(holderLine(two, "h2").proxyFor).toBe(E("p2")); expect(holderLine(two, "h1").proxyFor).toBeNull();
    for (const q of ["&proxyEvent=zzz", "&proxyEvent="]) { const r = await w.snap(w.today, q); expect([q, r.status, r.json.code]).toEqual([q, 400, "proxy_event"]); }
    // a meeting that belongs to another list is just as unknown
    const other = await newList(w.h, { email: "another.organizer@sample.example" });
    w.h.raw.query("INSERT INTO mtg_meetings (id, society_id, number, title, meeting_type, starts_at, place, mode, status, visibility, created_by, created_at) VALUES ('mx9', ?, 9, 'Other', 'annual', ?, '', 'in_person', 'noticed', 'private', 'p_x', ?)").run(other.sid, w.h.clock.now + DAY, w.h.clock.now);
    expect((await w.snapP(w.today, "mx9")).json.code).toBe("proxy_event");
  });
});

describe("VL-3 proxy register: lists and files that existed before", () => {
  test("a snapshot saved earlier, and the shared example, still verify; a list's fingerprint and proof do not move when proxies are lodged; the version 1 schema file is byte for byte the one of the base", async () => {
    const w = await world();
    const saved = (await w.snap(w.today)).json; // made before any proxy exists
    const fp = (await w.h.call("GET", `/api/v/${w.slug}/proof`)).json;
    await w.approved("p1", "h1"); await w.lodge("p2", "h2");
    expect(await verifySnapshot(saved, w.key)).toEqual({ ok: true, problem: "" }); // still verifies; later state cannot touch an issued file
    const now = (await w.snap(w.today)).json;
    expect(now.people.map((p: any) => p.proxyFor)).toEqual(saved.people.map((p: any) => p.proxyFor)); // the plain snapshot is the same whatever the register holds
    expect(now.frozenList).toEqual(saved.frozenList);
    expect(await w.h.call("GET", `/api/v/${w.slug}/proof`).then((r) => r.json)).toEqual(fp);
    expect(fp.ok).toBe(true);
    const example = JSON.parse(readFileSync("docs/snapshot-v1.example.json", "utf8")) as { trustedPublicKey: string; snapshot: any };
    expect(check(example.snapshot, schemaV1)).toEqual([]);
    expect(await verifySnapshot(example.snapshot, example.trustedPublicKey)).toEqual({ ok: true, problem: "" });
    // docs/snapshot-v1.json is the file of the base (git: audit-base), unchanged; the extra schema file of the first attempt is gone
    expect(createHash("sha256").update(readFileSync("docs/snapshot-v1.json")).digest("hex")).toBe("19694778611cc4a319a4ec2b199fa6e50e1fc188bc7f54c5edd25ea42b45f74a");
    expect(existsSync("docs/snapshot-v1.1.json")).toBe(false);
  });

  test("the migration applies on a database that already holds a frozen list and its signed snapshot, and changes nothing in them", async () => {
    const w = await world({ rules: null });
    const saved = (await w.snap(w.today)).json;
    const people = JSON.stringify(w.h.raw.query("SELECT * FROM publication_rows ORDER BY id").all());
    // put the database back to how it stood at migration 0019, then apply 0020 on top
    w.h.raw.exec("DROP VIEW proxy_now; DROP TABLE proxy_docs; DROP TABLE proxy_events; DROP TABLE proxies; DROP TABLE proxy_rules; DELETE FROM _migrations WHERE name = '0020_proxies.sql'");
    expect(w.h.raw.query("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'proxy%'").get()).toEqual({ n: 0 });
    expect(migrate(w.h.raw)).toEqual(["0020_proxies.sql"]);
    expect(JSON.stringify(w.h.raw.query("SELECT * FROM publication_rows ORDER BY id").all())).toBe(people);
    expect(await verifySnapshot(saved, w.key)).toEqual({ ok: true, problem: "" });
    expect(await verifySnapshot((await w.snap(w.today)).json, w.key)).toEqual({ ok: true, problem: "" }); // a fresh snapshot works on the migrated database
    expect(await verifySnapshot((await w.snapP(w.today)).json, w.key)).toEqual({ ok: true, problem: "" });
  });
});

describe("VL-3 proxy register: audit round 1", () => {
  const dropProxyObjects = (w: { h: Harness }) => w.h.raw.exec("DROP VIEW proxy_now; DROP TABLE proxy_docs; DROP TABLE proxy_events; DROP TABLE proxies; DROP TABLE proxy_rules; DELETE FROM _migrations WHERE name = '0020_proxies.sql'");
  const roleRows = (w: { h: Harness }) => w.h.raw.query("SELECT role_answer, holder_role FROM proxies ORDER BY lodged_at").all() as Array<{ role_answer: string; holder_role: string }>;

  test("B1: when the rules bar a role the person must choose: a barred role is refused, 'none of these' is accepted, and nothing, a blank or an unknown value is refused", async () => {
    const w = await world();
    const code = async (extra: Record<string, unknown>) => { const r = await w.lodge("p1", "h1", extra); return [r.status, r.json.code]; };
    expect(await code({ holderRoleChoice: undefined })).toEqual([400, "need_role_choice"]); // the field is missing: the old behaviour lodged it
    expect(await code({ holderRoleChoice: "" })).toEqual([400, "need_role_choice"]);
    expect(await code({ holderRoleChoice: "staff" })).toEqual([400, "need_role_choice"]); // not one of the barred roles, not "none"
    expect(await code({ holderRoleChoice: "mgr" })).toEqual([400, "need_role_choice"]);
    expect(await code({ holderRoleChoice: 7 })).toEqual([400, "need_role_choice"]);
    for (const c of ["manager", "Developer", "BOARD"]) expect([c, ...(await code({ holderRoleChoice: c }))]).toEqual([c, 409, "banned_role"]);
    expect(await code({ holderRoleChoice: "none", holderRole: "managers" })).toEqual([409, "banned_role"]); // the free words still count, and a plural does not get round them
    expect(roleRows(w)).toEqual([]); // nothing was stored by any refusal
    // "none of these", with the free text left blank (it is information only)
    expect((await w.lodge("p1", "h1", { holderRoleChoice: "none", holderRole: "" })).status).toBe(201);
    expect(roleRows(w)).toEqual([{ role_answer: "none", holder_role: "" }]);
    // the page text: the Organizer's review shows the declaration and the free words
    const row = (await w.h.call("GET", `/api/lists/${w.sid}/proxies`, undefined, w.jar)).json;
    expect(row.bannedRoles).toEqual(["board", "developer", "employee", "manager"]);
    expect(row.proxies[0]).toMatchObject({ roleChoice: "none", roleDeclared: "None of the barred roles", holderRole: "" });
  });

  test("B1: the database refuses a missing or unknown answer too (a row written past the code)", async () => {
    const w = await world();
    const ins = (choice: string) => () => w.h.raw.query("INSERT INTO proxies (id, society_id, scope_kind, scope_id, principal_email, principal_unit, holder_email, holder_role, role_answer, appointed_on, expires_on, lodged_at, event_at) VALUES ('px_r', ?, 'meeting', 'm1', ?, 'A-101', ?, '', ?, ?, ?, 1, 2)").run(w.sid, E("p1"), E("h1"), choice, w.today, dayAfter(w, 30));
    expect(ins("not_asked")).toThrow(/roles the rules bar/); // the rules bar roles, so "not asked" is not an answer
    expect(ins("")).toThrow(); expect(ins("manager")).toThrow(); expect(ins("whatever")).toThrow(); // the column accepts only the two known words
    expect(ins("none")).not.toThrow();
    // when the rules bar no role, nothing is asked and the answer is "not_asked"
    const w2 = await world({ rules: { bannedRoles: [] } });
    const r = await w2.lodge("p1", "h1", { holderRoleChoice: undefined, holderRole: "neighbour" }); expect(r.status).toBe(201);
    expect(roleRows(w2)).toEqual([{ role_answer: "not_asked", holder_role: "neighbour" }]);
  });

  test("B1: approving needs the Organizer's own answer that the holder is not in a barred role; the server and the database enforce it; the audit line records it", async () => {
    const w = await world();
    const id = (await w.lodge("p1", "h1")).json.id;
    for (const bad of [null, "", "yes", true, "barred", "not_needed"]) { const r = await w.decide(id, "approve", "", w.jar, bad as never); expect([String(bad), r.status, r.json.code]).toEqual([String(bad), 400, "need_role_check"]); }
    expect((await w.h.call("GET", `/api/lists/${w.sid}/proxies`, undefined, w.jar)).json.proxies[0].state).toBe("sent"); // nothing happened
    // a send-back needs no such answer
    const b = (await w.lodge("p2", "h2")).json.id; expect((await w.decide(b, "send_back", "The date is wrong", w.jar, null)).status).toBe(200);
    // the database: an approval row without the answer is refused, whatever the code does
    expect(() => w.h.raw.query("INSERT INTO proxy_events (society_id, proxy_id, ts, kind, actor_email, actor_role) VALUES (?, ?, 5, 'approved', 'x', 'organizer')").run(w.sid, id)).toThrow(/not in a barred role/);
    expect(() => w.h.raw.query("INSERT INTO proxy_events (society_id, proxy_id, ts, kind, actor_email, actor_role, role_check) VALUES (?, ?, 5, 'approved', 'x', 'organizer', 'not_needed')").run(w.sid, id)).toThrow(/not in a barred role/);
    const ok = await w.decide(id, "approve"); expect([ok.status, ok.json.state]).toEqual([200, "approved"]);
    expect(w.h.raw.query("SELECT role_check FROM proxy_events WHERE proxy_id = ? AND kind = 'approved'").get(id)).toEqual({ role_check: "not_barred" });
    const line = JSON.parse((w.h.raw.query("SELECT entry_json FROM audit_entries WHERE type = 'proxy.approved'").get() as any).entry_json);
    expect(line.payload).toMatchObject({ proxy: id, roleCheck: "not_barred", roleDeclared: "none" }); expect(JSON.stringify(line)).not.toContain("sample.example");
    // rules that bar nothing: approving needs no such answer, and the row says so
    const w2 = await world({ rules: { bannedRoles: [] } });
    const id2 = (await w2.lodge("p1", "h1")).json.id;
    expect((await w2.decide(id2, "approve", "", w2.jar, null)).status).toBe(200);
    expect(w2.h.raw.query("SELECT role_check FROM proxy_events WHERE proxy_id = ?").get(id2)).toEqual({ role_check: "not_needed" });
    // rules that began to bar a role after the lodging: approval asks then
    const w3 = await world({ rules: { bannedRoles: [] } });
    const id3 = (await w3.lodge("p1", "h1")).json.id;
    await w3.h.call("PUT", `/api/lists/${w3.sid}/proxy-rules`, { ...RULES, bannedRoles: ["manager"] }, w3.jar);
    expect((await w3.decide(id3, "approve", "", w3.jar, null)).json.code).toBe("need_role_check");
    expect((await w3.decide(id3, "approve")).status).toBe(200);
  });

  test("B1: the pages ask the question with no preselected value, and the Organizer approves with a worded button, not a tick box", () => {
    const v = readFileSync("public/assets/proxy-voter.js", "utf8"), o = readFileSync("public/assets/proxy-organizer.js", "utf8");
    expect(v).toContain("holderRoleChoice"); expect(v).toContain('["", "Choose..."]'); expect(v).not.toMatch(/selected: true/);
    expect(v).toContain("None of these");
    expect(o).toContain("Approve: the holder is not in a barred role"); expect(o).toContain("not_barred");
    for (const src of [v, o]) expect(src).not.toMatch(/type: "checkbox"/);
  });

  test("N1: a proxy that would run out before the day of the meeting is refused with a plain message, at lodging, at approval and by the database", async () => {
    const w = await world({ rules: { expiryDays: 5 } }); // the meeting is in 10 days
    const r = await w.lodge("p1", "h1"); expect([r.status, r.json.code]).toEqual([409, "ends_before_event"]);
    expect(r.json.error).toBe("A proxy signed on that date would run out before the meeting or voting. Please sign a new form closer to the date.");
    const edge = await world({ rules: { expiryDays: 10 } }); // the last day is the day of the meeting: it still counts
    expect((await edge.lodge("p1", "h1")).status).toBe(201);
    expect((await edge.lodge("p2", "h2", { appointedOn: dayAfter(edge, -1) })).json.code).toBe("ends_before_event"); // one day earlier: the last day is the day before the meeting
    // approval reads the rules as they are then
    const w2 = await world({ rules: { expiryDays: 12 } });
    const id = (await w2.lodge("p1", "h1")).json.id;
    await w2.h.call("PUT", `/api/lists/${w2.sid}/proxy-rules`, { ...RULES, expiryDays: 5 }, w2.jar);
    expect((await w2.decide(id, "approve")).json.code).toBe("ends_before_event");
    // the database
    const w3 = await world();
    expect(() => w3.h.raw.query("INSERT INTO proxies (id, society_id, scope_kind, scope_id, principal_email, principal_unit, holder_email, holder_role, role_answer, appointed_on, expires_on, lodged_at, event_at) VALUES ('px_n1', ?, 'meeting', 'm1', ?, 'A-101', ?, '', 'none', ?, ?, 1, ?)").run(w3.sid, E("p1"), E("h1"), w3.today, dayAfter(w3, 3), w3.h.clock.now + 10 * DAY)).toThrow(/run out before the meeting/);
  });

  test("N2: before migration 0020 erase, a document upload and the plain snapshot all still work", async () => {
    // an open list: a voter adds a document to a record (the 100 MB check used to read proxy_docs)
    const h = await makeHarness();
    const { jar, sid, slug } = await newList(h);
    const v = await enrolVoter(h, slug, "p1@sample.example", { unit: "A-101", name: "P1 Sample", mobile: "9000000710" });
    h.raw.exec("DROP VIEW proxy_now; DROP TABLE proxy_docs; DROP TABLE proxy_events; DROP TABLE proxies; DROP TABLE proxy_rules; DELETE FROM _migrations WHERE name = '0020_proxies.sql'");
    const doc = await h.call("POST", `/api/v/${slug}/records/${v.rec.id}/docs`, { docType: "Society ID", filename: "a.pdf", mime: "application/pdf", base64: pdf("n2") }, v.jar);
    expect([doc.status, doc.json.code]).toEqual([201, undefined]); // before this fix: 500 "no such table: proxy_docs"
    // a frozen list: the plain snapshot, then erase
    const w = await world({ rules: null });
    dropProxyObjects(w);
    expect((await w.snap(w.today)).status).toBe(200);
    w.h.env.RETENTION_DAYS = "30"; w.h.clock.now += 40 * DAY;
    const again = await w.h.staff("organizer@sample.example");
    const er = await w.h.call("POST", `/api/lists/${w.sid}/erase`, { confirm: "ERASE" }, again);
    expect([er.status, er.json.erased]).toEqual([200, true]); // before this fix: 500 "no such table: proxy_docs", nothing erased
    expect(w.h.raw.query("SELECT COUNT(*) AS n FROM voters WHERE society_id = ?").get(w.sid)).toEqual({ n: 0 });
    void jar; void sid;
  });

  test("N3: refused attempts do not use up the daily lodge limit; the abuse protection stays (a larger limit for attempts, the small one for lodgings that got as far as the insert)", async () => {
    const w = await world();
    for (let n = 0; n < 25; n++) expect((await w.lodge("p1", "h1", { appointedOn: "2026-02-30" })).json.code).toBe("bad_date"); // before this fix: the 21st was 429
    expect((await w.lodge("p1", "h1", { base64: "" })).json.code).toBe("need_form");
    const ok = await w.lodge("p1", "h1"); expect(ok.status).toBe(201); // still able to lodge
    // lodgings that do reach the insert are still limited per person per day
    const w2 = await world();
    let last = 0; for (let n = 0; n < 21; n++) { const l = await w2.lodge("p1", "h1"); last = l.status; if (l.status !== 201) break; const rv = await w2.h.call("POST", `/api/v/${w2.slug}/proxies/${l.json.id}/revoke`, {}, await w2.as("p1")); if (rv.status !== 200) throw new Error(rv.text); }
    expect(last).toBe(429);
    // and refused attempts have a limit of their own, so the form cannot be hammered for ever
    const w3 = await world();
    let status = 0; for (let n = 0; n < 201 && status !== 429; n++) status = (await w3.lodge("p1", "h1", { appointedOn: "2026-02-30" })).status;
    expect(status).toBe(429);
  });

  test("N4: a refusal for a holder who is full is worded and coded neutrally: it says nothing about why or about another person's proxies", async () => {
    const w = await world({ rules: { maxPerHolder: 1 } });
    expect((await w.lodge("p1", "h1")).status).toBe(201);
    const full = await w.lodge("p2", "h1");
    expect([full.status, full.json.code]).toEqual([409, "holder_unavailable"]);
    expect(full.json.error).toBe("This person cannot take a proxy for this one. Please choose someone else.");
    expect(full.json.error).not.toMatch(/already|most|full|holds|acts for|rules allow/i);
    // the database's own refusal (two requests at the same moment) says the same
    const raw = () => w.h.raw.query("INSERT INTO proxies (id, society_id, scope_kind, scope_id, principal_email, principal_unit, holder_email, holder_role, role_answer, appointed_on, expires_on, lodged_at, event_at) VALUES ('px_n4', ?, 'meeting', 'm1', ?, 'A-102', ?, '', 'none', ?, ?, 1, 2)").run(w.sid, E("p2"), E("h1"), w.today, dayAfter(w, 30));
    expect(raw).toThrow(/This person cannot take a proxy for this one/);
    // the Organizer, who is allowed to know, still gets the reason when approving
    await w.h.call("PUT", `/api/lists/${w.sid}/proxy-rules`, { ...RULES, maxPerHolder: 2 }, w.jar);
    const second = await w.lodge("p2", "h1"); expect(second.status).toBe(201);
    await w.h.call("PUT", `/api/lists/${w.sid}/proxy-rules`, { ...RULES, maxPerHolder: 1 }, w.jar);
    expect((await w.decide((await w.h.call("GET", `/api/lists/${w.sid}/proxies`, undefined, w.jar)).json.proxies.find((p: any) => p.principalEmail === E("p1")).id, "approve")).status).toBe(200);
    const over = await w.decide(second.json.id, "approve"); expect([over.status, over.json.code]).toEqual([409, "cap_full"]); expect(over.json.error).toContain("most people the rules allow");
  });

  test("N6: the Organizer is shown when the holder is not on the final list (the proxy would not show in the snapshot)", async () => {
    const w = await world();
    await w.lodge("p1", "h1"); await w.lodge("p2", "stranger", { holderEmail: "stranger@sample.example" });
    const rows = (await w.h.call("GET", `/api/lists/${w.sid}/proxies`, undefined, w.jar)).json.proxies as any[];
    expect(rows.find((p) => p.holderEmail === E("h1")).holderOnFinalList).toBe(true);
    expect(rows.find((p) => p.holderEmail === "stranger@sample.example").holderOnFinalList).toBe(false);
    expect(readFileSync("public/assets/proxy-organizer.js", "utf8")).toContain("Not on the final list");
  });
});

describe("VL-3 proxy register: wording and the page", () => {
  test("the messages people read carry no possessive, no 'host' and no tick box wording", async () => {
    const { PX } = await import("../src/proxies-core");
    for (const m of Object.values(PX)) { expect(/\b(my|mine|your|yours)\b/i.test(m)).toBe(false); expect(/\bhosts?\b/i.test(m)).toBe(false); expect(/tick|checkbox|I agree/i.test(m)).toBe(false); }
  });
});
