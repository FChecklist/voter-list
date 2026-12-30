// TOWNHALL (CHG-TOWNHALL-20261230-MEMBERTYPES, unreleased, 30 Dec 2026). The seven types of member, the proof of each, which types may vote, and the attendance team.
// The owner's rules: one vote per home. The authorized voter marked present first votes, except that a proxy appointed by a court outranks everyone, and the first owner
// outranks a proxy when both are marked present before voting opens. Proxies of owners made through the proxy register (proxies.ts) stay there; this file only reads it.
// Every answer here is "nothing" while migration 0035 is not applied, so the older behaviour stays as it was.
import { commit, pseudonym, pubUnit, staffActor, type Actor } from "./audit";
import { logActivity } from "./activity";
import { dayOf, isDate } from "./proxies-core";
import { proxyTablesExist } from "./proxy-tables";
import { HttpError } from "./errors";
import { need, type SocietyRow, type StaffCtx } from "./store";
import { cleanEmail, unitKey } from "./text";
import { tzOf } from "./tz";
import type { Env } from "./db";

export const TYPE_LABEL: Record<number, string> = {
  1: "Owner (first name on the home registration papers)",
  2: "Co-owner (not the first name on the home registration papers)",
  3: "Current tenant (first name on the rent papers)",
  4: "Current tenant (not the first name on the rent papers)",
  5: "Proxy appointed by the first-named owner",
  6: "Proxy appointed by a co-owner",
  7: "Proxy appointed by a court",
};
/** The connection stored on the record that each type belongs to. */
const CAPACITY_OF: Record<number, string> = { 1: "Owner", 2: "Co-owner", 3: "Tenant", 4: "Tenant", 5: "Proxy", 6: "Proxy", 7: "Proxy" };
const isProxyType = (t: number) => t >= 5;

const seen = new WeakSet<object>();
/** True once migration 0035 has been applied. A yes is remembered; a no is asked again. */
export async function typeTablesExist(env: Env): Promise<boolean> {
  if (seen.has(env.DB)) return true;
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('member_types', 'member_type_cancels', 'member_type_rules', 'member_type_picks', 'att_team')").first<{ n: number }>();
  if ((r?.n ?? 0) === 5) seen.add(env.DB);
  return seen.has(env.DB);
}
const ready = async (env: Env) => { if (!(await typeTablesExist(env))) throw new HttpError(409, "Member types are not set up on this server yet.", "types_not_ready"); };
const notErased = (s: SocietyRow) => { if (s.erased_at) throw new HttpError(410, "This list has been closed and its details erased.", "erased"); };

export interface TypeCheck {
  id: number; voter_id: string; type: number; proof_doc_id: string; proof_ref: string; appointed_by: string; scope_kind: string; scope_id: string; valid_until: string;
  checked_by: string; checked_at: number; cancelled_at: number | null; unit_key: string; unit: string; name: string; email: string; capacity: string | null;
}
/** The check in force for each person of a list (the newest one), only while it still fits the connection on the record. */
export async function currentChecks(env: Env, societyId: string): Promise<Map<string, TypeCheck>> {
  if (!(await typeTablesExist(env))) return new Map();
  const rows = (await env.DB.prepare(`SELECT t.*, c.cancelled_at, v.unit_key, v.unit, v.name, lower(v.email) AS email, v.capacity FROM member_types t
    JOIN voters v ON v.society_id = t.society_id AND v.id = t.voter_id LEFT JOIN member_type_cancels c ON c.check_id = t.id
    WHERE t.society_id = ? AND v.status <> 'removed' ORDER BY t.id`).bind(societyId).all<TypeCheck>()).results;
  const out = new Map<string, TypeCheck>();
  for (const r of rows) out.set(r.voter_id, r);
  for (const [k, r] of out) if (r.capacity !== CAPACITY_OF[r.type]) out.delete(k);
  return out;
}

