// The Organizer's page for secret voting (CHG-TOWNHALL-20261229-SECRETVOTING). Address: /poll/#list=<list>&kind=meeting|election&ref=<meeting or election>
// Uses the Organizer's existing sign-in. Every value is put on the page as text.
(function () {
  const { el, api } = window.VL;
  const app = document.getElementById("app"), live = document.getElementById("live");
  const q = new URLSearchParams((location.hash || "").slice(1));
  const sid = q.get("list") || "", kind = q.get("kind") || "meeting", ref = q.get("ref") || "";
  const base = "/api/lists/" + encodeURIComponent(sid);
  const show = (...kids) => { app.textContent = ""; app.append(...kids); };
  const card = (...kids) => el("section", { class: "card" }, ...kids);
  const fail = (e) => { live.textContent = e.message; };
  const act = (text, fn) => { const b = el("button", { type: "button", class: "btn", on: { click: () => { b.disabled = true; live.textContent = ""; fn().catch(fail).finally(() => { b.disabled = false; }); } } }, text); return b; };
  const field = (label, type, value) => { const i = el("input", { type, value: value || "" }); return { i, row: el("label", null, label, i) }; };
  // links go out a few at a time; keep asking while more are waiting and the last call still sent some
  const sendAll = async (call) => { let r = await call(), total = r.sent; while (r.waiting > 0 && r.sent > 0 && !r.problem) { r = await call(); total += r.sent; live.textContent = "Emailing: " + total + " sent, " + r.waiting + " waiting..."; } return { ...r, sent: total }; };
  const picker = (label, options, value) => { const i = el("select", null, options.map(([v, t]) => el("option", { value: v, selected: v === value }, t))); return { i, row: el("label", null, label, i) }; };
  const MAJORITIES = [["simple", "Simple majority"], ["two_thirds", "Two thirds"], ["three_quarters", "Three quarters"]];
  const mailed = (r) => "Links emailed now: " + r.sent + ". Still waiting: " + r.waiting + "." + (r.problem ? " " + r.problem : "");

  function resultCard(r) {
    return card(el("h2", null, "Result"), el("p", null, r.voted + " of " + r.allowed + " allowed voted. " + r.note),
      r.questions.map((x) => [el("h3", null, x.title), el("p", null, x.outcome), el("ul", null, x.figures.map((f) => el("li", null, f.label + ": " + (f.votes === undefined ? "" : f.votes + " votes, ") + f.percent + "%")))]));
  }
  // before voting opens: who is present, who votes for each home and with what weight
  async function homesCard(poll) {
    const url = base + "/polls/" + poll.id + "/homes";
    const att = base + "/attendance/sessions/" + encodeURIComponent(poll.attendanceSessionId);
    const data = await api("GET", url, undefined, { fresh: true });
    const edited = new Set();
    const box = card(el("h2", null, "Homes: attendance, who votes, weight"), el("p", null, "Without a choice, the authorized voter marked present first votes. A proxy votes on this record; for a meeting's quorum, mark the home present as well. Changes stop when voting opens."));
    for (const h of data.homes) {
      const who = picker("Who votes", [["first", "First marked present"], ...h.voters.map((v) => ["voter:" + v.email, v.name + " (" + v.email + ")"]), ["proxy", "A proxy"], ["none", "Nobody"]], h.choice === "voter" ? "voter:" + h.chosen : h.choice);
      const name = field("Proxy name", "text", h.choice === "proxy" ? h.chosenName : ""), mail = field("Proxy email", "email", h.choice === "proxy" ? h.chosen : ""), weight = field(h.ownWeight ? "Weight (set for this vote)" : "Weight", "number", String(h.weight));
      weight.i.addEventListener("input", () => edited.add(h.unit));
      const people = h.voters.map((v) => el("p", { class: "row" }, el("span", null, v.name + ": " + (v.present ? "present" : "not marked")),
        v.present ? data.mayChange && act("Take the mark off", () => api("POST", att + "/unmark", { voterId: v.voterId, reason: "Corrected by the Organizer" }).then(load)) : act("Mark present", () => api("POST", att + "/mark", { voterId: v.voterId }).then(load))));
      // while some types may only attend, a person named by hand may need a type and, for a proxy, who appointed them
      const type = data.types ? picker("Type of the person named (if not checked yet)", [["", "Choose..."], ...Object.entries(data.types)], "") : null;
      const appointment = data.types ? field("For a proxy: who appointed, or the court order", "text") : null;
      const set = (weightValue) => { const x = who.i.value; return api("PUT", url, { unit: h.unit, choice: x.startsWith("voter:") ? "voter" : x, email: x.startsWith("voter:") ? x.slice(6) : mail.i.value, name: name.i.value, weight: weightValue, type: type ? type.i.value : "", appointment: appointment ? appointment.i.value : "" }).then(() => { edited.delete(h.unit); live.textContent = "Saved for home " + h.unit + "."; }); };
      box.append(el("fieldset", { class: "card" }, el("legend", null, "Home " + h.unit), people, data.mayChange ? [who.row, name.row, mail.row, type && type.row, appointment && appointment.row, weight.row, act("Save for this home", () => set(edited.has(h.unit) ? weight.i.value : "")), h.ownWeight ? act("Use the list weight", () => set("list").then(load)) : null] : null));
    }
    if (data.mayChange && poll.kind === "election") {
      const email = field("Email address of the voter to add", "email"), home = field("Home (needed if the address is on more than one)", "text");
      box.append(el("h3", null, "Add a voter to this election"), el("p", null, "For a voter added after the notice: first add them to the voter list and publish the final list again."), email.row, home.row,
        act("Add and email", () => api("POST", base + "/polls/" + poll.id + "/voters", { email: email.i.value, unit: home.i.value }).then(async (r) => { await load(); live.textContent = r.mailed ? "Added, and emailed." : "Added. The email could not go now; send it with Email attendance links."; })));
    }
    return box;
  }
  async function load() {
    const { poll, points, linkedSessionId } = await api("GET", base + "/polls?kind=" + encodeURIComponent(kind) + "&ref=" + encodeURIComponent(ref), undefined, { fresh: true });
    const parts = [el("h1", null, poll ? poll.title : "Voting")];
    if (!poll || poll.state === "set") {
      const from = field("Voting from (date and time)", "datetime-local", poll && poll.opensAt), to = field("Voting to (date and time)", "datetime-local", poll && poll.closesAt);
      const sessions = (await api("GET", base + "/attendance/sessions", undefined, { fresh: true })).sessions;
      const session = picker("Attendance session (only those marked present in it get a voting link)", sessions.filter((s) => !linkedSessionId || s.id === linkedSessionId).map((s) => [s.id, s.title + " | " + s.startsAt.replace("T", " ")]), linkedSessionId || (poll && poll.attendanceSessionId));
      const majority = points.map((x) => ({ id: x.id, field: picker(x.title, MAJORITIES, x.majority) }));
      parts.push(card(el("h2", null, "1. Voting times"), from.row, to.row, session.row, majority.length ? [el("h3", null, "Majority needed for each point"), majority.map((x) => x.field.row)] : null,
        act("Save", () => api("POST", base + "/polls", { kind, refId: ref, opensAt: from.i.value, closesAt: to.i.value, attendanceSessionId: session.i.value, majorities: Object.fromEntries(majority.map((x) => [x.id, x.field.i.value])) }).then(load))));
    }
    if (poll && poll.state === "set") {
      const code = field("Code from the email", "text"); code.i.setAttribute("inputmode", "numeric"); code.i.setAttribute("autocomplete", "one-time-code");
      parts.push(card(el("h2", null, "2. Open voting"), el("p", null, "Only those marked present get a voting link. Once opened, the times cannot be changed."),
        poll.attendancePublished ? el("p", null, "The attendance is published to members.") : act("Publish the attendance to members", () => api("POST", base + "/polls/" + poll.id + "/publish-attendance", {}).then(load)),
        act("Email the code to me", () => api("POST", base + "/polls/" + poll.id + "/code", {}).then(() => { live.textContent = "The code was emailed."; })),
        code.row, act("Open voting", () => api("POST", base + "/polls/" + poll.id + "/open", { code: code.i.value })
          .catch(async (e) => { if (e.code !== "open_warnings" || !(await window.VL.confirm("Open voting?", e.message, "Yes, open voting"))) throw e; return api("POST", base + "/polls/" + poll.id + "/open", { code: code.i.value, ackWarnings: true }); })
          .then(async (r) => { const all = await sendAll(() => api("POST", base + "/polls/" + poll.id + "/links", {})); await load(); live.textContent = mailed(all) + (r.noLink.length ? " The chosen voter is not marked present for: " + r.noLink.join(", ") + "." : ""); }))));
    }
    if (poll && poll.state === "open") {
      const unit = field("New link for one home (the old link stops working)", "text");
      parts.push(card(el("h2", null, poll.stateText), el("p", null, "From " + poll.opensAt.replace("T", " ") + " to " + poll.closesAt.replace("T", " ")), el("p", null, "Allowed: " + poll.allowed + ". Voting links sent: " + poll.mailed + ", waiting: " + poll.waiting + ". Voted: " + poll.voted + ". Attendance emails sent: " + poll.links.attendance + ".")));
      if (!poll.result) parts.push(card(act("Email links to those still waiting", () => sendAll(() => api("POST", base + "/polls/" + poll.id + "/links", {})).then(async (r) => { await load(); live.textContent = mailed(r); })), unit.row,
        act("Email a new link", () => api("POST", base + "/polls/" + poll.id + "/links", { unit: unit.i.value }).then((r) => { live.textContent = mailed(r); }))));
      else parts.push(resultCard(poll.result));
    }
    if (poll && poll.state === "set") parts.push(await homesCard(poll));
    if (poll && poll.state === "open") parts.push(card(el("p", null, el("a", { href: poll.link }, "Public page: who was allowed to vote, and the result"))));
    if (poll && poll.attendancePublished) parts.push(card(el("p", null, el("a", { href: poll.membersLink }, "Members' page: voter list, attendance and voting record"))));
    if (poll && !poll.result) {
      const att = base + "/attendance/sessions/" + encodeURIComponent(poll.attendanceSessionId);
      const seen = field("Attendance link or ID shown at the venue", "text");
      parts.push(card(el("h2", null, "Attendance"), act("Email attendance links", () => sendAll(() => api("POST", att + "/links", {})).then((r) => { live.textContent = mailed(r); })),
        kind === "meeting" ? act("Email the agenda", () => sendAll(() => api("POST", base + "/meetings/" + encodeURIComponent(ref) + "/agenda-links", {})).then((r) => { live.textContent = mailed(r); })) : null,
        seen.row, act("Mark present", () => api("POST", att + "/checkin", { code: seen.i.value }).then(() => { seen.i.value = ""; live.textContent = "Marked present."; }))));
    }
    parts.push(card(el("p", null, el("a", { href: base + "/activity.csv" }, "Download the activity log (date, time, transaction, email, IP address)"))));
    show(...parts);
  }
  if (!sid || !ref) show(card(el("p", null, "Open this page from a meeting or an election of the list.")));
  else load().catch((e) => show(card(el("p", null, e.message), e.status === 401 ? el("p", null, el("a", { href: "/" }, "Sign in first"), ", then open this page again from the meeting or election.") : null)));
  window.addEventListener("hashchange", () => location.reload());
})();
