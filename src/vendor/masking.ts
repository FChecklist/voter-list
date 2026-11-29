// Masking of personal data (Amendment A6) and the scanner that proves no complete e-mail or phone number is left in public output.
const stars = (n: number) => "*".repeat(Math.max(1, n));

/** The owner's rules for what anyone but the Organizer/Hosts may see. The number of stars never depends on the real length, so the length leaks nothing. */
const STARS = "*".repeat(6);

/** jane.example@example.com -> ********mple@example.com (the last 4 letters of the part before @, then the whole domain). Short names show fewer letters. */
export function maskEmail(email: string): string {
  const e = email.trim();
  const at = e.lastIndexOf("@");
  if (at < 1 || at === e.length - 1 || /\s/.test(e)) return "********@****";
  const local = Array.from(e.slice(0, at)), domain = e.slice(at + 1);
  const show = Math.min(4, Math.max(1, Math.floor(local.length / 2)));
  return "********" + local.slice(local.length - show).join("") + "@" + domain;
}

/** 9876543210 -> ******3210 (only the last 4 digits; a leading 91 on a 12-digit number is dropped) */
export function maskPhone(phone: string): string {
  let d = phone.replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
  if (d.length < 6) return "******";
  return "*".repeat(d.length - 4) + d.slice(-4);
}

/** Rajat Agarwal -> Raj****** Aga****** (first 3 letters of the first name, of the middle name if any, and of the last name; a part of 3 letters or fewer shows 1 letter). */
export function maskName(name: string): string {
  const w = name.trim().split(/\s+/).filter(Boolean);
  if (!w.length) return "*";
  const pick = w.length <= 2 ? w : [w[0]!, w[1]!, w[w.length - 1]!]; // first, middle (the second word), last
  return pick.map((x) => { const c = Array.from(x); return c.slice(0, c.length <= 3 ? 1 : 3).join("") + STARS; }).join(" ");
}

export interface ScanOptions {
  /** Exact public strings (e.g. a 10-digit registration number) that are allowed to appear. */
  allow?: string[];
  /** Known private values (full e-mails, phones, names). None of them may appear, case-insensitively. */
  forbidden?: string[];
}
export interface ScanFinding { kind: "email" | "phone" | "forbidden"; sample: string }

/** LOCAL PATCH (voter-list 0.10.0): the original was `/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g`, which starts again at every character of a long run of such characters that has no "@" (or no domain after it) and
 *  reads to the end of the run each time: time grew with the SQUARE of the run (80,000 characters took 3 seconds, 12 MB hours). `emailMatches` finds the same matches, in the same order, with the same text, by looking at each "@" once: the
 *  run to its left (never back past the end of the last match) and the domain after it, tried once with a sticky pattern. test/redos-text.test.ts compares it with the original pattern on many random strings. */
const isLabel = (c: number) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 45;
/** The length of a domain starting at `i` (`[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+`, greedy, ending after the last complete ".label"), or 0 if there is none. Written out by hand: one sticky regular expression per "@" cost about 1 second for 3 million of them. */
function domainLength(t: string, i: number): number {
  const n = t.length; let p = i;
  while (p < n && isLabel(t.charCodeAt(p))) p++;
  if (p === i) return 0;
  let end = 0;
  while (p + 1 < n && t.charCodeAt(p) === 46 && isLabel(t.charCodeAt(p + 1))) { p++; while (p < n && isLabel(t.charCodeAt(p))) p++; end = p; }
  return end ? end - i : 0;
}
const isLocal = (c: number) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 46 || c === 95 || c === 37 || c === 43 || c === 45;
export function emailMatches(t: string): Array<{ index: number; text: string }> {
  const out: Array<{ index: number; text: string }> = [];
  let from = 0, at = t.indexOf("@");
  while (at >= 0) {
    let s = at; while (s > from && isLocal(t.charCodeAt(s - 1))) s--;
    if (s < at) {
      const len = domainLength(t, at + 1);
      if (len) { const end = at + 1 + len; out.push({ index: s, text: t.slice(s, end) }); from = end; at = t.indexOf("@", end); continue; }
    }
    at = t.indexOf("@", at + 1);
  }
  return out;
}
const PHONE_SHAPES: RegExp[] = [
  /(?<![\w])\+?91[\s-]?\d{5}[\s-]?\d{5}(?![\w])/g, // +91 98765 43210
  /(?<![\w-])\d{5}[\s-]\d{5}(?![\w-])/g, // 98765 43210
  /(?<![\w-])\d{3}[\s-]\d{3}[\s-]\d{4}(?![\w-])/g, // 987-654-3210
  /(?<!\d)91\d{10}(?!\d)/g, // 919876543210
  /(?<!\d)0\d{10}(?!\d)/g, // 09876543210 (trunk prefix)
  /(?<!\d)\d{10}(?!\d)/g, // 9876543210
];
/** Hashes, signatures and ids are long opaque tokens; they can contain runs of digits by chance, so they are not phone numbers. */
const OPAQUE = /[A-Za-z0-9_-]{14,}/g;
/** A run of 11+ hex characters / digits that includes at least one hex LETTER (an id or hash fragment). Real phone numbers have no letters. */
const HEXID = /(?<![A-Za-z0-9_-])(?=[0-9a-fA-F_-]*[a-fA-F])[0-9a-fA-F_-]{11,}(?![A-Za-z0-9_-])/g;

export function scanPublic(text: string, opt: ScanOptions = {}): ScanFinding[] {
  const out: ScanFinding[] = [];
  let t = text;
  for (const a of opt.allow ?? []) if (a) t = t.split(a).join(" ");
  for (const m of emailMatches(t)) if (t[m.index - 1] !== "*") out.push({ kind: "email", sample: m.text }); // ********mple@example.com is the masked form
  // opaque tokens that contain a letter are ids/hashes; pure digit tokens (13-digit timestamps) are numbers, kept visible only if exactly 10 or 12 digits
  const stripped = t.replace(OPAQUE, (tok) => (/[A-Za-z]/.test(tok) || /^\d{13,}$/.test(tok) ? " " : tok));
  const strippedHex = stripped.replace(HEXID, " "); // short id fragments such as 1234567890ed (digits then hex letters) are ids, not phone numbers
  for (const re of PHONE_SHAPES) for (const m of strippedHex.match(re) ?? []) out.push({ kind: "phone", sample: m });
  const low = text.toLowerCase();
  for (const f of opt.forbidden ?? []) if (f && low.includes(f.toLowerCase())) out.push({ kind: "forbidden", sample: f });
  return out;
}
