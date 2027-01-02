// TownHall (TH). The journey from the voter list to the other pages, and no way of voting offered that the server refuses.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeHarness as harness } from "./harness";

const page = (f: string) => readFileSync(join(import.meta.dir, "..", "public", "assets", f), "utf8");

describe("what the pages are told", () => {
  test("typed counts are off unless a developer asks for the old ways", async () => {
    const h = await harness();
    const jar = await h.staff("organizer@sample.example");
    expect((await h.call("GET", "/api/attendance/lists", undefined, jar)).json.typedCounts).toBe(true);
    h.env.LEGACY_VOTING = "";
    expect((await h.call("GET", "/api/attendance/lists", undefined, jar)).json.typedCounts).toBe(false);
  });
  test("each product is reported only when it is switched on", async () => {
    const h = await harness();
    h.env.MEETINGS_ENABLED = ""; h.env.ELECTIONS_ENABLED = "";
    const off = (await h.call("GET", "/api/config")).json;
    expect([off.meetings, off.elections]).toEqual([false, false]);
    h.env.MEETINGS_ENABLED = "1"; h.env.ELECTIONS_ENABLED = "1";
    const on = (await h.call("GET", "/api/config")).json;
    expect([on.meetings, on.elections]).toEqual([true, true]);
  });
  test("the organizer page links to the other pages and the meeting page links to secret voting", () => {
    for (const a of ['"/attendance/#/"', '"/meeting/#/"', '"/election/#/"']) expect(page("organizer.js")).toContain(a);
    expect(page("meeting.js")).toContain("/poll/#list=${S.sid}&kind=meeting&ref=${S.mid}");
  });
});
