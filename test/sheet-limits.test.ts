// 0.10.0 (same limits as the attendance product audit asked for): the TOTAL work of reading one .xlsx is bounded, not only its growth. Hard limits are checked while reading, each with a plain refusal message
// (the same messages are in UPLOAD_ERRORS, so they reach the person). Each limit is tested at the limit (accepted) and one over (refused).
import { describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import { UPLOAD_ERRORS } from "../src/error-messages";
import { LIMITS, readXlsx } from "../src/xlsx";
import { parseUpload } from "../src/importer";
import { crc32 } from "../src/vendor/zip";

const te = new TextEncoder();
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
  for (const p of parts) { out.set(p, o); o += p.length; } out.set(central, o); o += central.length; out.set(end, o); return out;
}
const WB: [string, string] = ["xl/workbook.xml", '<workbook xmlns:r="x"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>'];
const RELS: [string, string] = ["xl/_rels/workbook.xml.rels", '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'];
const sheet = (inner: string): [string, string] => ["xl/worksheets/sheet1.xml", `<worksheet><sheetData>${inner}</sheetData></worksheet>`];
const HDR = `<row r="1"><c r="A1" t="inlineStr"><is><t>Flat / House / Member ID</t></is></c><c r="B1" t="inlineStr"><is><t>Name</t></is></c></row>`;
const book = (...f: Array<[string, string]>) => deflateZip([WB, RELS, ...f]);
const MSG = {
  cells: "This Excel file has more than 400,000 cells. Please split the list.",
  rows: "This Excel file has more than 100,000 rows. Please split the list.",
  strings: "This Excel file has more than 400,000 shared strings. Please split the list.",
  styles: "This Excel file has more than 65,000 cell styles. Please save it again without the extra formatting.",
  formats: "This Excel file has more than 1,000 number formats. Please save it again without the extra formatting.",
  unpacked: "This Excel file expands to an unreasonable size.",
};
const rep = (s: string, n: number) => s.repeat(n);

describe("the limits are the ones the audit asked for, and their messages reach the person", () => {
  test("numbers", () => { expect(LIMITS).toEqual({ unpacked: 20_000_000, cells: 400_000, rows: 100_000, strings: 400_000, styles: 65_000, formats: 1000 }); });
  test("every message is one the upload form shows (UPLOAD_ERRORS)", () => { for (const m of Object.values(MSG)) expect(UPLOAD_ERRORS).toContain(m); });
});

describe("each limit: at the limit accepted, one over refused", () => {
  test("cell styles (<xf> in cellXfs): 65,000 ok, 65,001 refused", async () => {
    const mk = (n: number) => book(sheet(HDR), ["xl/styles.xml", `<styleSheet><cellXfs>${rep('<xf numFmtId="0"/>', n)}</cellXfs></styleSheet>`]);
    await readXlsx(mk(65_000));
    await expect(readXlsx(mk(65_001))).rejects.toThrow(MSG.styles);
  });
  test("number formats (<numFmt>): 1,000 ok, 1,001 refused", async () => {
    const mk = (n: number) => book(sheet(HDR), ["xl/styles.xml", `<styleSheet><numFmts>${Array.from({ length: n }, (_, i) => `<numFmt numFmtId="${200 + i}" formatCode="0.00"/>`).join("")}</numFmts></styleSheet>`]);
    await readXlsx(mk(1000));
    await expect(readXlsx(mk(1001))).rejects.toThrow(MSG.formats);
  });
  test("shared strings: 400,000 ok, 400,001 refused", async () => {
    const mk = (n: number) => book(sheet(HDR), ["xl/sharedStrings.xml", `<sst>${rep("<si></si>", n)}</sst>`]);
    await readXlsx(mk(400_000));
    await expect(readXlsx(mk(400_001))).rejects.toThrow(MSG.strings);
  });
  test("cells: 400,000 ok, 400,001 refused (columns past the 60th count too)", async () => {
    const mk = (n: number) => book(sheet(`<row r="1">${rep(`<c r="ZZ1"/>`, n)}</row>`));
    await readXlsx(mk(400_000));
    await expect(readXlsx(mk(400_001))).rejects.toThrow(MSG.cells);
  });
  test("rows (<row> elements): 100,000 ok, 100,001 refused", async () => {
    const mk = (n: number) => book(sheet(rep(`<row r="1"/>`, n)));
    await readXlsx(mk(100_000));
    await expect(readXlsx(mk(100_001))).rejects.toThrow(MSG.rows);
  });
  test("unpacked size of ALL the parts read: 19 MB in total is ok, 21 MB in total is refused even when no part is over 20 MB", async () => {
    const pad = (n: number) => " ".repeat(n);
    await readXlsx(book(sheet(HDR + pad(10_000_000)), ["xl/styles.xml", `<styleSheet>${pad(9_000_000)}</styleSheet>`]));   // about 19 MB in all
    await expect(readXlsx(book(sheet(HDR + pad(11_000_000)), ["xl/styles.xml", `<styleSheet>${pad(10_000_000)}</styleSheet>`]))).rejects.toThrow(MSG.unpacked);   // 21 MB in all
    await expect(readXlsx(book(sheet(HDR + pad(20_500_000))))).rejects.toThrow(MSG.unpacked);   // one part over the limit
  });
});

