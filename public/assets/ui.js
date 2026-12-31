// Small shared helpers. No framework, no innerHTML with data: every value goes in as text, so a name like <script> is only ever shown, never run.
(function () {
  const VL = (window.VL = {});
  // What people read for a role (the stored value for the first role stays "Owner").
  VL.cap = (c) => (c === "Owner" ? "Owner / 1st Name in Registration" : c || "");
  // append() that flattens arrays and skips null/false, so conditional children are safe everywhere
  const nativeAppend = Element.prototype.append;
  Element.prototype.append = function (...kids) { return nativeAppend.apply(this, kids.flat(Infinity).filter((k) => k != null && k !== false)); };
  VL.el = function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === false || v == null) continue;
      if (k === "class") n.className = v;
      else if (k === "on") for (const [ev, fn] of Object.entries(v)) n.addEventListener(ev, fn);
      else if (k === "value") n.value = v;
      else if (k === "checked" || k === "disabled" || k === "selected" || k === "hidden" || k === "open") n[k] = !!v;
      else n.setAttribute(k, v === true ? "" : String(v));
    }
    for (const c of kids.flat(Infinity)) { if (c == null || c === false) continue; n.append(c instanceof Node ? c : document.createTextNode(String(c))); }
    return n;
  };
  const el = VL.el;
  // An on/off setting as a plain button (never a tick box). label is the spoken name; words are the two shown words. Returns the button; btn.isOn() reads the state; onChange(bool) runs after each press.
  VL.toggle = function toggle(label, pressed, onChange, words, disabled) {
    const w = words || ["On", "Off"]; let on = !!pressed;
    const b = el("button", { type: "button", class: "btn ghost", role: "switch", "aria-label": label, "aria-pressed": String(on), disabled: !!disabled }, on ? w[0] : w[1]);
    b.isOn = () => on;
    b.addEventListener("click", () => { on = !on; b.setAttribute("aria-pressed", String(on)); b.textContent = on ? w[0] : w[1]; if (onChange) onChange(on); });
    return b;
  };
  // opts.fresh: bypass the browser cache (for a page that reads right after its own write; the public answers may be kept for 30 seconds)
  VL.api = async function api(method, path, body, opts) {
    const init = { method, credentials: "same-origin", headers: { "x-vl": "1" } };
    if (opts && opts.fresh) init.cache = "no-store";
    if (body !== undefined) { init.headers["content-type"] = "application/json"; init.body = JSON.stringify(body); }
    let res;
    try { res = await fetch(path, init); } catch { throw Object.assign(new Error("The connection dropped. Nothing was changed. Please try again."), { status: 0 }); }
    const text = await res.text(); let j = null; try { j = JSON.parse(text); } catch { /* not json */ }
    if (!res.ok) throw Object.assign(new Error((j && j.error) || "Something went wrong."), { status: res.status, code: j && j.code, body: j });
    return j;
  };
  // The free Cloudflare Turnstile box. It appears only when the server has it set up; otherwise this is an empty space and sign-in works as before.
  let cfgP = null;
  VL.config = () => (cfgP = cfgP || fetch("/api/config", { credentials: "same-origin" }).then((r) => r.json()).catch(() => ({})));
  let tsP = null;
  const loadTurnstile = () => (tsP = tsP || new Promise((ok, no) => { if (window.turnstile) return ok(); const s = document.createElement("script"); s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"; s.async = true; s.onload = () => ok(); s.onerror = () => no(new Error("turnstile")); document.head.appendChild(s); }));
  VL.captcha = function captcha() {
    const node = el("div", { class: "captcha" }); let token = "", wid = null;
    VL.config().then((c) => { if (!c.turnstileSiteKey) return; return loadTurnstile().then(() => { wid = window.turnstile.render(node, { sitekey: c.turnstileSiteKey, callback: (t) => { token = t; }, "expired-callback": () => { token = ""; }, "error-callback": () => { token = ""; } }); }); }).catch(() => { node.replaceChildren(el("p", { class: "tiny muted" }, "The safety box could not open. Please check the connection, or pause any content blocker for this page, then try again.")); });
    return { node, token: () => token, reset: () => { token = ""; if (wid !== null && window.turnstile) try { window.turnstile.reset(wid); } catch { /* the box may be gone */ } } };
  };
  VL.fill = function fill(n, ...kids) { n.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false).map((k) => (k instanceof Node ? k : document.createTextNode(String(k))))); return n; };
  VL.toast = function toast(msg, bad) {
    const t = el("div", { class: "toast" + (bad ? " bad" : ""), role: bad ? "alert" : "status" }, msg);
    document.body.append(t); setTimeout(() => t.remove(), bad ? 7000 : 3500);
  };
  VL.fail = (e) => VL.toast(e && e.message ? e.message : String(e), true);
  // A moment (milliseconds) as a US reader writes it, in the zone of the list (Dec 5, 2026, 6:00 PM CST): the day is not zero-padded, the time is 12-hour and the zone name is shown. The zone is the one a page sets with VL.zone (the list's IANA name); without one, the browser's own zone is used.
  VL.zone = "";
  VL.fmtDate = (ms, zone) => {
    if (!ms) return "";
    const o = { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true, timeZoneName: "short" };
    try { return new Date(ms).toLocaleString("en-US", { ...o, ...(zone || VL.zone ? { timeZone: zone || VL.zone } : {}) }); } catch (e) { return new Date(ms).toLocaleString("en-US", o); }
  };
  // The stored document types stay as they were saved (the database allows only those words); the page shows US words for them.
  const DOC_LABELS = { "Sale Deed or Share Certificate": "Deed or title", "Allotment or Possession Letter": "Closing statement", "Rent Agreement": "Lease", "Registration Paper": "Recorded document", "Society ID": "HOA welcome letter" };
  VL.docLabel = (t) => (Object.prototype.hasOwnProperty.call(DOC_LABELS, t) ? DOC_LABELS[t] : t);
  // The time zone of this browser (an IANA name such as America/Chicago), sent when a list is made so that daylight saving is right on every date. Nothing is sent if the browser does not say.
  // TH-05: keep what is typed (this tab only, never sent anywhere) until it is saved, so a refresh or a redraw does not lose it. Fields are found by id, radios by name.
  VL.keep = function keep(root, name) {
    const key = "vl-draft:" + location.pathname + ":" + name;
    const fields = () => [root, ...root.querySelectorAll("input,select,textarea")].filter((n) => n.matches("input,select,textarea") && n.type !== "file" && n.type !== "checkbox");
    const k = (n) => (n.type === "radio" ? n.name : n.id);
    let saved = {};
    try { saved = JSON.parse(sessionStorage.getItem(key) || "{}"); } catch { /* storage blocked: typing still works */ }
    for (const n of fields()) { const v = saved[k(n)]; if (v === undefined) continue; if (n.type === "radio") { n.checked = n.value === v; if (n.checked) n.dispatchEvent(new Event("change")); } else n.value = v; }
    const save = () => { const o = {}; for (const n of fields()) if (k(n) && (n.type !== "radio" || n.checked)) o[k(n)] = n.value; try { sessionStorage.setItem(key, JSON.stringify(o)); } catch { /* storage blocked */ } };
    root.addEventListener("input", save); root.addEventListener("change", save);
    return { saved, clear: () => { try { sessionStorage.removeItem(key); } catch { /* storage blocked */ } } };
  };
  VL.forgetDrafts = () => { try { Object.keys(sessionStorage).filter((x) => x.startsWith("vl-draft:")).forEach((x) => sessionStorage.removeItem(x)); } catch { /* storage blocked */ } };
  VL.browserZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined; } catch (e) { return undefined; } };
  // A day ("2026-12-05", no time, no zone: it is a calendar day and is never shifted) as a US reader writes it: Dec 5, 2026. The day is not padded with a zero.
  VL.fmtDay = (iso) => { const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(iso || ""); return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString("en-US", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" }) : (iso || ""); };
  VL.milli = (n) => { const v = n / 1000; return Number.isInteger(v) ? String(v) : v.toFixed(3).replace(/0+$/, ""); };
  VL.plural = (n, a, b) => `${n} ${n === 1 ? a : b || a + "s"}`;
  // modal: fields = [{name,label,type,options,value,help}] -> resolves to {name:value} or null
  VL.ask = function ask(title, intro, fields, okLabel) {
    return new Promise((resolve) => {
      const d = el("dialog", { "aria-labelledby": "dlg_title" });
      const form = el("form", { method: "dialog" });
      const inputs = {};
      form.append(el("h2", { id: "dlg_title" }, title), intro ? el("p", { class: "small" }, intro) : null);
      for (const f of fields || []) {
        const id = "f_" + f.name;
        let input;
        if (f.type === "select") input = el("select", { id }, f.options.map((o) => el("option", { value: o.value ?? o, selected: (o.value ?? o) === f.value }, o.label ?? o)));
        else if (f.type === "textarea") input = el("textarea", { id, value: f.value || "" });
        else input = el("input", { id, type: f.type || "text", value: f.value || "", autocomplete: "off", maxlength: f.max });
        inputs[f.name] = input;
        form.append([el("label", { for: id }, f.label), input], f.help ? el("p", { class: "tiny muted" }, f.help) : null);
      }
      const ok = el("button", { class: "btn brass", type: "submit", value: "ok" }, okLabel || "OK");
      const no = el("button", { class: "btn ghost", type: "button", on: { click: () => d.close("cancel") } }, "Cancel");
      form.append(el("div", { class: "row end" }, no, ok));
      d.append(form); document.body.append(d);
      d.addEventListener("close", () => {
        const out = d.returnValue === "ok" ? Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, k === "mobile" && window.PhoneField ? window.PhoneField.value(i) : i.value])) : null;
        d.remove(); resolve(out);
      });
      d.showModal(); const first = Object.values(inputs)[0]; if (first) first.focus();
    });
  };
  // the short list offered whenever someone is marked "not allowed to vote" (mirrors src/reasons.ts)
  VL.REASONS = [["dues", "Dues unpaid"], ["tenant", "Tenant"], ["coowner", "Co-owner, or not the 1st name (only the Owner / 1st name may vote)"], ["not_member", "Not a member of the association"], ["proxy_papers", "Proxy papers awaited"], ["other", "Another reason (I will write it below)"]];
  // asks for the reason: resolves to {reason, note} or null; never lets "no reason" through
  VL.askReason = async function askReason(title, intro, cur, okLabel, save) {
    for (;;) {
      const a = await VL.ask(title, intro, [{ name: "reason", type: "select", label: "Why is this person not allowed to vote?", options: [{ value: "", label: "Choose a reason..." }, ...VL.REASONS.map(([value, label]) => ({ value, label }))], value: (cur && cur.reason) || "" }, { name: "note", label: "A few words of explanation (needed for 'Another reason', optional for the others)", max: 120, value: (cur && cur.note) || "", help: "Please do not write mobile numbers or email addresses." }], okLabel || "Save");
      if (!a) return null;
      if (!a.reason) { VL.toast("Please choose a reason from the list.", true); cur = a; continue; }
      if (a.reason === "other" && a.note.trim().length < 3) { VL.toast("Please write the reason in a few words.", true); cur = a; continue; }
      const out = { reason: a.reason, note: a.note.trim() };
      if (save) { try { await save(out); } catch (e) { VL.fail(e); cur = out; continue; } }
      return out;
    }
  };
  VL.confirm = async (title, text, okLabel) => !!(await VL.ask(title, text, [], okLabel || "Yes, do it"));
  VL.show = function show(title, ...body) {
    const d = el("dialog", { style: "max-width:min(900px,96vw)" }, el("h2", {}, title), ...body, el("div", { class: "row end" }, el("button", { class: "btn", on: { click: () => d.close() } }, "Close")));
    d.addEventListener("close", () => d.remove()); document.body.append(d); d.showModal();
  };
  VL.copy = async (text) => { try { await navigator.clipboard.writeText(text); VL.toast("Copied."); } catch { VL.toast("Please copy it by hand: " + text); } };
  VL.table = function table(heads, rows) {
    return el("div", { class: "tablewrap", tabindex: "0", role: "region", "aria-label": "Table: scroll sideways to see every column" }, el("table", {}, el("thead", {}, el("tr", {}, heads.map((h) => el("th", {}, h)))), el("tbody", {}, rows)));
  };
})();
