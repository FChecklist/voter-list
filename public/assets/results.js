// Public: who was allowed to vote, and the result after voting ends (CHG-TOWNHALL-20261229-SECRETVOTING). Address: /results/#list=<list link>&vote=<vote>
(function () {
  const { el, api } = window.VL;
  const app = document.getElementById("app");
  const q = new URLSearchParams((location.hash || "").slice(1));
  const show = (...kids) => { app.textContent = ""; app.append(...kids); };
  const card = (...kids) => el("section", { class: "card" }, ...kids);
  async function start() {
    const p = await api("GET", `/api/v/${encodeURIComponent(q.get("list") || "")}/polls/${encodeURIComponent(q.get("vote") || "")}`);
    const r = p.result;
    show(el("h1", null, p.title), el("p", null, p.society + " | " + p.stateText), el("p", { class: "muted" }, "Voting is from " + p.opensAt.replace("T", " ") + " to " + p.closesAt.replace("T", " ") + "."),
      r ? card(el("h2", null, "Result"), el("p", null, r.voted + " of " + r.allowed + " allowed voted. " + r.note),
        r.questions.map((x) => [el("h3", null, x.title), el("p", null, x.outcome), el("ul", null, x.figures.map((f) => el("li", null, f.label + ": " + (f.votes === undefined ? "" : f.votes + " votes, ") + f.percent + "%")))])) : card(el("p", null, "The result is published here after voting ends.")),
      card(el("h2", null, "Allowed to vote"), el("ul", null, p.allowed.map((a) => el("li", null, a.unit + " | " + a.name)))));
  }
  window.addEventListener("hashchange", () => location.reload());
  start().catch((e) => show(card(el("p", null, e.message))));
})();