const limiting = (types: number[] | null) => (types && types.length < Object.keys(TYPE_LABEL).length ? types : null); // all seven ticked limits nothing
/** The limit in force: the types that may vote when some are left out, else null. */
export const typeLimit = async (env: Env, societyId: string) => limiting(await voteTypes(env, societyId));

/** The types that may vote, or null when the Organizer has not chosen (then every authorized voter may, as before). */
export async function voteTypes(env: Env, societyId: string): Promise<number[] | null> {
  if (!(await typeTablesExist(env))) return null;
  const r = await env.DB.prepare("SELECT vote_types FROM member_type_rules WHERE society_id = ?").bind(societyId).first<{ vote_types: string }>();
  return r ? (JSON.parse(r.vote_types) as number[]) : null;
}

// ------------------------------------------------------------------------------------------------------------------ who of one home votes
/** What the vote needs to know about one person of a home: court proxy, proxy, first owner, and whether they may vote at all. */
export interface Standing { court: boolean; proxy: boolean; firstOwner: boolean; mayVote: boolean }
const PLAIN: Standing = { court: false, proxy: false, firstOwner: false, mayVote: true };
/**
 * Looked up by unit key and email address, for one vote (`pid`), as things stand on the day voting opens.
 * Once the Organizer limits who may vote (fewer than all seven types), a person with no checked type does not vote, unless the Organizer named that person for this vote
 * and gave a type that may vote: the Organizer decides proxies and who votes. A record marked "Member" has no type and is not touched.
 * A proxy that was canceled, has run out or is for another meeting or election never votes, also one taken back in the proxy register.
 * Two database reads, because opening a vote and mailing its links have few to spare.
 */
