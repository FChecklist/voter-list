// 0.10.0 (the ReDoS fix): the email scan in src/vendor/masking.ts (scanPublic) was rewritten to run in one pass. It must find exactly what the 0.9.0 pattern found, in the same places, in the same order.
// The 0.9.0 file is kept in test/stress/reference/old-masking.ts. Every case compares the two on generated text.
import { describe, expect, test } from "bun:test";
import { emailMatches, scanPublic } from "../src/vendor/masking";
import * as OLD from "./stress/reference/old-masking";
import { hasContact } from "../src/reasons";

const rng = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const OLD_EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;   // the 0.9.0 pattern, written out again here so the test reads on its own

describe("the one-pass email scan finds what the 0.9.0 pattern found", () => {
  test("emailMatches: same matches, same places, on 20,000 random strings of address characters, @, dots, dashes, stars, spaces and marks", () => {
    const next = rng(2026); const alphabet = ["a", "b", "Z", "9", ".", ".", "-", "_", "%", "+", "@", "@", " ", "*", "x.example", "co.in", "!", "é", "'", "..", "@@"];
    let withMatch = 0;
    for (let i = 0; i < 20_000; i++) {
      const s = Array.from({ length: Math.floor(next() * 26) }, () => alphabet[Math.floor(next() * alphabet.length)]).join("");
      const want = [...s.matchAll(OLD_EMAIL)].map((m) => ({ index: m.index!, text: m[0] }));
      expect(emailMatches(s), JSON.stringify(s)).toEqual(want);
      if (want.length) withMatch++;
    }
    expect(withMatch).toBeGreaterThan(1000);   // the comparison is not between two empty answers
  });

  test("scanPublic: the same findings as 0.9.0 on 6,000 random strings with email addresses, phone numbers, ids and stars", () => {
    const next = rng(77); const alphabet = ["asha@sample.example", "********mple@example.com", "*a@b.co", "9876543210", "98765 43210", "+91 98765 43210", "919876543210", "09876543210", "987-654-3210", " ", " ", "abc", "A-101", "deadbeef1234", "x".repeat(14), "1234567890123", "@", ".", "-", "_", "q.r@s", "Tower 2, 304"];
    for (let i = 0; i < 6000; i++) {
      const s = Array.from({ length: Math.floor(next() * 8) }, () => alphabet[Math.floor(next() * alphabet.length)]).join("");
      expect(scanPublic(s), JSON.stringify(s)).toEqual(OLD.scanPublic(s));
      expect(scanPublic(s, { allow: ["9876543210"], forbidden: ["asha"] }), JSON.stringify(s)).toEqual(OLD.scanPublic(s, { allow: ["9876543210"], forbidden: ["asha"] }));
    }
  });

  test("known shapes: an address after a star is the masked form and is not a finding; two addresses are two findings; an address next to another keeps its own start", () => {
    expect(scanPublic("write to a@sample.example today").map((f) => f.sample)).toEqual(["a@sample.example"]);
    expect(scanPublic("*mple@example.com")).toEqual([]);
    expect(scanPublic("a@b.co c@d.co").map((f) => f.sample)).toEqual(["a@b.co", "c@d.co"]);
    expect(scanPublic("a@b.co@d.co").map((f) => f.sample)).toEqual(OLD.scanPublic("a@b.co@d.co").map((f) => f.sample));
    expect(scanPublic("no address here, only 12 words")).toEqual([]);
  });

  test("hasContact: text up to 1,000 characters is read as before; longer text is treated as holding a contact (no note is that long: the callers cut it to 120 first)", () => {
    expect(hasContact("Dues unpaid since March")).toBe(false);
    expect(hasContact("call 98765 43210")).toBe(true);
    expect(hasContact("a".repeat(1000))).toBe(false);
    expect(hasContact("a".repeat(1001))).toBe(true);
  });
});
