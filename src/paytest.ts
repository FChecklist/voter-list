// Project TOWNHALL (voter-list). Change CHG-TOWNHALL-20261228-PAYTEST, 28 Dec 2026.
// Purpose: the owner's temporary Rs 1 / US$ 1 payment test on the Townhall console, one test each for the Voter List, meeting attendance and election attendance.
// OFF unless PAYTEST_ENABLED is exactly "1", and only the signed-in owner (PAYTEST_OWNER_EMAIL) may run it. It changes no price, order or list of this product.
// The money goes the same way as on the other consoles:
//   this console -> Moneypenny (game_pay quote, start, confirm; product "townhall", item "rs1_test", 100 credits) -> IT Services by Rajat Agarwal -> Razorpay
// Settings (names only; set by the owner): PAYTEST_ENABLED, PAYTEST_OWNER_EMAIL, MNP_URL, MNP_KEY, MNP_SECRET.
import { sessionFrom } from "./auth";
import type { Env } from "./db";

export type PaytestEnv = Env & { PAYTEST_ENABLED?: string; PAYTEST_OWNER_EMAIL?: string; MNP_URL?: string; MNP_KEY?: string; MNP_SECRET?: string };

export const PRODUCT = "townhall", ITEM = "rs1_test", CREDITS = 100, AMOUNT_MINOR = 100;
export const MODULES = { VL: "Voter List", AM: "Attendance - meetings", AE: "Attendance - elections" } as const;
const PAYFRAME = "https://itservices-rajat-agarwal.pages.dev";
const NAMES = ["Price check (quote)", "Order created", "Payment window", "Credit added", "Credit spent on the test item", "Balance back to 0", "Razorpay webhook received"];
const REF = /^TWPT-(VL|AM|AE)-(INR|USD)-([0-9a-f]{12})$/;

type Fetch = typeof fetch;
type Answer = { status: number; body: any } | null;
type Cur = "INR" | "USD";

const te = new TextEncoder();
const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b as ArrayBuffer)].map((x) => x.toString(16).padStart(2, "0")).join("");
const rand = (n: number) => hex(crypto.getRandomValues(new Uint8Array(n)));
const sha = async (s: string) => hex(await crypto.subtle.digest("SHA-256", te.encode(s)));