export async function standings(env: Env, societyId: string, pid: string, now: number): Promise<(unitKey: string, email: string) => Standing> {
  if (!(await typeTablesExist(env))) return () => PLAIN;
  const register = (await proxyTablesExist(env))
    ? "(SELECT json_group_array(json_array(n.principal_unit, lower(n.principal_email), lower(n.holder_email), n.state, n.expires_on)) FROM proxy_now n WHERE n.society_id = s.id AND n.scope_id = p.ref_id)"
    : "'[]'";
  const meta = await env.DB.prepare(`SELECT s.tz_offset_min, s.tz_name, p.kind, p.ref_id, (SELECT vote_types FROM member_type_rules r WHERE r.society_id = s.id) AS vote_types,
    (SELECT json_group_array(json_array(k.flat_key, lower(k.email), k.type)) FROM member_type_picks k WHERE k.poll_id = p.id) AS picks, ${register} AS register
    FROM societies s LEFT JOIN pl_polls p ON p.society_id = s.id AND p.id = ? WHERE s.id = ?`)
    .bind(pid, societyId).first<{ tz_offset_min: number; tz_name: string | null; kind: string | null; ref_id: string | null; vote_types: string | null; picks: string; register: string }>();
  const allowed = limiting(meta?.vote_types ? (JSON.parse(meta.vote_types) as number[]) : null);
  const today = dayOf(now, tzOf(meta as unknown as SocietyRow));

  // proxies of the register for this meeting or election that were taken back, not approved or have run out, with no live one beside them
  const byOwner = new Map<string, boolean>(), byHolder = new Map<string, boolean>(); // true = a live one exists
  for (const [unit, p, h, state, until] of JSON.parse(meta?.register ?? "[]") as Array<[string, string, string, string, string]>) {
    const live = (state === "sent" || state === "approved") && until >= today;
    const holder = `${unitKey(unit)}|${h}`, owner = `${holder}|${p}`;
    byHolder.set(holder, live || byHolder.get(holder) === true); byOwner.set(owner, live || byOwner.get(owner) === true);
  }
  const dead = (key: string) => byHolder.get(key) === false;
  const picks = new Map((JSON.parse(meta?.picks ?? "[]") as Array<[string, string, number]>).map(([unit, email, type]) => [`${unit}|${email}`, type]));
  /** A person named by hand with a type: allowed when the type is, unless a proxy of the register was taken back. */
  const named = (key: string, type: number): Standing => ({ court: type === 7, proxy: isProxyType(type), firstOwner: type === 1, mayVote: (!allowed || allowed.includes(type)) && !(isProxyType(type) && type !== 7 && dead(key)) });

  const people = (await env.DB.prepare(`SELECT v.id, v.unit_key, lower(v.email) AS email, v.capacity, t.type, t.appointed_by, t.scope_kind, t.scope_id, t.valid_until, c.cancelled_at FROM voters v
    LEFT JOIN member_types t ON t.id = (SELECT MAX(x.id) FROM member_types x WHERE x.society_id = v.society_id AND x.voter_id = v.id) LEFT JOIN member_type_cancels c ON c.check_id = t.id
    WHERE v.society_id = ? AND v.status <> 'removed'`).bind(societyId).all<{ id: string; unit_key: string; email: string; capacity: string | null; type: number | null; appointed_by: string | null; scope_kind: string | null; scope_id: string | null; valid_until: string | null; cancelled_at: number | null }>()).results;
  const emailOf = new Map(people.map((p) => [p.id, p.email]));
  const out = new Map<string, Standing>();
  for (const p of people) {
    const key = `${p.unit_key}|${p.email}`;
    const type = p.type !== null && p.capacity === CAPACITY_OF[p.type] ? p.type : null; // a check that no longer fits the record is no check
    if (type === null) {
      const proxy = p.capacity === "Proxy", pick = picks.get(key);
      if (pick !== undefined && p.capacity !== "Member") out.set(key, named(key, pick));
      else out.set(key, { ...PLAIN, proxy, mayVote: p.capacity === "Member" || (!allowed && !(proxy && dead(key))) });
      continue;
    }
    let mayVote = !allowed || allowed.includes(type);
    if (isProxyType(type)) {
      const by = p.appointed_by ? emailOf.get(p.appointed_by) : undefined;
      const takenBack = type !== 7 && (by ? byOwner.get(`${key}|${by}`) === false : dead(key));
      if (p.cancelled_at !== null || p.valid_until! < today || p.scope_kind !== meta?.kind || p.scope_id !== meta?.ref_id || takenBack) mayVote = false;
    }
    out.set(key, { court: type === 7, proxy: isProxyType(type), firstOwner: type === 1, mayVote });
  }
  // an address on no record of the home: a proxy the Organizer typed by name
  return (unit, email) => {
    const key = `${unit}|${email.trim().toLowerCase()}`, known = out.get(key);
    if (known) return known;
    const pick = picks.get(key);
    return pick !== undefined ? named(key, pick) : { ...PLAIN, mayVote: !allowed && !dead(key) };
  };
}

export interface PickInput { type?: unknown; appointment?: unknown }
/**
 * Called when the Organizer names a voter or a proxy by hand. While some types may only attend, the person's type has to be one that may vote:
 * the checked type when there is one, else the type the Organizer gives now (with who appointed, for a proxy). Returns what has to be stored, or null.
 */
export async function pickFor(env: Env, societyId: string, unit: string, email: string, typedProxy: boolean, i: PickInput): Promise<{ type: number; appointment: string } | null> {
  const allowed = await typeLimit(env, societyId);
  const v = await env.DB.prepare("SELECT id, capacity FROM voters WHERE society_id = ? AND unit_key = ? AND lower(email) = ? AND status <> 'removed'").bind(societyId, unit, email).first<{ id: string; capacity: string | null }>();
  if (v?.capacity === "Member") return null;
  const check = v ? (await currentChecks(env, societyId)).get(v.id) : undefined;
  const barred = () => new HttpError(409, "This type may attend but not vote, so this person cannot be named to vote.", "type_barred");
  if (check) { // the checked type governs
    if (isProxyType(check.type) && check.cancelled_at !== null) return null; // warned about when voting is opened
    if (allowed && !allowed.includes(check.type)) throw barred();
    return null;
  }
  const given = i.type === undefined || i.type === null || i.type === "" ? null : Number(i.type);
  if (given === null) {
    if (!allowed) return null;
    throw new HttpError(400, "Some types may attend but not vote, so please choose the type of the person named.", "type_needed");
  }
  const fits = TYPE_LABEL[given] && (v ? CAPACITY_OF[given] === v.capacity : !typedProxy || isProxyType(given));
  if (!fits) throw new HttpError(400, "That type does not fit this person. A typed proxy needs one of the proxy types; a person on the list needs a type that fits the record.", "type");
  if (allowed && !allowed.includes(given)) throw barred();
  const appointment = str(i.appointment, 200);
  if (isProxyType(given) && appointment.length < 3) throw new HttpError(400, "Please write who appointed this proxy, or the court order.", "appointment_needed");
  return { type: given, appointment };
}

