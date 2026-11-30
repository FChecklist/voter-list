// Meetings, MT-13 follow-up (0.25.0): while one write from /meeting/ is running, no second write is sent, whichever control started it.
// The page is the real page in the small browser of test/meeting-page-run.ts, and a request is held open in the gate, so "a second press while the first is running" really happens.
// Each test of the guard fails on the page without it (falsified by hand; the counts are in CHANGELOG 0.25.0).
import { describe, expect, test } from "bun:test";
import { runMeeting } from "./meeting-page-run";
import { START, ok, q, world, type W } from "./meeting-signing-world";

type P = Awaited<ReturnType<typeof runMeeting>>;
type Reply = { status: number; json: any };
const tick = () => new Promise((r) => setTimeout(r, 30));
const writes = (p: P) => p.calls.filter((c) => c.method !== "GET");
const WAIT = /Please wait a moment/;
/** a draft meeting with the chair and the secretary named, so Agenda is the step that is open */
async function ready(w: W, item = false) {
  w.h.clock.now = START; w.jar.vl = (await w.h.staff("organizer@sample.example")).vl;
  const mid = ok(await w.h.call("POST", w.base, { title: "AGM", type: "annual", startsAt: "2026-12-05T18:00", place: "Club house", mode: "in_person", visibility: "private" }, w.jar), 201).meeting.id as string;
  ok(await w.h.call("PUT", `${w.base}/${mid}/roles`, { chair: { name: "Mr Chair", email: "chair@sample.example" }, secretary: { name: "Ms Sec", email: "sec@sample.example" } }, w.jar), 200);
  if (item) ok(await w.h.call("POST", `${w.base}/${mid}/agenda`, { title: "Existing", kind: "decision", minutes: 5 }, w.jar), 201);
  return { mid, hash: `#/${w.sid}/${mid}` };
}
/** Holds the next write open until release(), or drops it as a lost connection. Reads always pass. */
function gate() {
  const g = { hold: false, drop: false, release: () => {} };
  const fn = (method: string) => {
    if (method === "GET") return;
    if (g.drop) { g.drop = false; throw new Error("offline"); }
    if (!g.hold) return;
    g.hold = false; return new Promise<void>((r) => { g.release = r; });
  };
  return { g, fn };
}
const start = async (w: W, o: { item?: boolean; wrap?: (m: string, u: string, r: Reply) => Reply; hash?: (r: { hash: string }) => string } = {}) => {
  const r = await ready(w, o.item), G = gate();
  const p = await runMeeting(w.h, w.jar, { hash: o.hash ? o.hash(r) : r.hash, gate: G.fn, wrap: o.wrap });
  return { r, G, p };
};
const holds = (n: any, b: any): boolean => n === b || (n.children ?? []).some((c: any) => holds(c, b));
/** send without waiting for the answer (a person does not wait for it either) */
const submit = (p: P, id: string) => { const b = p.must(id), f = p.all().find((e) => e.tagName === "form" && holds(e, b)); if (!f) throw new Error("no form for " + id); for (const fn of f.listeners.submit ?? []) void fn({ preventDefault() {} }); return tick(); };
const press = (e: any) => { for (const fn of e.listeners.click ?? []) void fn({ preventDefault() {} }); return tick(); };
const byLabel = (p: P, re: RegExp) => { const b = p.all().find((e) => e.tagName === "button" && re.test(e.attrs["aria-label"] ?? "")); if (!b) throw new Error("no button " + re); return b; };
const typeItem = (p: P, title: string) => { p.set("a-title", title); p.set("a-kind", "decision"); p.set("a-min", "10"); };
const typeRule = (p: P) => { p.set("q-days", "21"); p.set("q-pct", "50"); p.set("q-clause", "Bye-law 12"); p.set("q-adj", "Again after seven days."); };
const openStep = async (p: P, n: number, id: string) => { if (!p.by(id)) await press(byLabel(p, new RegExp(`^(Open|Change): Step ${n}\\.`))); };
const openRules = (p: P) => openStep(p, 3, "q-days");
const said = (p: P) => p.body.children.map((c: any) => c.textContent).join(" ");
const items = (w: W) => q(w.h, "SELECT id FROM mtg_items").length;

