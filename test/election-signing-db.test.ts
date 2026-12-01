// Elections, EL-7: what the DATABASE holds whatever the code does (version counter, refusals, freeze after FINAL), races between a change of the result and a signature, secrecy, other lists, erasing, and the signer's page.
// Each trigger is shown to be the one that refuses: it is dropped and the refused thing then goes in (falsifiable). Every clock is fixed (the harness clock).
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { EL } from "../src/election-messages";
import { MSG } from "../src/meeting-messages";
import { OFFICIALS, RO, SCHED, asMember, at, base, closeAndCount, draft, emailOf, standardVotes, staffUrl, toVoting, voterUrl, type World } from "./elections-world";
import { outboxText } from "../src/auth";
import { SIGNERS, afterWindow, answer, asked, counted, declare, dropTriggers, links, ok, one, q, ruleBody, setRule, signUrl, status, version, view } from "./election-signing-world";
import { runPage } from "./signer-page-run";
import { newList } from "./harness";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MIG = readFileSync("migrations/0029_election_signing.sql", "utf8");
const refused = (fn: () => unknown, re: RegExp) => { let msg = ""; try { fn(); } catch (e) { msg = String((e as Error).message); } expect(msg, "should be refused").toMatch(re); };
const raw = (w: World, sql: string, ...a: unknown[]) => w.h.raw.query(sql).run(...(a as never[]));
const post1 = (w: World) => w.posts[0]!.id;
const recountRow = (w: World, no = 2) => raw(w, "INSERT INTO el_counts (election_id, count_no, kind, reason, paper_json, result_json, fingerprint, reconciled, counted_by, counted_at, audit_seq) SELECT election_id, ?, 'recount', 'x', paper_json, result_json, fingerprint, 1, counted_by, counted_at, audit_seq FROM el_counts WHERE count_no = 1", no);
/** The answer of a signer written straight into the table, as a writer that is not this code would do it (the link is marked used first, as the library does). */
function rawSign(w: World, who: string, action: "sign" | "decline" = "sign") {
  const rq = one(w, "SELECT * FROM el_sign_requests WHERE superseded_at IS NULL");
  raw(w, "UPDATE el_sign_invitations SET state = ? WHERE person = ? AND request_id = ?", action === "sign" ? "used" : "declined", who, rq.id);
  raw(w, "INSERT INTO el_sign_rows (request_id, society_id, seq, action, person, at, doc_fingerprint, code_proof, prev_hash, hash) VALUES (?, ?, ?, ?, ?, '2026-11-21T18:10:00.000Z', ?, 'p', ?, ?)", rq.id, rq.society_id, rq.row_count, action, who, rq.fingerprint, rq.head_hash, "h" + rq.row_count);
}

