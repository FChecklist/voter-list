// Minimal .xlsx reader and template writer, no dependencies. An .xlsx is a zip of XML files.
// Reader: central directory, stored or deflate entries (inflate via the platform's DecompressionStream, present in Workers and Bun),
// shared strings, inline strings, booleans, numbers, and date-formatted cells turned into ISO dates. Zip-bomb guard on inflated size.
import { zipStored } from "./vendor/zip";
import { MAX_CELL, MAX_ROWS } from "./csv";

const td = new TextDecoder("utf-8");
const te = new TextEncoder();
const MAX_ZIP = 8_000_000;
/** 0.10.0: hard limits on the TOTAL work of reading one file, checked while reading. Version 0.9.0 only capped each part at 30 MB. Each refusal has a plain message
 *  (they are listed in src/error-messages.ts UPLOAD_ERRORS). The most this product reads is 6,060 rows (6,000 people and title lines) of 61 columns; a sheet of that size, every cell filled and styled, is under every one of them (see test/sheet-limits.test.ts for the numbers). */
export const LIMITS = { unpacked: 20_000_000, cells: 400_000, rows: 100_000, strings: 400_000, styles: 65_000, formats: 1000 } as const;
const TOO_BIG = "This Excel file expands to an unreasonable size.";
/** How many bytes of parts may still be unpacked for this file (all the parts read together, stored or deflated). */
interface Budget { left: number }

interface Entry { name: string; method: number; csize: number; usize: number; off: number }

function readEntries(b: Uint8Array): Entry[] {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let e = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error("This does not look like an Excel (.xlsx) file.");
  const n = dv.getUint16(e + 10, true); let p = dv.getUint32(e + 16, true);
  if (n > 2000) throw new Error("This Excel file has too many parts.");
  const out: Entry[] = [];
  for (let i = 0; i < n; i++) {
    if (p + 46 > b.length || dv.getUint32(p, true) !== 0x02014b50) throw new Error("The Excel file is damaged.");
    const nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
    out.push({ name: td.decode(b.subarray(p + 46, p + 46 + nl)), method: dv.getUint16(p + 10, true), csize: dv.getUint32(p + 20, true), usize: dv.getUint32(p + 24, true), off: dv.getUint32(p + 42, true) });
    p += 46 + nl + xl + cl;
  }
  return out;
}

async function inflateRaw(data: Uint8Array, cap: number): Promise<Uint8Array> {
  const ds = new DecompressionStream("deflate-raw");
  const w = ds.writable.getWriter(); void w.write(data as unknown as BufferSource).then(() => w.close()).catch(() => {});
  const r = ds.readable.getReader(); const parts: Uint8Array[] = []; let total = 0;
  for (;;) {
    const { done, value } = await r.read(); if (done) break;
    total += value.length; if (total > cap) { try { await r.cancel(); } catch { /* ignore */ } throw new Error("This Excel file expands to an unreasonable size."); }
    parts.push(value);
  }
  const out = new Uint8Array(total); let o = 0; for (const x of parts) { out.set(x, o); o += x.length; } return out;
}

async function readFile(b: Uint8Array, ents: Entry[], name: string, budget: Budget): Promise<string | null> {
  const ent = ents.find((x) => x.name === name); if (!ent) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (ent.off + 30 > b.length || dv.getUint32(ent.off, true) !== 0x04034b50) throw new Error("The Excel file is damaged.");
  const start = ent.off + 30 + dv.getUint16(ent.off + 26, true) + dv.getUint16(ent.off + 28, true);
  const raw = b.subarray(start, start + ent.csize);
  if (ent.method === 0) { if (raw.length > budget.left) throw new Error(TOO_BIG); budget.left -= raw.length; return td.decode(raw); }
  if (ent.method === 8) {
    if (ent.usize > budget.left) throw new Error(TOO_BIG);
    const out = await inflateRaw(raw, budget.left); budget.left -= out.length; return td.decode(out);
  }
  throw new Error("This Excel file uses a compression this reader does not know.");
}

const unesc = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(+d)).replace(/&amp;/g, "&");