/** Signed call to Moneypenny (time, one-time number, method, path, body hash, idempotency key). null = no answer. */
async function mnpCall(env: PaytestEnv, doFetch: Fetch, method: "GET" | "POST", path: string, body?: unknown): Promise<Answer> {
  const text = method === "GET" ? "" : JSON.stringify(body);
  const ts = String(Date.now()), nonce = rand(12), idem = method === "GET" ? "" : rand(24);
  const key = await crypto.subtle.importKey("raw", te.encode(env.MNP_SECRET!), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = hex(await crypto.subtle.sign("HMAC", key, te.encode([ts, nonce, method, path, await sha(text), idem].join("\n"))));
  try {
    const r = await doFetch(env.MNP_URL!.replace(/\/+$/, "") + path, { method, signal: AbortSignal.timeout(10_000), headers: { "content-type": "application/json", "x-mnp-key": env.MNP_KEY!, "x-mnp-timestamp": ts, "x-mnp-nonce": nonce, "x-mnp-signature": sig, ...(idem ? { "idempotency-key": idem } : {}) }, ...(method === "GET" ? {} : { body: text }) });
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch { return null; }
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
const step = (n: number, pass: boolean, detail: string) => ({ n, result: pass ? "PASS" : "FAIL", detail });
const why = (a: Answer) => (a ? `Moneypenny answered ${a.status}${a.body?.error?.code ? ` (${a.body.error.code})` : ""}.` : "Moneypenny did not answer.");
const good = (a: Answer): a is { status: number; body: any } => !!a && a.status === 200 && a.body?.ok === true;

/** A new address for every run (name+tag@domain): each test starts with no credits, and mail still reaches the owner. */
export function testEmail(owner: string, run: string): string | null {
  const at = owner.lastIndexOf("@");
  if (at < 1) return null;
  const tag = `+pt-${run}`;
  return `${owner.slice(0, at).split("+")[0]!.slice(0, 64 - tag.length)}${tag}${owner.slice(at)}`.toLowerCase();
}

/** The owner's e-mail when the request carries the owner's own sign-in, else null. */
async function ownerOf(request: Request, env: PaytestEnv, now: number): Promise<string | null> {
  const want = String(env.PAYTEST_OWNER_EMAIL ?? "").trim().toLowerCase();
  if (!want) return null;
  const token = /(?:^|;\s*)vl=([^;]+)/.exec(request.headers.get("cookie") ?? "")?.[1] ?? null;
  const s = await sessionFrom(env, token, now);
  return s && s.kind === "staff" && s.email.toLowerCase() === want ? want : null;
}

export async function handleApi(request: Request, env: PaytestEnv, path: string, now = Date.now(), doFetch: Fetch = fetch): Promise<Response> {
  const nothing = () => json(404, { ok: false, message: "There is nothing at this address." });
  if (env.PAYTEST_ENABLED !== "1" || request.method !== "POST") return nothing();
  const origin = request.headers.get("origin");
  if (request.headers.get("x-vl") !== "1" || (origin && origin !== new URL(request.url).origin)) return json(403, { ok: false, message: "This request did not come from the test page." });
  const owner = await ownerOf(request, env, now);
  if (!owner) return json(404, { ok: false, message: "Sign in to the console as the owner first." });
  if (!env.MNP_URL || !env.MNP_KEY || !env.MNP_SECRET) return json(503, { ok: false, message: "The test is not fully set up: a setting is missing." });
  const b = (await request.json().catch(() => null)) as Record<string, any> | null;
  if (!b || typeof b !== "object") return json(400, { ok: false, message: "The request is not complete." });

  // The browser only chooses the module and the currency; product, item, amount and e-mail are fixed here.
  let mod: string, cur: Cur, run: string;
  if (path === "quote") {
    if (!(typeof b.module === "string" && Object.hasOwn(MODULES, b.module)) || (b.currency !== "INR" && b.currency !== "USD")) return json(400, { ok: false, message: "Choose a product and Rs 1 or US$ 1." });
    mod = b.module; cur = b.currency; run = rand(6);
  } else {
    const m = REF.exec(String(b.ref ?? ""));
    if (!m) return json(400, { ok: false, message: "That is not a payment test reference." });
    mod = m[1]!; cur = m[2] as Cur; run = m[3]!;
  }
  const ref = `TWPT-${mod}-${cur}-${run}`;
  const email = testEmail(owner, run)!;
  const quote = () => mnpCall(env, doFetch, "GET", `/v1/game_pay/quote?${new URLSearchParams({ order_ref: ref, product: PRODUCT, item: ITEM, email, currency: cur })}`);
  const quoteStep = (a: Answer) => {
    if (!good(a)) return step(1, false, why(a));
    const q = a.body, buy = q.to_buy;
    const pass = q.balance === 0 && q.cost_credits === CREDITS && buy?.credits === CREDITS && buy?.amount_minor === AMOUNT_MINOR && buy?.currency === cur;
    return step(1, pass, pass ? `No credits yet; ${CREDITS} credits to buy for ${cur} 1.00.` : `Expected no credits and ${CREDITS} credits for ${cur} 1.00; got balance ${q.balance}, to buy ${buy?.credits ?? "nothing"} for ${buy?.amount_minor ?? "-"} (minor units).`);
  };

  if (path === "quote") return json(200, { ok: true, ref, steps: [quoteStep(await quote())] });
  if (path === "start") {
    const before = quoteStep(await quote()); // asked again: no order unless the price is exactly the test price
    if (before.result !== "PASS") return json(200, { ok: true, steps: [before] });
    const a = await mnpCall(env, doFetch, "POST", "/v1/game_pay/start", { order_ref: ref, product: PRODUCT, item: ITEM, email, credits: CREDITS, currency: cur });
    const f = good(a) ? a.body.order?.payframe : null;
    const pass = !!f && typeof f.key === "string" && typeof f.order_id === "string" && f.amount === AMOUNT_MINOR && f.currency === cur;
    if (!pass) return json(200, { ok: true, steps: [step(2, false, good(a) ? "No payment window for the test amount." : why(a))] });
    return json(200, { ok: true, steps: [step(2, true, `Razorpay order for ${cur} 1.00.`)], frame: { url: PAYFRAME + "/payframe/", origin: PAYFRAME, orderId: f.order_id, opts: { key: f.key, order_id: f.order_id, amount: f.amount, currency: f.currency, name: "Townhall Records", description: `Payment test: ${MODULES[mod as keyof typeof MODULES]}`, prefill: { email } } } });
  }
  const r = b.resp ?? {};
  const ids = [r.razorpay_order_id, r.razorpay_payment_id, r.razorpay_signature];
  if (!ids.every((x) => typeof x === "string" && x.length > 0 && x.length <= 200)) return json(400, { ok: false, message: "The payment window's answer is incomplete." });
  const resp = { razorpay_order_id: ids[0], razorpay_payment_id: ids[1], razorpay_signature: ids[2] };
  if (path === "confirm") {
    const c = await mnpCall(env, doFetch, "POST", "/v1/game_pay/confirm", { order_ref: ref, ...resp });
    const st = await mnpCall(env, doFetch, "GET", `/v1/game_pay/status?order_ref=${ref}`);
    const s = good(st) ? st.body : null, o = s?.order;
    const credited = o?.status === "paid" && o.credits === CREDITS && o.amount_minor === AMOUNT_MINOR && o.currency === cur;
    const spent = credited && s.paid === true && !!s.hold_id;
    const after = await quote();
    const zero = good(after) && after.body.balance === 0;
    return json(200, { ok: true, steps: [
      step(4, credited, credited ? `${CREDITS} credits added.` : s ? `Order ${o?.status ?? "missing"}${s.reason ? ` (${s.reason})` : ""}.` : why(c)),
      step(5, spent, spent ? "Spent; the test item is paid." : "Not spent."),
      step(6, spent && zero, !spent ? "Not counted: an earlier step failed." : zero ? "Balance 0." : good(after) ? `Balance ${after.body.balance}.` : why(after)),
    ] });
  }
  if (path === "webhook") {
    let w: any = null, status = 0;
    try { const x = await doFetch(PAYFRAME + "/api/pay/webhook-seen", { method: "POST", signal: AbortSignal.timeout(8000), headers: { "content-type": "application/json" }, body: JSON.stringify(resp) }); status = x.status; w = await x.json().catch(() => null); }
    catch { /* reported below */ }
    if (status !== 200 || w?.ok !== true) return json(200, { ok: true, steps: [{ n: 7, result: "CHECK BY HAND", detail: `IT Services could not be asked (${status || "no answer"}). Check the webhook log in the Razorpay dashboard.` }] });
    return json(200, { ok: true, steps: [step(7, w.received === true, w.received ? `Received: ${(w.events ?? []).join(", ")}.` : w.badSignature ? "A webhook arrived but its signature did not match: check the webhook secret." : "No webhook yet. Wait a minute and check again.")] });
  }
  return nothing();
}

/** The page's own script, served as /paytest/app.js so the page needs no inline script. */
function screen(NAMES: string[]) {
  const d = (globalThis as any).document, win = globalThis as any;
  const $ = (id: string) => d.getElementById(id);
  let done: any = null;
  const items = NAMES.map((n) => { const li = d.createElement("li"); li.textContent = "- " + n; $("steps").append(li); return li; });
  const show = (list: any[]) => (list || []).forEach((s) => { items[s.n - 1].textContent = s.result + " " + NAMES[s.n - 1] + ". " + s.detail; });
  const ask = async (path: string, body: any) => {
    const r = await fetch("/paytest/" + path, { method: "POST", headers: { "content-type": "application/json", "x-vl": "1" }, body: JSON.stringify(body) });
    const j: any = await r.json().catch(() => null);
    if (!r.ok || !j) throw new Error((j && j.message) || "No answer (" + r.status + ").");
    show(j.steps);
    return j;
  };
  const pay = (frame: any) => new Promise<any>((ok, no) => {
    const box = d.createElement("div");
    const close = d.createElement("button"); close.type = "button"; close.textContent = "Close payment window";
    const f = d.createElement("iframe"); f.title = "Secure payment"; f.src = frame.url; f.setAttribute("allow", "payment");
    box.id = "overlay"; box.append(close, f); d.body.append(box);
    let sent = false;
    const end = (fn: (v: any) => void, v: any) => { box.remove(); win.removeEventListener("message", on); fn(v); };
    const on = (ev: any) => {
      if (ev.source !== f.contentWindow || ev.origin !== frame.origin || !ev.data) return;
      if (ev.data.t === "ready" && !sent) { sent = true; f.contentWindow.postMessage({ t: "open", opts: frame.opts }, frame.origin); }
      else if (ev.data.t === "paid") end(ok, ev.data.resp);
      else if (ev.data.t === "failed" || ev.data.t === "dismissed") end(no, new Error("The window was " + ev.data.t + "."));
    };
    close.addEventListener("click", () => end(no, new Error("The window was closed.")));
    win.addEventListener("message", on);
  });
  const check = async () => { await ask("confirm", done); await new Promise((r) => setTimeout(r, 5000)); await ask("webhook", done); };
  const buttons = Array.from(d.querySelectorAll("button[data-module]")) as any[];
  const guard = async (work: () => Promise<void>) => {
    for (const x of [...buttons, $("again")]) x.disabled = true;
    $("msg").textContent = "Working...";
    try { await work(); $("msg").textContent = ""; } catch (e: any) { $("msg").textContent = e.message; }
    for (const x of [...buttons, $("again")]) x.disabled = false;
    $("again").hidden = !done;
  };
  const run = (module: string, currency: string, label: string) => guard(async () => {
    done = null; items.forEach((li: any, i: number) => { li.textContent = "- " + NAMES[i]; });
    $("which").textContent = label;
    const q = await ask("quote", { module, currency });
    if (q.steps[0].result !== "PASS") return;
    const s = await ask("start", { ref: q.ref });
    if (!s.frame) return;
    let resp;
    try { resp = await pay(s.frame); } catch (e: any) { show([{ n: 3, result: "FAIL", detail: e.message }]); return; }
    show([{ n: 3, result: "PASS", detail: "Paid. Payment ID " + resp.razorpay_payment_id + "." }]);
    done = { ref: q.ref, resp };
    await check();
  });
  for (const x of buttons) x.addEventListener("click", () => run(x.dataset.module, x.dataset.currency, x.dataset.label));
  $("again").addEventListener("click", () => guard(check));
}

const rows = Object.entries(MODULES).map(([code, label]) =>
  `<h2>${label}</h2><p>${(["INR", "USD"] as const).map((c) => { const t = c === "INR" ? "Rs 1" : "US$ 1"; return `<button type="button" data-module="${code}" data-currency="${c}" data-label="${label}, ${t}">Pay ${t} (test)</button>`; }).join(" ")}</p>`).join("\n");

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Payment test (owner only) | Townhall Records</title>
<style>body{font:16px system-ui,sans-serif;max-width:560px;margin:0 auto;padding:24px 16px}button{font:inherit;padding:8px 12px;margin:4px 0}h2{font-size:18px;margin:16px 0 4px}li{margin:8px 0}#overlay{position:fixed;inset:0;background:#fff;display:flex;flex-direction:column;padding:8px}#overlay iframe{flex:1;border:0}.mark139{position:fixed;top:0;left:50%;transform:translateX(-50%);font-size:8px;opacity:.55}</style>
<script src="/paytest/app.js" defer></script></head><body>
<span class="mark139" lang="hi" aria-hidden="true">१३९</span>
<h1>Payment test (owner only)</h1>
<p>A real payment of Rs 1 or US$ 1 through the live payment services. <a href="/">Sign in to the console</a> with the owner's e-mail first. Keep this tab open until step 7 shows.</p>
${rows}
<p><strong id="which"></strong></p>
<ol id="steps"></ol>
<p id="msg" role="status"></p>
<p><button type="button" id="again" hidden>Check steps 4 to 7 again (no new charge)</button></p>
</body></html>`;

const HEADERS = {
  "cache-control": "no-store", "x-robots-tag": "noindex", "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "no-referrer",
  "content-security-policy": `default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-src ${PAYFRAME}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  "permissions-policy": `camera=(), microphone=(), geolocation=(), payment=(self "${PAYFRAME}")`,
};

export async function handlePaytest(request: Request, env: PaytestEnv, now = Date.now(), doFetch: Fetch = fetch): Promise<Response> {
  const path = new URL(request.url).pathname.replace(/^\/paytest\/?/, "").replace(/\/+$/, "");
  if (env.PAYTEST_ENABLED !== "1") return new Response("Not found", { status: 404 });
  if (request.method === "GET" && path === "") return new Response(PAGE, { headers: { ...HEADERS, "content-type": "text/html; charset=utf-8" } });
  // __name: the bundler may wrap the inner functions of screen() in this helper, which the browser does not have; define it first.
  if (request.method === "GET" && path === "app.js") return new Response(`var __name=(f)=>f;(${screen})(${JSON.stringify(NAMES)});`, { headers: { ...HEADERS, "content-type": "text/javascript; charset=utf-8" } });
  return handleApi(request, env, path, now, doFetch);
}
