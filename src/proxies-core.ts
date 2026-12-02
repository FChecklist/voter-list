// The proxy register, the parts with no database: the rules the Organizer (or a rule pack) gives, and the checks a proxy must pass.
// No law number lives here. Every limit is read from the rules that were passed in; a missing one is asked for, never filled in.
import { HttpError } from "./errors";
import { offsetAt, type Tz } from "./tz";

export const PX = {
  notFound: "Not found.",
  erased: "This list has been closed and its details erased.",
  noRules: "The Organizer has not set the proxy rules for this list yet, so a proxy cannot be lodged. Please ask the Organizer.",
  badScope: "Please choose the meeting or election this proxy is for.",
  scopeGone: "That meeting or election was not found on this list.",
  scopeOver: "That meeting or election is over or called off, so a proxy cannot be lodged for it.",
  badHolder: "Please type the email address of the person who will act for you.",
  ownHolder: "The person who acts for you must be someone else, not you.",
  badDate: "Please give the date the form was signed, as YYYY-MM-DD. It cannot be a day that has not come yet.",
  runOut: "A proxy signed on that date has already run out under the rules, so it cannot be lodged. Please sign a new form.",
  late: "The time for lodging a proxy for this one has passed. Proxies must be lodged before the deadline in the rules.",
  banned: "The rules do not allow a person in that role to act as a proxy.",
  needForm: "Please add the signed proxy form (a PDF, JPG or PNG, 400 KB at most). The rules ask for it.",
  notOnList: "You are not on the approved list for this one, so you cannot appoint a proxy. Please enroll first, or wait for the list team to approve.",
  cannotVote: "The list team has marked you as not allowed to vote, so there is nothing to hand to a proxy. Please ask the Organizer.",
  capFull: "This person cannot take a proxy for this one. Please choose someone else.", // neutral on purpose: it does not say why, so it does not tell a member that another person already holds a full set
  capFullOrganizer: "This holder already acts for the most people the rules allow, so this one cannot be approved.",
  needRoleChoice: "Please say whether the person who will act for you is in one of the roles the rules bar. Choose one of the roles, or \"none of these\".",
  needRoleCheck: "Please answer whether the holder is in one of the roles the rules bar. Approve only if the holder is not in any of them.",
  endsBeforeEvent: "A proxy signed on that date would run out before the meeting or voting. Please sign a new form closer to the date.",
  alreadyHave: "You already have a proxy for this one. Please revoke it first if you want to appoint someone else.",
  decided: "This proxy has already been decided or revoked.",
  ownDecision: "A reviewer cannot approve or send back a proxy that they appointed themselves. Please ask the Organizer.",
  needReason: "Please write a short reason, so the person knows what to fix.",
  docSpace: "This list has used all of its document space. Please ask the Organizer.",
  notYours: "Not found.",
  badId: "Please give the email address of one person.",
  lodgedThanks: "Lodged. The Organizer will check it.",
} as const;

export interface ProxyRules {
  maxPerHolder: number; expiryDays: number; lodgeHours: number; bannedRoles: string[]; formRequired: boolean; formName: string;
  countInQuorum: boolean; separateBallots: boolean; clause: string; sourceUrl: string; confidence: "" | "high" | "medium" | "low";
}

/** Rule-pack names (proxy_*) and the plain names are both accepted, so a pack's parameters can be passed in as they are. */
const ALIASES: Record<string, string[]> = {
  maxPerHolder: ["maxPerHolder", "proxy_max_per_holder", "proxy.maxPerHolder"],
  expiryDays: ["expiryDays", "proxy_expiry_days"],
  lodgeHours: ["lodgeHours", "proxy_lodge_hours"],
  bannedRoles: ["bannedRoles", "proxy_banned_roles"],
  formRequired: ["formRequired", "proxy_form_required"],
  formName: ["formName", "proxy_form_name"],
  countInQuorum: ["countInQuorum", "proxy_count_in_quorum"],
  separateBallots: ["separateBallots", "proxy_separate_ballots"],
  clause: ["clause"], sourceUrl: ["sourceUrl", "source_url", "proxy_source_url"], confidence: ["confidence", "proxy_confidence"],
};
const pick = (o: Record<string, unknown>, key: string): unknown => { for (const k of ALIASES[key]!) if (k in o) return o[k]; return undefined; };
const REQUIRED_WORDS: Record<string, string> = {
  maxPerHolder: "the most proxies one person may hold", expiryDays: "the days after signing when a proxy runs out", lodgeHours: "the hours before the event by which a proxy must be lodged",
  bannedRoles: "the roles that may not hold a proxy (an empty list if none)", formRequired: "whether a signed form is needed", countInQuorum: "whether a proxy counts towards the quorum", separateBallots: "whether proxy votes are kept on separate ballots",
};

