// The Organizer's proxy section (under "More" on the Organizer page): the rules, and the review of each proxy, with the same two answers as the records:
// Approve, or Not approved with a reason. Only the Organizer sees this section; a co-organizer is refused by the server and the section is not shown.
// The limits are typed here by the Organizer, or passed in from a rule pack: nothing is filled in for the Organizer.
(function () {
  const { el, api, toast, fail } = window.VL;
  const OR = (window.OR = window.OR || {});
  const KIND = { meeting: "Meeting", election: "Election" };

  OR.paintProxies = async function paintProxies(n) {
    const sid = OR.S.sid;
    const [rules, list] = await Promise.all([api("GET", `/api/lists/${sid}/proxy-rules`), api("GET", `/api/lists/${sid}/proxies?state=all`)]);
    const again = () => OR.paintProxies(document.getElementById("x-proxies") || n); // the page may have been drawn again since
    window.VL.fill(n, window.VL.held("rules:" + sid, () => rulesBox(sid, rules, again)), el("h3", {}, "Proxies"), counts(list), table(sid, list, again));
  };

  function counts(list) {
    const c = list.counts;
    return el("p", { class: "small muted" }, `${c.sent} waiting, ${c.approved} approved, ${c.sent_back} sent back, ${c.revoked} revoked, ${c.expired} run out.`);
  }

  function rulesBox(sid, st, again) {
    const r = st.rules, err = window.VL.err();
    const num = (id, v, lo, hi) => el("input", { id, type: "number", min: String(lo), max: String(hi), step: "1", value: v === undefined || v === null ? "" : String(v), inputmode: "numeric" });
    const max = num("pr-max", r && r.maxPerHolder, 1, 50), days = num("pr-days", r && r.expiryDays, 1, 3660), hours = num("pr-hours", r && r.lodgeHours, 0, 8760);
    const banned = el("input", { id: "pr-banned", type: "text", maxlength: "300", value: r ? r.bannedRoles.join(", ") : "", placeholder: "for example manager, employee (leave empty and press Save to say none)" });
    const formName = el("input", { id: "pr-form", type: "text", maxlength: "80", value: r ? r.formName : "" });
    const clause = el("input", { id: "pr-clause", type: "text", maxlength: "200", value: r ? r.clause : "", placeholder: "the bylaw clause these rules come from" });
    const source = el("input", { id: "pr-source", type: "url", maxlength: "300", value: r ? r.sourceUrl : "", placeholder: "or the web address of the rule pack source" });
    const conf = el("select", { id: "pr-conf" }, [["", "Not a rule pack value"], ["high", "High"], ["medium", "Medium"], ["low", "Low"]].map(([v, l]) => el("option", { value: v, selected: !!r && r.confidence === v }, l)));
    // yes/no settings are lists with no answer chosen until the Organizer chooses (never a tick box, never a default)
    const yn = (id, v) => el("select", { id }, [["", "Choose..."], ["yes", "Yes"], ["no", "No"]].map(([val, l]) => el("option", { value: val, selected: !!r && (v ? "yes" : "no") === val }, l)));
    const formReq = yn("pr-formreq", r && r.formRequired), quorum = yn("pr-quorum", r && r.countInQuorum), sep = yn("pr-sep", r && r.separateBallots);
    const btn = el("button", { class: "btn brass", type: "submit" }, "Save the rules");
    const row = (label, id, input, help) => el("div", {}, el("label", { for: id }, label), input, help ? el("p", { class: "tiny muted" }, help) : null);
    return el("div", {},
      el("p", { class: "small" }, st.set ? "These rules are set. Change them if the bylaws change; proxies already lodged are checked again against the new rules when you approve them." : "No rules are set yet, so voters cannot lodge a proxy. Please type the limits from the bylaws or the rule pack. Nothing is filled in for you."),
      el("form", { on: { submit: async (e) => {
        e.preventDefault(); err.clear();
        await window.VL.busy(btn, async () => {
          try {
            const body = { maxPerHolder: max.value, expiryDays: days.value, lodgeHours: hours.value, bannedRoles: banned.value.split(",").map((x) => x.trim()).filter(Boolean), formRequired: formReq.value, formName: formName.value, countInQuorum: quorum.value, separateBallots: sep.value, clause: clause.value, sourceUrl: source.value, confidence: conf.value };
            await api("PUT", `/api/lists/${sid}/proxy-rules`, body); toast("The rules were saved."); window.VL.drop("rules:"); await again();
          } catch (x) { err.show(x.message); }
        });
      } } },
      el("div", { class: "fieldrow" }, row("Most people one person may act for", "pr-max", max), row("Days until a proxy runs out, counted from the date on the form", "pr-days", days), row("Hours before the meeting or voting by which it must be lodged", "pr-hours", hours)),
      row("Roles that may not act as a proxy", "pr-banned", banned),
      el("div", { class: "fieldrow" }, row("A signed form is needed", "pr-formreq", formReq), row("A proxy counts towards the quorum", "pr-quorum", quorum), row("Proxy votes are kept on separate ballots", "pr-sep", sep)),
      row("Name of the prescribed form, if the rules name one", "pr-form", formName),
      el("div", { class: "fieldrow" }, row("Where the rules come from: the bylaw clause", "pr-clause", clause), row("or the rule pack source", "pr-source", source), row("How sure is the source?", "pr-conf", conf)),
      err, el("div", { class: "row" }, btn)));
  }

  function table(sid, list, again) {
    if (!list.proxies.length) return el("p", { class: "muted" }, "No proxy has been lodged yet.");
    const worded = list.bannedRoles && list.bannedRoles.length; // the rules bar a role: approving is a worded answer
    const act = async (id, decision) => {
      let reason = "";
      if (decision === "send_back") { const a = await window.VL.ask("Why is it not approved?", "The person reads this, so please say what to fix.", [{ name: "reason", label: "Reason", type: "text", max: 400 }], "Send it back"); if (!a) return; reason = a.reason; }
      try { await api("POST", `/api/lists/${sid}/proxies/${id}/decide`, { decision, reason, roleCheck: decision === "approve" && worded ? "not_barred" : "" }); toast(decision === "approve" ? "Approved." : "Sent back."); await again(); } catch (x) { fail(x); }
    };
    const revoke = async (id) => {
      const a = await window.VL.ask("Revoke this proxy?", "It stops counting. The person who appointed it can lodge a new one.", [{ name: "reason", label: "Reason", type: "text", max: 400 }], "Revoke");
      if (!a) return;
      try { await api("POST", `/api/lists/${sid}/proxies/${id}/revoke`, { reason: a.reason }); toast("Revoked."); await again(); } catch (x) { fail(x); }
    };
    return window.VL.table(["For", "Appointed by", "Acts for them", "Said about the role", "Form dated", "Counts until", "State", ""], list.proxies.map((p) => el("tr", {},
      el("td", {}, `${KIND[p.scopeKind]}: ${p.title}`), el("td", {}, `${p.principalUnit}, ${p.principalEmail}`), el("td", {}, p.holderEmail, p.holderOnFinalList === false ? el("div", { class: "note bad tiny" }, "Not on the final list: this proxy will not show in the snapshot.") : p.holderOnFinalList === null ? el("div", { class: "tiny muted" }, "No final list yet.") : null),
      el("td", {}, el("div", {}, el("b", {}, "Declared: "), p.roleDeclared), el("div", { class: "tiny" }, "Free words: ", p.holderRole || "none said")), el("td", {}, window.VL.fmtDay(p.appointedOn)), el("td", {}, window.VL.fmtDay(p.expiresOn)),
      el("td", {}, el("span", { class: "badge " + (p.state === "approved" ? "ok" : p.state === "sent" ? "info" : "bad") }, p.stateText), p.reason ? el("div", { class: "tiny" }, p.reason) : null),
      el("td", {}, el("div", { class: "row" },
        p.hasForm ? el("a", { class: "btn ghost small", href: `/api/lists/${sid}/proxies/${p.id}/form`, target: "_blank", rel: "noopener", "aria-label": "Open the form of " + p.principalUnit }, "Open the form") : null,
        p.state === "sent" ? el("button", { class: "btn small", type: "button", "aria-label": (worded ? "Approve the proxy of " + p.principalUnit + ": the holder is not in a barred role" : "Approve the proxy of " + p.principalUnit), on: { click: () => act(p.id, "approve") } }, worded ? "Approve: the holder is not in a barred role (" + list.bannedRoles.join(", ") + ")" : "Approve") : null,
        p.state === "sent" ? el("button", { class: "btn ghost small", type: "button", "aria-label": "Not approved: the proxy of " + p.principalUnit, on: { click: () => act(p.id, "send_back") } }, "Not approved") : null,
        p.canRevoke ? el("button", { class: "btn ghost small", type: "button", "aria-label": "Revoke the proxy of " + p.principalUnit, on: { click: () => revoke(p.id) } }, "Revoke") : null)))));
  }
})();