describe("the version counter: one trigger for every input of the fingerprint, each proven", () => {
  type Mut = { name: string; trig: string; old?: string[]; prep?: (w: World, i: number) => void; run: (w: World, i: number) => void };
  const nom = (w: World, i: number) => raw(w, "INSERT INTO el_nominations (id, election_id, post_id, roll_row_id, email, name, unit, proposer_roll_id, seconder_roll_id, declaration, submitted_at) VALUES (?, ?, ?, ?, ?, 'Late Person', 'Z-1', 1, 2, 'I am willing to serve.', 1)", "nx" + i, w.eid, post1(w), 9000 + i, "late" + i + "@sample.example");
  const chal = (w: World, i: number) => raw(w, "INSERT INTO el_challenges (election_id, n, roll_row_id, text, filed_at) VALUES (?, ?, 1, 'A question about the count.', 1)", w.eid, 50 + i);
  const post = (w: World, i: number) => raw(w, "INSERT INTO el_posts (id, election_id, n, title, seats, max_votes) SELECT ?, ?, MAX(n) + 1, 'Extra post', 1, 1 FROM el_posts WHERE election_id = ?", "px" + i, w.eid, w.eid);
  const ballot = (w: World, i: number) => raw(w, "INSERT INTO el_ballots (id, election_id, post_id, weight_milli, sealed) VALUES (?, ?, ?, 1000, 'x')", "bx" + i, w.eid, post1(w));
  const voted = (w: World, i: number) => raw(w, "INSERT INTO el_voted (election_id, roll_row_id, channel, by_pid, voted_at) VALUES (?, ?, 'online', 'p', '2026-11-20')", w.eid, 8000 + i);
  const proxy = (w: World, i: number) => raw(w, "INSERT INTO el_proxy_voted (election_id, roll_row_id, proxy_id, by_pid, voted_at) VALUES (?, ?, ?, 'p', '2026-11-20')", w.eid, 7000 + i, "pr" + i);
  const receipt = (w: World, i: number) => raw(w, "INSERT INTO el_receipts (election_id, receipt_hash) VALUES (?, ?)", w.eid, "rc" + i);
  const MUTS: Mut[] = [
    { name: "election: a list fingerprint", trig: "trg_el_sign_v_elections", run: (w) => { raw(w, "UPDATE el_elections SET roll_voters = roll_voters + 1"); } },
    { name: "election: title", trig: "trg_el_sign_v_elections", old: ["trg_el_rules_frozen"], run: (w, i) => { raw(w, "UPDATE el_elections SET title = ?", "Changed title " + i); } },
    { name: "count: insert", trig: "trg_el_sign_v_counts_ins", run: (w, i) => { recountRow(w, 100 + i); } },
    { name: "count: update", trig: "trg_el_sign_v_counts_upd", old: ["trg_el_counts_no_update"], run: (w, i) => { raw(w, "UPDATE el_counts SET reason = ? WHERE count_no = 1", "r" + i); } },
    { name: "count: delete", trig: "trg_el_sign_v_counts_del", old: ["trg_el_counts_no_delete"], prep: (w, i) => { recountRow(w, 100 + i); }, run: (w, i) => { raw(w, "DELETE FROM el_counts WHERE count_no = ?", 100 + i); } },
    { name: "post: insert", trig: "trg_el_sign_v_posts_ins", old: ["trg_el_posts_frozen_i"], run: (w, i) => { post(w, i); } },
    { name: "post: update", trig: "trg_el_sign_v_posts_upd", old: ["trg_el_posts_frozen_u"], run: (w, i) => { raw(w, "UPDATE el_posts SET title = ? WHERE n = 1", "Title " + i); } },
    { name: "post: delete", trig: "trg_el_sign_v_posts_del", old: ["trg_el_posts_frozen_d"], prep: (w, i) => { post(w, i); }, run: (w, i) => { raw(w, "DELETE FROM el_posts WHERE id = ?", "px" + i); } },
    { name: "nomination: insert", trig: "trg_el_sign_v_noms_ins", run: (w, i) => { nom(w, i); } },
    { name: "nomination: update", trig: "trg_el_sign_v_noms_upd", prep: (w, i) => { nom(w, i); }, run: (w, i) => { raw(w, "UPDATE el_nominations SET decision_reason = ? WHERE id = ?", "reason " + i, "nx" + i); } },
    { name: "nomination: delete", trig: "trg_el_sign_v_noms_del", old: ["trg_el_nominations_no_delete"], prep: (w, i) => { nom(w, i); }, run: (w, i) => { raw(w, "DELETE FROM el_nominations WHERE id = ?", "nx" + i); } },
    { name: "challenge: insert", trig: "trg_el_sign_v_chal_ins", run: (w, i) => { chal(w, i); } },
    { name: "challenge: update", trig: "trg_el_sign_v_chal_upd", prep: (w, i) => { chal(w, i); }, run: (w, i) => { raw(w, "UPDATE el_challenges SET status = 'answered', answer = 'Answered.', answered_at = 2 WHERE n = ?", 50 + i); } },
    { name: "challenge: delete", trig: "trg_el_sign_v_chal_del", old: ["trg_el_challenges_no_delete"], prep: (w, i) => { chal(w, i); }, run: (w, i) => { raw(w, "DELETE FROM el_challenges WHERE n = ?", 50 + i); } },
    { name: "ballot: insert after the close", trig: "trg_el_sign_v_ballots_ins", run: (w, i) => { ballot(w, i); } },
    { name: "ballot: delete", trig: "trg_el_sign_v_ballots_del", old: ["trg_el_ballots_no_delete"], prep: (w, i) => { ballot(w, i); }, run: (w, i) => { raw(w, "DELETE FROM el_ballots WHERE id = ?", "bx" + i); } },
    { name: "register: insert after the close", trig: "trg_el_sign_v_voted_ins", run: (w, i) => { voted(w, i); } },
    { name: "register: delete", trig: "trg_el_sign_v_voted_del", old: ["trg_el_voted_no_delete"], prep: (w, i) => { voted(w, i); }, run: (w, i) => { raw(w, "DELETE FROM el_voted WHERE roll_row_id = ?", 8000 + i); } },
    { name: "proxy register: insert after the close", trig: "trg_el_sign_v_proxy_ins", run: (w, i) => { proxy(w, i); } },
    { name: "proxy register: delete", trig: "trg_el_sign_v_proxy_del", old: ["trg_el_proxy_voted_no_delete"], prep: (w, i) => { proxy(w, i); }, run: (w, i) => { raw(w, "DELETE FROM el_proxy_voted WHERE roll_row_id = ?", 7000 + i); } },
    { name: "receipt: insert after the close", trig: "trg_el_sign_v_receipts_ins", run: (w, i) => { receipt(w, i); } },
    { name: "receipt: delete", trig: "trg_el_sign_v_receipts_del", old: ["trg_el_receipts_no_delete"], prep: (w, i) => { receipt(w, i); }, run: (w, i) => { raw(w, "DELETE FROM el_receipts WHERE receipt_hash = ?", "rc" + i); } },
  ];
  test("the triggers of the migration are exactly the ones listed here (a new one needs a row in this table)", () => {
    const inMigration = [...MIG.matchAll(/CREATE TRIGGER (trg_el_sign_v_\w+)/g)].map((m) => m[1]!);
    expect(new Set(inMigration).size).toBe(inMigration.length); expect(inMigration.length).toBe(21);
    expect([...new Set(MUTS.map((m) => m.trig))].sort()).toEqual([...inMigration].sort());
  });
  test("every change moves the version by exactly one; with that change's own trigger dropped the version does not move (so that trigger is what bumps it)", async () => {
    const w = await counted(); const dropped = new Set<string>(); let n = 0;
    for (const m of MUTS) { // the older append-only locks are dropped only to let a direct writer reach the table: the database refuses these changes on its own, and the version counter is for the writer that gets past them
      const old = (m.old ?? []).filter((t) => !dropped.has(t)); dropTriggers(w, ...old); old.forEach((t) => dropped.add(t));
      const i = ++n; m.prep?.(w, i); const before = version(w); m.run(w, i);
      expect(version(w) - before, m.name).toBe(1);
    }
    for (const trig of new Set(MUTS.map((m) => m.trig))) {
      const m = MUTS.filter((x) => x.trig === trig).at(-1)!;
      dropTriggers(w, trig);
      const i = ++n; m.prep?.(w, i); const before = version(w); m.run(w, i);
      expect(version(w) - before, m.name + ", own trigger dropped").toBe(0);
    }
  });
  test("what is not an input does not move it: the last step to 'declared', the public trail, the schedule, the rules of the signing", async () => {
    const w = await counted(); afterWindow(w); const v0 = version(w);
    raw(w, "UPDATE el_elections SET closed_at = closed_at + 1, notice_at = notice_at + 1");
    raw(w, "INSERT INTO el_events (election_id, n, ts, type, role, summary, audit_seq) VALUES (?, 999, 1, 't', 'r', 's', 1)", w.eid);
    ok(await setRule(w), 200); expect((await declare(w)).status).toBe(200);
    expect(version(w)).toBe(v0);
    ok(await answer(w, "sign", SIGNERS[0]!), 200); ok(await answer(w, "sign", SIGNERS[1]!), 200);
    expect(one(w, "SELECT status FROM el_elections").status).toBe("declared"); expect(version(w)).toBe(v0); // declaring itself is not a change of what was declared
  });
});

