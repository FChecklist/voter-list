// Shared set-up of the election signing tests (EL-7): a counted election with its challenge time over, the Organizer's rule, DECLARE (which asks the signers), the links and the answers. Every clock is fixed (the harness clock).
import { expect } from "bun:test";
import { RO, asMember, at, base, closeAndCount, draft, standardVotes, staffUrl, toVoting, voterUrl, type World } from "./elections-world";

export const SIGNERS = ["ann@sample.example", "bob@sample.example", "cy@sample.example"]; // the inspector of elections, a counting agent and the chair, as the Organizer names them
export const q = (w: World, sql: string, ...a: unknown[]) => w.h.raw.query(sql).all(...(a as never[])) as any[];
export const one = (w: World, sql: string, ...a: unknown[]) => q(w, sql, ...a)[0];
export const ok = (r: { status: number; json: any; text: string }, status: number) => { if (r.status !== status) throw new Error(`expected ${status}, got ${r.status}: ${r.text.slice(0, 300)}`); return r.json; };
export const AFTER_WINDOW = "2026-11-21T18:06"; // the count was made at 2026-11-20T18:05: the 24 hours of challenge time end at 2026-11-21T18:05

/** A counted election (eight voters, seven votes, the standard story), the clock at the count. */
export async function counted(o: { voters?: number; env?: Record<string, string> } = {}): Promise<World> {
  const w = await base({ voters: o.voters ?? 8, env: o.env }).then((b) => draft(b));
  await toVoting(w); await standardVotes(w);
  const r = await closeAndCount(w); if (r.count.status !== 201) throw new Error("count failed " + r.count.text);
  return w;
}
export const afterWindow = (w: World) => { w.h.clock.now = at(AFTER_WINDOW); };
export const ruleBody = (o: Record<string, unknown> = {}) => ({ signers: SIGNERS, threshold: 2, windowHours: 48, ...o });
export const setRule = (w: World, o: Record<string, unknown> = {}, jar = w.jar) => w.h.call("PUT", staffUrl(w, "/signing-rule"), ruleBody(o), jar);
export const declare = async (w: World, jar?: any) => w.h.call("POST", voterUrl(w, "/declare"), { confirm: "DECLARE" }, jar ?? (await asMember(w, RO)));
/** The links and codes the harness outbox holds (test mode keeps them so tests can read them, exactly like the sign-in codes). */
export function links(w: World) {
  const out: Record<string, { token: string; code: string; link: string }> = {};
  for (const r of q(w, "SELECT to_addr, body FROM mail_outbox WHERE kind = 'sign-invite' ORDER BY id")) {
    const link = /Personal link: (\S+)/.exec(r.body)![1]!; const code = /Six-digit code: (\d{6})/.exec(r.body)![1]!;
    out[r.to_addr] = { link, code, token: new URL(link).searchParams.get("t")! };
  }
  return out;
}
export const signUrl = (w: World, kind: string, slug = w.slug, eid = w.eid) => `/api/v/${slug}/elections/${eid}/signing/${kind}`;
export const answer = (w: World, kind: "sign" | "decline", who: string, o: Record<string, unknown> = {}, slug = w.slug) => {
  const l = links(w)[who]!;
  return w.h.call("POST", signUrl(w, kind, slug), { token: l.token, code: l.code, email: who, ...(kind === "decline" ? { reason: "The totals do not match the paper sheet." } : {}), ...o });
};
export const view = (w: World, who: string, extra: Record<string, unknown> = {}, slug = w.slug) => w.h.call("POST", signUrl(w, "view", slug), { token: links(w)[who]!.token, ...extra });
export const status = async (w: World) => ok(await w.h.call("GET", staffUrl(w, "/signing"), undefined, w.jar), 200).signing;
export const version = (w: World): number => (one(w, "SELECT COALESCE((SELECT v FROM el_sign_versions WHERE election_id = ?), 0) AS v", w.eid).v as number);

/** Counted, challenge time over, rule set, DECLARE typed: three links are out. */
export async function asked(o: { threshold?: number; env?: Record<string, string> } = {}) {
  const w = await counted({ env: o.env }); afterWindow(w);
  ok(await setRule(w, { threshold: o.threshold ?? 2 }), 200);
  const d = await declare(w); expect(d.status).toBe(200);
  return w;
}
export const dropTriggers = (w: World, ...names: string[]) => { for (const n of names) w.h.raw.exec(`DROP TRIGGER ${n}`); };
