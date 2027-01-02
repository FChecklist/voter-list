// The step bar and step cards used by both single pages. A step is one of: done, now (the one to act on), open (reopened by the person), locked.
(function () {
  const VL = window.VL, el = VL.el;
  /** steps: [{key, short, title, state:'done'|'now'|'locked'|'todo', summary, body: ()=>Node[], open:boolean}] */
  VL.stepbar = function (steps, goto) {
    return el("ol", { class: "stepbar", "aria-label": "Progress" }, steps.map((s, i) => el("li", { class: s.state === "now" ? "now" : "" },
      el("button", { type: "button", disabled: s.state === "locked", "aria-current": s.state === "now" ? "step" : false, on: { click: () => goto(s.key) } },
        el("span", { class: "dot " + (s.state === "done" ? "done" : s.state === "now" ? "now" : "") }, s.state === "done" ? "✓" : String(i + 1)),
        el("span", {}, s.short)))));
  };
  // Back, Next and the step bar draw the page again, which builds new fields. Nothing typed survives that by itself: each form has to keep it.
  // VL.held keeps the same element (so a chosen file stays too) in memory only; drop(prefix) forgets it once it was sent, or on sign out.
  const held = new Map();
  VL.held = (key, make) => { if (!held.has(key)) held.set(key, make()); return held.get(key); };
  VL.drop = (prefix = "") => { for (const k of [...held.keys()]) if (k.startsWith(prefix)) held.delete(k); };
  // TH-06: Back and Next under the open step. A locked step is passed over.
  const nav = (steps, i, goto) => {
    const open = (list) => list.find((x) => x.state !== "locked");
    const back = open(steps.slice(0, i).reverse()), next = open(steps.slice(i + 1));
    const go = (s) => { goto(s.key); VL.focusStep(s.key); };
    return el("div", { class: "row stepnav" },
      back ? el("button", { class: "btn ghost small", type: "button", "aria-label": "Back: " + back.title, on: { click: () => go(back) } }, "Back") : null,
      next ? el("button", { class: "btn ghost small", type: "button", "aria-label": "Next: " + next.title, on: { click: () => go(next) } }, "Next") : null);
  };
  VL.stepcards = function (steps, goto) {
    return steps.map((s, i) => {
      const isOpen = s.open || s.state === "now";
      const head = el("header", {},
        el("span", { class: "dot " + (s.state === "done" ? "done" : s.state === "now" ? "now" : "") }, s.state === "done" ? "✓" : String(i + 1)),
        el("h2", { id: "h-" + s.key, tabindex: "-1" }, s.title),
        !isOpen && s.summary ? el("span", { class: "sum" }, s.summary) : null,
        !isOpen && s.state !== "locked" ? el("button", { class: "btn ghost small", type: "button", "aria-label": (s.state === "done" ? "Change: " : "Open: ") + s.title, on: { click: () => goto(s.key) } }, s.state === "done" ? "Change" : "Open") : null,
        s.state === "locked" ? el("span", { class: "sum tiny" }, s.lockedNote || "Opens after the step above") : null);
      return el("section", { class: "step " + (s.state === "now" ? "now" : s.state === "locked" ? "locked" : ""), id: "step-" + s.key, "aria-labelledby": "h-" + s.key }, head,
        isOpen && s.state !== "locked" ? el("div", { class: "body" }, s.body(), nav(steps, i, goto)) : null);
    });
  };
  /** After a step opens, bring it into view and move keyboard focus to its heading. */
  VL.focusStep = function (key) {
    const h = document.getElementById("h-" + key); if (!h) return;
    const sec = document.getElementById("step-" + key); if (sec) sec.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    h.focus({ preventScroll: true });
  };
  VL.err = () => { const n = el("p", { class: "note bad hidden", role: "alert" }); n.show = (m) => { n.textContent = m; n.classList.remove("hidden"); n.scrollIntoView({ block: "nearest" }); }; n.clear = () => n.classList.add("hidden"); return n; };
  VL.localTime = (s) => { // "2026-11-15T18:00" is already in the list's own time; show it as written, never shifted
    const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)$/.exec(s || ""); if (!m) return "";
    return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5])).toLocaleString("en-US", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true });
  };
  VL.busy = async (btn, fn) => { const t = btn.textContent; btn.disabled = true; try { return await fn(); } finally { btn.disabled = false; btn.textContent = t; } };
})();
