// TH-06: Back and Next draw the page again. These tests run the real page scripts in a very small browser, type, press the buttons, and read the fields back.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const src = (f: string) => readFileSync(new URL("../public/assets/" + f, import.meta.url), "utf8");

async function open(files: string[], pathname: string, answers: Record<string, unknown>) {
  class N { parent: any = null; }
  class T extends N { constructor(public data: string) { super(); } get textContent() { return this.data; } }
  class E extends N {
    children: any[] = []; attrs: Record<string, string> = {}; listeners: Record<string, Function[]> = {}; className = ""; value = ""; disabled = false; tagName = ""; files: unknown[] = []; dataset: Record<string, string> = {};
    get classList() { const s = this, list = () => s.className.split(" ").filter(Boolean); const put = (c: string, on: boolean) => { s.className = [...list().filter((x) => x !== c), ...(on ? [c] : [])].join(" "); }; return { add: (c: string) => put(c, true), remove: (c: string) => put(c, false), toggle: put, contains: (c: string) => list().includes(c) }; }
    get parentElement() { return this.parent; }
    setAttribute(k: string, v: string) { this.attrs[k] = v; } getAttribute(k: string) { return this.attrs[k]; }
    addEventListener(ev: string, fn: Function) { (this.listeners[ev] ||= []).push(fn); }
    append(...k: any[]) { for (const x of k) { const c = typeof x === "string" ? new T(x) : x; c.parent = this; this.children.push(c); } }
    replaceChildren(...k: any[]) { this.children = []; this.append(...k); }
    set textContent(t: string) { this.children = []; this.append(t); }
    get textContent(): string { return this.children.map((c) => c.textContent).join(""); }
    matches(sel: string) { return sel.split(",").includes(this.tagName); }
    querySelectorAll(sel: string) { return all(this).slice(1).filter((e) => e.matches(sel)); }
    remove() {} scrollIntoView() {} focus() {}
  }
  const all = (n: any, out: E[] = []): E[] => { if (n instanceof E) { out.push(n); n.children.forEach((c) => all(c, out)); } return out; };
  const make = (tag: string) => { const e = new E(); e.tagName = tag; return e; };
  const app = make("main"), who = make("div");
  const byId = (id: string) => (id === "app" ? app : id === "who" ? who : all(app).find((e) => e.attrs.id === id) ?? null);
  const fetchStub = async (url: string) => {
    const path = url.split("?")[0]!, body = path in answers ? answers[path] : {};
    return { ok: body !== 401, status: body === 401 ? 401 : 200, text: async () => JSON.stringify(body), json: async () => body };
  };
  const store = new Map<string, string>(), win: any = {};
  const g: any = {
    window: win, Element: E, Node: N, fetch: fetchStub, setTimeout: () => 0, clearTimeout: () => {}, matchMedia: () => ({ matches: false }), console,
    document: { createElement: make, createTextNode: (t: string) => new T(t), getElementById: byId, body: make("body") },
    location: { pathname, search: "", hash: "", hostname: "x", origin: "http://x" },
    sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
  };
  Object.assign(win, g);
  for (const f of ["ui.js", "steps.js", ...files]) new Function(...Object.keys(g), src(f))(...Object.values(g));
  const settle = () => new Promise((r) => setTimeout(r, 20));
  await settle();
  const field = (id: string) => { const e = byId(id) as E | null; if (!e) throw new Error("not on the page: " + id + "\n" + app.textContent.slice(0, 800)); return e; };
  const type = (id: string, value: string) => { const e = field(id); e.value = value; for (const ev of ["input", "change"]) for (const f of e.listeners[ev] ?? []) f({ target: e }); };
  /** press the Next or Back button under the step with this key */
  const press = async (step: string, which: "Next" | "Back") => {
    const b = all(field("step-" + step)).find((e) => e.tagName === "button" && (e.attrs["aria-label"] ?? "").startsWith(which + ":"));
    if (!b) throw new Error(`no ${which} button under ${step}`);
    for (const f of b.listeners.click ?? []) await f({});
    await settle();
  };
  /** press the button with these words, anywhere on the page or in the signed-in bar */
  const click = async (words: string) => {
    const b = [...all(who), ...all(app)].find((e) => e.tagName === "button" && e.textContent === words);
    if (!b) throw new Error("no button: " + words);
    for (const f of b.listeners.click ?? []) await f({ target: b });
    await settle();
  };
  const labelled = (label: string) => { const e = all(app).find((x) => x.attrs["aria-label"] === label); if (!e) throw new Error("not on the page: " + label); return e; };
  const change = async (id: string, value: string) => { const e = field(id); e.value = value; for (const f of e.listeners.change ?? []) await f({ target: e }); await settle(); };
  return { field, type, press, click, labelled, change };
}

