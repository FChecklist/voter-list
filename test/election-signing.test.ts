// Elections, EL-7 (first slice): the declared result is signed by named persons (n of m) before it is declared FINAL. Every clock is fixed (the harness clock).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { outboxText } from "../src/auth";
import { EL } from "../src/election-messages";
import { MSG } from "../src/meeting-messages";
import { AGENT, CO, RO, asMember, at, emailOf, staffUrl, voterUrl } from "./elections-world";
import { SIGNERS, afterWindow, answer, asked, counted, declare, dropTriggers, links, ok, one, q, ruleBody, setRule, signUrl, status, version, view } from "./election-signing-world";

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

describe("the rule and DECLARE", () => {
  test("no rule: DECLARE declares at once, exactly as before; nothing of signing shows anywhere", async () => {
    const w = await counted(); afterWindow(w);
    const d = await declare(w); expect(d.status).toBe(200); expect(d.json.declared).toBe(true); expect(d.json.signing).toBeUndefined();
    expect(one(w, "SELECT status FROM el_elections").status).toBe("declared");
    expect(JSON.parse(one(w, "SELECT signoff_json FROM el_elections").signoff_json).by).toBe("inspector of elections");
    expect(q(w, "SELECT COUNT(*) AS n FROM el_sign_requests")[0].n).toBe(0);
    expect((await w.h.call("GET", staffUrl(w), undefined, w.jar)).json.signing).toBeUndefined();
    expect((await w.h.call("GET", voterUrl(w, "/report"))).json.signing).toBeUndefined();
    expect((await w.h.call("GET", staffUrl(w, "/signing"), undefined, w.jar)).json).toEqual({ signing: null });
  });

  test("with a rule: DECLARE asks the signers; the election stays counted, nothing is public, 3 links are mailed, no email address or code is in any answer", async () => {
    const w = await counted(); afterWindow(w);
    const r = ok(await setRule(w), 200);
    expect(r.rule).toEqual({ threshold: 2, signers: 3, windowHours: 48 }); expect(r.words).toBe(MSG.signConfirmWords);
    const d = await declare(w); expect(d.status).toBe(200);
    expect(d.json).toMatchObject({ declared: false, mailed: 3, notMailed: 0, text: EL.signAsked, signing: { asked: true, state: "open", threshold: 2, askedCount: 3, counts: { signed: 0, declined: 0, waiting: 3, paused: 0 } } });
    expect(one(w, "SELECT status, declared_at FROM el_elections")).toEqual({ status: "counted", declared_at: null });
    expect((await w.h.call("GET", voterUrl(w, "/results"))).json.code).toBe("results_locked");
    expect(Object.keys(links(w)).sort()).toEqual(SIGNERS);
    for (const t of [JSON.stringify(r), JSON.stringify(d.json), JSON.stringify(await status(w)), (await w.h.call("GET", staffUrl(w), undefined, w.jar)).text]) {
      expect(t).not.toMatch(EMAIL.source.replace(/\[A-Za-z0-9\.-\]\+\\\./, "sample\\.")); // no signer email address
      for (const s of SIGNERS) expect(t).not.toContain(s);
      for (const l of Object.values(links(w))) { expect(t).not.toContain(l.token); expect(t).not.toContain(l.code === "000000" ? "#" : `"${l.code}"`); }
    }
    expect((await status(w)).signers.map((s: any) => s.label)).toEqual(["Signer 1", "Signer 2", "Signer 3"]);
    // the signed log and the public trail carry no email address, link or code
    for (const row of q(w, "SELECT entry_json FROM audit_entries WHERE type LIKE 'election.sign%' OR type = 'election.declared'")) for (const s of SIGNERS) expect(row.entry_json).not.toContain(s);
    expect(q(w, "SELECT type FROM audit_entries WHERE type = 'election.sign_asked'").length).toBe(1);
    expect(q(w, "SELECT summary FROM el_events WHERE type = 'election.sign_asked'")[0].summary).toMatch(/asked 3 people.*2 are needed/);
  });

  test("the existing checks still come first: the challenge time, an open challenge, only the inspector of elections, the typed word", async () => {
    const w = await counted(); ok(await setRule(w), 200);
    const ro = await asMember(w, RO);
    expect((await declare(w, ro)).json.code).toBe("challenge_window");
    expect((await w.h.call("POST", voterUrl(w, "/declare"), {}, ro)).json.code).toBe("confirm");
    afterWindow(w);
    expect((await declare(w, await asMember(w, AGENT))).status).toBe(403); expect((await declare(w, await asMember(w, emailOf(0)))).status).toBe(403);
    expect(q(w, "SELECT COUNT(*) AS n FROM el_sign_requests")[0].n).toBe(0); expect(q(w, "SELECT COUNT(*) AS n FROM mail_outbox WHERE kind = 'sign-invite'")[0].n).toBe(0);
  });

  test("the rule: only the Organizer, a proper list, a threshold from 1 to the list, hours from 1 to 720; not for another list; wrong words are refused with plain sentences", async () => {
    const w = await counted();
    expect((await setRule(w, {}, w.coJar)).status).toBe(403); expect((await w.h.call("PUT", staffUrl(w, "/signing-rule"), ruleBody(), {})).status).toBe(401);
    expect((await setRule(w, { signers: [] })).json.code).toBe("bad_signers"); expect((await setRule(w, { signers: ["nope"] })).json.code).toBe("bad_signers");
    expect((await setRule(w, { signers: ["a@sample.example", "A@sample.example"] })).json.code).toBe("bad_signers");
    expect((await setRule(w, { signers: Array.from({ length: 11 }, (_, i) => `p${i}@sample.example`) })).json.code).toBe("bad_signers");
    for (const t of [0, 4, 1.5, "2", null]) expect((await setRule(w, { threshold: t })).json.code, String(t)).toBe("bad_number");
    for (const h of [0, 721, 2.5, "9"]) expect((await setRule(w, { windowHours: h })).json.code, String(h)).toBe("bad_number");
    expect(q(w, "SELECT COUNT(*) AS n FROM el_sign_rules")[0].n).toBe(0);
    ok(await setRule(w, { threshold: 3 }), 200); ok(await setRule(w, { threshold: 1, signers: [SIGNERS[0]] }), 200); // replaced
    expect(q(w, "SELECT threshold, signer_count FROM el_sign_rules")).toEqual([{ threshold: 1, signer_count: 1 }]);
    expect(q(w, "SELECT type FROM audit_entries WHERE type = 'election.sign_rule_set'").length).toBe(2);
    expect((await w.h.call("PUT", `/api/lists/${w.sid}/elections/nope/signing-rule`, ruleBody(), w.jar)).status).toBe(404);
  });
});

