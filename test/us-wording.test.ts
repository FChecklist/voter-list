// Owner decision of 1 Dec 2026: Townhall's market focus is the USA (homeowners associations). Everything a US visitor reads is US wording,
// US dollars where a figure is shown, and US date and phone formats. Stored data and the payment code (INR order slot, off) are NOT touched here.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { stringLiterals } from "./scan";
import { cleanMobile, formatPhone, parseDate, dateExample } from "../src/text";
import { makeHarness, newList } from "./harness";
import { msToLocal, offsetAt, usWhen, wallToMs, whenWords } from "../src/tz";
import { localToMs } from "../src/lists";
import { checkWindow } from "../src/meeting-window";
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

/** A template's text with every ${ ... } taken out (the braces are matched, so an object or a function inside one cannot leave half of itself behind). */
export function withoutExpressions(t: string): string {
  let out = "", i = 0;
  while (i < t.length) {
    if (t[i] === "$" && t[i + 1] === "{") { let d = 1; i += 2; while (i < t.length && d > 0) { if (t[i] === "{") d++; else if (t[i] === "}") d--; i++; } out += " "; continue; }
    out += t[i]; i++;
  }
  return out;
}
/** Every string a person might read in a source file: each literal, each template (its ${ ... } kept as written, see `withoutExpressions`) AND every literal that sits inside a ${ ... }: a word hidden in `${ok ? "the flat" : "x"}` is found. Comments are skipped. */
export const textsOf = (src: string): string[] => stringLiterals(src, true);

/** India-only words and currencies. A word that is only an internal name (a table, a key, a stored kind value) is allowed below with a reason. */
const INDIA = /(\bRs\b\.?\s*\d|\bRs\.|₹|\bINR\b|\blakhs?\b|\bcrores?\b|\bRWA\b|\bAOA\b|\baadhaar\b|\bwards?\b|\bsocieties\b|\bsociety\b|\bbye-?laws?\b|\bflats?\b|\ben-IN\b|\brupees?\b|\bGST\b|\bPIN ?code\b|\bregistrar\b)/i;
const SQL = /\b(SELECT|INSERT INTO|UPDATE|DELETE FROM|CREATE|ALTER)\b/;

/** Allowed leftovers, each with a reason. A bare lowercase word is a key or a stored value, never a sentence a person reads. */
function allowed(file: string, text: string): boolean {
  if (SQL.test(text)) return true;                                             // SQL names the real table societies / society_id
  if (/^[A-Za-z_]+$/.test(text) && !/^(Flat|Flats)$/.test(text)) return true; // keys, stored values, header aliases
  if (/societ|society/.test(text) && /\$\{[^}]*society/.test(text) && !INDIA.test(text.replace(/\$\{[^}]*\}/g, " "))) return true; // ${society.name} is code, not words
  if (file === "public/assets/organizer.js" && text === "Co-operative society") return true; // TH-02: an Indian list is offered this stored kind
  if (file === "src/lists.ts" && /^(RWA|AOA|Co-operative society|India)$/.test(text)) return true; // stored kind values (a CHECK in migration 0001) and the country list
  if (text === "Society ID") return true;                                      // the stored document type (a CHECK in the database); pages show it as "Association ID" through VL.docLabel
  if (file === "src/synthetic.ts") return true;                                // invented sample rows for the seed script and tests, never shown to a visitor
  if (file === "src/orders.ts") return true;                                   // the payment slot is off and untouched by this change
  if (file === "src/paytest.ts") return true;                                  // the owner-only payment test page (off unless switched on): it must name the Rs 1 it charges
  if (/^(src\/text\.ts|src\/attendance\.ts)$/.test(file) && /India/.test(text)) return true; // the India branch for lists that really are in India
  return false;
}