// 0.10.0. Version 0.9.0 found its tags with regular expressions such as /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g. For every tag with no closing tag such a pattern reads on to the END of the text
// before it gives up, so n unterminated tags cost n squared steps (2 KB of zip took 100 seconds, 8 MB took hours); the same for <c>, <t>, <si>, <rPh>, <v>, <numFmt>, <xf>, <cellXfs>, <sheet>, <Relationship>, and an r:id that
// was put into a pattern unescaped. Every one of them is now found by `indexOf` scans that only move forward, and what is remembered (where the next ">" and the next closing tag are) is never searched for twice, so the time is
// proportional to the size of the text for ANY content. The tags found, and what is taken from them, are the same as the 0.9.0 code's for a sheet that is well formed. Each cell is also cut (below) before it is read.
const isWord = (c: number) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || c === 95 || (c >= 97 && c <= 122);
/** Where the next `<name` that ends at a word boundary (the `\b` of the 0.9.0 patterns) starts at or after `from`, or -1. */
function nextOpen(xml: string, name: string, from: number): number {
  const open = "<" + name;
  for (let s = xml.indexOf(open, from); s >= 0; s = xml.indexOf(open, s + 1)) {
    const a = s + open.length;
    if (a >= xml.length || !isWord(xml.charCodeAt(a))) return s;
  }
  return -1;
}
interface Tag { attrs: string; inner: string | undefined }
/**
 * Every `<name attrs/>` (when `selfClosing`) and `<name attrs>inner</name>` of `xml`, in order, as the 0.9.0 pattern found them: an opening tag with no closing tag later in the text is skipped (and so is every later one that
 * is not self-closing: no closing tag after one is no closing tag after the next); the text of a tag that was taken is not searched again. One pass, never back.
 */
