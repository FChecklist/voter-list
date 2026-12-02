// The only place where Meetings, Elections and Results talk to the separate Attendance service (PLAN-AT1 V2, docs/ATTENDANCE-SERVICE.md).
// The switch is OFF by default: with none of the three settings set, nothing here is used and the product behaves as it did before (the Attendance tables of this database answer).
//   ATTENDANCE_URL         the address of the service, https only, set by the site owner in the host's settings (never typed by a user and never taken from a request)
//   ATTENDANCE_PUBLIC_KEY  the pinned public key (Ed25519, base64url) the signed counts files must verify against
//   ATTENDANCE_SERVICE_KEY the secret key for the yes/no "is this person present" address (32 to 200 characters)
// All three set and valid = "on". None set = "off". Anything in between (one or two set, or a value that is not usable) = "bad": every reader then FAILS CLOSED and says so in plain words.
// Failing closed means: nobody is treated as present, no quorum is invented, no attendance figure is used, no paper ballot is given.
// Duties kept here: https only; no redirects followed; a time limit and a size limit on every call; only what the contract needs is sent (the link and session id in the address; for the yes/no call the flat and the email address
// of the one person asked about); the service key goes only into the one header of the one call that needs it and never into a log, an error text, an audit line or an answer to a browser.
import { HttpError } from "./errors";
import type { Env } from "./db";
import { verifyCountsFile, type CountsBodyRead } from "./attendance-counts";

export const limits = { timeoutMs: 6_000 }; // an object only so a test can shorten it
export const COUNTS_MAX_BYTES = 4_096;   // a real counts file is about 500 bytes
export const PRESENT_MAX_BYTES = 512;    // the answer is {"present":true} or {"present":false}
export const FRESH_MS = 5 * 60_000;      // an open session's file older than this is refused (the figure may have changed)

export type ServiceConfig =
  | { mode: "off" }
  | { mode: "on"; base: string; publicKey: string; serviceKey: string }
  | { mode: "bad"; problems: string[] };

const NAMES = ["ATTENDANCE_URL", "ATTENDANCE_PUBLIC_KEY", "ATTENDANCE_SERVICE_KEY"] as const;
const clean = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** The three settings, judged. The values themselves are never put in `problems`, only the names and what is wrong. */
export function serviceConfig(env: Env): ServiceConfig {
  const url = clean(env.ATTENDANCE_URL), key = clean(env.ATTENDANCE_PUBLIC_KEY), svc = clean(env.ATTENDANCE_SERVICE_KEY);
  if (!url && !key && !svc) return { mode: "off" };
  const problems: string[] = [];
  let base = "";
  if (!url) problems.push("ATTENDANCE_URL is not set");
  else {
    try {
      const u = new URL(url);
      if (u.protocol !== "https:") problems.push("ATTENDANCE_URL must start with https://");
      else if (u.username || u.password || u.search || u.hash || (u.pathname !== "/" && u.pathname !== "") || !u.hostname || url.length > 200) problems.push("ATTENDANCE_URL must be only the address of the service, such as https://attendance.example, with no user name, path, query or fragment");
      else base = u.origin;
    } catch { problems.push("ATTENDANCE_URL is not an address"); }
  }
  if (!key) problems.push("ATTENDANCE_PUBLIC_KEY is not set");
  else if (!/^[A-Za-z0-9_-]{43}$/.test(key)) problems.push("ATTENDANCE_PUBLIC_KEY is not a public key (43 letters and digits)");
  if (!svc) problems.push("ATTENDANCE_SERVICE_KEY is not set");
  else if (!/^[\x21-\x7e]{32,200}$/.test(svc)) problems.push("ATTENDANCE_SERVICE_KEY must be 32 to 200 plain characters");
  if (problems.length) return { mode: "bad", problems };
  return { mode: "on", base, publicKey: key, serviceKey: svc };
}
export const serviceOn = (env: Env): boolean => serviceConfig(env).mode === "on";
/** True whenever any of the three settings is set, whether or not it is right: the readers then do not use this product's own Attendance tables. */
export const serviceTouched = (env: Env): boolean => serviceConfig(env).mode !== "off";

