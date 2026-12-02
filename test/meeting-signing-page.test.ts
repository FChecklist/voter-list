// Meetings, MT-8 follow-up (0.20.0): (1) a result with a motion still open is never asked for signing and never made FINAL (code and database);
// (2) the signer's page: the mailed link opens a real page, and what the link token alone may fetch is the result to be signed, only while the link can still be used.
// Every clock is fixed (the harness clock). Guards are proved by a planted variant without them (falsifiability).
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { routeTable } from "../src/handler";
import { fingerprintOf } from "../src/meeting-core";
import { MSG } from "../src/meeting-messages";
import { D1SignStore } from "../src/meeting-signing-store";
import { COUNTER, DEADLINE, SIGNERS, START, answer, ask, decide, decidedMeeting, links, ok, one, q, status, world, type W } from "./meeting-signing-world";
import { makeHarness, newList } from "./harness";

type M = Awaited<ReturnType<typeof decidedMeeting>>;
const openMotion = async (w: W, m: M, text = "That the hall is booked again.") => ok(await w.h.call("POST", `${w.base}/${m.mid}/motions`, { itemId: m.items[2], text, majority: "simple", moverVoterId: w.v.asha, seconderVoterId: w.v.bharat }, w.jar), 201).motion.id as string;
const dropTriggers = (w: W, ...names: string[]) => { for (const n of names) w.h.raw.exec(`DROP TRIGGER ${n}`); };
const NEW_TRIGGERS = ["trg_mtg_sign_open_motion_request", "trg_mtg_sign_open_motion_row", "trg_mtg_sign_open_motion_final", "trg_mtg_sign_final_meetings_upd"];
const viewPath = (w: W, mid: string, slug = w.slug) => `/api/v/${slug}/meetings/${mid}/signing/view`;
const view = (w: W, mid: string, who: string, extra: Record<string, unknown> = {}, headers?: Record<string, string>) => w.h.call("POST", viewPath(w, mid), { token: links(w)[who]!.token, ...extra }, undefined, headers);
/** A request made before this change, with a motion left open: the version and the fingerprint are the same as the request's (the counter triggers are dropped, and the request's fingerprint is set to what the result is now). */
async function legacyOpenMotion(w: W, m: M) {
  dropTriggers(w, "trg_mtg_rv_motions_ins", "trg_mtg_rv_motions_upd", "trg_mtg_sign_requests_update");
  await openMotion(w, m);
  w.h.raw.query("UPDATE mtg_sign_requests SET fingerprint = ?").run((await status(w, m.mid)).currentFingerprint as never);
  expect((await status(w, m.mid)).stale).toBe(false);
}
const moved = (w: W) => q(w.h, "SELECT COUNT(*) AS n FROM mtg_sign_requests r JOIN mtg_motions x ON x.meeting_id = r.meeting_id WHERE r.status = 'FINAL' AND x.status = 'moved'")[0].n as number;

