// What the Organizer has published, for members only (CHG-TOWNHALL-20261229-PUBLISHED). Address: /published/#list=<list link> to ask for a personal link,
// and /published/#list=<list link>&l=<ID> from that email. The ID is after the #, so it reaches the server only inside the request body. Every value is put on the page as text.
(function () {
  const { el, api } = window.VL;
  const app = document.getElementById("app"), live = document.getElementById("live");
  const q = new URLSearchParams((location.hash || "").slice(1));
  const slug = q.get("list") || "", token = q.get("l") || "";
  const base = "/api/v/" + encodeURIComponent(slug) + "/published";
  const show = (...kids) => { app.textContent = ""; app.append(...kids); };
  const card = (...kids) => el("section", { class: "card" }, ...kids);
  const count = (name, c) => name + ": " + c.flats + " units" + (c.weight ? ", weight " + c.weight : "");

  function ask(message) {
    const email = el("input", { type: "email", autocomplete: "email", inputmode: "email" }), captcha = window.VL.captcha();
    const send = el("button", { type: "button", class: "btn", on: { click: () => {
      send.disabled = true; live.textContent = "";
      api("POST", base + "/link", { email: email.value.trim(), turnstileToken: captcha.token() }).then((r) => { live.textContent = r.message; }).catch((e) => { live.textContent = e.message; captcha.reset(); }).finally(() => { send.disabled = false; });
    } } }, "Email the personal link");
    show(el("h1", null, "Members only"), message ? card(el("p", null, message)) : null,
      card(el("p", null, "Type the email ID that is on the list. A personal link is sent to it."), el("label", null, "Email ID", email), captcha.node, send));
  }

  function pdf(what, poll, label) {
    const b = el("button", { type: "button", class: "btn ghost", on: { click: async () => {
      b.disabled = true; live.textContent = "Preparing the PDF...";
      try {
        const res = await fetch(base + "/" + what + ".pdf", { method: "POST", credentials: "same-origin", headers: { "x-vl": "1", "content-type": "application/json" }, body: JSON.stringify({ l: token, poll }) });
        if (!res.ok) { const j = await res.json().catch(() => null); throw new Error((j && j.error) || "The PDF could not be made."); }
        const url = URL.createObjectURL(await res.blob());
        const a = el("a", { href: url, download: what === "list" ? "voter-list.pdf" : what + ".pdf" }); document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
        live.textContent = "The PDF was saved.";
      } catch (e) { live.textContent = e.message; }
      b.disabled = false;
    } } }, label);
    return b;
  }

  function listCard(list) {
    if (!list) return card(el("h2", null, "Voter list"), el("p", null, "The list has not been published yet."));
    return card(el("h2", null, "Voter list"), el("p", null, list.label), el("p", { class: "muted" }, "Units " + list.flats + ", total weight " + list.totalWeight + "."),
      window.VL.table(["Unit", "Weight", "Name of verified voter", "Verified by", "Verified on", "Email ID"], list.rows.map((r) => el("tr", null, [r.unit, r.weight, r.name, r.verifiedBy, r.verifiedAt, r.email].map((x) => el("td", null, x))))),
      pdf("list", undefined, "Download the voter list (PDF)"));
  }

  function voteCards(p, r) {
    const heads = ["Unit", "Weight", "Present", "Attendee", "Email ID", "Marked on", "Verified by", "Note", ...(p.whoVoted ? ["Voted", "Voted on"] : [])];
    const cells = (r) => [r.unit, r.weight, r.present, r.name, r.email, r.markedAt, r.verifiedBy, r.note, ...(p.whoVoted ? [r.voted, r.votedAt] : [])];
    const out = [card(el("h2", null, p.title), el("h3", null, p.whoVoted ? "Attendance and voting record" : "Attendance"),
      el("p", { class: "muted" }, "Published " + p.publishedAt + "." + (p.frozenAt ? " Frozen when voting opened, " + p.frozenAt + "." : "")),
      el("p", null, [count("On the list", p.onList), count("attended", p.attended), ...(p.voted ? [count("voted", p.voted)] : [])].join(" | ")),
      p.why ? el("p", null, p.why) : null,
      window.VL.table(heads, p.rows.map((r) => el("tr", null, cells(r).map((x) => el("td", null, x))))),
      pdf("attendance", p.id, "Download the record (PDF)"))];
    if (r) out.push(card(el("h2", null, p.title + ": result"), el("p", null, [count("On the list", p.onList), count("attended", p.attended), ...(p.voted ? [count("voted", p.voted)] : [])].join(" | ")), el("p", null, r.note),
      r.questions.map((x) => [el("h3", null, x.title), el("p", null, x.outcome), el("ul", null, x.figures.map((f) => el("li", null, f.label + ": " + (f.votes === undefined ? "" : f.votes + " votes, ") + f.percent + "%")))]),
      pdf("result", p.id, "Download the result (PDF)")));
    return out;
  }

  async function start() {
    if (!/^[0-9a-f]{16}$/.test(slug)) { show(card(el("p", null, "This link is not complete. Please open the link again."))); return; }
    if (!token) { ask(); return; }
    let v;
    try { v = await api("POST", base + "/view", { l: token }); } catch (e) { if (e.status === 401) { ask(e.message); return; } throw e; }
    show(el("h1", null, v.society), el("p", { class: "muted" }, "For members only. Signed in as " + v.email + ". Each PDF downloaded carries this email ID."), listCard(v.list));
    // one vote at a time: each is its own small request, so a long history never stops the page
    for (const x of v.polls) {
      const box = el("div", null);
      app.append(box);
      try {
        const body = { l: token, poll: x.id };
        const record = await api("POST", base + "/vote", body);
        box.append(...voteCards(record, (await api("POST", base + "/result", body)).result));
      } catch (e) { box.append(card(el("h2", null, x.title), el("p", null, e.message))); }
    }
  }
  window.addEventListener("hashchange", () => location.reload());
  start().catch((e) => show(card(el("p", null, e.message))));
})();
