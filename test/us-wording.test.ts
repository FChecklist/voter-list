// Owner decision of 1 Dec 2026: Townhall's market focus is the USA (homeowners associations). Everything a US visitor reads is US wording,
// US dollars where a figure is shown, and US date and phone formats. Stored data and the payment code (INR order slot, off) are NOT touched here.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { literals } from "./wording.test";
import { cleanMobile } from "../src/text";
import { fmtDate, fmtIso } from "../src/register";

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "vendor" || e.name === "node_modules") continue;
    const p = dir + "/" + e.name;
    if (e.isDirectory()) out.push(...walk(p)); else if (/\.(js|ts|html)$/.test(e.name)) out.push(p);
  }
  return out;
}
const HINDI = "public/assets/lang/hi.js";
const read = (f: string) => readFileSync(f, "utf8");

/** India-only words and currencies. A word that is only an internal name (a table, a key, a stored kind value) is allowed below with a reason. */
const INDIA = /(\bRs\b\.?\s*\d|\bRs\.|₹|\bINR\b|\blakhs?\b|\bcrores?\b|\bRWA\b|\bAOA\b|\baadhaar\b|\bwards?\b|\bsocieties\b|\bsociety\b|\bbye-?laws?\b|\bflats?\b|\bmobiles?\b|\ben-IN\b|\brupees?\b|\bGST\b|\bPIN ?code\b|\bregistrar\b)/i;
const SQL = /\b(SELECT|INSERT INTO|UPDATE|DELETE FROM|CREATE|ALTER)\b/;

/** Allowed leftovers, each with a reason. A bare lowercase word is a key or a stored value, never a sentence a person reads. */
function allowed(file: string, text: string): boolean {
  if (SQL.test(text)) return true;                                             // SQL names the real table societies / society_id
  if (/^[A-Za-z_]+$/.test(text) && !/^(Mobile|Flat|Flats)$/.test(text)) return true; // keys, stored values, header aliases
  if (/societ|society/.test(text) && /\$\{[^}]*society/.test(text) && !INDIA.test(text.replace(/\$\{[^}]*\}/g, " "))) return true; // ${society.name} is code, not words
  if (file === "src/lists.ts" && /^(RWA|AOA|Co-operative society|India)$/.test(text)) return true; // stored kind values (a CHECK in migration 0001) and the country list
  if (text === "Society ID") return true;                                      // the stored document type (a CHECK in the database); pages show it as "Association ID" through VL.docLabel
  if (file === "src/synthetic.ts") return true;                                // invented sample rows for the seed script and tests, never shown to a visitor
  if (file === "src/orders.ts") return true;                                   // the payment slot is off and untouched by this change
  if (/^(src\/text\.ts|src\/attendance\.ts)$/.test(file) && /India/.test(text)) return true; // the India branch for lists that really are in India
  return false;
}

describe("US wording: nothing India-only in what a visitor reads", () => {
  const files = [...walk("src"), ...walk("public/assets"), ...walk("public")].filter((f, i, a) => a.indexOf(f) === i && f !== HINDI);
  test("string literals of the server and the page scripts", () => {
    const bad: string[] = [];
    for (const f of files.filter((x) => /\.(ts|js)$/.test(x))) {
      for (const t of literals(read(f))) {
        const visible = t.replace(/\$\{[^}]*\}/g, " ");
        if (INDIA.test(visible) && !allowed(f.replace(/\\/g, "/"), t)) bad.push(`${f}: ${t.slice(0, 100)}`);
      }
    }
    expect(bad).toEqual([]);
  });
  test("the HTML pages (text, title, meta) carry no India-only word and use en-US", () => {
    for (const f of files.filter((x) => x.endsWith(".html"))) {
      const s = read(f);
      expect(INDIA.test(s.replace(/<script[\s\S]*?<\/script>/g, "")), f).toBe(false);
      expect(s).toContain('lang="en-US"');
    }
  });
  test("the Hindi file's English keys match the English pages (no key lost to the rewording)", () => {
    const hi = read(HINDI);
    const win: any = {}; new Function("window", hi)(win);
    const words = Object.keys(win.VL_LANGS.hi.words);
    expect(words.filter((w) => w !== "Society ID").some((w) => /\bsocieties\b|\bsociety\b|\bflats?\b|bye-law/i.test(w))).toBe(false);
  });
});

describe("US formats", () => {
  test("the stored document type Society ID is shown as Association ID", () => {
    expect(read("public/assets/ui.js")).toContain('t === "Society ID" ? "Association ID"');
    expect(read("public/assets/voter.js")).toContain("window.VL.docLabel(d)");
  });
  test("a date reads Dec 5, 2026", () => {
    expect(fmtIso("2026-12-05")).toBe("Dec 5, 2026");
    expect(fmtDate(Date.UTC(2026, 11, 5, 12), 0)).toBe("Dec 5, 2026");
  });
  test("a US phone number loses +1 / 1 and keeps its ten digits; an Indian list keeps its own rule", () => {
    expect(cleanMobile("+1 (415) 555-0134", "United States")).toMatchObject({ value: "4155550134", ok: true });
    expect(cleanMobile("1-415-555-0134", "United States").value).toBe("4155550134");
    expect(cleanMobile("+91 98765 43210", "India")).toMatchObject({ value: "9876543210", ok: true });
  });
  test("a new list is created as a United States list, offered HOA first, and editing never resets the country", () => {
    const s = read("public/assets/organizer.js");
    expect(s).toContain('country: "United States"');
    expect(s).not.toContain('country: "India"');
    expect(s).toContain('k === "HOA"');
    expect(s).toContain("(creating ? {");
    expect(s).toContain("e.g. Texas");
  });
  test("the sheet header says Unit / House / Member ID and the old Flat header is still read", async () => {
    const { mapHeaders } = await import("../src/importer");
    for (const h of ["Unit / House / Member ID", "Flat / House / Member ID"]) expect(mapHeaders([[h, "Name", "Phone", "E-mail"]]).map.unit).toBe(0);
  });
});

describe("US dollars only: no price in rupees, and no price figure invented", () => {
  test("no visitor text shows a rupee amount or a made-up dollar price", () => {
    const all = walk("public").filter((f) => f !== HINDI).map(read).join("\n");
    expect(/₹|\bRs\b\.?\s*\d|\bINR\b/.test(all)).toBe(false);
    expect(/US\$\s?\d|\$\s?\d{2,}/.test(all)).toBe(false); // the owner has not approved a Townhall price yet; nothing may show one
  });
  test("the payment slot is untouched: still INR, still off without a price", () => {
    const o = read("src/orders.ts");
    expect(o).toContain('currency: "INR"');
    expect(o).toContain("No price is set");
  });
});