describe("MT-8 follow-up: a motion still open is never asked for signing", () => {
  test("asking is refused while a motion is open, with a clear message, and nothing is written or mailed; it works once the motion is settled", async () => {
    const w = await world(); const m = await decidedMeeting(w);
    const x = await openMotion(w, m);
    const r = await ask(w, m.mid);
    expect(r.status).toBe(409); expect(r.json).toEqual({ error: MSG.signMotionOpen, code: "motion_open" });
    expect(MSG.signMotionOpen).toMatch(/no result yet/); expect(MSG.signMotionOpen).not.toMatch(/\b(my|mine|your|yours)\b/i);
    for (const t of ["mtg_sign_requests", "mtg_sign_invitations"]) expect(q(w.h, `SELECT COUNT(*) AS n FROM ${t}`)[0].n, t).toBe(0);
    expect(q(w.h, "SELECT COUNT(*) AS n FROM mail_outbox WHERE kind = 'sign-invite'")[0].n).toBe(0);
    expect(q(w.h, "SELECT COUNT(*) AS n FROM audit_entries WHERE type = 'meeting.sign_asked'")[0].n).toBe(0);
    ok(await w.h.call("POST", `${w.base}/${m.mid}/motions/${x}/withdraw`, { reason: "The mover took it back." }, w.jar), 200);
    ok(await ask(w, m.mid), 201);
  });

  test("a motion moved between the check and the write is refused: by the stale guard, and (older databases, no version) by the open-motion guard of the same batch", async () => {
    for (const legacy of [false, true]) {
      const w = await world(); const m = await decidedMeeting(w);
      if (legacy) dropTriggers(w, "trg_mtg_rv_motions_ins", "trg_mtg_rv_motions_upd"); // a request is not made stale by a moved motion: only the open-motion guard is left
      const db = w.h.env.DB; const real = db.batch.bind(db); let fired = false;
      (db as any).batch = async (stmts: unknown[]) => { if (!fired) { fired = true; (db as any).batch = real; await openMotion(w, m); } return real(stmts as never); };
      const r = await ask(w, m.mid);
      expect(fired).toBe(true);
      expect(r.status).toBe(409); if (legacy) expect(r.json.error).toBe(MSG.signMotionOpen);
      expect(q(w.h, "SELECT COUNT(*) AS n FROM mtg_sign_requests")[0].n).toBe(0); expect(q(w.h, "SELECT COUNT(*) AS n FROM mail_outbox WHERE kind = 'sign-invite'")[0].n).toBe(0);
    }
  });

  test("a motion moved while signing: the signature is refused and nothing is FINAL, in the real race too (never FINAL with a motion open)", async () => {
    for (const delay of [0, 3, 10, 25, 60]) {
      const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid, { threshold: 1 }), 201);
      const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
      const [s] = await Promise.all([answer(w, m.mid, "sign", "ann@sample.example"), sleep(delay).then(() => openMotion(w, m)).catch(() => "refused")]);
      expect(moved(w), `delay ${delay}`).toBe(0);
      if (s.status === 200) expect(one(w.h, "SELECT status FROM mtg_sign_requests").status).toBe("FINAL"); // signed first: the motion was refused by the freeze
      else { expect(s.status).toBe(409); expect(one(w.h, "SELECT status FROM mtg_sign_requests").status).toBe("OPEN"); expect(q(w.h, "SELECT COUNT(*) AS n FROM mtg_sign_rows")[0].n).toBe(0); }
      expect(q(w.h, "SELECT COUNT(*) AS n FROM mtg_motions")[0].n).toBe(s.status === 200 ? 1 : 2);
    }
  });

  test("older request, version not moved (a result made before this change): a signature is refused with the motion words, the link is given back, and the page says so", async () => {
   for (const databaseToo of [true, false]) { // false: the migration is not applied yet, so only the code's own guard stands
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid, { threshold: 1 }), 201);
    if (!databaseToo) dropTriggers(w, ...NEW_TRIGGERS);
    await legacyOpenMotion(w, m);
    const v = await view(w, m.mid, "ann@sample.example"); expect(v.json).toMatchObject({ state: "motion_open", text: MSG.signMotionOpenLater }); expect(v.json.result).toBeUndefined();
    const r = await answer(w, m.mid, "sign", "ann@sample.example");
    expect(r.status).toBe(409); expect(r.json).toEqual({ error: MSG.signMotionOpenLater, code: "sign_motion_open" });
    expect(one(w.h, "SELECT status, row_count FROM mtg_sign_requests")).toEqual({ status: "OPEN", row_count: 0 });
    expect(one(w.h, "SELECT state FROM mtg_sign_invitations WHERE person = 'ann@sample.example'").state).toBe("pending"); // the link is given back
    // a decline is not a signature and is still taken
    ok(await answer(w, m.mid, "decline", "bob@sample.example"), 200);
   }
  });

  test("the database refuses it too, whoever writes: the request, the signature row and the FINAL mark; and each refusal is that trigger's (falsifiable)", async () => {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid, { threshold: 1 }), 201);
    dropTriggers(w, "trg_mtg_rv_motions_ins", "trg_mtg_rv_motions_upd");
    const x = await openMotion(w, m);
    const rq = one(w.h, "SELECT * FROM mtg_sign_requests");
    w.h.raw.exec("UPDATE mtg_sign_invitations SET state = 'used' WHERE person = 'ann@sample.example'");
    const row = () => w.h.raw.query("INSERT INTO mtg_sign_rows (request_id, society_id, seq, action, person, at, doc_fingerprint, code_proof, prev_hash, hash) VALUES (?, ?, 0, 'sign', 'ann@sample.example', '2026-12-05T12:30:00.000Z', ?, 'p', ?, 'h')").run(rq.id as never, rq.society_id as never, rq.fingerprint as never, rq.head_hash as never);
    const fin = () => w.h.raw.exec(`UPDATE mtg_sign_requests SET status = 'FINAL', row_count = 1, head_hash = 'x' WHERE id = '${rq.id}'`);
    expect(row).toThrow(/motion is still open/);
    dropTriggers(w, "trg_mtg_sign_open_motion_row"); row(); // without that trigger the row goes in
    expect(fin).toThrow(/motion is still open/);
    dropTriggers(w, "trg_mtg_sign_open_motion_final"); fin(); // without the second one the result is FINAL with a motion open ...
    expect(moved(w)).toBe(1);
    // ... and that is the harm this closes: the motion can never be decided and the meeting can never be closed
    const d = await w.h.call("POST", `${w.base}/${m.mid}/motions/${x}/result`, { method: "show_of_hands", for: 3, against: 0, abstain: 0, countedBy: COUNTER }, w.jar); expect(d.status).toBe(409);
    const c = await w.h.call("POST", `${w.base}/${m.mid}/close`, {}, w.jar); expect(c.status).toBe(409); expect(c.json.error).toBe(MSG.openMotions);
    // and the request itself, with a motion open and nothing asked yet
    const w2 = await world(); const m2 = await decidedMeeting(w2); await openMotion(w2, m2);
    const ins = () => w2.h.raw.query("INSERT INTO mtg_sign_requests (id, society_id, meeting_id, title, fingerprint, result_version, threshold, signer_count, deadline_at, status, head_hash, row_count, created_by, created_at) VALUES ('rq1', ?, ?, 'Result', ?, (SELECT v FROM mtg_result_versions WHERE meeting_id = ?), 1, 1, ?, 'OPEN', 'g', 0, 'p', 1)")
      .run(one(w2.h, "SELECT id FROM societies").id as never, m2.mid as never, "a".repeat(64) as never, m2.mid as never, (START + 86_400_000) as never);
    expect(ins).toThrow(/motion is still open/);
    dropTriggers(w2, "trg_mtg_sign_open_motion_request"); ins(); expect(q(w2.h, "SELECT COUNT(*) AS n FROM mtg_sign_requests")[0].n).toBe(1);
  });

  test("once FINAL the meeting's number (and title, type, start time) are frozen too; status and closing stay free; before FINAL they are not frozen", async () => {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
    w.h.raw.exec("UPDATE mtg_meetings SET number = number + 100"); // before FINAL: allowed (it only makes the request stale)
    expect((await status(w, m.mid)).state).toBe("stale"); w.h.raw.exec("UPDATE mtg_meetings SET number = number - 100");
    ok(await ask(w, m.mid), 201); // a fresh request: the old one has no answer, so it is replaced
    ok(await answer(w, m.mid, "sign", "ann@sample.example"), 200); ok(await answer(w, m.mid, "sign", "bob@sample.example"), 200);
    expect(one(w.h, "SELECT status FROM mtg_sign_requests WHERE superseded_at IS NULL").status).toBe("FINAL");
    for (const set of ["number = number + 1", "title = 'Another title'", "meeting_type = 'special'", "starts_at = starts_at + 1"]) expect(() => w.h.raw.exec(`UPDATE mtg_meetings SET ${set}`), set).toThrow(/immutable/);
    ok(await w.h.call("POST", `${w.base}/${m.mid}/close`, {}, w.jar), 200); // closing is not the result
    dropTriggers(w, "trg_mtg_sign_final_meetings_upd");
    w.h.raw.exec("UPDATE mtg_meetings SET number = number + 1"); // falsifiable: without the trigger the number moves, so the refusal above was its
    expect((await status(w, m.mid)).state).toBe("mismatch");
  });

  test("the migration is additive (triggers only), 0027 is not edited, and a list is erased with it and without it", async () => {
    const sql = readFileSync("migrations/0028_meeting_sign_open_motion.sql", "utf8").replace(/--.*$/gm, "");
    const statements = sql.split(/END;|;\s*$/m).map((s) => s.trim()).filter(Boolean);
    expect(statements.length).toBe(4); for (const s of statements) expect(s).toMatch(/^CREATE TRIGGER /);
    expect(sql).not.toMatch(/CREATE (TABLE|INDEX|VIEW)|ALTER TABLE|DROP |DELETE FROM|INSERT INTO|UPDATE mtg_w+ SET/i);
    const sha = createHash("sha256").update(readFileSync("migrations/0027_meeting_signing.sql", "utf8").replace(/\r\n/g, "\n")).digest("hex");
    expect(sha).toBe("b605d73524aadcff025dc20f5c1697381ebbd019f915491a4e00fd43172e8ff6");
    for (const without of [false, true]) {
      const w = await world({ RETENTION_DAYS: "30" }); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
      if (without) dropTriggers(w, ...NEW_TRIGGERS); // as before the migration is applied
      ok(await answer(w, m.mid, "sign", "ann@sample.example"), 200); ok(await answer(w, m.mid, "sign", "bob@sample.example"), 200);
      ok(await w.h.call("POST", `${w.base}/${m.mid}/close`, {}, w.jar), 200);
      ok(await w.h.call("POST", `/api/lists/${w.sid}/erase`, { confirm: "ERASE" }, w.jar), 200);
      for (const t of ["mtg_sign_requests", "mtg_sign_invitations", "mtg_sign_rows", "mtg_meetings", "mtg_motions"]) expect(q(w.h, `SELECT COUNT(*) AS n FROM ${t}`)[0].n, `${t} ${without}`).toBe(0);
    }
    // before the migration the code still refuses asking while a motion is open
    const w = await world(); const m = await decidedMeeting(w); dropTriggers(w, ...NEW_TRIGGERS); await openMotion(w, m);
    expect((await ask(w, m.mid)).json.code).toBe("motion_open");
  });
});

