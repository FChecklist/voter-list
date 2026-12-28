// Plain cleaning of the values people type or paste. Every function is pure and returns what it did, so the import can say
// exactly what it mended ("42 mobile numbers written in a tidier form") instead of changing data silently.

export type Capacity = "Owner" | "Co-owner" | "Tenant" | "Proxy" | "Member";
export const CAPACITIES: Capacity[] = ["Owner", "Co-owner", "Tenant", "Proxy", "Member"];
/** What a person sees for a capacity (the owner's wording, 14 Nov 2026). The stored value stays "Owner"; only the words people read change, in the pages, lists, exports and emails. */
export const CAPACITY_LABEL: Record<Capacity, string> = { Owner: "Owner / 1st Name in Registration", "Co-owner": "Co-owner", Tenant: "Tenant", Proxy: "Proxy", Member: "Member" };
export const capLabel = (c: string | null | undefined): string => (c && (CAPACITY_LABEL as Record<string, string>)[c]) || c || "";

/** NFC, odd spaces and zero-width marks removed, runs of white space folded to one space, trimmed. */
export function squeeze(s: unknown): string {
  return String(s ?? "")
    .normalize("NFC")
    .replace(/[​-‍﻿­]/g, "")
    .replace(/[  -   　\t\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Excel hands numbers over as 9.0000001E9 or 9000000101.0; undo that without guessing at anything else. */
export function undoSpreadsheetNumber(s: string): string {
  const t = s.trim();
  if (/^\d+\.0+$/.test(t)) return t.replace(/\.0+$/, "");
  if (/^\d+(\.\d+)?e\+?\d+$/i.test(t)) {
    const n = Number(t);
    if (Number.isFinite(n) && n < 1e16) return BigInt(Math.round(n)).toString();
  }
  return t;
}

/** Comparison key for a flat / house / member id: A-101, a 101, A/101 and A101 are the same unit. */
export function unitKey(s: string): string {
  return squeeze(s).toUpperCase().replace(/[\s\-_/.\\]+/g, "");
}

/** The display form of an id: squeezed, and the 'a 101' habit of lower case letters tidied to upper case when it is short. */
export function unitDisplay(s: string): string {
  const t = squeeze(undoSpreadsheetNumber(squeeze(s)));
  return t.length <= 12 ? t.toUpperCase() : t;
}

/** The trim of a name, in one pass from each end. The pattern it replaces, a leading and a trailing run of white space and `.,;:'"-_*#` joined by "|" and anchored with ^ and $, took time that grows with the SQUARE of a long run of those characters (the trailing half starts again at every character of the run),
 *  so a 100,000-character cell took 15 seconds. The result is the same (white space counts as in the pattern class for white space); the time is proportional to the length. */
const NAME_LEAD = ".,;:'\"-_*#", NAME_TRAIL = ",;:'\"-_*#";
function trimRuns(t: string, lead: string, trail: string): string {
  let a = 0, b = t.length;
  while (a < b && (lead.includes(t[a]!) || /\s/.test(t[a]!))) a++;
  while (b > a && (trail.includes(t[b - 1]!) || /\s/.test(t[b - 1]!))) b--;
  return t.slice(a, b);
}
const SMALL = new Set(["of", "de", "da", "di", "bin", "bint", "al", "van", "von"]);
/** Title case ONLY when the whole name is upper case or lower case (shouted or lazily typed); a mixed-case name is left alone. */
export function cleanName(s: string): { value: string; mended: boolean } {
  const t = trimRuns(squeeze(s), NAME_LEAD, NAME_TRAIL);
  const letters = t.replace(/[^A-Za-z]/g, "");
  if (letters.length >= 3 && !/[^\x00-\x7F]/.test(t) && (letters === letters.toUpperCase() || letters === letters.toLowerCase())) {
    const v = t.toLowerCase().replace(/(^|[\s'\-.])([a-z])/g, (_m, a: string, b: string) => a + b.toUpperCase());
    const w = v.split(" ").map((x, i) => (i > 0 && SMALL.has(x.toLowerCase()) ? x.toLowerCase() : x)).join(" ");
    return { value: w, mended: w !== t };
  }
  return { value: t, mended: t !== s };
}

/** The "=" padding taken off the end of a base64 text, in one pass (the pattern `/=+$/` took time that grows with the square of a run of "=": 100,000 of them took 13 seconds, a 12 MB request hours). */
export const stripPadding = (s: string): string => { let e = s.length; while (e > 0 && s.charCodeAt(e - 1) === 61) e--; return s.slice(0, e); };

export interface Cleaned<T> { value: T; ok: boolean; mended: boolean; problem?: string }

/**
 * India: ten digits starting 6-9 (a +91 / 91 / 0 prefix is removed). United States: a +1 / 1 prefix is removed, then exactly 10 digits are needed (area code first).
 * Elsewhere: 7 to 15 digits, kept as digits.
 * Voter list 0.27.6 (28 Dec 2026): a member of either kind of list may have a number from another country. Written with + (or 00) and that
 * country's code, 8 to 15 digits are accepted and kept with the +, so it is read the same way the next time.
 */
export function cleanMobile(s: string, country = "India"): Cleaned<string> {
  const raw = squeeze(undoSpreadsheetNumber(squeeze(s)));
  if (!raw) return { value: "", ok: false, mended: false, problem: "missing" };
  let d = raw.replace(/[\s().\-]/g, "");
  if (!/^\+?\d+$/.test(d)) return { value: raw, ok: false, mended: false, problem: "not a number" };
  const coded = /^(\+|00)/.test(d);
  d = d.replace(/^\+/, "").replace(/^00/, "");
  const home = country === "India" ? "91" : country === "United States" ? "1" : "";
  if (coded && home && !d.startsWith(home)) {
    const ok = /^[1-9]\d{7,14}$/.test(d);
    return { value: ok ? `+${d}` : raw, ok, mended: ok && `+${d}` !== raw, problem: ok ? undefined : "after the + and the country code, a mobile number has 8 to 15 digits in all" };
  }
  if (country === "India") {
    if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
    else if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
    const ok = /^[6-9]\d{9}$/.test(d);
    return { value: ok ? d : raw, ok, mended: ok && d !== raw, problem: ok ? undefined : "write a 10-digit mobile number starting with 6, 7, 8 or 9, or + and the country code for a number from another country" };
  }
  if (country === "United States" && d.length === 11 && d.startsWith("1")) d = d.slice(1); // a +1 / 1 prefix is removed: a US number is its ten digits, area code first
  if (country === "United States") { const ok = /^\d{10}$/.test(d); return { value: ok ? d : raw, ok, mended: ok && d !== raw, problem: ok ? undefined : "write a 10-digit mobile number with the area code first, for example (415) 555-0134, or + and the country code for a number from another country" }; }
  const ok = d.length >= 7 && d.length <= 15;
  return { value: ok ? d : raw, ok, mended: ok && d !== raw, problem: ok ? undefined : "a mobile number has 7 to 15 digits" };
}

/** How a phone number is shown to people: a US number as (415) 555-0134; anything else as it is stored. */
export function formatPhone(value: string, country?: string | null): string {
  const m = country === "United States" ? /^(\d{3})(\d{3})(\d{4})$/.exec(value) : null;
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : value;
}

const EMAIL_RE = /^[a-z0-9._%+'\-]+@[a-z0-9\-]+(\.[a-z0-9\-]+)+$/i;
export function cleanEmail(s: string): Cleaned<string> {
  const raw = squeeze(s);
  if (!raw) return { value: "", ok: false, mended: false, problem: "missing" };
  if ((raw.match(/@/g) ?? []).length > 1) return { value: raw, ok: false, mended: false, problem: "two email addresses in one box" };
  // the trailing `/[.,;:]+$/` was a loop over the rest of the text for every character of a long run (quadratic); now one pass back from the end, and the length is tested before the pattern runs
  let v = raw.replace(/^mailto:/i, "").replace(/^<|>$/g, "");
  let end = v.length; while (end > 0 && ".,;:".includes(v[end - 1]!)) end--;
  v = v.slice(0, end).toLowerCase();
  const ok = v.length <= 120 && EMAIL_RE.test(v) && !v.includes("..") && !v.startsWith(".");
  return { value: ok ? v : raw, ok, mended: ok && v !== raw, problem: ok ? undefined : "does not look like an email address" };
}

export function parseCapacity(s: string): Capacity | null {
  const t = squeeze(s).toLowerCase().replace(/[^a-z]/g, "");
  if (!t) return null;
  if (["owner", "ownerstnameinregistration", "o", "own", "flatowner", "houseowner", "primaryowner", "firstowner", "landlord"].includes(t)) return "Owner";
  if (["coowner", "co", "jointowner", "secondowner", "joint", "coown"].includes(t)) return "Co-owner";
  if (["tenant", "t", "renter", "rent", "lessee", "tenants"].includes(t)) return "Tenant";
  if (["proxy", "p", "authorisedproxy", "authorizedproxy", "proxyholder", "representative"].includes(t)) return "Proxy";
  if (["member", "m", "associatemember", "shareholder", "ordinarymember"].includes(t)) return "Member";
  return null;
}

/** Yes / No in the ways people write them. null = blank, undefined = not understood. */
export function parseYesNo(s: unknown): boolean | null | undefined {
  const t = squeeze(s).toLowerCase();
  if (!t) return null;
  if (["yes", "y", "true", "1", "t", "ok", "✓", "✔", "haan", "ha"].includes(t)) return true;
  if (["no", "n", "false", "0", "f", "nahi", "nahin", "-"].includes(t)) return false;
  return undefined;
}

/** A weight such as 1, 2, 1.5, "1,000" -> thousandths. Blank -> null. Not a positive number -> undefined. */
export function parseWeight(s: unknown): number | null | undefined {
  let t = squeeze(undoSpreadsheetNumber(squeeze(s)));
  if (!t) return null;
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, "");
  if (/^\d+,\d{1,2}$/.test(t)) t = t.replace(",", "."); // 2,5 written the European way
  if (!/^\d+(\.\d{1,3})?$/.test(t)) return undefined;
  const milli = Math.round(parseFloat(t) * 1000);
  if (!(milli > 0) || milli > 1_000_000_000) return undefined; // weight 1 million is the ceiling
  return milli;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const validDate = (y: number, m: number, d: number) => { const t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d; };
const iso = (y: number, m: number, d: number) => `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const monthOf = (w: string): number => MONTHS.indexOf(w.slice(0, 3).toLowerCase()) + 1; // the first three letters decide, as before
/** How a written number date such as 12/05/2026 is read for a list. A United States list reads month first, the other countries this product knows read day first. An unknown country has no order, so a number date there is refused rather than guessed. */
export type DateOrder = "mdy" | "dmy" | null;
export const dateOrderOf = (country?: string | null): DateOrder => (country === "United States" ? "mdy" : country && ["India", "Bangladesh", "Bhutan", "Nepal", "Sri Lanka", "Singapore", "United Arab Emirates", "United Kingdom"].includes(country) ? "dmy" : null);
/** One example of the date format for a list, for messages and the template. */
export const dateExample = (country?: string | null): string => (dateOrderOf(country) === "mdy" ? "11/15/2026 or 2026-11-15" : dateOrderOf(country) === "dmy" ? "15/11/2026 or 2026-11-15" : "2026-11-15 or Nov 15, 2026");
/** ISO yyyy-mm-dd always; written months ("Dec 5, 2026", "December 5, 2026", "5 Dec 2026", "15-Nov-2026") always; numbers with / . - read month first for a United States list and day first for the countries that read day first (India and the others listed above); no country given = numbers refused. An Excel serial is read as before. null = blank, undefined = not understood. */
export function parseDate(s: unknown, country?: string | null): string | null | undefined {
  const t = squeeze(undoSpreadsheetNumber(squeeze(s)));
  if (!t) return null;
  const order = dateOrderOf(country);
  let m: RegExpExecArray | null;
  const yr = (x: string) => (x.length === 2 ? 2000 + +x : +x);
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t))) return validDate(+m[1]!, +m[2]!, +m[3]!) ? iso(+m[1]!, +m[2]!, +m[3]!) : undefined;
  if ((m = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2}|\d{4})$/.exec(t))) {
    if (!order) return undefined;
    const [d, mo] = order === "mdy" ? [+m[2]!, +m[1]!] : [+m[1]!, +m[2]!]; const y = yr(m[3]!);
    return validDate(y, mo, d) ? iso(y, mo, d) : undefined;
  }
  if ((m = /^(\d{1,2})(?:\s+|\s*[-/.]\s*)([A-Za-z]{3,9})\.?(?:\s+|\s*[-/.,]\s*)(\d{2}|\d{4})$/.exec(t))) { const y = yr(m[3]!); const mo = monthOf(m[2]!); return mo && validDate(y, mo, +m[1]!) ? iso(y, mo, +m[1]!) : undefined; }
  if ((m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?\s*,?\s*(\d{4})$/.exec(t))) { const y = +m[3]!; const mo = monthOf(m[1]!); return mo && validDate(y, mo, +m[2]!) ? iso(y, mo, +m[2]!) : undefined; }
  if (/^\d{5}$/.test(t)) { const n = +t; if (n >= 30000 && n <= 60000) { const dt = new Date(Date.UTC(1899, 11, 30) + n * 86400000); return iso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate()); } }
  return undefined;
}

/** Levenshtein distance, capped (early exit above `max`). */
export function editDistance(a: string, b: string, max = 3): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]; let best = i;
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      cur.push(v); if (v < best) best = v;
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length]!;
}

/** For comparing people: lower case, letters and digits only, honorific words dropped, word order ignored. */
export function nameKey(s: string): string {
  return squeeze(s).toLowerCase().replace(/\b(mr|mrs|ms|miss|dr|shri|smt|sri|shrimati|prof|late)\b\.?/g, " ").replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean).sort().join(" ");
}
