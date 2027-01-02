// CHG-TOWNHALL-20270102-PAY: public/assets/pay.js, run with a small stand-in page. A step refused with "payment_required" opens the
// payment window, has the server check the payment, and sends the same request again.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

test("a fee due on freeze: order, window, check, then the same request again", async () => {
  const calls: string[] = []; let paid = false, hear: any, sent: any;
  const frameWindow = { postMessage: (m: any, origin: string) => { sent = { m, origin }; queueMicrotask(() => hear({ origin, source: frameWindow, data: { t: "paid", resp: { razorpay_order_id: "order_1", razorpay_payment_id: "pay_1", razorpay_signature: "s" } } })); } };
  const VL: any = {
    el: () => ({ contentWindow: frameWindow, remove() {} }),
    api: async (method: string, path: string, body?: any) => {
      calls.push(`${method} ${path}`);
      if (path.endsWith("/publish/frozen")) { if (!paid) throw Object.assign(new Error("fee"), { code: "payment_required" }); return { ok: true }; }
      if (path.endsWith("/orders")) return { id: "ord_1", status: "created", amountPaise: 4900, currency: "USD", checkout: { frameUrl: "https://itservices-rajat-agarwal.pages.dev/payframe/", key: "rzp_test_x", orderId: "order_1", amount: 4900, currency: "USD" } };
      expect(body.razorpay_payment_id).toBe("pay_1"); paid = true; return { status: "paid" };
    },
  };
  const window: any = { VL, confirm: (words: string) => { expect(words).toContain("$49.00"); return true; }, addEventListener: (_: string, f: any) => { hear = f; }, removeEventListener() {} };
  const document = { body: { appendChild: () => queueMicrotask(() => hear({ origin: "https://itservices-rajat-agarwal.pages.dev", source: frameWindow, data: { t: "ready" } })) } };
  new Function("window", "document", readFileSync("public/assets/pay.js", "utf8"))(window, document);
  expect(await VL.api("POST", "/api/lists/soc_1/publish/frozen", {})).toEqual({ ok: true });
  expect(sent.m.opts.order_id).toBe("order_1");
  expect(calls).toEqual(["POST /api/lists/soc_1/publish/frozen", "POST /api/lists/soc_1/orders", "POST /api/lists/soc_1/orders/ord_1/verify", "POST /api/lists/soc_1/publish/frozen"]);
});
