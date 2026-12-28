// 0.10.0, after the audit: small usability fixes, and the limit that bounds the scan. Each case says what the 0.9.0 code did and what is true now.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseDate } from "../src/text";
import { noContactDetails, MAX_SCANNED_CHARS } from "../src/lists";
import { rightsRefusal } from "../src/error-messages";
import { makeHarness, newList, type Harness, type Jar } from "./harness";

const HEAD = "Unit / House / Member ID,Name,Capacity,Phone,Email,Authorized to vote,Weight,Allowed to attend,Allowed to vote,Dues paid on,Reason";
const line = (unit: string, who: string, o: { voter?: string; weight?: string; attend?: string; vote?: string; dues?: string; reason?: string } = {}) =>
  [unit, `Person ${who}`, "Owner", `90000${String(who.charCodeAt(0)).padStart(5, "0")}`, `${who.toLowerCase()}@sample.example`, o.voter ?? "", o.weight ?? "", o.attend ?? "", o.vote ?? "", o.dues ?? "", o.reason ?? ""].join(",");
const csv = (...lines: string[]) => [HEAD, ...lines].join("\n");
interface W { h: Harness; jar: Jar; sid: string }
const world = async (): Promise<W> => { const h = await makeHarness(); const { jar, sid } = await newList(h, { ruleCode: 1 }); return { h, jar, sid }; };
const importCsv = (w: W, text: string, dryRun = false) => w.h.call("POST", `/api/lists/${w.sid}/records/import`, { format: "csv", text, dryRun }, w.jar);
const stored = (w: W) => w.h.raw.query("SELECT unit, is_voter, weight_milli, can_attend, can_vote, dues_paid_on FROM voters WHERE society_id = ? ORDER BY unit").all(w.sid) as Array<Record<string, unknown>>;

describe("dates written with the month in words are read (0.9.0 stored nothing for most of them)", () => {
  test("15-Nov-2026, 15 November 2026, 15 Nov 26 and the same with / or . between", () => {
    for (const s of ["15-Nov-2026", "15 November 2026", "15 Nov 26", "15-Nov-26", "15/Nov/2026", "15.nov.2026", "15 - Nov - 2026", "  15  NOV  2026 "]) expect(parseDate(s), s).toBe("2026-11-15");
    expect(parseDate("15 Sept 2026")).toBe("2026-09-15");
    expect(parseDate("1 Nov 2026")).toBe("2026-11-01");
    expect(parseDate("Nov 15, 2026")).toBe("2026-11-15"); expect(parseDate("November 5th, 2026")).toBe("2026-11-05"); // the US way of writing it, read for every country (0.27.0)
  });
  test("what is not a date is still not understood (undefined), and so is a day that does not exist", () => {
    for (const s of ["Pending", "Paid", "15 Foo 2026", "31 Nov 2026", "30 Feb 2024", "15 Nov", "15th Nov 2026", "15 Nov 202", "15-Nov-2026 paid"]) expect(parseDate(s), s).toBeUndefined();
  });
  test("through the real upload the date is stored, in a CSV", async () => {
    const w = await world();
    const r = await importCsv(w, csv(line("A-1", "A", { dues: "15-Nov-2026" }), line("A-2", "B", { dues: "15 November 2026" }), line("A-3", "C", { dues: "15 Nov 26" })));
    expect(r.status).toBe(200); expect(r.json.added).toBe(3);
    expect(stored(w).map((x) => x.dues_paid_on)).toEqual(["2026-11-15", "2026-11-15", "2026-11-15"]);
  });
});

describe("a dash, NA or N/A in Dues paid on or Weight is blank, as before; words are still refused", () => {
  for (const blank of ["-", "NA", "na", "N/A", "n/a", " N/A "]) {
    test(`'${blank}' in both columns: stored as blank (not paid, weight 1), the upload goes in`, async () => {
      const w = await world();
      const r = await importCsv(w, csv(line("A-1", "A", { dues: blank, weight: blank })));
      expect(r.status).toBe(200); expect(r.json.added).toBe(1); expect(r.json.rights?.wouldRefuse ?? null).toBeNull();
      expect(stored(w)).toEqual([{ unit: "A-1", is_voter: 1, weight_milli: null, can_attend: 1, can_vote: 1, dues_paid_on: null }]);
    });
  }
  for (const [col, word] of [["dues", "Pending"], ["dues", "Paid"], ["dues", "Rs 5000 paid"], ["weight", "1 vote"], ["weight", "Pending"], ["weight", "N/A 2"]] as const) {
    test(`'${word}' in ${col} is refused and nothing is stored`, async () => {
      const w = await world();
      const text = csv(line("A-1", "A", { [col]: word }));
      const dry = await importCsv(w, text, true);
      expect(dry.json.rights.wouldRefuse).toContain(col === "dues" ? "'Dues paid on' column" : "'Weight' column");
      const real = await importCsv(w, text);
      expect(real.status).toBe(400); expect(real.json.code).toBe("bad_rights"); expect(stored(w)).toEqual([]);
    });
  }
  test("two rows of one person, a dash on one and a blank on the other, agree", async () => {
    const w = await world();
    const r = await importCsv(w, csv(line("A-1", "A", { dues: "-", weight: "NA" }), line("A-1", "A")));
    expect(r.status).toBe(200); expect(r.json.added).toBe(1);
  });
});