describe("the database refuses, whoever writes (each refusal is that trigger's: drop it and the thing goes in)", () => {
  test("a signature for a result that changed since the request is refused, and so is the FINAL mark; each of the two locks refuses on its own (control: the same row goes in while nothing changed)", async () => {
    const c = await asked({ threshold: 1 }); rawSign(c, SIGNERS[0]!); expect(q(c, "SELECT COUNT(*) AS n FROM el_sign_rows")[0].n).toBe(1); // control
    for (const [first, second, why] of [["trg_el_sign_rows_counted", "trg_el_sign_rows_version", /the result changed since this request was made: the signature is refused/], ["trg_el_sign_rows_version", "trg_el_sign_rows_counted", /counting is not finished or not agreed: the signature is refused/]] as const) {
      const w = await asked({ threshold: 1 }); recountRow(w); // the result changed: a newer count, and the version moved
      dropTriggers(w, first); refused(() => rawSign(w, SIGNERS[0]!), why); // the other lock refuses alone
      dropTriggers(w, second); rawSign(w, SIGNERS[0]!); expect(q(w, "SELECT COUNT(*) AS n FROM el_sign_rows")[0].n).toBe(1); // with both gone it goes in
      // the FINAL mark: the row is in, the head moves, and the mark is refused by each of its two locks on its own
      const rq = one(w, "SELECT * FROM el_sign_requests");
      const fin = () => raw(w, "UPDATE el_sign_requests SET status = 'FINAL', row_count = row_count + 1, head_hash = 'next' WHERE id = ?", rq.id);
      const [f1, f2, fwhy] = first === "trg_el_sign_rows_counted" ? ["trg_el_sign_requests_final_state", "trg_el_sign_requests_final_version", /the result changed since this request was made: it cannot become final/] as const : ["trg_el_sign_requests_final_version", "trg_el_sign_requests_final_state", /counting is not finished or not agreed: the result cannot become final/] as const;
      dropTriggers(w, f1); refused(fin, fwhy); dropTriggers(w, f2); fin(); expect(one(w, "SELECT status FROM el_sign_requests").status).toBe("FINAL");
    }
  });

  test("counting not finished or not agreed: no request while the election is only closed, or the count did not reconcile; no signature or FINAL with a challenge open or a newer count; none after a cancel", async () => {
    // closed, not counted
    const b = await base({ voters: 8 }).then((x) => draft(x)); await toVoting(b); await standardVotes(b);
    b.h.clock.now = at("2026-11-20T18:05"); expect((await b.h.call("GET", staffUrl(b), undefined, b.jar)).json.status).toBe("closed");
    ok(await setRule(b), 200);
    const req = (w: World) => raw(w, "INSERT INTO el_sign_requests (id, society_id, election_id, count_no, title, fingerprint, result_version, threshold, signer_count, deadline_at, status, head_hash, row_count, created_by, created_at) VALUES ('r1', ?, ?, 1, 'Result', ?, ?, 2, 3, 9, 'OPEN', 'g', 0, 'p', 1)", one(w, "SELECT society_id FROM el_elections").society_id, w.eid, "a".repeat(64), version(w));
    refused(() => req(b), /counting is not finished or not agreed: the result cannot be asked for signing/);
    dropTriggers(b, "trg_el_sign_requests_counted"); req(b); expect(q(b, "SELECT COUNT(*) AS n FROM el_sign_requests")[0].n).toBe(1);
    // a count that did not reconcile (a stray ballot in the box before the count): DECLARE says the box does not match, and the database would not take a request either
    const u = await base({ voters: 8 }).then((x) => draft(x)); await toVoting(u); await standardVotes(u);
    u.h.clock.now = at("2026-11-20T18:05"); await u.h.call("GET", staffUrl(u), undefined, u.jar);
    raw(u, "INSERT INTO el_ballots (id, election_id, post_id, weight_milli, sealed) VALUES ('stray', ?, ?, 1000, 'x')", u.eid, post1(u));
    expect((await u.h.call("POST", voterUrl(u, "/count"), {}, await asMember(u, RO))).json.reconciled).toBe(false);
    afterWindow(u); ok(await setRule(u), 200);
    const d = await declare(u); expect(d.json.code).toBe("mismatch"); expect(q(u, "SELECT COUNT(*) AS n FROM el_sign_requests")[0].n).toBe(0); expect(q(u, "SELECT COUNT(*) AS n FROM mail_outbox WHERE kind = 'sign-invite'")[0].n).toBe(0);
    refused(() => req(u), /counting is not finished or not agreed/);
    // a challenge opens after the request: the signature is refused by the version trigger and, with it gone, by the counting trigger; the code says "stale"
    const w = await asked({ threshold: 1 });
    raw(w, "INSERT INTO el_challenges (election_id, n, roll_row_id, text, filed_at) VALUES (?, 1, 1, 'A question about the count.', 1)", w.eid);
    expect((await answer(w, "sign", SIGNERS[0]!)).json.code).toBe("sign_stale");
    refused(() => rawSign(w, SIGNERS[0]!), /(result changed since this request was made|counting is not finished or not agreed)/);
    dropTriggers(w, "trg_el_sign_rows_version");
    refused(() => rawSign(w, SIGNERS[0]!), /counting is not finished or not agreed: the signature is refused/); // the open challenge, the counting lock alone
    raw(w, "UPDATE el_challenges SET status = 'answered', answer = 'The count was checked.', answered_at = 2"); // answered: the counting lock now agrees, so the row goes in (the open challenge was the only reason)
    rawSign(w, SIGNERS[0]!); expect(q(w, "SELECT COUNT(*) AS n FROM el_sign_rows")[0].n).toBe(1);
  });
});

/** Counted, a challenge filed and answered, the rule set, DECLARE typed, two of three signed: declared, FINAL. */
async function finalWorld(env?: Record<string, string>) {
  const w = await counted({ env }); const t0 = w.h.clock.now;
  expect((await w.h.call("POST", voterUrl(w, "/challenges"), { text: "Please check the president count once more." }, await asMember(w, emailOf(2)))).status).toBe(201);
  expect((await w.h.call("POST", voterUrl(w, "/challenges/1/answer"), { answer: "The president count was checked and is the same." }, await asMember(w, RO))).status).toBe(200);
  afterWindow(w); ok(await setRule(w), 200); expect((await declare(w)).status).toBe(200);
  ok(await answer(w, "sign", SIGNERS[0]!), 200); expect((await answer(w, "sign", SIGNERS[1]!)).json.final).toBe(true);
  expect(one(w, "SELECT status FROM el_elections").status).toBe("declared"); void t0;
  return w;
}

