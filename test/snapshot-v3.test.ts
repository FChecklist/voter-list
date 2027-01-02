// Eligibility snapshot version 3 (V1 of PLAN-AT1): name per person, issuedTo and list{name,country,tzOffsetMin} in the signed body.
// Versions 1 and 2 must stay byte for byte what they were: test/fixtures/snapshot-v1.golden.json and snapshot-v2.golden.json were written by the code of the base commit (49981ba) with a fixed clock and a seeded random source.
import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { signSnapshot, verifySnapshot } from "../src/checks";
import { SNAPSHOT_VERSIONS } from "../src/model";
import { generateSigningKey } from "../src/vendor/crypto";
import { enrolVoter, makeHarness, newList, waiting, type Jar } from "./harness";

// ------------------------------------------------------------------------------------------------------------------ a seeded random source, so two runs (base code and new code) make the same ids, keys and signatures
const realRandom = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
function seed(n: number) {
  let s = n >>> 0;
  (globalThis.crypto as any).getRandomValues = (a: Uint8Array) => { for (let i = 0; i < a.length; i++) { s = (Math.imul(s ^ (s >>> 15), 2246822507) + 0x9e3779b9) >>> 0; a[i] = (s >>> 11) & 255; } return a; };
}
/** a fixed Ed25519 key made from the seeded source (PKCS8 = fixed 16-byte header + 32-byte seed), so the signatures repeat. A test key; nothing secret. */
const fixedKey = (): string => { const raw = new Uint8Array(48); raw.set([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]); globalThis.crypto.getRandomValues(raw.subarray(16)); return btoa(String.fromCharCode(...raw)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
afterAll(() => { (globalThis.crypto as any).getRandomValues = realRandom; });

// ------------------------------------------------------------------------------------------------------------------ a small JSON Schema checker (the parts the snapshot schemas use)
function check(v: any, s: any, at = "$"): string[] {
  const out: string[] = [];
  if ("const" in s && v !== s.const) return [`${at}: expected ${JSON.stringify(s.const)}`];
  if (s.enum && !s.enum.includes(v)) return [`${at}: not one of ${JSON.stringify(s.enum)}`];
  if (s.type) { const types: string[] = Array.isArray(s.type) ? s.type : [s.type]; const t = v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v; if (!types.includes(t) && !(t === "integer" && types.includes("number"))) return [`${at}: type ${t}, wanted ${types.join("|")}`]; }
  if (typeof v === "string") { if (s.pattern && !new RegExp(s.pattern).test(v)) out.push(`${at}: pattern`); if (s.minLength && v.length < s.minLength) out.push(`${at}: too short`); }
  if (typeof v === "number" && s.minimum !== undefined && v < s.minimum) out.push(`${at}: below minimum`);
  if (Array.isArray(v) && s.items) v.forEach((x, i) => out.push(...check(x, s.items, `${at}[${i}]`)));
  if (v && typeof v === "object" && !Array.isArray(v) && s.properties) {
    for (const k of s.required ?? []) if (!(k in v)) out.push(`${at}.${k}: missing`);
    for (const k of Object.keys(v)) { if (s.properties[k]) out.push(...check(v[k], s.properties[k], `${at}.${k}`)); else if (s.additionalProperties === false) out.push(`${at}.${k}: not in the contract`); }
  }
  return out;
}
const schemaV1 = JSON.parse(readFileSync("docs/snapshot-v1.json", "utf8"));
const schemaV2 = JSON.parse(readFileSync("docs/snapshot-v2.json", "utf8"));
const schemaV3 = () => JSON.parse(readFileSync("docs/snapshot-v3.json", "utf8"));

// ------------------------------------------------------------------------------------------------------------------ the world: a frozen list of three people, an Organizer, a co-organizer, one noticed meeting, optionally one approved proxy
const DAY = 86_400_000;
const pdf = btoa("%PDF-1.4 proxy form 0123456789");
const PEOPLE = [
  { email: "p1@sample.example", unit: "A-101", name: "Asha Sample" },
  { email: "p2@sample.example", unit: "A-102", name: "Bharat Sample" },
  { email: "p3@sample.example", unit: "A-103", name: "Chitra Sample" },
];
async function world(o: { freeze?: boolean; proxy?: boolean; seeded?: boolean; extra?: Record<string, unknown> } = {}) {
  const h = await makeHarness(o.seeded ? { SIGNING_KEY: fixedKey() } : {});
  const { jar, sid, slug, email } = await newList(h, { extra: o.extra });
  for (const [i, p] of PEOPLE.entries()) await enrolVoter(h, slug, p.email, { unit: p.unit, name: p.name, mobile: `90000005${10 + i}` });
  await h.call("POST", `/api/lists/${sid}/team`, { email: "host1@sample.example" }, jar);
  const hostJar = await h.staff("host1@sample.example");
  const ok = await h.call("POST", `/api/lists/${sid}/records/decide`, { items: await waiting(h, sid, hostJar), decision: "approve" }, hostJar); if (ok.status !== 200) throw new Error(ok.text);
  if (o.freeze !== false) { const f = await h.call("POST", `/api/lists/${sid}/publish/frozen`, { eventName: "Annual general meeting", eventType: "meeting", confirm: "FREEZE", closeNow: true, ackWarnings: true, ackPending: true }, jar); if (f.status !== 201) throw new Error("freeze: " + f.text); }
  h.raw.query("INSERT INTO mtg_meetings (id, society_id, number, title, meeting_type, starts_at, place, mode, status, visibility, created_by, created_at) VALUES ('m1', ?, 1, 'Annual general meeting', 'annual', ?, '', 'in_person', 'noticed', 'private', 'p_x', ?)").run(sid, h.clock.now + 10 * DAY, h.clock.now);
  if (o.proxy) {
    const r = await h.call("PUT", `/api/lists/${sid}/proxy-rules`, { maxPerHolder: 2, expiryDays: 30, lodgeHours: 24, bannedRoles: ["manager"], formRequired: true, countInQuorum: true, separateBallots: false, clause: "Bylaw 14 (made up for the test)" }, jar); if (r.status !== 200) throw new Error("rules: " + r.text);
    const pj = await h.member(slug, PEOPLE[0]!.email);
    const l = await h.call("POST", `/api/v/${slug}/proxies`, { scopeKind: "meeting", scopeId: "m1", holderEmail: PEOPLE[1]!.email, holderRole: "", holderRoleChoice: "none", appointedOn: "2026-11-11", filename: "form.pdf", mime: "application/pdf", base64: pdf }, pj); if (l.status !== 201) throw new Error("lodge: " + l.text);
    const d = await h.call("POST", `/api/lists/${sid}/proxies/${l.json.id}/decide`, { decision: "approve", reason: "", roleCheck: "not_barred" }, jar); if (d.status !== 200) throw new Error("approve: " + d.text);
  }
  const key = (await h.call("GET", "/api/public-key")).json.publicKey as string;
  const snap = (q = "", j: Jar = jar, slugOf = slug, asOf = "2026-11-11") => h.call("GET", `/api/v/${slugOf}/snapshot?asOf=${asOf}${q}`, undefined, j);
  return { h, jar, hostJar, sid, slug, email, key, snap, v3: (j: Jar = jar, q = "") => snap("&snapshotVersion=3" + q, j) };
}
const refusedSeesNothing = (r: { text: string }) => { expect(r.text).not.toContain("sample.example"); expect(r.text).not.toContain("Sample"); };

describe("snapshot v1 and v2 are unchanged (byte for byte against the base commit)", () => {
  test("the plain request and the proxyEvent request give exactly the bytes the base commit gave, and old files still verify", async () => {
    seed(20261111);
    const w = await world({ proxy: true, seeded: true });
    const v1 = await w.snap(), v2 = await w.snap("&proxyEvent=m1");
    expect([v1.status, v2.status]).toEqual([200, 200]);
    if (process.env.WRITE_GOLDEN) { writeFileSync("test/fixtures/snapshot-v1.golden.json", v1.text); writeFileSync("test/fixtures/snapshot-v2.golden.json", v2.text); }
    expect(v1.text).toBe(readFileSync("test/fixtures/snapshot-v1.golden.json", "utf8"));
    expect(v2.text).toBe(readFileSync("test/fixtures/snapshot-v2.golden.json", "utf8"));
    expect([v1.json.snapshotVersion, v2.json.snapshotVersion]).toEqual([1, 2]);
    // the stored files (their fingerprints were made before version 3 existed) still verify
    expect(await verifySnapshot(v1.json, w.key)).toEqual({ ok: true, problem: "" });
    expect(await verifySnapshot(v2.json, w.key)).toEqual({ ok: true, problem: "" });
    expect(check(v1.json, schemaV1)).toEqual([]); expect(check(v2.json, schemaV2)).toEqual([]);
    const ex = JSON.parse(readFileSync("docs/snapshot-v1.example.json", "utf8")); expect(await verifySnapshot(ex.snapshot, ex.trustedPublicKey)).toEqual({ ok: true, problem: "" });
  });

  test("a version value that is not exactly 3 is ignored, as an unknown query word always was", async () => {
    seed(7); const w = await world();
    for (const q of ["&snapshotVersion=2", "&snapshotVersion=4", "&snapshotVersion=", "&snapshotVersion=03", "&version=3"]) { const r = await w.snap(q); expect([q, r.status, r.json.snapshotVersion]).toEqual([q, 200, 1]); }
  });
});

describe("snapshot version 3: what it holds", () => {
  test("asked for with snapshotVersion=3: names, issuedTo, list; no team field; matches docs/snapshot-v3.json; verifies; the default is still version 1", async () => {
    const w = await world({ extra: { country: "India" } });
    const r = await w.v3();
    expect(r.status).toBe(200);
    const s = r.json;
    expect(check(s, schemaV3())).toEqual([]);
    expect(await verifySnapshot(s, w.key)).toEqual({ ok: true, problem: "" });
    expect(s.snapshotVersion).toBe(3);
    expect(s.issuedTo).toBe(w.email); // the caller
    expect(s.list).toEqual({ name: "Sample Heights Residents Welfare Association", country: "India", tzOffsetMin: 330 });
    expect(s).not.toHaveProperty("team"); // co-organizers are invited again by the reader (decision D4)
    expect(s).not.toHaveProperty("proxyEvent");
    expect(Object.fromEntries(s.people.map((p: any) => [p.emailId, p.name]))).toEqual(Object.fromEntries(PEOPLE.map((p) => [p.email, p.name])));
    for (const p of s.people) { expect(p.proxyFor).toBeNull(); expect(p).not.toHaveProperty("proxiesFor"); }
    // every field of version 1 is still there, with the same values
    const v1 = (await w.snap()).json;
    expect(v1.snapshotVersion).toBe(1); expect(Object.keys(v1)).not.toContain("issuedTo"); expect(Object.keys(v1.people[0])).not.toContain("name");
    for (const k of Object.keys(v1)) if (!["snapshotVersion", "snapshotFingerprint", "signature", "people"].includes(k)) expect([k, s[k]]).toEqual([k, v1[k]]);
    expect(s.people.map(({ name: _n, ...p }: any) => p)).toEqual(v1.people);
    expect(SNAPSHOT_VERSIONS).toEqual([1, 2, 3]);
  });

  test("with proxyEvent, version 3 carries the proxy data as version 2 does (proxyEvent, proxyFor, proxiesFor); the two files differ only in what version 3 adds", async () => {
    const w = await world({ proxy: true });
    const v3 = (await w.v3(w.jar, "&proxyEvent=m1")).json, v2 = (await w.snap("&proxyEvent=m1")).json;
    expect(v3.snapshotVersion).toBe(3); expect(v3.proxyEvent).toBe("m1");
    expect(check(v3, schemaV3())).toEqual([]); expect(await verifySnapshot(v3, w.key)).toEqual({ ok: true, problem: "" });
    const holder = v3.people.find((p: any) => p.emailId === PEOPLE[1]!.email);
    expect(holder.proxyFor).toBe(PEOPLE[0]!.email); expect(holder.proxiesFor).toEqual([PEOPLE[0]!.email]);
    expect(v3.people.map(({ name: _n, ...p }: any) => p)).toEqual(v2.people);
    expect((await w.v3(w.jar, "&proxyEvent=nope")).json.code).toBe("proxy_event"); // an unknown event is refused as in version 2
  });

  test("the example file (copied to the other repos) matches the schema and verifies; only made-up addresses; changed or foreign-key copies are refused", async () => {
    const ex = JSON.parse(readFileSync("docs/snapshot-v3.example.json", "utf8")) as { trustedPublicKey: string; snapshot: any };
    expect(check(ex.snapshot, schemaV3())).toEqual([]);
    expect(await verifySnapshot(ex.snapshot, ex.trustedPublicKey)).toEqual({ ok: true, problem: "" });
    expect((await verifySnapshot(ex.snapshot, (await generateSigningKey()).publicKeyRaw)).problem).toMatch(/not the trusted key/);
    expect(check({ ...ex.snapshot, team: [] }, schemaV3())).not.toEqual([]); // an added field needs a new version
    expect(check(ex.snapshot, schemaV2)).not.toEqual([]); expect(check(ex.snapshot, schemaV1)).not.toEqual([]); // each file has its own schema
    const mails = JSON.stringify(ex).match(/[\w.+-]+@[\w.-]+/g) ?? [];
    expect(mails.length).toBeGreaterThan(0); for (const m of mails) expect(m).toMatch(/@sample\.example$/);
  });
});

describe("snapshot version 3: tampering", () => {
  test("a changed name, issuedTo, list field, person or version fails; a re-signing with another key is refused; versions cannot be relabelled", async () => {
    const w = await world({ proxy: true });
    const s = (await w.v3()).json;
    const clone = () => JSON.parse(JSON.stringify(s));
    expect((await verifySnapshot(s, w.key)).ok).toBe(true);
    const bad = async (f: (c: any) => void) => { const c = clone(); f(c); return (await verifySnapshot(c, w.key)).problem; };
    expect(await bad((c) => { c.people[0].name = "Someone Else"; })).toBe("fingerprint does not match the content");
    expect(await bad((c) => { c.issuedTo = "other@sample.example"; })).toBe("fingerprint does not match the content");
    expect(await bad((c) => { c.list.name = "Another List"; })).toBe("fingerprint does not match the content");
    expect(await bad((c) => { c.list.country = "Nepal"; })).toBe("fingerprint does not match the content");
    expect(await bad((c) => { c.list.tzOffsetMin = 0; })).toBe("fingerprint does not match the content");
    expect(await bad((c) => { delete c.people[0].name; })).toBe("fingerprint does not match the content");
    expect(await bad((c) => { delete c.issuedTo; })).toBe("fingerprint does not match the content");
    expect(await bad((c) => { delete c.list; })).toBe("fingerprint does not match the content");
    expect(await bad((c) => { c.people[1].canVote = !c.people[1].canVote; })).toBe("fingerprint does not match the content");
    expect(await bad((c) => { c.snapshotVersion = 2; })).toBe("fingerprint does not match the content"); // relabelled as version 2
    expect(await bad((c) => { c.snapshotVersion = 1; })).toBe("fingerprint does not match the content");
    expect(await bad((c) => { c.snapshotVersion = 4; })).toBe("unknown snapshotVersion");
    // an older file relabelled as version 3 is refused too
    const v1 = (await w.snap()).json; v1.snapshotVersion = 3; expect((await verifySnapshot(v1, w.key)).problem).toBe("fingerprint does not match the content");
    // a forger who changes issuedTo and signs with their own key is not trusted
    const forger = await generateSigningKey(); const { snapshotFingerprint: _f, signature: _g, ...body } = clone(); body.issuedTo = "forger@sample.example";
    const forged = await signSnapshot(body, forger.privateKeyPkcs8, forger.publicKeyRaw);
    expect((await verifySnapshot(forged, forger.publicKeyRaw)).ok).toBe(true); // control: well formed
    expect((await verifySnapshot(forged, w.key)).problem).toMatch(/not the trusted key/);
  });
});

describe("snapshot version 3: who may ask, and the refusals", () => {
  test("issuedTo is the caller; an Organizer of another list gets nothing", async () => {
    const w = await world();
    expect((await w.v3()).json.issuedTo).toBe("organizer@sample.example");
    const again = await w.h.staff("organizer@sample.example"); expect((await w.v3(again)).json.issuedTo).toBe("organizer@sample.example");
    const other = await w.h.staff("another.organizer@sample.example");
    await w.h.call("POST", "/api/lists", { name: "Other Association", kind: "RWA", country: "India", state: "Karnataka", ruleCode: 4 }, other);
    const o = await w.v3(other); expect([o.status, o.json.code]).toEqual([404, "not_found"]); refusedSeesNothing(o);
  });

  test("after the list is handed to a new Organizer, issuedTo is the new Organizer (not the person who made the list) and the former Organizer, now a co-organizer, is refused", async () => {
    const w = await world();
    const t = await w.h.call("POST", `/api/lists/${w.sid}/team/organizer`, { email: "host1@sample.example" }, w.jar); expect(t.status).toBe(200);
    const nowOrg = await w.h.staff("host1@sample.example");
    const r = await w.v3(nowOrg); expect(r.status).toBe(200); expect(r.json.issuedTo).toBe("host1@sample.example"); expect(await verifySnapshot(r.json, w.key)).toEqual({ ok: true, problem: "" });
    const before = await w.v3(w.jar); expect([before.status, before.json.code]).toEqual([403, "forbidden"]); refusedSeesNothing(before);
  });

  test("co-organizer 403, voter 401, signed-out 401; each sees no person and nothing is written to the audit trail", async () => {
    const w = await world();
    const issued = () => (w.h.raw.query("SELECT COUNT(*) AS n FROM audit_entries WHERE type = 'snapshot.issued'").get() as { n: number }).n;
    const host = await w.v3(w.hostJar); expect([host.status, host.json.code]).toEqual([403, "forbidden"]); refusedSeesNothing(host);
    const voter = await w.h.member(w.slug, PEOPLE[0]!.email); const v = await w.v3(voter); expect(v.status).toBe(401); refusedSeesNothing(v);
    const out = await w.v3({}); expect([out.status, out.json.code]).toEqual([401, "signed_out"]); refusedSeesNothing(out);
    expect(issued()).toBe(0);
    const ok = await w.v3(); expect(ok.status).toBe(200); expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(issued()).toBe(1);
  });

  test("the role is checked in the snapshot code itself too, not only in the role table", async () => {
    const w = await world();
    const { eligibilitySnapshot } = await import("../src/publish");
    const store = await import("../src/store");
    const hostCtx = await store.staffCtx(w.h.env, w.h.clock.now, "host1@sample.example", w.sid);
    expect(hostCtx.role).toBe("host");
    const saved = store.CAN.snapshot!.slice(); store.CAN.snapshot!.push("host"); // pretend the table were loosened
    try {
      await expect(eligibilitySnapshot(hostCtx, "2026-11-11", null, 3)).rejects.toMatchObject({ status: 403, code: "forbidden" });
      expect((await eligibilitySnapshot(hostCtx, "2026-11-11", null, 1)).snapshotVersion).toBe(1); // version 1 follows the table, as before
    } finally { store.CAN.snapshot!.splice(0, store.CAN.snapshot!.length, ...saved); }
  });

  test("a list made only for attendance (an uploaded sheet) has no version 3: 404, as for version 1", async () => {
    const w = await world();
    expect((await w.v3()).status).toBe(200);
    w.h.raw.query("UPDATE societies SET purpose = 'attendance_upload'").run();
    const r = await w.v3(); expect([r.status, r.json.code]).toEqual([404, "not_found"]); refusedSeesNothing(r);
  });

  test("an open list: 409 not_frozen; again after it is reopened; a bad date 400; erased 410", async () => {
    const open = await world({ freeze: false });
    const r0 = await open.v3(); expect([r0.status, r0.json.code]).toEqual([409, "not_frozen"]); refusedSeesNothing(r0);
    const w = await world();
    for (const bad of ["", "15-12-2026", "2026-02-30"]) { const r = await w.snap("&snapshotVersion=3", w.jar, w.slug, bad); expect([bad, r.status, r.json.code]).toEqual([bad, 400, "as_of"]); }
    expect((await w.h.call("POST", `/api/lists/${w.sid}/reopen`, { reason: "Add a late owner", confirm: "REOPEN" }, w.jar)).status).toBe(200);
    expect((await w.v3()).json.code).toBe("not_frozen");
    const e = await world();
    e.h.env.RETENTION_DAYS = "30"; e.h.clock.now += 40 * DAY;
    const again = await e.h.staff("organizer@sample.example");
    expect((await e.h.call("POST", `/api/lists/${e.sid}/erase`, { confirm: "ERASE" }, again)).status).toBe(200);
    const gone = await e.v3(again); expect([gone.status, gone.json.code]).toEqual([410, "erased"]); refusedSeesNothing(gone);
  });

  test("audit and rate limit: one signed line per issue (counts and the version, no names, no email addresses); version 3 and version 1 share the hourly limit of the list", async () => {
    const w = await world();
    const r = await w.v3(); expect(r.status).toBe(200);
    const lastLine = () => (w.h.raw.query("SELECT entry_json FROM audit_entries WHERE type = 'snapshot.issued' ORDER BY seq DESC LIMIT 1").get() as { entry_json: string }).entry_json;
    const last = lastLine();
    expect(JSON.parse(last).payload).toMatchObject({ asOf: "2026-11-11", snapshot: r.json.snapshotFingerprint, people: 3, version: 3 });
    expect(last).not.toContain("sample.example"); expect(last).not.toContain("Sample");
    expect((await w.snap()).status).toBe(200);
    expect(Object.keys(JSON.parse(lastLine()).payload).sort()).toEqual(["asOf", "inArrears", "people", "pub", "snapshot"]); // the old line has no version word
    for (let i = 2; i < 60; i++) expect((i % 2 ? await w.snap() : await w.v3()).status).toBe(200);
    expect((await w.v3()).status).toBe(429);
    expect((await w.snap()).status).toBe(429);
  });
});

// TH-12: Attendance takes only a version 3 file issued to the person sending it, so the download button must ask for exactly that.
test("the Attendance download button asks for a version 3 file issued to the Organizer", async () => {
  const js = readFileSync("public/assets/organizer-work.js", "utf8");
  const extra = /\/snapshot\?asOf=\$\{day\}([^`]*)`/.exec(js)![1]!;
  const w = await world(); const r = await w.snap(extra);
  expect(r.status).toBe(200);
  expect(r.json.snapshotVersion).toBe(3); expect(r.json.issuedTo).toBe(w.email);
});