describe("a dash or NA in a Yes / No right column", () => {
  test("a dash is No, as in 0.9.0 (restrictive, so it is kept); stored as No, never as a right", async () => {
    const w = await world();
    const r = await importCsv(w, csv(line("A-1", "A", { attend: "-", vote: "-" }), line("B-1", "B", { voter: "-" })));
    expect(r.status).toBe(200);
    expect(stored(w)).toEqual([
      { unit: "A-1", is_voter: 1, weight_milli: null, can_attend: 0, can_vote: 0, dues_paid_on: null },
      { unit: "B-1", is_voter: 0, weight_milli: null, can_attend: 1, can_vote: 1, dues_paid_on: null },
    ]);
  });
  for (const col of ["voter", "attend", "vote"] as const) for (const na of ["NA", "N/A"]) {
    test(`'${na}' in ${col}: 0.9.0 read it as blank (Yes, a permission), so it stays refused`, async () => {
      const w = await world();
      const r = await importCsv(w, csv(line("A-1", "A", { [col]: na })));
      expect(r.status).toBe(400); expect(r.json.code).toBe("bad_rights"); expect(stored(w)).toEqual([]);
    });
  }
});

describe("the refusal for rows that disagree names only the columns that differ", () => {
  test("rows differing in Weight only: Weight is named, the other five columns are not", async () => {
    const w = await world();
    const r = await importCsv(w, csv(line("A-1", "A", { weight: "1" }), line("A-1", "A", { weight: "3" })));
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/Rows 2, 3 are the same person with different answers in 'Weight'\. Please/);
    for (const other of ["Authorized to vote", "Allowed to attend", "Allowed to vote", "Dues paid on", "Reason"]) expect(r.json.error).not.toContain(other);
  });
  test("two differing columns are both named, in the sheet's own words", async () => {
    const w = await world();
    const dry = await importCsv(w, csv(line("A-1", "A", { attend: "Yes", dues: "01/01/2026" }), line("A-1", "A", { attend: "No", dues: "02/01/2026" }), line("B-1", "B")), true);
    expect(dry.json.rights.conflictFields).toEqual(["attend", "dues"]);
    expect(dry.json.rights.wouldRefuse).toContain("different answers in 'Allowed to attend', 'Dues paid on'. ");
    expect(dry.json.rights.wouldRefuse).not.toContain("Weight");
  });
  test("the sentence falls back to all columns if a caller gives no column list (an older shape)", () => {
    expect(rightsRefusal({ fields: ["voter", "weight"], headings: [], unreadable: [], contradictions: [], conflicts: [2, 3] })).toContain("'Authorized to vote', 'Weight'");
  });
});

describe("the attendance page turns its 'Make the list' button off when the check says the upload would be refused", () => {
  // the page cannot be run here (no browser); its source is read for the lines that do this
  const js = readFileSync(new URL("../public/assets/attendance.js", import.meta.url), "utf8");
  test("the check switches the button off from wouldRefuse, and a changed sheet switches it on again", () => {
    expect(js).toContain("make.disabled = !!(x.rights && x.rights.wouldRefuse);");
    expect(js).toMatch(/for \(const c of \[text, file, fmt, title, country\]\) for \(const ev of \["input", "change"\]\) c\.addEventListener\(ev, \(\) => \{ make\.disabled = false; \}\);/);
    expect(js.indexOf("const make = ")).toBeLessThan(js.indexOf("make.disabled"));   // the button exists before it is used
  });
  test("the organizer page already shows no button when refused", () => {
    expect(readFileSync(new URL("../public/assets/organizer.js", import.meta.url), "utf8")).toContain("x.willAdd && !(x.rights && x.rights.wouldRefuse) ?");
  });
});

describe("the most text a scan reads is bounded (a 12 MB request used to reach scanPublic whole through a reason)", () => {
  test("noContactDetails refuses over 20,000 letters without reading them, and still scans up to 20,000", () => {
    expect(MAX_SCANNED_CHARS).toBe(20_000);
    expect(() => noContactDetails("a".repeat(20_000), "the reason")).not.toThrow();
    expect(() => noContactDetails("a".repeat(20_001), "the reason")).toThrow("Please keep the reason under 20,000 letters.");
    expect(() => noContactDetails("1".repeat(12_000_000), "the reason")).toThrow("under 20,000 letters");
    expect(() => noContactDetails("call 9876543210 " + "a ".repeat(5000), "the reason")).toThrow("Please do not write mobile numbers or email addresses in the reason.");
  });
});