describe("a rule means the election is declared only through signing; and after FINAL nothing that feeds the result can change", () => {
  test("a direct change of the stage to 'declared' is refused while a rule stands and no request is FINAL; without a rule it is as it always was", async () => {
    const w = await asked(); const go = () => raw(w, "UPDATE el_elections SET status = 'declared', declared_at = 1");
    refused(go, /signing rule, so the result is declared only when enough people have signed/);
    dropTriggers(w, "trg_el_sign_declare_needs_final"); go(); expect(one(w, "SELECT status FROM el_elections").status).toBe("declared"); // without the lock the result is declared with nobody having signed
    const n = await counted(); afterWindow(n); raw(n, "UPDATE el_elections SET status = 'declared', declared_at = 1"); expect(one(n, "SELECT status FROM el_elections").status).toBe("declared"); // no rule: unchanged
    // a rule that exists but whose request is still open: the same refusal
    const o = await counted(); afterWindow(o); ok(await setRule(o), 200); refused(() => raw(o, "UPDATE el_elections SET status = 'declared'"), /signing rule/);
  });

  const nomRow = (w: World) => raw(w, "INSERT INTO el_nominations (id, election_id, post_id, roll_row_id, email, name, unit, proposer_roll_id, seconder_roll_id, declaration, submitted_at) VALUES ('nz', ?, ?, 9999, 'late@sample.example', 'Late Person', 'Z-1', 1, 2, 'I am willing to serve.', 1)", w.eid, post1(w));
  const FROZEN: Array<[string, string, string[], (w: World) => void]> = [
    ["a count", "trg_el_sign_final_counts_ins", [], (w) => recountRow(w, 77)],
    ["a post: insert", "trg_el_sign_final_posts_ins", ["trg_el_posts_frozen_i"], (w) => raw(w, "INSERT INTO el_posts (id, election_id, n, title, seats, max_votes) VALUES ('pz', ?, 9, 'Extra', 1, 1)", w.eid)],
    ["a post: update", "trg_el_sign_final_posts_upd", ["trg_el_posts_frozen_u"], (w) => raw(w, "UPDATE el_posts SET title = 'Changed' WHERE n = 1")],
    ["a nomination: insert", "trg_el_sign_final_noms_ins", [], nomRow],
    ["a nomination: update", "trg_el_sign_final_noms_upd", [], (w) => raw(w, "UPDATE el_nominations SET decision_reason = 'changed'")],
    ["a challenge: insert", "trg_el_sign_final_chal_ins", [], (w) => raw(w, "INSERT INTO el_challenges (election_id, n, roll_row_id, text, filed_at) VALUES (?, 60, 1, 'A question after the result.', 1)", w.eid)],
    ["a challenge: update", "trg_el_sign_final_chal_upd", ["trg_el_challenges_rewrite"], (w) => raw(w, "UPDATE el_challenges SET answer = 'A changed answer.' WHERE n = 1")],
    ["a ballot", "trg_el_sign_final_ballots_ins", [], (w) => raw(w, "INSERT INTO el_ballots (id, election_id, post_id, weight_milli, sealed) VALUES ('bz', ?, ?, 1000, 'x')", w.eid, post1(w))],
    ["a register line", "trg_el_sign_final_voted_ins", [], (w) => raw(w, "INSERT INTO el_voted (election_id, roll_row_id, channel, by_pid, voted_at) VALUES (?, 9001, 'online', 'p', '2026-11-20')", w.eid)],
    ["a proxy register line", "trg_el_sign_final_proxy_ins", [], (w) => raw(w, "INSERT INTO el_proxy_voted (election_id, roll_row_id, proxy_id, by_pid, voted_at) VALUES (?, 9002, 'pz', 'p', '2026-11-20')", w.eid)],
    ["a receipt", "trg_el_sign_final_receipts_ins", [], (w) => raw(w, "INSERT INTO el_receipts (election_id, receipt_hash) VALUES (?, 'rz')", w.eid)],
    ["the election's own fields", "trg_el_sign_final_elections_upd", [], (w) => raw(w, "UPDATE el_elections SET roll_voters = roll_voters + 1")],
  ];
  test("after FINAL every input is frozen (list: counts, posts, nominations, challenges, ballots, register, proxy register, receipts, the election's fields); each lock is shown by dropping it", async () => {
    const w = await finalWorld();
    const v = version(w);
    for (const [name, trig, old, run] of FROZEN) {
      refused(() => run(w), /./); // refused whatever the reason (an older lock may say it first)
      dropTriggers(w, ...old);
      refused(() => run(w), /signed and final: it is immutable/);
      dropTriggers(w, trig); run(w); // without this lock the change goes in
      void name;
    }
    expect(version(w)).toBeGreaterThan(v); // and now the counter has moved: the thing that was signed is no longer the thing in the tables
    expect((await status(w)).mismatch).toBe(true); expect((await status(w)).state).toBe("mismatch"); // a request marked FINAL for a result that is not the one in front of us is never shown as final
  });
  test("the request, its rows and the rule are frozen after FINAL; nothing is ever deleted outside an erase", async () => {
    const w = await finalWorld(); const rq = one(w, "SELECT * FROM el_sign_requests");
    refused(() => raw(w, "UPDATE el_sign_requests SET fingerprint = ? WHERE id = ?", "b".repeat(64), rq.id), /immutable once final/);
    refused(() => raw(w, "UPDATE el_sign_requests SET superseded_at = 1 WHERE id = ?", rq.id), /immutable once final/);
    refused(() => raw(w, "UPDATE el_sign_rows SET person = 'x'"), /append-only/); refused(() => raw(w, "DELETE FROM el_sign_rows"), /append-only/);
    refused(() => raw(w, "DELETE FROM el_sign_requests"), /append-only/); refused(() => raw(w, "DELETE FROM el_sign_invitations"), /append-only/); refused(() => raw(w, "DELETE FROM el_sign_rules"), /kept/);
    refused(() => raw(w, "UPDATE el_sign_rules SET threshold = 1"), /cannot be changed now/);
    refused(() => raw(w, "UPDATE el_sign_invitations SET person = 'y@sample.example'"), /immutable/);
    expect((await w.h.call("POST", voterUrl(w, "/count"), { reason: "Counted again after the result." }, await asMember(w, RO))).json.code).toBe("declared");
  });
});