describe("a normal sheet is not touched by the limits", () => {
  test("6,000 rows of 66 columns (the widest a sheet can be and still be read, 396,000 cells) is accepted", async () => {
    const cells = (r: number) => Array.from({ length: 66 }, (_, c) => `<c r="${c < 26 ? String.fromCharCode(65 + c) : "A" + String.fromCharCode(65 + c - 26)}${r}"><v>${c}</v></c>`).join("");
    const rows = [HDR]; for (let r = 2; r <= 6000; r++) rows.push(`<row r="${r}">${cells(r)}</row>`);
    const t = await readXlsx(book(sheet(rows.join(""))));
    expect(t.length).toBe(6000);
  });
  test("date styles are decided once per number format and give the same answer for every style that uses it", async () => {
    const styles = `<styleSheet><numFmts><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/><numFmt numFmtId="165" formatCode="0.00"/></numFmts><cellXfs>${rep('<xf numFmtId="164"/>', 50)}<xf numFmtId="165"/><xf numFmtId="14"/></cellXfs></styleSheet>`;
    const row = `<row r="2"><c r="A2" s="7"><v>45000</v></c><c r="B2" s="50"><v>45000</v></c><c r="C2" s="51"><v>45000</v></c><c r="D2" s="0"><v>45000</v></c></row>`;
    const t = await readXlsx(book(sheet(HDR + row), ["xl/styles.xml", styles]));
    expect(t[1]).toEqual(["2023-03-15", "45000", "2023-03-15", "2023-03-15"]);
  });
  test("a limit refusal comes through the importer as the same plain message", async () => {
    await expect(parseUpload({ format: "xlsx", bytes: book(sheet(rep(`<row r="1"/>`, 100_001))) }, { country: "India", ruleCode: 1 })).rejects.toThrow(MSG.rows);
  });
});

describe("the numbers come from this product's own maximums, and no sheet within them is refused", () => {
  // this product: at most 6,000 people (6,060 sheet rows with title lines), 61 columns read (the 62nd and further are dropped), a zip of at most 8 MB, a cell of at most 200 characters kept
  const MAX_SHEET_ROWS = 6060, COLS_READ = 61;
  const ref = (c: number, r: number) => { let s = ""; for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s + r; };
  test("the limits are above the product's own maximums: 6,060 x 61 = 369,660 cells under 400,000; 6,060 rows under 100,000; 64,000 styles (Excel's own maximum) under 65,000; 250 custom formats (Excel's) under 1,000", () => {
    expect(MAX_SHEET_ROWS * COLS_READ).toBe(369_660); expect(MAX_SHEET_ROWS * COLS_READ).toBeLessThan(LIMITS.cells);
    expect(MAX_SHEET_ROWS).toBeLessThan(LIMITS.rows); expect(64_000).toBeLessThan(LIMITS.styles); expect(250).toBeLessThan(LIMITS.formats);
    expect(MAX_SHEET_ROWS * COLS_READ).toBeLessThan(LIMITS.strings);   // a shared string for every cell, none repeated
  });
  test("a full sheet: 6,060 rows with every one of the 61 columns filled (shared strings with six-digit numbers, styled, the longest cell reference; about 16.2 MB) unpacks to under the 20 MB limit and is read in full", async () => {
    const cell = (c: number, r: number) => `<c r="${ref(c, r)}" s="12" t="s"><v>${String((r * 61 + c) % 1000).padStart(6, "0")}</v></c>`;
    const rows: string[] = [HDR]; for (let r = 2; r <= MAX_SHEET_ROWS; r++) rows.push(`<row r="${r}" spans="1:61">${Array.from({ length: COLS_READ }, (_, c) => cell(c, r)).join("")}</row>`);
    const sheetXml = sheet(rows.join(""))[1]; const sst = `<sst>${Array.from({ length: 1000 }, (_, i) => `<si><t>v${i}</t></si>`).join("")}</sst>`;
    console.log(`  a full 6,060 x 61 sheet: ${sheetXml.length.toLocaleString("en")} characters unpacked (the limit is ${LIMITS.unpacked.toLocaleString("en")} for all parts together)`);
    expect(sheetXml.length + sst.length).toBeLessThan(LIMITS.unpacked);
    const t = await readXlsx(book(["xl/worksheets/sheet1.xml", sheetXml], ["xl/sharedStrings.xml", sst]));
    expect(t.length).toBe(MAX_SHEET_ROWS); expect(t[MAX_SHEET_ROWS - 1]!.length).toBe(COLS_READ);
  }, 60_000);
  test("a full sheet of 6,060 rows x 61 columns of short numbers (no style, no type) is far smaller still, and is read", async () => {
    const rows: string[] = [HDR]; for (let r = 2; r <= MAX_SHEET_ROWS; r++) rows.push(`<row r="${r}">${Array.from({ length: COLS_READ }, (_, c) => `<c r="${ref(c, r)}"><v>${c}</v></c>`).join("")}</row>`);
    expect((await readXlsx(book(sheet(rows.join(""))))).length).toBe(MAX_SHEET_ROWS);
  }, 60_000);
  test("a CSV row of 1,000 cells is read; 1,001 is refused with a plain message that has a Hindi line", async () => {
    const { parseDelimited } = await import("../src/csv");
    expect(parseDelimited("x" + ",".repeat(999))[0]!.length).toBe(1000);
    expect(() => parseDelimited("x" + ",".repeat(1000))).toThrow("A row has more than 1,000 columns. Please remove the extra columns.");
    expect(UPLOAD_ERRORS).toContain("A row has more than 1,000 columns. Please remove the extra columns.");
  });
});