function* tags(xml: string, name: string, selfClosing: boolean): Generator<Tag> {
  const close = "</" + name + ">";
  let pos = 0, gt = -2, closeAt = -2;   // -2: not looked for yet; -1: there is none from here on
  for (;;) {
    const s = nextOpen(xml, name, pos); if (s < 0) return;
    const a = s + name.length + 1;
    if (gt === -2 || (gt !== -1 && gt < a)) gt = xml.indexOf(">", a);
    if (gt === -1) return;   // no tag can end any more
    if (selfClosing && gt - 1 >= a && xml.charCodeAt(gt - 1) === 47) { yield { attrs: xml.slice(a, gt - 1), inner: undefined }; pos = gt + 1; continue; }
    if (closeAt === -2 || (closeAt !== -1 && closeAt < gt + 1)) closeAt = xml.indexOf(close, gt + 1);
    if (closeAt === -1) { pos = s + 1; continue; }   // not closed: skipped, like the pattern that does not match it
    yield { attrs: xml.slice(a, gt), inner: xml.slice(gt + 1, closeAt) };
    pos = closeAt + close.length;
  }
}
/** The attribute text of every `<name ...` (no closing tag needed), up to its first ">" (or the end of the text). */
function* openTags(xml: string, name: string): Generator<string> {
  let pos = 0;
  for (;;) {
    const s = nextOpen(xml, name, pos); if (s < 0) return;
    const a = s + name.length + 1; let gt = xml.indexOf(">", a); if (gt < 0) gt = xml.length;
    yield xml.slice(a, gt); pos = gt;
  }
}
/** The text from the first `<name` to the first `</name>` after it, or "" (the 0.9.0 pattern /<name\b[\s\S]*?<\/name>/). */
function region(xml: string, name: string): string {
  const s = nextOpen(xml, name, 0); if (s < 0) return "";
  const e = xml.indexOf("</" + name + ">", s + name.length + 1); return e < 0 ? "" : xml.slice(s, e + name.length + 3);
}
/** Cell text: at most this many characters are kept (src/vendor/csv.ts MAX_CELL); what is read from the XML first is cut to ten times that, because "&#x10FFFF;" is ten characters for one. */
const RAW_CAP = MAX_CELL * 10;
const cut = (s: string) => s.slice(0, MAX_CELL);
/** `<rPh>` (phonetic hints) are taken out, then the text of every `<t>` is joined, until MAX_CELL characters are there. */
const textOf = (xml: string): string => {
  let src = xml;
  if (xml.includes("<rPh")) {
    src = ""; let last = 0, pos = 0;
    for (;;) {
      const s = nextOpen(xml, "rPh", pos); if (s < 0) break;
      const e = xml.indexOf("</rPh>", s + 4); if (e < 0) break;   // none after this one means none after any later one
      src += xml.slice(last, s); last = e + 6; pos = last;
    }
    src += xml.slice(last);
  }
  let s = "";
  for (const t of tags(src, "t", false)) { s += unesc(t.inner!.slice(0, RAW_CAP)); if (s.length >= MAX_CELL) break; }
  return cut(s);
};
/** The text between the first `<v>` and the first `</v>` after it, as the 0.9.0 pattern /<v>([\s\S]*?)<\/v>/ (cut at RAW_CAP); undefined when there is no such pair. */
const valueOf = (inner: string): string | undefined => { const i = inner.indexOf("<v>"); if (i < 0) return undefined; const j = inner.indexOf("</v>", i + 3); return j < 0 ? undefined : inner.slice(i + 3, Math.min(j, i + 3 + RAW_CAP)); };
/** What is left of a number format code when "quoted text", "[colours or conditions]" and "\x" are taken out (one pass; 0.9.0 used one pattern with three alternatives, quadratic in a run of "[" or quotes). */
function bareFormat(code: string): string {
  let out = "", i = 0, noQuote = false, noBracket = false;
  while (i < code.length) {
    const c = code[i]!;
    if (c === '"' && !noQuote) { const j = code.indexOf('"', i + 1); if (j >= 0) { i = j + 1; continue; } noQuote = true; }
    else if (c === "[" && !noBracket) { const j = code.indexOf("]", i + 1); if (j >= 0) { i = j + 1; continue; } noBracket = true; }
    else if (c === "\\" && i + 1 < code.length && code[i + 1] !== "\n" && code[i + 1] !== "\r" && code[i + 1] !== " " && code[i + 1] !== " ") { i += 2; continue; }
    out += c; i++;
  }
  return out;
}
const MSG_FORMATS = "This Excel file has more than 1,000 number formats. Please save it again without the extra formatting.";
const MSG_STYLES = "This Excel file has more than 65,000 cell styles. Please save it again without the extra formatting.";
const colIndex = (ref: string) => { let n = 0; for (const ch of ref.replace(/[^A-Z]/gi, "").toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
const BUILTIN_DATE = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

/** Whether a number format makes a date. Decided ONCE per format id (a style sheet may have 65,000 styles that all use one format). */
const isDateFormat = (id: number, custom: Map<number, string>, memo: Map<number, boolean>): boolean => {
  const known = memo.get(id); if (known !== undefined) return known;
  const code = custom.get(id);
  const yes = BUILTIN_DATE.has(id) || (code !== undefined && /[dmyh]/i.test(bareFormat(code)) && !/^(0|#)/.test(code));
  memo.set(id, yes); return yes;
};

function dateStyles(styles: string | null): Set<number> {
  const out = new Set<number>(); if (!styles) return out;
  const custom = new Map<number, string>(); let formats = 0;
  for (const attrs of openTags(styles, "numFmt")) {
    if (++formats > LIMITS.formats) throw new Error(MSG_FORMATS);
    const id = /numFmtId="(\d+)"/.exec(attrs)?.[1], fc = /formatCode="([^"]*)"/.exec(attrs)?.[1];
    if (id !== undefined && fc !== undefined) custom.set(+id, cut(unesc(fc.slice(0, RAW_CAP))));   // a real format code is a few dozen characters
  }
  const xfs = region(styles, "cellXfs");
  const memo = new Map<number, boolean>();
  let i = 0, seen = 0;
  for (const attrs of openTags(xfs, "xf")) {
    if (++seen > LIMITS.styles) throw new Error(MSG_STYLES);
    const idText = /numFmtId="(\d+)"/.exec(attrs)?.[1]; if (idText === undefined) continue;   // an <xf> with no numFmtId is not counted (the 0.9.0 pattern did not match it either)
    if (isDateFormat(+idText, custom, memo)) out.add(i);
    i++;
  }
  return out;
}
const serialToIso = (n: number) => { const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 86400000); return `${String(d.getUTCFullYear()).padStart(4, "0")}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`; };

/** The first worksheet of an .xlsx as rows of strings (blank cells are ""). Dates come back as YYYY-MM-DD. */
/** 0.10.0: the cells of a table returned by `readXlsx` that could not be read (key "row index:column index", from 0): an error cell, a formula with no saved value,
 *  a shared string that is not there. They are "" in the table; the importer treats one in a column that decides a right (src/importer.ts RIGHT_FIELDS) as unreadable (the upload is refused) instead of as blank, which would mean Yes. */
export const unreadableCells = new WeakMap<string[][], Set<string>>();
/** The text of the cells past the 61st column in the first 12 rows (where a heading row can be), by row index from 0. The reader keeps no cell past the 61st column (as 0.9.0 did); these are kept only so that a heading for a right
 *  (such as "Allowed to attend") that sits that far out is SAID, not lost. At most 1,000 are kept, each cut to 200 characters. */
export const pastLimitCells = new WeakMap<string[][], Map<number, string[]>>();

export async function readXlsx(bytes: Uint8Array): Promise<string[][]> {
  if (bytes.length > MAX_ZIP) throw new Error("This Excel file is larger than 8 MB. Please split the list.");
  const ents = readEntries(bytes); const budget: Budget = { left: LIMITS.unpacked };
  const wb = await readFile(bytes, ents, "xl/workbook.xml", budget);
  if (!wb) throw new Error("This does not look like an Excel (.xlsx) file.");
  let target = "xl/worksheets/sheet1.xml";
  let first: string | undefined;
  for (const attrs of openTags(wb, "sheet")) { const id = /r:id="([^"]+)"/.exec(attrs)?.[1]; if (id !== undefined) { first = id.slice(0, MAX_CELL); break; } }
  const rels = await readFile(bytes, ents, "xl/_rels/workbook.xml.rels", budget);
  if (first && rels) {
    // a plain text search for Id="..." (0.9.0 put the id into a regular expression unescaped, so an id such as (a+)+$ could make it run for ever)
    const want = `Id="${first}"`;
    for (const attrs of openTags(rels, "Relationship")) {
      if (attrs.includes(want)) { const t = /Target="([^"]+)"/.exec(attrs)?.[1]; if (t) target = t.startsWith("/") ? t.slice(1) : "xl/" + t.replace(/^\.\//, ""); }
    }
  }
  const sheet = await readFile(bytes, ents, target, budget);
  if (!sheet) throw new Error("The first sheet of the Excel file could not be found.");
  const sst: string[] = [];
  const sstXml = await readFile(bytes, ents, "xl/sharedStrings.xml", budget);
  if (sstXml) for (const si of tags(sstXml, "si", false)) { if (sst.length >= LIMITS.strings) throw new Error("This Excel file has more than 400,000 shared strings. Please split the list."); sst.push(textOf(si.inner!)); }
  const dates = dateStyles(await readFile(bytes, ents, "xl/styles.xml", budget));
  const rows: string[][] = []; const bad = new Set<string>(); unreadableCells.set(rows, bad);
  const past = new Map<number, string[]>(); pastLimitCells.set(rows, past); let nPast = 0;
  let nRows = 0, nCells = 0;
  for (const rm of tags(sheet, "row", true)) {
    if (++nRows > LIMITS.rows) throw new Error("This Excel file has more than 100,000 rows. Please split the list.");
    const rn = +(/\br="(\d+)"/.exec(rm.attrs)?.[1] ?? rows.length + 1);
    if (rn > MAX_ROWS + 60) throw new Error(`More than ${MAX_ROWS} rows. Please split the list.`);
    const cells: string[] = [];
    for (const cm of tags(rm.inner ?? "", "c", true)) {
      if (++nCells > LIMITS.cells) throw new Error("This Excel file has more than 400,000 cells. Please split the list.");
      const attrs = cm.attrs, inner = cm.inner ?? "";
      const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1]; const t = /\bt="([^"]+)"/.exec(attrs)?.[1] ?? "n"; const s = /\bs="(\d+)"/.exec(attrs)?.[1];
      const v = valueOf(inner);
      let val = "", unreadable = false;
      if (t === "s") { const x = v === undefined || !/^\d+$/.test(v.trim()) ? undefined : sst[+v]; if (x === undefined) unreadable = true; val = x ?? ""; }
      else if (t === "inlineStr") val = textOf(inner);
      else if (t === "b") val = v === "1" ? "TRUE" : "FALSE";
      else if (t === "e") { val = ""; unreadable = true; }
      else if (v === undefined && nextOpen(inner, "f", 0) >= 0) unreadable = true;   // a formula with no saved result
      else if (v !== undefined) {
        val = cut(unesc(v));
        if (t === "n" && s !== undefined && dates.has(+s) && /^\d+(\.\d+)?$/.test(val)) val = serialToIso(parseFloat(val));
      }
      val = cut(val);
      const ci = ref ? colIndex(ref) : cells.length;
      if (ci > 60) { if (rn <= 12 && val && nPast < 1000) { nPast++; const l = past.get(rn - 1); if (l) l.push(val); else past.set(rn - 1, [val]); } continue; }
      if (unreadable) bad.add(`${rn - 1}:${ci}`);
      while (cells.length < ci) cells.push("");
      cells[ci] = val;
    }
    while (rows.length < rn - 1) rows.push([]);
    rows[rn - 1] = cells;
  }
  while (rows.length && rows[rows.length - 1]!.every((c) => !c)) rows.pop();
  return rows;
}