describe("a change of the result and a signature, in every order", () => {
  test("a recount after the request: the request is stale, the signature is refused (409, nothing is written, the link is given back); DECLARE again after the challenge time asks afresh and then the result is declared on the new count", async () => {
    const w = await asked(); const ro = await asMember(w, RO);
    const t0 = w.h.clock.now;
    expect((await w.h.call("POST", voterUrl(w, "/count"), { reason: "Counted again after a question from a member." }, ro)).status).toBe(201);
    expect((await status(w)).state).toBe("stale");
    expect((await view(w, SIGNERS[0]!)).json).toMatchObject({ state: "stale", text: EL.signStale });
    const r = await answer(w, "sign", SIGNERS[0]!); expect(r.status).toBe(409); expect(r.json).toMatchObject({ code: "sign_stale", error: MSG.signStale });
    expect(q(w, "SELECT COUNT(*) AS n FROM el_sign_rows")[0].n).toBe(0); expect(one(w, "SELECT state FROM el_sign_invitations WHERE person = ?", SIGNERS[0]).state).toBe("pending");
    expect((await declare(w)).json.code).toBe("challenge_window"); // the new count has its own challenge time
    w.h.clock.now = t0 + 25 * 3_600_000; w.h.raw.exec("DELETE FROM mail_outbox WHERE kind = 'sign-invite'");
    const d = await declare(w); expect(d.status).toBe(200); expect(d.json.replacedEarlier).toBe(true);
    ok(await answer(w, "sign", SIGNERS[0]!), 200); expect((await answer(w, "sign", SIGNERS[1]!)).json.final).toBe(true);
    expect(one(w, "SELECT count_no FROM el_sign_requests WHERE status = 'FINAL'").count_no).toBe(2);
    expect(q(w, "SELECT COUNT(*) AS n FROM el_sign_requests")[0].n).toBe(2);
  });

  test("a change that is changed back is still a change (the version moved), and the signature is refused", async () => {
    const w = await asked(); raw(w, "UPDATE el_elections SET roll_voters = roll_voters + 1"); raw(w, "UPDATE el_elections SET roll_voters = roll_voters - 1");
    expect((await status(w)).fingerprint).toBe((await status(w)).currentFingerprint); // the fingerprint is the same again ...
    const r = await answer(w, "sign", SIGNERS[0]!); expect(r.status).toBe(409); expect(r.json.code).toBe("sign_stale"); // ... but the signature is refused because the version moved
    expect((await view(w, SIGNERS[1]!)).json.state).toBe("stale");
    expect(q(w, "SELECT COUNT(*) AS n FROM el_sign_rows")[0].n).toBe(0);
  });

  test("a recount at the very moment of a signature: either the signature wins (declared, the recount is then refused) or the recount wins (the signature is refused); never a result declared on a count that is not the signed one", async () => {
    let signedFirst = 0, recountFirst = 0;
    for (const delay of [0, 2, 5, 9, 14, 22]) {
      const w = await asked({ threshold: 1 }); const ro = await asMember(w, RO);
      const [s, c] = await Promise.all([answer(w, "sign", SIGNERS[0]!), sleep(delay).then(() => w.h.call("POST", voterUrl(w, "/count"), { reason: "Counted again after a question from a member." }, ro))]);
      const st = await status(w); const declared = one(w, "SELECT status FROM el_elections").status === "declared";
      if (declared) { signedFirst++; expect(s.status).toBe(200); expect(c.status).toBe(409); expect(c.json.code).toBe("declared"); expect(st.state).toBe("final"); expect(st.mismatch).toBe(false); expect(q(w, "SELECT COUNT(*) AS n FROM el_counts")[0].n).toBe(1); expect(one(w, "SELECT count_no FROM el_sign_requests").count_no).toBe(1); }
      else { recountFirst++; expect(s.status).toBe(409); expect(s.json.code).toBe("sign_stale"); expect(c.status).toBe(201); expect(st.state).toBe("stale"); expect(q(w, "SELECT COUNT(*) AS n FROM el_sign_rows")[0].n).toBe(0); expect(one(w, "SELECT status FROM el_sign_requests").status).toBe("OPEN"); }
    }
    expect(signedFirst + recountFirst).toBe(6);
  });

  test("a recount that had read 'counted' when the last signature declared the result is told 'declared', not 'conflict' (the moment is forced, so every run takes this path)", async () => {
    // Why the timing test above once saw 409 "conflict": a recount reads the election while it is 'counted', the signature then declares it, and the recount's own batch is refused by its guard
    // ("changed at the same moment"), which the batch layer answers as code "conflict". The refusal is right (nothing was written); the code now says what happened, as a request a moment later would.
    const w = await asked({ threshold: 1 }); const ro = await asMember(w, RO);
    const db = w.h.env.DB, real = db.batch.bind(db); let fired = false, s: Awaited<ReturnType<typeof answer>> | null = null;
    (db as any).batch = async (stmts: unknown[]) => { if (!fired) { fired = true; (db as any).batch = real; s = await answer(w, "sign", SIGNERS[0]!); } return real(stmts as never); };
    const c = await w.h.call("POST", voterUrl(w, "/count"), { reason: "Counted again after a question from a member." }, ro);
    expect(fired).toBe(true); expect(s!.status).toBe(200);
    expect(c.status).toBe(409); expect(c.json).toEqual({ error: EL.declared, code: "declared" });
    expect(one(w, "SELECT status FROM el_elections").status).toBe("declared"); expect(q(w, "SELECT COUNT(*) AS n FROM el_counts")[0].n).toBe(1); expect(one(w, "SELECT count_no FROM el_sign_requests").count_no).toBe(1);
    expect((await status(w)).state).toBe("final");
  });

  test("a rule set at the very moment of DECLARE is told 'declared' in plain words, not a bare 'conflict'; nothing is written (the moment is forced, so every run takes this path)", async () => {
    // The Organizer's rule is read as "not declared yet"; DECLARE (no rule yet) then declares the result; the rule's own batch is refused by its guard ("changed at the same moment"), which the batch layer answers as code "conflict".
    const w = await counted(); afterWindow(w); const ro = await asMember(w, RO);
    const db = w.h.env.DB, real = db.batch.bind(db); let fired = false, d: Awaited<ReturnType<typeof declare>> | null = null;
    (db as any).batch = async (stmts: unknown[]) => { if (!fired) { fired = true; (db as any).batch = real; d = await declare(w, ro); } return real(stmts as never); };
    const r = await setRule(w);
    expect(fired).toBe(true); expect(d!.status).toBe(200); expect(d!.json.declared).toBe(true);
    expect(r.status).toBe(409); expect(r.json).toEqual({ error: EL.signRuleDeclaredNow, code: "declared" });
    expect(one(w, "SELECT status FROM el_elections").status).toBe("declared");
    for (const t of ["el_sign_rules", "el_sign_requests", "el_sign_invitations", "el_sign_rows"]) expect(q(w, `SELECT COUNT(*) AS n FROM ${t}`)[0].n, t).toBe(0);
    expect(q(w, "SELECT COUNT(*) AS n FROM el_events WHERE type = 'election.sign_rule_set'")[0].n).toBe(0);
    expect(q(w, "SELECT COUNT(*) AS n FROM audit_entries WHERE type = 'election.sign_rule_set'")[0].n).toBe(0);
  });

  test("two signatures at the same moment make exactly one FINAL and one declaration", async () => {
    const w = await asked();
    const [a, b] = await Promise.all([answer(w, "sign", SIGNERS[0]!), answer(w, "sign", SIGNERS[1]!)]);
    expect([a.status, b.status].sort()).toEqual([200, 200]); // both are taken, or one is told that it changed at the same moment and may try again
    const rows = q(w, "SELECT COUNT(*) AS n FROM el_sign_rows")[0].n as number;
    if (rows === 2) { expect(one(w, "SELECT status FROM el_elections").status).toBe("declared"); expect(q(w, "SELECT COUNT(*) AS n FROM el_events WHERE type = 'election.declared'")[0].n).toBe(1); expect(q(w, "SELECT COUNT(*) AS n FROM audit_entries WHERE type = 'election.declared'")[0].n).toBe(1); }
    else { expect(rows).toBe(1); expect(one(w, "SELECT status FROM el_elections").status).toBe("counted"); }
  });

  test("a sign vote and the rule or the election's cancellation at the same time: a cancelled election cannot be signed", async () => {
    const w = await asked({ threshold: 1 });
    dropTriggers(w, "trg_el_cancel_from"); // the older lock that allows a cancel only before the count: here a direct writer gets past it
    raw(w, "UPDATE el_elections SET cancelled_at = 5, cancel_reason = 'x', cancelled_from = 'closed'");
    const r = await answer(w, "sign", SIGNERS[0]!); expect(r.status).toBe(409); expect(r.json.code).toBe("cancelled"); // a cancelled election: nothing more can be done
    expect(q(w, "SELECT COUNT(*) AS n FROM el_sign_rows")[0].n).toBe(0);
  });
});

