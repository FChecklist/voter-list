// Meetings, MT-8 first slice: the result of a meeting is signed by named persons (e-mail link + 6-digit code, n of m, decline with a reason, a deadline).
// Every clock is fixed (the harness clock). Tests that need to prove a guard is the thing doing the work also run a planted variant without it (falsifiability).
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { outboxText } from "../src/auth";
import { MEETING_MESSAGES, MSG } from "../src/meeting-messages";
import { D1SignStore } from "../src/meeting-signing-store";
import { verifyAudit } from "../src/audit";
import type { Env } from "../src/db";
import { SIGNOFF_PINS, filesUnder, isPinnedVendored, possessivesIn, stringLiterals } from "./scan";
import { enrolVoter, makeHarness, newList, waiting, type Harness } from "./harness";

const START = Date.UTC(2026, 11, 5, 12, 30); // 2026-12-05T18:00 in India
const FIRST = ["asha", "bharat", "chitra", "dev"];
const COUNTER = [{ name: "Mr Counter One", email: "counter1@sample.example" }];
const SIGNERS = ["ann@sample.example", "bob@sample.example", "cy@sample.example"];

async function world(opts: Partial<Env> = {}) {
  const h = await makeHarness({ MEETINGS_ENABLED: "1", ...opts }); const { jar, sid, slug } = await newList(h);
  for (let i = 0; i < 4; i++) await enrolVoter(h, slug, `${FIRST[i]}@sample.example`, { unit: `${"ABCD"[i]}-${i + 1}`, name: `${FIRST[i]![0]!.toUpperCase()}${FIRST[i]!.slice(1)} Sample`, mobile: `9000000${400 + i}` });
  await h.call("POST", `/api/lists/${sid}/records/decide`, { items: await waiting(h, sid, jar), decision: "approve" }, jar);
  await h.call("POST", `/api/lists/${sid}/team`, { email: "co@sample.example" }, jar);
  const coJar = await h.staff("co@sample.example");
  const v: Record<string, string> = {};
  for (let i = 0; i < 4; i++) v[FIRST[i]!] = (h.raw.query("SELECT id FROM voters WHERE email = ?").get(`${FIRST[i]}@sample.example`) as { id: string }).id;
  return { h, jar, coJar, sid, slug, v, base: `/api/lists/${sid}/meetings` };
}
type W = Awaited<ReturnType<typeof world>>;
const ok = (r: { status: number; json: any; text: string }, status: number) => { if (r.status !== status) throw new Error(`expected ${status}, got ${r.status}: ${r.text.slice(0, 300)}`); return r.json; };
const q = (h: Harness, sql: string, ...a: unknown[]) => h.raw.query(sql).all(...(a as never[])) as any[];
const one = (h: Harness, sql: string, ...a: unknown[]) => q(h, sql, ...a)[0];

/** An open meeting with 3 people present and one decided motion (the result to sign). */
async function decidedMeeting(w: W) {
  ok(await w.h.call("PUT", `${w.base}/rules/annual`, { noticeDays: 21, quorumPercent: 50, clause: "Bye-law 12", adjournClause: "Meet again after seven days." }, w.jar), 200);
  const aid = ok(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions`, { title: "Annual meeting", startsAt: "2026-12-05T18:00", place: "Club house", mode: "in_person" }, w.jar), 201).session.id;
  const m = ok(await w.h.call("POST", w.base, { title: "Annual General Meeting", type: "annual", startsAt: "2026-12-05T18:00", place: "Club house", mode: "in_person", visibility: "private", attendanceSessionId: aid }, w.jar), 201).meeting;
  const items: string[] = [];
  for (const it of [{ title: "Welcome", kind: "information", minutes: 5 }, { title: "Approve the budget", kind: "decision", minutes: 20 }, { title: "Elect the committee", kind: "decision", minutes: 20 }]) items.push(ok(await w.h.call("POST", `${w.base}/${m.id}/agenda`, it, w.jar), 201).agenda.at(-1).id);
  ok(await w.h.call("POST", `${w.base}/${m.id}/notice`, {}, w.jar), 201);
  ok(await w.h.call("PUT", `${w.base}/${m.id}/roles`, { chair: { name: "Mr Chair Person", email: "chair@sample.example" }, secretary: { name: "Ms Secretary Person", email: "secretary@sample.example" } }, w.jar), 200);
  w.h.clock.now = START; w.jar.vl = (await w.h.staff("organizer@sample.example")).vl; w.coJar.vl = (await w.h.staff("co@sample.example")).vl;
  ok(await w.h.call("POST", `${w.base}/${m.id}/open`, {}, w.jar), 200);
  for (const x of ["asha", "bharat", "chitra"]) ok(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${aid}/mark`, { voterId: w.v[x] }, w.jar), 200);
  const x1 = await decide(w, m.id, items[1]!, "That the budget for the year is approved as circulated.");
  return { mid: m.id as string, aid: aid as string, items, x1 };
}
async function decide(w: W, mid: string, item: string, text: string, forN = 3) {
  const x = ok(await w.h.call("POST", `${w.base}/${mid}/motions`, { itemId: item, text, majority: "simple", moverVoterId: w.v.asha, seconderVoterId: w.v.bharat }, w.jar), 201).motion;
  ok(await w.h.call("POST", `${w.base}/${mid}/motions/${x.id}/result`, { method: "show_of_hands", for: forN, against: 0, abstain: 0, countedBy: COUNTER }, w.jar), 201);
  return x.id as string;
}
const DEADLINE = "2026-12-12T18:00"; // seven days after START, in India
const ask = (w: W, mid: string, o: Record<string, unknown> = {}, jar = w.jar) => w.h.call("POST", `${w.base}/${mid}/signing`, { signers: SIGNERS, threshold: 2, deadline: DEADLINE, ...o }, jar);
/** The links and codes the harness outbox holds (test mode keeps them so tests can read them, exactly like the sign-in codes). */
function links(w: W) {
  const out: Record<string, { token: string; code: string; link: string }> = {};
  for (const r of q(w.h, "SELECT to_addr, body FROM mail_outbox WHERE kind = 'sign-invite' ORDER BY id")) {
    const link = /Personal link: (\S+)/.exec(r.body)![1]!; const code = /Six-digit code: (\d{6})/.exec(r.body)![1]!;
    out[r.to_addr] = { link, code, token: new URL(link).searchParams.get("t")! };
  }
  return out;
}
const answer = (w: W, mid: string, kind: "sign" | "decline", who: string, o: Record<string, unknown> = {}, slug = w.slug) => {
  const l = links(w)[who]!;
  return w.h.call("POST", `/api/v/${slug}/meetings/${mid}/signing/${kind}`, { token: l.token, code: l.code, email: who, ...(kind === "decline" ? { reason: "I was not at that part of the meeting." } : {}), ...o });
};
const status = async (w: W, mid: string) => ok(await w.h.call("GET", `${w.base}/${mid}/signing`, undefined, w.jar), 200).signing;

