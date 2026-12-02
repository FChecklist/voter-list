// Eligibility snapshot contract v1 (VL-2): the contract against the schema file and the signed example, tampering, the arrears date, the real route with the fake database, and who may call it.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { arrearsAt, signSnapshot, verifySnapshot } from "../src/checks";
import { generateSigningKey } from "../src/vendor/crypto";
import { enrolVoter, makeHarness, newList, waiting, type Jar } from "./harness";

// ------------------------------------------------------------------------------------------------------------------ a small JSON Schema checker (the parts docs/snapshot-v1.json uses)
function check(v: any, s: any, at = "$"): string[] {
  const out: string[] = [];
  if ("const" in s && v !== s.const) return [`${at}: expected ${JSON.stringify(s.const)}`];
  if (s.enum && !s.enum.includes(v)) return [`${at}: not one of ${JSON.stringify(s.enum)}`];
  if (s.type) {
    const types: string[] = Array.isArray(s.type) ? s.type : [s.type];
    const t = v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v;
    if (!types.includes(t) && !(t === "integer" && types.includes("number"))) return [`${at}: type ${t}, wanted ${types.join("|")}`];
  }
  if (typeof v === "string") { if (s.pattern && !new RegExp(s.pattern).test(v)) out.push(`${at}: pattern`); if (s.minLength && v.length < s.minLength) out.push(`${at}: too short`); }
  if (typeof v === "number" && s.minimum !== undefined && v < s.minimum) out.push(`${at}: below minimum`);
  if (Array.isArray(v) && s.items) v.forEach((x, i) => out.push(...check(x, s.items, `${at}[${i}]`)));
  if (v && typeof v === "object" && !Array.isArray(v) && s.properties) {
    for (const k of s.required ?? []) if (!(k in v)) out.push(`${at}.${k}: missing`);
    for (const k of Object.keys(v)) { if (s.properties[k]) out.push(...check(v[k], s.properties[k], `${at}.${k}`)); else if (s.additionalProperties === false) out.push(`${at}.${k}: not in the contract`); }
  }
  return out;
}
const schema = JSON.parse(readFileSync("docs/snapshot-v1.json", "utf8"));
const example = JSON.parse(readFileSync("docs/snapshot-v1.example.json", "utf8")) as { trustedPublicKey: string; snapshot: any };

// ------------------------------------------------------------------------------------------------------------------ the world: a frozen list with dues and weights
const DUES_CUTOFF = "2026-12-01";
const PEOPLE = [
  { email: "p1@sample.example", unit: "A-101", name: "Asha Sample", dues: "2026-11-20", weight: "1" }, // paid before the cut-off
  { email: "p2@sample.example", unit: "A-102", name: "Bharat Sample", dues: "", weight: "2.5" }, // never paid
  { email: "p3@sample.example", unit: "A-103", name: "Chitra Sample", dues: "2026-12-10", weight: "1" }, // paid after the cut-off
];
async function world(o: { freeze?: boolean } = {}) {
  const h = await makeHarness();
  const { jar, sid, slug } = await newList(h, { extra: { weightMode: "unequal", duesEnabled: true, duesCutoff: DUES_CUTOFF } });
  for (const [i, p] of PEOPLE.entries()) await enrolVoter(h, slug, p.email, { unit: p.unit, name: p.name, mobile: `90000004${10 + i}` });
  await h.call("POST", `/api/lists/${sid}/team`, { email: "host1@sample.example" }, jar);
  const hostJar = await h.staff("host1@sample.example");
  const ok = await h.call("POST", `/api/lists/${sid}/records/decide`, { items: await waiting(h, sid, hostJar), decision: "approve" }, hostJar); if (ok.status !== 200) throw new Error(ok.text);
  const recs = (await h.call("GET", `/api/lists/${sid}/records?limit=50`, undefined, jar)).json.records as Array<{ id: string; unit: string }>;
  for (const p of PEOPLE) {
    const id = recs.find((r) => r.unit === p.unit)!.id;
    if (p.dues) { const e = await h.call("PATCH", `/api/lists/${sid}/records/${id}`, { duesPaidOn: p.dues, reason: "Dues register checked" }, jar); if (e.status !== 200) throw new Error(e.text); }
  }
  const w = await h.call("PUT", `/api/lists/${sid}/weights`, { items: PEOPLE.map((p) => ({ unit: p.unit, weight: p.weight })) }, jar); if (w.status !== 200) throw new Error(w.text);
  let pub: any = null;
  if (o.freeze !== false) { const f = await h.call("POST", `/api/lists/${sid}/publish/frozen`, { eventName: "Annual general meeting", eventType: "meeting", confirm: "FREEZE", closeNow: true, ackWarnings: true, ackPending: true }, jar); if (f.status !== 201) throw new Error("freeze: " + f.text); pub = f.json; }
  const key = (await h.call("GET", "/api/public-key")).json.publicKey as string;
  const snap = (asOf: string, j: Jar = jar, slugOf = slug) => h.call("GET", `/api/v/${slugOf}/snapshot?asOf=${asOf}`, undefined, j);
  return { h, jar, hostJar, sid, slug, pub, key, snap };
}
const byEmail = (s: any, e: string) => s.people.find((p: any) => p.emailId === e);

