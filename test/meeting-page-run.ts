// A very small browser for the Meetings page tests: enough of the DOM for ui.js, steps.js and meeting.js to run, so the page is really drawn and really answers.
// Every call the page makes goes to the real handler (real migrations on SQLite, the harness's fixed clock) with the cookie jar of the person who is signed in.
import { readFileSync } from "node:fs";
import type { Harness } from "./harness";
export const PAGE_JS = readFileSync("public/assets/meeting.js", "utf8");
const ui = readFileSync("public/assets/ui.js", "utf8"), steps = readFileSync("public/assets/steps.js", "utf8");
type Reply = { status: number; json: any };
export async function runMeeting(h: Harness, jar: any, o: { hash?: string; src?: string; wrap?: (method: string, url: string, r: Reply) => Reply } = {}) {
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
  const calls: { method: string; url: string; body: any }[] = [];
  let pending = 0;
  const fetchStub = async (url: string, init: any) => {
    const b = init?.body ? JSON.parse(init.body) : undefined; calls.push({ method: init?.method ?? "GET", url, body: b }); pending++;
    let r: Reply = await h.call(init?.method ?? "GET", url, b, jar).then((x) => ({ status: x.status, json: x.json })).finally(() => pending--);
    if (o.wrap) r = o.wrap(init?.method ?? "GET", url, r);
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
  const set = (id: string, v: string) => { must(id).value = v; };
  /** type into the fields, then send the form that holds the button (or press the button) */
  const press = async (id: string) => { const b = must(id); const form = all(app).find((e) => e.tagName === "form" && all(e).includes(b)); if (form && b.attrs.type === "submit") await fire(form, "submit"); else await fire(b, "click"); };
  const step = (key: string) => by("step-" + key)?.textContent ?? "";
  return { app, focusLog, body: doc.body, all: () => all(app), calls, by, must, set, press, fire, settle, step, text: () => app.textContent };
}
