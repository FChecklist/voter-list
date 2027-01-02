// TH-02 (30 Dec 2026): the registration number / ID is optional (this replaces the 24 Nov 2026 rule that made it mandatory).
import { describe, expect, test } from "bun:test";
import { LIST, makeHarness, newList } from "./harness";

const { regNo: _omit, ...NO_REG } = LIST;

describe("registration number / ID is optional", () => {
  test("an Indian society can be created with no number", async () => {
    const h = await makeHarness(); const jar = await h.staff("organizer@sample.example");
    const r = await h.call("POST", "/api/lists", NO_REG, jar);
    expect(r.status).toBe(201); expect(r.json.list.regNo).toBe("");
  });

  test("a number can be added, kept, and blanked again", async () => {
    const h = await makeHarness(); const { jar, sid } = await newList(h);
    expect((await h.call("PATCH", `/api/lists/${sid}`, { state: "Kerala" }, jar)).json.list.regNo).toBe(LIST.regNo);
    expect((await h.call("PATCH", `/api/lists/${sid}`, { regNo: "  " }, jar)).json.list.regNo).toBe("");
  });

  test("41 characters is refused, not cut", async () => {
    const h = await makeHarness(); const jar = await h.staff("organizer@sample.example");
    const bad = await h.call("POST", "/api/lists", { ...LIST, regNo: "A".repeat(41) }, jar);
    expect(bad.status).toBe(400); expect(bad.text).toContain("at most 40 characters");
  });
});
