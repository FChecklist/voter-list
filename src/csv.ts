// CSV / TSV reading and writing. Reading follows RFC 4180 (quotes, doubled quotes, line breaks inside quotes) and sniffs the delimiter,
// because "paste from any sheet" arrives tab-separated and Indian Excel exports often use semicolons.
// Writing defuses spreadsheet formula injection: a cell that starts with = + - @ is written with a leading apostrophe.

export const MAX_TEXT_BYTES = 3_000_000;
/** The most characters of one cell that are kept. The rest is dropped while the cell is read, BEFORE anything cleans it, so no cleaner or scan ever sees more.
 *  Every value this service keeps is far shorter (ID 40, name 120, e-mail 120, mobile 20, reason 120); a longer one is still refused or flagged for being too long, because the cut leaves it above its limit. */
export const MAX_CELL = 200;
export const MAX_ROWS = 6000;
/** The most cells in one row of a CSV or paste. A real sheet has 11 columns (a few more with notes); a row with more is refused instead of being read cell by cell (3 million commas are 3 million cells). */
export const MAX_COLS = 1000;
export const MSG_COLS = "A row has more than 1,000 columns. Please remove the extra columns.";

export function sniffDelimiter(text: string): string {
  const head = text.slice(0, 4000).split(/\r?\n/).filter((l) => l.trim()).slice(0, 5);
  let best = ",", bestScore = -1;
  for (const d of ["\t", ",", ";", "|"]) {
    const counts = head.map((l) => stripQuoted(l).split(d).length - 1);
    if (!counts.length || counts[0] === 0) continue;
    const consistent = counts.every((c) => c === counts[0]);
    const score = counts[0]! * (consistent ? 10 : 1);
    if (score > bestScore) { bestScore = score; best = d; }
  }
  return best;
}
const stripQuoted = (l: string) => l.replace(/"[^"]*"/g, "");

export function parseDelimited(input: string, delimiter?: string): string[][] {
  if (input.length > MAX_TEXT_BYTES) throw new Error("This file is larger than 3 MB. Please split the list.");
  const text = input.replace(/^﻿/, "");
  const d = delimiter ?? sniffDelimiter(text);
  const rows: string[][] = []; let row: string[] = [], cell = "", q = false, i = 0;
  const endRow = () => { if (row.length >= MAX_COLS) throw new Error(MSG_COLS); row.push(cell); cell = ""; if (row.some((c) => c.trim() !== "")) rows.push(row); row = []; if (rows.length > MAX_ROWS + 50) throw new Error(`More than ${MAX_ROWS} rows. Please split the list.`); };
  while (i < text.length) {
    const c = text[i]!;
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { if (cell.length < MAX_CELL) cell += '"'; i += 2; continue; } q = false; i++; continue; }
      if (cell.length < MAX_CELL) cell += c; i++; continue;
    }
    if (c === '"' && cell === "") { q = true; i++; continue; }
    if (c === d) { if (row.length >= MAX_COLS) throw new Error(MSG_COLS); row.push(cell); cell = ""; i++; continue; }
    if (c === "\r") { if (text[i + 1] === "\n") i++; endRow(); i++; continue; }
    if (c === "\n") { endRow(); i++; continue; }
    if (cell.length < MAX_CELL) cell += c; i++;
  }
  if (q) throw new Error("A quotation mark was opened and never closed. Please check the file.");
  if (cell !== "" || row.length) endRow();
  return rows;
}

export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
export const toCsv = (rows: unknown[][]): string => rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