/** The plain words for the Organizer when the settings are half set or wrong. Names only, never a value. */
export function configWords(c: Extract<ServiceConfig, { mode: "bad" }>): string {
  return `The attendance service is not set up correctly: ${c.problems.join("; ")}. Until the site owner fixes this, no attendance figure is used, nobody is treated as present and no quorum is assumed.`;
}

// ------------------------------------------------------------------------------------------------------------------ the reference to a session
/** The Organizer names a session of the service as `<link>-<session>`, for example 0123456789abcdef-att_0123456789abcdef01 (the voter link of the list there, a dash, the session id). It fits where a session id was kept. */
export function parseRef(v: unknown): { link: string; sessionId: string } | null {
  const m = /^([0-9a-f]{16})-(att_[0-9a-f]{18})$/.exec(typeof v === "string" ? v.trim() : "");
  return m ? { link: m[1]!, sessionId: m[2]! } : null;
}

// ------------------------------------------------------------------------------------------------------------------ one bounded call
export type Failure = "config" | "missing" | "unreachable" | "busy" | "untrusted" | "wrong" | "stale" | "not_closed" | "refused";
export type Verdict<T> = { ok: true; value: T } | { ok: false; kind: Failure; text: string };

const SAFE = "Nobody is treated as present and no quorum is assumed.";
const WORDS: Record<Exclude<Failure, "config">, string> = {
  missing: "That attendance session was not found in the attendance service.",
  unreachable: `The attendance service could not be reached in time, so its figures are not used. ${SAFE} Please try again in a minute.`,
  busy: `The attendance service is busy and asked us to wait, so its figures are not used. ${SAFE} Please try again in a minute.`,
  untrusted: `The attendance figures did not pass the check against the key the site owner set, so they are not used. ${SAFE} Please tell the site owner.`,
  wrong: `The attendance service answered for a different list or session than the one asked about, so its figures are not used. ${SAFE}`,
  stale: `The attendance figures are older than five minutes, so they are not used. ${SAFE} Please try again in a minute.`,
  not_closed: "That attendance session is still open. A result is made only from a closed session.",
  refused: `The attendance service refused the request, so its answer is not used. ${SAFE} Please tell the site owner.`,
};
const no = (kind: Failure, text?: string): { ok: false; kind: Failure; text: string } => ({ ok: false, kind, text: text ?? WORDS[kind as Exclude<Failure, "config">] });

/** Read at most `max` bytes; more than that, or an answer that never ends, is a failure. */
async function readCapped(res: Response, max: number): Promise<string | null> {
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > max) { try { await res.body?.cancel(); } catch { /* ignore */ } return null; }
  if (!res.body) return "";
  const reader = res.body.getReader(); const parts: Uint8Array[] = []; let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { try { await reader.cancel(); } catch { /* ignore */ } return null; }
    parts.push(value);
  }
  const all = new Uint8Array(n); let o = 0; for (const p of parts) { all.set(p, o); o += p.byteLength; }
  return new TextDecoder().decode(all);
}

interface Raw { status: number; text: string }
/** One call to the service. Never throws: any trouble on the way is `unreachable`. No redirect is followed (a redirect could carry the key to another address). */
async function call(env: Env, cfg: Extract<ServiceConfig, { mode: "on" }>, method: "GET" | "POST", path: string, opts: { body?: string; max: number; withKey?: boolean }): Promise<Raw | null> {
  const doFetch = env.attendanceFetch ?? fetch;
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clock = new Promise<null>((res) => { timer = setTimeout(() => { ac.abort(); res(null); }, limits.timeoutMs); });
  const headers: Record<string, string> = { accept: "application/json" };
  if (opts.withKey) { headers.authorization = `Bearer ${cfg.serviceKey}`; headers["x-att"] = "1"; headers["content-type"] = "application/json"; }
  const work = (async (): Promise<Raw | null> => {
    const res = await doFetch(cfg.base + path, { method, headers, body: opts.body, redirect: "manual", signal: ac.signal, credentials: "omit", cache: "no-store" } as RequestInit);
    if (res.status >= 300 && res.status < 400) { try { await res.body?.cancel(); } catch { /* ignore */ } return { status: 502, text: "" }; }
    const text = await readCapped(res, opts.max);
    return text === null ? null : { status: res.status, text };
  })().catch(() => null);
  try { return await Promise.race([work, clock]); } finally { if (timer) clearTimeout(timer); }
}

