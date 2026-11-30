// A very small page for the signer-page tests: enough of the browser for ui.js, steps.js and sign.js to run, so the page is really drawn and really answers. (The same function as in test/meeting-signing-page.test.ts, for the election signing tests.)
import { readFileSync } from "node:fs";
const js = readFileSync("public/assets/sign.js", "utf8"), ui = readFileSync("public/assets/ui.js", "utf8"), steps = readFileSync("public/assets/steps.js", "utf8");
export async function runPage(search: string, pathname: string, reply: (url: string, body: any) => Promise<{ status: number; json: any }>, extra: Record<string, any> = {}) {
  class N { parent: any = null; }
  class T extends N { constructor(public data: string) { super(); } get textContent() { return this.data; } }
  class E extends N {
    children: N[] = []; attrs: Record<string, string> = {}; listeners: Record<string, Function[]> = {}; className = ""; value = ""; disabled = false; tagName = "";
    get classList() { const s = this; return { add: (c: string) => { s.className = [...new Set((s.className + " " + c).split(" ").filter(Boolean))].join(" "); }, remove: (c: string) => { s.className = s.className.split(" ").filter((x) => x && x !== c).join(" "); }, contains: (c: string) => s.className.split(" ").includes(c) }; }
    setAttribute(k: string, v: string) { this.attrs[k] = v; } getAttribute(k: string) { return this.attrs[k]; } hasAttribute(k: string) { return k in this.attrs; }
    addEventListener(ev: string, fn: Function) { (this.listeners[ev] ||= []).push(fn); }
    append(...k: any[]) { for (const c of k) { c.parent = this; this.children.push(c); } }
    replaceChildren(...k: any[]) { this.children = []; this.append(...k); }
    set textContent(t: string) { this.children = []; this.append(new T(t)); }
    get textContent(): string { return this.children.map((c: any) => c.textContent).join(""); }
    remove() {} scrollIntoView() {} focus() {} closest() { return null; }
  }
  const make = (tag: string) => { const e = new E(); e.tagName = tag; return e; };
  const all = (n: any, out: E[] = []): E[] => { if (n instanceof E) { out.push(n); n.children.forEach((c) => all(c, out)); } return out; };
  const app = make("main"), who = make("div");
  const doc = { createElement: make, createTextNode: (t: string) => new T(t), getElementById: (id: string) => (id === "app" ? app : id === "who" ? who : null), body: make("body") };
  const calls: { url: string; body: any; headers: any }[] = [];
  let pending = 0;
  const fetchStub = async (url: string, init: any) => { const b = init?.body ? JSON.parse(init.body) : undefined; calls.push({ url, body: b, headers: init?.headers }); pending++; const r = await reply(url, b).finally(() => pending--); return { ok: r.status < 400, status: r.status, text: async () => JSON.stringify(r.json) }; };
  const win: any = {};
  const g: any = { window: win, document: doc, Element: E, Node: N, location: { pathname, search, hostname: "x" }, fetch: fetchStub, setTimeout: () => 0, matchMedia: () => ({ matches: false }), console, ...extra };
  Object.assign(win, g);
  for (const src of [ui, steps, js]) new Function(...Object.keys(g), src)(...Object.values(g));
  const settle = async () => { await new Promise((r) => setTimeout(r, 25)); while (pending > 0) await new Promise((r) => setTimeout(r, 10)); await new Promise((r) => setTimeout(r, 25)); };
  await settle();
  const by = (id: string) => all(app).find((e) => e.attrs.id === id)!;
  const fire = async (e: E, ev: string) => { for (const f of e.listeners[ev] ?? []) await f({ preventDefault() {} }); await settle(); };
  return { app, all: () => all(app), calls, by, fire, form: () => all(app).find((e) => e.tagName === "form")! };
}
