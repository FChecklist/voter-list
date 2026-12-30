// The proxy register (VL-3): one person (the principal) appoints another (the holder) to act for them at ONE meeting or election.
// The limits come only from the rules the Organizer entered (or a rule pack's proxy_* values passed in): no number is built in, and until they exist nothing can be lodged.
// The flow is the one the records use: the principal lodges (with the signed form) -> the Organizer approves, or sends it back with a reason. A revocation is a new row, never an edit.
// A proxy, its history and its form are personal data: the form is kept like every other document of the list (same limits, same erasure), and only the Organizer and the
// person who appointed it can open it. Each opening by the Organizer is one signed audit line. The signed log carries ids and counts only, never an email address or a name.
import { tzOf } from "./tz";
import { rateLimit } from "./auth";
import { commit, pubUnit, pseudonym, staffActor } from "./audit";
import { uid, type Env } from "./db";
import { HttpError } from "./errors";
import { checkDoc, voterActor, type VoterCtx } from "./records";
import { need, onList, type SocietyRow, type StaffCtx, type VoterRow } from "./store";
import { cleanEmail, unitKey } from "./text";
import { mask4 } from "./published";
import { cancelByFirstOwner, coOwnerEntries, currentChecks, TYPE_LABEL } from "./member-types";
import { addDays, checkLodge, checkRoleChoice, dayOf, inForceOn, NO_BARRED_ROLE, parseRules, PX, shownState, type ProxyRules, type StoredState } from "./proxies-core";
import { proxyTablesExist, usedDocBytes } from "./proxy-tables";

export { PX };

/** Abuse protection, not a rule of any law: attempts of every kind per person per day, and lodgings that got as far as the insert per person per day. */
const TRIES_PER_DAY = 200, LODGES_PER_DAY = 20;
const SCOPES = ["meeting", "election"] as const;
type Scope = (typeof SCOPES)[number];
const STATE_TEXT = { sent: "With the Organizer", approved: "Approved", sent_back: "Sent back", revoked: "Revoked", expired: "Run out" } as const;

interface RulesRow {
  max_per_holder: number; expiry_days: number; lodge_hours: number; banned_roles: string; form_required: number; form_name: string; count_in_quorum: number; votes_apart: number;
  clause: string; source_url: string; confidence: string; set_at: number;
}
export interface ProxyRow {
  id: string; society_id: string; scope_kind: Scope; scope_id: string; principal_email: string; principal_unit: string; holder_email: string; holder_role: string; role_answer: "none" | "not_asked";
  appointed_on: string; expires_on: string; lodged_at: number; event_at: number; state: StoredState;
}
const rulesOf = (r: RulesRow): ProxyRules => ({
  maxPerHolder: r.max_per_holder, expiryDays: r.expiry_days, lodgeHours: r.lodge_hours, bannedRoles: JSON.parse(r.banned_roles) as string[], formRequired: !!r.form_required, formName: r.form_name,
  countInQuorum: !!r.count_in_quorum, separateBallots: !!r.votes_apart, clause: r.clause, sourceUrl: r.source_url, confidence: r.confidence as ProxyRules["confidence"],
});
export async function getRules(env: Env, societyId: string): Promise<(ProxyRules & { setAt: number }) | null> {
  const r = await env.DB.prepare("SELECT * FROM proxy_rules WHERE society_id = ?").bind(societyId).first<RulesRow>();
  return r ? { ...rulesOf(r), setAt: r.set_at } : null;
}
const notErased = (s: SocietyRow) => { if (s.erased_at) throw new HttpError(410, PX.erased, "erased"); };
const notFound = () => new HttpError(404, PX.notFound, "not_found");