/** Of the people marked present for one home, in the order they were marked: who votes. */
export function ranked<T>(present: T[], of: (t: T) => Standing): T | undefined {
  const can = present.filter((p) => of(p).mayVote);
  const court = can.find((p) => of(p).court);
  if (court) return court;
  const first = can[0];
  if (first && of(first).proxy) return can.find((p) => of(p).firstOwner) ?? first;
  return first;
}

/**
 * For a voting link that has not been used: has the proxy behind it been canceled or run out since voting opened? Only proxies are stopped;
 * a later change to the types that may vote does not touch an opened vote. `stamp` counts the cancellations, so one made at the same moment as a submit is seen.
 */
export async function proxyStopped(env: Env, society: SocietyRow, scopeId: string, unit: string, email: string, now: number): Promise<boolean> {
  const today = dayOf(now, tzOf(society)), who = email.trim().toLowerCase();
  const v = await env.DB.prepare("SELECT id, capacity FROM voters WHERE society_id = ? AND unit_key = ? AND lower(email) = ? AND status <> 'removed'").bind(society.id, unit, who).first<{ id: string; capacity: string | null }>();
  let type: number | null = null;
  if (v && (await typeTablesExist(env))) {
    const t = await env.DB.prepare("SELECT t.type, t.valid_until, c.cancelled_at FROM member_types t LEFT JOIN member_type_cancels c ON c.check_id = t.id WHERE t.society_id = ? AND t.voter_id = ? ORDER BY t.id DESC LIMIT 1").bind(society.id, v.id).first<{ type: number; valid_until: string; cancelled_at: number | null }>();
    if (t && CAPACITY_OF[t.type] === v.capacity) {
      type = t.type;
      if (isProxyType(t.type) && (t.cancelled_at !== null || t.valid_until < today)) return true;
    }
  }
  // the register: only for a person who votes as a proxy (a record that says Proxy, or an address typed by hand), never for a court's proxy
  const votesAsProxy = type === null ? !v || v.capacity === "Proxy" : type === 5 || type === 6;
  if (!votesAsProxy || !(await proxyTablesExist(env))) return false;
  const rows = (await env.DB.prepare("SELECT principal_unit, state, expires_on FROM proxy_now WHERE society_id = ? AND scope_id = ? AND lower(holder_email) = ?").bind(society.id, scopeId, who).all<{ principal_unit: string; state: string; expires_on: string }>()).results.filter((r) => unitKey(r.principal_unit) === unit);
  return rows.length > 0 && !rows.some((r) => (r.state === "sent" || r.state === "approved") && r.expires_on >= today);
}
/** SQL giving how many cancellations a list has, both kinds, or null before the tables exist. */
export async function cancelCountSql(env: Env): Promise<string | null> {
  const parts = [
    ...((await typeTablesExist(env)) ? ["(SELECT COUNT(*) FROM member_type_cancels WHERE society_id = ?1)"] : []),
    ...((await proxyTablesExist(env)) ? ["(SELECT COUNT(*) FROM proxy_events WHERE society_id = ?1 AND kind = 'revoked')"] : []),
  ];
  return parts.length ? parts.join(" + ") : null;
}