describe("signing, FINAL and the declaration", () => {
  test("two of three sign: the first leaves it open, the second declares in the same step; the public result, the report and the trail show it, with no email address", async () => {
    const w = await asked(); const t0 = w.h.clock.now;
    const v = await view(w, SIGNERS[0]!); expect(v.status).toBe(200); expect(v.json.state).toBe("open");
    const a1 = await answer(w, "sign", SIGNERS[0]!); expect(a1.status).toBe(200); expect(a1.json).toMatchObject({ ok: true, final: false, status: "OPEN", words: MSG.signConfirmWords });
    expect(one(w, "SELECT status FROM el_elections").status).toBe("counted"); expect((await w.h.call("GET", voterUrl(w, "/results"))).json.code).toBe("results_locked");
    w.h.clock.now = t0 + 60_000;
    const a2 = await answer(w, "sign", SIGNERS[1]!); expect(a2.status).toBe(200); expect(a2.json).toMatchObject({ ok: true, final: true, status: "FINAL" });
    expect(one(w, "SELECT status, declared_at FROM el_elections")).toEqual({ status: "declared", declared_at: t0 + 60_000 });
    const res = ok(await w.h.call("GET", voterUrl(w, "/results")), 200);
    expect(res.signoff).toMatchObject({ by: "signatures", signed: 2, asked: 3, at: t0 + 60_000 }); expect(res.signoff.fingerprint).toBe(one(w, "SELECT fingerprint FROM el_sign_requests").fingerprint);
    const rep = ok(await w.h.call("GET", voterUrl(w, "/report")), 200);
    expect(rep.signing).toMatchObject({ state: "final", final: true, threshold: 2, counts: { signed: 2, declined: 0, waiting: 1 } }); expect(rep.signing.verification.ok).toBe(true);
    expect(JSON.stringify(rep)).not.toMatch(/sample\.example/); // no email address of a signer (and none of a voter) anywhere in the report
    expect(rep.trail.map((e: any) => e.type)).toEqual(expect.arrayContaining(["election.sign_rule_set", "election.sign_asked", "election.signed", "election.declared"]));
    expect(q(w, "SELECT type FROM audit_entries WHERE type IN ('election.signed', 'election.declared') ORDER BY seq").map((r) => r.type)).toEqual(["election.signed", "election.declared"]);
    expect(q(w, "SELECT COUNT(*) AS n FROM el_events WHERE type = 'election.declared'")[0].n).toBe(1);
    // the third link: closed, thanked, nothing more to do; no further declaration, no second signoff
    expect((await answer(w, "sign", SIGNERS[2]!)).json.code).toBe("sign_request_final");
    expect((await declare(w)).json.code).toBe("declared");
    expect(q(w, "SELECT COUNT(*) AS n FROM el_sign_rows")[0].n).toBe(2);
  });

  test("a decline with a reason is taken and does not count; when too many decline the request cannot reach the number and DECLARE can ask again with fresh links", async () => {
    const w = await asked(); const t0 = w.h.clock.now;
    expect((await answer(w, "decline", SIGNERS[0]!, { reason: "" })).json.code).toBe("reason_needed");
    const d1 = await answer(w, "decline", SIGNERS[0]!); expect(d1.status).toBe(200); expect(d1.json.text).toBe(MSG.signDeclined);
    expect((await status(w)).state).toBe("open");
    ok(await answer(w, "decline", SIGNERS[1]!), 200);
    const st = await status(w); expect(st).toMatchObject({ state: "cannot_reach", counts: { signed: 0, declined: 2 } }); expect(st.signers[0].reason).toBe("The totals do not match the paper sheet.");
    expect(one(w, "SELECT status FROM el_elections").status).toBe("counted");
    // asked again: the old request is replaced, three fresh links
    w.h.clock.now = t0 + 3_600_000; w.h.raw.exec("DELETE FROM mail_outbox WHERE kind = 'sign-invite'");
    const d = await declare(w); expect(d.status).toBe(200); expect(d.json.replacedEarlier).toBe(true);
    expect(q(w, "SELECT COUNT(*) AS n FROM el_sign_requests WHERE superseded_at IS NULL")[0].n).toBe(1);
    ok(await answer(w, "sign", SIGNERS[0]!), 200); expect((await answer(w, "sign", SIGNERS[1]!)).json.final).toBe(true);
    expect(one(w, "SELECT status FROM el_elections").status).toBe("declared");
  });

  test("DECLARE again before anyone has answered sends fresh links (the old ones stop); once someone has signed it is refused (409), and so is a change of the rule", async () => {
    const w = await asked(); const old = links(w)[SIGNERS[0]!]!;
    w.h.raw.exec("DELETE FROM mail_outbox WHERE kind = 'sign-invite'");
    const d = await declare(w); expect(d.status).toBe(200); expect(d.json.replacedEarlier).toBe(true);
    expect((await w.h.call("POST", signUrl(w, "sign"), { token: old.token, code: old.code, email: SIGNERS[0] })).json.code).toBe("sign_replaced");
    expect((await w.h.call("POST", signUrl(w, "view"), { token: old.token })).json).toMatchObject({ state: "replaced" });
    ok(await answer(w, "sign", SIGNERS[0]!), 200);
    expect((await declare(w)).json.code).toBe("already_asked");
    expect((await setRule(w, { threshold: 1 })).json.code).toBe("sign_rule_locked");
    expect(q(w, "SELECT threshold FROM el_sign_rules")[0].threshold).toBe(2);
  });
  test("the rule can be replaced while the request has no answer (the request is replaced with it), and not after the result is declared or the election is cancelled", async () => {
    const w = await asked(); ok(await setRule(w, { threshold: 3 }), 200);
    expect(q(w, "SELECT COUNT(*) AS n FROM el_sign_requests WHERE superseded_at IS NULL")[0].n).toBe(0); expect(q(w, "SELECT COUNT(*) AS n FROM el_sign_requests")[0].n).toBe(1);
    w.h.raw.exec("DELETE FROM mail_outbox WHERE kind = 'sign-invite'"); ok(await declare(w), 200);
    ok(await answer(w, "sign", SIGNERS[0]!), 200); ok(await answer(w, "sign", SIGNERS[1]!), 200); expect((await answer(w, "sign", SIGNERS[2]!)).json.final).toBe(true);
    expect((await setRule(w, { threshold: 1 })).json.code).toBe("sign_rule_locked");
  });
});