// ---------------------------------------------------------------------------------------------------------------------------
export const TEMPLATE_HEADERS = [
  "Unit / House / Member ID", "Name", "Capacity (Owner / 1st Name in Registration, Co-owner, Tenant, Member)", "Mobile number", "Email",
  "Authorized to vote (Yes, or leave blank)", "Weight", "Allowed to attend (Yes / No)", "Allowed to vote (Yes / No)", "Dues paid on (month/day/year, for example 12/31/2026)", "Reason (if not allowed to vote)",
] as const;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const colL = (i: number) => String.fromCharCode(65 + i);
const is = (r: number, c: number, text: string, style: number) => `<c r="${colL(c)}${r}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${esc(text)}</t></is></c>`;

/** An empty, ready-to-fill sheet for the Organizer: instructions, grey headings, drop-downs, a few hundred formatted rows. */
export function buildTemplateXlsx(opts: { rows?: number; societyName?: string; title?: string } = {}): Uint8Array {
  const n = Math.max(1, Math.min(3000, Math.floor(opts.rows ?? 200)));
  const first = 4, last = first + n;
  const how = "HOW TO FILL: one person per row. A unit with several people gets one row each, with the same ID; write Yes under 'Authorized to vote' for each person the Organizer authorizes to vote (a unit with one person needs no mark; any number of people in a unit may be authorized). Name, Mobile number and Email are needed for every row. Weight is optional (blank = 1). Write dates as month/day/year (12/31/2026), as Dec 31, 2026, or as 2026-12-31. Write No under 'Authorized to vote' or 'Allowed to vote' only for a person who may not vote, and give the reason in the last column (for example Dues unpaid, Tenant, Co-owner); a No with no reason has to be fixed before the list can be published. Do not change the headings. Save as .xlsx or .csv and upload it.";
  const rows: string[] = [];
  rows.push(`<row r="1" ht="22" customHeight="1">${is(1, 0, `Townhall Records | ${opts.title ?? "Voter list template"}${opts.societyName ? " | " + opts.societyName : ""}`, 1)}</row>`);
  rows.push(`<row r="2" ht="64" customHeight="1">${is(2, 0, how, 2)}</row>`);
  rows.push(`<row r="3" ht="6" customHeight="1"/>`);
  rows.push(`<row r="4" ht="42" customHeight="1">${TEMPLATE_HEADERS.map((h, i) => is(4, i, h, 3)).join("")}</row>`);
  const widths = [18, 28, 26, 16, 32, 22, 10, 16, 16, 16, 32];
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="4" topLeftCell="A5" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols><sheetData>${rows.join("")}</sheetData>` +
    `<mergeCells count="1"><mergeCell ref="A2:K2"/></mergeCells>` +
    `<dataValidations count="4"><dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="C${first + 1}:C${last}"><formula1>"Owner / 1st Name in Registration,Co-owner,Tenant,Member"</formula1></dataValidation>` +
    `<dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="F${first + 1}:F${last}"><formula1>"Yes,No"</formula1></dataValidation>` +
    `<dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="H${first + 1}:I${last}"><formula1>"Yes,No"</formula1></dataValidation><dataValidation type="list" allowBlank="1" showErrorMessage="0" sqref="K${first + 1}:K${last}"><formula1>"Dues unpaid,Tenant,Co-owner,Not a member of the association,Proxy papers awaited"</formula1></dataValidation></dataValidations></worksheet>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="13"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFD9D9D9"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf><xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment wrapText="1" vertical="center"/></xf></cellXfs></styleSheet>`;
  const wb = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Voter list" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const ct = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
  const f = (name: string, s: string) => ({ name, data: te.encode(s) });
  return zipStored([f("[Content_Types].xml", ct), f("_rels/.rels", rels), f("xl/workbook.xml", wb), f("xl/_rels/workbook.xml.rels", wbRels), f("xl/styles.xml", styles), f("xl/worksheets/sheet1.xml", sheet)]);
}

export const TEMPLATE_CSV = TEMPLATE_HEADERS.map((h) => (h.includes(",") || h.includes("/") ? `"${h}"` : h)).join(",") + "\r\n";
