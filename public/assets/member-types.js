// The Organizer page, under "More": the type of each person, the proof that was seen, and which types may vote. For the Organizer and co-organizers.
// Everything is text (no innerHTML). The server decides who may do what.
(function () {
  const { el, api, toast, fail } = window.VL;
  const OR = (window.OR = window.OR || {});

  OR.paintTypes = async function paintTypes(n) {
    const sid = OR.S.sid;
    const show = (d) => {
      if (!d.ready) { window.VL.fill(n, el("p", { class: "note" }, "Member types are not set up on this server yet.")); return; }
      window.VL.fill(n, rules(sid, d, show), el("h3", {}, "People"), ...d.members.map((m) => person(sid, d, m, show)));
    };
    show(await api("GET", `/api/lists/${sid}/member-types`));
  };

  function rules(sid, d, show) {
    const boxes = Object.entries(d.labels).map(([t, label]) => {
      const may = !d.voteTypes || d.voteTypes.includes(Number(t));
      return { t: Number(t), label, box: el("select", { id: "mt-v" + t }, [["yes", "May vote"], ["no", "May attend only"]].map(([v, x]) => el("option", { value: v, selected: (v === "yes") === may }, x))) };
    });
    const btn = el("button", { class: "btn brass", type: "button", on: { click: async () => {
      try { show(await api("PUT", `/api/lists/${sid}/member-types/rules`, { voteTypes: boxes.filter((b) => b.box.value === "yes").map((b) => b.t) })); toast("Saved."); } catch (e) { fail(e); }
    } } }, "Save who may vote");
    return el("div", {}, el("h3", {}, "Which types may vote"), el("p", { class: "small" }, "Each home has one vote. Once a type is set to attend only, a person whose type is not recorded cannot vote."),
      ...boxes.map((b) => el("div", {}, el("label", { for: "mt-v" + b.t }, b.label), b.box)), el("div", { class: "row" }, btn));
  }

  function person(sid, d, m, show) {
    const c = m.check;
    const err = window.VL.err();
    const select = (id, items, value) => el("select", { id }, items.map(([v, t]) => el("option", { value: v, selected: v === value }, t)));
    const fits = { Owner: [1], "Co-owner": [2], Tenant: [3, 4], Proxy: [5, 6, 7] }[m.capacity] || [];
    const type = select("mt-t" + m.voterId, fits.map((t) => [String(t), d.labels[t]]), c ? String(c.type) : String(fits[0]));
    const doc = select("mt-d" + m.voterId, [["", "No document kept here"], ...m.docs.map((x) => [x.id, `${x.docType}: ${x.filename}`])], c ? c.proofDocId : "");
    const ref = el("input", { id: "mt-r" + m.voterId, type: "text", maxlength: "200", value: c ? c.proofRef : "" });
    const isProxy = m.capacity === "Proxy";
    const owners = d.members.filter((x) => x.unit === m.unit && x.check && x.check.type <= 2);
    const by = isProxy ? select("mt-b" + m.voterId, [["", "Appointed by a court"], ...owners.map((x) => [x.voterId, x.name])], c ? c.appointedBy : "") : null;
    const event = isProxy ? select("mt-e" + m.voterId, d.events.map((e) => [`${e.kind}:${e.id}`, `${e.kind === "meeting" ? "Meeting" : "Election"}: ${e.title}`]), c && c.scopeId ? `${c.scopeKind}:${c.scopeId}` : "") : null;
    const until = isProxy ? el("input", { id: "mt-u" + m.voterId, type: "date", value: c ? c.validUntil : "" }) : null;
    const field = (label, input) => (input ? el("div", {}, el("label", { for: input.id }, label), input) : null);
    const save = el("button", { class: "btn small brass", type: "button", on: { click: async () => {
      err.clear();
      const [scopeKind, scopeId] = event ? event.value.split(":") : ["", ""];
      try { show(await api("POST", `/api/lists/${sid}/member-types/${m.voterId}`, { type: Number(type.value), proofDocId: doc.value, proofRef: ref.value, appointedBy: by ? by.value : "", scopeKind, scopeId, validUntil: until ? until.value : "" })); toast("Saved."); } catch (e) { err.show(e.message); }
    } } }, "Record as checked");
    const cancel = c && c.type >= 5 && !c.cancelledAt ? el("button", { class: "btn small ghost", type: "button", on: { click: async () => {
      try { show(await api("POST", `/api/lists/${sid}/member-types/${m.voterId}/cancel`, {})); toast("The proxy was canceled."); } catch (e) { err.show(e.message); }
    } } }, "Cancel this proxy") : null;
    return el("details", { class: "card" },
      el("summary", {}, `${m.unit} | ${m.name} | ${c ? d.labels[c.type] : "Type not checked"}${c && c.cancelledAt ? " (canceled)" : ""}`),
      el("p", { class: "small" }, `${m.email} | ${m.mobile}`),
      c ? el("p", { class: "tiny muted" }, `Checked by ${c.checkedBy}, ${window.VL.fmtDate(c.checkedAt)}.`) : null,
      field("Type", type), field("Document seen", doc), field("Or where the paper is kept", ref), field("Who appointed the proxy", by), field("Which meeting or election?", event), field("Last day the proxy counts", until),
      err, el("div", { class: "row" }, save, cancel));
  }
})();
