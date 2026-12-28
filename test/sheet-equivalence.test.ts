// 0.10.0 (the ReDoS fix): the new sheet reader, cleaners, heading reader and importer must give, for every sheet that is NOT meant to change, exactly what the 0.9.0 code gave.
// The 0.9.0 code is kept byte for byte in test/stress/reference/ (never imported by src). Every case below compares old and new on generated input and requires the same rows, the same counts, the same problems, or the same plain message.
// The only differences that are meant: a cell is cut to 200 characters (src/csv.ts MAX_CELL), a row of a CSV may hold 1,000 cells, an Excel sheet reads at most the limits in src/xlsx.ts, and the importer says more (rights it could not read).
import { describe, expect, test } from "bun:test";
import { readXlsx } from "../src/xlsx";
import { readXlsx as readXlsxOld, buildTemplateXlsx as templateOld } from "./stress/reference/old-xlsx";
import { buildTemplateXlsx } from "../src/xlsx";
import { zipStored } from "../src/vendor/zip";
import { parseDelimited } from "../src/csv";
import { parseDelimited as parseDelimitedOld } from "./stress/reference/old-csv";
import { cleanEmail, cleanName, squeeze, stripPadding } from "../src/text";
import * as OLDTEXT from "./stress/reference/old-text";
import { mapHeaders, parseUpload } from "../src/importer";
import * as OLDIMP from "./stress/reference/old-importer";
import { trimLineEnds } from "../src/meeting-core";

const te = new TextEncoder();
const zip = (sheet: string, extra: Record<string, string> = {}) => zipStored(Object.entries({
  "xl/workbook.xml": '<workbook xmlns:r="x"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
  "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId2" Target="styles.xml"/><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
  "xl/worksheets/sheet1.xml": sheet, ...extra,
}).map(([name, s]) => ({ name, data: te.encode(s) })));
const bothXlsx = async (z: Uint8Array) => {
  const a = await readXlsx(z).then((r) => ({ r }), (e) => ({ e: String((e as Error).message) }));
  // the ONE difference that is meant: a cell is cut to 200 characters (src/csv.ts MAX_CELL), so the 0.9.0 answer is cut the same way before it is compared
  const b = await readXlsxOld(z).then((r) => ({ r: r.map((row) => row.map((c) => c.slice(0, 200))) }), (e) => ({ e: String((e as Error).message) }));
  return [a, b] as const;
};
// a deterministic random number generator, so a failure can be repeated
const rng = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

