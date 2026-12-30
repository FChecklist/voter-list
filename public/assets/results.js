// For members only: the result after voting ends, with no voter data (CHG-TOWNHALL-20261229-SECRETVOTING). The signed-in team sees it here; anyone else goes on to the members' page, which asks for the personal link. Address: /results/#list=<list link>&vote=<vote>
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
        p.totals && el("p", null, [["On the list", p.totals.onList], ["attended", p.totals.attended], ["voted", p.totals.voted]].filter((t) => t[1]).map((t) => t[0] + ": " + t[1].flats + " units" + (t[1].weight ? ", weight " + t[1].weight : "")).join(" | ")),
        p.why && el("p", null, p.why),
        r.questions.map((x) => [el("h3", null, x.title), el("p", null, x.outcome), el("ul", null, x.figures.map((f) => el("li", null, f.label + ": " + (f.votes === undefined ? "" : f.votes + " votes, ") + f.percent + "%")))])) : card(el("p", null, "The result is published here after voting ends.")),
      card(el("p", null, el("a", { href: p.membersLink }, "Voter list, attendance and voting record (members only)"))));
  }
  window.addEventListener("hashchange", () => location.reload());
  start().catch((e) => {
    if (e.status === 401 || e.status === 404) location.replace("/published/#list=" + encodeURIComponent(q.get("list") || ""));
    else show(card(el("p", null, e.message)));
  });
})();