describe("MT-13 follow-up: one write at a time for the whole page", () => {
  test("a second press of the same button, and Enter in the form, send nothing while the first is running; what was typed stays; the person is told to wait", async () => {
    const w = await world(); const { G, p } = await start(w);
    typeItem(p, "Approve the budget"); G.g.hold = true;
    await submit(p, "a-go"); expect(writes(p).length).toBe(1);
    p.set("a-title", "Typed while waiting");
    await submit(p, "a-go"); await submit(p, "a-go");
    expect(writes(p).length).toBe(1); expect(said(p)).toMatch(WAIT); expect(p.must("a-title").value).toBe("Typed while waiting");
    G.g.release(); await p.settle();
    expect(writes(p).length).toBe(1); expect(items(w)).toBe(1);
  });

  test("a different write button (the rules form, a Remove button) sends nothing while a change is running", async () => {
    const w = await world(); const { G, p } = await start(w, { item: true });
    await openRules(p); await openStep(p, 2, "a-go"); typeRule(p); typeItem(p, "Second item"); G.g.hold = true;
    await submit(p, "a-go"); expect(writes(p).length).toBe(1);
    await submit(p, "q-go"); await press(byLabel(p, /^Remove: Existing/));
    expect(writes(p).map((c) => c.method + " " + c.url.split("/").pop())).toEqual(["POST agenda"]);
    expect(said(p)).toMatch(WAIT); expect(p.must("q-days").value).toBe("21");
    G.g.release(); await p.settle();
    expect(writes(p).length).toBe(1); expect(items(w)).toBe(2);
  });

  test("a copy of the form drawn again while the first is running sends nothing", async () => {
    const w = await world(); const { G, p } = await start(w);
    typeItem(p, "Approve the budget"); G.g.hold = true;
    await submit(p, "a-go");
    await openRules(p); // the page is drawn again: new buttons, new forms
    typeRule(p); await submit(p, "q-go"); await submit(p, "a-go");
    expect(writes(p).length).toBe(1); expect(said(p)).toMatch(WAIT);
    G.g.release(); await p.settle();
    expect(writes(p).length).toBe(1);
  });

  test("a refusal from the server releases the page: the next change goes through", async () => {
    const w = await world(); let refuse = true;
    const { G, p } = await start(w, { wrap: (m, u, r) => (refuse && m === "POST" && u.endsWith("/agenda") ? ((refuse = false), { status: 409, json: { error: "That cannot be done now." } }) : r) });
    typeItem(p, "One"); G.g.hold = true; await submit(p, "a-go"); await submit(p, "a-go"); expect(writes(p).length).toBe(1);
    G.g.release(); await p.settle(); expect(p.text()).toContain("That cannot be done now."); expect(p.must("a-title").value).toBe("One"); // refused: still typed
    await submit(p, "a-go"); await p.settle(); expect(writes(p).length).toBe(2);
  });

  test("a lost connection releases the page: the next change goes through", async () => {
    const w = await world(); const { G, p } = await start(w);
    typeItem(p, "One"); G.g.drop = true; await submit(p, "a-go"); await p.settle();
    expect(p.text()).toContain("The connection dropped"); expect(items(w)).toBe(0);
    await submit(p, "a-go"); await p.settle(); expect(writes(p).length).toBe(2); expect(items(w)).toBe(1);
  });

  test("a failed reload after saving releases the page; the saved notice draws no form, and after reloading a change goes through", async () => {
    const w = await world(); let fail = false; let mid = "";
    const { r, p } = await start(w, { wrap: (m, u, x) => (fail && m === "GET" && u.endsWith(mid) ? { status: 500, json: { error: "down" } } : x) });
    mid = r.mid; typeItem(p, "One"); fail = true; await submit(p, "a-go"); await p.settle();
    expect(p.by("saved")).not.toBeNull(); expect(p.by("a-go")).toBeNull(); expect(items(w)).toBe(1);
    fail = false; await press(p.must("reload-go")); await p.settle(); await openStep(p, 2, "a-go");
    typeItem(p, "Two"); await submit(p, "a-go"); await p.settle(); expect(writes(p).length).toBe(2); expect(items(w)).toBe(2);
  });

  test("reads are never held: while a change is running the page can still open another meeting; the change then finishes and is the only write", async () => {
    const w = await world(); const { r, G, p } = await start(w, { hash: (x) => x.hash.replace(/\/mtg_.*$/, "") });
    expect(p.text()).toContain("Meetings of this list");
    p.set("n-title", "Second"); p.set("n-type", "annual"); p.set("n-at", "2026-12-06T18:00"); p.set("n-place", "Hall"); p.set("n-mode", "in_person"); G.g.hold = true;
    await submit(p, "n-go"); const before = p.calls.length;
    await press(p.all().find((e) => e.tagName === "button" && /^AGM,/.test(e.textContent))!);
    expect(p.calls.slice(before).some((c) => c.method === "GET" && c.url.endsWith(r.mid))).toBe(true); expect(writes(p).length).toBe(1);
    G.g.release(); await p.settle(); expect(writes(p).length).toBe(1);
  });

  test("the sign-in form sends one request while the first is running", async () => {
    const w = await world(); const G = gate(), p = await runMeeting(w.h, {} as any, { hash: `#/${w.sid}`, gate: G.fn });
    p.set("em", "organizer@sample.example"); G.g.hold = true;
    await submit(p, "em"); await submit(p, "em"); expect(writes(p).length).toBe(1); expect(said(p)).toMatch(WAIT);
    G.g.release(); await p.settle(); expect(writes(p).length).toBe(1);
  });
});
