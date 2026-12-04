// The 139 mark: the Devanagari number, static and decorative, on every page and at the end of every email (owner ruling of 2 Dec 2026).
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { makeHarness } from "./harness";
import { MARK_139, sendMail } from "../src/auth";

const MARK = "\u0967\u0969\u096F";
const norm = (p: string) => p.split("\\").join("/");
const htmlPages = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? htmlPages(p) : p.endsWith(".html") ? [norm(p)] : []; });
const count = (s: string, needle: string) => s.split(needle).length - 1;
/** True when an <a> that opens before the mark is still open at the mark (audit A of 8e0a89c: an ancestor link was not seen). */
const insideLink = (html: string): boolean => {
  const before = html.slice(0, html.indexOf(MARK)).toLowerCase();
  const open = Math.max(before.lastIndexOf("<a "), before.lastIndexOf("<a>"), before.lastIndexOf("<a\n"), before.lastIndexOf("<a\t"));
  return open >= 0 && before.lastIndexOf("</a>") < open;
};

describe("the 139 mark", () => {
  test("the constant is exactly U+0967 U+0969 U+096F", () => {
    expect([...MARK_139].map((c) => c.codePointAt(0))).toEqual([0x967, 0x969, 0x96f]);
  });

  test("every served HTML page has the mark once, in its own aria-hidden lang=hi element with no link, no title and no Latin 139", () => {
    const pages = htmlPages("public");
    expect(pages.length).toBeGreaterThanOrEqual(8);
    for (const p of pages) {
      const html = readFileSync(p, "utf8");
      expect(count(html, MARK), `${p}: the mark must appear exactly once`).toBe(1);
      let found = 0;
      for (const e of html.matchAll(/<(\w+)([^>]*)>([^<]*)<\/\1>/g)) {
        if (!e[3]!.includes(MARK)) continue;
        found++;
        expect(e[3], p).toBe(MARK); // nothing else inside: no Latin 139, no explanation text
        expect(e[2], p).toContain('aria-hidden="true"');
        expect(e[2], p).toContain('lang="hi"');
        expect(e[2], p).toContain("mark139");
        expect(/\btitle=|\bhref=|aria-label/.test(e[2]!), `${p}: no tooltip, link or label`).toBe(false);
        expect(e[1], p).not.toBe("a");
      }
      expect(found, `${p}: the mark sits in its own element`).toBe(1);
      expect(insideLink(html), `${p}: the mark is not inside a link`).toBe(false);
      expect(/\b139\b/.test(html.replace(/<style[\s\S]*?<\/style>/g, "")), `${p}: no Latin 139`).toBe(false);
    }
  });

  test("the link check rejects a mark wrapped in a link, and accepts one after a closed link", () => {
    const span = `<span class="mark139" lang="hi" aria-hidden="true">${MARK}</span>`;
    expect(insideLink(`<footer><a href="/x">${span}</a></footer>`)).toBe(true);
    expect(insideLink(`<footer><A HREF="/x"><b>${span}</b></A></footer>`)).toBe(true);
    expect(insideLink(`<footer><a href="/terms/">Terms</a> ${span}</footer>`)).toBe(false);
    expect(insideLink(`<footer><abbr>x</abbr>${span}</footer>`)).toBe(false);
  });

  test("the mark is styled small and quiet (class mark139) in the shared stylesheet", () => {
    expect(readFileSync("public/assets/app.css", "utf8")).toContain(".mark139{");
  });

  test("every email ends with the mark, once, whatever the kind", async () => {
    const h = await makeHarness();
    const kinds = ["otp-staff", "otp-member-new", "voter-note", "sign-invite", "minutes-circulate", "sign-minutes", "co-organizer"];
    for (const [i, kind] of kinds.entries()) {
      await sendMail(h.env, `a${i}@example.com`, "Subject " + kind, "Hello.\n\nA body line.\n", kind, h.clock.now + i);
      await sendMail(h.env, `b${i}@example.com`, "Subject " + kind, "Already marked.\n\n" + MARK_139 + "\n", kind, h.clock.now + i);
    }
    const rows = h.raw.query("SELECT body, kind FROM mail_outbox").all() as { body: string; kind: string }[];
    expect(rows.length).toBe(kinds.length * 2);
    for (const r of rows) {
      expect(count(r.body, MARK), r.kind).toBe(1);
      expect(r.body.trimEnd().endsWith("\n\n" + MARK), r.kind).toBe(true);
      expect(/\b139\b/.test(r.body)).toBe(false);
    }
  });

  test("the real sign-in code email carries the mark once at its end", async () => {
    const h = await makeHarness();
    await h.staff("owner@example.com");
    const rows = h.raw.query("SELECT body FROM mail_outbox WHERE kind LIKE 'otp-%'").all() as { body: string }[];
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) { expect(count(r.body, MARK)).toBe(1); expect(r.body.trimEnd().endsWith(MARK)).toBe(true); }
  });

  test("no email leaves except through sendMail (so none can miss the mark)", () => {
    const hits: string[] = [];
    const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith(".ts") && !norm(p).includes("vendor") && /api\.resend\.com|email\/sending\/send/.test(readFileSync(p, "utf8"))) hits.push(norm(p)); } };
    walk("src"); walk("functions");
    expect(hits).toEqual(["src/auth.ts"]);
  });
});