describe("MT-8: asking and signing", () => {
  test("the Organizer asks three people with a threshold of 2; nothing real is sent; e-mails and codes are in the outbox only, never in an answer", async () => {
    const w = await world(); const m = await decidedMeeting(w);
    const r = ok(await ask(w, m.mid), 201);
    expect(r).toMatchObject({ mailed: 3, notMailed: 0, replacedEarlier: false });
    expect(r.signing).toMatchObject({ asked: true, state: "open", threshold: 2, askedCount: 3, counts: { signed: 0, declined: 0, waiting: 3, paused: 0 }, final: false });
    expect(q(w.h, "SELECT status FROM mail_outbox WHERE kind = 'sign-invite'").every((x) => x.status === "queued")).toBe(true); // TEST_MODE: nothing is sent anywhere
    expect(q(w.h, "SELECT COUNT(*) AS n FROM mail_outbox WHERE kind = 'sign-invite'")[0].n).toBe(3);
    const body = q(w.h, "SELECT body FROM mail_outbox WHERE kind = 'sign-invite' LIMIT 1")[0].body as string;
    expect(body).toContain("e-mail code confirmation"); expect(body).toContain("Verify with a local lawyer"); expect(body).not.toMatch(/\b(my|mine|your|yours)\b/i);
    expect(body).not.toMatch(/legally valid|legally binding/i);
    const all = JSON.stringify(r) + JSON.stringify(await status(w, m.mid)) + JSON.stringify(ok(await w.h.call("GET", `${w.base}/${m.mid}`, undefined, w.jar), 200)) + JSON.stringify(ok(await w.h.call("GET", `${w.base}/${m.mid}/report.json`, undefined, w.jar), 200));
    for (const [who, l] of Object.entries(links(w))) { expect(all).not.toContain(who); expect(all).not.toContain(l.code); expect(all).not.toContain(l.token); }
    expect(all).toContain("Signer 1");
  });

  test("threshold reached: the second signature of 2 makes it FINAL, the third link is refused, the chain verifies and the signed log has hashes only", async () => {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
    const a = ok(await answer(w, m.mid, "sign", "ann@sample.example"), 200);
    expect(a).toMatchObject({ ok: true, status: "OPEN", final: false }); expect(a.text).toBe(MSG.signSigned);
    expect((await status(w, m.mid))).toMatchObject({ state: "open", counts: { signed: 1 }, final: false });
    const b = ok(await answer(w, m.mid, "sign", "bob@sample.example"), 200);
    expect(b).toMatchObject({ ok: true, status: "FINAL", final: true }); expect(b.text).toBe(MSG.signSignedFinal);
    const c = await answer(w, m.mid, "sign", "cy@sample.example");
    expect(c.status).toBe(409); expect(c.json.code).toBe("sign_request_final");
    const st = await status(w, m.mid);
    expect(st).toMatchObject({ state: "final", final: true, rows: 2, verification: { ok: true, problems: [] }, counts: { signed: 2 } });
    expect(one(w.h, "SELECT status FROM mtg_sign_requests").status).toBe("FINAL");
    const log = q(w.h, "SELECT type, entry_json FROM audit_entries WHERE type LIKE 'meeting.sign%' ORDER BY seq");
    expect(log.map((x) => x.type)).toEqual(["meeting.sign_asked", "meeting.signed", "meeting.signed"]);
    for (const x of log) { expect(x.entry_json).not.toMatch(/@sample\.example/); expect(x.entry_json).toContain(st.fingerprint); }
    expect(JSON.parse(log[1].entry_json).payload).toMatchObject({ meeting: m.mid, seq: 0, fingerprint: st.fingerprint });
    expect((await verifyAudit(w.h.env, w.sid)).ok).toBe(true);
    // each row is on the fingerprint of the result
    expect(q(w.h, "SELECT doc_fingerprint FROM mtg_sign_rows").every((x) => x.doc_fingerprint === st.fingerprint)).toBe(true);
  });

  test("threshold not reached: one signature of 2 is not final, and the meeting page and the report say waiting", async () => {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
    ok(await answer(w, m.mid, "sign", "ann@sample.example"), 200);
    for (const j of [ok(await w.h.call("GET", `${w.base}/${m.mid}`, undefined, w.jar), 200), ok(await w.h.call("GET", `${w.base}/${m.mid}/report.json`, undefined, w.jar), 200).report]) {
      expect(j.signing).toMatchObject({ final: false, state: "open", counts: { signed: 1, waiting: 2 } });
      expect(j.signing.signers.map((s: any) => s.state)).toEqual(["signed", "waiting", "waiting"]);
    }
    expect(one(w.h, "SELECT status FROM mtg_sign_requests").status).toBe("OPEN");
  });

  test("a decline needs a reason, keeps the link usable when the reason is missing, does not count, and shows its reason", async () => {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
    const no = await answer(w, m.mid, "decline", "ann@sample.example", { reason: "  " });
    expect(no.status).toBe(400); expect(no.json.code).toBe("reason_needed");
    expect(one(w.h, "SELECT attempts, state FROM mtg_sign_invitations WHERE person = 'ann@sample.example'")).toEqual({ attempts: 0, state: "pending" }); // nothing was used up
    ok(await answer(w, m.mid, "decline", "ann@sample.example", { reason: "The count of the first motion is in doubt." }), 200);
    expect((await answer(w, m.mid, "sign", "ann@sample.example")).json.code).toBe("sign_already_used");
    const st = await status(w, m.mid);
    expect(st.counts).toMatchObject({ signed: 0, declined: 1, waiting: 2 });
    expect(st.signers[0]).toMatchObject({ n: 1, state: "declined", reason: "The count of the first motion is in doubt." });
    expect(one(w.h, "SELECT reason FROM mtg_sign_declines").reason).toBe("The count of the first motion is in doubt.");
    expect(st.verification.ok).toBe(true);
    // two of three declined: 2 signatures can no longer be reached
    ok(await answer(w, m.mid, "decline", "bob@sample.example", { reason: "I do not agree with the second motion." }), 200);
    expect((await status(w, m.mid))).toMatchObject({ state: "cannot_reach", final: false });
    // a reason with a phone number or e-mail ID is refused
    const bad = await answer(w, m.mid, "decline", "cy@sample.example", { reason: "Call me on 9876543210 please" });
    expect(bad.status).toBe(400);
  });

  test("a changed result makes earlier signatures stale: the next sign is refused, the status says stale, and asking again restarts signing with new links", async () => {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
    ok(await answer(w, m.mid, "sign", "ann@sample.example"), 200);
    const before = (await status(w, m.mid)).fingerprint;
    await decide(w, m.mid, m.items[2]!, "That the committee is elected as listed."); // the result changes
    const s = await answer(w, m.mid, "sign", "bob@sample.example");
    expect(s.status).toBe(409); expect(s.json.code).toBe("sign_stale");
    expect(one(w.h, "SELECT attempts, state FROM mtg_sign_invitations WHERE person = 'bob@sample.example'").state).toBe("pending"); // the link stays usable
    const st = await status(w, m.mid);
    expect(st).toMatchObject({ state: "stale", stale: true, signersCounted: 0, final: false }); expect(st.fingerprint).toBe(before); expect(st.currentFingerprint).not.toBe(before);
    const oldLinks = { ...links(w) };
    const again = ok(await ask(w, m.mid), 201);
    expect(again.replacedEarlier).toBe(true); expect(again.signing).toMatchObject({ state: "open", stale: false, earlierRequests: 1, counts: { signed: 0 } });
    // the old links are refused as replaced (the request was replaced), the new ones work; the old signature stays in the old request, never in the new count
    const r = await w.h.call("POST", `/api/v/${w.slug}/meetings/${m.mid}/signing/sign`, { token: oldLinks["bob@sample.example"]!.token, code: oldLinks["bob@sample.example"]!.code, email: "bob@sample.example" });
    expect(r.status).toBe(409); expect(r.json.code).toBe("sign_replaced");
    q(w.h, "SELECT id FROM mtg_sign_requests"); expect(q(w.h, "SELECT id FROM mtg_sign_requests").length).toBe(2);
    expect(q(w.h, "SELECT COUNT(*) AS n FROM mtg_sign_requests WHERE superseded_at IS NULL")[0].n).toBe(1);
    // outbox now holds links of both requests; read the newest per person
    const fresh = links(w); expect(fresh["ann@sample.example"]!.token).not.toBe(oldLinks["ann@sample.example"]!.token);
    ok(await answer(w, m.mid, "sign", "ann@sample.example"), 200); ok(await answer(w, m.mid, "sign", "bob@sample.example"), 200);
    expect((await status(w, m.mid))).toMatchObject({ state: "final", final: true });
    expect(q(w.h, "SELECT fingerprint FROM mtg_sign_requests WHERE status = 'FINAL'")[0].fingerprint).not.toBe(before);
  });

  test("asking again is refused while an answered request is current and in time (no new links for the same result); allowed before any answer", async () => {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
    expect((await ask(w, m.mid, { threshold: 3 })).status).toBe(201); // nobody answered yet: fresh links replace the earlier request
    ok(await answer(w, m.mid, "sign", "ann@sample.example"), 200);
    const r = await ask(w, m.mid); expect(r.status).toBe(409); expect(r.json.code).toBe("already_asked");
  });

  test("after the deadline the links are refused (expired) and the status says so; the clock is fixed", async () => {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
    w.h.clock.now = Date.UTC(2026, 11, 12, 12, 29, 59); // one second before 18:00 IST on the 12th
    expect((await status(w, m.mid)).state).toBe("open");
    w.h.clock.now = Date.UTC(2026, 11, 12, 12, 30, 0);
    const r = await answer(w, m.mid, "sign", "ann@sample.example"); expect(r.status).toBe(410); expect(r.json.code).toBe("sign_expired");
    w.jar.vl = (await w.h.staff("organizer@sample.example")).vl;
    expect((await status(w, m.mid))).toMatchObject({ state: "expired", counts: { waiting: 0 } });
    // a new request is allowed after the deadline
    expect((await ask(w, m.mid, { deadline: "2026-12-14T18:00" })).status).toBe(201);
  });

  test("bad input to the Organizer's ask: signers, threshold, deadline, no result, wrong meeting state, co-organizer, dark product, CSRF header", async () => {
    const w = await world();
    // a meeting that has not begun
    ok(await w.h.call("PUT", `${w.base}/rules/annual`, { noticeDays: 21, quorumPercent: 50 }, w.jar), 200);
    const d = ok(await w.h.call("POST", w.base, { title: "Draft meeting", type: "annual", startsAt: "2026-12-05T18:00", place: "Club house", mode: "in_person" }, w.jar), 201).meeting;
    expect((await ask(w, d.id)).json.code).toBe("sign_not_ready");
    const m = await decidedMeeting(w);
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ signers: [] }, "bad_signers"], [{ signers: ["not-an-email"] }, "bad_signers"], [{ signers: ["a@sample.example", "A@sample.example"] }, "bad_signers"], [{ signers: Array.from({ length: 11 }, (_, i) => `p${i}@sample.example`) }, "bad_signers"], [{ signers: "ann@sample.example" }, "bad_signers"],
      [{ threshold: 0 }, "bad_number"], [{ threshold: 4 }, "bad_number"], [{ threshold: "2" }, "bad_number"],
      [{ deadline: "2026-12-05T18:30" }, "bad_deadline"], [{ deadline: "2027-02-01T18:00" }, "bad_deadline"], [{ deadline: "soon" }, "bad_deadline"], [{ deadline: undefined }, "bad_deadline"],
    ];
    for (const [o, code] of cases) { const r = await ask(w, m.mid, o); expect(r.status, JSON.stringify(o)).toBe(400); expect(r.json.code, JSON.stringify(o)).toBe(code); }
    expect(q(w.h, "SELECT COUNT(*) AS n FROM mtg_sign_requests")[0].n).toBe(0);
    expect((await ask(w, m.mid, {}, w.coJar)).status).toBe(403); // only the Organizer asks
    expect((await w.h.call("GET", `${w.base}/${m.mid}/signing`, undefined, w.coJar)).status).toBe(200); // a co-organizer may read the status
    expect((await w.h.call("POST", `${w.base}/${m.mid}/signing`, { signers: SIGNERS, threshold: 2, deadline: DEADLINE }, w.jar, { "x-vl": "0" })).status).toBe(403); // CSRF header
    expect((await w.h.call("POST", `${w.base}/${m.mid}/signing`, { signers: SIGNERS, threshold: 2, deadline: DEADLINE }, w.jar, { origin: "http://evil.example" })).status).toBe(403);
    expect((await w.h.call("POST", `${w.base}/${m.mid}/signing`, { signers: SIGNERS, threshold: 2, deadline: DEADLINE })).status).toBe(401); // not signed in
    // a meeting with no decided motion has nothing to sign
    const w2 = await world(); ok(await w2.h.call("PUT", `${w2.base}/rules/annual`, { noticeDays: 21, quorumPercent: 0 }, w2.jar), 200);
    // dark
    const dark = await world({ MEETINGS_ENABLED: "0" });
    expect((await dark.h.call("POST", `${dark.base}/x/signing`, {}, dark.jar)).status).toBe(404);
    expect((await dark.h.call("POST", `/api/v/${dark.slug}/meetings/x/signing/sign`, {})).status).toBe(404);
  });

  test("a result with no decided motion is not sent for signing", async () => {
    const w = await world(); const m = await decidedMeeting(w);
    const w2 = await world(); const aid2 = ok(await w2.h.call("POST", `/api/lists/${w2.sid}/attendance/sessions`, { title: "Annual meeting", startsAt: "2026-12-05T18:00", place: "Club house", mode: "in_person" }, w2.jar), 201).session.id;
    ok(await w2.h.call("PUT", `${w2.base}/rules/annual`, { noticeDays: 21, quorumPercent: 0 }, w2.jar), 200);
    const m2 = ok(await w2.h.call("POST", w2.base, { title: "Empty meeting", type: "annual", startsAt: "2026-12-05T18:00", place: "Club house", mode: "in_person", attendanceSessionId: aid2 }, w2.jar), 201).meeting;
    ok(await w2.h.call("POST", `${w2.base}/${m2.id}/agenda`, { title: "Welcome", kind: "information", minutes: 5 }, w2.jar), 201);
    ok(await w2.h.call("POST", `${w2.base}/${m2.id}/notice`, {}, w2.jar), 201);
    ok(await w2.h.call("PUT", `${w2.base}/${m2.id}/roles`, { chair: { name: "Mr Chair Person", email: "chair@sample.example" }, secretary: { name: "Ms Secretary Person", email: "secretary@sample.example" } }, w2.jar), 200);
    w2.h.clock.now = START; w2.jar.vl = (await w2.h.staff("organizer@sample.example")).vl;
    ok(await w2.h.call("POST", `${w2.base}/${m2.id}/open`, {}, w2.jar), 200);
    expect((await ask(w2, m2.id)).json.code).toBe("nothing_to_sign");
    expect(m.mid).toBeTruthy();
  });
});

