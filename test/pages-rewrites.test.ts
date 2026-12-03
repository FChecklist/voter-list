// 0.27.1 (UAT walk, 3 Dec 2026): Cloudflare Pages did not serve a rewrite to /v/index.html,
// /attend/index.html or /sign/index.html, so voter, attendance and signer links showed the
// organizer page. Each rewrite must target the folder (/v/, /attend/, /sign/) instead.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const rules = readFileSync("public/_redirects", "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));

describe("public/_redirects: voter, attendance and signer links", () => {
  for (const dir of ["v", "attend", "sign"]) {
    test(`/${dir}/* rewrites (200) to the folder /${dir}/, never to /${dir}/index.html`, () => {
      const rule = rules.find((l) => l.split(/\s+/)[0] === `/${dir}/*`);
      expect(rule, `a rule for /${dir}/*`).toBeDefined();
      expect(rule!.split(/\s+/)).toEqual([`/${dir}/*`, `/${dir}/`, "200"]);
    });
  }
  test("no rule rewrites to an index.html file", () => {
    for (const l of rules) expect(l, l).not.toMatch(/index\.html/);
  });
});
