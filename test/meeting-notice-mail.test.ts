// The meeting notice really goes out by e-mail, once per person, and stops politely at the day's allowance.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { enrolVoter, makeHarness, newList, waiting } from "./harness";
import type { Env } from "../src/db";

async function world(opts: Partial<Env> = {}) {
  const h = await makeHarness({ MEETINGS_ENABLED: "1", ...opts }); const { jar, sid } = await newList(h);
  for (const [i, n] of ["asha", "bharat", "chitra"].entries()) await enrolVoter(h, (h.raw.query("SELECT verify_slug AS s FROM societies").get() as { s: string }).s, `${n}@sample.example`, { unit: `A-${i + 1}`, name: `${n} Sample`, mobile: `900000040${i}` });
  await h.call("POST", `/api/lists/${sid}/records/decide`, { items: await waiting(h, sid, jar), decision: "approve" }, jar);
  const base = `/api/lists/${sid}/meetings`;
  await h.call("PUT", `${base}/rules/annual`, { noticeDays: 1, quorumPercent: 50, clause: "Bylaw 12", adjournClause: "Meet again after seven days." }, jar);
  const mid = (await h.call("POST", base, { title: "Annual meeting", type: "annual", startsAt: "2026-12-05T18:00", place: "Club house", mode: "in_person" }, jar)).json.meeting.id as string;
  await h.call("POST", `${base}/${mid}/agenda`, { title: "Accounts", kind: "decision" }, jar);
  const issued = await h.call("POST", `${base}/${mid}/notice`, {}, jar);
  expect(issued.status).toBe(201);
  const send = () => h.call("POST", `${base}/${mid}/notice-email`, {}, jar);
  const mails = () => h.raw.query("SELECT to_addr, subject, body FROM mail_outbox WHERE kind = 'meeting-notice' AND status <> 'capped'").all() as Array<{ to_addr: string; subject: string; body: string }>;
  return { h, send, mails };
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
  test("the migration only adds a table", () => {
    const sql = readFileSync(new URL("../migrations/0033_meeting_notice_mail.sql", import.meta.url), "utf8");
    expect(sql).not.toMatch(/\b(DROP|DELETE|ALTER|UPDATE)\b/);
  });
});