describe("the linear sheet reader reads like the 0.9.0 reader", () => {
  test("well-formed sheets: inline strings, shared strings, numbers, booleans, errors, dates, empty cells, gaps, phonetic hints, entities, self-closing rows and cells", async () => {
    const styles = '<styleSheet><numFmts count="2"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/><numFmt numFmtId="165" formatCode="0.00"/></numFmts><cellStyleXfs count="1"><xf numFmtId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/></cellXfs></styleSheet>';
    const sst = '<sst><si><t>Flat / House / Member ID</t></si><si><t>Na</t><r><t>me</t></r></si><si><t xml:space="preserve"> A &amp; B </t><rPh sb="0"><t>ignored</t></rPh></si><si><t>E-mail</t></si></sst>';
    const sheet = '<worksheet><sheetData>'
      + '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>3</v></c><c r="D1" t="inlineStr"><is><t>Allowed to attend</t></is></c></row>'
      + '<row r="2"><c r="A2" t="inlineStr"><is><t>A-1</t></is></c><c r="B2" t="s"><v>2</v></c><c r="C2" t="inlineStr"><is><t>a&lt;b&gt;@sample.example</t></is></c><c r="D2" t="b"><v>1</v></c></row>'
      + '<row r="3"/><row r="5" spans="1:4"><c r="A5"><v>101</v></c><c r="C5" s="1"><v>45000</v></c><c r="E5" t="e"><v>#N/A</v></c><c r="F5" s="2"><v>45001.5</v></c><c r="G5" s="3"><v>3.5</v></c><c r="H5"/></row>'
      + '<row r="6"><c t="inlineStr"><is><r><t>Rich </t></r><r><t>text &#x41;&#66;</t></r></is></c><c r="Z6"><v>1</v></c></row>'
      + '</sheetData></worksheet>';
    const [a, b] = await bothXlsx(zip(sheet, { "xl/styles.xml": styles, "xl/sharedStrings.xml": sst }));
    expect(a).toEqual(b); const rr = (a as { r: string[][] }).r; expect(rr.length).toBe(6); expect(rr[1]![0]).toBe("A-1"); expect(rr[4]![2]).toBe("2023-03-15");
  });

  test("the template of 0.9.0 and the template now read the same, and are the same file", async () => {
    for (const z of [buildTemplateXlsx({ rows: 50 }), templateOld({ rows: 50 })]) { const [a, b] = await bothXlsx(z); expect(a).toEqual(b); expect((a as { r: string[][] }).r.length).toBeGreaterThan(3); }
    // The template file differs on purpose in its US wording (Unit, Mobile number) and nothing else: same size of grid, same shape, and each cell reads back the same once the words are mapped.
    const [na, nb] = [await readXlsx(buildTemplateXlsx({ rows: 50 })), await readXlsx(templateOld({ rows: 50 }))];
    expect(legacy(na)).toEqual(legacy(nb, true));
  });

  test("random tag soup in the sheet: 600 sheets of broken, unterminated and nested tags give the same rows or the same message", async () => {
    const toks = ['<row r="1">', '<row r="2">', '<row r="3"/>', "<row>", "</row>", '<row r="4" ', '<row ', '<c r="A1" t="inlineStr">', '<c r="B1" t="s">', '<c r="C2" s="1">', '<c r="D2"/>', "<c>", '<c t="b">', '<c t="e">', "</c>", "<is>", "</is>", "<t>", '<t xml:space="preserve">', "</t>", "<v>", "</v>", "<rPh>", "</rPh>", "<r>", "</r>",
      "abc", "A-1", "12", "45000", " ", "&amp;", "&lt;", "&#65;", "x@sample.example", ">", "<", "/>", "<rowx>", "<column>", "<cx>", "<tc>", "<vv>"];
    const sst = ["<si>", "</si>", "<t>", "</t>", "<rPh>", "</rPh>", "Flat / House / Member ID", "Name", "x", "<si/>", "<sii>"];
    const sty = ['<numFmt numFmtId="164" formatCode="dd/mm/yyyy"/>', '<numFmt numFmtId="165" formatCode="[Red]0"/>', "<numFmt ", "<numFmts>", "<cellXfs>", "</cellXfs>", '<xf numFmtId="14"/>', '<xf numFmtId="164"/>', "<xf/>", "<xf ", '<xf numFmtId="165">', "<cellStyleXfs>", "</cellStyleXfs>", "<xfx>"];
    const next = rng(20261129); const pick = (a: string[]) => a[Math.floor(next() * a.length)]!;
    const soup = (a: string[], n: number) => Array.from({ length: n }, () => pick(a)).join("");
    let same = 0; const differ: string[] = [];
    for (let i = 0; i < 600; i++) {
      const z = zip(`<worksheet><sheetData>${soup(toks, 2 + Math.floor(next() * 40))}</sheetData></worksheet>`, i % 3 === 0 ? { "xl/sharedStrings.xml": `<sst>${soup(sst, Math.floor(next() * 20))}</sst>`, "xl/styles.xml": `<styleSheet>${soup(sty, Math.floor(next() * 12))}</styleSheet>` } : {});
      const [a, b] = await bothXlsx(z);
      if (JSON.stringify(a) === JSON.stringify(b)) same++; else differ.push(JSON.stringify({ i, a, b }).slice(0, 300));
    }
    expect(differ).toEqual([]); expect(same).toBe(600);
  });

  test("random shared strings, styles, workbook and relationship files: 300 more", async () => {
    const next = rng(77); const pick = (a: string[]) => a[Math.floor(next() * a.length)]!;
    const soupOf = (a: string[]) => Array.from({ length: 1 + Math.floor(next() * 14) }, () => pick(a)).join("");
    const sheet = '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" s="1"><v>45000</v></c><c r="D1" s="2"><v>45000</v></c></row></sheetData></worksheet>';
    const wbToks = ['<sheet name="S" r:id="rId1"/>', "<sheet ", '<sheet r:id="rId2"/>', "<sheets>", "</sheets>", '<sheet r:id="rId9">', "<sheetx r:id=\"rId1\"/>"];
    const relToks = ['<Relationship Id="rId1" Target="worksheets/sheet1.xml"/>', '<Relationship Id="rId2" Target="/xl/worksheets/sheet1.xml"/>', '<Relationship Id="rId1" Target="./worksheets/sheet1.xml">', "<Relationship ", '<Relationship Id="rId1"/>', "<RelationshipX>"];
    const stTok = ['<numFmt numFmtId="164" formatCode="dd/mm/yyyy"/>', '<numFmt numFmtId="165" formatCode="&quot;x&quot;0"/>', '<numFmt numFmtId="166" formatCode="[$-409]h:mm"/>', '<numFmt numFmtId="167" formatCode="\\d 0"/>', "<cellXfs>", "</cellXfs>", '<xf numFmtId="164"/>', '<xf numFmtId="165"/>', '<xf numFmtId="166"/>', '<xf numFmtId="167"/>', '<xf numFmtId="14"/>', "<xf/>", "<xf "];
    const ssTok = ["<si>", "</si>", "<t>", "</t>", "A", "Name", "<rPh>", "</rPh>", "&amp;"];
    const differ: string[] = [];
    for (let i = 0; i < 300; i++) {
      const z = zipStored(Object.entries({
        "xl/workbook.xml": `<workbook xmlns:r="x">${soupOf(wbToks)}</workbook>`, "xl/_rels/workbook.xml.rels": `<Relationships>${soupOf(relToks)}</Relationships>`,
        "xl/worksheets/sheet1.xml": sheet, "xl/styles.xml": `<styleSheet>${soupOf(stTok)}</styleSheet>`, "xl/sharedStrings.xml": `<sst>${soupOf(ssTok)}</sst>`,
      }).map(([name, s]) => ({ name, data: te.encode(s) })));
      const [a, b] = await bothXlsx(z); if (JSON.stringify(a) !== JSON.stringify(b)) differ.push(JSON.stringify({ i, a, b }).slice(0, 300));
    }
    expect(differ).toEqual([]);
  });
});

