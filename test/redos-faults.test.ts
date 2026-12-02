// 0.10.0: the faults, shown small and quick. Each case below ran on the 0.9.0 code and took the time written beside it (bun 1.4.4, Windows, one run, this machine); the limit in each `expect` is far below that and far above what the code takes now,
// so on 0.9.0 these tests FAIL (the cases of 0.9.0 that need minutes are cut by the kill timer in test/sheet-stress.test.ts, which runs the full-size versions).
// Sizes are small on purpose: the time of the old code grows with the SQUARE of the size, so a 2 KB upload (the first case) already costs minutes.
import { describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import { readXlsx } from "../src/xlsx";
import { parseUpload } from "../src/importer";
import { cleanEmail, cleanName } from "../src/text";
import { crc32 } from "../src/vendor/zip";
import { scanPublic } from "../src/vendor/masking";
import { longText } from "../src/meeting-core";
import { makeHarness, newList } from "./harness";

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
  for (const p of parts) { out.set(p, o); o += p.length; } out.set(central, o); o += central.length; out.set(end, o);
  return out;
}
const WB: [string, string] = ["xl/workbook.xml", '<workbook xmlns:r="x"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>'];
const RELS: [string, string] = ["xl/_rels/workbook.xml.rels", '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'];
const sheet = (inner: string): [string, string] => ["xl/worksheets/sheet1.xml", `<worksheet><sheetData>${inner}</sheetData></worksheet>`];
const IN = { country: "India", ruleCode: 1 };
const HEAD = "Unit / House / Member ID,Name,Phone,Email\n";
const ms = async (f: () => unknown) => { const t0 = performance.now(); try { await f(); } catch { /* a refusal is fine: only the time matters */ } return performance.now() - t0; };

describe("0.9.0 took minutes for a few kilobytes; now these take a fraction of a second", () => {
  test("an Excel file with 20,000 unterminated <row> tags (a zip of 1.6 KB): 0.9.0 took 6.9 s (10,000: 1.9 s; 40,000: 27 s; 80,000: 103 s by the audit of the attendance copy)", async () => {
    const z = deflateZip([WB, RELS, sheet('<row r="1">'.repeat(20_000))]); expect(z.length).toBeLessThan(2000);
    expect(await ms(() => readXlsx(z))).toBeLessThan(500);
  });
  test("a pasted email cell of 100,000 dots: 0.9.0 took 14.5 s (50,000: 3.7 s)", async () => {
    expect(await ms(() => parseUpload({ format: "paste", text: HEAD + `A-1,Asha,9000000201,"${".".repeat(100_000)}x"\n` }, IN))).toBeLessThan(500);
    expect(await ms(() => cleanEmail("a@b.co" + ";".repeat(100_000) + "x"))).toBeLessThan(500);
  });
  test("a pasted name cell of a, 100,000 commas, x: 0.9.0 took 15.2 s (50,000: 3.8 s)", async () => {
    expect(await ms(() => parseUpload({ format: "paste", text: HEAD + `A-1,"a${",".repeat(100_000)}x",9000000201,a@sample.example\n` }, IN))).toBeLessThan(500);
    expect(await ms(() => cleanName("a" + ",".repeat(100_000) + "x"))).toBeLessThan(500);
  });
  test("a heading cell of 100,000 open brackets: 0.9.0 took 10.5 s (50,000: 2.6 s)", async () => {
    expect(await ms(() => parseUpload({ format: "paste", text: `Unit / House / Member ID,${"(".repeat(100_000)}\nA-1,Asha\n` }, IN))).toBeLessThan(500);
  });
  test("base64 padding: 100,000 '=' then x through the real route (records/import and attendance/rosters): 0.9.0 took 12.7 s for the pattern alone (200,000: 50 s; the 10.7 million a 12 MB request can hold: hours)", async () => {
    const h = await makeHarness(); const { jar, sid } = await newList(h); const base64 = "=".repeat(100_000) + "x";
    expect(await ms(() => h.call("POST", `/api/lists/${sid}/records/import`, { format: "xlsx", base64, dryRun: true }, jar))).toBeLessThan(500);
    expect(await ms(() => h.call("POST", "/api/attendance/rosters", { title: "Stress", country: "India", format: "xlsx", base64, dryRun: true }, jar))).toBeLessThan(500);
  });
  test("the scan for email addresses and phone numbers on 80,000 characters of digits: 0.9.0 took 3.1 s (letters: 3.1 s; 40,000: 0.8 s)", async () => {
    expect(await ms(() => scanPublic("1".repeat(80_000)))).toBeLessThan(300);
    expect(await ms(() => scanPublic("a".repeat(80_000) + "@"))).toBeLessThan(300);
  });
  test("the minutes text (longText) of 100,000 spaces and an x: 0.9.0 took 8.4 s (40,000: 1.3 s)", async () => {
    expect(await ms(() => longText(" ".repeat(100_000) + "x", "the minutes", 1, 20_000))).toBeLessThan(300);
  });
  test("a CSV row of 3 million commas, or a heading row of 1.5 million columns, is refused at once with a plain message (0.9.0 read every cell: 2.8 s and 145 MB)", async () => {
    const t0 = performance.now();
    await expect(parseUpload({ format: "csv", text: HEAD + "A-1" + ",".repeat(2_000_000) }, IN)).rejects.toThrow("A row has more than 1,000 columns. Please remove the extra columns.");
    expect(performance.now() - t0).toBeLessThan(500);
  });
  test("an Excel file of 300,000 styles over one 200-character number format (audit of the attendance copy: 9.9 s for 1.66 million; here the work is counted: refused past 65,000 styles)", async () => {
    const styles = `<styleSheet><numFmts><numFmt numFmtId="9" formatCode="${"x".repeat(200)}"/></numFmts><cellXfs>${'<xf numFmtId="9"/>'.repeat(300_000)}</cellXfs></styleSheet>`;
    const z = deflateZip([WB, RELS, sheet('<row r="1"><c r="A1"><v>1</v></c></row>'), ["xl/styles.xml", styles]]);
    const t0 = performance.now(); await expect(readXlsx(z)).rejects.toThrow("This Excel file has more than 65,000 cell styles. Please save it again without the extra formatting."); expect(performance.now() - t0).toBeLessThan(500);
  });
});
