// The owner's Rs 1 / US$ 1 test on the Townhall console: off by default, signed-in owner only, fixed price, seven PASS/FAIL steps for three products.
// Stand-in Moneypenny: no money, no network. Project TOWNHALL, CHG-TOWNHALL-20261228-PAYTEST.
import { describe, expect, test } from "bun:test";
import { handleApi, handlePaytest, MODULES, type PaytestEnv } from "../src/paytest";
import { makeHarness } from "./harness";

const OWNER = "owner@sample.example";
const SET = { PAYTEST_ENABLED: "1", PAYTEST_OWNER_EMAIL: OWNER, MNP_URL: "https://mnp.test", MNP_KEY: "key", MNP_SECRET: "secret" };

function fake({ balance = 0 } = {}) {
  const calls: string[] = [], emails: string[] = [];
  let order: any = null, paid = false;
  const f = (async (url: string, init: any = {}) => {
    const u = new URL(url); calls.push((init.method ?? "GET") + " " + u.pathname);
    const ok = (b: object) => new Response(JSON.stringify({ ok: true, ...b }));
    const body = init.body ? JSON.parse(init.body) : null;
    if (u.pathname === "/v1/game_pay/quote") { emails.push(u.searchParams.get("email")!); expect([u.searchParams.get("product"), u.searchParams.get("item")]).toEqual(["townhall", "rs1_test"]); return ok({ balance, cost_credits: 100, to_buy: { credits: 100, amount_minor: 100, currency: u.searchParams.get("currency") } }); }
    if (u.pathname === "/v1/game_pay/start") { order = { status: "awaiting_payment", credits: 100, amount_minor: 100, currency: body.currency, payframe: { key: "rzp", order_id: "order_1", amount: 100, currency: body.currency } }; return ok({ order }); }
    if (u.pathname === "/v1/game_pay/confirm") { paid = true; order.status = "paid"; return ok({ paid: true }); }
    if (u.pathname === "/v1/game_pay/status") return ok({ order, paid, hold_id: paid ? "h1" : null });
    return ok({ received: true, events: ["payment.captured"] });
  }) as unknown as typeof fetch;
  return { f, calls, emails };
}

async function setup(extra: object = {}) {
  const h = await makeHarness({ ...SET, ...extra } as any);
  const jar = await h.staff(OWNER);
  const call = async (w: ReturnType<typeof fake>, path: string, body: object, vl: string | undefined = jar.vl, headers: Record<string, string> = {}) => {
    const r = await handleApi(new Request("https://site.test/paytest/" + path, { method: "POST", headers: { "x-vl": "1", ...(vl ? { cookie: `vl=${vl}` } : {}), ...headers }, body: JSON.stringify(body) }), h.env as PaytestEnv, path, h.clock.now, w.f);
    return { status: r.status, j: (await r.json()) as any };
  };
  return { h, jar, call };
}
const results = (a: { j: any }) => a.j.steps.map((s: any) => s.n + ":" + s.result);

describe("payment test on the Townhall console", () => {
  test("off by default: no page, no script, no calls", async () => {
    for (const v of [undefined, "0"]) {
      const { h, call } = await setup({ PAYTEST_ENABLED: v });
      const w = fake();
      expect((await call(w, "quote", { module: "VL", currency: "INR" })).status).toBe(404);
      for (const p of ["", "app.js"]) expect((await handlePaytest(new Request("https://site.test/paytest/" + p), h.env as PaytestEnv)).status).toBe(404);
      expect(w.calls).toEqual([]);
    }
  });

  test("only the signed-in owner, from this page: everyone else reaches nothing and Moneypenny is not asked", async () => {
    const { h, call } = await setup();
    const w = fake();
    const other = await h.staff("organizer@sample.example");
    expect((await call(w, "quote", { module: "VL", currency: "INR" }, "")).status).toBe(404);
    expect((await call(w, "quote", { module: "VL", currency: "INR" }, other.vl)).status).toBe(404);
    expect((await call(w, "quote", { module: "VL", currency: "INR" }, undefined, { origin: "https://elsewhere.test" })).status).toBe(403);
    expect((await call(w, "quote", { module: "XX", currency: "INR" })).status).toBe(400);
    expect((await call(w, "quote", { module: "VL", currency: "EUR" })).status).toBe(400);
    expect(w.calls).toEqual([]);
  });

  for (const module of Object.keys(MODULES)) for (const currency of ["INR", "USD"]) {
    test(`seven steps pass for ${module} in ${currency}`, async () => {
      const { call } = await setup();
      const w = fake();
      const q = await call(w, "quote", { module, currency });
      expect(results(q)).toEqual(["1:PASS"]);
      expect(q.j.ref).toMatch(new RegExp(`^TWPT-${module}-${currency}-[0-9a-f]{12}$`));
      expect(w.emails[0]).toMatch(/^owner\+pt-[0-9a-f]{12}@sample\.example$/);
      const s = await call(w, "start", { ref: q.j.ref });
      expect(results(s)).toEqual(["2:PASS"]);
      expect(s.j.frame.opts.amount).toBe(100);
      const done = { ref: q.j.ref, resp: { razorpay_order_id: "order_1", razorpay_payment_id: "pay_1", razorpay_signature: "sig" } };
      expect(results(await call(w, "confirm", done))).toEqual(["4:PASS", "5:PASS", "6:PASS"]);
      expect(results(await call(w, "webhook", done))).toEqual(["7:PASS"]);
    });
  }

  test("existing credits: step 1 fails and no order is opened", async () => {
    const { call } = await setup();
    const w = fake({ balance: 50 });
    const q = await call(w, "quote", { module: "AE", currency: "USD" });
    expect(results(q)).toEqual(["1:FAIL"]);
    await call(w, "start", { ref: q.j.ref });
    expect(w.calls.some((c) => c.startsWith("POST"))).toBe(false);
  });

  test("on: the page has a rupee and a dollar button for each of the three, and its script runs", async () => {
    const { h } = await setup();
    const page = await (await handlePaytest(new Request("https://site.test/paytest/"), h.env as PaytestEnv)).text();
    expect((page.match(/data-module="/g) ?? []).length).toBe(6);
    expect(page).not.toMatch(/<script(?![^>]*\bsrc=)/);
    const script = await (await handlePaytest(new Request("https://site.test/paytest/app.js"), h.env as PaytestEnv)).text();
    expect(() => new Function(script)).not.toThrow();
  });
});
