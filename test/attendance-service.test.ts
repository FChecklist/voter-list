// V2 (0.11.0): Meetings, Elections and Results read the separate Attendance service through its outbound contract. The service is a FAKE here (made-up key, made-up people, https://attendance.sample.example).
// The switch is off by default (every other test file runs in that state and is unchanged). On = all three settings right. Half set or wrong = bad: every reader fails closed.
import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { configWords, limits, parseRef, serviceConfig } from "../src/attendance-service";
import { verifyCountsFile } from "../src/attendance-counts";
import type { Env } from "../src/db";
import { canonical } from "../src/vendor/canonical";
import { generateSigningKey, signMessage } from "../src/vendor/crypto";
import { asMember, base, draft, emailOf, RO, toVoting, voterUrl } from "./elections-world";
import { enrolVoter, makeHarness, newList, waiting, type Harness, type R } from "./harness";

const URL_ = "https://attendance.sample.example";
const SVC_KEY = "made-up-service-key-0123456789-abcdefghij"; // 41 characters, made up
const LINK = "0123456789abcdef", SID = "att_0123456789abcdef01", REF = `${LINK}-${SID}`;
const OTHER_LINK = "fedcba9876543210", OTHER_SID = "att_fedcba987654321001";
const DOMAIN = "attendance/counts-file/v1\n";
const keyPair = await generateSigningKey(), otherPair = await generateSigningKey();