describe("ballot secrecy: signers see only the declared totals", () => {
  test("what a signer is shown and what the status and the report hold: totals, ties, candidates and turnout, and nothing from the box (no ballot, no sealed choice, no receipt, no register line, no voter, no time)", async () => {
    const w = await asked(); const t = links(w)[SIGNERS[0]!]!;
    const v = await view(w, SIGNERS[0]!); expect(v.status).toBe(200);
    const shown = JSON.stringify(v.json);
    const forbidden: string[] = [
      ...q(w, "SELECT id, sealed FROM el_ballots").flatMap((r) => [r.id, r.sealed]), ...q(w, "SELECT receipt_hash FROM el_receipts").map((r) => r.receipt_hash),
      ...q(w, "SELECT by_pid, voted_at FROM el_voted").flatMap((r) => [r.by_pid, r.voted_at]), ...Array.from({ length: 8 }, (_, i) => emailOf(i)), t.token, t.code, ...SIGNERS,
    ];
    for (const f of forbidden) expect(shown.includes(f), f.slice(0, 12)).toBe(false);
    const keys = new Set<string>(); const walk = (x: any) => { if (Array.isArray(x)) x.forEach(walk); else if (x && typeof x === "object") for (const [k, y] of Object.entries(x)) { keys.add(k); walk(y); } }; walk(v.json);
    for (const k of keys) expect(k, k).not.toMatch(/sealed|receipt|register|roll_?row|by_?pid|voted|email|token|code|person|ballot(?!s$)/i); // "ballots" is the declared count of ballots for a post, as the public result shows it
    // what it does show: the declared totals, as the public result page would
    expect(v.json.result.totals.find((p: any) => p.n === 1).candidates.map((c: any) => [c.name.split(" ")[0], c.votes, c.elected])).toEqual([["Bharat", 3, true], ["Asha", 2, false], ["Chitra", 0, false]]);
    expect(v.json.result.turnout).toMatchObject({ online: 7, paper: 0, eligible: 8 });
    expect(v.json.result.election.id).toBeUndefined(); expect(v.json.fingerprint).toBe((await status(w)).fingerprint);
    expect(v.headers.get("cache-control")).toBe("no-store");
    // the signed log carries hashes and counts, never a choice
    for (const r of q(w, "SELECT entry_json FROM audit_entries WHERE type = 'election.sign_asked'")) expect(r.entry_json).not.toMatch(/sealed|choice/i);
  });
  test("the code that makes the signed document never reads the box: it is built from the stored count, the posts and the accepted candidates; the version triggers on the box tables read the election id and the stage, nothing else", () => {
    for (const f of ["src/election-signing.ts", "src/election-signing-store.ts"]) expect(readFileSync(f, "utf8"), f).not.toMatch(/el_ballots|el_voted|el_receipts|el_proxy_voted|el_codes|el_tickets|sealed|openChoice|sealKey|seal_salt/);
    for (const t of ["ballots", "voted", "proxy", "receipts"]) for (const k of ["ins", "del"]) {
      const body = new RegExp(`CREATE TRIGGER trg_el_sign_v_${t}_${k}[\\s\\S]*?END;`).exec(MIG)![0];
      expect(body.match(/\b(?:NEW|OLD)\.\w+/g)!.every((x) => /\.election_id$/.test(x)), t + k).toBe(true);
    }
    expect(MIG).not.toMatch(/ALTER TABLE/); // nothing is added to a ballot table, the register or the receipts
  });
  test("no column was added to the ballot, the register or the receipt tables, and no new table has a column with a voter next to a choice", async () => {
    const w = await counted();
    expect(q(w, "PRAGMA table_info(el_ballots)").map((c) => c.name)).toEqual(["id", "election_id", "post_id", "weight_milli", "sealed"]);
    expect(q(w, "PRAGMA table_info(el_receipts)").map((c) => c.name)).toEqual(["election_id", "receipt_hash"]);
    expect(q(w, "PRAGMA table_info(el_voted)").map((c) => c.name)).toEqual(["election_id", "roll_row_id", "channel", "by_pid", "voted_at"]);
    for (const t of ["el_sign_rules", "el_sign_versions", "el_sign_requests", "el_sign_invitations", "el_sign_rows", "el_sign_declines"]) for (const c of q(w, `PRAGMA table_info(${t})`)) expect(c.name, t).not.toMatch(/ballot|choice|sealed|receipt|vote(?!r)|roll_row/i);
  });
});