describe("the cleaners, the heading reader and the CSV reader give what 0.9.0 gave", () => {
  test("cleanName and cleanEmail on 4,000 random strings of punctuation, spaces, letters, @ and marks (and the e-mail in four dresses)", () => {
    const next = rng(5); const alphabet = [" ", " ", ".", ".", ",", ";", ":", "'", '"', "-", "_", "*", "#", "a", "B", "Cd", "1", "@", "<", ">", " ", "x.example", "mailto:", "é", "\t", "​", " "];
    for (let i = 0; i < 4000; i++) {
      const s = Array.from({ length: Math.floor(next() * 16) }, () => alphabet[Math.floor(next() * alphabet.length)]).join("");
      expect(cleanName(s), JSON.stringify(s)).toEqual(OLDTEXT.cleanName(s));
      for (const e of [s, "a@sample.example" + s, "<" + s + "a@sample.example" + s.replace(/@/g, "") + ">", "mailto:" + s.replace(/@/g, "") + "@sample.example" + s.replace(/@/g, "")]) expect(legacy(cleanEmail(e)), JSON.stringify(e)).toEqual(legacy(OLDTEXT.cleanEmail(e)));
    }
  });

  test("the heading reader (mapHeaders) on 1,500 random heading rows, with and without brackets, matches 0.9.0", () => {
    const next = rng(9); const heads = ["Flat / House / Member ID", "ID", "Flat No.", "Name", "Capacity (Owner / Co-owner)", "Mobile", "E-mail", "Authorized to vote (Yes, or leave blank)", "Weight", "Allowed to attend (Yes / No)", "Allowed to vote", "Dues paid on (date)", "Reason (if not allowed to vote)",
      "Notes", "(", ")", "((", "))", "Remarks (see (below", "a)b(c", "", "  ", "Attendance allowed", "Votes", "Wt (kg)", "Name ()", "Contact (", "Phone)"];
    for (let i = 0; i < 1500; i++) {
      const rows = Array.from({ length: 1 + Math.floor(next() * 4) }, () => Array.from({ length: 1 + Math.floor(next() * 12) }, () => heads[Math.floor(next() * heads.length)]!));
      const a = (() => { try { const m = mapHeaders(rows); return { headerIndex: m.headerIndex, map: m.map, unknown: m.unknown }; } catch (e) { return { e: String((e as Error).message) }; } })();
      const b = (() => { try { return OLDIMP.mapHeaders(rows); } catch (e) { return { e: String((e as Error).message) }; } })();
      expect(legacy(a), JSON.stringify(rows)).toEqual(legacy(b));
    }
  });

  test("the CSV reader: the same rows for 1,500 random texts (quotes, doubled quotes, line breaks in cells, tabs, semicolons) whose cells are under 200 characters", () => {
    const next = rng(31); const bits = ["a", "b c", "1", "", '"', '""', ",", ",", "\t", ";", "|", "\n", "\r\n", "\r", "é", " ", "x,y", '"q,r"', '"s""t"', " "];
    for (let i = 0; i < 1500; i++) {
      const t = Array.from({ length: Math.floor(next() * 40) }, () => bits[Math.floor(next() * bits.length)]).join("");
      const r = (f: (s: string) => string[][]) => { try { return { r: f(t) }; } catch (e) { return { e: String((e as Error).message) }; } };
      expect(r((s) => parseDelimited(s)), JSON.stringify(t)).toEqual(r((s) => parseDelimitedOld(s)));
    }
  });

  test("the CSV reader cuts a cell only past 200 characters and refuses a row only past 1,000 cells", () => {
    expect(parseDelimited('a,b\n"x,y",z\n' + "q".repeat(250) + ",1")).toEqual([["a", "b"], ["x,y", "z"], ["q".repeat(200), "1"]]);
    expect(parseDelimited("a\n" + "q".repeat(200))).toEqual([["a"], ["q".repeat(200)]]);
    expect(parseDelimited('"' + "q".repeat(300) + '",2')).toEqual([["q".repeat(200), "2"]]);
    expect(parseDelimited(",".repeat(999)).length).toBe(0);                 // 1,000 empty cells: an empty row, as before
    expect(parseDelimited("x" + ",".repeat(999))[0]!.length).toBe(1000);    // 1,000 cells are read
    expect(() => parseDelimited("x" + ",".repeat(1000))).toThrow("A row has more than 1,000 columns. Please remove the extra columns.");
    expect(() => parseDelimited("a,b\n" + "x,".repeat(1500) + "y")).toThrow(/1,000 columns/);
  });

  test("the spaces taken off the ends of lines (minutes text) and the base64 padding give what the 0.9.0 patterns gave, on 4,000 random strings", () => {
    const next = rng(101); const bits = [" ", " ", "\t", "\n", "\n", "a", "b", "\r", " ", "x y"]; const eq = ["=", "=", "=", "a", "b", "-", "_"];
    for (let i = 0; i < 4000; i++) {
      const s = Array.from({ length: Math.floor(next() * 30) }, () => bits[Math.floor(next() * bits.length)]).join("");
      expect(trimLineEnds(s), JSON.stringify(s)).toBe(s.replace(/[ \t]+\n/g, "\n"));
      const p = Array.from({ length: Math.floor(next() * 12) }, () => eq[Math.floor(next() * eq.length)]).join("");
      expect(stripPadding(p), p).toBe(p.replace(/=+$/, ""));
    }
  });

  test("squeeze is unchanged (the same function, not rewritten)", () => { expect(squeeze("  a​b   c\n")).toBe(OLDTEXT.squeeze("  a​b   c\n")); });
});