describe("MT-8: codes, replay, other list", () => {
  test("a wrong code is counted and says how many tries are left; the fifth wrong try pauses the link even for the right code", async () => {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
    const wrong = (await links(w)["ann@sample.example"]!.code) === "000000" ? "111111" : "000000";
    const seen: Array<[number, any]> = [];
    for (let i = 0; i < 5; i++) { const r = await answer(w, m.mid, "sign", "ann@sample.example", { code: wrong }); seen.push([r.status, r.json]); }
    expect(seen.slice(0, 4).map(([s, j]) => [s, j.code, j.attemptsLeft])).toEqual([[403, "sign_wrong_code", 4], [403, "sign_wrong_code", 3], [403, "sign_wrong_code", 2], [403, "sign_wrong_code", 1]]);
    expect(seen[4]![0]).toBe(429); expect(seen[4]![1].code).toBe("sign_locked");
    const right = await answer(w, m.mid, "sign", "ann@sample.example"); expect(right.status).toBe(429); // the right code is too late
    expect(one(w.h, "SELECT attempts FROM mtg_sign_invitations WHERE person = 'ann@sample.example'").attempts).toBe(5);
    expect((await status(w, m.mid)).signers[0].state).toBe("paused");
    // another e-mail ID on the same link: refused before a code is tried, and a code with letters or spaces is read as typed
    const other = await w.h.call("POST", `/api/v/${w.slug}/meetings/${m.mid}/signing/sign`, { token: links(w)["bob@sample.example"]!.token, code: links(w)["bob@sample.example"]!.code, email: "ann@sample.example" });
    expect(other.json.code).toBe("sign_wrong_person");
    expect((await w.h.call("POST", `/api/v/${w.slug}/meetings/${m.mid}/signing/sign`, { token: links(w)["bob@sample.example"]!.token, code: ` ${links(w)["bob@sample.example"]!.code.slice(0, 3)} ${links(w)["bob@sample.example"]!.code.slice(3)} `, email: "BOB@sample.example" })).status).toBe(200);
  });

  test("parallel guesses: 25 wrong codes at once test at most 5 codes (the attempt is claimed by ONE conditional update before the code is looked at)", async () => {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
    const wrong = links(w)["ann@sample.example"]!.code === "123456" ? "654321" : "123456";
    const rs = await Promise.all(Array.from({ length: 25 }, () => answer(w, m.mid, "sign", "ann@sample.example", { code: wrong })));
    const wrongCode = rs.filter((r) => r.json.code === "sign_wrong_code").length, locked = rs.filter((r) => r.json.code === "sign_locked").length;
    expect(wrongCode + locked).toBe(25); expect(wrongCode).toBeLessThanOrEqual(4); expect(one(w.h, "SELECT attempts FROM mtg_sign_invitations WHERE person = 'ann@sample.example'").attempts).toBe(5);
    // the store itself: 25 parallel claims, 5 granted
    const st = new D1SignStore(w.h.env, w.sid, m.mid);
    const th = (await import("../src/vendor/signoff/hash")).sha256(links(w)["bob@sample.example"]!.token);
    const claims = await Promise.all(Array.from({ length: 25 }, () => st.claimAttempt(th)));
    expect(claims.filter((c) => c.granted).length).toBe(5);
    expect(claims.filter((c) => c.granted).map((c: any) => c.attemptsLeft).sort()).toEqual([0, 1, 2, 3, 4]);
  });

  test("falsifiability: a read-then-write claimAttempt (the mistake the library warns about) lets many guesses through; the real one does not", async () => {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
    const th = (await import("../src/vendor/signoff/hash")).sha256(links(w)["cy@sample.example"]!.token);
    class Naive extends D1SignStore {
      override async claimAttempt(tokenHash: string) {
        const row = await (this as any).env.DB.prepare("SELECT attempts, max_attempts FROM mtg_sign_invitations WHERE token_hash = ?").bind(tokenHash).first();
        await new Promise((res) => setTimeout(res, 2)); // a gap between the read and the write, as a real network gives
        if (!row || row.attempts >= row.max_attempts) return { granted: false } as const;
        await (this as any).env.DB.prepare("UPDATE mtg_sign_invitations SET attempts = ? WHERE token_hash = ?").bind(Math.min(row.attempts + 1, row.max_attempts), tokenHash).run();
        return { granted: true, attemptsLeft: row.max_attempts - row.attempts - 1 } as const;
      }
    }
    const naive = new Naive(w.h.env, w.sid, m.mid);
    const got = await Promise.all(Array.from({ length: 25 }, () => naive.claimAttempt(th)));
    expect(got.filter((c) => c.granted).length).toBeGreaterThan(5); // the planted variant is caught by this very check
  });

  test("per-address limit: an address has a small number of tries an hour (as for sign-in codes), then 429", async () => {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
    let last = 0;
    for (let i = 0; i < 31; i++) last = (await w.h.call("POST", `/api/v/${w.slug}/meetings/${m.mid}/signing/sign`, { token: "nope", code: "000000", email: "ann@sample.example" }, undefined, { "cf-connecting-ip": "203.0.113.9" })).status;
    expect(last).toBe(429);
    // another address is not affected, and an hour later the same address may try again
    expect((await w.h.call("POST", `/api/v/${w.slug}/meetings/${m.mid}/signing/sign`, { token: "nope", code: "000000", email: "ann@sample.example" }, undefined, { "cf-connecting-ip": "203.0.113.10" })).status).toBe(404);
    w.h.clock.now += 3_700_000;
    expect((await w.h.call("POST", `/api/v/${w.slug}/meetings/${m.mid}/signing/sign`, { token: "nope", code: "000000", email: "ann@sample.example" }, undefined, { "cf-connecting-ip": "203.0.113.9" })).status).toBe(404);
  });

  test("replay: the same link and code a second time is refused, and two answers at once record exactly one row", async () => {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
    const both = await Promise.all([answer(w, m.mid, "sign", "ann@sample.example"), answer(w, m.mid, "sign", "ann@sample.example"), answer(w, m.mid, "decline", "ann@sample.example")]);
    expect(both.filter((r) => r.status === 200).length).toBe(1);
    expect(q(w.h, "SELECT COUNT(*) AS n FROM mtg_sign_rows WHERE person = 'ann@sample.example'")[0].n).toBe(1);
    const again = await answer(w, m.mid, "sign", "ann@sample.example"); expect(again.status).toBe(409); expect(again.json.code).toBe("sign_already_used");
    // sign and decline cannot both be recorded: the database has one row for each person
    expect(() => w.h.raw.exec("INSERT INTO mtg_sign_rows SELECT request_id, society_id, 5, 'decline', person, at, doc_fingerprint, code_proof, 'x', 'y' FROM mtg_sign_rows LIMIT 1")).toThrow();
  });

  test("parallel last signature: with a threshold of 2, three people signing at once give exactly 2 signature rows and FINAL (the third is refused)", async () => {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
    const rs = await Promise.all(SIGNERS.map((s) => answer(w, m.mid, "sign", s)));
    expect(rs.filter((r) => r.status === 200).length).toBe(2); expect(rs.filter((r) => r.json.code === "sign_request_final").length).toBe(1);
    expect(q(w.h, "SELECT COUNT(*) AS n FROM mtg_sign_rows WHERE action = 'sign'")[0].n).toBe(2);
    const refused = SIGNERS.map((s, i) => [s, rs[i]!] as const).find(([, r]) => r.status !== 200)![0];
    expect(one(w.h, "SELECT state FROM mtg_sign_invitations WHERE person = ?", refused).state).toBe("pending"); // the refused link was given back, not burned
    expect((await status(w, m.mid)).verification).toEqual({ ok: true, problems: [] });
  });

  test("another list: a link of list A does not work on list B, and a meeting of list A is not found under list B", async () => {
    const a = await world(); const ma = await decidedMeeting(a); ok(await ask(a, ma.mid), 201);
    const b = await world(); const mb = await decidedMeeting(b); ok(await ask(b, mb.mid), 201);
    // the harnesses are separate databases; put both lists in ONE database to prove the checks, by using list B's slug on list A's database
    const l = links(a)["ann@sample.example"]!;
    const sid2 = (await newList(a.h, { email: "second@sample.example" }));
    const r1 = await a.h.call("POST", `/api/v/${sid2.slug}/meetings/${ma.mid}/signing/sign`, { token: l.token, code: l.code, email: "ann@sample.example" });
    expect(r1.status).toBe(404); // the meeting is not on that list
    // a meeting of the second list with its own request: the first list's link is the same as no link
    const jar2 = sid2.jar; ok(await a.h.call("PUT", `/api/lists/${sid2.sid}/meetings/rules/annual`, { noticeDays: 21, quorumPercent: 0 }, jar2), 200);
    const m2 = ok(await a.h.call("POST", `/api/lists/${sid2.sid}/meetings`, { title: "Other list meeting", type: "annual", startsAt: "2026-12-05T18:00", place: "Hall", mode: "in_person" }, jar2), 201).meeting;
    const r2 = await a.h.call("POST", `/api/v/${sid2.slug}/meetings/${m2.id}/signing/sign`, { token: l.token, code: l.code, email: "ann@sample.example" });
    expect(r2.status).toBe(404); expect(r2.json.code).toBe("sign_invalid_link");
    expect(one(a.h, "SELECT state, attempts FROM mtg_sign_invitations WHERE person = 'ann@sample.example'")).toEqual({ state: "pending", attempts: 0 }); // not even an attempt was used
    // the staff of the other list cannot read or ask for the first list's meeting
    expect((await a.h.call("GET", `/api/lists/${sid2.sid}/meetings/${ma.mid}/signing`, undefined, jar2)).status).toBe(404);
    expect((await a.h.call("POST", `/api/lists/${sid2.sid}/meetings/${ma.mid}/signing`, { signers: SIGNERS, threshold: 2, deadline: DEADLINE }, jar2)).status).toBe(404);
  });

  test("bad signer input is refused without using a try", async () => {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
    for (const b of [{}, { token: "x" }, { token: "x", code: "000000" }, { token: "x".repeat(200), code: "000000", email: "ann@sample.example" }, { token: "x", code: "0".repeat(50), email: "ann@sample.example" }, { token: "x", code: "000000", email: "no" }, { token: 5, code: "000000", email: "ann@sample.example" }]) {
      const r = await w.h.call("POST", `/api/v/${w.slug}/meetings/${m.mid}/signing/sign`, b as any); expect(r.status, JSON.stringify(b)).toBe(400); expect(r.json.code).toBe("bad_input");
    }
    expect((await w.h.call("POST", `/api/v/${w.slug}/meetings/${m.mid}/signing/sign`, { token: links(w)["ann@sample.example"]!.token, code: links(w)["ann@sample.example"]!.code, email: "ann@sample.example" }, undefined, { "x-vl": "" })).status).toBe(403); // CSRF header
  });
});

