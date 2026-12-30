// TH-03: the Organizer approves uploaded people in bulk; a Co-organizer cannot.
import { expect, test } from "bun:test";
import { makeHarness, newList } from "./harness";

test("100 uploaded flats are approved by the Organizer, in groups, and recorded as unconfirmed", async () => {
  const h = await makeHarness(); const { jar, sid } = await newList(h);
  const text = ["Unit,Name,Role,Mobile number,Email", ...Array.from({ length: 100 }, (_, i) => `A-${i + 1},Sample Person,Owner,98765${String(i).padStart(5, "0")},p${i}@sample.example`)].join("\n");
  const up = await h.call("POST", `/api/lists/${sid}/records/import`, { format: "paste", text }, jar);
  expect(up.json.added).toBe(100);
  const host = await h.staff("cohost@sample.example");
  await h.call("POST", `/api/lists/${sid}/team`, { email: "cohost@sample.example" }, jar);
  expect((await h.call("POST", `/api/lists/${sid}/records/approve-uploaded`, {}, host)).status).toBe(403);
  const first = await h.call("POST", `/api/lists/${sid}/records/approve-uploaded`, {}, jar);
  expect(first.json).toEqual({ applied: 60, left: 40 });
  expect((await h.call("POST", `/api/lists/${sid}/records/approve-uploaded`, {}, jar)).json).toEqual({ applied: 40, left: 0 });
  expect(h.raw.query("SELECT COUNT(*) AS n FROM voter_events WHERE kind = 'approved' AND reason LIKE '%not confirmed%'").get()).toEqual({ n: 100 });
});

// TH-08: both places that offer Approve (the bulk bar and the single record view) do so only for a record the voter has sent.
test("Approve is offered only for sent records", async () => {
  const js = await Bun.file("public/assets/organizer-work.js").text();
  expect(js).toContain('open && r.status === "submitted" ? [');
  expect(js).toContain('waiting ? el("button"');
});
