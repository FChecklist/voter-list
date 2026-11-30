// Elections, EL-6 (0.23.0): the second step before every action that sends e-mail, opens or closes voting, counts, declares, cancels or postpones; the page-wide in-flight guard;
// saved-but-not-reloaded; focus; every list searchable and paged; state that resets on a switch; ballot secrecy; roles; and a planted variant for each guard (falsifiability).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { EL } from "../src/election-messages";
import { AGENT, CO, DEFAULT_POSTS, OBSERVER, RO, asMember, at, base, closeAndCount, draft, emailOf, nominate, notice, standardVotes, staffUrl, toFinal, toVoting, voterUrl, type World } from "./elections-world";
import { SIGNERS, afterWindow, answer, counted, declare, links, one } from "./election-signing-world";
import { ELECTION_JS, posts, runElection, st, stepOpen, type P } from "./election-page-run";

const q = (w: { h: World["h"] }, sql: string, ...a: unknown[]) => w.h.raw.query(sql).all(...(a as never[])) as any[];
const status = (w: World) => q(w, "SELECT status FROM el_elections WHERE id = ?", w.eid)[0].status as string;
const staffPage = (w: World, jar = w.jar, extra: Record<string, unknown> = {}) => runElection(w.h, jar, { hash: `#/${w.sid}/${w.eid}`, ...extra });
const officialPage = async (w: World, email: string, extra: Record<string, unknown> = {}) => runElection(w.h, await asMember(w, email), { hash: `#/v/${w.slug}/${w.eid}`, ...extra });
const mk = async (o: { mode?: string; voters?: number } = {}) => draft(await base({ voters: o.voters ?? 8 }), { mode: o.mode });
async function readyForFinal(w: World) {
  expect((await notice(w)).status).toBe(200);
  w.h.clock.now = at("2026-11-12T11:00");
  for (let p = 0; p < DEFAULT_POSTS.length; p++) for (const who of DEFAULT_POSTS[p]!.run) expect((await nominate(w, who, p)).status).toBe(201);
  w.h.clock.now = at("2026-11-13T10:00");
  const ro = await asMember(w, RO), list = await w.h.call("GET", voterUrl(w, "/nominations"), undefined, ro);
  for (const n of list.json.nominations as any[]) { expect((await w.h.call("POST", voterUrl(w, `/nominations/${n.id}/decide`), { decision: "accepted" }, ro)).status).toBe(200); w.cand[n.name.split(" ")[0]] = n.id; }
  w.h.clock.now = at("2026-11-15T19:00");
}
async function closedBox(w: World) { await toVoting(w); await standardVotes(w); w.h.clock.now = at("2026-11-20T18:05"); expect((await w.h.call("GET", staffUrl(w), undefined, w.jar)).json.status).toBe("closed"); }
const TITLE = "Committee election 2027";

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------- the second step
interface Case { name: string; kind: string; step: string; go: string; setup: () => Promise<{ w: World; page: (w: World) => Promise<P>; fill?: Record<string, string> }>; url: RegExp; changed: (w: World) => string; before: string }
const CASES: Case[] = [
  { name: "notice", kind: "notice", step: "notice", go: "notice-go", url: /\/notice$/, before: "draft", changed: status, setup: async () => ({ w: await mk(), page: (w) => staffPage(w) }) },
  { name: "final list", kind: "final", step: "final", go: "final-go", url: /\/candidates\/final$/, before: "notice", changed: status, setup: async () => { const w = await mk(); await readyForFinal(w); return { w, page: (x) => staffPage(x) }; } },
  { name: "open voting", kind: "open", step: "voting", go: "open-go", url: /\/open$/, before: "candidates_final", changed: status, setup: async () => { const w = await mk(); await toFinal(w); w.h.clock.now = at("2026-11-20T09:30"); w.jar = await w.h.staff(w.organizer); return { w, page: (x) => staffPage(x) }; } },
  { name: "close voting early", kind: "close", step: "voting", go: "close-go", url: /\/close$/, before: "voting", changed: status, setup: async () => { const w = await mk(); await toVoting(w); return { w, page: (x) => staffPage(x), fill: { "cl-reason": "The count has to start early." } }; } },
  { name: "make the voting time longer", kind: "extend", step: "voting", go: "extend-go", url: /\/extend$/, before: "18:00", changed: (w) => String(q(w, "SELECT voting_close_at AS t FROM el_elections")[0].t === at("2026-11-20T18:00") ? "18:00" : "later"), setup: async () => { const w = await mk(); await toVoting(w); return { w, page: (x) => staffPage(x), fill: { "ex-until": "2026-11-20T20:00", "ex-reason": "Many people could not come." } }; } },
  { name: "a paper ballot", kind: "paper", step: "voting", go: "pp-go-", url: /\/paper\/issue$/, before: "0", changed: (w) => String(q(w, "SELECT COUNT(*) AS n FROM el_voted WHERE channel = 'paper'")[0].n), setup: async () => { const w = await mk({ mode: "in_person" }); await toVoting(w); return { w, page: (x) => officialPage(x, AGENT), fill: { "v-find": "A-101" } }; } },
  { name: "count", kind: "count", step: "count", go: "count-go", url: /\/count$/, before: "closed", changed: status, setup: async () => { const w = await mk(); await closedBox(w); return { w, page: (x) => officialPage(x, RO) }; } },
  { name: "declare", kind: "declare", step: "declare", go: "declare-go", url: /\/declare$/, before: "counted", changed: status, setup: async () => { const w = await counted(); afterWindow(w); return { w, page: (x) => officialPage(x, RO) }; } },
  { name: "cancel", kind: "cancel", step: "setup", go: "cancel-go", url: /\/cancel$/, before: "draft", changed: (w) => (q(w, "SELECT cancelled_at AS c FROM el_elections")[0].c ? "cancelled" : "draft"), setup: async () => ({ w: await mk(), page: (w) => staffPage(w), fill: { "cx-reason": "The date has to be decided again." } }) },
  { name: "postpone", kind: "postpone", step: "setup", go: "postpone-go", url: /\/postpone$/, before: "18:00", changed: (w) => (q(w, "SELECT voting_close_at AS t FROM el_elections")[0].t === at("2026-11-20T18:00") ? "18:00" : "later"), setup: async () => ({ w: await mk(), page: (w) => staffPage(w), fill: { "p-vc": "2026-11-21T18:00", "p-reason": "The hall is not free on that day." } }) },
  { name: "the signing rule", kind: "rule", step: "sign", go: "g-go", url: /\/signing-rule$/, before: "0", changed: (w) => String(q(w, "SELECT COUNT(*) AS n FROM el_sign_rules")[0].n), setup: async () => { const w = await counted(); return { w, page: (x) => staffPage(x), fill: { "g-emails": SIGNERS.join("\n"), "g-th": "2", "g-hrs": "48" } }; } },
];

