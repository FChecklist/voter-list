// Meetings, MT-7 (0.24.0): the Minutes step of /meeting/: the deadline, the rule, "Send the minutes to the members" and "Ask the signers to sign these minutes", each with the second step,
// a read that goes around the browser cache, one request while one is in flight, and no button for a co-organizer. Each test fails on the page as it was before this change.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runMeeting } from "./meeting-page-run";
import { START, decidedMeeting, ok, q, world, type W } from "./meeting-signing-world";

type P = Awaited<ReturnType<typeof runMeeting>>;
const posts = (p: P, tail: string) => p.calls.filter((c) => c.method === "POST" && c.url.endsWith(tail));
const open = async (p: P, key: string) => { if (p.by("h-" + key) && p.all().some((e) => e.attrs.id === "step-" + key && /now/.test(e.attrs.class ?? ""))) return; const b = p.all().find((e) => e.tagName === "button" && /^(Open|Change): Step/.test(e.attrs["aria-label"] ?? "") && e.attrs["aria-label"]!.includes(`Step ${["setup", "agenda", "rules", "notice", "attend", "motions", "result", "minutes", "sign", "close"].indexOf(key) + 1}.`)); if (b) await p.fire(b, "click"); };
const BODY = "Minutes of the Annual General Meeting.\n\nPresent: 3 members. The budget was approved by 3 votes to 0.\n\nThe meeting closed.";
async function ready(w: W, rule: object | null = { circulateDays: 14, signRoles: ["chair", "secretary"], signThreshold: 2 }) {
  const m = await decidedMeeting(w);
  if (rule) ok(await w.h.call("PUT", `${w.base}/minutes-rules/annual`, rule, w.jar), 200);
  w.h.clock.now = START + 3 * 3_600_000; ok(await w.h.call("POST", `${w.base}/${m.mid}/close`, {}, w.jar), 200);
  const d = ok(await w.h.call("POST", `${w.base}/${m.mid}/minutes`, { body: BODY, source: "human" }, w.jar), 201).minutes;
  return { mid: m.mid, id: d.id as string, hash: `#/${w.sid}/${m.mid}` };
}

describe("MT-7 page: the deadline and what was sent", () => {
  test("the deadline is shown as the server counted it, with the lawyer line; with no rule nothing about it is drawn; the minutes are read around the browser cache", async () => {
    const w = await world(); const r = await ready(w);
    const p = await runMeeting(w.h, w.jar, { hash: r.hash }); await open(p, "minutes");
    const t = p.must("min-deadline").textContent; expect(t).toContain("Due on 2026-12-19"); expect(t).toContain("Verify with a local lawyer"); expect(t).not.toMatch(/\b(my|mine|your|yours)\b/i);
    expect(p.must("min-circ-count").textContent).toContain("Sent to 0 of 4 members");
    expect(p.calls.filter((c) => c.method === "GET" && /\/minutes$/.test(c.url)).every((c) => c.cache === "no-store")).toBe(true);
    const w2 = await world(); const r2 = await ready(w2, null);
    const p2 = await runMeeting(w2.h, w2.jar, { hash: r2.hash }); await open(p2, "minutes");
    expect(p2.by("min-deadline")).toBeNull(); expect(p2.by("min-circ-count")).toBeNull(); expect(p2.by("min-sign-ask")).toBeNull(); expect(p2.by("min-circ")).not.toBeNull(); // the rule form is there to type one
  });

  test("an overdue date is shown as a warning, and a co-organizer reads it but has no button to send, ask or set rules", async () => {
    const w = await world(); const r = await ready(w);
    w.h.clock.now = Date.UTC(2026, 11, 25, 12); w.jar.vl = (await w.h.staff("organizer@sample.example")).vl; w.coJar.vl = (await w.h.staff("co@sample.example")).vl;
    const p = await runMeeting(w.h, w.coJar, { hash: r.hash }); await open(p, "minutes");
    expect(p.must("min-deadline").textContent).toMatch(/It was due on 2026-12-19, 6 days ago/); expect(p.must("min-deadline").className).toContain("warn");
    for (const id of ["min-circ", "min-sign-ask", "mr-go", "min-approve"]) expect(p.by(id), id).toBeNull();
  });
});

