// Helpers for the wording scans (not a test file). They read source files and pages and find the text people read.
// Used by test/attendance-round7.test.ts. test/wording.test.ts keeps its own copy of the first scanner so that file stays as it was.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** The one sentence the owner allows to contain "your" (exact words, exact full stop). */
export const ALLOWED_SENTENCE = "Copy this link and paste in your AI to work.";
const POSSESSIVE = /\b(my|mine|your|yours)\b/gi;
/** Every my / mine / your / yours in a text, after the one allowed sentence is taken out. */
export const possessivesIn = (text: string): string[] => text.split(ALLOWED_SENTENCE).join(" ").match(POSSESSIVE) ?? [];

/**
 * The string literals of a JS or TS source, comments skipped. Unlike a plain scan, a template literal is read properly: the text parts are one literal
 * (with each ${...} replaced by a space) and any literal inside a ${...} is found too, so `${ok ? "your" : "the"}` cannot hide a word.
 */
export function stringLiterals(src: string, raw = false): string[] {
  const out: string[] = [];
  let i = 0;
  const skipComment = (): boolean => {
    if (src[i] === "/" && src[i + 1] === "/") { while (i < src.length && src[i] !== "\n") i++; return true; }
    if (src[i] === "/" && src[i + 1] === "*") { const e = src.indexOf("*/", i + 2); i = e < 0 ? src.length : e + 2; return true; }
    return false;
  };
  const quoted = (q: string): void => { // at the opening quote of a ' or " string
    let j = i + 1, b = "";
    while (j < src.length && src[j] !== q) { if (src[j] === "\\") { b += src.slice(j, j + 2); j += 2; continue; } if (src[j] === "\n") break; b += src[j]; j++; }
    out.push(b); i = j + 1;
  };
  const template = (): void => { // at the opening backtick
    i++; let b = "";
    while (i < src.length && src[i] !== "`") {
      if (src[i] === "\\") { b += src.slice(i, i + 2); i += 2; continue; }
      if (src[i] === "$" && src[i + 1] === "{") { const from = i + 2; i = from; expression(); b += raw ? "${" + src.slice(from, i - 1) + "}" : " "; continue; }
      b += src[i]; i++;
    }
    out.push(b); i++;
  };
  const expression = (): void => { // inside ${ ... }: read until its closing brace, finding literals on the way
    let depth = 1;
    while (i < src.length && depth > 0) {
      if (skipComment()) continue;
      const c = src[i]!;
      if (c === '"' || c === "'") { quoted(c); continue; }
      if (c === "`") { template(); continue; }
      if (c === "{") depth++; else if (c === "}") depth--;
      i++;
    }
  };
  while (i < src.length) {
    if (skipComment()) continue;
    const c = src[i]!;
    if (c === '"' || c === "'") quoted(c); else if (c === "`") template(); else i++;
  }
  return out;
}

/** Every file under `dir` whose name matches `pattern`, skipping node_modules. */
export function filesUnder(dir: string, pattern: RegExp): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...filesUnder(p, pattern)); else if (pattern.test(name)) out.push(p);
  }
  return out.sort();
}

/** What people read in a page: its visible text and the attributes that carry words (placeholder, title, aria-label, alt, content). Scripts and styles are left out. */
export function pageTexts(html: string): string[] {
  const body = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ");
  const attrs = [...body.matchAll(/\s(?:placeholder|title|aria-label|alt|content)="([^"]*)"/gi)].map((m) => m[1]!);
  return [body.replace(/<[^>]*>/g, " "), ...attrs];
}

/** The literals inside the parentheses of every call that matches `callee` (a call may nest others). With `raw`, a ${...} in a template stays as written. */
export function callLiterals(src: string, callee: RegExp, raw = false): string[] {
  const out: string[] = [];
  const re = new RegExp(callee.source + "\\s*\\(", "g");
  for (let m = re.exec(src); m; m = re.exec(src)) {
    let i = m.index + m[0].length, depth = 1; const start = i;
    while (i < src.length && depth > 0) {
      const c = src[i]!;
      if (c === '"' || c === "'" || c === "`") { const q = c; i++; while (i < src.length && src[i] !== q) { if (src[i] === "\\") i++; i++; } }
      else if (c === "(") depth++; else if (c === ")") depth--;
      i++;
    }
    out.push(...stringLiterals(src.slice(start, i - 1), raw));
  }
  return out;
}

/** The sentence-like messages among some literals: they start with a capital letter, have a space and end with . ? or !  (a ${MAX_ROWS} left in a template is read as 6000). */
export const sentences = (lits: string[]): string[] => lits.map((s) => s.replace(/\$\{MAX_ROWS\}/g, "6000")).filter((s) => /^[A-Z][^]* [^]*[.?!]$/.test(s) && s.length > 12);

export const read = (p: string) => readFileSync(p, "utf8");

/** The vendored signoff library (src/vendor/signoff) must stay byte-identical, and it has its own wording ("your personal link"). Its texts are never shown to people (test "no text of the signoff library reaches a person" in meeting-signing.test.ts).
 *  So the wording scans leave out EXACTLY these six files, and only while each one still has exactly the pinned sha256: a file with a changed byte (or a new file in that folder) is scanned like any other. */
export const SIGNOFF_PINS: Record<string, string> = {
  "src/vendor/signoff/chain.ts": "7d6fa0737c3b0cbb013a7bc87a2dda597174977d875f3d7bd9dd9bc5c706b63b",
  "src/vendor/signoff/hash.ts": "a148635da3ba6716806b64a327aec98136cc859553a283f37915bfa92b9fb2a0",
  "src/vendor/signoff/index.ts": "b87dde990d7c0f0cfb475a44707ee80c39596c29eb85224abd594e1e7f495bcc",
  "src/vendor/signoff/memory-store.ts": "6523bd3143d64c4696ecd7be810e86b83e87c96bbc63f832ba1509f8ba74f6ff",
  "src/vendor/signoff/signoff.ts": "7ef17a6fdc0bae0fb6837bf7fee0baa207507bd0798c27545bb7f02acad46af6",
  "src/vendor/signoff/types.ts": "87505749d878ce8be115eb4f80c9dd200a374947fa0f97e9b187004f9468b13c",
};
/** True only for a pinned vendored file whose bytes still hash to the pin (`path` with / or \ ; `bytes` are the file's bytes as they are on disk). */
export const isPinnedVendored = (path: string, bytes: Buffer): boolean => {
  const pin = SIGNOFF_PINS[path.split("\\").join("/")];
  return !!pin && createHash("sha256").update(bytes).digest("hex") === pin;
};
