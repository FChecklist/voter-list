// Worker for test/sheet-stress.test.ts: builds ONE worst-case input at the full allowed size, runs the reader on it and prints the milliseconds the reading took
// (building the input is not timed). Run as `bun test/stress/worker.ts <case>`; the test kills it if it takes too long, so a quadratic reader cannot hang the suite.
import { deflateRawSync } from "node:zlib";
import { parseUpload } from "../../src/importer";
import { readXlsx } from "../../src/xlsx";
import { crc32 } from "../../src/vendor/zip";
import { looksPrivate } from "../../src/audit";
import { noContactDetails } from "../../src/lists";
import { hasContact } from "../../src/reasons";
import { longText } from "../../src/meeting-core";
import { scanPublic } from "../../src/vendor/masking";
import { makeHarness, newList } from "../harness";
import { MAX_TEXT_BYTES, toCsv } from "../../src/csv";

const te = new TextEncoder();
const IN = { country: "India", ruleCode: 1 };
const HEAD = "Flat / House / Member ID,Name,Mobile,E-mail\n";
const FILL = 19_900_000;   // a little under the 20 MB the reader will unpack (all the parts of one file together)
const rep = (s: string, bytes: number) => s.repeat(Math.max(1, Math.floor(bytes / s.length)));

/** A zip whose entries are really deflated (a 16 MB sheet is a few kB of zip). */
function deflateZip(files: Array<[string, string]>): Uint8Array {
  const u16 = (v: number) => [v & 255, (v >> 8) & 255], u32 = (v: number) => [v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255];
  const parts: Uint8Array[] = [], central: number[] = []; let off = 0;
  for (const [n, s] of files) {
    const data = te.encode(s), name = [...te.encode(n)], comp = deflateRawSync(data), crc = crc32(data);
    const lh = new Uint8Array([...u32(0x04034b50), ...u16(20), ...u16(0x0800), ...u16(8), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(comp.length), ...u32(data.length), ...u16(name.length), ...u16(0), ...name]);
    central.push(...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x0800), ...u16(8), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(comp.length), ...u32(data.length), ...u16(name.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(off), ...name);
    parts.push(lh, comp); off += lh.length + comp.length;
  }
  const end = [...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length), ...u32(central.length), ...u32(off), ...u16(0)];
  const out = new Uint8Array(off + central.length + end.length); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; } out.set(central, o); o += central.length; out.set(end, o);
  return out;
}
const WB = ["xl/workbook.xml", '<workbook xmlns:r="x"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>'] as [string, string];
const RELS = ["xl/_rels/workbook.xml.rels", '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'] as [string, string];
const sheetOf = (inner: string) => ["xl/worksheets/sheet1.xml", `<worksheet><sheetData>${inner}</sheetData></worksheet>`] as [string, string];
const istr = (ref: string, s: string) => `<c r="${ref}" t="inlineStr"><is><t>${s}</t></is></c>`;
const HDR_ROW = `<row r="1">${istr("A1", "Flat / House / Member ID")}${istr("B1", "Name")}${istr("C1", "E-mail")}</row>`;
const xlsx = (...files: Array<[string, string]>) => deflateZip([WB, RELS, ...files]);

type Job = () => Promise<unknown> | unknown;
const jobs: Record<string, () => Job | Promise<Job>> = {};
const addXlsx = (name: string, make: () => Uint8Array) => { jobs[name] = () => { const z = make(); return () => readXlsx(z); }; };
const addText = (name: string, text: () => string) => {
  for (const format of ["csv", "paste"] as const) jobs[`${name} (${format})`] = () => { const t = text(); return () => parseUpload({ format, text: t }, IN); };
};