const statusKind = (s: number): Failure => (s === 404 || s === 410 ? "missing" : s === 429 ? "busy" : s === 401 || s === 403 ? "refused" : "unreachable");

/** The signed counts of one session: fetched, then checked with the pinned key, the link, the session and the age. Any doubt is a refusal. */
export async function readCounts(env: Env, ref: unknown, now: number, o: { requireClosed?: boolean } = {}): Promise<Verdict<CountsBodyRead>> {
  const cfg = serviceConfig(env);
  if (cfg.mode === "off") return no("missing");
  if (cfg.mode === "bad") return no("config", configWords(cfg));
  const r = parseRef(ref);
  if (!r) return no("missing", "That is not a session of the attendance service. Name it as the list's attendance link, a dash and the session id.");
  const raw = await call(env, cfg, "GET", `/api/v/${r.link}/attendance/${r.sessionId}/counts.json`, { max: COUNTS_MAX_BYTES });
  if (!raw) return no("unreachable");
  if (raw.status !== 200) return no(statusKind(raw.status));
  let file: unknown; try { file = JSON.parse(raw.text); } catch { return no("untrusted"); }
  const v = await verifyCountsFile(file, cfg.publicKey, { listSlug: r.link, sessionId: r.sessionId }, { now, maxAgeMs: FRESH_MS, requireClosed: !!o.requireClosed });
  if (v.ok) return { ok: true, value: v.body };
  const kind: Failure = v.reason === "wrong_list" || v.reason === "wrong_session" ? "wrong" : v.reason === "too_old" || v.reason === "from_the_future" ? "stale" : v.reason === "not_closed" ? "not_closed" : "untrusted";
  return no(kind);
}

/** Is this one person marked present? Only a plain `{"present":true}` with status 200 is a yes. Everything else is a no, and `failure` says whether it was a real no or trouble. */
export async function askPresent(env: Env, ref: unknown, unit: string, email: string): Promise<Verdict<boolean>> {
  const cfg = serviceConfig(env);
  if (cfg.mode === "off") return no("missing");
  if (cfg.mode === "bad") return no("config", configWords(cfg));
  const r = parseRef(ref);
  if (!r) return no("missing", "That is not a session of the attendance service.");
  const body = JSON.stringify({ listSlug: r.link, sessionId: r.sessionId, unit: String(unit).slice(0, 200), email: String(email).slice(0, 200) });
  const raw = await call(env, cfg, "POST", "/api/service/present", { body, max: PRESENT_MAX_BYTES, withKey: true });
  if (!raw) return no("unreachable");
  if (raw.status !== 200) return no(statusKind(raw.status));
  let a: unknown; try { a = JSON.parse(raw.text); } catch { return no("untrusted"); }
  if (typeof a !== "object" || a === null || Array.isArray(a) || Object.keys(a).length !== 1 || typeof (a as { present?: unknown }).present !== "boolean") return no("untrusted");
  return { ok: true, value: (a as { present: boolean }).present };
}

/** A failure as an error for an Organizer: 404 for "not found", 503 for everything else, always with the plain words. */
export const failure = (v: Extract<Verdict<unknown>, { ok: false }>): HttpError => new HttpError(v.kind === "missing" ? 404 : v.kind === "not_closed" ? 409 : 503, v.text, `attendance_${v.kind}`);

/** What the Organizer is told about the switch (`GET /api/attendance-service`): off, on, or set up wrongly. Names only, never a value. */
export function statusOf(env: Env): { mode: ServiceConfig["mode"]; message: string } {
  const c = serviceConfig(env);
  if (c.mode === "off") return { mode: "off", message: "The separate attendance service is not switched on. Attendance runs inside this site." };
  if (c.mode === "on") return { mode: "on", message: "The separate attendance service is on. Meetings, Elections and Results read it, and attendance is no longer taken in this site." };
  return { mode: "bad", message: configWords(c) };
}