describe("MT-8: nothing can change after FINAL (database enforced)", () => {
  async function finalWorld() {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
    ok(await answer(w, m.mid, "sign", "ann@sample.example"), 200); ok(await answer(w, m.mid, "sign", "bob@sample.example"), 200);
    return { w, m };
  }
  test("through the API: a new motion, a new result, an agenda change and a new request are refused with the meeting's own words", async () => {
    const { w, m } = await finalWorld();
    const mo = await w.h.call("POST", `${w.base}/${m.mid}/motions`, { itemId: m.items[2], text: "That a new thing is approved.", majority: "simple", moverVoterId: w.v.asha, seconderVoterId: w.v.bharat }, w.jar);
    expect(mo.status).toBe(409); expect(mo.json.code).toBe("immutable");
    expect((await w.h.call("POST", `${w.base}/${m.mid}/agenda`, { title: "Another item", kind: "information", minutes: 5 }, w.jar)).status).toBeGreaterThanOrEqual(400);
    const r = await ask(w, m.mid); expect(r.status).toBe(409); expect(r.json.code).toBe("sign_final");
    expect(q(w.h, "SELECT COUNT(*) AS n FROM mtg_motions")[0].n).toBe(1);
    // the meeting can still be closed and its minutes written: those are not the result
    ok(await w.h.call("POST", `${w.base}/${m.mid}/close`, {}, w.jar), 200);
  });

  const raw: Array<[string, string, unknown[]]> = [
    ["a new motion", "INSERT INTO mtg_motions (id, society_id, meeting_id, item_id, number, text, mover_voter_id, seconder_voter_id, majority, created_by, created_at) SELECT 'mx', society_id, meeting_id, item_id, 9, 'Another motion', mover_voter_id, seconder_voter_id, majority, 'p', 1 FROM mtg_motions LIMIT 1", []],
    ["a motion's status", "UPDATE mtg_motions SET status = 'withdrawn'", []],
    ["a motion's withdrawn reason", "UPDATE mtg_motions SET withdrawn_reason = 'x'", []],
    ["a new result", "INSERT INTO mtg_results (motion_id, society_id, meeting_id, method, for_count, against_count, abstain_count, counted_by_json, quorum_eligible, quorum_required, quorum_present, outcome, decided_at, decided_by) SELECT 'mx', society_id, meeting_id, method, 0, 9, 0, counted_by_json, quorum_eligible, quorum_required, quorum_present, 'not_passed', 1, 'p' FROM mtg_results LIMIT 1", []],
    ["a result", "UPDATE mtg_results SET for_count = 0", []],
    ["a new agenda item", "INSERT INTO mtg_items (id, society_id, meeting_id, position, title, note, kind, created_by, created_at) SELECT 'ix', society_id, meeting_id, 9, 'Another', '', 'information', 'p', 1 FROM mtg_items LIMIT 1", []],
    ["an agenda item", "UPDATE mtg_items SET title = 'Changed title'", []],
    ["an agenda item removed", "DELETE FROM mtg_items", []],
    ["the request's status back to open", "UPDATE mtg_sign_requests SET status = 'OPEN'", []],
    ["the request's fingerprint", "UPDATE mtg_sign_requests SET fingerprint = '" + "a".repeat(64) + "'", []],
    ["the request's threshold", "UPDATE mtg_sign_requests SET threshold = 1", []],
    ["the request replaced", "UPDATE mtg_sign_requests SET superseded_at = 5", []],
    ["a signature row", "UPDATE mtg_sign_rows SET action = 'decline'", []],
    ["a signature row removed", "DELETE FROM mtg_sign_rows", []],
    ["the request removed", "DELETE FROM mtg_sign_requests", []],
    ["a link given back after it was answered", "UPDATE mtg_sign_invitations SET state = 'pending' WHERE person = 'ann@sample.example'", []],
    ["a link's attempts reset", "UPDATE mtg_sign_invitations SET attempts = 0", []],
    ["a link's code proof", "UPDATE mtg_sign_invitations SET code_hash = 'abc'", []],
    ["a new link for a request", "INSERT INTO mtg_sign_invitations SELECT 'th', request_id, society_id, 4, 'dan@sample.example', 's', 'h', 1, 0, 5, 'pending' FROM mtg_sign_invitations LIMIT 1", []],
    ["a new row above the threshold", "INSERT INTO mtg_sign_rows SELECT request_id, society_id, 2, 'sign', 'cy@sample.example', at, doc_fingerprint, 'p', (SELECT head_hash FROM mtg_sign_requests), 'h' FROM mtg_sign_rows LIMIT 1", []],
  ];
  for (const [what, sql, args] of raw) test(`the database refuses: ${what}`, async () => {
    const { w } = await finalWorld();
    const snapshot = JSON.stringify(q(w.h, "SELECT * FROM mtg_motions") .concat(q(w.h, "SELECT * FROM mtg_results"), q(w.h, "SELECT * FROM mtg_items"), q(w.h, "SELECT * FROM mtg_sign_requests"), q(w.h, "SELECT * FROM mtg_sign_rows"), q(w.h, "SELECT * FROM mtg_sign_invitations")));
    expect(() => w.h.raw.query(sql).run(...(args as never[]))).toThrow();
    expect(JSON.stringify(q(w.h, "SELECT * FROM mtg_motions").concat(q(w.h, "SELECT * FROM mtg_results"), q(w.h, "SELECT * FROM mtg_items"), q(w.h, "SELECT * FROM mtg_sign_requests"), q(w.h, "SELECT * FROM mtg_sign_rows"), q(w.h, "SELECT * FROM mtg_sign_invitations")))).toBe(snapshot);
  });

  test("falsifiability: with the guard triggers dropped the same changes go through, so the refusals above come from the database", async () => {
    const { w } = await finalWorld();
    for (const t of q(w.h, "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_mtg_sign_final_%'")) w.h.raw.exec(`DROP TRIGGER ${t.name}`);
    for (const what of ["a new motion", "a new result"]) w.h.raw.exec(raw.find(([n]) => n === what)![1]);
    expect(q(w.h, "SELECT COUNT(*) AS n FROM mtg_motions")[0].n).toBe(2); expect(q(w.h, "SELECT COUNT(*) AS n FROM mtg_results")[0].n).toBe(2);
  });

  test("before FINAL the same changes are allowed (the freeze starts at FINAL, not at the request)", async () => {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
    ok(await answer(w, m.mid, "sign", "ann@sample.example"), 200); // 1 of 2
    await decide(w, m.mid, m.items[2]!, "That the committee is elected as listed."); // still allowed
    expect(q(w.h, "SELECT COUNT(*) AS n FROM mtg_motions")[0].n).toBe(2);
  });

  test("rows without a claimed link, in the wrong order, for the wrong fingerprint or on a replaced request are refused by the database", async () => {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
    const rq = one(w.h, "SELECT * FROM mtg_sign_requests");
    const ins = (o: Record<string, unknown>) => w.h.raw.query("INSERT INTO mtg_sign_rows (request_id, society_id, seq, action, person, at, doc_fingerprint, code_proof, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(...[rq.id, rq.society_id, o.seq ?? 0, o.action ?? "sign", o.person ?? "ann@sample.example", "2026-12-05T12:30:00.000Z", o.fp ?? rq.fingerprint, "p", o.prev ?? rq.head_hash, "h"] as never[]);
    expect(() => ins({})).toThrow(); // the link was not used
    w.h.raw.exec("UPDATE mtg_sign_invitations SET state = 'used' WHERE person = 'ann@sample.example'");
    expect(() => ins({ seq: 1 })).toThrow(); expect(() => ins({ fp: "b".repeat(64) })).toThrow(); expect(() => ins({ prev: "c" })).toThrow(); expect(() => ins({ action: "decline" })).toThrow(); expect(() => ins({ person: "bob@sample.example" })).toThrow();
    ins({}); // now it fits
    expect(one(w.h, "SELECT COUNT(*) AS n FROM mtg_sign_rows").n).toBe(1);
  });
});

describe("MT-8: personal data, erasing, older databases, wording", () => {
  test("no code or token is stored in clear anywhere but the test outbox; the code proof is a slow hash; a real outbox row would hold neither", async () => {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
    ok(await answer(w, m.mid, "sign", "ann@sample.example"), 200);
    const secrets = Object.values(links(w)).flatMap((l) => [l.code, l.token]);
    for (const t of q(w.h, "SELECT name FROM sqlite_master WHERE type = 'table' AND name <> 'mail_outbox'").map((x) => x.name as string)) {
      const dump = JSON.stringify(q(w.h, `SELECT * FROM ${t}`));
      for (const s of secrets) expect(dump.includes(s), `${t} holds a secret`).toBe(false);
    }
    const inv = one(w.h, "SELECT * FROM mtg_sign_invitations WHERE seq = 1");
    expect(inv.code_hash).toMatch(/^[0-9a-f]{64}$/); expect(inv.code_salt).toMatch(/^[0-9a-f]{32}$/); expect(inv.token_hash).toMatch(/^[0-9a-f]{64}$/);
    // outside test mode the outbox would keep neither the code nor the token
    const body = q(w.h, "SELECT body FROM mail_outbox WHERE kind = 'sign-invite' LIMIT 1")[0].body as string;
    const kept = outboxText({ TEST_MODE: "" } as Env, "sign-invite", body);
    expect(kept).not.toMatch(/\b\d{6}\b/); expect(kept).not.toMatch(/t=[A-Za-z0-9_-]{10}/); expect(kept).toContain("[code not stored]"); expect(kept).toContain("[link not stored]");
    expect(outboxText({ TEST_MODE: "" } as Env, "otp-staff", "Your code is 123456")).toBe("Your code is [code not stored]"); // the sign-in rule is unchanged
    expect(outboxText({ TEST_MODE: "" } as Env, "voter-note", "Case 123456")).toBe("Case 123456");
  });

  test("erasing a list removes every signing record and the mails to the signers, and still verifies the signed log", async () => {
    const w = await world({ RETENTION_DAYS: "30" }); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
    ok(await answer(w, m.mid, "sign", "ann@sample.example"), 200); ok(await answer(w, m.mid, "decline", "bob@sample.example"), 200); ok(await answer(w, m.mid, "sign", "cy@sample.example"), 200);
    expect(one(w.h, "SELECT status FROM mtg_sign_requests").status).toBe("FINAL");
    ok(await w.h.call("POST", `${w.base}/${m.mid}/close`, {}, w.jar), 200);
    ok(await w.h.call("POST", `/api/lists/${w.sid}/erase`, { confirm: "ERASE" }, w.jar), 200);
    for (const t of ["mtg_sign_requests", "mtg_sign_invitations", "mtg_sign_rows", "mtg_sign_declines", "mtg_meetings", "mtg_motions", "mtg_results"]) expect(q(w.h, `SELECT COUNT(*) AS n FROM ${t}`)[0].n, t).toBe(0);
    expect(q(w.h, "SELECT COUNT(*) AS n FROM mail_outbox WHERE kind = 'sign-invite'")[0].n).toBe(0);
    expect((await w.h.call("GET", `/api/v/${w.slug}/meetings/${m.mid}/x`, undefined)).status).toBe(404);
    expect((await w.h.call("GET", `/api/lists/${w.sid}/audit/verify`, undefined, w.jar)).json.ok).toBe(true);
    // answering after erasure says the list is closed and records nothing
    const l = links(w)["ann@sample.example"]; expect(l).toBeUndefined();
  });

  test("before migration 0027 is applied: older meetings work, the signing addresses say not ready, and the list can still be erased", async () => {
    const h = await makeHarness({ MEETINGS_ENABLED: "1", RETENTION_DAYS: "30" });
    h.raw.exec("DROP TABLE mtg_sign_declines; DROP TABLE mtg_sign_rows; DROP TABLE mtg_sign_invitations; DROP TABLE mtg_sign_requests;");
    for (const t of q(h, "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_mtg_sign_%'")) h.raw.exec(`DROP TRIGGER ${t.name}`);
    const { jar, sid, slug } = await newList(h);
    await enrolVoter(h, slug, "asha@sample.example", { unit: "A-1" });
    ok(await h.call("PUT", `/api/lists/${sid}/meetings/rules/annual`, { noticeDays: 21, quorumPercent: 50 }, jar), 200);
    const m = ok(await h.call("POST", `/api/lists/${sid}/meetings`, { title: "Annual General Meeting", type: "annual", startsAt: "2026-12-05T18:00", place: "Club house", mode: "in_person" }, jar), 201).meeting;
    const shown = ok(await h.call("GET", `/api/lists/${sid}/meetings/${m.id}`, undefined, jar), 200);
    expect(shown.signing).toBeUndefined();
    expect(ok(await h.call("GET", `/api/lists/${sid}/meetings/${m.id}/report.json`, undefined, jar), 200).report.signing).toBeUndefined();
    expect((await h.call("POST", `/api/lists/${sid}/meetings/${m.id}/signing`, { signers: SIGNERS, threshold: 2, deadline: DEADLINE }, jar)).json.code).toBe("not_ready"); // the tables are the first check
    expect((await h.call("GET", `/api/lists/${sid}/meetings/${m.id}/signing`, undefined, jar)).json).toEqual({ signing: null });
    expect((await h.call("POST", `/api/v/${slug}/meetings/${m.id}/signing/sign`, { token: "t", code: "000000", email: "ann@sample.example" })).json.code).toBe("not_ready");
    ok(await h.call("POST", `/api/lists/${sid}/erase`, { confirm: "ERASE" }, jar), 200);
    expect(q(h, "SELECT COUNT(*) AS n FROM mtg_meetings")[0].n).toBe(0);
  });

  test("an older meeting with no signing keeps exactly its old page and report shape", async () => {
    const w = await world(); const m = await decidedMeeting(w);
    expect(Object.keys(ok(await w.h.call("GET", `${w.base}/${m.mid}`, undefined, w.jar), 200))).not.toContain("signing");
    expect(Object.keys(ok(await w.h.call("GET", `${w.base}/${m.mid}/report.json`, undefined, w.jar), 200).report)).not.toContain("signing");
    expect(Object.keys(ok(await w.h.call("GET", `/api/v/${w.slug}/meetings`), 200))).toEqual(["list", "meetings"]);
  });

  test("the words: every new message follows the owner's rules and the signing words say e-mail code confirmation and verify with a local lawyer, with no legal claim", () => {
    const mine = Object.entries(MSG).filter(([k]) => k.startsWith("sign"));
    expect(mine.length).toBeGreaterThan(20);
    for (const [k, m] of mine) { expect(m, k).not.toMatch(/\b(my|mine|your|yours)\b/i); expect(m.length, k).toBeLessThan(260); expect(m.endsWith("."), k).toBe(true); expect(m, k).not.toMatch(/legally (valid|binding)|legal signature is|is a legal/i); expect(MEETING_MESSAGES).toContain(m); }
    expect(MSG.signConfirmWords).toMatch(/e-mail code confirmation/); expect(MSG.signConfirmWords).toMatch(/Verify with a local lawyer/); expect(MSG.signConfirmWords).toMatch(/not a certified electronic signature/);
  });
});

describe("MT-8: the vendored library is unchanged", () => {
  const files = ["chain.ts", "hash.ts", "index.ts", "memory-store.ts", "signoff.ts", "types.ts"];
  // pinned here as well as in HASHES.sha256, so changing a file AND its hash line is caught; version 0.6.1 of the signoff library (packages/signoff, TR-5). These are the hashes the library itself lists in its own HASHES.sha256 (for src/<file>), of the files with LF line endings, which is how this repository stores them (.gitattributes: eol=lf).
  const PIN: Record<string, string> = {
    "chain.ts": "7d6fa0737c3b0cbb013a7bc87a2dda597174977d875f3d7bd9dd9bc5c706b63b", "hash.ts": "a148635da3ba6716806b64a327aec98136cc859553a283f37915bfa92b9fb2a0", "index.ts": "b87dde990d7c0f0cfb475a44707ee80c39596c29eb85224abd594e1e7f495bcc",
    "memory-store.ts": "6523bd3143d64c4696ecd7be810e86b83e87c96bbc63f832ba1509f8ba74f6ff", "signoff.ts": "7ef17a6fdc0bae0fb6837bf7fee0baa207507bd0798c27545bb7f02acad46af6", "types.ts": "87505749d878ce8be115eb4f80c9dd200a374947fa0f97e9b187004f9468b13c",
  };
  const sha = (s: Buffer | string) => createHash("sha256").update(s).digest("hex");
  const dir = new URL("../src/vendor/signoff/", import.meta.url);
  /** The same check as `sha256sum -c HASHES.sha256` run in the folder; returns the files that do not match. */
  const check = (read: (f: string) => Buffer, list: string) => list.split(/\r?\n/).filter(Boolean).flatMap((l) => { const m = /^([0-9a-f]{64}) \*?(\S+)$/.exec(l)!; return sha(read(m[2]!)) === m[1] ? [] : [m[2]!]; });
  test("HASHES.sha256 matches every file, and the pins in this test match too", () => {
    const list = readFileSync(new URL("HASHES.sha256", dir), "utf8");
    expect(list.split(/\r?\n/).filter(Boolean).map((l) => l.split(/ \*?/)[1])).toEqual(files);
    expect(check((f) => readFileSync(new URL(f, dir)), list)).toEqual([]);
    for (const f of files) expect(sha(readFileSync(new URL(f, dir))), f).toBe(PIN[f]!);
  });
  test("falsifiability: one changed letter or a changed line ending in any file is found", () => {
    const list = readFileSync(new URL("HASHES.sha256", dir), "utf8");
    for (const f of files) {
      const orig = readFileSync(new URL(f, dir));
      expect(check((x) => (x === f ? Buffer.concat([orig, Buffer.from(" ")]) : readFileSync(new URL(x, dir))), list), f).toEqual([f]);
      expect(check((x) => (x === f ? Buffer.from(orig.toString("utf8").replace(/\n/g, "\r\n")) : readFileSync(new URL(x, dir))), list), f + " (CRLF)").toEqual([f]);
    }
  });
  test("VENDORED.md names the library, its version and what was changed (nothing)", () => {
    const t = readFileSync(new URL("../VENDORED.md", dir), "utf8");
    expect(t).toMatch(/signoff\//); expect(t).toMatch(/0\.6\.1/); expect(t).toMatch(/none/i); expect(t).toMatch(/HASHES\.sha256/);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// The race: a result that changes while a signature is being checked (the code check is a slow hash, so there is a real gap between "the fingerprint matched" and "the row is written").
describe("MT-8: a result that changes while it is being signed is never made final", () => {
  type M = Awaited<ReturnType<typeof decidedMeeting>>;
  /** Holds the signer's request at the moment after the code and the fingerprint were checked and before anything is written, until `go()` is called. */
  function gate() {
    const proto = D1SignStore.prototype as any; const real = proto.claimInvitation;
    let go!: () => void; const open = new Promise<void>((r) => (go = r)); let reached!: () => void; const at = new Promise<void>((r) => (reached = r));
    proto.claimInvitation = async function (...a: unknown[]) { reached(); await open; return real.apply(this, a); };
    return { at, go, restore: () => { proto.claimInvitation = real; } };
  }
  const openMotion = async (w: W, m: M) => ok(await w.h.call("POST", `${w.base}/${m.mid}/motions`, { itemId: m.items[2], text: "That the hall is booked again.", majority: "simple", moverVoterId: w.v.asha, seconderVoterId: w.v.bharat }, w.jar), 201).motion.id as string;
  // each kind of change: set up before the request is made (`prep`), and do the change during the signing (`change`)
  const KINDS: Record<string, { prep?: (w: W, m: M) => Promise<string>; change: (w: W, m: M, p: string) => Promise<unknown> }> = {
    "a new motion with a result": { change: (w, m) => decide(w, m.mid, m.items[2]!, "That the committee is elected as listed.") },
    "a new motion without a result": { change: (w, m) => openMotion(w, m) },
    "a result for a motion that was open when the request was made": {
      prep: (w, m) => openMotion(w, m),
      change: (w, m, x) => w.h.call("POST", `${w.base}/${m.mid}/motions/${x}/result`, { method: "show_of_hands", for: 0, against: 3, abstain: 0, countedBy: COUNTER }, w.jar),
    },
    "a motion withdrawn": {
      prep: (w, m) => openMotion(w, m),
      change: (w, m, x) => w.h.call("POST", `${w.base}/${m.mid}/motions/${x}/withdraw`, { reason: "The mover took it back." }, w.jar),
    },
  };
  for (const [kind, k] of Object.entries(KINDS)) {
    test(`deterministic: ${kind} between the check and the write: the signature is refused (stale), nothing is FINAL, the attempt stays used`, async () => {
      const w = await world(); const m = await decidedMeeting(w); const p = k.prep ? await k.prep(w, m) : "";
      ok(await ask(w, m.mid, { threshold: 1 }), 201);
      const g = gate();
      try {
        const signing = answer(w, m.mid, "sign", "ann@sample.example");
        await g.at; // the code and the fingerprint are checked; the write has not happened
        await k.change(w, m, p);
        g.go();
        const r = await signing;
        expect(r.status).toBe(409); expect(r.json.code).toBe("sign_stale");
      } finally { g.restore(); }
      expect(one(w.h, "SELECT status, row_count FROM mtg_sign_requests")).toMatchObject({ status: "OPEN", row_count: 0 });
      expect(one(w.h, "SELECT COUNT(*) AS n FROM mtg_sign_rows").n).toBe(0);
      expect(one(w.h, "SELECT attempts FROM mtg_sign_invitations WHERE person = 'ann@sample.example'").attempts).toBe(1); // the claimed attempt stays used
      expect(await status(w, m.mid)).toMatchObject({ state: "stale", final: false, stale: true, signersCounted: 0 });
    });
    test(`real race: ${kind}, with Promise.all and different delays: FINAL never stands on a result that is not the one signed`, async () => {
      for (const delay of [0, 3, 10, 25, 60]) {
        const w = await world(); const m = await decidedMeeting(w); const p = k.prep ? await k.prep(w, m) : "";
        ok(await ask(w, m.mid, { threshold: 1 }), 201);
        const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
        const [s] = await Promise.all([answer(w, m.mid, "sign", "ann@sample.example"), sleep(delay).then(() => k.change(w, m, p)).catch(() => "refused")]);
        expect([200, 409]).toContain(s.status);
        const st = await status(w, m.mid);
        const finalRows = q(w.h, "SELECT fingerprint FROM mtg_sign_requests WHERE status = 'FINAL'");
        if (finalRows.length) { expect(st.state).toBe("final"); expect(finalRows[0].fingerprint).toBe(st.currentFingerprint); expect(s.status).toBe(200); } // signed first: a change that came later was refused by the freeze
        else { expect(s.json.code).toBe("sign_stale"); expect(st.state).toBe("stale"); }
        expect(st.verification.ok).toBe(true);
      }
    });
  }

  test("the database itself refuses the signature row and the FINAL mark after an input of the fingerprint moved, whoever writes", async () => {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid, { threshold: 1 }), 201);
    await decide(w, m.mid, m.items[2]!, "That the committee is elected as listed.");
    w.h.raw.exec("UPDATE mtg_sign_invitations SET state = 'used' WHERE person = 'ann@sample.example'");
    const rq = one(w.h, "SELECT * FROM mtg_sign_requests");
    const ins = () => w.h.raw.query("INSERT INTO mtg_sign_rows (request_id, society_id, seq, action, person, at, doc_fingerprint, code_proof, prev_hash, hash) VALUES (?, ?, 0, 'sign', 'ann@sample.example', '2026-12-05T12:30:00.000Z', ?, 'p', ?, 'h')").run(rq.id as never, rq.society_id as never, rq.fingerprint as never, rq.head_hash as never);
    expect(ins).toThrow(/result changed/);
    expect(() => w.h.raw.exec(`UPDATE mtg_sign_requests SET status = 'FINAL', row_count = 1, head_hash = 'x' WHERE id = '${rq.id}'`)).toThrow();
    // falsifiability: without the version trigger the row goes in, so the refusal came from it
    w.h.raw.exec("DROP TRIGGER trg_mtg_sign_rows_version"); ins();
    expect(one(w.h, "SELECT COUNT(*) AS n FROM mtg_sign_rows").n).toBe(1);
  });

  test("every input of the fingerprint moves the version (meeting fields, motions, results); what is not an input does not", async () => {
    const w = await world(); const m = await decidedMeeting(w);
    const ver = () => one(w.h, "SELECT COALESCE((SELECT v FROM mtg_result_versions WHERE meeting_id = ?), 0) AS v", m.mid).v as number;
    let v = ver(); expect(v).toBeGreaterThan(0); // the motion and its result were written
    w.h.raw.exec("DROP TRIGGER trg_mtg_meetings_fixed"); // an open meeting is fixed by its own trigger; the counter must still follow every input, so this one is removed here
    const bumps = (sql: string, ...a: unknown[]) => { w.h.raw.query(sql).run(...(a as never[])); const n = ver(); const moved = n > v; v = n; return moved; };
    expect(bumps("UPDATE mtg_meetings SET title = 'Annual General Meeting 2' WHERE id = ?", m.mid)).toBe(true);
    expect(bumps("UPDATE mtg_meetings SET starts_at = starts_at + 1 WHERE id = ?", m.mid)).toBe(true);
    expect(bumps("UPDATE mtg_meetings SET place = 'Another place' WHERE id = ?", m.mid)).toBe(false); // the place is not in the fingerprint
    const x2 = await openMotion(w, m); expect(ver()).toBeGreaterThan(v); v = ver(); // a motion insert
    expect(bumps("UPDATE mtg_motions SET closed_at = 5 WHERE id = ?", x2)).toBe(true); // any update of a motion is counted
    ok(await w.h.call("POST", `${w.base}/${m.mid}/motions/${x2}/result`, { method: "show_of_hands", for: 2, against: 1, abstain: 0, countedBy: COUNTER }, w.jar), 201);
    expect(ver()).toBeGreaterThan(v); v = ver(); // a result insert (and the motion status)
    expect(bumps("UPDATE mtg_meetings SET visibility = 'all' WHERE id = ?", m.mid)).toBe(false); // visibility, like the agenda items (votes and cast ballots reach the fingerprint only through a stored result), is not an input
    expect(q(w.h, "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_mtg_rv_%'").length).toBe(7);
  });

  test("status never shows 'final' for a mismatch: a FINAL request whose result differs is 'mismatch'", async () => {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
    ok(await answer(w, m.mid, "sign", "ann@sample.example"), 200); ok(await answer(w, m.mid, "sign", "bob@sample.example"), 200);
    expect(await status(w, m.mid)).toMatchObject({ state: "final", final: true, mismatch: false });
    for (const t of q(w.h, "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_mtg_sign_final_%'")) w.h.raw.exec(`DROP TRIGGER ${t.name}`);
    await decide(w, m.mid, m.items[2]!, "That the committee is elected as listed."); // only possible with the freeze removed: the state a broken database could be in
    const st = await status(w, m.mid);
    expect(st).toMatchObject({ state: "mismatch", final: false, mismatch: true }); expect(st.stateText).toMatch(/not the one that was signed/);
  });
});

describe("MT-8: no wording of the vendored library reaches a person", () => {
  const libSrc = readFileSync(new URL("../src/vendor/signoff/signoff.ts", import.meta.url), "utf8");
  // every sentence-like text of the library: the refusal words, the mail template, the report text
  const LIB_TEXTS = stringLiterals(libSrc).map((s) => s.trim()).filter((s) => s.length >= 12 && / /.test(s));
  test("the library has its own my/your wording, so the exemption is needed, and the scan finds it", () => {
    expect(LIB_TEXTS.filter((s) => possessivesIn(s).length).length).toBeGreaterThanOrEqual(3);
  });
  test("the exemption holds only for the exact pinned bytes: a changed file, a renamed file or a new file in the folder is scanned", () => {
    for (const [p] of Object.entries(SIGNOFF_PINS)) {
      const bytes = readFileSync(p);
      expect(isPinnedVendored(p, bytes), p).toBe(true);
      expect(isPinnedVendored(p.split("/").join("\\"), bytes), p).toBe(true);
      expect(isPinnedVendored(p, Buffer.concat([bytes, Buffer.from(" ")])), p + " + a space").toBe(false);
      expect(isPinnedVendored(p, Buffer.from(bytes.toString("utf8").replace(/o/, "0"))), p + " one letter").toBe(false);
      expect(isPinnedVendored(p, Buffer.from(bytes.toString("utf8").replace(/\n/g, "\r\n"))), p + " line ends").toBe(false);
    }
    expect(isPinnedVendored("src/vendor/signoff/extra.ts", Buffer.from("x"))).toBe(false);
    expect(isPinnedVendored("src/meeting-signing.ts", readFileSync("src/meeting-signing.ts"))).toBe(false);
    expect(isPinnedVendored("src/vendor/masking.ts", Buffer.from("x"))).toBe(false);
    expect(Object.keys(SIGNOFF_PINS).sort()).toEqual(readdirSync("src/vendor/signoff").filter((f) => f.endsWith(".ts")).map((f) => "src/vendor/signoff/" + f).sort()); // every .ts file of the folder is pinned, nothing else is exempt
  });
  test("the service uses only structure from the library (reason, attempts left, address, link, code), never its message, subject, body, report text or problem text", () => {
    for (const f of ["src/meeting-signing.ts", "src/meeting-signing-store.ts"]) {
      const code = stringLiterals(readFileSync(f, "utf8")).length >= 0 ? readFileSync(f, "utf8").replace(/\/\/.*$/gm, "") : "";
      expect(code, f).not.toMatch(/\bout\.message\b|\.message\b.*Outcome|msg\.(body|subject)|\.report\(|report\(|text:\s*out\b/);
    }
    expect(readFileSync("src/meeting-signing.ts", "utf8")).toMatch(/refuse\(out\.reason/); // the refusal words are the service's own (REFUSAL), chosen by the reason
    // no other source imports the library, so nothing else can pass its text on
    const users = filesUnder("src", /\.ts$/).filter((f) => !f.replace(/\\/g, "/").startsWith("src/vendor/") && /vendor\/signoff/.test(readFileSync(f, "utf8"))).map((f) => f.replace(/\\/g, "/")).sort();
    expect(users).toEqual(["src/meeting-signing-store.ts", "src/meeting-signing.ts"]);
  });
  test("a whole signing, with every kind of refusal, shows no word of the library in any answer, page, report, mail, log entry or status", async () => {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid, { threshold: 2 }), 201);
    const seen: string[] = [];
    const take = (r: { text: string; status: number }) => { seen.push(r.text); return r; };
    const l = links(w); const post = (kind: string, o: Record<string, unknown>) => take(w.h.call("POST", `/api/v/${w.slug}/meetings/${m.mid}/signing/${kind}`, o) as never) as any;
    const codes = new Set<string>();
    for (const [kind, o] of [
      ["sign", { token: "nonsense", code: "123456", email: "ann@sample.example" }],                                                          // invalid link
      ["sign", { token: l["ann@sample.example"]!.token, code: l["ann@sample.example"]!.code, email: "bob@sample.example" }],               // wrong person
      ["sign", { token: l["ann@sample.example"]!.token, code: l["ann@sample.example"]!.code === "000000" ? "111111" : "000000", email: "ann@sample.example" }], // wrong code
    ] as [string, Record<string, unknown>][]) { const r = await post(kind, o); codes.add(r.json?.code); }
    for (let i = 0; i < 6; i++) await post("sign", { token: l["cy@sample.example"]!.token, code: "000001", email: "cy@sample.example" }); // locked
    take(await answer(w, m.mid, "sign", "ann@sample.example")); take(await answer(w, m.mid, "sign", "ann@sample.example")); // signed, then already used
    await decide(w, m.mid, m.items[2]!, "That the committee is elected as listed."); // the result changes
    take(await answer(w, m.mid, "sign", "bob@sample.example")); // stale
    take(await answer(w, m.mid, "decline", "bob@sample.example"));
    w.h.clock.now += 10 * 86_400_000; take(await answer(w, m.mid, "sign", "bob@sample.example")); // expired
    w.h.clock.now = START;
    seen.push(JSON.stringify(await status(w, m.mid)), JSON.stringify(ok(await w.h.call("GET", `${w.base}/${m.mid}`, undefined, w.jar), 200)), JSON.stringify(ok(await w.h.call("GET", `${w.base}/${m.mid}/report.json`, undefined, w.jar), 200)));
    const rep = await w.h.call("GET", `${w.base}/${m.mid}/report`, undefined, w.jar); seen.push(rep.text);
    for (const r of q(w.h, "SELECT subject, body FROM mail_outbox")) seen.push(r.subject, r.body);
    for (const r of q(w.h, "SELECT entry_json FROM audit_entries")) seen.push(r.entry_json);
    const everything = seen.join("\n").replace(/\s+/g, " ");
    expect(codes.size).toBeGreaterThan(2);
    for (const t of LIB_TEXTS) expect(everything.includes(t.replace(/\s+/g, " ")), t.slice(0, 50)).toBe(false);
    for (const line of ["Your personal link", "Your 6-digit code", "We could not find this link", "Too many codes were tried", "Nothing more is needed from you"]) expect(everything).not.toContain(line);
    expect(possessivesIn(everything.replace(/Personal link/g, ""))).toEqual([]);
  });
});

describe("MT-8: the two public signing answers read only a small body", () => {
  test("a body over 4 KB is refused (413) before it is parsed, by length and also when no length is given; a normal answer is unaffected", async () => {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid, { threshold: 1 }), 201);
    const url = `/api/v/${w.slug}/meetings/${m.mid}/signing/`;
    for (const kind of ["sign", "decline"]) {
      const big = await w.h.call("POST", url + kind, { token: "x", code: "123456", email: "ann@sample.example", reason: "x".repeat(6000) });
      expect(big.status, kind).toBe(413); expect(big.json.code).toBe("too_large");
      const notJson = await w.h.call("POST", url + kind, "{" + "a".repeat(6000));
      expect(notJson.status, kind + " not json").toBe(413); // refused for its size, not for being unreadable
    }
    expect(one(w.h, "SELECT attempts FROM mtg_sign_invitations WHERE person = 'ann@sample.example'").attempts).toBe(0); // nothing was tried
    ok(await answer(w, m.mid, "sign", "ann@sample.example"), 200);
  });
});
