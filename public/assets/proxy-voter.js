// The voter page's last step: "Appoint a proxy". A voter on the approved list names one person to act for them at one meeting or election, with the signed form.
// Everything is text (no innerHTML with data). The rules shown here come from the server: the Organizer entered them, nothing is built into this page.
(function () {
  const { el, api, toast, fail } = window.VL;
  const slug = location.pathname.split("/").filter(Boolean).pop();
  const A = (p) => `/api/v/${slug}${p}`;
  const P = { data: null, loading: false, err: null };

  const when = (ms) => (ms ? window.VL.fmtDate(ms) : "");
  const KIND = { meeting: "Meeting", election: "Election" };
  async function load(redraw) {
    if (P.loading) return; P.loading = true;
    try { P.data = await api("GET", A("/proxies")); P.err = null; } catch (e) { P.err = e.message || "This could not be loaded."; } finally { P.loading = false; }
    redraw("proxy");
  }

  function rulesNote(r) {
    const bits = [`One person can act for up to ${r.maxPerHolder} ${r.maxPerHolder === 1 ? "person" : "people"} at a meeting or election.`,
      `A proxy runs out ${r.expiryDays} ${r.expiryDays === 1 ? "day" : "days"} after the date on the form.`,
      r.lodgeHours ? `It must be lodged at least ${r.lodgeHours} ${r.lodgeHours === 1 ? "hour" : "hours"} before the meeting starts or the voting opens.` : "It must be lodged before the meeting starts or the voting opens.",
      r.formRequired ? `The signed form is needed${r.formName ? " (" + r.formName + ")" : ""}.` : null,
      r.bannedRoles.length ? `A person who is a ${r.bannedRoles.join(", ")} of the association cannot act as a proxy. You are asked to say which, if any, the person is.` : null].filter(Boolean);
    return el("ul", { class: "small" }, bits.map((b) => el("li", {}, b)));
  }

  function madeList(redraw) {
    const rows = P.data.made;
    if (!rows.length) return el("p", { class: "muted" }, "You have not appointed anyone yet.");
    return el("ul", { class: "docs", style: "list-style:none;padding:0" }, rows.map((p) => el("li", { style: "display:block;margin-bottom:10px" },
      el("div", {}, el("b", {}, p.title || KIND[p.scopeKind]), " ", el("span", { class: "badge " + (p.state === "approved" ? "ok" : p.state === "sent_back" || p.state === "revoked" || p.state === "expired" ? "bad" : "info") }, p.stateText)),
      el("div", { class: "small" }, "Acts for you: ", el("span", { class: "mono" }, p.holderEmail), `. Form dated ${window.VL.fmtDay(p.appointedOn)}; counts until ${window.VL.fmtDay(p.expiresOn)}.`),
      p.state === "sent_back" && p.reason ? el("div", { class: "note bad" }, el("b", {}, "Why it was sent back: "), p.reason, " Please lodge a new one below.") : null,
      el("div", { class: "row" },
        p.hasForm ? el("a", { class: "btn ghost small", href: A(`/proxies/${p.id}/form`), target: "_blank", rel: "noopener" }, "View the form") : null,
        p.canRevoke ? el("button", { class: "btn ghost small", type: "button", on: { click: async () => {
          if (!(await window.VL.confirm("Take this proxy back?", "The person will no longer act for you at this " + p.scopeKind + ". You can appoint someone else afterwards.", "Yes, take it back"))) return;
          try { await api("POST", A(`/proxies/${p.id}/revoke`), {}); toast("The proxy was taken back."); await load(redraw); } catch (x) { fail(x); }
        } } }, "Take it back") : null))));
  }
  function heldList() {
    const rows = P.data.held;
    if (!rows.length) return null;
    return [el("h3", {}, "Proxies you hold"), el("ul", { class: "small" }, rows.map((p) => el("li", {}, `${p.title || KIND[p.scopeKind]}: you act for the owner of ${p.principalUnit}, until ${window.VL.fmtDay(p.expiresOn)}.`)))];
  }

  // for a first-named owner: proxies that a co-owner of the same home appointed
  function coOwnerList(redraw) {
    const reg = P.data.coOwnerProxies || [], own = P.data.coOwnerEntries || [];
    if (!reg.length && !own.length) return null;
    const row = (text, path) => el("li", {}, text, " ", el("button", { class: "btn ghost small", type: "button", on: { click: async () => {
      if (!(await window.VL.confirm("Cancel this proxy?", "The person will no longer act for this home.", "Yes, cancel it"))) return;
      try { await api("POST", A(path), {}); toast("The proxy was canceled."); await load(redraw); } catch (x) { fail(x); }
    } } }, "Cancel this proxy"));
    return [el("h3", {}, "Proxies appointed by co-owners of this home"), el("ul", { class: "small" }, [
      ...reg.map((p) => row(`${p.unit}: ${p.holderEmail}, until ${window.VL.fmtDay(p.expiresOn)}.`, `/proxies/${p.id}/cancel`)),
      ...own.map((p) => row(`${p.unit}: ${p.name}, until ${window.VL.fmtDay(p.validUntil)}.`, `/member-proxies/${p.id}/cancel`)),
    ])];
  }

  function form(redraw) {
    const d = P.data, r = d.rules, err = window.VL.err();
    if (!d.events.length) return el("p", { class: "muted" }, "There is no meeting or election open for proxies right now. When one is announced, it will appear here.");
    const ev = el("select", { id: "px-ev" }, d.events.map((e) => el("option", { value: e.kind + ":" + e.id }, `${KIND[e.kind]}: ${e.title}, ${when(e.startsAt)} (lodge by ${when(e.lodgeBy)})`)));
    const holder = el("input", { id: "px-holder", type: "email", autocomplete: "off", required: true, maxlength: "120", placeholder: "name@example.com" });
    const role = el("input", { id: "px-role", type: "text", autocomplete: "off", maxlength: "40", placeholder: "for example neighbor, relative" });
    // when the rules bar any role the person must answer: one of the barred roles (refused) or "none of these". No answer is chosen for them.
    const choice = r.bannedRoles.length ? el("select", { id: "px-rolechoice", required: true }, [["", "Choose..."], ...r.bannedRoles.map((x) => [x, "This person is a " + x]), ["none", "None of these: this person is not in any of these roles"]].map(([v, l]) => el("option", { value: v, selected: false }, l))) : null;
    const date = el("input", { id: "px-date", type: "date", required: true, value: d.today, max: d.today });
    const file = el("input", { id: "px-file", type: "file", accept: ".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" });
    const btn = el("button", { class: "btn brass big", type: "submit" }, "Lodge this proxy");
    return el("form", { on: { submit: async (e) => {
      e.preventDefault(); err.clear();
      const f = file.files[0];
      if (choice && !choice.value) { err.show("Please say whether the person is in one of the roles the rules bar. Choose one, or \"None of these\"."); return; }
      if (r.formRequired && !f) { err.show("Please choose the signed form first."); return; }
      if (f && f.size > 400 * 1024) { err.show("That file is larger than 400 KB. Please use a smaller scan or photo."); return; }
      const mime = f ? f.type || (/\.pdf$/i.test(f.name) ? "application/pdf" : "") : "";
      if (f && !["application/pdf", "image/jpeg", "image/png"].includes(mime)) { err.show("Please choose a PDF, JPG or PNG file."); return; }
      await window.VL.busy(btn, async () => {
        btn.textContent = "Lodging…";
        try {
          const b64 = f ? await new Promise((ok, no) => { const fr = new FileReader(); fr.onload = () => ok(String(fr.result).split(",")[1] || ""); fr.onerror = () => no(new Error("That file could not be read.")); fr.readAsDataURL(f); }) : "";
          const [kind, id] = ev.value.split(":");
          await api("POST", A("/proxies"), { scopeKind: kind, scopeId: id, holderEmail: holder.value, holderRole: role.value, holderRoleChoice: choice ? choice.value : "", appointedOn: date.value, filename: f ? f.name : "", mime, base64: b64 });
          toast("Lodged. The Organizer will check it."); await load(redraw);
        } catch (x) { err.show(x.message); }
      });
    } } },
    el("label", { for: "px-ev" }, "Which meeting or election?"), ev,
    el("label", { for: "px-holder" }, "Email address of the person who will act for you"), holder,
    choice ? el("label", { for: "px-rolechoice" }, "Is this person in one of the roles the rules bar?") : null, choice,
    el("label", { for: "px-role" }, "Anything else the Organizer should know about this person in the association? (optional)"), role,
    el("label", { for: "px-date" }, "Date the form was signed"), date,
    el("label", { for: "px-file" }, r.formRequired ? "The signed form (PDF, JPG or PNG, 400 KB at most)" : "The signed form, if you have one (PDF, JPG or PNG, 400 KB at most)"), file,
    el("p", { class: "tiny muted" }, "Please cover any Social Security number or other ID number before you add a photo or scan. The form is kept like the other documents of this list: only the Organizer and you can open it."),
    err, el("div", { class: "row" }, btn));
  }

  function body(ctx) {
    if (!P.data && !P.err) { load(ctx.redraw); return [el("p", { class: "muted" }, "Loading…")]; }
    if (P.err) return [el("p", { class: "note bad" }, P.err), el("div", { class: "row" }, el("button", { class: "btn ghost", type: "button", on: { click: () => { P.err = null; load(ctx.redraw); } } }, "Try again"))];
    const d = P.data;
    if (!d.open) return [el("p", { class: "note" }, "The Organizer has not opened proxies for this list yet. When they do, you can appoint someone here."), heldList(), coOwnerList(ctx.redraw)];
    return [el("p", { class: "muted" }, "A proxy is a person you choose to act for you at one meeting or election. The Organizer checks the form, as with the records."),
      rulesNote(d.rules), el("h3", {}, "Proxies you have appointed"), madeList(ctx.redraw), heldList(), coOwnerList(ctx.redraw), el("h3", {}, "Appoint a proxy"), form(ctx.redraw)];
  }

  window.VLP = {
    /** The step for voter.js to add after the others. ctx: { has, open, redraw(key) } */
    step(ctx) {
      const s = P.data;
      const live = s ? s.made.filter((p) => p.state === "sent" || p.state === "approved").length : 0;
      return { key: "proxy", short: "Proxy", title: "Step 8. Appoint a proxy", state: ctx.has ? "todo" : "locked", summary: s && s.open ? (live ? `${live} appointed` : "None appointed") : "", open: ctx.open, lockedNote: "Opens after you enroll", body: () => body(ctx) };
    },
    reset() { P.data = null; P.err = null; },
  };
})();