describe("another list, and the limits of the public answers", () => {
  test("a link, an election or a rule of one list does nothing in another list", async () => {
    const w = await asked({ threshold: 1 });
    const other = await newList(w.h, { email: "other@sample.example" });
    const mk = await w.h.call("POST", `/api/lists/${other.sid}/elections`, { title: "Other election", term: "2027", mode: "online", nota: false, weighting: "equal", schedule: SCHED, posts: [{ title: "President", seats: 1 }], officials: OFFICIALS }, other.jar);
    expect(mk.status).toBe(201); const oeid = mk.json.election.id as string; const t = links(w)[SIGNERS[0]!]!;
    // the link of list A, shown to list B's own election: the same as no link
    for (const [kind, body] of [["view", { token: t.token }], ["sign", { token: t.token, code: t.code, email: SIGNERS[0] }], ["decline", { token: t.token, code: t.code, email: SIGNERS[0], reason: "Not right." }]] as const) {
      const r = await w.h.call("POST", `/api/v/${other.slug}/elections/${oeid}/signing/${kind}`, body); expect([kind, r.status, r.json.code]).toEqual([kind, 404, "sign_invalid_link"]);
      const r2 = await w.h.call("POST", `/api/v/${other.slug}/elections/${w.eid}/signing/${kind}`, body); expect([kind, r2.status, r2.json.code]).toEqual([kind, 404, "not_found"]); // the election of list A is not found in list B
    }
    expect(q(w, "SELECT COUNT(*) AS n FROM el_sign_rows")[0].n).toBe(0); expect(one(w, "SELECT attempts, state FROM el_sign_invitations WHERE person = ?", SIGNERS[0])).toEqual({ attempts: 0, state: "pending" }); // no try was used
    expect((await w.h.call("PUT", `/api/lists/${other.sid}/elections/${w.eid}/signing-rule`, ruleBody0(), other.jar)).status).toBe(404);
    expect((await w.h.call("GET", `/api/lists/${other.sid}/elections/${w.eid}/signing`, undefined, other.jar)).status).toBe(404);
    expect((await w.h.call("PUT", `/api/lists/${other.sid}/elections/${oeid}/signing-rule`, ruleBody0(), other.jar)).status).toBe(200); // its own election: fine
    // and the right link still works in the right list
    expect((await answer(w, "sign", SIGNERS[0]!)).json.final).toBe(true);
  });
  const ruleBody0 = () => ({ signers: SIGNERS, threshold: 2, windowHours: 24 });

  test("dark: with ELECTIONS_ENABLED off every signing address answers not found", async () => {
    const w = await asked({ threshold: 1 }); w.h.env.ELECTIONS_ENABLED = "0";
    for (const [m, u] of [["PUT", staffUrl(w, "/signing-rule")], ["GET", staffUrl(w, "/signing")], ["POST", signUrl(w, "view")], ["POST", signUrl(w, "sign")], ["POST", signUrl(w, "decline")]] as const) expect((await w.h.call(m, u, ruleBody0(), w.jar)).status, u).toBe(404);
  });

  test("a body over 4 KB is refused (413) before it is parsed, by length and without one; the answers are never cached; the token is never in an address", async () => {
    const w = await asked({ threshold: 1 });
    for (const kind of ["view", "sign", "decline"]) {
      const big = await w.h.call("POST", signUrl(w, kind), { token: "x", code: "123456", email: SIGNERS[0], reason: "x".repeat(6000) }); expect([kind, big.status, big.json.code]).toEqual([kind, 413, "too_large"]);
      const notJson = await w.h.call("POST", signUrl(w, kind), "{" + "a".repeat(6000)); expect([kind, notJson.status]).toEqual([kind, 413]);
    }
    expect(one(w, "SELECT attempts FROM el_sign_invitations WHERE person = ?", SIGNERS[0]).attempts).toBe(0);
    const good = await answer(w, "sign", SIGNERS[0]!); expect(good.status).toBe(200); expect(good.headers.get("cache-control")).toBe("no-store");
    const l = links(w)[SIGNERS[1]!]!; expect(new URL(l.link).pathname).toBe(`/sign/${w.slug}/election/${w.eid}`);
  });

  test("tries are limited: 5 wrong codes lock one link (the right code is then too late), an address has 30 tries an hour (the same allowance as the signers of meetings), and the page view has its own limit", async () => {
    const w = await asked(); const l = links(w)[SIGNERS[0]!]!; const bad = l.code === "000000" ? "111111" : "000000";
    const seen: number[] = [];
    for (let i = 0; i < 5; i++) seen.push((await w.h.call("POST", signUrl(w, "sign"), { token: l.token, code: bad, email: SIGNERS[0] })).status);
    expect(seen).toEqual([403, 403, 403, 403, 429]);
    expect((await answer(w, "sign", SIGNERS[0]!)).status).toBe(429); expect((await view(w, SIGNERS[0]!)).json.state).toBe("locked");
    let last = 0; for (let i = 0; i < 31; i++) last = (await w.h.call("POST", signUrl(w, "sign"), { token: "nope", code: "000000", email: SIGNERS[1] }, undefined, { "cf-connecting-ip": "203.0.113.9" })).status;
    expect(last).toBe(429);
    expect((await w.h.call("POST", signUrl(w, "sign"), { token: "nope", code: "000000", email: SIGNERS[1] }, undefined, { "cf-connecting-ip": "203.0.113.10" })).status).toBe(404); // another address is not affected
    last = 0; for (let i = 0; i < 61; i++) last = (await w.h.call("POST", signUrl(w, "view"), { token: "nope" }, undefined, { "cf-connecting-ip": "203.0.113.20" })).status;
    expect(last).toBe(429);
  });

  test("fixed clocks: the link works one second before the deadline and not at it; the code and the link are never kept in the outbox outside test mode", async () => {
    const w = await asked(); const t0 = w.h.clock.now; const dl = one(w, "SELECT deadline_at FROM el_sign_requests").deadline_at as number;
    expect(dl).toBe(t0 + 48 * 3_600_000);
    w.h.clock.now = dl - 1000; expect((await view(w, SIGNERS[0]!)).json.state).toBe("open");
    w.h.clock.now = dl; expect((await view(w, SIGNERS[0]!)).json.state).toBe("expired"); expect((await answer(w, "sign", SIGNERS[0]!)).status).toBe(410);
    expect((await status(w)).state).toBe("expired");
    const body = q(w, "SELECT body FROM mail_outbox WHERE kind = 'sign-invite'")[0].body as string;
    const kept = outboxText({ TEST_MODE: "" } as any, "sign-invite", body); expect(kept).not.toMatch(/\b\d{6}\b/); expect(kept).toContain("[link not stored]"); expect(kept).toContain("[code not stored]");
  });
});

describe("erasing a list, with the migration and without it", () => {
  test("with it: the rule, the links, the rows, the reasons and the version counter go with the list, and the e-mailed links go from the outbox; the election's own rules and trail stay", async () => {
    const w = await finalWorld({ RETENTION_DAYS: "30" });
    for (const t of ["el_sign_rules", "el_sign_versions", "el_sign_requests", "el_sign_invitations", "el_sign_rows"]) expect([t, q(w, `SELECT COUNT(*) AS n FROM ${t}`)[0].n > 0]).toEqual([t, true]);
    expect(q(w, "SELECT COUNT(*) AS n FROM mail_outbox WHERE kind = 'sign-invite'")[0].n).toBe(3);
    w.h.clock.now += 400 * 86_400_000; const jar = await w.h.staff(w.organizer);
    ok(await w.h.call("POST", `/api/lists/${w.sid}/erase`, { confirm: "ERASE" }, jar), 200);
    for (const t of ["el_sign_rules", "el_sign_versions", "el_sign_requests", "el_sign_invitations", "el_sign_rows", "el_sign_declines", "el_counts", "el_ballots", "el_voted"]) expect([t, q(w, `SELECT COUNT(*) AS n FROM ${t}`)[0].n]).toEqual([t, 0]);
    expect(q(w, "SELECT COUNT(*) AS n FROM mail_outbox WHERE kind = 'sign-invite'")[0].n).toBe(0);
    expect(q(w, "SELECT COUNT(*) AS n FROM el_elections")[0].n).toBe(1); expect(q(w, "SELECT COUNT(*) AS n FROM el_events")[0].n).toBeGreaterThan(5);
    const left = JSON.stringify([q(w, "SELECT * FROM el_events"), q(w, "SELECT * FROM el_elections"), q(w, "SELECT * FROM el_posts")]);
    for (const s of SIGNERS) expect(left).not.toContain(s);
  });
  test("without it (before migration 0029 is applied): DECLARE declares as before, the signing addresses say not ready, the report and the staff view have their old shape, and the list can still be erased", async () => {
    const b = await base({ voters: 8, env: { RETENTION_DAYS: "30" } });
    for (const t of q({ h: b.h } as any, "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_el_sign_%'")) b.h.raw.exec(`DROP TRIGGER ${t.name}`);
    b.h.raw.exec("DROP TABLE el_sign_declines; DROP TABLE el_sign_rows; DROP TABLE el_sign_invitations; DROP TABLE el_sign_requests; DROP TABLE el_sign_rules; DROP TABLE el_sign_versions;");
    const w = await draft(b); await toVoting(w); await standardVotes(w); const c = await closeAndCount(w); expect(c.count.status).toBe(201); afterWindow(w);
    expect((await setRule(w)).json.code).toBe("not_ready");
    expect((await w.h.call("GET", staffUrl(w, "/signing"), undefined, w.jar)).json).toEqual({ signing: null });
    for (const kind of ["view", "sign", "decline"]) expect((await w.h.call("POST", signUrl(w, kind), { token: "t", code: "000000", email: SIGNERS[0], reason: "No." })).json.code, kind).toBe("not_ready");
    expect((await w.h.call("GET", staffUrl(w), undefined, w.jar)).json.signing).toBeUndefined();
    const d = await declare(w); expect(d.status).toBe(200); expect(d.json.declared).toBe(true);
    expect((await w.h.call("GET", voterUrl(w, "/report"))).json.signing).toBeUndefined();
    w.h.clock.now += 400 * 86_400_000; ok(await w.h.call("POST", `/api/lists/${w.sid}/erase`, { confirm: "ERASE" }, await w.h.staff(w.organizer)), 200);
    expect(q(w, "SELECT COUNT(*) AS n FROM el_counts")[0].n).toBe(0);
  });
  test("an older election (made and declared before any rule) keeps exactly its old shape", async () => {
    const w = await counted(); afterWindow(w); const before = (await declare(w)).json;
    expect(Object.keys(before).sort()).toEqual(["declared", "result"]);
    expect(Object.keys((await w.h.call("GET", voterUrl(w, "/report"))).json).sort()).toEqual(["challenges", "counts", "election", "officials", "result", "secrecy", "signedTrail", "trail"]);
    expect(Object.keys((await w.h.call("GET", staffUrl(w), undefined, w.jar)).json)).not.toContain("signing");
  });
});

