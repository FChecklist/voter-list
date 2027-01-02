// Owner's rule: every voter signs in by email. Nobody is approved or published who never did.
import { expect, test } from "bun:test";
import { makeHarness, newList, waiting } from "./harness";

const person = { unit: "B-2", name: "Added Person", capacity: "Owner", mobile: "9000000202", email: "added@sample.example" };

test("uploaded and added people stay invited until they sign in, confirm and are approved", async () => {
  const h = await makeHarness(); const { jar, sid, slug } = await newList(h);
  const up = await h.call("POST", `/api/lists/${sid}/records/import`, { format: "paste", text: "Unit,Name,Role,Mobile number,Email\nA-1,Sample Person,Owner,9876500000,p1@sample.example" }, jar);
  expect(up.json.added).toBe(1);
  const add = await h.call("POST", `/api/lists/${sid}/records`, person, jar);
  expect(add.status).toBe(201);
  expect(h.raw.query("SELECT DISTINCT status, confirmed_at, decided_by FROM voters").all()).toEqual([{ status: "invited", confirmed_at: null, decided_by: null }]);
  const items = (h.raw.query("SELECT id, revision AS rev FROM voters").all() as Array<{ id: string; rev: number }>);
  expect((await h.call("POST", `/api/lists/${sid}/records/decide`, { items, decision: "approve" }, jar)).json.applied).toBe(0);
  expect((await h.call("POST", `/api/lists/${sid}/records/approve-uploaded`, {}, jar)).status).toBe(404);
  expect((await h.call("POST", `/api/lists/${sid}/publish/draft`, {}, jar)).status).toBe(409);
  const own = await h.member(slug, person.email);
  expect((await h.call("POST", `/api/v/${slug}/records/${add.json.id}/confirm`, {}, own)).status).toBe(200);
  expect((await h.call("POST", `/api/lists/${sid}/records/decide`, { items: await waiting(h, sid, jar), decision: "approve" }, jar)).json.applied).toBe(1);
  expect((await h.call("POST", `/api/lists/${sid}/publish/draft`, {}, jar)).status).toBe(201);
});

test("a record approved without any sign-in blocks the draft and the final list", async () => {
  const h = await makeHarness(); const { jar, sid } = await newList(h);
  await h.call("POST", `/api/lists/${sid}/records`, person, jar);
  h.raw.query("UPDATE voters SET status = 'approved'").run(); // as the earlier manual add left it
  const draft = await h.call("POST", `/api/lists/${sid}/publish/draft`, {}, jar);
  expect([draft.status, draft.json.code]).toEqual([409, "not_signed_in"]);
  const freeze = await h.call("POST", `/api/lists/${sid}/publish/frozen`, { eventName: "Annual meeting", eventType: "meeting", confirm: "FREEZE", closeNow: true, ackWarnings: true, ackPending: true }, jar);
  expect([freeze.status, freeze.json.code]).toEqual([409, "not_signed_in"]);
  expect(h.raw.query("SELECT COUNT(*) AS n FROM publications").get()).toEqual({ n: 0 });
});