interface Spec { eligible: number; present: number; status: "open" | "closed"; ageMs: number; status_code?: number; throws?: boolean; hang?: boolean; big?: boolean; redirect?: boolean; signWith?: "other"; tamper?: boolean; asLink?: string; asSession?: string; who?: Record<string, boolean>; presentStatus?: number; presentBody?: unknown; noJson?: boolean }
interface Call { method: string; url: string; auth: string | null; att: string | null; cookie: string | null; body: string | null }
/** The fake service. `sessions` is keyed by "<link>-<session>"; anything not in it answers 404. */
function fake(clock: () => number) {
  const sessions: Record<string, Spec> = {};
  const calls: Call[] = [];
  const sign = async (body: Record<string, unknown>, who: "own" | "other") => ({ body, signature: { alg: "Ed25519", sig: await signMessage((who === "other" ? otherPair : keyPair).privateKeyPkcs8, DOMAIN + canonical(body)) } });
  const fetchFake = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(String(input)); const h = new Headers(init?.headers);
    calls.push({ method: init?.method ?? "GET", url: String(input), auth: h.get("authorization"), att: h.get("x-att"), cookie: h.get("cookie"), body: typeof init?.body === "string" ? init.body : null });
    if (u.origin !== URL_) throw new Error("a call to another address: " + u.origin);
    const m = /^\/api\/v\/([0-9a-f]{16})\/attendance\/(att_[0-9a-f]{18})\/counts\.json$/.exec(u.pathname);
    if (m && (init?.method ?? "GET") === "GET") {
      const s = sessions[`${m[1]}-${m[2]}`]; if (!s) return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
      if (s.hang) return new Promise<Response>((_, rej) => init?.signal?.addEventListener("abort", () => rej(new Error("aborted"))));
      if (s.throws) throw new TypeError("network down");
      if (s.redirect) return new Response(null, { status: 302, headers: { location: "https://evil.sample.example/steal" } });
      if (s.status_code) return new Response(JSON.stringify({ error: "x" }), { status: s.status_code });
      if (s.big) return new Response("x".repeat(9000), { status: 200 });
      if (s.noJson) return new Response("<html>hello</html>", { status: 200 });
      const issuedAt = clock() - s.ageMs;
      const body = { format: "attendance-counts/1", listSlug: s.asLink ?? m[1]!, sessionId: s.asSession ?? m[2]!, issuedAt, startsAt: "2026-11-12T10:00", startsAtMs: Date.UTC(2026, 10, 12, 4, 30), mode: "in_person", status: s.status, closedAt: s.status === "closed" ? Date.UTC(2026, 10, 12, 14, 0) : null, counts: { eligible: s.eligible, present: s.present } };
      const file = await sign(body, s.signWith === "other" ? "other" : "own");
      if (s.tamper) (file.body as { counts: { present: number } }).counts.present += 5; // the signature no longer fits
      return new Response(JSON.stringify(file), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.pathname === "/api/service/present" && init?.method === "POST") {
      if (h.get("authorization") !== `Bearer ${SVC_KEY}` || h.get("x-att") !== "1") return new Response("{}", { status: 401 });
      const b = JSON.parse(String(init.body)) as { listSlug: string; sessionId: string; unit: string; email: string };
      const s = sessions[`${b.listSlug}-${b.sessionId}`]; if (!s) return new Response("{}", { status: 404 });
      if (s.throws) throw new TypeError("network down");
      if (s.presentStatus) return new Response(JSON.stringify(s.presentBody ?? {}), { status: s.presentStatus }); // an error status may carry a yes in its body: it must still not count
      if (s.presentBody !== undefined) return new Response(JSON.stringify(s.presentBody), { status: 200 });
      return new Response(JSON.stringify({ present: !!s.who?.[b.email.toLowerCase()] }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  const env: Partial<Env> = { ATTENDANCE_URL: URL_, ATTENDANCE_PUBLIC_KEY: keyPair.publicKeyRaw, ATTENDANCE_SERVICE_KEY: SVC_KEY, attendanceFetch: fetchFake };
  return { sessions, calls, env };
}
const turnOn = (h: Harness) => { const f = fake(() => h.clock.now); Object.assign(h.env, f.env); return f; };
const open = (over: Partial<Spec> = {}): Spec => ({ eligible: 4, present: 3, status: "open", ageMs: 1_000, ...over });
const closed = (over: Partial<Spec> = {}): Spec => open({ status: "closed", ...over });
afterEach(() => { limits.timeoutMs = 6_000; });

// ------------------------------------------------------------------------------------------------------------------ the settings
describe("the three settings: off, on, or wrong", () => {
  const E = (o: Record<string, string> = {}) => ({ ...o }) as unknown as Env;
  const good = { ATTENDANCE_URL: URL_, ATTENDANCE_PUBLIC_KEY: keyPair.publicKeyRaw, ATTENDANCE_SERVICE_KEY: SVC_KEY };
  test("none set (or only empty or blank) is off; all three right is on", () => {
    expect(serviceConfig(E()).mode).toBe("off");
    expect(serviceConfig(E({ ATTENDANCE_URL: "", ATTENDANCE_PUBLIC_KEY: "  ", ATTENDANCE_SERVICE_KEY: "" })).mode).toBe("off");
    expect(serviceConfig(E(good))).toEqual({ mode: "on", base: URL_, publicKey: keyPair.publicKeyRaw, serviceKey: SVC_KEY });
    expect((serviceConfig(E({ ...good, ATTENDANCE_URL: `${URL_}/` })) as any).base).toBe(URL_); // one trailing slash is fine
  });
  test("one or two set is bad, and the words name the missing setting and no value", () => {
    for (const drop of Object.keys(good)) {
      const c = serviceConfig(E({ ...good, [drop]: "" })); expect(c.mode).toBe("bad");
      const w = configWords(c as any); expect(w).toContain(`${drop} is not set`); expect(w).toContain("nobody is treated as present"); expect(w).not.toContain(SVC_KEY); expect(w).not.toContain(keyPair.publicKeyRaw);
    }
    for (const keep of Object.keys(good)) expect(serviceConfig(E({ [keep]: (good as any)[keep] })).mode).toBe("bad");
  });
  test("an address that is not plain https, a key of the wrong shape and a short service key are bad", () => {
    const bad = (o: Record<string, string>) => serviceConfig(E({ ...good, ...o }));
    for (const u of ["http://attendance.sample.example", "ftp://attendance.sample.example", "attendance.sample.example", "https://user:pw@attendance.sample.example", "https://attendance.sample.example/api", "https://attendance.sample.example/?x=1", "https://attendance.sample.example/#a", "javascript:alert(1)", "https://"]) expect([u, bad({ ATTENDANCE_URL: u }).mode]).toEqual([u, "bad"]);
    expect(bad({ ATTENDANCE_PUBLIC_KEY: "short" }).mode).toBe("bad");
    expect(bad({ ATTENDANCE_SERVICE_KEY: "x".repeat(31) }).mode).toBe("bad");
    expect(bad({ ATTENDANCE_SERVICE_KEY: "x".repeat(20) + " " + "y".repeat(20) }).mode).toBe("bad");
    const c = bad({ ATTENDANCE_URL: "http://attendance.sample.example", ATTENDANCE_SERVICE_KEY: "x".repeat(31) }); expect(JSON.stringify(c)).not.toContain("x".repeat(31));
  });
  test("a session is named as <link>-<session id>; anything else (a web address included) is not a reference", () => {
    expect(parseRef(REF)).toEqual({ link: LINK, sessionId: SID });
    for (const v of ["", null, undefined, 5, SID, LINK, `${LINK}-att_short`, `${LINK.toUpperCase()}-${SID}`, `https://evil.sample.example/${REF}`, `${REF}/x`, `${LINK}:${SID}`]) expect([v, parseRef(v)]).toEqual([v, null]);
  });
  test("the copy of the reader is the Attendance product's own file, byte for byte after its one added line", () => {
    const mine = readFileSync("src/attendance-counts.ts", "utf8").replace(/\r/g, "").split("\n").slice(1).join("\n"); // line endings do not count (a Windows clone has CRLF)
    expect(createHash("sha256").update(mine).digest("hex")).toBe("9127fd41414bc9cba2a1efe219777e5d9f43a7857491852a2126f6cbef1b74b1"); // sha256 of split-target src/verify-counts.ts at 0.17.0, with LF line endings
  });
  test("the example counts file of the contract verifies with its made-up public key, and one changed number does not", async () => {
    const f = JSON.parse(readFileSync("test/fixtures/counts-file-v1.example.json", "utf8"));
    const pub = "dvRiB38dtydrGYb0bzS7CZE_Y1usYzEjJBgXZZfwcVA", ex = { listSlug: "0123456789abcdef", sessionId: "att_0123456789abcdef01" };
    expect((await verifyCountsFile(f, pub, ex, { now: f.body.issuedAt + 1000 })).ok).toBe(true);
    f.body.counts.present = 88; expect(await verifyCountsFile(f, pub, ex, { now: f.body.issuedAt + 1000 })).toEqual({ ok: false, reason: "signature" });
  });
});

// ------------------------------------------------------------------------------------------------------------------ off: today's behaviour
describe("off (the default): the service is never called and Attendance here answers as before", () => {
  test("with no setting, a fake that would blow up is never used, attendance routes answer, and the status says off", async () => {
    let called = 0; const h = await makeHarness({ MEETINGS_ENABLED: "1", attendanceFetch: (async () => { called++; throw new Error("must not be called"); }) as unknown as typeof fetch });
    const { jar, sid, slug } = await newList(h);
    const s = await h.call("POST", `/api/lists/${sid}/attendance/sessions`, { title: "Annual meeting", startsAt: "2026-12-05T18:00", place: "Club house", mode: "online" }, jar); expect(s.status).toBe(201);
    expect((await h.call("GET", `/api/v/${slug}/attendance`)).status).toBe(200);
    expect((await h.call("GET", `/api/v/${slug}/attendance/${s.json.session.id}`)).status).toBe(200);
    expect((await h.call("GET", "/api/attendance/lists", undefined, jar)).status).toBe(200);
    const st = await h.call("GET", "/api/attendance-service", undefined, jar); expect(st.json.mode).toBe("off");
    expect((await h.call("GET", "/api/attendance-service")).status).toBe(401);
    expect(called).toBe(0);
  });
});

// ------------------------------------------------------------------------------------------------------------------ Meetings
async function meetingWorld(o: { settings?: "on" | "none" | "half" } = {}) {
  const h = await makeHarness({ MEETINGS_ENABLED: "1" }); const { jar, sid, slug } = await newList(h);
  for (let i = 0; i < 4; i++) await enrolVoter(h, slug, `v${i}@sample.example`, { unit: `A-${i + 1}`, name: `Person ${i} Sample`, mobile: `900000050${i}` });
  await h.call("POST", `/api/lists/${sid}/records/decide`, { items: await waiting(h, sid, jar), decision: "approve" }, jar);
  const f = o.settings === "none" ? null : turnOn(h);
  if (o.settings === "half") delete h.env.ATTENDANCE_SERVICE_KEY;
  const base = `/api/lists/${sid}/meetings`;
  const rule = (pct: number) => h.call("PUT", `${base}/rules/annual`, { noticeDays: 21, quorumPercent: pct, clause: "Bylaw 12", adjournClause: "Meet again after seven days." }, jar);
  const meeting = (o2: Record<string, unknown> = {}) => h.call("POST", base, { title: "Annual meeting", type: "annual", startsAt: "2026-12-05T18:00", place: "Club house", mode: "in_person", ...o2 }, jar);
  const quorum = async (mid: string) => (await h.call("GET", `${base}/${mid}/quorum`, undefined, jar)).json.quorum;
  return { h, jar, sid, slug, f: f!, base, rule, meeting, quorum };
}
const linked = async (w: Awaited<ReturnType<typeof meetingWorld>>, pct = 50) => { expect((await w.rule(pct)).status).toBe(200); const r = await w.meeting({ attendanceSessionId: REF }); expect(r.status).toBe(201); return r.json.meeting.id as string; };

describe("Meetings on the service: the quorum comes from a verified signed file", () => {
  test("a session of the service can be linked, the quorum is read from its counts, and what was sent is only the address", async () => {
    const w = await meetingWorld(); w.f.sessions[REF] = open({ eligible: 4, present: 2 });
    const mid = await linked(w);
    expect(await w.quorum(mid)).toMatchObject({ linked: true, eligible: 4, present: 2, required: 2, met: true });
    w.f.sessions[REF]!.present = 1; expect(await w.quorum(mid)).toMatchObject({ present: 1, met: false });
    for (const c of w.f.calls) { expect(c.method).toBe("GET"); expect(c.url.startsWith(`${URL_}/api/v/${LINK}/attendance/${SID}/counts.json`)).toBe(true); expect([c.auth, c.att, c.cookie, c.body]).toEqual([null, null, null, null]); } // no key, no cookie, no person
    expect(w.f.calls.length).toBeGreaterThan(2);
  });
  test("where one home has two people who may attend, a count of people could count the home twice, so no percent quorum is worked out", async () => {
    const w = await meetingWorld(); w.f.sessions[REF] = open({ eligible: 4, present: 2 });
    const mid = await linked(w);
    const v = w.h.raw.query("SELECT * FROM voters WHERE status = 'approved' LIMIT 1").get() as Record<string, any>;
    const cols = Object.keys(v); const second = { ...v, id: "vtr_second", email: "second@sample.example" };
    w.h.raw.query(`INSERT INTO voters (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(...cols.map((c) => (second as any)[c]));
    expect(await w.quorum(mid)).toMatchObject({ met: false, present: 0 });
    expect((await w.quorum(mid)).words).toContain("a home could count twice");
  });
  test("a rule of 0 percent still shows the figures; a rule of 100 percent needs everyone", async () => {
    const w = await meetingWorld(); w.f.sessions[REF] = open({ eligible: 4, present: 4 });
    expect(await w.quorum(await linked(w, 100))).toMatchObject({ required: 4, met: true });
    w.f.sessions[REF]!.present = 3; const m2 = (await w.meeting({ attendanceSessionId: REF })).json.meeting.id; expect(await w.quorum(m2)).toMatchObject({ met: false });
  });
  const cases: Array<[string, Partial<Spec>, string]> = [
    ["a file whose number was changed after it was signed", { tamper: true }, "did not pass the check"],
    ["a file signed by another key", { signWith: "other" }, "did not pass the check"],
    ["a file that is not JSON", { noJson: true }, "did not pass the check"],
    ["a genuine file of another list", { asLink: OTHER_LINK }, "different list or session"],
    ["a genuine file of another session", { asSession: OTHER_SID }, "different list or session"],
    ["an open session's file older than five minutes", { ageMs: 6 * 60_000 }, "older than five minutes"],
    ["a file from the future", { ageMs: -10 * 60_000 }, "older than five minutes"],
    ["a service that cannot be reached", { throws: true }, "could not be reached"],
    ["a service that answers 500", { status_code: 500 }, "could not be reached"],
    ["a service that answers 429", { status_code: 429 }, "busy"],
    ["a service that redirects", { redirect: true }, "could not be reached"],
    ["an answer larger than the limit", { big: true }, "could not be reached"],
    ["a service that answers 401", { status_code: 401 }, "refused"],
  ];
  for (const [name, spec, words] of cases) test(`fails closed on ${name}: no figure, no quorum, and the Organizer is told`, async () => {
    const w = await meetingWorld(); w.f.sessions[REF] = open();
    const mid = await linked(w, 50); const mid0 = (await (async () => { await w.rule(0); return (await w.meeting({ attendanceSessionId: REF })).json.meeting.id; })());
    Object.assign(w.f.sessions[REF]!, spec);
    for (const id of [mid, mid0]) { const q = await w.quorum(id); expect(q).toMatchObject({ linked: true, eligible: 0, present: 0, met: false }); expect(q.words).toContain(words); expect(q.words).toContain("no quorum is assumed"); }
    expect(w.f.calls.every((c) => c.url.startsWith(URL_))).toBe(true);
  });
  test("a service that never answers is cut off at the time limit", async () => {
    const w = await meetingWorld(); w.f.sessions[REF] = open(); const mid = await linked(w);
    limits.timeoutMs = 40; w.f.sessions[REF]!.hang = true; const t0 = Date.now();
    expect(await w.quorum(mid)).toMatchObject({ met: false }); expect(Date.now() - t0).toBeLessThan(2000);
  });
  test("a session the service does not know, a malformed reference and a web address cannot be linked, and nothing is fetched for the last two", async () => {
    const w = await meetingWorld(); await w.rule(50); const before = w.f.calls.length;
    let r = await w.meeting({ attendanceSessionId: `${OTHER_LINK}-${OTHER_SID}` }); expect([r.status, r.json.code]).toEqual([404, "no_session"]);
    for (const bad of ["att_0123456789abcdef01", "https://evil.sample.example/x", "../../etc", REF + "/x"]) { r = await w.meeting({ attendanceSessionId: bad }); expect([bad, r.status, r.json.code]).toEqual([bad, 404, "no_session"]); }
    expect(w.f.calls.length).toBe(before + 1); // only the well-formed unknown one went out
    expect(w.f.calls.every((c) => new URL(c.url).origin === URL_)).toBe(true);
  });
  test("linking while the service is down is refused with the plain words, not as 'not found'", async () => {
    const w = await meetingWorld(); await w.rule(50); w.f.sessions[REF] = open({ throws: true });
    const r = await w.meeting({ attendanceSessionId: REF }); expect(r.status).toBe(503); expect(r.json.error).toContain("could not be reached");
  });
  test("half set: nothing can be linked, a link made earlier gives no quorum, and the Organizer is told which setting is missing", async () => {
    const w = await meetingWorld(); w.f.sessions[REF] = open(); const mid = await linked(w);
    delete w.h.env.ATTENDANCE_PUBLIC_KEY; // the owner removes one setting
    const q = await w.quorum(mid); expect(q).toMatchObject({ met: false, present: 0 }); expect(q.words).toContain("ATTENDANCE_PUBLIC_KEY is not set");
    const r = await w.meeting({ attendanceSessionId: REF }); expect([r.status, r.json.code]).toEqual([503, "attendance_config"]); expect(r.json.error).toContain("ATTENDANCE_PUBLIC_KEY is not set");
    const st = await w.h.call("GET", "/api/attendance-service", undefined, w.jar); expect(st.json.mode).toBe("bad"); expect(st.json.message).toContain("ATTENDANCE_PUBLIC_KEY is not set");
    expect(JSON.stringify(st.json)).not.toContain(SVC_KEY);
  });
  test("a decision cannot be taken while the service cannot be trusted", async () => {
    const w = await meetingWorld(); w.f.sessions[REF] = open({ eligible: 4, present: 4 }); const mid = await linked(w);
    const q = await w.quorum(mid); expect(q.met).toBe(true);
    w.f.sessions[REF]!.tamper = true; expect((await w.quorum(mid)).met).toBe(false);
  });
});

// ------------------------------------------------------------------------------------------------------------------ the Attendance addresses of this site
describe("on: the Attendance routes here are hidden; half set: they are not", () => {
  const PATHS: Array<[string, string]> = [
    ["GET", "/api/v/0123456789abcdef/attendance"], ["GET", "/api/v/0123456789abcdef/attendance/att_x"], ["POST", "/api/v/0123456789abcdef/attendance/att_x/here"], ["GET", "/api/v/0123456789abcdef/attend/me"],
    ["GET", "/api/attendance/template.csv"], ["GET", "/api/attendance/template.xlsx"], ["GET", "/api/attendance/lists"], ["POST", "/api/attendance/rosters"], ["GET", "/api/attendance/rosters"],
    ["POST", "/api/lists/lst_1/attendance/sessions"], ["GET", "/api/lists/lst_1/attendance/sessions"], ["GET", "/api/lists/lst_1/attendance/sessions/att_x"], ["GET", "/api/lists/lst_1/attendance/sessions/att_x/sheet.csv"],
    ["POST", "/api/lists/lst_1/attendance/sessions/att_x/mark"], ["POST", "/api/lists/lst_1/attendance/sessions/att_x/close"],
  ];
  test("every Attendance address answers 404 with a plain message when on, nothing else is hidden, and the tables stay", async () => {
    const h = await makeHarness(); const { jar, sid, slug } = await newList(h);
    const s = await h.call("POST", `/api/lists/${sid}/attendance/sessions`, { title: "Annual meeting", startsAt: "2026-12-05T18:00", mode: "online" }, jar); expect(s.status).toBe(201);
    turnOn(h);
    for (const [m, p] of PATHS) { const r = await h.call(m, p, m === "POST" ? {} : undefined, jar); expect([m, p, r.status, r.json?.code]).toEqual([m, p, 404, "attendance_moved"]); expect(r.json.error).toContain("own service"); }
    expect((await h.call("GET", `/api/v/${slug}/attendance`, undefined, jar)).status).toBe(404);
    expect((await h.call("GET", `/api/v/${slug}`)).status).toBe(200); expect((await h.call("GET", `/api/lists/${sid}`, undefined, jar)).status).toBe(200); expect((await h.call("GET", "/api/attendance-service", undefined, jar)).json.mode).toBe("on");
    expect((h.raw.query("SELECT COUNT(*) AS n FROM att_sessions").get() as { n: number }).n).toBe(1); // nothing was deleted
    delete h.env.ATTENDANCE_URL; delete h.env.ATTENDANCE_PUBLIC_KEY; delete h.env.ATTENDANCE_SERVICE_KEY; // switched off again: the old session is there and answers
    expect((await h.call("GET", `/api/v/${slug}/attendance/${s.json.session.id}`)).status).toBe(200);
  });
  test("half set leaves the routes as they were (only the readers fail closed)", async () => {
    const h = await makeHarness(); const { slug } = await newList(h); turnOn(h); delete h.env.ATTENDANCE_SERVICE_KEY;
    expect((await h.call("GET", `/api/v/${slug}/attendance`)).status).toBe(200);
  });
  test("a route list in this test is a real one: every path above is a route of the handler when off", async () => {
    const h = await makeHarness(); const { jar } = await newList(h);
    for (const [m, p] of PATHS.slice(0, 9)) { const r = await h.call(m, p, m === "POST" ? {} : undefined, jar); expect([p, r.json?.code]).not.toEqual([p, "attendance_moved"]); }
  });
});

// ------------------------------------------------------------------------------------------------------------------ Elections
describe("Elections on the service: a paper ballot needs a plain yes from the keyed address", () => {
  async function paper() {
    const b = await base({ voters: 8 }); const f = turnOn(b.h);
    f.sessions[REF] = open({ who: { [emailOf(7)]: true } });
    const w = await draft(b, { mode: "in_person", body: { attendanceSessionId: REF } }); await toVoting(w);
    const ro = await asMember(w, RO);
    const find = async (t: string) => (await w.h.call("GET", voterUrl(w, `/roll?find=${encodeURIComponent(t)}`), undefined, ro)).json.people[0].rollId as number;
    const issue = (rollId: number) => w.h.call("POST", voterUrl(w, "/paper/issue"), { rollId }, ro);
    const votes = () => (w.h.raw.query("SELECT COUNT(*) AS n FROM el_voted").get() as { n: number }).n;
    return { w, f, ro, find, issue, votes };
  }
  test("a person the service says is present gets a paper ballot; the call holds the key and the contract's four fields and nothing else", async () => {
    const p = await paper(); const id = await p.find("A-108"); // emailOf(7) is the person of A-108
    const r = await p.issue(id); expect(r.status).toBe(201);
    const pc = p.f.calls.filter((c) => c.method === "POST"); expect(pc.length).toBe(1);
    expect(pc[0]!.url).toBe(`${URL_}/api/service/present`); expect(pc[0]!.auth).toBe(`Bearer ${SVC_KEY}`); expect(pc[0]!.att).toBe("1"); expect(pc[0]!.cookie).toBeNull();
    expect(JSON.parse(pc[0]!.body!)).toEqual({ listSlug: LINK, sessionId: SID, unit: "A-108", email: emailOf(7) });
    for (const c of p.f.calls.filter((c) => c.method === "GET")) expect([c.auth, c.att, c.body]).toEqual([null, null, null]); // the key goes only with the one call that needs it
  });
  test("a person the service says is not present gets none", async () => {
    const p = await paper(); const r = await p.issue(await p.find("A-101")); expect([r.status, r.json.code]).toEqual([409, "not_present"]); expect(p.votes()).toBe(0);
  });
  const trouble: Array<[string, Partial<Spec>]> = [
    ["the service is unreachable", { throws: true }], ["the service answers 429", { presentStatus: 429 }], ["the service answers 500", { presentStatus: 500 }], ["the service answers 401", { presentStatus: 401 }],
    ["the service answers 500 with a yes in the body", { presentStatus: 500, presentBody: { present: true } }], ["the service answers 429 with a yes in the body", { presentStatus: 429, presentBody: { present: true } }], ["the service answers 401 with a yes in the body", { presentStatus: 401, presentBody: { present: true } }],
    ["the answer is a yes with something else beside it", { presentBody: { present: true, extra: 1 } }], ["the answer is the text yes", { presentBody: { present: "true" } }], ["the answer is not an object", { presentBody: true }],
  ];
  for (const [name, spec] of trouble) test(`fails closed when ${name}: no paper ballot, and a plain message rather than a yes`, async () => {
    const p = await paper(); Object.assign(p.f.sessions[REF]!, spec);
    const r = await p.issue(await p.find("A-108")); expect(r.status).toBe(503); expect(r.json.error).toContain("Nobody is treated as present"); expect(p.votes()).toBe(0);
  });
  test("a session of the service can be named for an election only when its signed file checks out", async () => {
    const b = await base({ voters: 8 }); const f = turnOn(b.h); f.sessions[REF] = open({ tamper: true });
    const w = await draft(b, { mode: "in_person" });
    const put = (id: string) => w.h.call("PATCH", `/api/lists/${w.sid}/elections/${w.eid}`, { attendanceSessionId: id }, w.jar);
    expect((await put(REF)).status).toBe(503); f.sessions[REF]!.tamper = false; expect((await put(REF)).status).toBe(200);
    const r = await put(`${OTHER_LINK}-${OTHER_SID}`); expect([r.status, r.json.code]).toEqual([400, "bad_attendance"]);
    expect((await put("att_0123456789abcdef01")).json.code).toBe("bad_attendance");
  });
  test("the service key is nowhere in what a browser gets, in the audit trail or in the stored rows", async () => {
    const p = await paper(); Object.assign(p.f.sessions[REF]!, { presentStatus: 401 });
    const texts: string[] = [];
    for (const rid of [await p.find("A-108"), await p.find("A-101")]) texts.push((await p.issue(rid)).text);
    texts.push((await p.w.h.call("GET", "/api/attendance-service", undefined, p.w.jar)).text);
    texts.push(JSON.stringify((await p.w.h.call("GET", `/api/lists/${p.w.sid}/audit`, undefined, p.w.jar)).json));
    for (const t of texts) expect(t).not.toContain(SVC_KEY);
    for (const table of ["audit_entries", "mail_outbox", "sessions"]) expect(JSON.stringify(p.w.h.raw.query(`SELECT * FROM ${table}`).all())).not.toContain(SVC_KEY);
  });
});

// ------------------------------------------------------------------------------------------------------------------ Results
describe("Results on the service: a result is made only from a verified, closed session", () => {
  async function results() {
    const h = await makeHarness({ RESULTS_ENABLED: "1" }); const { jar, sid, slug } = await newList(h);
    for (const [e, u, n, m] of [["asha@sample.example", "A-1", "Asha Sample", "9000000201"], ["bharat@sample.example", "B-2", "Bharat Sample", "9000000202"], ["chitra@sample.example", "C-3", "Chitra Sample", "9000000203"], ["dev@sample.example", "D-4", "Dev Sample", "9000000204"]] as const) await enrolVoter(h, slug, e, { unit: u, name: n, mobile: m });
    await h.call("POST", `/api/lists/${sid}/records/decide`, { items: await waiting(h, sid, jar), decision: "approve" }, jar);
    const fr = await h.call("POST", `/api/lists/${sid}/publish/frozen`, { eventName: "Annual general meeting 2026", eventType: "meeting", closeNow: true, ackWarnings: true, ackPending: true, confirm: "FREEZE" }, jar); expect(fr.status).toBe(201);
    h.clock.now = Date.UTC(2026, 10, 13, 6, 0);
    const f = turnOn(h);
    const closing = (over: Record<string, unknown> = {}) => ({ kind: "meeting", ref: "AGM-2026", title: "Owners assembly", closedAt: "2026-11-12T20:00", mode: "in_person", challengeHours: 2, attendanceId: REF, quorum: { type: "count", value: 3 }, countedBy: ["Asha Counter"], validatedBy: ["Vikram Validator"], observers: ["Omar Observer"], supervisedBy: ["Sunita Supervisor"], motions: [{ text: "Approve the accounts", for: 3, against: 0, abstain: 0 }], ...over });
    const enter = (over: Record<string, unknown> = {}): Promise<R> => h.call("POST", `/api/lists/${sid}/results/closings`, closing(over), jar);
    const count = (t: string) => (h.raw.query(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
    return { h, jar, sid, f, enter, count };
  }
  test("a closed, verified session makes a result with the service's own figures and no title", async () => {
    const x = await results(); x.f.sessions[REF] = closed({ eligible: 5, present: 4 });
    const e = await x.enter(); expect(e.status).toBe(201); const cid = e.json.closing.id;
    const m = await x.h.call("POST", `/api/lists/${x.sid}/results`, { closingId: cid }, x.jar); expect(m.status).toBe(201);
    expect(m.json.content.attendance).toMatchObject({ present: 4, eligible: 5, status: "closed", startsAt: "2026-11-12T10:00", title: "" });
    expect(m.json.content.quorum).toMatchObject({ met: true, present: 4 });
    for (const c of x.f.calls) expect([c.method, c.auth, c.att, c.body]).toEqual(["GET", null, null, null]);
  });
  const bad: Array<[string, Partial<Spec>, number, string]> = [
    ["a session still open", { status: "open" }, 409, "still open"], ["a tampered file", { tamper: true }, 503, "did not pass the check"], ["a file signed by another key", { signWith: "other" }, 503, "did not pass the check"],
    ["a file of another session", { asSession: OTHER_SID }, 503, "different list or session"], ["an unreachable service", { throws: true }, 503, "could not be reached"], ["a 429", { status_code: 429 }, 503, "busy"],
  ];
  for (const [name, spec, status, words] of bad) test(`no result from ${name}`, async () => {
    const x = await results(); x.f.sessions[REF] = closed(spec);
    const e = await x.enter(); expect([e.status]).toEqual([status]); expect(e.json.error).toContain(words); expect(x.count("res_closings")).toBe(0); expect(x.count("res_results")).toBe(0);
  });
  test("an old file of a closed session is still fine (a closed session is final)", async () => {
    const x = await results(); x.f.sessions[REF] = closed({ ageMs: 5 * 24 * 3_600_000 }); expect((await x.enter()).status).toBe(201);
  });
  test("a session the service does not know is 'not found'; half set tells the Organizer", async () => {
    const x = await results(); const e = await x.enter({ attendanceId: `${OTHER_LINK}-${OTHER_SID}` }); expect([e.status, e.json.code]).toEqual([404, "no_such_attendance"]);
    x.f.sessions[REF] = closed(); delete x.h.env.ATTENDANCE_URL; const e2 = await x.enter(); expect([e2.status, e2.json.code]).toEqual([503, "attendance_config"]); expect(e2.json.error).toContain("ATTENDANCE_URL is not set");
  });
});

// ------------------------------------------------------------------------------------------------------------------ what the code is allowed to do
describe("the code that reads the service", () => {
  const src = (f: string) => readFileSync(`src/${f}`, "utf8");
  test("only src/attendance-service.ts calls fetch for the service, and the address comes only from the setting", () => {
    for (const f of ["meeting-core.ts", "meetings.ts", "results.ts", "elections-links.ts", "elections.ts", "elections-vote.ts", "handler.ts"]) expect([f, /\bfetch\(/.test(src(f).replace(/\/\/.*$/gm, ""))]).toEqual([f, false]); // the readers never open a connection themselves
    const s = src("attendance-service.ts"); expect(s.match(/doFetch\(cfg\.base \+ path/g)?.length).toBe(1); expect(s).toContain('redirect: "manual"');
    expect(s).not.toMatch(/console\.(log|error|warn)/); expect(s.match(/serviceKey/g)!.length).toBeLessThan(8);
  });
  test("a wrong key, address or answer never makes a person present (the readers return a no or throw)", async () => {
    const { presentInSession } = await import("../src/elections-links");
    const h = await makeHarness(); const f = turnOn(h); f.sessions[REF] = open({ who: { "a@sample.example": true } });
    expect(await presentInSession(h.env, "s", REF, "a-1", "a@sample.example", "A-1")).toBe(true);
    h.env.ATTENDANCE_SERVICE_KEY = "z".repeat(40); await expect(presentInSession(h.env, "s", REF, "a-1", "a@sample.example", "A-1")).rejects.toMatchObject({ status: 503 });
    h.env.ATTENDANCE_URL = "http://attendance.sample.example"; await expect(presentInSession(h.env, "s", REF, "a-1", "a@sample.example", "A-1")).rejects.toMatchObject({ status: 503 });
  });
});
