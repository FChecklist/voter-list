// The proxy register addresses. Each one reads the request, finds out who is asking and calls one service function; the rules live in proxies.ts and proxies-core.ts.
//   The person who appoints (signed in on the common link):  /api/v/:slug/proxies...
//   The Organizer (staff sign-in; a co-organizer is refused):  /api/lists/:sid/proxy-rules and /api/lists/:sid/proxies...
import type { Env } from "./db";
import * as px from "./proxies";
import type { StaffCtx } from "./store";
import type { VoterCtx } from "./records";

export interface RouteReq { req: Request; env: Env; now: number; url: URL; params: Record<string, string>; ip: string; body: () => Promise<Record<string, unknown>> }
export interface Mount {
  route(method: string, path: string, h: (r: RouteReq) => Promise<Response>): void;
  json(data: unknown, status?: number, headers?: Record<string, string>): Response;
  file(body: Uint8Array | string, type: string, filename: string, inline?: boolean): Response;
  staff(r: RouteReq): Promise<StaffCtx>;
  voter(r: RouteReq): Promise<VoterCtx>;
}
const s = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

export function mountProxies(M: Mount): void {
  const { route, json, file, staff, voter } = M;
  // the person who appoints
  route("GET", "/api/v/:slug/proxies", async (r) => json(await px.mine(await voter(r))));
  route("POST", "/api/v/:slug/proxies", async (r) => {
    const c = await voter(r); const b = await r.body();
    return json(await px.lodge(c, { scopeKind: s(b.scopeKind, 12), scopeId: s(b.scopeId, 80), holderEmail: s(b.holderEmail, 200), holderRole: s(b.holderRole, 80), holderRoleChoice: s(b.holderRoleChoice, 40), appointedOn: s(b.appointedOn, 10), filename: s(b.filename, 120), mime: s(b.mime, 40), base64: s(b.base64, 600_000) }), 201);
  });
  route("POST", "/api/v/:slug/proxies/:pid/revoke", async (r) => { const c = await voter(r); const b = await r.body(); return json(await px.revokeMine(c, r.params.pid!, s(b.reason, 400))); });
  route("POST", "/api/v/:slug/proxies/:pid/cancel", async (r) => { const c = await voter(r); await r.body(); return json(await px.cancelCoOwner(c, r.params.pid!)); });
  route("POST", "/api/v/:slug/member-proxies/:vid/cancel", async (r) => { const c = await voter(r); await r.body(); return json(await px.cancelCoOwnerEntry(c, r.params.vid!)); });
  route("GET", "/api/v/:slug/proxies/:pid/form", async (r) => { const d = await px.myForm(await voter(r), r.params.pid!); return file(d.body, d.type, d.filename, true); });
  // the Organizer
  route("GET", "/api/lists/:sid/proxy-rules", async (r) => json(await px.showRules(await staff(r))));
  route("PUT", "/api/lists/:sid/proxy-rules", async (r) => { const c = await staff(r); return json(await px.setRules(c, await r.body())); });
  route("GET", "/api/lists/:sid/proxies", async (r) => json(await px.list(await staff(r), { state: r.url.searchParams.get("state"), scopeId: r.url.searchParams.get("scopeId") })));
  route("POST", "/api/lists/:sid/proxies/:pid/decide", async (r) => { const c = await staff(r); const b = await r.body(); return json(await px.decide(c, r.params.pid!, { decision: b.decision, reason: b.reason, roleCheck: b.roleCheck })); });
  route("POST", "/api/lists/:sid/proxies/:pid/revoke", async (r) => { const c = await staff(r); const b = await r.body(); return json(await px.revokeByOrganizer(c, r.params.pid!, b.reason)); });
  route("GET", "/api/lists/:sid/proxies/:pid/form", async (r) => { const d = await px.staffForm(await staff(r), r.params.pid!); return file(d.body, d.type, d.filename, true); });
}
