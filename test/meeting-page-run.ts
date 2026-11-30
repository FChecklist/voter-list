// A very small browser for the Meetings page tests: enough of the DOM for ui.js, steps.js and meeting.js to run, so the page is really drawn and really answers.
// Every call the page makes goes to the real handler (real migrations on SQLite, the harness's fixed clock) with the cookie jar of the person who is signed in.
import { readFileSync } from "node:fs";
import type { Harness } from "./harness";
export const PAGE_JS = readFileSync("public/assets/meeting.js", "utf8");
const ui = readFileSync("public/assets/ui.js", "utf8"), steps = readFileSync("public/assets/steps.js", "utf8");
type Reply = { status: number; json: any };
export async function runMeeting(h: Harness, jar: any, o: { hash?: string; src?: string; wrap?: (method: string, url: string, r: Reply) => Reply; httpCache?: boolean; onKey?: never; gate?: (method: string, url: string) => Promise<void> | void } = {}) {
  const focusLog: string[] = [];
  class N { parent: any = null; }
  class T extends N { constructor(public data: string) { super(); } get textContent() { return this.data; } }
  class E extends N {
    children: N[] = []; attrs: Record<string, string> = {}; listeners: Record<string, Function[]> = {}; className = ""; value = ""; disabled = false; tagName = "";
    get classList() { const s = this; return { add: (c: string) => { s.className = [...new Set((s.className + " " + c).split(" ").filter(Boolean))].join(" "); }, remove: (c: string) => { s.className = s.className.split(" ").filter((x) => x && x !== c).join(" "); }, contains: (c: string) => s.className.split(" ").includes(c) }; }
    setAttribute(k: string, v: string) { this.attrs[k] = v; } getAttribute(k: string) { return this.attrs[k]; } hasAttribute(k: string) { return k in this.attrs; }
    addEventListener(ev: string, fn: Function) { (this.listeners[ev] ||= []).push(fn); }
    append(...k: any[]) { for (const x of k) { const c = typeof x === "string" ? new T(x) : x; c.parent = this; this.children.push(c); } }
    after() {} replaceChildren(...k: any[]) { this.children = []; this.append(...k); }
    set textContent(t: string) { this.children = []; this.append(new T(t)); }
    get textContent(): string { return this.children.map((c: any) => c.textContent).join(""); }
    remove() {} scrollIntoView() {} focus() { focusLog.push(this.attrs.id ?? ""); } closest() { return null; }
  }
  const make = (tag: string) => { const e = new E(); e.tagName = tag; return e; };
  const all = (n: any, out: E[] = []): E[] => { if (n instanceof E) { out.push(n); n.children.forEach((c) => all(c, out)); } return out; };
  const app = make("main"), who = make("div");
  const find = (id: string) => (id === "app" ? app : id === "who" ? who : all(app).find((e) => e.attrs.id === id) ?? null);
  const doc = { createElement: make, createTextNode: (t: string) => new T(t), getElementById: find, body: make("body") };
  const httpCache = new Map<string, { r: Reply; until: number }>(), cacheHits: string[] = [];
  const calls: { method: string; url: string; body: any; cache?: string }[] = [];
  let pending = 0;
  const fetchStub = async (url: string, init: any) => {
    const b = init?.body ? JSON.parse(init.body) : undefined; calls.push({ method: init?.method ?? "GET", url, body: b, cache: init?.cache }); pending++;
    const method = init?.method ?? "GET";
    if (o.gate) { try { await o.gate(method, url); } catch (e) { pending--; throw e; } } // a test may hold a request open here (or throw to drop the connection); nothing has reached the handler yet
    // A small HTTP cache like the browser's: a GET answered with "Cache-Control: public, max-age=N" is kept for N seconds of the harness clock and served again, unless the request says cache: "no-store".
    // (A write clears nothing: the browser does not know that a POST changed what a GET shows.) Turn it off with httpCache: false.
    const key = method === "GET" && o.httpCache !== false && init?.cache !== "no-store" ? url : null, hit = key ? httpCache.get(key) : undefined;
    if (hit && hit.until > h.clock.now) { cacheHits.push(url); pending--; return { ok: hit.r.status < 400, status: hit.r.status, text: async () => JSON.stringify(hit.r.json) }; }
    const x = await h.call(method, url, b, jar).finally(() => pending--);
    let r: Reply = { status: x.status, json: x.json };
    const cc = x.headers.get("cache-control") ?? "", ma = /(?:^|,\s*)max-age=(\d+)/.exec(cc);
    if (method === "GET" && o.httpCache !== false && x.status === 200 && /\bpublic\b/.test(cc) && ma) httpCache.set(url, { r, until: h.clock.now + Number(ma[1]) * 1000 });
    if (o.wrap) r = o.wrap(method, url, r);
    return { ok: r.status < 400, status: r.status, text: async () => JSON.stringify(r.json) };
  };
  const win: any = {};
  const g: any = { window: win, document: doc, Element: E, Node: N, location: { pathname: "/meeting/", search: "", hash: o.hash ?? "", hostname: "x" }, fetch: fetchStub, setTimeout: () => 0, matchMedia: () => ({ matches: false }), console };
  Object.assign(win, g);
  for (const src of [ui, steps, o.src ?? PAGE_JS]) new Function(...Object.keys(g), src)(...Object.values(g));
  const settle = async () => { await new Promise((r) => setTimeout(r, 15)); while (pending > 0) await new Promise((r) => setTimeout(r, 10)); await new Promise((r) => setTimeout(r, 15)); };
  await settle();
  const by = (id: string) => find(id) as E | null;
  const must = (id: string) => { const e = by(id); if (!e) throw new Error("not on the page: " + id + "\n" + app.textContent.slice(0, 1500)); return e; };
  const fire = async (e: E, ev: string) => { for (const f of e.listeners[ev] ?? []) await f({ preventDefault() {} }); await settle(); };
  /** A key pressed on an element: the keydown handlers run, and a button that nobody called preventDefault on is then pressed (Enter), as in a browser. */
  const key = async (e: E, k: string, repeat = false) => { let stopped = false; for (const f of e.listeners.keydown ?? []) await f({ key: k, repeat, preventDefault() { stopped = true; } }); if (!stopped && k === "Enter" && e.tagName === "button" && !e.disabled) await fire(e, "click"); else await settle(); return stopped; };
  const set = (id: string, v: string) => { must(id).value = v; };
  /** type into the fields, then send the form that holds the button (or press the button) */
  const press = async (id: string) => { const b = must(id); const form = all(app).find((e) => e.tagName === "form" && all(e).includes(b)); if (form && b.attrs.type === "submit") await fire(form, "submit"); else await fire(b, "click"); };
  const step = (key: string) => by("step-" + key)?.textContent ?? "";
  return { app, focusLog, cacheHits, body: doc.body, all: () => all(app), calls, by, must, set, press, fire, key, settle, step, text: () => app.textContent };
}