describe("MT-8 follow-up: what the link token alone may fetch", () => {
  const BAD = /sample\.example|@|Signer \d/;
  test("the token alone shows the result to be signed: the very facts the fingerprint covers, no email address, no code, no token, no other signer; never cached, no referrer", async () => {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
    const r = await view(w, m.mid, "ann@sample.example");
    expect(r.status).toBe(200); expect(r.json.state).toBe("open"); expect(r.json.text).toBe(MSG.signViewOpen); expect(r.json.words).toBe(MSG.signConfirmWords);
    const st = await status(w, m.mid);
    expect(r.json.fingerprint).toBe(st.fingerprint);
    // rebuild the signed document from what the page was given: its fingerprint is the signed one, so the page shows exactly what is signed
    const shown = r.json.result; const { startsAtLocal, ...meeting } = shown.meeting;
    expect(startsAtLocal).toBe("2026-12-05T18:00");
    expect(await fingerprintOf({ kind: shown.kind, version: shown.version, meeting: { id: m.mid, ...meeting }, decisions: shown.decisions })).toBe(st.fingerprint);
    expect(shown.decisions[0]).toMatchObject({ n: 1, text: "That the budget for the year is approved as circulated.", result: { for: 3, against: 0, outcome: "passed" } });
    expect(r.json.deadline).toBe(DEADLINE);
    const all = r.text; const l = links(w)["ann@sample.example"]!;
    expect(all).not.toMatch(BAD); expect(all).not.toContain(l.code); expect(all).not.toContain(l.token); expect(all).not.toContain(m.mid);
    for (const who of SIGNERS) expect(all).not.toContain(who);
    expect(JSON.stringify(Object.keys(r.json).sort())).toBe(JSON.stringify(["deadline", "deadlineText", "fingerprint", "result", "startsAtText", "state", "text", "words"]));
    expect(r.json.deadlineText).toBe("Dec 12, 2026, 6:00 PM UTC+05:30"); expect(r.json.startsAtText).toBe("Dec 5, 2026, 6:00 PM UTC+05:30"); // the same moments, written the US way for the page (the fields above stay as they were)
    // the headers of the answer
    expect(r.headers.get("cache-control")).toBe("no-store"); expect(r.headers.get("referrer-policy")).toBe("no-referrer"); expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("x-frame-options")).toBe("DENY"); expect(r.headers.get("content-type")).toMatch(/^application\/json/);
  });

  test("looking changes nothing and costs no try: the link, its tries, the signed log and the status are the same after many views", async () => {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
    const before = JSON.stringify([q(w.h, "SELECT * FROM mtg_sign_invitations"), q(w.h, "SELECT * FROM mtg_sign_requests"), q(w.h, "SELECT COUNT(*) FROM audit_entries"), q(w.h, "SELECT COUNT(*) FROM mtg_sign_rows")]);
    for (let i = 0; i < 6; i++) expect((await view(w, m.mid, "ann@sample.example")).status).toBe(200);
    expect(JSON.stringify([q(w.h, "SELECT * FROM mtg_sign_invitations"), q(w.h, "SELECT * FROM mtg_sign_requests"), q(w.h, "SELECT COUNT(*) FROM audit_entries"), q(w.h, "SELECT COUNT(*) FROM mtg_sign_rows")])).toBe(before);
    ok(await answer(w, m.mid, "sign", "ann@sample.example"), 200); // the whole 5 tries are still there
  });

  test("a link that cannot be used shows only one plain sentence and never the result: used, final, replaced, paused, expired, changed, a motion open", async () => {
    const SECRET = "budget"; const seen: Record<string, any> = {};
    {
      const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
      ok(await answer(w, m.mid, "sign", "ann@sample.example"), 200); seen.used = await view(w, m.mid, "ann@sample.example");
      ok(await answer(w, m.mid, "sign", "bob@sample.example"), 200); seen.final = await view(w, m.mid, "cy@sample.example");
    }
    {
      const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
      const wrong = links(w)["ann@sample.example"]!.code === "000000" ? "111111" : "000000";
      for (let i = 0; i < 5; i++) await answer(w, m.mid, "sign", "ann@sample.example", { code: wrong });
      seen.locked = await view(w, m.mid, "ann@sample.example");
      await decide(w, m.mid, m.items[2]!, "That the committee is elected as listed."); seen.stale = await view(w, m.mid, "bob@sample.example");
      const old = links(w); ok(await ask(w, m.mid), 201); // fresh links for the changed result
      seen.replaced = await w.h.call("POST", viewPath(w, m.mid), { token: old["bob@sample.example"]!.token });
      expect((await view(w, m.mid, "bob@sample.example")).json.state).toBe("open"); // the new link for the same person shows the new result
      w.h.clock.now = START + 10 * 86_400_000; seen.expired = await view(w, m.mid, "bob@sample.example"); w.h.clock.now = START;
    }
    {
      const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
      await legacyOpenMotion(w, m); seen.motion_open = await view(w, m.mid, "ann@sample.example");
    }
    const want = { used: MSG.signViewUsed, final: MSG.signViewFinal, locked: MSG.signViewLocked, stale: MSG.signViewStale, replaced: MSG.signViewReplaced, expired: MSG.signViewExpired, motion_open: MSG.signMotionOpenLater };
    for (const [k, text] of Object.entries(want)) {
      const r = seen[k]; expect([k, r.status, r.json.state, r.json.text]).toEqual([k, 200, k, text]);
      expect(r.json.result, k).toBeUndefined(); expect(r.json.fingerprint, k).toBeUndefined();
      expect(r.text.toLowerCase(), k).not.toContain(SECRET); expect(r.text, k).not.toMatch(BAD);
      expect(r.headers.get("cache-control")).toBe("no-store");
    }
    for (const t of Object.values(want)) { expect(t).not.toMatch(/\b(my|mine|your|yours)\b/i); expect(t.endsWith(".")).toBe(true); }
  });

  test("a token that is not a link, or is a link of another meeting or list, is the same plain 'not found' and nothing is learned; bad input; dark; limits", async () => {
    const w = await world({ RETENTION_DAYS: "30" }); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
    const post = (path: string, body: unknown, headers?: Record<string, string>) => w.h.call("POST", path, body, undefined, headers);
    const none = await post(viewPath(w, m.mid), { token: "nonsense" });
    expect(none.status).toBe(404); expect(none.json).toEqual({ error: MSG.signInvalidLink, code: "sign_invalid_link" });
    const t = links(w)["ann@sample.example"]!.token;
    const second = await newList(w.h, { email: "second@sample.example" }); // another list in the same database
    const other = await post(`/api/v/${second.slug}/meetings/${m.mid}/signing/view`, { token: t });
    expect(other.status).toBe(404); // the meeting is not on that list
    ok(await w.h.call("PUT", `/api/lists/${second.sid}/meetings/rules/annual`, { noticeDays: 21, quorumPercent: 0 }, second.jar), 200);
    const m2 = ok(await w.h.call("POST", `/api/lists/${second.sid}/meetings`, { title: "Other list meeting", type: "annual", startsAt: "2026-12-05T18:00", place: "Hall", mode: "in_person" }, second.jar), 201).meeting;
    const cross = await post(`/api/v/${second.slug}/meetings/${m2.id}/signing/view`, { token: t });
    expect(cross.json).toEqual(none.json); expect(cross.status).toBe(404);
    expect((await post(viewPath(w, m.mid), { token: t }, { "cf-connecting-ip": "9.9.9.9" })).status).toBe(200); // the right list still works
    expect((await post(viewPath(w, m.mid), {})).json.code).toBe("bad_input"); expect((await post(viewPath(w, m.mid), { token: "x".repeat(101) })).status).toBe(400);
    expect((await post(viewPath(w, m.mid), { token: 5 })).status).toBe(400);
    expect((await w.h.call("GET", viewPath(w, m.mid) + `?t=${t}`)).status).toBe(404); // a GET (the token in an address) is not a way in
    expect((await w.h.call("POST", viewPath(w, m.mid), { token: t }, undefined, { "x-vl": "0" })).status).toBe(403);
    const big = await w.h.call("POST", viewPath(w, m.mid), { token: t, pad: "x".repeat(5000) }); expect(big.status).toBe(413);
    // per address: 60 an hour, then 429
    let last = 0; for (let i = 0; i < 62; i++) last = (await post(viewPath(w, m.mid), { token: t }, { "cf-connecting-ip": "7.7.7.7" })).status;
    expect(last).toBe(429);
    // dark: nothing answers unless Meetings is on, not even for a real link
    const dark = await makeHarness({}); const d = await dark.call("POST", `/api/v/0123456789abcdef/meetings/x/signing/view`, { token: t });
    expect(d.status).toBe(404);
    // erased list: closed
    ok(await w.h.call("POST", `/api/lists/${w.sid}/erase`, { confirm: "ERASE" }, w.jar), 200);
    expect((await post(viewPath(w, m.mid), { token: t })).status).toBeGreaterThanOrEqual(400);
  });

  test("falsifiability: the same view without the used / stale checks would show the result; the real answer does not (checks come from the service)", async () => {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
    ok(await answer(w, m.mid, "sign", "ann@sample.example"), 200);
    const used = await view(w, m.mid, "ann@sample.example"); expect(used.json.result).toBeUndefined();
    // the other, still-usable link shows it: so a result shown is the doing of the state checks, not of the page
    expect((await view(w, m.mid, "bob@sample.example")).json.result).toBeDefined();
    // a store that forgot the state of a link (planted) would show the result of a used link: the real answer does not
    const proto = D1SignStore.prototype as any; const real = proto.getInvitationByTokenHash;
    proto.getInvitationByTokenHash = async function (h: string) { const i = await real.call(this, h); return i ? { ...i, state: "pending" } : i; };
    try { expect((await view(w, m.mid, "ann@sample.example")).json.state).toBe("open"); } finally { proto.getInvitationByTokenHash = real; }
    expect((await view(w, m.mid, "ann@sample.example")).json.state).toBe("used");
    await decide(w, m.mid, m.items[2]!, "That the committee is elected as listed.");
    expect((await view(w, m.mid, "bob@sample.example")).json.result).toBeUndefined(); // stale
  });
});

