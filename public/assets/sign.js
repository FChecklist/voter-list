// The signer's page: /sign/<list link>/<meeting>?t=<token> for a meeting, /sign/<list link>/election/<election>?t=<token> for an election. The mailed link opens this page; it shows the result to be confirmed, and takes the email address, the 6-digit code and the choice.
// Plain page, no framework. Every value goes in as text (no innerHTML). The server decides everything; this page only shows its answer.
// The link token is read from the address and sent only to this site's own API (in the body, never in an address of the API); no resource of another site is loaded.
(function () {
  const { el, api } = window.VL;
  const parts = location.pathname.split("/").filter(Boolean); // ["sign", slug, meetingId], ["sign", slug, "election", electionId], ["sign", slug, "minutes", meetingId] (a signer of the minutes) or ["sign", slug, "minutes-read", meetingId] (a member reading the minutes)
  const isEl = parts[2] === "election", isMin = parts[2] === "minutes", isRead = parts[2] === "minutes-read";
  const slug = parts[1] || "", mid = ((isEl || isMin || isRead) ? parts[3] : parts[2]) || "";
  // The token is taken out of the address bar once read; a reload in the same tab still works because it is kept in this tab's sessionStorage. If storage fails, the address is left as it is.
  const tokenKey = "vl-sign-token:" + location.pathname;
  let token = new URLSearchParams(location.search).get("t") || "";
  if (token) {
    try { sessionStorage.setItem(tokenKey, token); history.replaceState(null, "", location.pathname); } catch (e) { /* storage or history not available: leave the address as it is */ }
  } else {
    try { token = sessionStorage.getItem(tokenKey) || ""; } catch (e) { token = ""; }
  }
  const url = (p) => (isMin || isRead ? `/api/v/${encodeURIComponent(slug)}/meetings/${encodeURIComponent(mid)}/${isMin ? "minutes-signing" : "minutes-read"}${p}` : `/api/v/${encodeURIComponent(slug)}/${isEl ? "elections" : "meetings"}/${encodeURIComponent(mid)}/signing${p}`);
  const root = document.getElementById("app");
  const WORDS = { simple: "an ordinary majority", two_thirds: "two thirds", three_quarters: "three quarters" };
  const KINDS = { annual: "Annual meeting", special: "Special meeting", committee: "Committee meeting", emergency: "Emergency meeting" };
  const OUTCOME = { passed: "Passed", not_passed: "Not passed" };
  const STATUS = { moved: "Waiting for a result", withdrawn: "Withdrawn", decided: "Decided" };
  const shell = (...kids) => root.replaceChildren(el("div", { class: "page signpage" }, el("div", { class: "hero" }, el("h1", {}, isEl ? "Confirm the result of an election" : isMin ? "Confirm the minutes of a meeting" : isRead ? "The minutes of a meeting" : "Confirm the result of a meeting")), ...kids));
  const wordsLine = (w) => (w ? el("p", { class: "note warn", id: "confirm-words" }, w) : null);
  // The server writes the time in the list's own zone, US style ("Dec 5, 2026, 6:00 PM CST"); if it sent none, the local time is shown US style without a zone, never as day-month-year.
  const place = (local, text) => text || window.VL.localTime(local) || "";

  function drawMessage(text, words, bad) {
    shell(el("section", { class: "card" }, el("p", { class: bad ? "note bad" : "note", role: bad ? "alert" : "status" }, text)), wordsLine(words));
  }

  function decisionCard(d) {
    const r = d.result;
    const bits = [];
    if (r) {
      bits.push(el("p", {}, `For ${r.for}, against ${r.against}, abstain ${r.abstain}. ${OUTCOME[r.outcome] || ""}.`));
      if (r.forWeight !== null && r.forWeight !== undefined) bits.push(el("p", { class: "small" }, `By weight (thousandths): for ${r.forWeight}, against ${r.againstWeight}, abstain ${r.abstainWeight}.`));
      if (r.quorum) bits.push(el("p", { class: "small muted" }, `Present ${r.quorum.present} of ${r.quorum.eligible}; needed for a quorum ${r.quorum.required}.${r.withoutQuorum ? " Taken without a quorum." : ""}`));
      bits.push(el("p", { class: "small muted" }, `Counted by ${r.method === "show_of_hands" ? "show of hands" : String(r.method).replace(/_/g, " ")}.`));
    }
    return el("li", { class: "card" },
      el("h3", {}, `Motion ${d.n}`), el("p", {}, d.text),
      el("p", { class: "small muted" }, `${STATUS[d.status] || d.status}. Needs ${WORDS[d.majority] || d.majority}.${d.amends ? ` Amends motion ${d.amends}.` : ""}${d.withdrawnReason ? ` Reason for withdrawing: ${d.withdrawnReason}` : ""}`),
      ...bits);
  }

  const POST_KIND = { contested: "Contested", unopposed: "Unopposed: elected without a vote", vacant: "Vacant: no candidate" };
  // the declared totals only: what the public result page shows (no ballot, no voter, no time)
  function postCard(t) {
    const cands = (t.candidates || []).map((c) => el("li", {}, `${c.name}${c.unit ? " (" + c.unit + ")" : ""}: ${c.votes} ${c.votes === 1 ? "vote" : "votes"}${c.elected ? ", elected" : ""}${c.tied ? ", tied (decided by a draw)" : ""}`));
    return el("li", { class: "card" },
      el("h3", {}, `Post ${t.n}: ${t.title}`),
      el("p", { class: "small muted" }, `${t.seats} ${t.seats === 1 ? "seat" : "seats"}. ${POST_KIND[t.kind] || t.kind}.`),
      cands.length ? el("ul", {}, cands) : el("p", { class: "small" }, "No candidate."),
      t.kind === "contested" ? el("p", { class: "small muted" }, `Ballots ${t.ballots}, blank ${t.blank}, not valid ${t.invalid}, none of the above ${t.noneOfTheAbove}.`) : null,
      t.draw ? el("p", { class: "small muted" }, `A draw decided ${t.draw.places} ${t.draw.places === 1 ? "place" : "places"} among ${t.draw.tied.length} tied candidates.`) : null);
  }
  function electionBlock(r) {
    const e = r.election, tn = r.turnout || {};
    return [
      el("section", { class: "card" }, el("h2", {}, e.title), el("p", {}, `${e.term || ""}`.trim() || null),
        el("p", { class: "small muted" }, `Count number ${r.count.no} (${r.count.kind === "recount" ? "a recount" : "the first count"}).`),
        el("p", { class: "small" }, `Voted online ${tn.online ?? 0}, on paper ${tn.paper ?? 0}${tn.proxy !== undefined ? ", by proxy " + tn.proxy : ""}, of ${tn.eligible ?? 0} on the final voter list.`)),
      el("h2", {}, "The declared totals"), el("ol", { style: "list-style:none;padding:0" }, r.totals.map(postCard)),
    ];
  }

  // the minutes as text, with the meeting's title, number, kind and date: nothing else (no person, no email address, no action item)
  function minutesBlock(v) {
    const m = v.meeting, n = v.minutes;
    return [
      el("section", { class: "card" }, el("h2", {}, m.title), el("p", {}, `Meeting number ${m.number}. ${KINDS[m.type] || m.type}. Held ${place(m.startsAtLocal, v.startsAtText)}.`)),
      el("section", { class: "card" }, el("h2", {}, `The minutes, version ${n.version}`), n.sourceText ? el("p", { class: "small muted" }, n.sourceText + (n.status === "approved" ? ". Approved." : ". A draft.")) : null,
        el("p", { id: "minutes-text", style: "white-space:pre-wrap" }, n.body)),
    ];
  }
  function drawRead(v) {
    shell(el("p", { class: "muted", id: "read-state" }, v.text), ...minutesBlock(v),
      v.signing ? el("p", { class: "small", id: "read-signing" }, `Signatures asked: ${v.signing.needed}. Given so far: ${v.signing.signed}.`) : null,
      n_fp(v.minutes.fingerprint), v.words ? el("p", { class: "note warn", id: "confirm-words" }, v.words) : null);
  }
  const n_fp = (fp) => el("section", { class: "card" }, el("h3", {}, "The fingerprint of this text"), el("p", { class: "mono tiny", id: "fingerprint", style: "word-break:break-all" }, fp));

  function drawOpen(v) {
    const m = isEl || isMin ? null : v.result.meeting;
    const email = el("input", { id: "em", type: "email", autocomplete: "email", inputmode: "email", autocapitalize: "off", spellcheck: "false", required: true, maxlength: "254", placeholder: "name@example.com" });
    const code = el("input", { id: "cd", class: "codebox", type: "text", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "6", pattern: "[0-9]{6}", required: true, placeholder: "000000" });
    const reason = el("textarea", { id: "rs", maxlength: "300", rows: "4", placeholder: "Why is it declined? (3 to 300 letters)" });
    const reasonBox = el("div", { class: "hidden", id: "reasonbox" }, el("label", { for: "rs" }, "The reason for declining"), reason);
    const err = window.VL.err(); const done = el("p", { class: "note ok hidden", role: "status" });
    const signBtn = el("button", { class: "btn brass big", type: "submit", id: "do-sign" }, "Sign with this code");
    const declineBtn = el("button", { class: "btn ghost big", type: "button", id: "do-decline" }, "Decline instead");
    let declining = false;
    const send = async (kind) => {
      err.clear();
      const body = { token, email: email.value.trim(), code: code.value.trim() };
      if (kind === "decline") body.reason = reason.value.trim();
      const btn = kind === "sign" ? signBtn : declineBtn;
      await window.VL.busy(btn, async () => {
        try {
          const j = await api("POST", url("/" + kind), body);
          form.classList.add("hidden"); done.textContent = j.text; done.classList.remove("hidden"); done.scrollIntoView({ block: "nearest" });
        } catch (e) {
          const left = e.body && e.body.attemptsLeft;
          err.show(e.message + (typeof left === "number" ? ` Tries left on this link: ${left}.` : ""));
        }
      });
    };
    declineBtn.addEventListener("click", () => {
      if (!declining) { declining = true; reasonBox.classList.remove("hidden"); declineBtn.textContent = "Send the decline"; reason.focus(); return; }
      send("decline");
    });
    const form = el("form", { novalidate: true, on: { submit: (e) => { e.preventDefault(); send("sign"); } } },
      el("label", { for: "em" }, "Email address this message came to"), email,
      el("label", { for: "cd" }, "The 6-digit code from the message"), code,
      reasonBox, err, el("div", { class: "row" }, signBtn, declineBtn));
    shell(
      el("p", { class: "muted" }, v.text),
      ...(isMin ? [el("p", { class: "small muted" }, `Answer before ${place(v.deadline, v.deadlineText)}.`), ...minutesBlock({ ...v, minutes: { ...v.minutes, sourceText: "", status: "draft" } })] : isEl ? [el("p", { class: "small muted" }, `Answer before ${place(v.deadline, v.deadlineText)}.`), ...electionBlock(v.result)] : [
      el("section", { class: "card" },
        el("h2", {}, m.title), el("p", {}, `Meeting number ${m.number}. ${KINDS[m.type] || m.type}. Starts ${place(m.startsAtLocal, v.startsAtText)}.`),
        el("p", { class: "small muted" }, `Answer before ${place(v.deadline, v.deadlineText)}.`)),
      el("h2", {}, "The result"), el("ol", { style: "list-style:none;padding:0" }, v.result.decisions.map(decisionCard)),
      v.result.secretVote ? el("section", { class: "card" }, el("h3", {}, "The secret vote"), el("p", { class: "small muted" }, `Homes allowed to vote: ${v.result.secretVote.allowed}. Voted: ${v.result.secretVote.voted}. ${v.result.secretVote.note}`),
        el("ol", {}, v.result.secretVote.questions.map((q) => el("li", {}, `${q.title}: ${q.outcome}. ${q.figures.map((f) => `${f.label} ${f.votes !== undefined ? f.votes : f.percent + "%"}`).join(", ")}.`)))) : null]),
      el("section", { class: "card" }, el("h3", {}, "What is confirmed"),
        el("p", { class: "small" }, isMin ? "The confirmation is on exactly this text, shown by this code. If the minutes change, an earlier confirmation no longer counts." : "The confirmation is on exactly this result, shown by this code. If the result changes, an earlier confirmation no longer counts."),
        el("p", { class: "mono tiny", id: "fingerprint", style: "word-break:break-all" }, v.fingerprint)),
      wordsLine(v.words),
      el("section", { class: "card" }, el("h2", {}, "Confirm by email code"), form, done));
  }

  async function load() {
    if (!slug || !mid || !token) return drawMessage("This link is not complete. Please open the whole link from the message.", "", true);
    try {
      const v = await api("POST", url("/view"), { token });
      if (isRead) { if (v.state === "open" || v.state === "approved") drawRead(v); else drawMessage(v.text, v.words, false); }
      else if (v.state === "open") drawOpen(v); else drawMessage(v.text, v.words, false);
    } catch (e) {
      if (e.status === 404 || e.status === 400) return drawMessage(e.message, "", true);
      shell(el("section", { class: "card" }, el("p", { class: "note bad", role: "alert" }, "This page could not be opened just now. Nothing was changed. Please try again."), el("div", { class: "row" }, el("button", { class: "btn brass", type: "button", on: { click: load } }, "Try again"))));
    }
  }
  load();
})();