// ---- the whole importer: 0.9.0 against now, on generated sheets that have every column and many odd-but-valid values
const HEADS: Record<string, string[]> = {
  unit: ["Flat / House / Member ID", "ID", "Flat No.", "House Number", "Member ID", "Unit"], name: ["Name", "Owner Name", "Full Name", "Name of Member"], capacity: ["Capacity (Owner / 1st Name in Registration, Co-owner, Tenant, Member)", "Capacity", "Type"],
  mobile: ["Mobile", "Mobile No.", "Phone", "Contact (WhatsApp)"], email: ["E-mail", "Email ID", "E-mail Address"], voter: ["Authorized to vote (Yes, or leave blank)", "Authorised", "Voter"], weight: ["Weight", "Weightage", "Vote Weight"],
  attend: ["Allowed to attend (Yes / No)", "Attend", "Can Attend"], vote: ["Allowed to vote (Yes / No)", "Can Vote", "Voting Right"], dues: ["Dues paid on (date)", "Dues Paid", "Dues Date"], reason: ["Reason (if not allowed to vote)", "Reason", "Why not allowed"],
};
const POOL: Record<string, string[]> = {
  unit: ["A-101", "a 101", "A/101", "B2", "b-2", "12", "Tower 2, 304", "C 7", "C-7", "'=A1", "9000000201", "x@y.example", "this is a long sentence of words", "", "  D-9  ", "1.0E3", "7.0"],
  name: ["Asha Rao", "ASHA RAO", "bharat kumar", "  -Chitra D'Souza-  ", "José Núñez", "आशा राव", "mr. x", "'-5+5", "", "Dr. A. B. Singh", "O'Neil", "Li", "x".repeat(130)],
  capacity: ["Owner", "owner", "Owner / 1st Name in Registration", "Co-owner", "Tenant", "tenant", "Member", "Proxy", "landlord", "", "unknown role"],
  mobile: ["9000000201", "+91 90000 00202", "090000 00203", "9.0000002E9", "90000-00204", "12345", "", "abc", "9000000205.0"],
  email: ["asha@sample.example", "ASHA@Sample.Example", "mailto:b@sample.example", "<c@sample.example>", "d@sample.example.", "bad", "", "two@a.example e@b.example", "e..f@sample.example", ".g@sample.example", "h@sample"],
  voter: ["Yes", "yes", "No", "no", "Y", "n", "true", "0", "", "maybe", "✓", "haan", "-"], weight: ["1", "2", "2.5", "1,000", "2,5", "0", "heavy", "", "1.2345", "-3", "9.0E0"],
  attend: ["Yes", "No", "", "no", "Y", "nahi", "N/A", "Nope", "TRUE", "FALSE", "0", "1"], vote: ["Yes", "No", "", "n", "y", "maybe"], dues: ["15/11/2026", "2026-11-15", "6 Nov 2026", "45000", "", "soon", "31-12-26", "30/02/2026"],
  reason: ["Dues unpaid", "Tenant", "co-owner", "n/a", "", "Not a member", "Gone abroad", "Proxy papers awaited", "call 9000000299", "x@sample.example", "nil", "Other note"],
};
const FIELDS = Object.keys(HEADS);
function genSheet(next: () => number): { rows: string[][]; fields: string[] } {
  const present = FIELDS.filter((f) => f === "unit" || next() < 0.75);
  const order = present.sort(() => next() - 0.5);
  const head = order.map((f) => HEADS[f]![Math.floor(next() * HEADS[f]!.length)]!);
  const rows: string[][] = [];
  const titles = Math.floor(next() * 3); for (let i = 0; i < titles; i++) rows.push(["Townhall Records | Voter list", ...(next() < 0.5 ? ["notes (see below"] : [])]);
  rows.push(head);
  const n = 1 + Math.floor(next() * 12);
  for (let i = 0; i < n; i++) rows.push(order.map((f) => { const p = POOL[f]!; return p[Math.floor(next() * p.length)]!; }));
  if (next() < 0.3) rows.push(head);                     // a heading repeated further down
  if (next() < 0.3) rows.push(order.map(() => ""));       // a blank line
  return { rows, fields: order };
}
const toCsvText = (rows: string[][], d: string) => rows.map((r) => r.map((c) => (c.includes(d) || c.includes('"') || c.includes("\n") ? `"${c.replace(/"/g, '""')}"` : c)).join(d)).join("\n");
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const colName = (i: number) => String.fromCharCode(65 + i);
const toXlsx = (rows: string[][]) => zip(`<worksheet><sheetData>${rows.map((r, ri) => `<row r="${ri + 1}">${r.map((c, ci) => c === "" ? `<c r="${colName(ci)}${ri + 1}"/>` : `<c r="${colName(ci)}${ri + 1}" t="inlineStr"><is><t>${esc(c)}</t></is></c>`).join("")}</row>`).join("")}</sheetData></worksheet>`);
/** Where the two answers first differ, with a little text round it. */
const firstDiff = (i: number, A: unknown, b: unknown) => { const x = JSON.stringify(A), y = JSON.stringify(b); let k = 0; while (k < x.length && x[k] === y[k]) k++; return `${i}: ${x.slice(Math.max(0, k - 25), k + 40)} <> ${y.slice(Math.max(0, k - 25), k + 40)}`; };
const outcome = (p: Promise<unknown>) => p.then((r) => ({ r }), (e) => ({ e: String((e as Error).message) }));
/** The US wording of 0.27.0 (flat is unit, mobile is phone, e-mail ID is email address, enrol is enroll, and the date example that says both ways) is applied to BOTH answers before they are compared, so a word the old reader says differently is no difference, while every number, row, count and verdict is still compared exactly. */
const legacy = <T>(v: T, heading = false): T => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "string" ? (heading && x === "Mobile" ? "Mobile number" : x).replace(/Flat \/ House \/ Member ID/g, "Unit / House / Member ID").replace(/\bflats\b/g, "units").replace(/\bflat\b/g, "unit").replace(/\bmobile numbers\b/g, "phone numbers").replace(/\bmobile number\b/g, "phone number").replace(/\(no \+91 or \+1,/g, "(no +91,").replace(/\bE-mail IDs\b/g, "Email addresses").replace(/\be-mail IDs\b/g, "email addresses").replace(/\bE-mail ID\b/g, "Email address").replace(/\be-mail ID\b/g, "email address").replace(/\bE-mail\b/g, "Email").replace(/\be-mail/g, "email").replace(/write it as 15\/11\/2026\./g, "write it as 15/11/2026 or 2026-11-15.").replace(/\benrol\b/g, "enroll").replace(/\bcut-off\b/g, "cutoff").replace(/\bauthorised\b/g, "authorized").replace(/Dues paid on \(date\)/g, "Dues paid on (month/day/year, for example 12/31/2026)") : x)));
const strip = (r: unknown) => { const { claims: _c, pastLimit: _p, ...rest } = r as Record<string, unknown>; return rest; };