const whole = (v: unknown, lo: number, hi: number): number | null => (typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi ? v : typeof v === "string" && /^\d+$/.test(v.trim()) && Number(v) >= lo && Number(v) <= hi ? Number(v) : null);
const yesNo = (v: unknown): boolean | null => (v === true || v === 1 || v === "1" || v === "yes" ? true : v === false || v === 0 || v === "0" || v === "no" ? false : null);
/** A role word as it is compared: lower case, single spaces, letters, digits and hyphens only. */
export const roleWord = (s: unknown): string => String(s ?? "").toLowerCase().replace(/[^a-z0-9\- ]+/g, " ").replace(/\s+/g, " ").trim();

/** Turn what was passed in (the Organizer's form or a rule pack's proxy_* values) into rules. A value that is missing or out of range is named, and nothing is assumed. */
export function parseRules(raw: unknown): ProxyRules {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const missing: string[] = [];
  const need = <T,>(key: string, v: T | null): T => { if (v === null) missing.push(REQUIRED_WORDS[key]!); return v as T; };
  const maxPerHolder = need("maxPerHolder", whole(pick(o, "maxPerHolder"), 1, 50));
  const expiryDays = need("expiryDays", whole(pick(o, "expiryDays"), 1, 3660));
  const lodgeHours = need("lodgeHours", whole(pick(o, "lodgeHours"), 0, 8760));
  const br = pick(o, "bannedRoles");
  const bannedRoles = need("bannedRoles", Array.isArray(br) && br.length <= 30 && br.every((x) => typeof x === "string" && roleWord(x).length >= 2 && roleWord(x).length <= 40 && roleWord(x) !== NO_BARRED_ROLE) ? [...new Set((br as string[]).map(roleWord))].sort() : null);
  const formRequired = need("formRequired", yesNo(pick(o, "formRequired")));
  const countInQuorum = need("countInQuorum", yesNo(pick(o, "countInQuorum")));
  const separateBallots = need("separateBallots", yesNo(pick(o, "separateBallots")));
  if (missing.length) throw new HttpError(400, `Please give ${missing.join("; ")}. Nothing is filled in for you.`, "rules_missing");
  const text = (key: string, max: number) => String(pick(o, key) ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
  const clause = text("clause", 200), sourceUrl = text("sourceUrl", 300), formName = text("formName", 80);
  const confidence = String(pick(o, "confidence") ?? "").trim().toLowerCase();
  if (!["", "high", "medium", "low"].includes(confidence)) throw new HttpError(400, "Confidence must be high, medium or low.", "rules_confidence");
  if (!clause && !sourceUrl) throw new HttpError(400, "Please say where these rules come from: the bylaw clause, or the source of the rule pack.", "rules_source");
  if (sourceUrl && !/^https?:\/\/\S+$/i.test(sourceUrl)) throw new HttpError(400, "The source must be a web address starting with http:// or https://.", "rules_source");
  if (sourceUrl && !confidence) throw new HttpError(400, "A rule pack value needs its confidence (high, medium or low) with its source.", "rules_confidence");
  return { maxPerHolder: maxPerHolder!, expiryDays: expiryDays!, lodgeHours: lodgeHours!, bannedRoles: bannedRoles!, formRequired: formRequired!, formName, countInQuorum: countInQuorum!, separateBallots: separateBallots!, clause, sourceUrl, confidence: confidence as ProxyRules["confidence"] };
}

// ------------------------------------------------------------------------------------------------------------------ dates (the list's own day)
export const isDate = (s: string): boolean => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s); if (!m) return false; const d = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!)); return d.getUTCFullYear() === +m[1]! && d.getUTCMonth() === +m[2]! - 1 && d.getUTCDate() === +m[3]!; };
export const addDays = (date: string, n: number): string => new Date(Date.parse(date + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
export const dayOf = (ms: number, tz: Tz): string => new Date(ms + offsetAt(tz, ms) * 60_000).toISOString().slice(0, 10);

/** A role word with a plural folded away ("managers" = "manager"), so a plural does not get round a barred role. */
const singular = (w: string): string => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
const folded = (s: string): string => roleWord(s).split(" ").map(singular).join(" ");
/** True when the free words the principal typed match a barred role: the whole text, or any whole word of it (a plural counts). This is information for the Organizer; the explicit choice is the real control. */
export function isBannedRole(declared: string, banned: string[]): boolean {
  const d = folded(declared); if (!d) return false;
  const words = d.split(" ");
  return banned.map(folded).some((b) => d === b || words.includes(b) || (b.includes(" ") && ` ${d} `.includes(` ${b} `)));
}

/** What the person lodging chose when the rules bar any role: "none" (none of these) or one of the barred roles. Anything else, or nothing, is not an answer. */
export const NO_BARRED_ROLE = "none";
export function checkRoleChoice(banned: string[], choice: unknown): Problem | null {
  if (!banned.length) return null;
  const c = typeof choice === "string" ? roleWord(choice) : "";
  if (c === NO_BARRED_ROLE) return null;
  if (c && banned.includes(c)) return { status: 409, code: "banned_role", message: PX.banned };
  return { status: 400, code: "need_role_choice", message: PX.needRoleChoice };
}

export interface LodgeFacts { nowMs: number; tzOffsetMin: Tz; appointedOn: string; eventAt: number; holderRole: string; hasDoc: boolean }
export interface Problem { status: number; code: string; message: string }
/** The checks that need no database: the date, whether it has run out, the deadline, the barred role, the form. The first problem found is returned. */
export function checkLodge(rules: ProxyRules, f: LodgeFacts): Problem | null {
  const today = dayOf(f.nowMs, f.tzOffsetMin);
  if (!isDate(f.appointedOn) || f.appointedOn > today) return { status: 400, code: "bad_date", message: PX.badDate };
  if (addDays(f.appointedOn, rules.expiryDays) < today) return { status: 409, code: "run_out", message: PX.runOut };
  if (addDays(f.appointedOn, rules.expiryDays) < dayOf(f.eventAt, f.tzOffsetMin)) return { status: 409, code: "ends_before_event", message: PX.endsBeforeEvent };
  if (f.nowMs > f.eventAt - rules.lodgeHours * 3_600_000) return { status: 409, code: "late", message: PX.late };
  if (isBannedRole(f.holderRole, rules.bannedRoles)) return { status: 409, code: "banned_role", message: PX.banned };
  if (rules.formRequired && !f.hasDoc) return { status: 400, code: "need_form", message: PX.needForm };
  return null;
}

export type StoredState = "sent" | "approved" | "sent_back" | "revoked";
export type ShownState = StoredState | "expired";
/** What a person is shown: a proxy that is waiting or approved but past its last day reads "expired". */
export function shownState(state: StoredState, expiresOn: string, today: string): ShownState { return (state === "sent" || state === "approved") && expiresOn < today ? "expired" : state; }

export interface AsOfProxy { principal_email: string; holder_email: string; appointed_on: string; expires_on: string; approved_on: string | null; revoked_on: string | null }
/** Is the proxy in force on `asOf` (a date)? Approved on or before that day, not revoked on or before it, and between its date and its last day. */
export function inForceOn(p: AsOfProxy, asOf: string): boolean {
  return p.approved_on !== null && p.approved_on <= asOf && (p.revoked_on === null || p.revoked_on > asOf) && p.appointed_on <= asOf && asOf <= p.expires_on;
}
