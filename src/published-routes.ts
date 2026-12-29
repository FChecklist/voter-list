// TOWNHALL (CHG-TOWNHALL-20261229-PUBLISHED, unreleased, 29 Dec 2026). The addresses of the published records (published.ts).
// Members only: a personal link mailed to the email ID is the proof, and it travels in the request body, never in the address.
import * as pub from "./published";
import { checkTurnstile } from "./auth";
import type { Env } from "./db";
import type { SocietyRow } from "./store";

export interface PubReq { req: Request; env: Env; now: number; url: URL; ip: string; actor: { email?: string; societyId?: string }; body: (maxBytes?: number) => Promise<Record<string, unknown>>; params: Record<string, string> }
export interface PubMount {
  route(method: string, path: string, h: (r: PubReq) => Promise<Response>): void;
  json(data: unknown, status?: number, headers?: Record<string, string>): Response;
  file(body: Uint8Array | string, type: string, filename: string, inline?: boolean): Response;
  slug(r: PubReq): Promise<SocietyRow>;
}

export function mountPublished(m: PubMount) {
  const { route, json, file } = m;
  const B = "/api/v/:slug/published";
  const viewer = async (r: PubReq) => {
    const society = await m.slug(r); const b = await r.body();
    const email = await pub.linkViewer(r.env, r.now, society, b.l);
    r.actor.email = email; r.actor.societyId = society.id;
    return { society, email, b };
  };
  route("POST", `${B}/link`, async (r) => {
    const society = await m.slug(r); const b = await r.body();
    await checkTurnstile(r.env, String(b.turnstileToken ?? "").slice(0, 4096), r.ip);
    return json(await pub.requestLink(r.env, r.now, society, String(b.email ?? "").slice(0, 200), r.ip, r.url.origin));
  });
  route("POST", `${B}/view`, async (r) => { const { society, email } = await viewer(r); return json(await pub.publishedView(r.env, r.now, society, email), 200, { "x-robots-tag": "noindex" }); });
  for (const what of ["list", "attendance", "result"] as const) route("POST", `${B}/${what}.pdf`, async (r) => {
    const { society, email, b } = await viewer(r);
    const x = await pub.download(r.env, r.now, society, email, what, b.poll, r.ip);
    return file(x.bytes, "application/pdf", x.filename);
  });
}
