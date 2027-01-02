import { expect, test } from "bun:test";

// TH-08: both places that offer Approve (the bulk bar and the single record view) do so only for a record the voter has sent.
test("Approve is offered only for sent records", async () => {
  const js = await Bun.file("public/assets/organizer-work.js").text();
  expect(js).toContain('open && r.status === "submitted" ? [');
  expect(js).toContain('waiting ? el("button"');
});