describe("MT-8 follow-up: the signer page", () => {
  const html = readFileSync("public/sign/index.html", "utf8"), js = readFileSync("public/assets/sign.js", "utf8"), ui = readFileSync("public/assets/ui.js", "utf8"), steps = readFileSync("public/assets/steps.js", "utf8");
  const textOf = (s: string) => s.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<[^>]*>/g, " ");

  test("the mailed link has a page behind it: the redirect rule sends /sign/<link>/<meeting> to the page, which exists; the link in the mail is that address", async () => {
    expect(readFileSync("public/_redirects", "utf8")).toContain("/sign/*  /sign/index.html  200");
    expect(existsSync("public/sign/index.html")).toBe(true);
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
    const link = new URL(links(w)["ann@sample.example"]!.link);
    expect(link.pathname).toBe(`/sign/${w.slug}/${m.mid}`); expect(link.searchParams.get("t")).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    // the page reads exactly those parts from its address
    expect(js).toContain('location.pathname.split("/")'); expect(js).toContain('get("t")');
  });

  test("page serving headers: the shared rule of public/_headers covers /sign/..., with the strict policy, no referrer, no framing, no sniffing; the page loads nothing from another site", () => {
    const h = readFileSync("public/_headers", "utf8").replace(/\r\n/g, "\n");
    const blocks = h.split(/\n(?=\S)/).map((b) => b.split("\n").map((l) => l.trim()).filter(Boolean));
    const applies = (pattern: string, path: string) => new RegExp("^" + pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$").test(path);
    const path = `/sign/0123456789abcdef/mtg_x`;
    const got: Record<string, string[]> = {};
    for (const [pat, ...lines] of blocks) if (applies(pat!, path) || applies(pat!, "/sign/")) for (const l of lines) { const i = l.indexOf(":"); (got[l.slice(0, i).toLowerCase()] ||= []).push(l.slice(i + 1).trim()); }
    expect(got["referrer-policy"]).toEqual(["no-referrer"]); expect(got["x-frame-options"]).toEqual(["DENY"]); expect(got["x-content-type-options"]).toEqual(["nosniff"]);
    expect(got["content-security-policy"]!.length).toBe(1);
    const csp = got["content-security-policy"]![0]!;
    expect(csp).toContain("default-src 'self'"); expect(csp).toContain("frame-ancestors 'none'"); expect(csp).toContain("base-uri 'none'"); expect(csp).toContain("form-action 'self'");
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-(inline|eval)'/);
    // nothing of another site is used by this page: no address, no font, no analytics, no captcha, no <form action>, no forwarded token
    for (const [name, text] of [["html", html], ["sign.js", js]] as const) { expect(text, name).not.toMatch(/https?:\/\//i); expect(text, name).not.toMatch(/cloudflare|turnstile|googleapis|gstatic|analytics/i); }
    expect(js).not.toMatch(/captcha|window\.open|navigator\.sendBeacon|XMLHttpRequest|localStorage|document\.cookie/);
    expect(js.match(/fetch\(/g)).toBeNull(); expect(html).not.toMatch(/<form/i);
    expect(html).toContain('<meta name="referrer" content="no-referrer">'); expect(html).toContain('name="viewport" content="width=device-width,initial-scale=1"'); expect(html).toContain('name="robots" content="noindex,nofollow"');
    for (const m of html.matchAll(/(?:src|href)="([^"]+)"/g)) expect(/^[/#]/.test(m[1]!), m[1]).toBe(true);
    for (const m of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) expect(existsSync("public" + m[1]), m[1]).toBe(true);
    expect(/<script(?![^>]*\bsrc=)/i.test(html)).toBe(false); expect(/\son[a-z]+\s*=/i.test(html)).toBe(false);
    // the shared script the page uses to call the API sends only to this site's own address, with the CSRF header and no cookie of another site
    expect(ui).toContain('fetch(path, init)'); expect(ui).toContain('credentials: "same-origin"');
    expect(js).toContain("encodeURIComponent(slug)"); expect(js).toMatch(/api\("POST", url\("\/view"\), \{ token \}\)/); // the token goes in the body, never in an address of the API
    expect(js).not.toMatch(/url\([^)]*token/);
  });

  test("the words of the page: no my / mine / your / yours, no tick box, no agree or accept button, the email code confirmation line and the lawyer line come from the server", () => {
    const shown = [...js.matchAll(/(["`])((?:\\.|(?!\1)[^\\\n])*)\1/g)].map((m) => m[2]!).join("\n") + "\n" + textOf(html);
    expect(shown).not.toMatch(/\b(my|mine|your|yours)\b/i);
    expect(js + html).not.toMatch(/checkbox|type="radio"|type: "radio"|<select/i);
    expect(shown).not.toMatch(/\b(agree|accept|consent|I confirm|I understand|binding)\b/i);
    expect(js).toContain('"Sign with this code"'); expect(js).toContain('"Decline instead"'); expect(js).toContain("The reason for declining");
    expect(MSG.signConfirmWords).toMatch(/email code confirmation/); expect(MSG.signConfirmWords).toMatch(/Verify with a local lawyer/);
    expect(js).toContain("wordsLine(v.words)"); // the line is the server's one sentence
    // for a phone: input sizes (44 px high, 16 px or more where typing), a code box for digits, email keyboard
    expect(js).toContain('inputmode: "numeric"'); expect(js).toContain('autocomplete: "one-time-code"'); expect(js).toContain('inputmode: "email"'); expect(js).toContain('autocapitalize: "off"');
    const css = readFileSync("public/assets/app.css", "utf8"); expect(css).toMatch(/input,select\{min-height:44px\}/); expect(css).toMatch(/\.btn\.big\{font-size:17px/);
  });

  test("every address the page calls is a real route, and a mistyped one is not", () => {
    const table = routeTable(); const has = (m: string, p: string) => table.some((r) => r.method === m && r.re.test(p));
    for (const k of ["view", "sign", "decline"]) expect(has("POST", `/api/v/0123456789abcdef/meetings/mtg_1/signing/${k}`), k).toBe(true);
    expect(js).toContain('url("/view")'); expect(js).toContain('url("/" + kind)'); expect(js).toContain("/signing${p}");
    expect(has("POST", "/api/v/0123456789abcdef/meetings/mtg_1/signing/vieww")).toBe(false);
  });

  /** A very small page: enough of the browser for ui.js, steps.js and sign.js to run, so the page is really drawn and really answers (its calls go to the real handler). */
  async function run(search: string, pathname: string, reply: (url: string, body: any) => Promise<{ status: number; json: any }>, extra: Record<string, any> = {}) {
    class N { parent: any = null; }
    class T extends N { constructor(public data: string) { super(); } get textContent() { return this.data; } }
    class E extends N {
      children: N[] = []; attrs: Record<string, string> = {}; listeners: Record<string, Function[]> = {}; className = ""; value = ""; disabled = false; tagName = "";
      get classList() { const s = this; return { add: (c: string) => { s.className = [...new Set((s.className + " " + c).split(" ").filter(Boolean))].join(" "); }, remove: (c: string) => { s.className = s.className.split(" ").filter((x) => x && x !== c).join(" "); }, contains: (c: string) => s.className.split(" ").includes(c) }; }
      setAttribute(k: string, v: string) { this.attrs[k] = v; } getAttribute(k: string) { return this.attrs[k]; } hasAttribute(k: string) { return k in this.attrs; }
      addEventListener(ev: string, fn: Function) { (this.listeners[ev] ||= []).push(fn); }
      append(...k: any[]) { for (const c of k) { c.parent = this; this.children.push(c); } }
      replaceChildren(...k: any[]) { this.children = []; this.append(...k); }
      set textContent(t: string) { this.children = []; this.append(new T(t)); }
      get textContent(): string { return this.children.map((c: any) => c.textContent).join(""); }
      remove() {} scrollIntoView() {} focus() {} closest() { return null; }
    }
    const make = (tag: string) => { const e = new E(); e.tagName = tag; return e; };
    const all = (n: any, out: E[] = []): E[] => { if (n instanceof E) { out.push(n); n.children.forEach((c) => all(c, out)); } return out; };
    const app = make("main"), who = make("div");
    const doc = { createElement: make, createTextNode: (t: string) => new T(t), getElementById: (id: string) => (id === "app" ? app : id === "who" ? who : null), body: make("body") };
    const calls: { url: string; body: any; headers: any }[] = [];
    let pending = 0;
    const fetchStub = async (url: string, init: any) => { const b = init?.body ? JSON.parse(init.body) : undefined; calls.push({ url, body: b, headers: init?.headers }); pending++; const r = await reply(url, b).finally(() => pending--); return { ok: r.status < 400, status: r.status, text: async () => JSON.stringify(r.json) }; };
    const win: any = {};
    const g: any = { window: win, document: doc, Element: E, Node: N, location: { pathname, search, hostname: "x" }, fetch: fetchStub, setTimeout: () => 0, matchMedia: () => ({ matches: false }), console, ...extra };
    Object.assign(win, g);
    for (const src of [ui, steps, js]) new Function(...Object.keys(g), src)(...Object.values(g));
    const settle = async () => { await new Promise((r) => setTimeout(r, 25)); while (pending > 0) await new Promise((r) => setTimeout(r, 10)); await new Promise((r) => setTimeout(r, 25)); };
    await settle();
    const by = (id: string) => all(app).find((e) => e.attrs.id === id)!;
    const fire = async (e: E, ev: string) => { for (const f of e.listeners[ev] ?? []) await f({ preventDefault() {} }); await settle(); };
    return { app, all: () => all(app), calls, by, fire, form: () => all(app).find((e) => e.tagName === "form")! };
  }
  const bridge = (w: W) => async (url: string, b: any) => { const r = await w.h.call("POST", url, b); return { status: r.status, json: r.json }; };

  test("the page really draws the result and answers: it shows the facts, takes the email address and the code, declines with a reason or signs, shows the server's words, and sends the token only in the body to its own API", async () => {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
    const L = links(w); const ann = L["ann@sample.example"]!, bob = L["bob@sample.example"]!;
    const pa = await run("?t=" + ann.token, new URL(ann.link).pathname, bridge(w));
    const text = pa.app.textContent;
    for (const s of ["Annual meeting", "Meeting number 1", "Starts Dec 5, 2026, 6:00 PM UTC+05:30", "Answer before Dec 12, 2026, 6:00 PM UTC+05:30", "That the budget for the year is approved as circulated.", "For 3, against 0, abstain 0. Passed.", MSG.signViewOpen, MSG.signConfirmWords, (await status(w, m.mid)).fingerprint]) expect(text, s).toContain(s);
    expect(pa.calls.length).toBe(1);
    expect(pa.calls[0]).toMatchObject({ url: `/api/v/${w.slug}/meetings/${m.mid}/signing/view`, body: { token: ann.token }, headers: { "x-vl": "1" } });
    expect(pa.calls[0]!.url).not.toContain(ann.token);
    expect(pa.all().filter((e) => e.tagName === "button").map((e) => e.textContent)).toEqual(["Sign with this code", "Decline instead"]);
    expect(pa.all().filter((e) => e.tagName === "input").map((e) => e.attrs.type)).toEqual(["email", "text"]);
    // a wrong code: the server's words and the tries left are shown, nothing is signed
    const wrong = ann.code === "000000" ? "111111" : "000000";
    pa.by("em").value = "ann@sample.example"; pa.by("cd").value = wrong; await pa.fire(pa.form(), "submit");
    expect(pa.app.textContent).toContain(MSG.signWrongCode); expect(pa.app.textContent).toContain("Tries left on this link: 4.");
    // decline: the first press only opens the reason box; no reason is refused by the server; a reason is taken
    pa.by("cd").value = ann.code;
    expect(pa.by("reasonbox").classList.contains("hidden")).toBe(true);
    const callsBefore = pa.calls.length;
    await pa.fire(pa.by("do-decline"), "click"); expect(pa.by("reasonbox").classList.contains("hidden")).toBe(false); expect(pa.calls.length).toBe(callsBefore);
    await pa.fire(pa.by("do-decline"), "click"); expect(pa.app.textContent).toContain(MSG.signNeedReason); expect(q(w.h, "SELECT COUNT(*) AS n FROM mtg_sign_rows")[0].n).toBe(0);
    pa.by("rs").value = "I was not at that part of the meeting."; await pa.fire(pa.by("do-decline"), "click");
    expect(pa.app.textContent).toContain(MSG.signDeclined); expect(pa.form().classList.contains("hidden")).toBe(true);
    expect(q(w.h, "SELECT action FROM mtg_sign_rows").map((r) => r.action)).toEqual(["decline"]);
    expect(pa.calls.at(-1)!.body).toEqual({ token: ann.token, email: "ann@sample.example", code: ann.code, reason: "I was not at that part of the meeting." });
    // sign
    const pb = await run("?t=" + bob.token, new URL(bob.link).pathname, bridge(w));
    pb.by("em").value = " bob@sample.example "; pb.by("cd").value = bob.code; await pb.fire(pb.form(), "submit");
    expect(pb.app.textContent).toContain(MSG.signSigned); expect(q(w.h, "SELECT action FROM mtg_sign_rows").map((r) => r.action)).toEqual(["decline", "sign"]);
    expect(pb.calls.at(-1)!.body).toEqual({ token: bob.token, email: "bob@sample.example", code: bob.code });
    // the used link now shows only the sentence, with the words line
    const again = await run("?t=" + bob.token, new URL(bob.link).pathname, bridge(w));
    expect(again.app.textContent).toContain(MSG.signViewUsed); expect(again.app.textContent).toContain(MSG.signConfirmWords); expect(again.app.textContent).not.toContain("budget");
    expect(again.all().some((e) => e.tagName === "form")).toBe(false);
  });

  test("the page with no token, a made-up token, or a server that is down: a plain sentence and a way to try again; nothing is sent without a token", async () => {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
    const path = `/sign/${w.slug}/${m.mid}`;
    const none = await run("", path, bridge(w)); expect(none.calls.length).toBe(0); expect(none.app.textContent).toContain("This link is not complete.");
    const bad = await run("?t=nonsense", path, bridge(w)); expect(bad.app.textContent).toContain(MSG.signInvalidLink);
    const down = await run("?t=x", path, async () => ({ status: 500, json: { error: "Something went wrong on our side.", code: "internal" } }));
    expect(down.app.textContent).toContain("This page could not be opened just now."); expect(down.all().some((e) => e.tagName === "button" && e.textContent === "Try again")).toBe(true);
  });

  test("the token is taken out of the address once read, a reload in the same tab still works, and if storage fails the address is left as it is", async () => {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
    const ann = links(w)["ann@sample.example"]!; const path = new URL(ann.link).pathname;
    const store = new Map<string, string>(); const seen: string[] = [];
    const ok1 = { sessionStorage: { setItem: (k: string, v: string) => void store.set(k, v), getItem: (k: string) => store.get(k) ?? null }, history: { replaceState: (_s: any, _t: string, u: string) => void seen.push(u) } };
    const first = await run("?t=" + ann.token, path, bridge(w), ok1);
    expect(first.app.textContent).toContain(MSG.signViewOpen); expect(seen).toEqual([path]);
    const reload = await run("", path, bridge(w), ok1); // the same tab, the address now has no token
    expect(reload.calls[0]!.body.token).toBe(ann.token); expect(reload.app.textContent).toContain(MSG.signViewOpen);
    const seen2: string[] = [];
    const broken = { sessionStorage: { setItem: () => { throw new Error("blocked"); }, getItem: () => { throw new Error("blocked"); } }, history: { replaceState: (_s: any, _t: string, u: string) => void seen2.push(u) } };
    const third = await run("?t=" + ann.token, path, bridge(w), broken);
    expect(third.app.textContent).toContain(MSG.signViewOpen); expect(seen2).toEqual([]);
  });
});