describe("MT-7 page: a second step before anything is e-mailed", () => {
  test("Send the minutes: the first click only asks; the question names the meeting and says it cannot be taken back; Go back sends nothing; Yes sends once even if pressed twice", async () => {
    const w = await world(); const r = await ready(w);
    const p = await runMeeting(w.h, w.jar, { hash: r.hash }); await open(p, "minutes");
    await p.press("min-circ");
    expect(posts(p, "/circulate").length).toBe(0); expect(q(w.h, "SELECT COUNT(*) AS n FROM mail_outbox WHERE kind = 'minutes-circulate'")[0].n).toBe(0);
    const t = p.must("circ-ask").textContent; expect(t).toContain('"Annual General Meeting" (meeting number 1)'); expect(t).toContain("up to 4 members"); expect(t).toContain("twice"); expect(t).toContain("cannot be taken back on this page");
    expect(p.text()).not.toContain("sample.example");
    await p.press("circ-back"); expect(p.by("circ-ask")).toBeNull(); expect(p.by("min-circ")).not.toBeNull(); expect(posts(p, "/circulate").length).toBe(0);
    await p.press("min-circ"); const yes = p.must("circ-yes");
    const first = p.fire(yes, "click"); expect(yes.disabled).toBe(true); // the button is off while the request is in flight, so a browser delivers no second click
    if (!yes.disabled) await p.fire(yes, "click"); await first;
    expect(posts(p, "/circulate").length).toBe(1); expect(q(w.h, "SELECT COUNT(*) AS n FROM mail_outbox WHERE kind = 'minutes-circulate'")[0].n).toBe(4);
    expect(p.must("min-circ-count").textContent).toContain("Sent to 4 of 4 members"); expect(p.must("min-deadline").textContent).toContain("on or before the due date");
  });

  test("a held Enter that carried focus to Yes does not press it", async () => {
    const w = await world(); const r = await ready(w);
    const p = await runMeeting(w.h, w.jar, { hash: r.hash }); await open(p, "minutes"); await p.press("min-circ");
    await p.key(p.must("circ-yes"), "Enter", true); expect(posts(p, "/circulate").length).toBe(0);
    await p.key(p.must("circ-yes"), "Enter", false); expect(posts(p, "/circulate").length).toBe(1);
  });

  test("Ask the signers: the first click only asks and names the roles, never an e-mail ID; Go back keeps the deadline typed; Yes sends once", async () => {
    const w = await world(); const r = await ready(w);
    const p = await runMeeting(w.h, w.jar, { hash: r.hash }); await open(p, "minutes");
    p.set("ms-dl", "2026-12-12T18:00"); await p.press("min-sign-ask");
    expect(posts(p, `/minutes/${r.id}/signing`).length).toBe(0); expect(q(w.h, "SELECT COUNT(*) AS n FROM mtg_msign_requests")[0].n).toBe(0);
    const t = p.must("msign-ask").textContent; expect(t).toContain('"Annual General Meeting" (meeting number 1)'); expect(t).toContain("Chair, Secretary"); expect(t).toContain("cannot be taken back on this page"); expect(p.text()).not.toContain("sample.example");
    await p.press("msign-back"); expect(p.must("ms-dl").value).toBe("2026-12-12T18:00");
    await p.press("min-sign-ask"); await p.press("msign-yes");
    expect(posts(p, `/minutes/${r.id}/signing`).length).toBe(1); expect(q(w.h, "SELECT COUNT(*) AS n FROM mtg_msign_requests")[0].n).toBe(1);
    expect(p.must("min-sign-state").textContent).toContain("Waiting for signatures"); expect(p.text()).toContain("2 of 2 needed"); expect(p.text()).not.toContain("sample.example");
  });

  test("approval is refused by the server until the signatures are in, and the page shows the refusal word for word and keeps the step blocked", async () => {
    const w = await world(); const r = await ready(w);
    w.h.raw.query("INSERT INTO mtg_meetings (id, society_id, number, title, meeting_type, starts_at, place, mode, status, visibility, notice_version, created_by, created_at) VALUES ('mtg_later', ?, 2, 'Next meeting', 'annual', ?, 'Hall', 'in_person', 'open', 'private', 0, 'x', 1)").run(w.sid, Date.UTC(2027, 0, 20));
    const p = await runMeeting(w.h, w.jar, { hash: r.hash }); await open(p, "minutes"); p.set("min-in", "mtg_later");
    await p.press("min-approve");
    const msg = (await w.h.call("POST", `${w.base}/${r.mid}/minutes/${r.id}/approve`, { approvedInMeetingId: "mtg_later" }, w.jar)).json.error as string;
    expect(p.must("st-minutes").textContent).toContain(msg); expect(msg).toContain("ask the named roles to sign this exact text first");
    expect(q(w.h, "SELECT COUNT(*) AS n FROM mtg_minutes WHERE status = 'approved'")[0].n).toBe(0);
  });

  test("the rules form saves the numbers typed and shows them again; a bad number is refused with the server's words", async () => {
    const w = await world(); const r = await ready(w, null);
    const p = await runMeeting(w.h, w.jar, { hash: r.hash }); await open(p, "minutes");
    p.set("mr-days", "400"); await p.press("mr-go"); expect(p.must("st-minutes").textContent).toContain("0 to 365");
    p.set("mr-days", "10"); p.set("mr-chair", "yes"); p.set("mr-th", "1"); await p.press("mr-go");
    expect(q(w.h, "SELECT circulate_days, sign_roles, sign_threshold FROM mtg_minutes_rules")[0]).toEqual({ circulate_days: 10, sign_roles: '["chair"]', sign_threshold: 1 });
    expect(p.must("min-deadline").textContent).toContain("Due on 2026-12-15");
  });

  test("the page code: no box to tick, no markup written from text, no 'your'", () => {
    const js = readFileSync("public/assets/meeting.js", "utf8");
    expect(js).not.toMatch(/checkbox|[.]innerHTML/); expect(js).not.toMatch(/"[^"\n]*\byour\b[^"\n]*"/i);
    expect(js).toContain('yes.addEventListener("keydown"'); expect(js).toContain("{ fresh: true }");
  });
});
