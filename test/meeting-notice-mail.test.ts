// The meeting notice really goes out by e-mail, once per person, and stops politely at the day's allowance.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { enrolVoter, makeHarness, newList, waiting } from "./harness";
import type { Env } from "../src/db";

async function world(opts: Partial<Env> = {}, names = ["asha", "bharat", "chitra"]) {
  const h = await makeHarness({ MEETINGS_ENABLED: "1", ...opts }); const { jar, sid } = await newList(h);
  for (const [i, n] of names.entries()) await enrolVoter(h, (h.raw.query("SELECT verify_slug AS s FROM societies").get() as { s: string }).s, `${n}@sample.example`, { unit: `A-${i + 1}`, name: `${n} Sample`, mobile: `900000040${i}` });
  await h.call("POST", `/api/lists/${sid}/records/decide`, { items: await waiting(h, sid, jar), decision: "approve" }, jar);
  const base = `/api/lists/${sid}/meetings`;
  await h.call("PUT", `${base}/rules/annual`, { noticeDays: 1, quorumPercent: 50, clause: "Bylaw 12", adjournClause: "Meet again after seven days." }, jar);
  const mid = (await h.call("POST", base, { title: "Annual meeting", type: "annual", startsAt: "2026-12-05T18:00", place: "Club house", mode: "in_person" }, jar)).json.meeting.id as string;
  await h.call("POST", `${base}/${mid}/agenda`, { title: "Accounts", kind: "decision" }, jar);
  const issued = await h.call("POST", `${base}/${mid}/notice`, {}, jar);
  expect(issued.status).toBe(201);
  const send = () => h.call("POST", `${base}/${mid}/notice-email`, {}, jar);
  const mails = () => h.raw.query("SELECT to_addr, subject, body FROM mail_outbox WHERE kind = 'meeting-notice' AND status <> 'capped'").all() as Array<{ to_addr: string; subject: string; body: string }>;
  return { h, send, mails, jar, sid };
}

describe("meeting notice by e-mail", () => {
  test("each entitled person gets it once, with the date, place and agenda; a second press sends nothing", async () => {
    const w = await world();
    const a = await w.send();
    expect(a.json).toMatchObject({ sent: 3, failed: 0, waiting: 0, capped: false });
    expect(w.mails().map((m) => m.to_addr).sort()).toEqual(["asha@sample.example", "bharat@sample.example", "chitra@sample.example"]);
    for (const s of ["Annual meeting", "Club house", "1. Accounts", "/v/"]) expect(w.mails()[0]!.body).toContain(s);
    expect((await w.send()).json).toMatchObject({ sent: 0, waiting: 0 });
    expect(w.mails().length).toBe(3);
  });
  test("without migration 0033 it says so and sends nothing", async () => {
    const w = await world();
    w.h.raw.run("DROP TABLE mtg_notice_mail_claims");
    const r = await w.send();
    expect(r.status).toBe(409);
    expect(w.mails().length).toBe(0);
  });
  test("a list can still be erased after notices were emailed", async () => {
    const w = await world({ RETENTION_DAYS: "30" });
    expect((await w.send()).json.sent).toBe(3);
    const r = await w.h.call("POST", `/api/lists/${w.sid}/erase`, { confirm: "ERASE" }, w.jar);
    expect(r.status).toBe(200);
  });
  test("when the day's allowance is full, nobody is marked and a later press carries on", async () => {
    const w = await world({ MAIL_DAILY_CAP: "4" });
    w.h.raw.run("DELETE FROM mail_outbox"); // forget the sign-in mails of the set-up
    Object.assign(w.h.env, { TEST_MODE: "0", RESEND_API_KEY: "test-key" }); // real mail path, with a stand-in for the provider
    const real = globalThis.fetch; let up = false;
    globalThis.fetch = (async () => new Response("{}", { status: up ? 200 : 500 })) as unknown as typeof fetch;
    try {
      expect((await w.send()).json).toMatchObject({ sent: 0, failed: 3, waiting: 3 }); // provider down: all can be retried
      up = true;
      expect((await w.send()).json).toMatchObject({ sent: 1, capped: true, waiting: 2 }); // half of the voters' share of 4
    } finally { globalThis.fetch = real; }
  });
  test("addresses the provider always refuses do not block the people after them", async () => {
    const w = await world({}, ["asha", "bharat", "chitra", "dev"]);
    w.h.raw.run("DELETE FROM mail_outbox");
    Object.assign(w.h.env, { TEST_MODE: "0", RESEND_API_KEY: "test-key", MAIL_DAILY_CAP: "400" });
    const real = globalThis.fetch;
    globalThis.fetch = (async (_u: unknown, o: { body: string }) => new Response("{}", { status: /asha|bharat|chitra/.test(o.body) ? 500 : 200 })) as unknown as typeof fetch;
    try {
      await w.send(); w.h.clock.now += 1000;
      expect((await w.send()).json.waiting).toBe(3); // dev got it although the first three are refused
    } finally { globalThis.fetch = real; }
  });
  test("the migration only adds a table", () => {
    const sql = readFileSync(new URL("../migrations/0033_meeting_notice_mail.sql", import.meta.url), "utf8");
    expect(sql).not.toMatch(/\b(DROP|DELETE|ALTER|UPDATE)\b/);
  });
});
