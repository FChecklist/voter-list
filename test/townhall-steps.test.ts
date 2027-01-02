// TH-06: Back and Next on the open step. A4-TH-04: the first set-up card asks only what is needed.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

describe("TownHall step screens", () => {
  test("the open step has Back and Next that skip locked steps", () => {
    const s = read("public/assets/steps.js");
    expect(s).toContain('x.state !== "locked"');
    expect(s).toContain("nav(steps, i, goto)");
    for (const label of ['"Back")', '"Next")']) expect(s).toContain(label);
  });
  test("optional set-up questions sit under More settings; who may vote stays in view", () => {
    const s = read("public/assets/organizer.js");
    const more = s.slice(s.indexOf("const moreBox"), s.indexOf("const form = el("));
    expect(more).toContain("More settings (optional)");
    for (const id of ["lr", "lg", "lw", "lq", "lc"]) expect(more).toContain(`for: "${id}"`);
    expect(more).not.toContain("Who may vote?");
    expect(s.slice(s.indexOf("const form = el("))).toContain("Who may vote?");
  });
});
