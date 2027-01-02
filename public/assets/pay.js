// Project TOWNHALL (voter-list). CHG-TOWNHALL-20270102-PAY, 2 Jan 2027.
// Why: when the server says a fee is due, this opens the payment window of IT SERVICES BY RAJAT AGARWAL (Razorpay runs inside it, never here),
// asks the server to check the payment, and then sends the same request again so the step finishes. This page never sees a card or UPI detail.
(function () {
  const VL = window.VL;
  const plain = VL.api;
  // the three steps that can carry a fee, and the name of each fee
  const FEES = [[/^\/api\/lists\/([^/]+)\/publish\/frozen$/, "save_version_1", "the final list"], [/^\/api\/lists\/([^/]+)\/meetings$/, "meeting", "this meeting"], [/^\/api\/lists\/([^/]+)\/elections$/, "election", "this election"]];
  const money = (minor, currency) => new Intl.NumberFormat("en-US", { style: "currency", currency }).format(minor / 100); // the server says which currency

  // the payment window: it says "ready", we send the order, it answers "paid", "dismissed" or "failed"
  function openFrame(checkout) {
    return new Promise((ok, no) => {
      const origin = new URL(checkout.frameUrl).origin;
      const frame = VL.el("iframe", { src: checkout.frameUrl, title: "Secure payment", allow: "payment", style: "position:fixed;inset:0;width:100%;height:100%;border:0;z-index:1000;background:rgba(15,23,42,.55)" });
      const done = (fn, v) => { window.removeEventListener("message", hear); clearTimeout(wait); frame.remove(); fn(v); };
      const wait = setTimeout(() => done(no, new Error("The payment window could not open. Nothing was charged.")), 30000);
      function hear(ev) {
        const d = ev.data;
        if (ev.origin !== origin || ev.source !== frame.contentWindow || !d) return;
        if (d.t === "ready") { clearTimeout(wait); frame.contentWindow.postMessage({ t: "open", opts: { key: checkout.key, order_id: checkout.orderId, amount: checkout.amount, currency: checkout.currency, name: "Townhall Records", description: "Fee" } }, origin); }
        else if (d.t === "paid" && d.resp) done(ok, d.resp);
        else if (d.t === "dismissed") done(no, new Error("Payment was not finished. Nothing was charged."));
        else if (d.t === "failed") done(no, new Error("The payment could not be confirmed. Please do not pay again. If money was taken, contact support and say which list."));
      }
      window.addEventListener("message", hear);
      document.body.appendChild(frame);
    });
  }

  async function pay(sid, purpose, what) {
    const base = "/api/lists/" + sid + "/orders";
    const o = await plain("POST", base, { purpose });
    if (o.status === "paid") return true;
    if (!o.checkout) throw new Error("Payment is not open yet. Nothing was charged.");
    if (!window.confirm("The fee for " + what + " is " + money(o.amountPaise, o.currency) + ". Open the payment window now?")) return false;
    await plain("POST", base + "/" + o.id + "/verify", await openFrame(o.checkout));
    return true;
  }

  VL.api = async function (method, path, body, opts) {
    try { return await plain(method, path, body, opts); }
    catch (e) {
      const fee = e.code === "payment_required" && method === "POST" && FEES.find((f) => f[0].test(path));
      if (!fee || !(await pay(path.match(fee[0])[1], fee[1], fee[2]))) throw e;
      return plain(method, path, body, opts);
    }
  };
})();