describe("Back and Next keep what was typed", () => {
  test("attendance: the upload rows, list name and file, and the new session form", async () => {
    const p = await open(["attendance.js"], "/attendance/", {
      "/api/attendance/lists": { email: "org@example.com", countries: ["United States"], lists: [{ id: "soc_1", name: "Sample", role: "organizer", kind: "sheet", link: "/attend/x" }] },
      "/api/lists/soc_1/attendance/sessions": { sessions: [] },
    });
    p.type("st", "Annual meeting"); p.type("sp", "Hall");
    await p.press("sessions", "Back"); // to Step 1
    p.type("ut", "Block B"); p.type("ux", "B-1, Sample Person, b1@example.com");
    const file = p.field("ufile"); file.files = ["chosen.csv"];
    await p.press("list", "Next"); await p.press("sessions", "Back");
    expect(p.field("ut").value).toBe("Block B");
    expect(p.field("ux").value).toBe("B-1, Sample Person, b1@example.com");
    expect(p.field("ufile").files).toEqual(["chosen.csv"]);
    await p.press("list", "Next");
    expect(p.field("st").value).toBe("Annual meeting");
    expect(p.field("sp").value).toBe("Hall");
  });

  test("voter sign-in: an e-mail address typed and not yet sent", async () => {
    const p = await open(["voter.js"], "/v/0123456789abcdef", {
      "/api/v/0123456789abcdef": { name: "Sample", kind: "HOA", rule: { blurb: "", capacities: ["Owner"] }, enrolOpen: true, shown: null },
      "/api/v/0123456789abcdef/me": 401,
    });
    p.type("em", "voter@example.com");
    await p.press("signin", "Next"); await p.press("list", "Back");
    expect(p.field("em").value).toBe("voter@example.com");
  });

  test("voter documents: the chosen file and its type", async () => {
    const record = { id: "r1", unit: "A-1", name: "Sample Person", capacity: "Owner", status: "draft", docs: [], canEdit: true, mobile: "", email: "v@example.com", proxyFor: "", timeline: [], next: "" };
    const p = await open(["voter.js"], "/v/0123456789abcdef", {
      "/api/v/0123456789abcdef": { name: "Sample", kind: "HOA", rule: { blurb: "", capacities: ["Owner"] }, enrolOpen: true, shown: null },
      "/api/v/0123456789abcdef/me": { email: "v@example.com", records: [record] },
    });
    await p.press("confirm", "Next"); await p.press("details", "Next"); // Step 5, documents
    p.type("dt-docs", "Others"); p.field("fl-docs").files = ["deed.pdf"];
    await p.press("docs", "Next"); await p.press("status", "Back");
    expect(p.field("dt-docs").value).toBe("Others");
    expect(p.field("fl-docs").files).toEqual(["deed.pdf"]);
  });

  test("organizer team: a co-organizer address typed and not yet added", async () => {
    const p = await open(["organizer.js", "organizer-work.js"], "/", {
      "/api/me": { email: "org@example.com", lists: [{ id: "soc_1", name: "Sample" }], rules: [] },
      "/api/lists/soc_1": { role: "organizer", list: { name: "Sample", kind: "HOA", ruleCode: "x", phase: "open", link: "/v/x" }, rules: [], steps: { done: { setup: true, share: true }, current: "team" }, counts: {}, team: { hostsUsed: 0, max: 10 }, checks: {}, publications: [] },
      "/api/lists/soc_1/team": { team: [], hostsUsed: 0, max: 10 },
    });
    p.type("he", "helper@example.com");
    await p.press("team", "Next"); await p.press("review", "Back");
    expect(p.field("he").value).toBe("helper@example.com");
  });
});

describe("nothing of one person or list is left for the next", () => {
  test("voter, attendance: the sign-in box is empty after sign out", async () => {
    const v = await open(["voter.js"], "/v/0123456789abcdef", {
      "/api/v/0123456789abcdef": { name: "Sample", kind: "HOA", rule: { blurb: "", capacities: ["Owner"] }, enrolOpen: true, shown: null },
      "/api/v/0123456789abcdef/me": 401,
    });
    v.type("em", "first@example.com"); // the address typed to sign in is held by the page
    const a = await open(["voter.js"], "/v/0123456789abcdef", {
      "/api/v/0123456789abcdef": { name: "Sample", kind: "HOA", rule: { blurb: "", capacities: ["Owner"] }, enrolOpen: true, shown: null },
      "/api/v/0123456789abcdef/me": { email: "first@example.com", records: [] },
    });
    await a.click("Sign out");
    expect(a.field("em").value).toBe("");
    const t = await open(["attendance.js"], "/attendance/", {
      "/api/attendance/lists": { email: "org@example.com", countries: ["United States"], lists: [] },
    });
    await t.click("Sign out");
    expect(t.field("em").value).toBe("");
  });

  test("organizer: the unit look-up and the typed confirm word do not follow to another list", async () => {
    const ov = (name: string, current: string) => ({ role: "organizer", now: 0, list: { name, kind: "HOA", ruleCode: "x", phase: "open", link: "/v/x" }, rules: [], steps: { done: { setup: true, share: true }, current }, counts: {}, team: { hostsUsed: 0, max: 10 }, checks: { onList: 1, errors: 0, canFreeze: true }, publications: [] });
    const checks = { onList: 1, notIncluded: 0, summary: { units: 1, authorized: 1, canVote: 1 }, flats: [], lookup: [], issues: [], weights: [] };
    for (const [step, read] of [["checks", (p: any) => p.labelled("Look up a unit")], ["frozen", (p: any) => p.field("ft")]] as const) {
      const p = await open(["organizer.js", "organizer-work.js"], "/", {
        "/api/me": { email: "org@example.com", lists: [{ id: "soc_1", name: "One" }, { id: "soc_2", name: "Two" }], rules: [] },
        "/api/lists/soc_1": ov("One", step), "/api/lists/soc_2": ov("Two", step),
        "/api/lists/soc_1/checks": checks, "/api/lists/soc_2/checks": checks,
      });
      const box = read(p); box.value = "A-101"; for (const f of box.listeners.input ?? []) f({ target: box });
      await p.change("sw", "soc_2");
      expect(read(p).value).toBe("");
    }
  });
});