// ------------------------------------------------------------------------------------------------------------------ the team: check a type, choose who may vote
export async function overview(ctx: StaffCtx) {
  need(ctx, "review"); notErased(ctx.society);
  if (!(await typeTablesExist(ctx.env))) return { ready: false, labels: TYPE_LABEL, voteTypes: null, members: [], events: [] };
  const sid = ctx.society.id;
  const checks = await currentChecks(ctx.env, sid);
  const voters = (await ctx.env.DB.prepare("SELECT id, unit, name, lower(email) AS email, mobile, capacity FROM voters WHERE society_id = ? AND status <> 'removed' AND capacity <> 'Member' ORDER BY unit_key, lower(name), id").bind(sid).all<{ id: string; unit: string; name: string; email: string; mobile: string; capacity: string }>()).results;
  const docs = (await ctx.env.DB.prepare("SELECT id, voter_id AS voterId, doc_type AS docType, filename FROM voter_docs WHERE society_id = ? ORDER BY created_at, id").bind(sid).all<{ id: string; voterId: string; docType: string; filename: string }>()).results;
  const events = [
    ...(await ctx.env.DB.prepare("SELECT id, title, 'meeting' AS kind FROM mtg_meetings WHERE society_id = ? AND status <> 'cancelled' ORDER BY starts_at DESC LIMIT 50").bind(sid).all<{ id: string; title: string; kind: string }>()).results,
    ...(await ctx.env.DB.prepare("SELECT id, title, 'election' AS kind FROM el_elections WHERE society_id = ? AND cancelled_at IS NULL ORDER BY voting_open_at DESC LIMIT 50").bind(sid).all<{ id: string; title: string; kind: string }>()).results,
  ];
  return {
    ready: true, labels: TYPE_LABEL, voteTypes: await voteTypes(ctx.env, sid), events,
    members: voters.map((v) => {
      const c = checks.get(v.id);
      return { voterId: v.id, unit: v.unit, name: v.name, email: v.email, mobile: v.mobile, capacity: v.capacity, docs: docs.filter((d) => d.voterId === v.id),
        check: c ? { type: c.type, proofDocId: c.proof_doc_id, proofRef: c.proof_ref, appointedBy: c.appointed_by, scopeKind: c.scope_kind, scopeId: c.scope_id, validUntil: c.valid_until, checkedBy: c.checked_by, checkedAt: c.checked_at, cancelledAt: c.cancelled_at } : null };
    }),
  };
}

export async function setVoteTypes(ctx: StaffCtx, raw: unknown) {
  need(ctx, "settings"); notErased(ctx.society); await ready(ctx.env);
  if (!Array.isArray(raw) || !raw.length || !raw.every((t) => Number.isInteger(t) && t >= 1 && t <= 7)) throw new HttpError(400, "Please choose at least one type that may vote.", "vote_types");
  const list = [...new Set(raw as number[])].sort();
  await commit(ctx.env, ctx.society.id, [
    ctx.env.DB.prepare("INSERT INTO member_type_rules (society_id, vote_types, set_by, set_at) VALUES (?, ?, ?, ?) ON CONFLICT (society_id) DO UPDATE SET vote_types = excluded.vote_types, set_by = excluded.set_by, set_at = excluded.set_at").bind(ctx.society.id, JSON.stringify(list), ctx.email, ctx.now),
  ], "member_types.vote_rule", await staffActor(ctx.env, ctx.email, ctx.role), { types: list }, ctx.now);
  return overview(ctx);
}

export interface CheckInput { type?: unknown; proofDocId?: unknown; proofRef?: unknown; appointedBy?: unknown; scopeKind?: unknown; scopeId?: unknown; validUntil?: unknown }
const str = (v: unknown, max: number) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);