describe("the second step, in the page", () => {
  for (const c of CASES) test(`${c.name}: a question that names the election and says it cannot be undone, a way back, focus on the button, one post only`, async () => {
    const { w, page, fill } = await c.setup();
    const p = await page(w); await stepOpen(p, c.step);
    for (const [k, v] of Object.entries(fill ?? {})) p.set(k, v);
    const go = c.kind === "paper" ? await (async () => { await p.press("v-find-go"); return "pp-go-" + (q(w, "SELECT id FROM publication_rows WHERE unit = 'A-101'")[0].id as number); })() : c.go;
    const base0 = posts(p).length, was = c.changed(w); expect(was).toBe(c.before);
    // asking changes nothing and posts nothing
    await p.press(go);
    const ask = p.must(c.kind + "-ask").textContent; expect(ask).toContain(TITLE); expect(ask).toContain("cannot be undone on this page");
    expect(posts(p).length).toBe(base0); expect(c.changed(w)).toBe(was); expect(p.focusLog.at(-1)).toBe(c.kind + "-yes"); // focus is on the button that confirms
    // Go back changes nothing, posts nothing and puts focus on the open step
    await p.press(c.kind + "-back"); expect(p.by(c.kind + "-ask")).toBeNull(); expect(posts(p).length).toBe(base0); expect(c.changed(w)).toBe(was); expect(p.focusLog.at(-1)).toBe("h-" + c.step);
    // asked again, then confirmed twice at the same moment: one post, one change
    for (const [k, v] of Object.entries(fill ?? {})) if (p.by(k)?.value !== v) p.set(k, v); // typed text came back after Go back (it survives a redraw); typed again only where the fake page needs it
    await p.press(go);
    const yes = p.must(c.kind + "-yes"); await Promise.all([p.fire(yes, "click"), p.fire(yes, "click")]);
    const sent = posts(p).filter((x) => c.url.test(x.url)); expect(sent.length).toBe(1);
    expect(c.changed(w)).not.toBe(was);
  }, 60_000);

  test("no page has a browser dialog, a tick box or an agree button, and nothing is stored", () => {
    for (const bad of [/\bconfirm\(/, /\balert\(/, /\bprompt\(/, /checkbox/i, /\bagree/i, /localStorage|sessionStorage|indexedDB|document\.cookie/, /innerHTML|outerHTML|insertAdjacentHTML|eval\(|new Function/, /https?:\/\//]) expect(bad.test(ELECTION_JS), String(bad)).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------- planted variants (falsifiability)
const variant = (pairs: Array<[string, string]>) => { let s = ELECTION_JS; for (const [a, b] of pairs) { if (!s.includes(a)) throw new Error("the page no longer contains: " + a); s = s.replace(a, b); } return s; };
const delay = <T>(ms: number, v?: T) => new Promise<T>((r) => setTimeout(() => r(v as T), ms));

// each scenario answers true when the page behaves as required; the real page must answer true and the variant with the guard taken out must answer false
const SCENARIOS: Record<string, { variant: Array<[string, string]>; run: (src: string | undefined) => Promise<boolean> }> = {
  "nothing is posted before the second step": {
    variant: [["    yes.addEventListener(\"click\", () => run(err, yes));", "    yes.addEventListener(\"click\", () => run(err, yes)); Promise.resolve().then(() => run(err, yes));"]],
    run: async (src) => { const w = await mk(); const p = await staffPage(w, w.jar, { src }); await stepOpen(p, "notice"); await p.press("notice-go"); return posts(p).length === 0 && status(w) === "draft"; },
  },
  "one action at a time (the in-flight guard)": {
    variant: [["    if (S.busy) return;\n    S.busy = true; root.setAttribute(\"aria-busy\", \"true\"); err.clear();", "    err.clear();"]],
    run: async (src) => { const w = await mk(); const p = await staffPage(w, w.jar, { src }); await stepOpen(p, "notice"); await p.press("notice-go"); const y = p.must("notice-yes"); await Promise.all([p.fire(y, "click"), p.fire(y, "click")]); return posts(p).filter((x) => /\/notice$/.test(x.url)).length === 1; },
  },
  "saved but not reloaded: it says so and draws no form": {
    variant: [["try { await reload(msg); } catch (e) { drawSaved(msg, e); }", "try { await reload(msg); } catch (e) { draw(); }"]],
    run: async (src) => {
      let fail = false; const w = await mk();
      const p = await staffPage(w, w.jar, { src, wrap: (m: string, u: string, r: { status: number; json: any }) => (fail && m === "GET" && /\/elections\/elc_[0-9a-f]+$/.test(u) ? { status: 500, json: { error: "The server is busy." } } : r) });
      await stepOpen(p, "notice"); await p.press("notice-go"); fail = true; await p.press("notice-yes"); fail = false;
      const said = /It was saved/.test(p.by("saved")?.textContent ?? "") && status(w) === "notice";
      return said && !p.by("notice-go") && !p.by("d-go") && !p.by("cancel-go") && !!p.by("reload-go");
    },
  },
  "focus goes to the confirming button": {
    variant: [["y.scrollIntoView({ block: \"nearest\" }); y.focus();", "y.scrollIntoView({ block: \"nearest\" });"]],
    run: async (src) => { const w = await mk(); const p = await staffPage(w, w.jar, { src }); await stepOpen(p, "notice"); await p.press("notice-go"); return p.focusLog.at(-1) === "notice-yes"; },
  },
  "no count is read while voting is on": {
    variant: [["if (roles.length && (d.status === \"counted\" || d.status === \"declared\")) {", "if (roles.length) {"]],
    run: async (src) => { const w = await mk(); await toVoting(w); const p = await officialPage(w, RO, { src }); return p.calls.filter((c) => c.method === "GET" && /\/count$/.test(c.url)).length === 0; },
  },
  "typed text never goes to another election": {
    variant: [["const resetElection = () => { S.gen++; S.ask = null; S.R = {}; S.drafts = {}; S.drawn = \"\";", "const resetElection = () => { S.gen++; S.ask = null; S.R = {};"], ["if (S.drawn !== scope) S.drafts = {};", "if (false) S.drafts = {};"]],
    run: async (src) => {
      const w = await mk(); const second = await w.h.call("POST", `/api/lists/${w.sid}/elections`, { title: "Second election", mode: "online", schedule: { nominationsOpen: "2026-12-12T10:00", nominationsClose: "2026-12-14T18:00", withdrawalClose: "2026-12-15T18:00", votingOpen: "2026-12-20T09:00", votingClose: "2026-12-20T18:00" }, posts: [{ title: "Chair", seats: 1 }] }, w.jar);
      const p = await runElection(w.h, w.jar, { hash: `#/${w.sid}/${w.eid}`, src }); await stepOpen(p, "setup");
      p.set("cx-reason", "Typed for the first election only."); await p.press("choose-other");
      await p.press("e-open-id").catch(() => {}); p.set("e-find", second.json.election.id); await p.press("e-find-go"); await p.press("e-open-id");
      await stepOpen(p, "setup");
      return p.by("cx-reason")?.value === "";
    },
  },
  "an old search answer is ignored": {
    variant: [["if (S.F !== f || f.gen !== gen || g !== S.gen) return; f.rows = j.people;", "if (S.F !== f) return; f.rows = j.people;"]],
    run: async (src) => {
      const w = await mk({ mode: "in_person" }); await toVoting(w);
      const p = await officialPage(w, AGENT, { src }); await stepOpen(p, "voting");
      const real = w.h.call; let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
      w.h.call = async (m, u, ...rest) => { if (/find=A-10$/.test(u)) await gate; return real(m, u, ...rest); };
      const click = (id: string) => { for (const f of p.must(id).listeners.click ?? []) f({ preventDefault() {} }); };
      try {
        p.set("v-find", "A-10"); click("v-find-go"); await delay(40);
        p.set("v-find", "A-108"); click("v-find-go"); await delay(80); // the second search is answered first
        release(); await delay(120); await p.settle();
      } finally { w.h.call = real; }
      const items = p.must("v-results").children.length; return items === 1 && p.must("v-results").textContent.includes("A-108");
    },
  },
};

describe("every guard is proved by a planted variant", () => {
  for (const [name, s] of Object.entries(SCENARIOS)) test(name, async () => {
    expect(await s.run(undefined)).toBe(true); // the page as it is
    expect(await s.run(variant(s.variant))).toBe(false); // the same scenario with the guard taken out
  }, 60_000);
});