describe("VL-2 eligibility snapshot v1", () => {
  test("contract: the real snapshot matches docs/snapshot-v1.json, verifies with the list's public key, and says what the list holds", async () => {
    const w = await world();
    const r = await w.snap("2026-12-15");
    expect(r.status).toBe(200);
    expect(check(r.json, schema)).toEqual([]);
    expect(await verifySnapshot(r.json, w.key)).toEqual({ ok: true, problem: "" });
    const s = r.json;
    expect(s.snapshotVersion).toBe(1);
    expect(s.frozenList.fingerprint).toBe(w.pub.fingerprint); // the list fingerprint, the one on the public proof page
    expect(s.frozenList.fingerprint).toBe((await w.h.call("GET", `/api/v/${w.slug}/proof`)).json.fingerprint);
    expect(s.event).toEqual({ name: "Annual general meeting", type: "meeting" });
    expect(s.people.map((p: any) => p.emailId).sort()).toEqual(PEOPLE.map((p) => p.email));
    expect(byEmail(s, "p2@sample.example")).toMatchObject({ unit: "A-102", capacity: "Owner", canAttend: true, weightMilli: 2500 });
    // fields with no source yet are present and null, never invented
    for (const p of s.people) { expect(p.weightBasis).toBeNull(); expect(p.proxyFor).toBeNull(); }
    expect(s.counts.people).toBe(3);
  });

  test("contract: the shared example file (copied to the other repos) matches the schema and verifies; an unsigned or foreign-key copy is refused", async () => {
    expect(check(example.snapshot, schema)).toEqual([]);
    expect(await verifySnapshot(example.snapshot, example.trustedPublicKey)).toEqual({ ok: true, problem: "" });
    const { signature: _s, ...unsigned } = example.snapshot;
    expect((await verifySnapshot(unsigned, example.trustedPublicKey)).problem).toBe("unsigned");
    expect((await verifySnapshot({ ...unsigned, snapshotFingerprint: "", signature: { algorithm: "Ed25519", publicKey: example.trustedPublicKey, sig: "" } }, example.trustedPublicKey)).ok).toBe(false);
    expect((await verifySnapshot(example.snapshot, (await generateSigningKey()).publicKeyRaw)).problem).toMatch(/not the trusted key/);
    expect(check({ ...example.snapshot, extra: 1 }, schema)).not.toEqual([]); // additive changes need a new schema file, so an unknown field fails the fixture
    expect(check({ ...example.snapshot, snapshotVersion: 2 }, schema)).not.toEqual([]);
  });

  test("tamper: one changed weight, flag, email address or version fails verification; so does a re-signing with another key", async () => {
    const w = await world();
    const s = (await w.snap("2026-12-15")).json;
    const clone = () => JSON.parse(JSON.stringify(s));
    expect((await verifySnapshot(s, w.key)).ok).toBe(true);
    const a = clone(); a.people[1].weightMilli += 1000; expect((await verifySnapshot(a, w.key)).problem).toBe("fingerprint does not match the content");
    const b = clone(); b.people[0].arrears = true; expect((await verifySnapshot(b, w.key)).ok).toBe(false);
    const c = clone(); c.people[0].emailId = "x@sample.example"; expect((await verifySnapshot(c, w.key)).ok).toBe(false);
    const d = clone(); d.people[0].canVote = !d.people[0].canVote; expect((await verifySnapshot(d, w.key)).ok).toBe(false);
    // a forger who changes a weight and signs again with their own key is refused: the key inside the file is never trusted on its own
    const forger = await generateSigningKey();
    const e = clone(); e.people[1].weightMilli = 9000; const { snapshotFingerprint: _f, signature: _g, ...body } = e;
    const forged = await signSnapshot(body, forger.privateKeyPkcs8, forger.publicKeyRaw);
    expect((await verifySnapshot(forged, forger.publicKeyRaw)).ok).toBe(true); // control: it is a well-formed signed snapshot, just not by the list's key
    expect((await verifySnapshot(forged, w.key)).problem).toMatch(/not the trusted key/);
    const f = clone(); f.signature.sig = f.signature.sig.slice(0, -2) + (f.signature.sig.endsWith("AA") ? "BB" : "AA"); expect((await verifySnapshot(f, w.key)).problem).toBe("bad signature");
    const g = clone(); g.snapshotVersion = 4; expect((await verifySnapshot(g, w.key)).problem).toBe("unknown snapshotVersion"); // 3 became known with version 3 (test/snapshot-v3.test.ts)
    const g2 = clone(); g2.snapshotVersion = 2; expect((await verifySnapshot(g2, w.key)).problem).toBe("fingerprint does not match the content"); // version 2 is known, but a version 1 file cannot be re-labelled as one
    const { signature: _h, ...unsigned } = clone(); expect((await verifySnapshot(unsigned, w.key)).problem).toBe("unsigned");
  });

  test("arrears: nobody before the dues cut-off; unpaid and late-paid people flagged at a date after it; a person who has paid by that date is not", async () => {
    // the pure rule
    const on = { duesEnabled: true, duesCutoff: DUES_CUTOFF }, off = { duesEnabled: false, duesCutoff: DUES_CUTOFF };
    expect(arrearsAt(null, on, "2026-11-30")).toBe(false); // not due yet
    expect(arrearsAt(null, on, "2026-12-01")).toBe(true);
    expect(arrearsAt("2026-12-10", on, "2026-12-05")).toBe(true);
    expect(arrearsAt("2026-12-10", on, "2026-12-10")).toBe(false); // paid on that day
    expect(arrearsAt("2026-11-20", on, "2027-03-01")).toBe(false);
    expect(arrearsAt(null, off, "2027-03-01")).toBeNull();
    expect(arrearsAt(null, { duesEnabled: true, duesCutoff: null }, "2027-03-01")).toBeNull();
    // through the route
    const w = await world();
    const early = (await w.snap("2026-11-30")).json, mid = (await w.snap("2026-12-05")).json, late = (await w.snap("2026-12-15")).json;
    expect(early.people.map((p: any) => p.arrears)).toEqual([false, false, false]);
    expect(Object.fromEntries(mid.people.map((p: any) => [p.emailId, p.arrears]))).toEqual({ "p1@sample.example": false, "p2@sample.example": true, "p3@sample.example": true });
    expect(Object.fromEntries(late.people.map((p: any) => [p.emailId, p.arrears]))).toEqual({ "p1@sample.example": false, "p2@sample.example": true, "p3@sample.example": false });
    expect([early.counts.inArrears, mid.counts.inArrears, late.counts.inArrears]).toEqual([0, 2, 1]);
    expect(mid.asOf).toBe("2026-12-05");
    // a list frozen before dues dates were kept cannot say: null, and the file says so
    w.h.raw.exec("DROP TRIGGER trg_publications_immutable_u"); w.h.raw.query("UPDATE publications SET dues_recorded = 0").run();
    const old = (await w.snap("2026-12-15")).json;
    expect(old.people.map((p: any) => p.arrears)).toEqual([null, null, null]); expect(old.rules.duesDatesKept).toBe(false);
  });

  test("a list with the dues check off gives arrears null for everyone and weight 1", async () => {
    const h = await makeHarness();
    const { jar, sid, slug } = await newList(h);
    await enrolVoter(h, slug, "q1@sample.example", { unit: "C-1", name: "Dev Sample", mobile: "9000000555" });
    await h.call("POST", `/api/lists/${sid}/team`, { email: "host2@sample.example" }, jar);
    const hj = await h.staff("host2@sample.example");
    await h.call("POST", `/api/lists/${sid}/records/decide`, { items: await waiting(h, sid, hj), decision: "approve" }, hj);
    expect((await h.call("POST", `/api/lists/${sid}/publish/frozen`, { eventName: "General meeting", eventType: "meeting", confirm: "FREEZE", closeNow: true, ackWarnings: true, ackPending: true }, jar)).status).toBe(201);
    const s = (await h.call("GET", `/api/v/${slug}/snapshot?asOf=2027-01-01`, undefined, jar)).json;
    expect(s.people[0].arrears).toBeNull(); expect(s.rules).toMatchObject({ duesEnabled: false, duesCutoff: null, weightMode: "equal" }); expect(s.people[0].weightMilli).toBe(1000);
  });

  test("API: refused while the list is not frozen, and again after it is reopened; bad dates are refused; each issue is one signed audit line with no personal data", async () => {
    const open = await world({ freeze: false });
    const r0 = await open.snap("2026-12-15"); expect([r0.status, r0.json.code]).toEqual([409, "not_frozen"]); expect(r0.json.people).toBeUndefined();
    const w = await world();
    for (const bad of ["", "15-12-2026", "2026-13-01", "2026-02-30", "yesterday"]) { const r = await w.snap(bad); expect([bad, r.status, r.json.code]).toEqual([bad, 400, "as_of"]); }
    expect((await w.h.call("GET", `/api/v/${w.slug}/snapshot`, undefined, w.jar)).status).toBe(400);
    const before = (w.h.raw.query("SELECT COUNT(*) AS n FROM audit_entries WHERE type = 'snapshot.issued'").get() as { n: number }).n;
    const ok = await w.snap("2026-12-15"); expect(ok.status).toBe(200);
    const rows = w.h.raw.query("SELECT entry_json FROM audit_entries WHERE type = 'snapshot.issued'").all() as Array<{ entry_json: string }>;
    expect(rows.length).toBe(before + 1);
    const last = rows[rows.length - 1]!.entry_json;
    expect(JSON.parse(last).payload).toMatchObject({ asOf: "2026-12-15", snapshot: ok.json.snapshotFingerprint, people: 3 });
    expect(last).not.toContain("sample.example"); expect(last).not.toContain("Sample");
    const re = await w.h.call("POST", `/api/lists/${w.sid}/reopen`, { reason: "Add a late owner", confirm: "REOPEN" }, w.jar); expect(re.status).toBe(200);
    expect((await w.snap("2026-12-15")).json.code).toBe("not_frozen");
    expect((await w.h.call("GET", `/api/v/${w.slug}/proof`)).json.signature.valid).toBe(true);
  });

  test("auth: never public. Only the Organizer of that list, signed in as staff, gets it; everyone else is refused and sees no person", async () => {
    const w = await world();
    const seen = (r: { text: string }) => expect(r.text).not.toContain("sample.example");
    const signedOut = await w.snap("2026-12-15", {}); expect([signedOut.status, signedOut.json.code]).toEqual([401, "signed_out"]); seen(signedOut);
    const host = await w.snap("2026-12-15", w.hostJar); expect([host.status, host.json.code]).toEqual([403, "forbidden"]); seen(host); // a co-organizer
    const voter = await w.h.member(w.slug, "p1@sample.example"); // a voter on the list, signed in on the common link
    const v = await w.snap("2026-12-15", voter); expect(v.status).toBe(401); seen(v);
    const other = await w.h.staff("another.organizer@sample.example"); // an Organizer of some other list
    await w.h.call("POST", "/api/lists", { name: "Other Association", kind: "RWA", country: "India", state: "Karnataka", ruleCode: 4 }, other);
    const o = await w.snap("2026-12-15", other); expect([o.status, o.json.code]).toEqual([404, "not_found"]); seen(o);
    const ghost = await w.snap("2026-12-15", w.jar, "0123456789abcdef"); expect(ghost.status).toBe(404);
    expect(w.h.raw.query("SELECT COUNT(*) AS n FROM audit_entries WHERE type = 'snapshot.issued'").get()).toEqual({ n: 0 }); // refusals write nothing
    const good = await w.snap("2026-12-15"); expect(good.status).toBe(200); // the Organizer
    expect(good.headers.get("cache-control")).toBe("no-store"); // never cached
    expect(w.h.raw.query("SELECT COUNT(*) AS n FROM audit_entries WHERE type = 'snapshot.issued'").get()).toEqual({ n: 1 });
  });

  test("a list made only for attendance (an uploaded sheet) has no snapshot", async () => {
    const w = await world();
    expect((await w.snap("2026-12-15")).status).toBe(200); // control: the Voter List itself answers
    w.h.raw.query("UPDATE societies SET purpose = 'attendance_upload'").run();
    expect((await w.snap("2026-12-15")).status).toBe(404);
  });
});