// ------------------------------------------------------------------------------------------------------------------ the rules
export async function showRules(ctx: StaffCtx) {
  need(ctx, "proxies"); notErased(ctx.society);
  const r = await getRules(ctx.env, ctx.society.id);
  return { set: !!r, rules: r };
}
/** The Organizer enters the limits, or passes in a rule pack's proxy_* values. Nothing is assumed: a missing value is asked for by name. */
export async function setRules(ctx: StaffCtx, raw: unknown) {
  need(ctx, "proxies"); notErased(ctx.society);
  const r = parseRules(raw);
  const seq = await commit(ctx.env, ctx.society.id, [
    ctx.env.DB.prepare("INSERT INTO proxy_rules (society_id, max_per_holder, expiry_days, lodge_hours, banned_roles, form_required, form_name, count_in_quorum, votes_apart, clause, source_url, confidence, set_by, set_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (society_id) DO UPDATE SET max_per_holder = excluded.max_per_holder, expiry_days = excluded.expiry_days, lodge_hours = excluded.lodge_hours, banned_roles = excluded.banned_roles, form_required = excluded.form_required, form_name = excluded.form_name, count_in_quorum = excluded.count_in_quorum, votes_apart = excluded.votes_apart, clause = excluded.clause, source_url = excluded.source_url, confidence = excluded.confidence, set_by = excluded.set_by, set_at = excluded.set_at")
      .bind(ctx.society.id, r.maxPerHolder, r.expiryDays, r.lodgeHours, JSON.stringify(r.bannedRoles), r.formRequired ? 1 : 0, r.formName, r.countInQuorum ? 1 : 0, r.separateBallots ? 1 : 0, r.clause, r.sourceUrl, r.confidence, await pseudonym(ctx.env, ctx.email), ctx.now),
  ], "proxy.rules_set", await staffActor(ctx.env, ctx.email, ctx.role), { maxPerHolder: r.maxPerHolder, expiryDays: r.expiryDays, lodgeHours: r.lodgeHours, banned: r.bannedRoles.length, formRequired: r.formRequired ? 1 : 0, fromPack: r.sourceUrl ? 1 : 0 }, ctx.now);
  return { set: true, rules: await getRules(ctx.env, ctx.society.id), audit: seq };
}

// ------------------------------------------------------------------------------------------------------------------ the meeting or election a proxy is for
interface ScopeFacts { kind: Scope; id: string; title: string; eventAt: number; over: boolean }
export async function scopeFacts(env: Env, societyId: string, kind: string, id: string, now?: number): Promise<ScopeFacts | null> {
  if (kind === "meeting") {
    const m = await env.DB.prepare("SELECT id, title, starts_at, status FROM mtg_meetings WHERE society_id = ? AND id = ?").bind(societyId, id).first<{ id: string; title: string; starts_at: number; status: string }>();
    return m ? { kind: "meeting", id: m.id, title: m.title, eventAt: m.starts_at, over: m.status === "closed" || m.status === "cancelled" } : null;
  }
  if (kind === "election") {
    const e = await env.DB.prepare("SELECT id, title, voting_open_at, voting_close_at, CASE WHEN cancelled_at IS NOT NULL THEN 'cancelled' ELSE status END AS status FROM el_elections WHERE society_id = ? AND id = ?").bind(societyId, id).first<{ id: string; title: string; voting_open_at: number; voting_close_at: number; status: string }>();
    return e ? { kind: "election", id: e.id, title: e.title, eventAt: e.voting_open_at, over: ["closed", "counted", "declared", "cancelled"].includes(e.status) || (now !== undefined && e.status === "voting" && now >= e.voting_close_at) } : null;
  }
  return null;
}
const titleOf = async (env: Env, s: SocietyRow, p: { scope_kind: string; scope_id: string }) => (await scopeFacts(env, s.id, p.scope_kind, p.scope_id))?.title ?? "";

// ------------------------------------------------------------------------------------------------------------------ views
interface Extra { docs: number; docName: string | null; docSize: number | null; approvedTs: number | null; revokedTs: number | null; reason: string }
const EXTRA_SQL = `, (SELECT COUNT(*) FROM proxy_docs d WHERE d.proxy_id = n.id) AS docs, (SELECT filename FROM proxy_docs d WHERE d.proxy_id = n.id) AS docName, (SELECT size FROM proxy_docs d WHERE d.proxy_id = n.id) AS docSize,
  (SELECT MIN(ts) FROM proxy_events e WHERE e.proxy_id = n.id AND e.kind = 'approved') AS approvedTs, (SELECT MIN(ts) FROM proxy_events e WHERE e.proxy_id = n.id AND e.kind = 'revoked') AS revokedTs,
  IFNULL((SELECT reason FROM proxy_events e WHERE e.proxy_id = n.id ORDER BY e.id DESC LIMIT 1), '') AS reason`;