describe("the signer's page, the words, the pins", () => {
  test("the page really draws the declared totals and answers: it shows the totals, takes the e-mail ID and the code, signs, and sends the token only in the body to its own API", async () => {
    const w = await asked(); const L = links(w); const ann = L[SIGNERS[0]!]!, bob = L[SIGNERS[1]!]!;
    const bridge = async (url: string, b: any) => { const r = await w.h.call("POST", url, b); return { status: r.status, json: r.json }; };
    const pa = await runPage("?t=" + ann.token, new URL(ann.link).pathname, bridge);
    const text = pa.app.textContent;
    for (const s of ["Confirm the result of an election", "Committee election 2027", "Count number 1", "Voted online 7, on paper 0", "of 8 on the final voter list", "Post 1: President", "Bharat Sample", ": 3 votes, elected", "Treasurer", "Unopposed: elected without a vote", MSG.signViewOpen, MSG.signConfirmWords, (await status(w)).fingerprint]) expect(text, s).toContain(s);
    expect(pa.calls.length).toBe(1);
    expect(pa.calls[0]).toMatchObject({ url: `/api/v/${w.slug}/elections/${w.eid}/signing/view`, body: { token: ann.token }, headers: { "x-vl": "1" } }); expect(pa.calls[0]!.url).not.toContain(ann.token);
    expect(pa.all().filter((e) => e.tagName === "button").map((e) => e.textContent)).toEqual(["Sign with this code", "Decline instead"]);
    const wrong = ann.code === "000000" ? "111111" : "000000";
    pa.by("em").value = SIGNERS[0]!; pa.by("cd").value = wrong; await pa.fire(pa.form(), "submit");
    expect(pa.app.textContent).toContain(MSG.signWrongCode); expect(pa.app.textContent).toContain("Tries left on this link: 4.");
    pa.by("cd").value = ann.code; await pa.fire(pa.form(), "submit"); expect(pa.app.textContent).toContain(MSG.signSigned); expect(q(w, "SELECT action FROM el_sign_rows").map((r) => r.action)).toEqual(["sign"]);
    const pb = await runPage("?t=" + bob.token, new URL(bob.link).pathname, bridge);
    pb.by("em").value = " " + SIGNERS[1] + " "; pb.by("cd").value = bob.code; await pb.fire(pb.form(), "submit");
    expect(pb.app.textContent).toContain("now declared and final"); expect(one(w, "SELECT status FROM el_elections").status).toBe("declared");
    expect(pb.calls.at(-1)!.url).toBe(`/api/v/${w.slug}/elections/${w.eid}/signing/sign`);
    // the same page for a link that cannot be used any more shows only a sentence, never the totals
    const cy = L[SIGNERS[2]!]!; const again = await runPage("?t=" + cy.token, new URL(cy.link).pathname, bridge); expect(again.app.textContent).toContain(MSG.signViewFinal); expect(again.app.textContent).not.toContain("Post 1: President");
    // the same page file still serves a meeting link: the path decides
    const js = readFileSync("public/assets/sign.js", "utf8");
    expect(js).toContain('parts[2] === "election"'); expect(js).toContain('"elections" : "meetings"'); expect(js).not.toMatch(/localStorage|document\.cookie|XMLHttpRequest|https?:\/\//);
  });
  test("every address the page calls for an election is a real route; the words have no my / your, no tick box; the mail says e-mail code confirmation and verify with a local lawyer", async () => {
    const sources = [readFileSync("src/election-messages.ts", "utf8")].join("\n");
    for (const k of Object.keys(EL).filter((x) => /^sign/.test(x))) expect((EL as any)[k], k).not.toMatch(/\b(my|mine|your|yours)\b/i);
    expect(sources).toContain("not a certified electronic signature"); expect(MSG.signConfirmWords).toMatch(/e-mail code confirmation/); expect(MSG.signConfirmWords).toMatch(/Verify with a local lawyer/);
    const w = await asked(); const mail = q(w, "SELECT subject, body FROM mail_outbox WHERE kind = 'sign-invite'")[0];
    expect(mail.body).not.toMatch(/\b(my|mine|your|yours)\b/i); expect(mail.body).toContain(MSG.signConfirmWords); expect(mail.body).not.toMatch(/checkbox|tick/i); expect(mail.subject).not.toMatch(/\b(my|mine|your|yours)\b/i);
    expect(mail.body).toContain(`/sign/${w.slug}/election/${w.eid}?t=`);
    const staffText = JSON.stringify([await status(w)]); expect(staffText).toContain("e-mail code confirmation");
    const js = readFileSync("public/assets/sign.js", "utf8"); const shown = [...js.matchAll(/(["`])((?:\\.|(?!\1)[^\\\n])*)\1/g)].map((m) => m[2]!).join("\n");
    expect(shown).not.toMatch(/\b(my|mine|your|yours)\b/i); expect(js).not.toMatch(/checkbox|type="radio"|<select/i);
  });
  test("the merged migrations 0027 and 0028 are not edited, the signing library is the vendored one and unchanged, and nothing new was added to the dependencies", () => {
    const sha = (f: string) => createHash("sha256").update(readFileSync(f, "utf8").replace(/\r\n/g, "\n")).digest("hex").slice(0, 16);
    expect(sha("migrations/0027_meeting_signing.sql")).toBe("b605d73524aadcff"); expect(sha("migrations/0028_meeting_sign_open_motion.sql")).toBe("f51e5077bc222176"); expect(sha("migrations/0029_election_signing.sql")).toBe("cddf6c5beae1353e");
    expect(readdirSync("src/vendor/signoff").filter((f) => f.endsWith(".ts")).length).toBe(6);
    const pkg = JSON.parse(readFileSync("package.json", "utf8")); expect(Object.keys(pkg.dependencies ?? {})).toEqual([]); expect(Object.keys(pkg.devDependencies).sort()).toEqual(["@types/bun", "typescript"]);
  });
});