// ---- xlsx: unterminated tags of every kind the reader scans for (each at about 30 MB inflated, a few kB zipped)
addXlsx("xlsx: 2.5 million unterminated <row r=\"1\">", () => xlsx(sheetOf(rep(`<row r="1">`, FILL))));
addXlsx("xlsx: 3 million unterminated <c r=\"A1\"> in one row", () => xlsx(sheetOf(`<row r="1">${rep(`<c r="A1">`, FILL)}</row>`)));
addXlsx("xlsx: 2.5 million <row with no closing > at all", () => xlsx(sheetOf(rep(`<row r="1" `, FILL))));
addXlsx("xlsx: 6 million <row sharing one far >", () => xlsx(sheetOf(rep(`<row `, FILL) + ">")));
addXlsx("xlsx: 10 million unterminated <v> in one cell", () => xlsx(sheetOf(`<row r="1"><c r="A1">${rep("<v>", FILL)}</c></row>`)));
addXlsx("xlsx: 10 million unterminated <t> in one inline string", () => xlsx(sheetOf(`<row r="1"><c r="A1" t="inlineStr"><is>${rep("<t>", FILL)}</is></c></row>`)));
addXlsx("xlsx: 6 million unterminated <rPh> in one inline string", () => xlsx(sheetOf(`<row r="1"><c r="A1" t="inlineStr"><is><t>x</t>${rep("<rPh>", FILL)}</is></c></row>`)));
addXlsx("xlsx: 7 million unterminated <si> in sharedStrings", () => xlsx(sheetOf(HDR_ROW), ["xl/sharedStrings.xml", `<sst>${rep("<si>", FILL)}</sst>`]));
addXlsx("xlsx: 4 million <si><t> (unterminated) in sharedStrings", () => xlsx(sheetOf(HDR_ROW), ["xl/sharedStrings.xml", `<sst>${rep("<si><t>", FILL)}</sst>`]));
addXlsx("xlsx: 3 million <numFmt with no end in styles", () => xlsx(sheetOf(HDR_ROW), ["xl/styles.xml", `<styleSheet>${rep("<numFmt ", FILL)}</styleSheet>`]));
addXlsx("xlsx: 3 million <cellXfs> never closed in styles", () => xlsx(sheetOf(HDR_ROW), ["xl/styles.xml", `<styleSheet>${rep("<cellXfs>", FILL)}</styleSheet>`]));
addXlsx("xlsx: 7 million <xf in cellXfs", () => xlsx(sheetOf(HDR_ROW), ["xl/styles.xml", `<styleSheet><cellXfs>${rep("<xf ", FILL)}</cellXfs></styleSheet>`]));
addXlsx("xlsx: 4 million <sheet in workbook.xml", () => deflateZip([["xl/workbook.xml", `<workbook>${rep("<sheet ", FILL)}</workbook>`], sheetOf(HDR_ROW)]));
addXlsx("xlsx: 2 million <Relationship in rels and an r:id of regex characters", () => deflateZip([["xl/workbook.xml", '<workbook><sheet r:id="(a+)+$"/></workbook>'], ["xl/_rels/workbook.xml.rels", `<Relationships>${rep("<Relationship ", FILL)}</Relationships>`], sheetOf(HDR_ROW)]));
// ---- xlsx: one huge cell, a huge heading, a huge number of cells, and a big normal sheet
addXlsx("xlsx: one 29 MB name cell of punctuation (inline string)", () => xlsx(sheetOf(HDR_ROW + `<row r="2">${istr("A2", "A-1")}${istr("B2", rep("-;,", FILL - 1000) + "x")}${istr("C2", "a@sample.example")}</row>`)));
addXlsx("xlsx: a 29 MB heading cell of open brackets", () => xlsx(sheetOf(`<row r="1">${istr("A1", "Flat / House / Member ID")}${istr("B1", rep("(", FILL - 1000))}</row><row r="2"><c r="A2"><v>1</v></c></row>`)));
addXlsx("xlsx: a 29 MB e-mail cell: a, 29 million dots, @sample.example", () => xlsx(sheetOf(HDR_ROW + `<row r="2">${istr("A2", "A-1")}${istr("B2", "Asha")}${istr("C2", "a" + rep(".", FILL - 1000) + "@sample.example")}</row>`)));
addXlsx("xlsx: 1.4 million cells in one row (columns above the 60th are dropped)", () => xlsx(sheetOf(`<row r="1">${rep(`<c r="ZZ1"><v>1</v></c>`, FILL)}</row>`)));
addXlsx("xlsx: 29 MB shared string of punctuation", () => deflateZip([WB, RELS, sheetOf(`<row r="1"><c r="A1" t="s"><v>0</v></c></row>`), ["xl/sharedStrings.xml", `<sst><si><t>${rep("-.,;", FILL - 1000)}</t></si></sst>`]]));
jobs["xlsx: 6,000 normal rows (the normal case)"] = () => {
  const rows = [HDR_ROW]; for (let i = 0; i < 6000; i++) rows.push(`<row r="${i + 2}">${istr(`A${i + 2}`, `A-${i}`)}${istr(`B${i + 2}`, `Person ${i}`)}${istr(`C${i + 2}`, `p${i}@sample.example`)}</row>`);
  const z = xlsx(sheetOf(rows.join(""))); return () => parseUpload({ format: "xlsx", bytes: z }, IN);
};
// ---- the WORST FILES THAT ARE ACCEPTED, with every part together (each limit used up to its end, 20 MB unpacked in all).
const xfs = (n: number, ids: number[]) => Array.from({ length: n }, (_, i) => `<xf numFmtId="${ids[i % ids.length]}"/>`).join("");
const fmts = (code: string, n = 1000) => Array.from({ length: n }, (_, i) => `<numFmt numFmtId="${200 + i}" formatCode="${code}"/>`).join("");
const ids1000 = Array.from({ length: 1000 }, (_, i) => 200 + i);
const styleSheet = (code: string, nXf = 65_000) => `<styleSheet><numFmts>${fmts(code)}</numFmts><cellXfs>${xfs(nXf, ids1000)}</cellXfs></styleSheet>`;
addXlsx("worst accepted: 65,000 styles over 1,000 number formats of 200 characters (x)", () => xlsx(sheetOf(HDR_ROW), ["xl/styles.xml", styleSheet("x".repeat(200))]));
addXlsx("worst accepted: 65,000 styles over 1,000 number formats of 150 open brackets", () => xlsx(sheetOf(HDR_ROW), ["xl/styles.xml", styleSheet("[".repeat(150))]));
addXlsx("worst accepted: 65,000 styles with ONE number format of 200 characters (the round 2 audit file, cut to the limit)", () => xlsx(sheetOf(HDR_ROW), ["xl/styles.xml", `<styleSheet><numFmts><numFmt numFmtId="9" formatCode="${"x".repeat(200)}"/></numFmts><cellXfs>${'<xf numFmtId="9"/>'.repeat(65_000)}</cellXfs></styleSheet>`]));
addXlsx("worst accepted: 400,000 inline-string cells (66 to a row)", () => {
  const cell = `<c t="inlineStr"><is><t>a</t></is></c>`; const rows: string[] = [HDR_ROW];
  for (let r = 2; r <= 6060; r++) rows.push(`<row r="${r}">${cell.repeat(66)}</row>`);
  return xlsx(sheetOf(rows.join("")));
});
addXlsx("worst accepted: 400,000 date-styled numeric cells", () => xlsx(sheetOf(`<row r="1">${'<c s="1"><v>45000</v></c>'.repeat(400_000)}</row>`), ["xl/styles.xml", '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>']));
addXlsx("worst accepted: 400,000 shared strings with phonetic hints", () => xlsx(sheetOf(HDR_ROW), ["xl/sharedStrings.xml", `<sst>${"<si><t>x</t><rPh><t>y</t></rPh></si>".repeat(400_000)}</sst>`]));
addXlsx("worst accepted: 400,000 empty shared strings and 400,000 cells reading them", () => xlsx(sheetOf(`<row r="1">${'<c t="s"><v>0</v></c>'.repeat(400_000)}</row>`), ["xl/sharedStrings.xml", `<sst>${"<si></si>".repeat(400_000)}</sst>`]));
addXlsx("worst accepted: 100,000 rows", () => xlsx(sheetOf('<row r="1"><c r="A1"><v>1</v></c></row>'.repeat(100_000))));
addXlsx("worst accepted: ALL parts at their limits together (65,000 styles, 1,000 formats, 400,000 strings, as many cells as fit in 20 MB)", () => {
  const styles = styleSheet("x".repeat(200)); const sst = `<sst>${"<si><t>x</t></si>".repeat(400_000)}</sst>`;
  const room = FILL - styles.length - sst.length - 3000; const cell = '<c t="s" s="1"><v>7</v></c>';
  return xlsx(sheetOf(`<row r="1">${cell.repeat(Math.min(400_000, Math.floor(room / cell.length)))}</row>`), ["xl/styles.xml", styles], ["xl/sharedStrings.xml", sst]);
});
jobs["worst accepted: 6,000 rows with 200-character cells, through the importer (about 20 MB unpacked)"] = () => {
  const t = "Z".repeat(200); const rows = [HDR_ROW];
  for (let r = 2; r <= 6000; r++) rows.push(`<row r="${r}">${istr(`A${r}`, "A-" + r)}${istr(`B${r}`, t)}${istr(`C${r}`, `p${r}@sample.example`)}${istr(`D${r}`, t)}${istr(`E${r}`, t)}${istr(`F${r}`, t)}${istr(`G${r}`, t)}</row>`);
  const z = xlsx(sheetOf(rows.join(""))); return () => parseUpload({ format: "xlsx", bytes: z }, IN);
};
// ---- csv and paste at the 3 MB limit
const N = MAX_TEXT_BYTES - 200;
addText("text: e-mail cell of 3 million dots, then a letter", () => `${HEAD}A-1,Asha,9000000201,"${rep(".", N)}x"\n`);
addText("text: e-mail a, 3 million dots, @sample.example", () => `${HEAD}A-1,Asha,9000000201,"a${rep(".", N)}@sample.example"\n`);
addText("text: e-mail a@sample.example, 3 million semicolons, x", () => `${HEAD}A-1,Asha,9000000201,"a@sample.example${rep(";", N)}x"\n`);
addText("text: name a, 3 million commas, x", () => `${HEAD}A-1,"a${rep(",", N)}x",9000000201,a@sample.example\n`);
addText("text: name of 3 million mixed punctuation (trailing run)", () => `${HEAD}A-1,"${rep(`-_*#';:., `, N)}x",9000000201,a@sample.example\n`);
addText("text: name of 3 million spaces between two words", () => `${HEAD}A-1,"a${rep(" ", N)}b",9000000201,a@sample.example\n`);
addText("text: name of 3 million letters (one huge cell)", () => `${HEAD}A-1,${rep("A", N)},9000000201,a@sample.example\n`);
addText("text: unit of 3 million characters of digits and dots", () => `${HEAD}${rep("1.", N)},Asha,9000000201,a@sample.example\n`);
addText("text: mobile of 3 million digits", () => `${HEAD}A-1,Asha,${rep("9", N)},a@sample.example\n`);
addText("text: one huge heading cell of 3 million open brackets", () => `Flat / House / Member ID,${rep("(", N)}\nA-1,Asha\n`);
addText("text: a first row of 3 million letters, then the real heading", () => `${rep("x", N)}\n${HEAD}A-1,Asha,9000000201,a@sample.example\n`);
addText("text: 3 million doubled quotes in one cell", () => `${HEAD}A-1,"${rep('""', N)}",9000000201,a@sample.example\n`);
addText("text: 3 million commas in one row", () => `${HEAD}A-1${rep(",", N)}\n`);
addText("text: 3 million blank lines", () => `${HEAD}${"\n".repeat(N)}A-1,Asha,9000000201,a@sample.example\n`);
addText("text: a heading row of 1.5 million columns", () => rep("x,", N) + "\nA-1,Asha\n");
addText("text: 6,000 rows of the same flat, 200-character names", () => HEAD + Array.from({ length: 6000 }, (_, i) => `A-1,${"Z-".repeat(100)},9000000201,p${i}@sample.example`).join("\n") + "\n");
addText("text: 6,000 rows, every cell 100 to 120 characters of dots, dashes and spaces", () => HEAD + Array.from({ length: 6000 }, () => `"${"-. ".repeat(35)}","${"-. ".repeat(35)}","${"9".repeat(110)}","${"a.".repeat(55)}x"`).join("\n") + "\n");
addText("text: 6,000 normal rows (the normal case)", () => HEAD + Array.from({ length: 6000 }, (_, i) => `A-${i},Person ${i},90000${String(i).padStart(5, "0")},p${i}@sample.example`).join("\n") + "\n");
// ---- the other steps that read text a person sends: the route's own base64 step, the scans for phone numbers and e-mail IDs, the minutes text, the export
const route = (name: string, path: (sid: string) => string, body: Record<string, unknown>, staffOnList = true) => {
  jobs[name] = async () => { const h = await makeHarness(); const l = await newList(h); return () => h.call("POST", staffOnList ? path(l.sid) : path(""), body, l.jar); };
};
const PAD = "=".repeat(10_700_000) + "x";   // the most a 12 MB request can carry in one text field (the JSON quotes and the other fields take the rest)
route("route: records/import with 10.7 million '=' of base64 padding, then x", (s) => `/api/lists/${s}/records/import`, { format: "xlsx", base64: PAD, dryRun: true });
route("route: attendance/rosters with 10.7 million '=' of base64 padding, then x", () => "/api/attendance/rosters", { title: "Stress", country: "India", format: "xlsx", base64: PAD, dryRun: true });
route("route: records/import of a 3 MB paste with an e-mail cell of dots", (s) => `/api/lists/${s}/records/import`, { format: "paste", text: `${HEAD}A-1,Asha,9000000201,"a${".".repeat(MAX_TEXT_BYTES - 200)}@sample.example"\n`, dryRun: true });
route("route: attendance/rosters with a 3 MB paste and a name of commas", () => "/api/attendance/rosters", { title: "Stress", country: "India", format: "paste", text: `${HEAD}A-1,"a${",".repeat(MAX_TEXT_BYTES - 200)}x",9000000201,a@sample.example\n`, dryRun: true });
// The most text that can reach scanPublic through any route: noContactDetails refuses over 20,000 characters before scanning (MAX_SCANNED_CHARS); looksPrivate gets a unit of at most 40 (records) or 200 (a sheet cell); hasContact at most 1,000;
// results-core and results scan after a 300-character check; a log payload is built by the server from checked values. 1,000,000 is 50 times the largest of those, and the old quadratic pattern would still need minutes at that size (killed after 12 s).
const BIG = 1_000_000;
jobs["scan: scanPublic of 1 million digits"] = () => { const t = "1".repeat(BIG); return () => scanPublic(t); };
jobs["scan: scanPublic of 1 million letters"] = () => { const t = "a".repeat(BIG); return () => scanPublic(t); };
jobs["scan: scanPublic of 500,000 'a-'"] = () => { const t = "a-".repeat(BIG / 2); return () => scanPublic(t); };
jobs["scan: scanPublic of 500,000 'a@'"] = () => { const t = "a@".repeat(BIG / 2); return () => scanPublic(t); };
jobs["scan: scanPublic of a, 1 million dots, @ and nothing after"] = () => { const t = "a" + ".".repeat(BIG) + "@"; return () => scanPublic(t); };
jobs["scan: scanPublic of about 83,000 'a@b.c ' (many addresses)"] = () => { const t = "a@b.c ".repeat(BIG / 12); return () => scanPublic(t); };
jobs["scan: noContactDetails of 20,000 digits (the most it scans), and of 12 million (refused unread)"] = () => { const t = "1".repeat(20_000), huge = "1".repeat(12_000_000); return () => { for (const x of [t, huge]) try { noContactDetails(x, "the reason"); } catch { /* refused: fine */ } }; };
jobs["scan: looksPrivate on 6,000 units of 200 characters (digits, dots, @)"] = () => { const us = Array.from({ length: 6000 }, (_, i) => `${i}1.`.repeat(66) + "@a.b"); return () => { for (const u of us) looksPrivate(u); }; };
jobs["scan: hasContact of 500,000 'a-'"] = () => { const t = "a-".repeat(BIG / 2); return () => hasContact(t); };
jobs["text: longText (minutes) of 12 million spaces, then x"] = () => { const t = " ".repeat(BIG) + "x"; return () => { try { longText(t, "the minutes", 10, 20000); } catch { /* too long: fine */ } }; };
jobs["text: longText (minutes) of 3 million 'a ' and line breaks"] = () => { const t = "a \n".repeat(1_000_000); return () => { try { longText(t, "the minutes", 10, 20000); } catch { /* too long: fine */ } }; };
jobs["export: toCsv of 6,000 rows of 200 characters"] = () => { const rows = Array.from({ length: 6000 }, () => ["=".repeat(200), "-".repeat(200)]); return () => toCsv(rows); };

const name = process.argv[2];
if (name === "--list") { console.log(JSON.stringify(Object.keys(jobs))); process.exit(0); }
const make = jobs[name ?? ""]; if (!make) { console.error("unknown case " + name); process.exit(2); }
const run = await make();
const t0 = performance.now();
let outcome = "ok";
try { await run(); } catch (e) { outcome = "refused: " + String((e as Error).message).slice(0, 80); }
console.log(JSON.stringify({ ms: Math.round(performance.now() - t0), outcome, rssMB: Math.round(process.resourceUsage().maxRSS / 1e3) }));