type Full = ProxyRow & Extra;
const view = (s: SocietyRow, p: Full, now: number, who: "principal" | "organizer" | "holder") => {
  const shown = shownState(p.state, p.expires_on, dayOf(now, tzOf(s)));
  return {
    id: p.id, scopeKind: p.scope_kind, scopeId: p.scope_id, state: shown, stateText: STATE_TEXT[shown], appointedOn: p.appointed_on, expiresOn: p.expires_on, lodgedAt: p.lodged_at,
    holderRole: p.holder_role, hasForm: p.docs > 0, formName: who === "holder" ? null : p.docName, formSize: who === "holder" ? null : p.docSize, reason: p.state === "sent_back" || p.state === "revoked" ? p.reason : "",
    ...(who === "holder" ? { principalUnit: p.principal_unit, principalEmail: mask4(p.principal_email) } : { holderEmail: p.holder_email }),
    ...(who === "organizer" ? { principalEmail: p.principal_email, principalUnit: p.principal_unit, approvedAt: p.approvedTs, revokedAt: p.revokedTs, roleChoice: p.role_answer, roleDeclared: p.role_answer === "none" ? "None of the barred roles" : "Not asked (the rules barred no role then)" } : {}),
    canRevoke: who !== "holder" && (p.state === "sent" || p.state === "approved"),
  };
};
const load = async (env: Env, where: string, ...binds: unknown[]) => (await env.DB.prepare(`SELECT n.*${EXTRA_SQL} FROM proxy_now n WHERE ${where} ORDER BY n.lodged_at DESC, n.id`).bind(...binds).all<Full>()).results;

// ------------------------------------------------------------------------------------------------------------------ the voter's side
/** What the voter page needs: the rules in plain terms, the meetings and elections a proxy may still be lodged for, and the proxies this person made or holds. */
export async function mine(c: VoterCtx) {
  notErased(c.society);
  const rules = await getRules(c.env, c.society.id);
  const made = await load(c.env, "n.society_id = ? AND n.principal_email = ?", c.society.id, c.email);
  const held = await load(c.env, "n.society_id = ? AND n.holder_email = ? AND n.state = 'approved'", c.society.id, c.email);
  const today = dayOf(c.now, tzOf(c.society));
  const events: Array<{ kind: Scope; id: string; title: string; startsAt: number; lodgeBy: number }> = [];
  if (rules) {
    const m = (await c.env.DB.prepare("SELECT id, title, starts_at FROM mtg_meetings WHERE society_id = ? AND status = 'noticed' ORDER BY starts_at").bind(c.society.id).all<{ id: string; title: string; starts_at: number }>()).results;
    const e = (await c.env.DB.prepare("SELECT id, title, voting_open_at FROM el_elections WHERE society_id = ? AND cancelled_at IS NULL AND status IN ('notice','candidates_final') ORDER BY voting_open_at").bind(c.society.id).all<{ id: string; title: string; voting_open_at: number }>()).results;
    for (const x of m) events.push({ kind: "meeting", id: x.id, title: x.title, startsAt: x.starts_at, lodgeBy: x.starts_at - rules.lodgeHours * 3_600_000 });
    for (const x of e) events.push({ kind: "election", id: x.id, title: x.title, startsAt: x.voting_open_at, lodgeBy: x.voting_open_at - rules.lodgeHours * 3_600_000 });
  }
  const titles = new Map<string, string>();
  for (const p of [...made, ...held]) if (!titles.has(p.scope_id)) titles.set(p.scope_id, await titleOf(c.env, c.society, p));
  // for a first owner: what the co-owners of the same home appointed, so it can be canceled
  const co = await coOwnerProxies(c);
  return {
    coOwnerProxies: co, coOwnerEntries: await coOwnerEntries(c.env, c.society.id, c.email),
    open: !!rules, today,
    rules: rules ? { maxPerHolder: rules.maxPerHolder, expiryDays: rules.expiryDays, lodgeHours: rules.lodgeHours, formRequired: rules.formRequired, formName: rules.formName, bannedRoles: rules.bannedRoles } : null,
    events: events.filter((x) => x.lodgeBy > c.now),
    made: made.map((p) => ({ ...view(c.society, p, c.now, "principal"), title: titles.get(p.scope_id) ?? "" })),
    held: held.map((p) => ({ ...view(c.society, p, c.now, "holder"), title: titles.get(p.scope_id) ?? "" })),
  };
}