/** The Organizer or a co-organizer records the type of one person, after seeing the proof. */
export async function checkType(ctx: StaffCtx, voterId: string, i: CheckInput) {
  need(ctx, "review"); notErased(ctx.society); await ready(ctx.env);
  const db = ctx.env.DB, sid = ctx.society.id;
  const v = await db.prepare("SELECT id, unit, unit_key, lower(email) AS email, capacity FROM voters WHERE society_id = ? AND id = ? AND status <> 'removed'").bind(sid, voterId).first<{ id: string; unit: string; unit_key: string; email: string; capacity: string | null }>();
  if (!v) throw new HttpError(404, "Not found.", "not_found");
  if (v.email === ctx.email.toLowerCase()) throw new HttpError(403, "A reviewer cannot check their own record. Please ask the Organizer or another co-organizer.", "own_record");
  const type = Number(i.type);
  if (!TYPE_LABEL[type]) throw new HttpError(400, "Please choose the type.", "type");
  if (v.capacity !== CAPACITY_OF[type]) throw new HttpError(409, `This type is for a person whose record says ${CAPACITY_OF[type]}. Please correct the record first.`, "type_capacity");
  const proofDocId = str(i.proofDocId, 80), proofRef = str(i.proofRef, 200);
  if (proofDocId && !(await db.prepare("SELECT 1 AS x FROM voter_docs WHERE id = ? AND voter_id = ? AND society_id = ?").bind(proofDocId, v.id, sid).first())) throw new HttpError(400, "That document is not kept with this record.", "proof_doc");
  if (!proofDocId && proofRef.length < 3) throw new HttpError(400, "Please choose the document, or write where the paper is kept.", "proof_needed");
  const checks = await currentChecks(ctx.env, sid);
  if ((type === 1 || type === 3) && [...checks.values()].some((c) => c.type === type && c.unit_key === v.unit_key && c.voter_id !== v.id)) throw new HttpError(409, "Another person of this home is already recorded with this type. Only one name can be first.", "first_taken");
  let appointedBy = "", scopeKind = "", scopeId = "", validUntil = "";
  if (isProxyType(type)) {
    scopeKind = str(i.scopeKind, 12); scopeId = str(i.scopeId, 80); validUntil = str(i.validUntil, 10);
    const table = scopeKind === "meeting" ? "mtg_meetings" : scopeKind === "election" ? "el_elections" : "";
    if (!table || !(await db.prepare(`SELECT 1 AS x FROM ${table} WHERE society_id = ? AND id = ?`).bind(sid, scopeId).first())) throw new HttpError(400, "Please choose the meeting or election this proxy is for.", "scope");
    if (!isDate(validUntil) || validUntil < dayOf(ctx.now, tzOf(ctx.society))) throw new HttpError(400, "Please give the last day the proxy counts.", "valid_until");
  }
  if (type === 5 || type === 6) {
    const by = checks.get(str(i.appointedBy, 80));
    if (!by || by.unit_key !== v.unit_key || by.type !== (type === 5 ? 1 : 2)) throw new HttpError(400, "Please choose the owner of this home who appointed the proxy. The owner's own type must be recorded first.", "appointed_by");
    appointedBy = by.voter_id;
  }
  await commit(ctx.env, sid, [
    db.prepare("INSERT INTO member_types (society_id, voter_id, type, proof_doc_id, proof_ref, appointed_by, scope_kind, scope_id, valid_until, checked_by, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(sid, v.id, type, proofDocId, proofRef, appointedBy, scopeKind, scopeId, validUntil, ctx.email, ctx.now),
  ], "member_types.checked", await staffActor(ctx.env, ctx.email, ctx.role), { unit: pubUnit(v.unit), memberType: type, document: proofDocId ? 1 : 0 }, ctx.now);
  return overview(ctx);
}

async function cancelRow(env: Env, societyId: string, c: TypeCheck, by: string, actor: Actor, now: number) {
  if (!isProxyType(c.type) || c.cancelled_at !== null) throw new HttpError(409, "There is no proxy to cancel here.", "no_proxy");
  await commit(env, societyId, [env.DB.prepare("INSERT INTO member_type_cancels (check_id, society_id, cancelled_by, cancelled_at) VALUES (?, ?, ?, ?)").bind(c.id, societyId, by, now)],
    "member_types.proxy_cancelled", actor, { unit: pubUnit(c.unit), memberType: c.type }, now);
}
export async function cancelByTeam(ctx: StaffCtx, voterId: string) {
  need(ctx, "review"); notErased(ctx.society); await ready(ctx.env);
  const c = (await currentChecks(ctx.env, ctx.society.id)).get(voterId);
  if (!c) throw new HttpError(404, "Not found.", "not_found");
  await cancelRow(ctx.env, ctx.society.id, c, ctx.email, await staffActor(ctx.env, ctx.email, ctx.role), ctx.now);
  return overview(ctx);
}

// ------------------------------------------------------------------------------------------------------------------ the first owner and a co-owner's proxy
/** The proxies on the list itself that a co-owner appointed for a home where this email address is checked as the first owner. */
export async function coOwnerEntries(env: Env, societyId: string, email: string) {
  const checks = [...(await currentChecks(env, societyId)).values()];
  const homes = new Set(checks.filter((c) => c.type === 1 && c.email === email.toLowerCase()).map((c) => c.unit_key));
  return checks.filter((c) => c.type === 6 && c.cancelled_at === null && homes.has(c.unit_key)).map((c) => ({ id: c.voter_id, unit: c.unit, name: c.name, validUntil: c.valid_until }));
}
export async function cancelByFirstOwner(env: Env, now: number, society: SocietyRow, email: string, voterId: string) {
  notErased(society); await ready(env);
  if (!(await coOwnerEntries(env, society.id, email)).some((e) => e.id === voterId)) throw new HttpError(404, "Not found.", "not_found");
  await cancelRow(env, society.id, (await currentChecks(env, society.id)).get(voterId)!, email, { pid: await pseudonym(env, email), role: "voter" }, now);
}

// ------------------------------------------------------------------------------------------------------------------ the attendance team
export async function onAttTeam(env: Env, societyId: string, email: string): Promise<boolean> {
  return (await typeTablesExist(env)) && !!(await env.DB.prepare("SELECT 1 AS x FROM att_team WHERE society_id = ? AND email = ? AND removed_at IS NULL").bind(societyId, email).first());
}
export async function listAttTeam(ctx: StaffCtx) {
  need(ctx, "team"); notErased(ctx.society);
  if (!(await typeTablesExist(ctx.env))) return { ready: false, people: [] as string[] };
  return { ready: true, people: (await ctx.env.DB.prepare("SELECT email FROM att_team WHERE society_id = ? AND removed_at IS NULL ORDER BY email").bind(ctx.society.id).all<{ email: string }>()).results.map((r) => r.email) };
}
export async function changeAttTeam(ctx: StaffCtx, rawEmail: unknown, add: boolean) {
  need(ctx, "team"); notErased(ctx.society); await ready(ctx.env);
  const em = cleanEmail(String(rawEmail ?? "").slice(0, 200));
  if (!em.ok) throw new HttpError(400, "Please type a proper email address.", "bad_email");
  const email = em.value.toLowerCase();
  if (add && (await listAttTeam(ctx)).people.length >= 30) throw new HttpError(409, "The attendance team can have up to 30 people.", "team_full");
  await commit(ctx.env, ctx.society.id, [add
    ? ctx.env.DB.prepare("INSERT INTO att_team (society_id, email, added_by, added_at) VALUES (?, ?, ?, ?) ON CONFLICT (society_id, email) DO UPDATE SET removed_at = NULL, added_by = excluded.added_by, added_at = excluded.added_at").bind(ctx.society.id, email, ctx.email, ctx.now)
    : ctx.env.DB.prepare("UPDATE att_team SET removed_at = ? WHERE society_id = ? AND email = ?").bind(ctx.now, ctx.society.id, email),
  ], add ? "attendance.team_added" : "attendance.team_removed", await staffActor(ctx.env, ctx.email, ctx.role), {}, ctx.now);
  await logActivity(ctx.env, { ts: ctx.now, societyId: ctx.society.id, email: ctx.email, ip: ctx.env.requestIp, action: `${add ? "Added to" : "Removed from"} the attendance team by ${ctx.email}: ${email}` });
  return listAttTeam(ctx);
}