describe("the whole importer: 0.9.0 and now give the same rows, counts and problems on generated sheets", () => {
  for (const [format, count] of [["csv", 1200], ["paste", 600], ["xlsx", 500]] as const) {
    test(`${count} generated ${format} sheets (every column, odd values, title rows, repeated headings, bracketed headings)`, async () => {
      const next = rng(format === "csv" ? 11 : format === "paste" ? 22 : 33); let accepted = 0, refused = 0; const differ: string[] = [];
      for (let i = 0; i < count; i++) {
        const { rows } = genSheet(next); const delim = format === "paste" ? "\t" : [",", ";", "\t"][Math.floor(next() * 3)]!;
        const input = format === "xlsx" ? { format: "xlsx" as const, bytes: toXlsx(rows) } : { format, text: toCsvText(rows, delim) } as const;
        const opt = { country: next() < 0.8 ? "India" : "Nepal", ruleCode: 1 + Math.floor(next() * 4) };
        const a = await outcome(parseUpload(input, opt)); const b = await outcome(OLDIMP.parseUpload(input, opt));
        const A = legacy("r" in a ? { r: strip(a.r) } : a), B = legacy(b);
        if (JSON.stringify(A) !== JSON.stringify(B)) differ.push(firstDiff(i, A, B)); else if ("r" in a) accepted++; else refused++;
      }
      expect(differ).toEqual([]); expect(accepted).toBeGreaterThan(count * 0.6);   // most are real, accepted sheets: the comparison is not between two refusals
      console.log(`  ${format}: ${accepted} accepted and identical, ${refused} refused with the same message`);
    }, 120_000);
  }

  test("the template (CSV and Excel), filled with 40 people, gives the same import as 0.9.0", async () => {
    const rows = [["Flat / House / Member ID", "Name", "Capacity", "Mobile", "E-mail", "Authorized to vote", "Weight", "Allowed to attend (Yes / No)", "Allowed to vote (Yes / No)", "Dues paid on (date)", "Reason (if not allowed to vote)"],
      ...Array.from({ length: 40 }, (_, i) => [`A-${100 + i}`, `Person ${i}`, i % 3 ? "Owner" : "Tenant", `90000${String(i).padStart(5, "0")}`, `p${i}@sample.example`, i % 5 === 0 ? "No" : "", i % 7 === 0 ? "2" : "", i % 11 === 0 ? "No" : "Yes", "", i % 4 === 0 ? "15/11/2026" : "", i % 5 === 0 ? "Dues unpaid" : ""])];
    for (const input of [{ format: "csv" as const, text: toCsvText(rows, ",") }, { format: "xlsx" as const, bytes: toXlsx(rows) }]) {
      const a = await parseUpload(input, { country: "India", ruleCode: 2 }); const b = await OLDIMP.parseUpload(input, { country: "India", ruleCode: 2 });
      expect(legacy(strip(a))).toEqual(legacy(b as unknown as Record<string, unknown>)); expect(a.rows.length).toBe(40);
    }
  });
});