export interface LodgeInput { scopeKind: string; scopeId: string; holderEmail: string; holderRole: string; holderRoleChoice: string; appointedOn: string; filename: string; mime: string; base64: string }
/** The principal (signed in on the common link) lodges a proxy. Every limit is checked here against the rules, and again by the database inside the same insert. */
export async function lodge(c: VoterCtx, i: LodgeInput) {
  notErased(c.society);
  const rules = await getRules(c.env, c.society.id);
  if (!rules) throw new HttpError(409, PX.noRules, "no_rules");
  // abuse protection in two parts: every attempt counts against a large daily limit; only an attempt that passes every check and reaches the insert counts against the small lodge limit below,
  // so a few refusals (a wrong date, a missing form) can never lock a person out of lodging
  await rateLimit(c.env, `proxy-try:${c.society.id}:${c.email}`, TRIES_PER_DAY, 86_400_000, c.now);
  if (!(SCOPES as readonly string[]).includes(i.scopeKind) || !i.scopeId) throw new HttpError(400, PX.badScope, "bad_scope");
  const scope = await scopeFacts(c.env, c.society.id, i.scopeKind, i.scopeId, c.now);
  if (!scope) throw new HttpError(404, PX.scopeGone, "scope_gone");
  if (scope.over) throw new HttpError(409, PX.scopeOver, "scope_over");
  // the principal must be on the approved list, and allowed to vote (a record that is still waiting has nothing to hand over)
  const mineRows = (await c.env.DB.prepare("SELECT * FROM voters WHERE society_id = ? AND email = ? AND status <> 'removed' ORDER BY unit_key, id").bind(c.society.id, c.email).all<VoterRow>()).results.filter((v) => onList(v));
  if (!mineRows.length) throw new HttpError(409, PX.notOnList, "not_on_list");
  const voting = mineRows.find((v) => v.can_vote === 1);
  if (!voting) throw new HttpError(409, PX.cannotVote, "cannot_vote");
  const holder = cleanEmail(i.holderEmail);
  if (!holder.ok) throw new HttpError(400, PX.badHolder, "bad_holder");
  if (holder.value === c.email) throw new HttpError(400, PX.ownHolder, "own_holder");
  const hasDoc = !!i.base64;
  const f = hasDoc ? await checkDoc({ docType: "Proxy Nomination Form", filename: i.filename, mime: i.mime, base64: i.base64 }) : null;
  const holderRole = String(i.holderRole ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40); // free words: information for the Organizer only
  const noRole = checkRoleChoice(rules.bannedRoles, i.holderRoleChoice); // the explicit choice is the control: a barred role, nothing, or an unknown value is refused
  if (noRole) throw new HttpError(noRole.status, noRole.message, noRole.code);
  const bad = checkLodge(rules, { nowMs: c.now, tzOffsetMin: tzOf(c.society), appointedOn: String(i.appointedOn ?? ""), eventAt: scope.eventAt, holderRole, hasDoc });
  if (bad) throw new HttpError(bad.status, bad.message, bad.code);
  const appointedOn = String(i.appointedOn);
  // friendly answers first; the database triggers say the same again inside the insert, so two requests at once cannot get past the limits
  const live = "n.society_id = ? AND n.scope_kind = ? AND n.scope_id = ? AND n.state IN ('sent','approved') AND n.expires_on >= ?";
  const mineLive = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM proxy_now n WHERE ${live} AND n.principal_email = ?`).bind(c.society.id, scope.kind, scope.id, appointedOn, c.email).first<{ n: number }>();
  if ((mineLive?.n ?? 0) > 0) throw new HttpError(409, PX.alreadyHave, "already_have");
  const held = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM proxy_now n WHERE ${live} AND n.holder_email = ?`).bind(c.society.id, scope.kind, scope.id, appointedOn, holder.value).first<{ n: number }>();
  if ((held?.n ?? 0) >= rules.maxPerHolder) throw new HttpError(409, PX.capFull, "holder_unavailable"); // neutral wording and code: see PX.capFull
  if (f && (await usedDocBytes(c.env, c.society.id)) + f.bytes.length > 100 * 1024 * 1024) throw new HttpError(409, PX.docSpace, "docs_full");
  await rateLimit(c.env, `proxy-lodge:${c.society.id}:${c.email}`, LODGES_PER_DAY, 86_400_000, c.now);
  const id = uid("px");
  const stmts = [c.env.DB.prepare("INSERT INTO proxies (id, society_id, scope_kind, scope_id, principal_email, principal_unit, holder_email, holder_role, role_answer, appointed_on, expires_on, lodged_at, event_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id, c.society.id, scope.kind, scope.id, c.email, voting.unit, holder.value, holderRole, rules.bannedRoles.length ? NO_BARRED_ROLE : "not_asked", appointedOn, addDays(appointedOn, rules.expiryDays), c.now, scope.eventAt)];
  if (f) stmts.push(c.env.DB.prepare("INSERT INTO proxy_docs (proxy_id, society_id, filename, mime, size, sha256, data_b64, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(id, c.society.id, f.name, i.mime, f.bytes.length, f.sha, i.base64, c.now));
  await commit(c.env, c.society.id, stmts, "proxy.lodged", await voterActor(c.env, c.email), { proxy: id, scope: scope.kind, scopeId: scope.id, unit: pubUnit(voting.unit), form: f ? 1 : 0 }, c.now);
  return (await mine(c)).made.find((p) => p.id === id)!;
}

async function ownProxy(c: VoterCtx, id: string): Promise<Full> {
  notErased(c.society);
  const p = (await load(c.env, "n.society_id = ? AND n.id = ? AND n.principal_email = ?", c.society.id, id, c.email))[0];
  if (!p) throw notFound(); // someone else's proxy looks the same as one that does not exist
  return p;
}
/** The principal takes back a proxy that is waiting or approved. It is a new row; the old row stays. */
export async function revokeMine(c: VoterCtx, id: string, reason: string) {
  const p = await ownProxy(c, id);
  if (p.state !== "sent" && p.state !== "approved") throw new HttpError(409, PX.decided, "decided");
  await commit(c.env, c.society.id, [c.env.DB.prepare("INSERT INTO proxy_events (society_id, proxy_id, ts, kind, actor_email, actor_role, reason) VALUES (?, ?, ?, 'revoked', ?, 'principal', ?)").bind(c.society.id, id, c.now, c.email, reason.slice(0, 400))],
    "proxy.revoked", await voterActor(c.env, c.email), { proxy: id, by: "principal" }, c.now);
  return (await mine(c)).made.find((x) => x.id === id)!;
}
/** The live proxies that co-owners appointed for a home where this person is checked as the first owner. */
async function coOwnerProxies(c: VoterCtx) {
  const checks = [...(await currentChecks(c.env, c.society.id)).values()];
  const homes = new Set(checks.filter((x) => x.type === 1 && x.email === c.email.toLowerCase()).map((x) => x.unit_key));
  const out: Array<{ id: string; unit: string; holderEmail: string; expiresOn: string }> = [];
  for (const co of checks.filter((x) => x.type === 2 && homes.has(x.unit_key))) {
    for (const p of await load(c.env, "n.society_id = ? AND lower(n.principal_email) = ? AND n.state IN ('sent','approved')", c.society.id, co.email)) {
      if (unitKey(p.principal_unit) === co.unit_key && !out.some((x) => x.id === p.id)) out.push({ id: p.id, unit: co.unit, holderEmail: mask4(p.holder_email), expiresOn: p.expires_on });
    }
  }
  return out;
}
/** A first owner cancels a proxy given by a co-owner of the same home. */
export async function cancelCoOwner(c: VoterCtx, id: string) {
  notErased(c.society);
  if (!(await coOwnerProxies(c)).some((p) => p.id === id)) throw notFound();
  await commit(c.env, c.society.id, [c.env.DB.prepare("INSERT INTO proxy_events (society_id, proxy_id, ts, kind, actor_email, actor_role, reason) VALUES (?, ?, ?, 'revoked', ?, 'principal', ?)").bind(c.society.id, id, c.now, c.email, "Canceled by the first-named owner of the home.")],
    "proxy.revoked", await voterActor(c.env, c.email), { proxy: id, by: "first_owner" }, c.now);
  return mine(c);
}
export async function cancelCoOwnerEntry(c: VoterCtx, voterId: string) {
  await cancelByFirstOwner(c.env, c.now, c.society, c.email, voterId);
  return mine(c);
}
/** Only the person who appointed the proxy can read the form (the holder and everyone else get "not found"). */
export async function myForm(c: VoterCtx, id: string) {
  await ownProxy(c, id);
  return formOf(c.env, id);
}
async function formOf(env: Env, id: string) {
  const d = await env.DB.prepare("SELECT filename, mime, data_b64 FROM proxy_docs WHERE proxy_id = ?").bind(id).first<{ filename: string; mime: string; data_b64: string }>();
  if (!d) throw notFound();
  return { body: Uint8Array.from(atob(d.data_b64), (ch) => ch.charCodeAt(0)), type: d.mime, filename: d.filename };
}

// ------------------------------------------------------------------------------------------------------------------ the Organizer's side
async function staffProxy(ctx: StaffCtx, id: string): Promise<Full> {
  need(ctx, "proxies"); notErased(ctx.society);
  const p = (await load(ctx.env, "n.society_id = ? AND n.id = ?", ctx.society.id, id))[0];
  if (!p) throw notFound();
  return p;
}
/** The email addresses on the latest final list (lower case), or null when the list has not been frozen. The snapshot shows a proxy only on a holder who is on it. */
async function finalListEmails(env: Env, societyId: string): Promise<Set<string> | null> {
  const p = await env.DB.prepare("SELECT id FROM publications WHERE society_id = ? AND kind = 'frozen' ORDER BY seq DESC LIMIT 1").bind(societyId).first<{ id: string }>();
  if (!p) return null;
  const rows = (await env.DB.prepare("SELECT email FROM publication_rows WHERE publication_id = ?").bind(p.id).all<{ email: string }>()).results;
  return new Set(rows.map((r) => r.email.toLowerCase()));
}
export async function list(ctx: StaffCtx, o: { state?: string | null; scopeId?: string | null }) {
  need(ctx, "proxies"); notErased(ctx.society);
  const rules = await getRules(ctx.env, ctx.society.id);
  const rows = await load(ctx.env, "n.society_id = ?", ctx.society.id);
  const today = dayOf(ctx.now, tzOf(ctx.society));
  const titles = new Map<string, string>();
  const finalList = await finalListEmails(ctx.env, ctx.society.id); // null: no final list yet, so nobody can be said to be off it
  const checked = [...(await currentChecks(ctx.env, ctx.society.id)).values()];
  const out = [];
  for (const p of rows) {
    if (o.scopeId && p.scope_id !== o.scopeId) continue;
    const v = { ...view(ctx.society, p, ctx.now, "organizer"), holderOnFinalList: finalList === null ? null : finalList.has(p.holder_email.toLowerCase()), appointedByType: TYPE_LABEL[checked.find((x) => x.email === p.principal_email.toLowerCase() && x.type <= 2)?.type ?? 0] ?? "" };
    if (o.state && o.state !== "all" && v.state !== o.state) continue;
    if (!titles.has(p.scope_id)) titles.set(p.scope_id, await titleOf(ctx.env, ctx.society, p));
    out.push({ ...v, title: titles.get(p.scope_id) ?? "" });
  }
  const count = (s: string) => rows.filter((p) => shownState(p.state, p.expires_on, today) === s).length;
  return { today, rulesSet: !!rules, bannedRoles: rules ? rules.bannedRoles : [], proxies: out, counts: { sent: count("sent"), approved: count("approved"), sent_back: count("sent_back"), revoked: count("revoked"), expired: count("expired") } };
}

/** Approve, or send back with a reason: the same two answers the records have. The rules are read again now, so a rule changed since the lodging is still kept. */
export async function decide(ctx: StaffCtx, id: string, input: { decision: unknown; reason: unknown; roleCheck?: unknown }) {
  const p = await staffProxy(ctx, id);
  const decision = input.decision;
  if (decision !== "approve" && decision !== "send_back") throw new HttpError(400, "Choose Approve or Not approved.", "bad_decision");
  if (p.principal_email === ctx.email || p.holder_email === ctx.email) throw new HttpError(403, PX.ownDecision, "own_record");
  const reason = String(input.reason ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 400);
  if (decision === "send_back" && reason.length < 3) throw new HttpError(400, PX.needReason, "need_reason");
  if (p.state !== "sent") throw new HttpError(409, PX.decided, "decided");
  let roleCheck: "" | "not_barred" | "not_needed" = "";
  if (decision === "approve") {
    const rules = await getRules(ctx.env, ctx.society.id);
    if (!rules) throw new HttpError(409, PX.noRules, "no_rules");
    const today = dayOf(ctx.now, tzOf(ctx.society));
    if (p.expires_on < today) throw new HttpError(409, PX.runOut, "run_out");
    // the Organizer's own answer: when the rules bar any role, approving needs "the holder is not in a barred role" said in so many words (the form sends roleCheck = "not_barred"); nothing is assumed
    if (rules.bannedRoles.length) { if (input.roleCheck !== "not_barred") throw new HttpError(400, PX.needRoleCheck, "need_role_check"); roleCheck = "not_barred"; } else roleCheck = "not_needed";
    const bad = checkLodge(rules, { nowMs: p.lodged_at, tzOffsetMin: tzOf(ctx.society), appointedOn: p.appointed_on, eventAt: p.event_at, holderRole: p.holder_role, hasDoc: p.docs > 0 });
    if (bad) throw new HttpError(bad.status, bad.message, bad.code);
    const n = await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM proxy_now n WHERE n.society_id = ? AND n.scope_kind = ? AND n.scope_id = ? AND n.holder_email = ? AND n.state = 'approved' AND n.expires_on >= ? AND n.id <> ?").bind(ctx.society.id, p.scope_kind, p.scope_id, p.holder_email, today, p.id).first<{ n: number }>();
    if ((n?.n ?? 0) >= rules.maxPerHolder) throw new HttpError(409, PX.capFullOrganizer, "cap_full");
  }
  await commit(ctx.env, ctx.society.id, [ctx.env.DB.prepare("INSERT INTO proxy_events (society_id, proxy_id, ts, kind, actor_email, actor_role, reason, role_check) VALUES (?, ?, ?, ?, ?, 'organizer', ?, ?)").bind(ctx.society.id, id, ctx.now, decision === "approve" ? "approved" : "sent_back", ctx.email, decision === "approve" ? "" : reason, roleCheck)],
    decision === "approve" ? "proxy.approved" : "proxy.sent_back", await staffActor(ctx.env, ctx.email, ctx.role), { proxy: id, scope: p.scope_kind, ...(decision === "approve" ? { roleCheck, roleDeclared: p.role_answer } : {}) }, ctx.now);
  return (await list(ctx, {})).proxies.find((x) => x.id === id)!;
}
/** The Organizer revokes a proxy (for example when the principal asks on paper). A new row, with the reason. */
export async function revokeByOrganizer(ctx: StaffCtx, id: string, reason: unknown) {
  const p = await staffProxy(ctx, id);
  if (p.state !== "sent" && p.state !== "approved") throw new HttpError(409, PX.decided, "decided");
  const why = String(reason ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 400);
  if (why.length < 3) throw new HttpError(400, PX.needReason, "need_reason");
  await commit(ctx.env, ctx.society.id, [ctx.env.DB.prepare("INSERT INTO proxy_events (society_id, proxy_id, ts, kind, actor_email, actor_role, reason) VALUES (?, ?, ?, 'revoked', ?, 'organizer', ?)").bind(ctx.society.id, id, ctx.now, ctx.email, why)],
    "proxy.revoked", await staffActor(ctx.env, ctx.email, ctx.role), { proxy: id, by: "organizer" }, ctx.now);
  return (await list(ctx, {})).proxies.find((x) => x.id === id)!;
}
/** The Organizer opens the form. Each opening is one signed audit line (ids only), as for the documents of a record. */
export async function staffForm(ctx: StaffCtx, id: string) {
  await staffProxy(ctx, id);
  await rateLimit(ctx.env, `doc-open:${ctx.society.id}:${ctx.email}`, 300, 3_600_000, ctx.now);
  const f = await formOf(ctx.env, id);
  await commit(ctx.env, ctx.society.id, [], "proxy.form_opened", await staffActor(ctx.env, ctx.email, ctx.role), { proxy: id }, ctx.now);
  return f;
}

// ------------------------------------------------------------------------------------------------------------------ the snapshot
/**
 * Who holds a proxy for whom on `asOf`, for the version 2 eligibility snapshot: only proxies of the named meeting or election that were approved on or before that date, are not revoked by it and have not run out.
 * The event must be one of this list's own meetings or elections (anything else is refused, 400). The plain snapshot (no proxyEvent) never calls this and never touches the proxy tables.
 * Returns holder email address -> principal email addresses (sorted). The caller keeps only the people who are on the frozen list.
 */
export async function inForce(env: Env, society: SocietyRow, asOf: string, eventId: string): Promise<{ eventId: string; byHolder: Map<string, string[]> }> {
  if (!(await proxyTablesExist(env))) throw new HttpError(409, "Proxies are not set up on this server yet, so proxyEvent cannot be used. Please leave it out.", "proxy_not_ready");
  if (!eventId || (!(await scopeFacts(env, society.id, "meeting", eventId)) && !(await scopeFacts(env, society.id, "election", eventId)))) throw new HttpError(400, "That meeting or election was not found on this list (proxyEvent).", "proxy_event");
  const rows = (await env.DB.prepare(`SELECT n.principal_email, n.holder_email, n.appointed_on, n.expires_on,
      (SELECT MIN(ts) FROM proxy_events e WHERE e.proxy_id = n.id AND e.kind = 'approved') AS approvedTs, (SELECT MIN(ts) FROM proxy_events e WHERE e.proxy_id = n.id AND e.kind = 'revoked') AS revokedTs
    FROM proxy_now n WHERE n.society_id = ? AND n.scope_id = ?`).bind(society.id, eventId).all<{ principal_email: string; holder_email: string; appointed_on: string; expires_on: string; approvedTs: number | null; revokedTs: number | null }>()).results;
  const day = (ts: number | null) => (ts === null ? null : dayOf(ts, tzOf(society)));
  const live = rows.filter((r) => inForceOn({ principal_email: r.principal_email, holder_email: r.holder_email, appointed_on: r.appointed_on, expires_on: r.expires_on, approved_on: day(r.approvedTs), revoked_on: day(r.revokedTs) }, asOf));
  const byHolder = new Map<string, string[]>();
  for (const r of live) byHolder.set(r.holder_email, [...(byHolder.get(r.holder_email) ?? []), r.principal_email].sort());
  return { eventId, byHolder };
}
