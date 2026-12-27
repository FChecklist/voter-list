// The daily clean-up is claimed by the first caller of each day, never by chance.
import { describe, expect, test } from "bun:test";
import { purgeDue } from "../src/auth";
import { makeHarness } from "./harness";

describe("purgeDue", () => {
  test("true once, then false for a day, then true again", async () => {
    const h = await makeHarness();
    const t = h.clock.now;
    expect(await purgeDue(h.env, t)).toBe(true);
    expect(await purgeDue(h.env, t + 3_600_000)).toBe(false);
    expect(await purgeDue(h.env, t + 86_400_001)).toBe(true);
  });
});