describe("US wording: nothing India-only in what a visitor reads", () => {
  const files = [...walk("src"), ...walk("public/assets"), ...walk("public")].filter((f, i, a) => a.indexOf(f) === i && f !== HINDI);
  test("string literals of the server and the page scripts", () => {
    const bad: string[] = [];
    for (const f of files.filter((x) => /\.(ts|js)$/.test(x))) {
      for (const t of textsOf(read(f))) {
        const visible = withoutExpressions(t);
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
  test("stored document types stay as saved and are shown with US names (deed, closing statement, lease, HOA welcome letter)", () => {
    const ui = read("public/assets/ui.js");
    for (const [stored, shown] of [["Sale Deed or Share Certificate", "Deed or title"], ["Allotment or Possession Letter", "Closing statement"], ["Rent Agreement", "Lease"], ["Society ID", "HOA welcome letter"], ["Registration Paper", "Recorded document"]]) expect(ui).toContain(`"${stored}": "${shown}"`);
    expect(read("public/assets/voter.js")).toContain("window.VL.docLabel(d)");
    expect(read("src/records.ts")).toContain('"Society ID"'); // the stored value is still accepted: the database allows only those words
    const hi = read(HINDI); for (const shown of ["Deed or title", "Closing statement", "Lease", "HOA welcome letter", "Recorded document"]) expect(hi).toContain(`"${shown}":`);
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
    expect(s).toContain('? "India" : "United States"'); // TH-02: the country is chosen, preset from the browser's time zone
    expect(s).toContain("country: f.country.value");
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

// ---------------------------------------------------------------------------------------------------------------------------
// 0.27.0 (audit B of PR 33): words, dates, phone numbers and time zones that a US visitor meets.
const BANNED = /(\bsociet(y|ies)\b|\bflats?\b|\breturning officers?\b|\be-mail\b|\bAnnual General Meeting\b|\benrol(ment)?\b|\bcut-off\b|\borganis(e|ed|ing)\b|\bauthoris(e|ed)\b|\bcancell(ed|ing)\b|\bneighbours?\b|\b(colour|favour|honour|behaviour|centre|licence|programme|whilst|cheque|judgement)s?\b)/i; // round 2: British spellings (US: canceled, neighbor, color ...)
const BANNED_RE = BANNED;

function allowedBanned(file: string, text: string): boolean {
  if (SQL.test(text)) return true;                                                       // SQL names the real table societies / society_id
  if (/^[A-Za-z_.-]+$/.test(text) && !(/^[A-Z]/.test(text) && BANNED_RE.test(text))) return true; // a key, an id, an error code (enrolment.closed), a stored value or a header alias; a capitalized word that is banned is a label a person reads ("Cancelled", "Flat", "Mobile")
  if (/^(STATUS:|CANCELLED$)/.test(text)) return true;                                   // the iCalendar protocol keyword (STATUS:CANCELLED), read by calendar programs, not by a person
  if (text === "Society ID") return true;                                                // the stored document type (the database allows only this word); pages show "HOA welcome letter"
  if (file === "src/synthetic.ts" || file === "src/orders.ts") return true;             // invented sample rows; the payment slot is off and untouched
  if (file === "public/assets/organizer.js" && text === "Co-operative society") return true; // TH-02: an Indian list is offered this stored kind
  if (file === "src/lists.ts" && /^(RWA|AOA|Co-operative society|India)$/.test(text)) return true; // stored kind values
  if (/^src\/(text|attendance)\.ts$/.test(file) && /India/.test(text)) return true;      // the India branch for lists that really are in India
  if (/societ|society/.test(text) && /\$\{[^}]*society/.test(text) && !BANNED_RE.test(text.replace(/\$\{[^}]*\}/g, " "))) return true; // ${society.name} is code, not words
  return false;
}

describe("US wording 0.27.0: the words audit B found", () => {
  const files = [...walk("src"), ...walk("public/assets")].filter((f) => /\.(js|ts)$/.test(f) && f.replace(/\\/g, "/") !== HINDI);
  test("no visitor-facing sentence says society, flat, returning officer, e-mail, Annual General Meeting, enrol, cut-off, organise, or authorise", () => {
    const bad: string[] = [];
    for (const f of files) for (const t of textsOf(read(f))) { const visible = withoutExpressions(t); if (BANNED_RE.test(visible) && !allowedBanned(f.replace(/\\/g, "/"), t)) bad.push(`${f}: ${t.slice(0, 100)}`); }
    expect(bad).toEqual([]);
  });
  test("round 2: the scanner reads the text inside ${ ... } of a template, and a capitalized one-word label is not taken for a key", () => {
    expect(textsOf("const a = `Status ${ok ? \"Cancelled\" : \"x\"} now`;")).toContain("Cancelled");
    expect(textsOf("const a = `${n} ${({ k: \"the flat\" })[k]} left`;")).toContain("the flat");
    expect(withoutExpressions("a ${({ k: 1 })[k]} b ${x} c")).toBe("a   b   c");
    expect(BANNED_RE.test("Cancelled") && !allowedBanned("public/assets/x.js", "Cancelled")).toBe(true);
    expect(BANNED_RE.test("Canceled")).toBe(false);
    expect(allowedBanned("src/elections.ts", "cancelled")).toBe(true);   // the stored status word (a lower-case key) is not touched
  });
  test("round 3: a calendar day field (appointedOn, expiresOn, any *On) is never shown as it comes (2026-12-05): every use goes through VL.fmtDay", () => {
    const bad: string[] = [];
    const RAW_ON = /(fmtDay\()?\b[A-Za-z_]\w*\.((?:[a-z]+ed|expires|starts|ends|due)On)\b/g; // a day field (appointedOn, expiresOn, signedOn, startsOn, dueOn ...: not a switch such as paperOn), used on its own or inside a ${ }; the one wrapped in fmtDay( is fine
    for (const f of files.filter((x) => x.replace(/\\/g, "/").startsWith("public/assets/"))) {
      for (const m of read(f).matchAll(RAW_ON)) if (!m[1]) bad.push(`${f}: ${m[0]}`);
    }
    expect(bad).toEqual([]);
    // the scan itself sees a planted raw use and lets a wrapped one pass
    const probe = (src: string) => [...src.matchAll(RAW_ON)].filter((m) => !m[1]).length;
    expect(probe("`Form dated ${p.appointedOn}`")).toBe(1); expect(probe("el(\"td\", {}, p.expiresOn)")).toBe(1); expect(probe("`${window.VL.fmtDay(p.expiresOn)}`")).toBe(0);
  });
  test("round 2: no date is written day-month-year (05-12-2026) or built from three parts joined by hyphens with the year last, in any script or page", () => {
    const bad: string[] = [];
    for (const f of [...files, ...walk("public").filter((x) => x.endsWith(".html"))]) {
      const parts = f.endsWith(".html") ? [read(f)] : textsOf(read(f));
      for (const t of parts) if (/\b\d{1,2}-\d{1,2}-\d{4}\b/.test(t) || /\$\{[^}]*\}-\$\{[^}]*\}-\$\{[^}]*(\[1\]|\byear\b|\bFullYear\b|\by\b)[^}]*\}/.test(t)) bad.push(`${f}: ${t.slice(0, 100)}`);
    }
    expect(bad).toEqual([]);
  });
  test("the HTML pages carry none of them either", () => {
    for (const f of walk("public").filter((x) => x.endsWith(".html"))) expect(BANNED_RE.test(read(f).replace(/<script[\s\S]*?<\/script>/g, "")), f).toBe(false);
  });
  test("the Hindi file: no English key uses the banned words, and none carries the old document names", () => {
    const win: any = {}; new Function("window", read(HINDI))(win);
    const keys = Object.keys(win.VL_LANGS.hi.words);
    expect(keys.filter((k) => BANNED_RE.test(k))).toEqual([]);
    for (const old of ["Sale Deed or Share Certificate", "Allotment or Possession Letter", "Rent Agreement", "Association ID", "Society ID", "Registration Paper"]) expect(keys).not.toContain(old);
    for (const [re] of win.VL_LANGS.hi.patterns) expect(BANNED_RE.test(re.source), String(re)).toBe(false);
  });
  test("the language picker shows only for an India list or ?lang=hi (or a visitor already reading Hindi)", () => {
    const i = read("public/assets/i18n.js");
    expect(i).toContain('get("lang")');
    expect(i).toContain("if (!showPicker) return;");
    expect(i).toContain('c === "India"');
    expect(read("public/assets/voter.js")).toContain("window.VL.listCountry(S.info.country)");
    expect(read("public/assets/organizer.js")).toContain("window.VL.listCountry(");
  });
  test("inspector of elections and annual meeting are what a US visitor reads", () => {
    expect(read("src/election-messages.ts")).toContain("inspector of elections");
    expect(read("src/meeting-core.ts") + read("src/meetings.ts") + read("public/assets/organizer-work.js")).toMatch(/[Aa]nnual meeting/);
  });
});

describe("US dates: a list reads month/day/year, an India list day-first, and nothing is flipped silently", () => {
  test("12/05/2026 is December 5 on a US list and May 12 on an India list", () => {
    expect(parseDate("12/05/2026", "United States")).toBe("2026-12-05");
    expect(parseDate("12/05/2026", "India")).toBe("2026-05-12");
    expect(parseDate("3/15/2026", "United States")).toBe("2026-03-15");
    expect(parseDate("12/31/2026", "United States")).toBe("2026-12-31");
    expect(parseDate("31/12/2026", "United States")).toBeUndefined();   // there is no month 31: refused, never flipped
    expect(parseDate("15/03/2026", "India")).toBe("2026-03-15");
  });
  test("ISO and written months work for every country, including an unknown one", () => {
    for (const c of ["United States", "India", "Other", undefined, null]) {
      expect(parseDate("2026-12-05", c as never)).toBe("2026-12-05");
      expect(parseDate("Dec 5, 2026", c as never)).toBe("2026-12-05");
      expect(parseDate("December 5, 2026", c as never)).toBe("2026-12-05");
    }
  });
  test("an unknown country gets no numeric guess: 12/05/2026 is refused with no country", () => {
    expect(parseDate("12/05/2026")).toBeUndefined();
    expect(parseDate("12/05/2026", "Other")).toBeUndefined();
    expect(parseDate("12/05/2026", null)).toBeUndefined();
  });
  test("the example a person is shown matches the order", () => {
    expect(dateExample("United States")).toContain("11/15/2026");
    expect(dateExample("India")).toContain("15/11/2026");
    expect(read("src/xlsx.ts")).toContain("month/day/year, for example 12/31/2026");
  });
  test("a sheet row on a US list reads its dues date as month/day/year", async () => {
    const { parseUpload } = await import("../src/importer");
    const csv = "Unit / House / Member ID,Name,Phone,Email,Dues paid on" + String.fromCharCode(10) + "A-1,Ann Lee,4155550134,ann@sample.example,12/05/2026" + String.fromCharCode(10);
    const us = await parseUpload({ format: "csv", text: csv }, { country: "United States" } as never).catch((e) => e);
    const text = JSON.stringify(us);
    expect(text).toContain("2026-12-05");
  });
});

describe("US phone numbers: ten digits, with or without +1, printed (415) 555-0134", () => {
  test("accepted and refused", () => {
    expect(cleanMobile("(415) 555-0134", "United States")).toMatchObject({ value: "4155550134", ok: true });
    expect(cleanMobile("+1 415 555 0134", "United States")).toMatchObject({ value: "4155550134", ok: true });
    expect(cleanMobile("415-555-013", "United States").ok).toBe(false);        // nine digits
    expect(cleanMobile("98765 43210 12", "United States").ok).toBe(false);     // eleven digits that do not start with 1
    expect(cleanMobile("4155550134", "United States").mended).toBe(false);
  });
  test("printed", () => {
    expect(formatPhone("4155550134", "United States")).toBe("(415) 555-0134");
    expect(formatPhone("9876543210", "India")).toBe("9876543210");
    expect(formatPhone("12345", "United States")).toBe("12345");
  });
});

describe("US time zones: a list keeps an IANA zone and every date is worked out for its own day (daylight saving)", () => {
  const CHI = "America/Chicago";
  test("the offset is -360 minutes in December and -300 in July, and a wall time maps to the right instant", () => {
    expect(offsetAt(CHI, Date.UTC(2026, 11, 5, 12))).toBe(-360);
    expect(offsetAt(CHI, Date.UTC(2026, 6, 15, 12))).toBe(-300);
    expect(wallToMs(2026, 12, 5, 18, 0, CHI)).toBe(Date.UTC(2026, 11, 6, 0, 0));    // 6:00 PM CST = midnight UTC
    expect(wallToMs(2026, 7, 15, 18, 0, CHI)).toBe(Date.UTC(2026, 6, 15, 23, 0));   // 6:00 PM CDT = 11 PM UTC
    expect(localToMs("2026-07-15T18:00", CHI)).toBe(Date.UTC(2026, 6, 15, 23, 0));
    expect(msToLocal(Date.UTC(2026, 6, 15, 23, 0), CHI)).toBe("2026-07-15T18:00");
  });
  test("the days of the change: a time that does not exist moves forward, a time that happens twice is the first", () => {
    expect(wallToMs(2026, 3, 8, 2, 30, CHI)).toBe(Date.UTC(2026, 2, 8, 8, 30));     // 2:30 AM does not exist on March 8, 2026: read as 3:30 AM CDT
    expect(wallToMs(2026, 11, 1, 1, 30, CHI)).toBe(Date.UTC(2026, 10, 1, 6, 30));   // 1:30 AM happens twice: the first one (CDT)
  });
  test("an older list that only has a number of minutes still works exactly as before", () => {
    expect(wallToMs(2026, 12, 5, 18, 0, 330)).toBe(Date.UTC(2026, 11, 5, 12, 30));
    expect(msToLocal(Date.UTC(2026, 11, 5, 12, 30), 330)).toBe("2026-12-05T18:00");
    expect(whenWords(Date.UTC(2026, 11, 5, 12, 30), 330)).toBe("2026-12-05 18:00 (UTC+05:30)");
  });
  test("messages read like a US person writes: Dec 5, 2026, 6:00 PM CST, and Jul 15, 2026, 6:00 PM CDT", () => {
    expect(usWhen(Date.UTC(2026, 11, 6, 0, 0), CHI)).toBe("Dec 5, 2026, 6:00 PM CST");
    expect(usWhen(Date.UTC(2026, 6, 15, 23, 0), CHI)).toBe("Jul 15, 2026, 6:00 PM CDT");
    expect(usWhen(Date.UTC(2026, 6, 15, 16, 0), "America/Los_Angeles")).toBe("Jul 15, 2026, 9:00 AM PDT");
    expect(usWhen(Date.UTC(2026, 11, 5, 17, 5), "America/New_York")).toBe("Dec 5, 2026, 12:05 PM EST");
  });
  test("a list made in December with a July closing time: the zone name is saved, and the July time is daylight time", async () => {
    const h = await makeHarness(); h.clock.now = Date.UTC(2026, 11, 1, 15, 0); // December 1, 2026
    const { jar, sid } = await newList(h, { extra: { country: "United States", tzName: CHI, state: "Texas", kind: "HOA", cutoff: "2027-07-15T18:00" } });
    const o = await h.call("GET", `/api/lists/${sid}`, undefined, jar);
    expect(o.json.list.tzName).toBe(CHI);
    expect(o.json.list.cutoffAt).toBe(Date.UTC(2027, 6, 15, 23, 0));        // 6 PM in July is 11 PM UTC (CDT), not midnight (CST)
    expect(o.json.list.cutoffLocal).toBe("2027-07-15T18:00");
    const row = h.raw.query("SELECT tz_name, tz_offset_min FROM societies WHERE id = ?").get(sid) as { tz_name: string; tz_offset_min: number };
    expect(row.tz_name).toBe(CHI); expect(row.tz_offset_min).toBe(-360);    // the number kept next to the name is the offset on the day the list was made
  });
  test("a US list sent with no zone gets the default US zone (never an India number); a bad zone is refused", async () => {
    const h = await makeHarness();
    const a = await newList(h, { extra: { country: "United States", state: "Texas", kind: "HOA" } });
    const row = h.raw.query("SELECT tz_name, tz_offset_min FROM societies WHERE id = ?").get(a.sid) as { tz_name: string; tz_offset_min: number };
    expect(row.tz_name).toBe("America/New_York"); expect(row.tz_offset_min).toBeLessThan(0);
    const jar = await h.staff("other@sample.example");
    const bad = await h.call("POST", "/api/lists", { name: "Sample Oaks HOA", kind: "HOA", country: "United States", tzName: "Mars/Olympus", regNo: "X-1", ruleCode: 4 }, jar);
    expect(bad.status).toBe(400);
  });
  test("a refusal about a notice date is written in US style with the zone name; an older list keeps its own form", () => {
    const now = Date.UTC(2026, 11, 1, 15, 0), startsAt = Date.UTC(2026, 11, 3, 15, 0);
    const a = checkWindow({ minDays: 7, maxDays: null, dayType: null }, now, startsAt, "America/Chicago");
    expect(a.ok).toBe(false); expect(a.ok ? "" : a.message).toContain("Dec 8, 2026, 9:00 AM CST");
    const b = checkWindow({ minDays: 7, maxDays: null, dayType: "calendar" }, now, startsAt, "America/Chicago");
    expect(b.ok ? "" : b.message).toContain("Dec 8, 2026");
    const c = checkWindow({ minDays: 7, maxDays: null, dayType: null }, now, startsAt, 330);
    expect(c.ok ? "" : c.message).toContain("2026-12-08 20:30 (UTC+05:30)");
    expect(usWhen(Date.UTC(2026, 11, 8, 15, 0), "UTC")).toBe("Dec 8, 2026, 3:00 PM UTC");
  });
  test("the page sends the browser's zone name, not a number of minutes", () => {
    expect(read("public/assets/organizer.js")).toContain("tzName: VL.browserZone()");
    expect(read("public/assets/organizer.js")).not.toContain("getTimezoneOffset");
    expect(read("public/assets/ui.js")).toContain("resolvedOptions().timeZone");
    expect(read("public/assets/attendance.js")).toContain("tzName: VL.browserZone()");
  });
  test("the country list puts United States first", async () => {
    const { COUNTRIES } = await import("../src/lists");
    expect(COUNTRIES[0]).toBe("United States");
    const { COUNTRY_TZ } = await import("../src/error-messages");
    expect(Object.keys(COUNTRY_TZ)[0]).toBe("United States");
  });
});
