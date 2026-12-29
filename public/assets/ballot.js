// The page behind an emailed link (CHG-TOWNHALL-20261229-SECRETVOTING). The unique ID is the part after # in the address: the browser never sends that part to a server by itself,
// so it reaches the server only inside the request body. Every value is put on the page as text.
(function () {
  const { el, api } = window.VL;
  const app = document.getElementById("app"), live = document.getElementById("live");
  const m = /^#([vpag])=([0-9a-f]{32})([0-9a-f]{32})?$/.exec(location.hash || "");
  const kind = m && m[1], id = m && m[2];
  const voterId = m && (kind === "v" ? id : m[3]); // for the log of a ballot download
  const show = (...kids) => { app.textContent = ""; app.append(...kids); window.scrollTo(0, 0); };
  const card = (...kids) => el("section", { class: "card" }, ...kids);
  const fail = (e) => { live.textContent = e.message; };
  const button = (text, fn, ghost) => el("button", { type: "button", class: ghost ? "btn ghost" : "btn", on: { click: fn } }, text);

  async function downloadPdf(key) {
    live.textContent = "Preparing the ballot...";
    const res = await fetch("/api/ballot/pdf", { method: "POST", credentials: "same-origin", headers: { "x-vl": "1", "content-type": "application/json" }, body: JSON.stringify({ p: key, v: voterId }) });
    if (!res.ok) { const j = await res.json().catch(() => null); throw new Error((j && j.error) || "The ballot could not be opened."); }
    const url = URL.createObjectURL(await res.blob());
    const a = el("a", { href: url, download: "ballot.pdf" }); document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    live.textContent = "The ballot PDF was saved. Open it to print.";
  }
  const pdfCard = (key) => card(el("p", null, "A copy of the ballot, to print, is available for 24 hours from the time of submitting."), button("Download the ballot (PDF)", () => downloadPdf(key).catch(fail)));

  const answers = {};
  const words = (q) => {
    const a = answers[q.id];
    if (q.type === "yna") return a === "yes" ? "Yes" : a === "no" ? "No" : a === "abstain" ? "Abstain" : "Not chosen";
    if (!a || !a.length) return "Left blank";
    if (a[0] === "NOTA") return "None of the above";
    return a.map((x) => (q.options.find((o) => o.id === x) || {}).name).join(", ");
  };
  function choices(q) {
    if (q.type === "unopposed") return card(el("h2", null, q.title), el("p", null, "Elected without a vote: " + q.names.join(", ")));
    const name = "q-" + q.id;
    const row = (value, label, checked, change) => el("label", { class: "row" }, el("input", { type: "radio", name, value, checked, on: { change } }), el("span", null, label));
    if (q.type === "yna") {
      return el("fieldset", { class: "card" }, el("legend", null, q.title + (q.majority === "two_thirds" ? " (two thirds needed)" : q.majority === "three_quarters" ? " (three quarters needed)" : "")), ["yes", "no", "abstain"].map((v) => row(v, v === "yes" ? "Yes" : v === "no" ? "No" : "Abstain", answers[q.id] === v, () => { answers[q.id] = v; })));
    }
    const box = el("fieldset", { class: "card" }, el("legend", null, q.title), el("p", { class: "muted" }, "Choose up to " + q.max + "."));
    const buttons = [];
    const paint = () => buttons.forEach(({ b, value }) => { const on = (answers[q.id] || []).includes(value); b.setAttribute("aria-pressed", String(on)); b.textContent = on ? "Chosen" : "Choose"; b.className = on ? "btn" : "btn ghost"; });
    const pick = (value) => {
      const has = (answers[q.id] || []).includes(value);
      let set = (answers[q.id] || []).filter((x) => x !== value);
      if (!has) set = value === "NOTA" ? ["NOTA"] : set.filter((x) => x !== "NOTA").concat(value);
      if (value !== "NOTA" && set.length > q.max) { live.textContent = "Only " + q.max + " can be chosen for this post."; return; }
      answers[q.id] = set; live.textContent = ""; paint();
    };
    const line = (value, label) => { const b = el("button", { type: "button", "aria-label": label, on: { click: () => pick(value) } }); buttons.push({ b, value }); box.append(el("p", { class: "row" }, b, el("span", null, label))); };
    for (const o of q.options) line(o.id, o.name + " (" + o.unit + ")" + (o.statement ? ": " + o.statement : ""));
    if (q.nota) line("NOTA", "None of the above");
    paint();
    return box;
  }
  const heading = (b) => [el("h1", null, b.title), el("p", null, b.society + " | Home " + b.unit), el("p", { class: "muted" }, "Voting is from " + b.opensAt.replace("T", " ") + " to " + b.closesAt.replace("T", " ") + ". The vote is secret.")];
  const review = (b) => card(el("h2", null, "The choices"), b.questions.filter((q) => q.type !== "unopposed").map((q) => el("p", null, el("strong", null, q.title + ": "), words(q))));

  function choose(b) {
    live.textContent = "";
    show(...heading(b), ...b.questions.map(choices), button("Review the choices", () => {
      if (b.questions.some((q) => q.type === "yna" && !answers[q.id])) { live.textContent = "Please choose yes, no or abstain for every point."; return; }
      check(b, 0);
    }));
  }
  // three checks before the final submit (the owner's rule)
  const CHECKS = [
    ["Check 1 of 3: are these the choices you meant to make?", "Yes, these choices are right"],
    ["Check 2 of 3: after the final submit nothing can be changed, and no second vote is possible for this home.", "I understand"],
    ["Check 3 of 3: submit this vote now? This is final.", "Submit the final vote"],
  ];
  function check(b, n) {
    live.textContent = "";
    const go = button(CHECKS[n][1], () => {
      if (n < CHECKS.length - 1) return check(b, n + 1);
      go.disabled = true;
      api("POST", "/api/ballot/submit", { v: id, answers, confirm: "FINAL" }).then((r) => {
        show(el("h1", null, "The vote was received"), card(el("p", null, "It is final. " + (r.mailed ? "A confirmation email was sent. It does not show the choices." : "The confirmation email could not be sent, but the vote is in."))), pdfCard(r.pdfKey));
      }).catch((e) => { go.disabled = false; fail(e); });
    });
    show(...heading(b), review(b), card(el("p", null, el("strong", null, CHECKS[n][0])), go, " ", button("Go back and change", () => choose(b), true)));
  }

  async function start() {
    if (!m) { show(card(el("p", null, "This link is not complete. Please open the link from the email again."))); return; }
    if (kind === "p") { show(el("h1", null, "Ballot copy"), pdfCard(id)); return; }
    if (kind === "a") {
      const a = await api("POST", "/api/ballot/attendance", { a: id });
      const body = card(el("p", null, a.title + " | " + a.startsAt + (a.place ? " | " + a.place : "")));
      if (a.present) body.append(el("p", null, el("strong", null, "You are marked present.")));
      else if (a.online) body.append(button("Mark me present", () => api("POST", "/api/ballot/attendance", { a: id, mark: true }).then(() => start()).catch(fail)));
      else body.append(el("p", null, "Show this page, or the email, to the list team at the venue."), el("p", null, "Attendance ID: ", el("code", null, id)));
      show(el("h1", null, "Attendance"), body); return;
    }
    if (kind === "g") {
      const g = await api("POST", "/api/ballot/agenda", { g: id });
      show(el("h1", null, g.title), card(el("p", null, g.society + " | " + g.startsAt + (g.place ? " | " + g.place : "")), el("ol", null, g.items.map((x) => el("li", null, x))))); return;
    }
    const b = await api("POST", "/api/ballot/view", { v: id });
    if (b.voted) show(...heading(b), card(el("p", null, "A vote for this home has been submitted. It cannot be changed."))); else choose(b);
  }
  window.addEventListener("hashchange", () => location.reload());
  start().catch((e) => { show(card(el("p", null, e.message))); });
})();
