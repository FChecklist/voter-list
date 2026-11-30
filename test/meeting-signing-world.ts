// Shared set-up of the signing tests (MT-8): a list with an open meeting, one decided motion, the Organizer's ask, the links and the answers. Every clock is fixed (the harness clock).
import { expect } from "bun:test";
import { outboxText } from "../src/auth";
import type { Env } from "../src/db";
import { enrolVoter, makeHarness, newList, waiting, type Harness } from "./harness";

export const START = Date.UTC(2026, 11, 5, 12, 30); // 2026-12-05T18:00 in India
export const FIRST = ["asha", "bharat", "chitra", "dev"];
export const COUNTER = [{ name: "Mr Counter One", email: "counter1@sample.example" }];
export const SIGNERS = ["ann@sample.example", "bob@sample.example", "cy@sample.example"];

export async function world(opts: Partial<Env> = {}) {
  const h = await makeHarness({ MEETINGS_ENABLED: "1", ...opts }); const { jar, sid, slug } = await newList(h);
  for (let i = 0; i < 4; i++) await enrolVoter(h, slug, `${FIRST[i]}@sample.example`, { unit: `${"ABCD"[i]}-${i + 1}`, name: `${FIRST[i]![0]!.toUpperCase()}${FIRST[i]!.slice(1)} Sample`, mobile: `9000000${400 + i}` });
  await h.call("POST", `/api/lists/${sid}/records/decide`, { items: await waiting(h, sid, jar), decision: "approve" }, jar);
  await h.call("POST", `/api/lists/${sid}/team`, { email: "co@sample.example" }, jar);
  const coJar = await h.staff("co@sample.example");
  const v: Record<string, string> = {};
  for (let i = 0; i < 4; i++) v[FIRST[i]!] = (h.raw.query("SELECT id FROM voters WHERE email = ?").get(`${FIRST[i]}@sample.example`) as { id: string }).id;
  return { h, jar, coJar, sid, slug, v, base: `/api/lists/${sid}/meetings` };
}
export type W = Awaited<ReturnType<typeof world>>;
export const ok = (r: { status: number; json: any; text: string }, status: number) => { if (r.status !== status) throw new Error(`expected ${status}, got ${r.status}: ${r.text.slice(0, 300)}`); return r.json; };
export const q = (h: Harness, sql: string, ...a: unknown[]) => h.raw.query(sql).all(...(a as never[])) as any[];
export const one = (h: Harness, sql: string, ...a: unknown[]) => q(h, sql, ...a)[0];

/** An open meeting with 3 people present and one decided motion (the result to sign). */
export async function decidedMeeting(w: W) {
  ok(await w.h.call("PUT", `${w.base}/rules/annual`, { noticeDays: 21, quorumPercent: 50, clause: "Bye-law 12", adjournClause: "Meet again after seven days." }, w.jar), 200);
  const aid = ok(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions`, { title: "Annual meeting", startsAt: "2026-12-05T18:00", place: "Club house", mode: "in_person" }, w.jar), 201).session.id;
  const m = ok(await w.h.call("POST", w.base, { title: "Annual General Meeting", type: "annual", startsAt: "2026-12-05T18:00", place: "Club house", mode: "in_person", visibility: "private", attendanceSessionId: aid }, w.jar), 201).meeting;
  const items: string[] = [];
  for (const it of [{ title: "Welcome", kind: "information", minutes: 5 }, { title: "Approve the budget", kind: "decision", minutes: 20 }, { title: "Elect the committee", kind: "decision", minutes: 20 }]) items.push(ok(await w.h.call("POST", `${w.base}/${m.id}/agenda`, it, w.jar), 201).agenda.at(-1).id);
  ok(await w.h.call("POST", `${w.base}/${m.id}/notice`, {}, w.jar), 201);
  ok(await w.h.call("PUT", `${w.base}/${m.id}/roles`, { chair: { name: "Mr Chair Person", email: "chair@sample.example" }, secretary: { name: "Ms Secretary Person", email: "secretary@sample.example" } }, w.jar), 200);
  w.h.clock.now = START; w.jar.vl = (await w.h.staff("organizer@sample.example")).vl; w.coJar.vl = (await w.h.staff("co@sample.example")).vl;
  ok(await w.h.call("POST", `${w.base}/${m.id}/open`, {}, w.jar), 200);
  for (const x of ["asha", "bharat", "chitra"]) ok(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${aid}/mark`, { voterId: w.v[x] }, w.jar), 200);
  const x1 = await decide(w, m.id, items[1]!, "That the budget for the year is approved as circulated.");
  return { mid: m.id as string, aid: aid as string, items, x1 };
}
export async function decide(w: W, mid: string, item: string, text: string, forN = 3) {
  const x = ok(await w.h.call("POST", `${w.base}/${mid}/motions`, { itemId: item, text, majority: "simple", moverVoterId: w.v.asha, seconderVoterId: w.v.bharat }, w.jar), 201).motion;
  ok(await w.h.call("POST", `${w.base}/${mid}/motions/${x.id}/result`, { method: "show_of_hands", for: forN, against: 0, abstain: 0, countedBy: COUNTER }, w.jar), 201);
  return x.id as string;
}
export const DEADLINE = "2026-12-12T18:00"; // seven days after START, in India
export const ask = (w: W, mid: string, o: Record<string, unknown> = {}, jar = w.jar) => w.h.call("POST", `${w.base}/${mid}/signing`, { signers: SIGNERS, threshold: 2, deadline: DEADLINE, ...o }, jar);
/** The links and codes the harness outbox holds (test mode keeps them so tests can read them, exactly like the sign-in codes). */
export function links(w: W) {
  const out: Record<string, { token: string; code: string; link: string }> = {};
  for (const r of q(w.h, "SELECT to_addr, body FROM mail_outbox WHERE kind = 'sign-invite' ORDER BY id")) {
    const link = /Personal link: (\S+)/.exec(r.body)![1]!; const code = /Six-digit code: (\d{6})/.exec(r.body)![1]!;
    out[r.to_addr] = { link, code, token: new URL(link).searchParams.get("t")! };
  }
  return out;
}
export const answer = (w: W, mid: string, kind: "sign" | "decline", who: string, o: Record<string, unknown> = {}, slug = w.slug) => {
  const l = links(w)[who]!;
  return w.h.call("POST", `/api/v/${slug}/meetings/${mid}/signing/${kind}`, { token: l.token, code: l.code, email: who, ...(kind === "decline" ? { reason: "I was not at that part of the meeting." } : {}), ...o });
};
export const status = async (w: W, mid: string) => ok(await w.h.call("GET", `${w.base}/${mid}/signing`, undefined, w.jar), 200).signing;
