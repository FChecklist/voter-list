// Meetings: the stepwise page for the Organizer and co-organizers. Set up, Agenda, Rules, Notice, Attendance, Motions, Result, Minutes, Sign, Close.
// Plain page, no framework. Every value goes in as text (no innerHTML). The server is the authority: this page only calls the Meetings addresses that already exist, follows
// what the server answers, and shows a server refusal word for word as the reason. It decides no legal gate: a step is "not started", "in progress", "done" or "blocked" from
// facts the server returns (the meeting's status, the rule, the quorum, the signing state), and a button is only drawn for a person whose role may use it.
(function () {
  const { el, api } = window.VL;
  const root = document.getElementById("app");
  const S = { me: null, sid: null, mid: null, meetings: [], d: null, motions: [], votes: {}, mins: null, sessions: [], voters: [], open: null, R: {}, live: "", email: "", codeSent: false, st: {}, sure: false, votersLoaded: false };
  const list = () => (S.me ? S.me.lists.find((l) => l.id === S.sid) || null : null);
  const canSetup = () => !!list() && list().role === "organizer"; // the server's own rule: the Organizer sets up, asks for signatures, closes and approves
  const canRun = () => !!list(); // the Organizer and co-organizers run the meeting
  const LAWYER = "These numbers come from the bye-laws of the list. Please verify with a local lawyer before relying on them.";
  const TYPES = [["annual", "Annual meeting"], ["special", "Special meeting"], ["committee", "Committee meeting"], ["emergency", "Emergency meeting"]];
  const MODES = [["in_person", "In person"], ["online", "Online"], ["offline", "Offline"]];
  const MAJ = [["simple", "An ordinary majority"], ["two_thirds", "Two thirds"], ["three_quarters", "Three quarters"]];
  const METHODS = [["show_of_hands", "Show of hands"], ["online", "Online"], ["secret_ballot", "Secret ballot"], ["by_list_rule", "By the rule of the list"]];
  const maskMail = (e) => (/@[^@.]+$/.test(e) ? e.replace(/^(.)[^@]*@/, "$1****@") : e.replace(/^(.).*(@)(.).*(\..+)$/, "$1****$2$3****$4"));
  const opts = (pairs, cur) => pairs.map(([v, t]) => el("option", { value: v, selected: v === cur }, t));
  const field = (id, label, input, help) => [el("label", { for: id }, label), input, help ? el("p", { class: "tiny muted" }, help) : null];
  const text = (id, o) => el("input", { id, type: "text", autocomplete: "off", ...(o || {}) });
  const num = (id, o) => el("input", { id, type: "number", inputmode: "numeric", min: "0", ...(o || {}) });
  const intOrUndef = (v) => (String(v).trim() === "" ? undefined : Number(v));

  // ------------------------------------------------------------------------------------------------ loading
  function drawFailed(e, again) {
    root.replaceChildren(el("div", { class: "page" }, el("div", { class: "hero" }, el("h1", {}, "Meetings")),
      el("section", { class: "card" }, el("p", { class: "note bad", role: "alert" }, e && e.status === 404 ? "Meetings is not switched on for this site yet." : "This page could not be opened just now. Nothing was changed. Please try again."),
        e && e.status !== 404 && e.status !== 0 && e.message ? el("p", { class: "tiny muted" }, e.message) : null,
        el("div", { class: "row" }, el("button", { class: "btn brass", type: "button", on: { click: again } }, "Try again")))));
  }
  async function boot() {
    try {
      try { S.me = await api("GET", "/api/attendance/lists"); } catch (e) { if (e.status !== 401) throw e; S.me = null; }
      if (!S.me) { drawSignIn(); return; }
      S.me = { ...S.me, lists: S.me.lists.filter((l) => l.kind === "voter_list") };
      const want = /^#\/(soc_[0-9a-f]+)(?:\/(mtg_[0-9a-f]+))?/.exec(location.hash || "") || [];
      S.sid = S.me.lists.some((l) => l.id === want[1]) ? want[1] : S.me.lists[0] ? S.me.lists[0].id : null;
      S.mid = want[2] || null;
      if (S.sid) await loadList(); else draw();
    } catch (e) { drawFailed(e, boot); }
  }
  async function loadList() {
    S.meetings = (await api("GET", `/api/lists/${S.sid}/meetings`)).meetings;
    if (S.mid && !S.meetings.some((m) => m.id === S.mid)) S.mid = null;
    S.sessions = (await api("GET", `/api/lists/${S.sid}/attendance/sessions`)).sessions;
    await loadMeeting();
  }
  async function loadMeeting() {
    S.d = null; S.motions = []; S.votes = {}; S.mins = null;
    if (!S.mid) { S.open = "setup"; draw(); return; }
    S.d = await api("GET", `/api/lists/${S.sid}/meetings/${S.mid}`);
    S.motions = (await api("GET", `/api/lists/${S.sid}/meetings/${S.mid}/decisions`)).motions;
    S.mins = await api("GET", `/api/lists/${S.sid}/meetings/${S.mid}/minutes`);
    for (const x of S.motions) if (x.status === "moved") { try { S.votes[x.id] = (await api("GET", `/api/lists/${S.sid}/meetings/${S.mid}/motions/${x.id}/vote`)).vote; } catch (e) { S.votes[x.id] = null; } }
    S.open = plan().find((s) => s.state === "now")?.key || "setup";
    draw();
  }
  async function reload(msg) { S.R = {}; S.live = msg || ""; await loadList(); }
  async function signOut() { try { await api("POST", "/api/auth/logout", {}); } catch { /* already out */ } S.me = null; S.sid = null; S.mid = null; S.d = null; drawSignIn(); }

  // ------------------------------------------------------------------------------------------------ sign in (the same sign-in as the Attendance page)
  function drawSignIn() {
    const err = window.VL.err(); const body = [];
    if (!S.codeSent) {
      const em = el("input", { id: "em", type: "email", autocomplete: "email", required: true, value: S.email, placeholder: "name@example.com" });
      const btn = el("button", { class: "btn brass big", type: "submit" }, "Send a code"); const cap = window.VL.captcha();
      body.push(el("p", { class: "muted" }, "We will e-mail a 6-digit code. There is no password."),
        el("form", { on: { submit: async (e) => { e.preventDefault(); err.clear(); S.email = em.value.trim(); await window.VL.busy(btn, async () => { try { await api("POST", "/api/auth/start", { email: S.email, turnstileToken: cap.token() }); S.codeSent = true; drawSignIn(); } catch (x) { err.show(x.message); cap.reset(); } }); } } },
          el("label", { for: "em" }, "E-mail ID"), em, cap.node, err, el("div", { class: "row" }, btn)));
    } else {
      const cd = el("input", { id: "cd", class: "codebox", type: "text", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "14", required: true, placeholder: "000000" });
      const btn = el("button", { class: "btn brass big", type: "submit" }, "Continue");
      body.push(el("p", {}, "If this e-mail ID is set up, a 6-digit code is on its way to ", el("b", {}, maskMail(S.email)), ". It works for 10 minutes."),
        el("form", { on: { submit: async (e) => { e.preventDefault(); err.clear(); await window.VL.busy(btn, async () => { try { await api("POST", "/api/auth/verify", { email: S.email, code: cd.value }); S.codeSent = false; await boot(); } catch (x) { err.show(x.message); cd.focus(); } }); } } },
          el("label", { for: "cd" }, "The code"), cd, err,
          el("div", { class: "row" }, btn, el("button", { class: "btn ghost", type: "button", on: { click: () => { S.codeSent = false; drawSignIn(); } } }, "Use a different e-mail ID"))));
    }
    root.replaceChildren(el("div", { class: "page" }, el("div", { class: "hero" }, el("h1", {}, "Meetings"), el("p", { class: "muted" }, "Step by step: set up a meeting, send the notice, run the motions, and keep the record. For Organizers and co-organizers.")),
      el("section", { class: "step now" }, el("header", {}, el("span", { class: "dot now" }, "1"), el("h2", {}, "Sign in")), el("div", { class: "body" }, body))));
    document.getElementById("who").replaceChildren();
  }

  // ------------------------------------------------------------------------------------------------ what the server says, step by step
  // The state of each step comes only from facts the server returned. A refusal the server gave for a step is kept (S.R) and shown as the reason until the next change.
  function plan() {
    const d = S.d, has = !!d, m = has ? d.meeting.status : "none";
    const items = has ? d.agenda.length : 0, ruleSet = has && d.rule.set, q = has ? d.quorum : null;
    const people = has ? d.people : [], officers = people.some((p) => p.role === "chair") && people.some((p) => p.role === "secretary");
    const decided = S.motions.filter((x) => x.status === "decided"), moved = S.motions.filter((x) => x.status === "moved");
    const sg = has ? d.signing : null, versions = S.mins ? S.mins.versions : [];
    const running = ["open", "adjourned"].includes(m), live = ["open", "adjourned", "closed"].includes(m);
    const S_ = (key, short, title, o) => ({ key, short, title, ...o });
    const blocked = (key, why) => ({ word: "Blocked", reason: S.R[key] || why });
    const out = [
      S_("setup", "Set up", "Step 1. Set up", !has ? { word: "Not started", done: false } : { word: officers ? "Done" : "In progress", done: officers }),
      S_("agenda", "Agenda", "Step 2. Agenda", !has ? { lock: "Opens after the meeting is set up" } : { word: items ? "Done" : "Not started", done: items > 0 }),
      S_("rules", "Rules", "Step 3. Rules (notice and quorum)", !has ? { lock: "Opens after the meeting is set up" } : { word: ruleSet ? "Done" : "Not started", done: ruleSet }),
      S_("notice", "Notice", "Step 4. Notice", !has ? { lock: "Opens after the meeting is set up" } : m !== "draft" ? { word: "Done", done: true } : S.R.notice ? blocked("notice") : { word: "Not started" }),
      S_("attend", "Attendance", "Step 5. Attendance and opening", m === "draft" || !has ? { lock: "Opens after the notice is sent" } : m === "noticed" ? (S.R.attend ? blocked("attend") : { word: "In progress" }) : running ? (q && q.met ? { word: "Done", done: true } : blocked("attend", (q && q.words) || "The quorum is not met.")) : { word: "Done", done: true }),
      S_("motions", "Motions", "Step 6. Motions", !live ? { lock: "Opens after the meeting is open" } : S.R.motions ? blocked("motions") : moved.length ? { word: "In progress" } : decided.length || m === "closed" ? { word: "Done", done: true } : { word: "Not started" }),
      S_("result", "Result", "Step 7. Result", !decided.length && !moved.length ? { lock: "Opens after the first motion is moved" } : moved.length ? { word: "In progress" } : { word: "Done", done: true }),
      S_("minutes", "Minutes", "Step 8. Minutes", m !== "closed" ? { lock: "Opens after the meeting is closed" } : S.R.minutes ? blocked("minutes") : S.mins && S.mins.approved ? { word: "Done", done: true } : versions.length ? { word: "In progress" } : { word: "Not started" }),
      S_("sign", "Sign", "Step 9. Signatures on the result", !live || !decided.length ? { lock: "Opens after a motion has a result" } : S.R.sign ? blocked("sign") : !sg || !sg.asked ? { word: "Not started" } : sg.state === "final" ? { word: "Done", done: true } : sg.state === "open" ? { word: "In progress" } : blocked("sign", sg.stateText)),
      S_("close", "Close", "Step 10. Close the meeting", !live ? { lock: "Opens after the meeting is open" } : m === "closed" ? { word: "Done", done: true } : S.R.close ? blocked("close") : { word: "In progress" }),
    ];
    let nowSet = false;
    for (const s of out) {
      if (s.lock) { s.state = "locked"; s.lockedNote = "Not started. " + s.lock; s.summary = "Not started"; continue; }
      if (s.done) s.state = "done"; else if (!nowSet) { s.state = "now"; nowSet = true; } else s.state = "todo";
      s.summary = s.word + (s.reason ? ": " + s.reason : "");
      s.open = S.open === s.key;
    }
    return out;
  }
  const statusLine = (key) => {
    const s = plan().find((x) => x.key === key);
    const bad = s.word === "Blocked";
    const n = el("p", { class: bad ? "note warn" : "note", role: bad ? "alert" : "status", id: "st-" + key }, "Status: ", s.summary);
    S.st[key] = n; return n;
  };
  // One action: the server decides. A refusal is shown word for word, the step is marked blocked with that reason, and what the person typed stays where it is.
  async function act(key, err, btn, call, done) {
    err.clear();
    await window.VL.busy(btn, async () => {
      try { await call(); S.R[key] = null; await reload(done); }
      catch (e) {
        S.R[key] = e.message; err.show(e.message);
        const n = S.st[key]; if (n) { n.className = "note warn"; n.setAttribute("role", "alert"); n.textContent = "Status: Blocked: " + e.message; }
      }
    });
  }
  const none = (why) => el("p", { class: "note" }, why);
  const onlyOrganizer = () => none("Only the Organizer can do this part. A co-organizer can read it here.");

  // ------------------------------------------------------------------------------------------------ the steps
  function setupBody() {
    const kids = [statusLine("setup")];
    if (S.d) {
      const m = S.d.meeting;
      kids.push(el("p", {}, el("b", {}, m.title), ` (meeting number ${m.number}). ${m.typeText}. ${m.modeText}. ${VL_when(m.startsAt)}, ${m.place}. Status of the meeting: ${m.statusText}.`));
      kids.push(el("h3", {}, "Chair and secretary"));
      kids.push(el("ul", {}, S.d.people.map((p) => el("li", {}, `${p.roleText}: ${p.name} (${p.email})`))));
      if (canSetup() && m.status !== "closed" && m.status !== "cancelled") kids.push(rolesForm());
      else if (!canSetup()) kids.push(onlyOrganizer());
      kids.push(el("div", { class: "row" }, el("button", { class: "btn ghost", type: "button", on: { click: () => { S.mid = null; S.d = null; S.open = "setup"; draw(); } } }, "Choose another meeting")));
      return kids;
    }
    if (S.meetings.length) {
      kids.push(el("h3", {}, "Meetings of this list"), el("ul", { class: "plain" }, S.meetings.map((m) => el("li", {}, el("button", { class: "btn ghost", type: "button", on: { click: async () => { S.mid = m.id; await loadMeeting().catch((e) => drawFailed(e, loadMeeting)); } } }, `${m.title}, ${VL_when(m.startsAt)} (${m.statusText})`)))));
    }
    kids.push(canSetup() ? newForm() : onlyOrganizer());
    return kids;
  }
  const VL_when = (s) => window.VL.localTime(s) || s;
  function newForm() {
    const err = window.VL.err();
    const t = text("n-title", { maxlength: "80", required: true }), ty = el("select", { id: "n-type" }, opts(TYPES)), at = el("input", { id: "n-at", type: "datetime-local", required: true });
    const pl = text("n-place", { maxlength: "120", required: true }), md = el("select", { id: "n-mode" }, opts(MODES));
    const se = el("select", { id: "n-att" }, [el("option", { value: "" }, "None yet"), ...S.sessions.map((x) => el("option", { value: x.id }, `${x.title}, ${VL_when(x.startsAt)}`))]);
    const btn = el("button", { class: "btn brass", type: "submit", id: "n-go" }, "Create the meeting");
    return el("form", { novalidate: true, on: { submit: (e) => { e.preventDefault(); act("setup", err, btn, async () => { const j = await api("POST", `/api/lists/${S.sid}/meetings`, { title: t.value.trim(), type: ty.value, startsAt: at.value, place: pl.value.trim(), mode: md.value, ...(se.value ? { attendanceSessionId: se.value } : {}) }); S.mid = j.meeting.id; }, "The meeting was created."); } } },
      el("h3", {}, "A new meeting"), field("n-title", "Title", t), field("n-type", "Kind of meeting", ty), field("n-at", "Date and time", at, "The time of the list's own place."), field("n-place", "Place", pl), field("n-mode", "How it is held", md),
      field("n-att", "Attendance session to count the quorum from", se, "An attendance session is made on the Attendance screen. It can also be linked later from this step."), err, el("div", { class: "row" }, btn));
  }
  function rolesForm() {
    const err = window.VL.err();
    const cn = text("r-cn", { maxlength: "60" }), ce = el("input", { id: "r-ce", type: "email", autocomplete: "off", maxlength: "254" }), sn = text("r-sn", { maxlength: "60" }), se = el("input", { id: "r-se", type: "email", autocomplete: "off", maxlength: "254" });
    const btn = el("button", { class: "btn brass", type: "submit", id: "r-go" }, "Save the chair and the secretary");
    return el("form", { novalidate: true, on: { submit: (e) => { e.preventDefault(); act("setup", err, btn, () => api("PUT", `/api/lists/${S.sid}/meetings/${S.mid}/roles`, { chair: { name: cn.value.trim(), email: ce.value.trim() }, secretary: { name: sn.value.trim(), email: se.value.trim() } }), "The chair and the secretary were saved."); } } },
      field("r-cn", "Name of the chair", cn), field("r-ce", "E-mail ID of the chair", ce), field("r-sn", "Name of the secretary", sn), field("r-se", "E-mail ID of the secretary", se), err, el("div", { class: "row" }, btn));
  }

  function removeBtn(i) {
    const err = window.VL.err(); const b = el("button", { class: "btn ghost small", type: "button", "aria-label": "Remove: " + i.title }, "Remove");
    b.addEventListener("click", () => act("agenda", err, b, () => api("DELETE", `/api/lists/${S.sid}/meetings/${S.mid}/agenda/${i.id}`), "The item was removed."));
    return el("span", {}, b, err);
  }
  function agendaBody() {
    const d = S.d, kids = [statusLine("agenda")];
    kids.push(d.agenda.length ? el("ol", {}, d.agenda.map((i) => el("li", {}, `${i.title} (${i.kindText}${i.minutes ? ", " + i.minutes + " minutes" : ""}) `,
      canSetup() && d.meeting.status === "draft" ? removeBtn(i) : null))) : el("p", { class: "muted" }, "No item yet."));
    if (!canSetup()) { kids.push(onlyOrganizer()); return kids; }
    if (d.meeting.status !== "draft") { kids.push(none("The notice has been sent, so the agenda is fixed. A change needs the notice to be withdrawn and sent again; that is not on this page yet.")); return kids; }
    const err = window.VL.err();
    const t = text("a-title", { maxlength: "120", required: true }), k = el("select", { id: "a-kind" }, opts([["information", "For information"], ["decision", "For decision"]])), mn = num("a-min", { min: "1", max: "600" });
    const btn = el("button", { class: "btn brass", type: "submit", id: "a-go" }, "Add the item");
    kids.push(el("form", { novalidate: true, on: { submit: (e) => { e.preventDefault(); act("agenda", err, btn, () => api("POST", `/api/lists/${S.sid}/meetings/${S.mid}/agenda`, { title: t.value.trim(), kind: k.value, minutes: intOrUndef(mn.value) }), "The item was added."); } } },
      field("a-title", "Title of the item", t), field("a-kind", "Kind", k), field("a-min", "Minutes planned (optional)", mn), err, el("div", { class: "row" }, btn)));
    return kids;
  }

  function rulesBody() {
    const d = S.d, r = d.rule, kids = [statusLine("rules")];
    kids.push(r.set ? el("div", {}, el("p", {}, `${r.typeText}: notice of ${r.noticeDays} days. ${r.quorumText}.`), r.clause ? el("p", { class: "small" }, "Bye-law clause: " + r.clause) : null)
      : el("p", { class: "muted" }, `The notice period and the quorum for a ${r.typeText.toLowerCase()} are not set yet.`));
    kids.push(el("p", { class: "note warn", id: "lawyer" }, LAWYER));
    if (!canSetup()) { kids.push(onlyOrganizer()); return kids; }
    if (d.meeting.status !== "draft" && d.meeting.status !== "noticed" && !running()) return kids;
    const err = window.VL.err();
    const nd = num("q-days", { max: "365", value: r.set ? String(r.noticeDays) : "" }), qp = num("q-pct", { max: "100", value: r.set ? String(r.quorumPercent) : "" });
    const cl = text("q-clause", { maxlength: "200", value: r.set ? r.clause : "" }), ac = text("q-adj", { maxlength: "300", value: r.set ? r.adjournClause : "" });
    const btn = el("button", { class: "btn brass", type: "submit", id: "q-go" }, r.set ? "Save the rule again" : "Save the rule");
    kids.push(el("form", { novalidate: true, on: { submit: (e) => { e.preventDefault(); act("rules", err, btn, () => api("PUT", `/api/lists/${S.sid}/meetings/rules/${d.meeting.type}`, { noticeDays: intOrUndef(nd.value), quorumPercent: intOrUndef(qp.value), clause: cl.value.trim(), adjournClause: ac.value.trim() }), "The rule was saved."); } } },
      field("q-days", "Days of notice", nd, "Type the number the bye-laws give for this kind of meeting."), field("q-pct", "Quorum, in percent of the people who may attend", qp, "Type 0 only if the bye-laws ask for no quorum."),
      field("q-clause", "Bye-law clause (optional)", cl), field("q-adj", "What the bye-laws say when there is no quorum (optional)", ac), err, el("div", { class: "row" }, btn)));
    return kids;
  }
  const running = () => !!S.d && ["open", "adjourned"].includes(S.d.meeting.status);

  function noticeBody() {
    const d = S.d, kids = [statusLine("notice")];
    const n = d.notices[d.notices.length - 1];
    if (d.meeting.status !== "draft") {
      kids.push(el("p", {}, n ? `Notice version ${n.version} was sent to ${n.recipients} ${n.recipients === 1 ? "person" : "people"}.` : "The notice was sent."));
      return kids;
    }
    kids.push(el("p", {}, `The agenda has ${d.agenda.length} ${d.agenda.length === 1 ? "item" : "items"}. The rule for this kind of meeting is ${d.rule.set ? "set" : "not set"}.`));
    if (!canSetup()) { kids.push(onlyOrganizer()); return kids; }
    const err = window.VL.err(); const btn = el("button", { class: "btn brass", type: "button", id: "ntc-go" }, "Send the notice");
    btn.addEventListener("click", () => act("notice", err, btn, () => api("POST", `/api/lists/${S.sid}/meetings/${S.mid}/notice`, {}), "The notice was sent."));
    kids.push(el("p", { class: "small muted" }, "The server checks the notice period against the rule and tells why if it cannot go out."), err, el("div", { class: "row" }, btn));
    return kids;
  }

  function attendBody() {
    const d = S.d, kids = [statusLine("attend")];
    kids.push(el("p", {}, d.meeting.attendanceSessionId ? "An attendance session is linked to this meeting." : "No attendance session is linked to this meeting yet."),
      el("p", {}, el("a", { class: "btn ghost", id: "att-link", href: `/attendance/#/${S.sid}` }, "Open the Attendance screen")));
    if (d.quorum) kids.push(el("p", { id: "quorum-words" }, d.quorum.words));
    const err = window.VL.err();
    const again = el("button", { class: "btn ghost", type: "button", id: "att-again" }, "Check the quorum again");
    again.addEventListener("click", () => window.VL.busy(again, async () => { try { await reload("The quorum was checked again."); } catch (e) { err.show(e.message); } }));
    const row = [again];
    if (canRun() && d.meeting.status === "noticed") {
      const go = el("button", { class: "btn brass", type: "button", id: "open-go" }, "Open the meeting");
      go.addEventListener("click", () => act("attend", err, go, () => api("POST", `/api/lists/${S.sid}/meetings/${S.mid}/open`, {}), "The meeting is open."));
      row.unshift(go);
    }
    kids.push(err, el("div", { class: "row" }, row));
    return kids;
  }

  function motionsBody() {
    const d = S.d, kids = [statusLine("motions")];
    const moved = S.motions.filter((x) => x.status === "moved");
    for (const x of S.motions.filter((y) => y.status !== "moved")) kids.push(el("p", { class: "small" }, `Motion ${x.n}: ${x.statusText}${x.result ? ", " + x.result.outcomeText : ""}.`));
    for (const x of moved) kids.push(motionCard(x));
    if (!moved.length && !S.motions.length) kids.push(el("p", { class: "muted" }, "No motion has been moved."));
    if (d.meeting.status === "open" && canRun()) kids.push(moveForm());
    else if (d.meeting.status !== "open") kids.push(none("Motions can be moved while the meeting is open."));
    return kids;
  }
  function moveForm() {
    const err = window.VL.err(); const items = S.d.agenda.filter((i) => i.kind === "decision");
    if (!items.length) return none("No agenda item is marked for decision, so no motion can be moved.");
    if (!S.votersLoaded) { S.votersLoaded = true; api("GET", `/api/lists/${S.sid}/records?status=approved&limit=200`).then((j) => { S.voters = j.records.filter((r) => r.canVote); draw(); }).catch(() => { S.voters = []; draw(); }); return el("p", { class: "muted", role: "status" }, "Loading the people who may move a motion…"); }
    const it = el("select", { id: "x-item" }, items.map((i) => el("option", { value: i.id }, i.title)));
    const tx = el("textarea", { id: "x-text", maxlength: "1000", rows: "3", required: true }), mj = el("select", { id: "x-maj" }, opts(MAJ));
    const who = () => S.voters.map((v) => el("option", { value: v.id }, `${v.unit}, ${v.name}`));
    const mv = el("select", { id: "x-mover" }, who()), sc = el("select", { id: "x-sec" }, who());
    const btn = el("button", { class: "btn brass", type: "submit", id: "x-go" }, "Move the motion");
    return el("form", { novalidate: true, on: { submit: (e) => { e.preventDefault(); act("motions", err, btn, () => api("POST", `/api/lists/${S.sid}/meetings/${S.mid}/motions`, { itemId: it.value, text: tx.value.trim(), majority: mj.value, moverVoterId: mv.value, seconderVoterId: sc.value }), "The motion was moved."); } } },
      el("h3", {}, "Move a motion"), field("x-item", "Agenda item", it), field("x-text", "The motion", tx), field("x-maj", "Majority needed", mj), field("x-mover", "Moved by", mv), field("x-sec", "Seconded by", sc), err, el("div", { class: "row" }, btn));
  }
  function motionCard(x) {
    const v = S.votes[x.id], p = (s) => `/api/lists/${S.sid}/meetings/${S.mid}/motions/${x.id}/${s}`;
    const kids = [el("h3", {}, `Motion ${x.n}`), el("p", {}, x.text), el("p", { class: "small muted" }, `Needs ${x.majorityText.toLowerCase()}. Moved by ${x.mover.name}, seconded by ${x.seconder.name}.`)];
    if (!canRun()) return el("section", { class: "card" }, kids);
    const err = window.VL.err();
    if (v && v.state === "open") {
      kids.push(el("p", { id: "vote-open-" + x.n }, `The vote is open. ${v.cast} of ${v.mayVote} have voted.`), v.notice ? el("p", { class: "small muted" }, v.notice) : null);
      if (canSetup()) { const b = el("button", { class: "btn brass", type: "button", id: "vote-close-" + x.n }, "Close the vote and count it"); b.addEventListener("click", () => act("motions", err, b, () => api("POST", p("vote/close"), {}), "The vote was closed and counted.")); kids.push(b); }
    } else {
      const f = window.VL.err();
      const me = el("select", { id: `c-m-${x.n}` }, opts(METHODS)), fo = num(`c-for-${x.n}`), ag = num(`c-ag-${x.n}`), ab = num(`c-ab-${x.n}`, { value: "0" });
      const cn = text(`c-cn-${x.n}`, { maxlength: "60" }), ce = el("input", { id: `c-ce-${x.n}`, type: "email", autocomplete: "off", maxlength: "254" });
      const go = el("button", { class: "btn brass", type: "submit", id: "c-go-" + x.n }, "Record the counts");
      kids.push(el("form", { novalidate: true, on: { submit: (e) => { e.preventDefault(); act("motions", f, go, () => api("POST", p("result"), { method: me.value, for: intOrUndef(fo.value), against: intOrUndef(ag.value), abstain: intOrUndef(ab.value), countedBy: [{ name: cn.value.trim(), email: ce.value.trim() }] }), `The counts for motion ${x.n} were recorded.`); } } },
        el("h4", {}, "Type in the counts"), field(`c-m-${x.n}`, "How the vote was taken", me), field(`c-for-${x.n}`, "For", fo), field(`c-ag-${x.n}`, "Against", ag), field(`c-ab-${x.n}`, "Abstain", ab),
        field(`c-cn-${x.n}`, "Name of a person who counted (not the chair)", cn), field(`c-ce-${x.n}`, "E-mail ID of that person", ce), f, el("div", { class: "row" }, go)));
      if (canSetup()) { const b = el("button", { class: "btn ghost", type: "button", id: "vote-open-go-" + x.n }, "Or open an online vote instead"); b.addEventListener("click", () => act("motions", err, b, () => api("POST", p("vote/open"), {}), "The vote is open.")); kids.push(b); }
      const wr = text(`w-${x.n}`, { maxlength: "300" }); const wb = el("button", { class: "btn ghost", type: "button", id: "wd-go-" + x.n }, "Withdraw the motion");
      wb.addEventListener("click", () => act("motions", err, wb, () => api("POST", p("withdraw"), { reason: wr.value.trim() }), `Motion ${x.n} was withdrawn.`));
      kids.push(field(`w-${x.n}`, "Reason for withdrawing (needed to withdraw)", wr), wb);
    }
    kids.push(err);
    return el("section", { class: "card" }, kids);
  }

  function resultBody() {
    const kids = [statusLine("result")];
    for (const x of S.motions) {
      const r = x.result;
      kids.push(el("section", { class: "card" }, el("h3", {}, `Motion ${x.n}`), el("p", {}, x.text),
        r ? [el("p", { id: "res-" + x.n }, `${r.outcomeText}. For ${r.for}, against ${r.against}, abstain ${r.abstain}. ${r.methodText}.`),
          r.quorum ? el("p", { class: "small muted" }, `Present ${r.quorum.present}; needed for a quorum ${r.quorum.required}; who may attend ${r.quorum.eligible}.${r.withoutQuorum ? " " + r.withoutQuorumText : ""}`) : null,
          r.countedBy.length ? el("p", { class: "small muted" }, "Counted by " + r.countedBy.map((c) => c.name).join(", ") + ".") : null]
        : el("p", { class: "small muted" }, x.status === "withdrawn" ? `Withdrawn. ${x.withdrawnReason}` : "Waiting for a result.")));
    }
    kids.push(el("p", { class: "small muted" }, "This is the record of what was entered. It cannot be changed afterwards."));
    return kids;
  }

  function minutesBody() {
    const kids = [statusLine("minutes")], mn = S.mins, vs = mn.versions;
    if (vs.length) kids.push(el("ul", {}, vs.map((v) => el("li", {}, `Version ${v.version}: ${v.statusText}. ${v.sourceText}.`))));
    if (mn.latest) kids.push(el("p", { class: "small", id: "min-body", style: "white-space:pre-wrap" }, mn.latest.body));
    if (!canRun()) return kids;
    const err = window.VL.err(), latest = mn.latest;
    if (latest && latest.status === "draft" && latest.source === "ai" && !latest.acceptedAt) {
      const b = el("button", { class: "btn brass", type: "button", id: "min-accept" }, "Mark as read by a person");
      b.addEventListener("click", () => act("minutes", err, b, () => api("POST", `/api/lists/${S.sid}/meetings/${S.mid}/minutes/${latest.id}/accept`, {}), "The draft was accepted."));
      kids.push(b);
    }
    if (latest && latest.status === "draft" && canSetup()) {
      const sel = el("select", { id: "min-in" }, S.meetings.filter((m) => m.id !== S.mid).map((m) => el("option", { value: m.id }, `${m.title}, ${VL_when(m.startsAt)}`)));
      const b = el("button", { class: "btn brass", type: "button", id: "min-approve" }, "Approve these minutes");
      b.addEventListener("click", () => act("minutes", err, b, () => api("POST", `/api/lists/${S.sid}/meetings/${S.mid}/minutes/${latest.id}/approve`, { approvedInMeetingId: sel.value }), "The minutes were approved."));
      kids.push(...field("min-in", "Approved at which later meeting", sel), b);
    }
    const body = el("textarea", { id: "min-text", rows: "8", maxlength: "20000" }), src = el("select", { id: "min-src" }, opts([["human", "Written by a person"], ["ai", "Written by an AI helper"]])), why = text("min-why", { maxlength: "300" });
    const btn = el("button", { class: "btn brass", type: "submit", id: "min-go" }, vs.length ? "Save a corrected version" : "Save the draft");
    kids.push(el("form", { novalidate: true, on: { submit: (e) => { e.preventDefault(); act("minutes", err, btn, () => api("POST", `/api/lists/${S.sid}/meetings/${S.mid}/minutes`, { body: body.value, source: src.value, ...(vs.length ? { reason: why.value.trim() } : {}) }), "The minutes were saved."); } } },
      el("h3", {}, vs.length ? "A corrected version" : "Write the minutes"), field("min-text", "The minutes", body), field("min-src", "Who wrote the draft", src), vs.length ? field("min-why", "Why it changed", why) : null, err, el("div", { class: "row" }, btn)));
    return kids;
  }

  function signBody() {
    const d = S.d, sg = d.signing, kids = [statusLine("sign")];
    if (sg && sg.asked) {
      kids.push(el("p", { id: "sign-state" }, sg.stateText));
      if (sg.counts) kids.push(el("p", { class: "small" }, `${sg.threshold} of ${sg.askedCount} needed. Signed ${sg.counts.signed}, declined ${sg.counts.declined}, waiting ${sg.counts.waiting}.`));
      if (sg.signers) kids.push(el("ul", {}, sg.signers.map((s) => el("li", {}, `${s.label}: ${s.state}${s.reason ? ". Reason: " + s.reason : ""}`))));
      if (sg.words) kids.push(el("p", { class: "note warn" }, sg.words));
    }
    if (!canSetup()) { kids.push(onlyOrganizer()); return kids; }
    if (sg && (sg.state === "final" || sg.state === "mismatch")) return kids;
    const err = window.VL.err();
    const em = el("textarea", { id: "s-emails", rows: "4", autocomplete: "off", spellcheck: "false" }), th = num("s-th", { min: "1" }), dl = el("input", { id: "s-dl", type: "datetime-local" });
    const btn = el("button", { class: "btn brass", type: "submit", id: "s-go" }, sg && sg.asked ? "Ask the signers again" : "Ask the signers");
    kids.push(el("form", { novalidate: true, on: { submit: (e) => { e.preventDefault(); act("sign", err, btn, () => api("POST", `/api/lists/${S.sid}/meetings/${S.mid}/signing`, { signers: em.value.split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean), threshold: intOrUndef(th.value), deadline: dl.value }), "The signers were asked. Each one gets a personal link by e-mail."); } } },
      el("h3", {}, "Ask people to sign the result"), field("s-emails", "E-mail IDs of the people asked, one on each line", em), field("s-th", "How many must sign", th), field("s-dl", "Answer before", dl, "Each person gets a link and a code by e-mail."), err, el("div", { class: "row" }, btn)));
    return kids;
  }

  function closeBody() {
    const d = S.d, kids = [statusLine("close")];
    if (d.meeting.status === "closed") { kids.push(el("p", {}, "The meeting is closed.")); return kids; }
    if (!canSetup()) { kids.push(onlyOrganizer()); return kids; }
    const err = window.VL.err();
    if (!S.sure) {
      const b = el("button", { class: "btn brass", type: "button", id: "close-ask" }, "Close the meeting");
      b.addEventListener("click", () => { S.sure = true; draw(); window.VL.focusStep("close"); });
      kids.push(el("p", { class: "small muted" }, "Closing ends the meeting. Minutes are written after it is closed."), b);
      return kids;
    }
    const go = el("button", { class: "btn brass", type: "button", id: "close-go" }, "Yes, close the meeting"), back = el("button", { class: "btn ghost", type: "button", id: "close-back" }, "Not now");
    go.addEventListener("click", () => { S.sure = false; act("close", err, go, () => api("POST", `/api/lists/${S.sid}/meetings/${S.mid}/close`, {}), "The meeting is closed."); });
    back.addEventListener("click", () => { S.sure = false; draw(); });
    kids.push(el("p", {}, "Close this meeting now?"), err, el("div", { class: "row" }, go, back));
    return kids;
  }

  // ------------------------------------------------------------------------------------------------ the page
  const BODIES = { setup: setupBody, agenda: agendaBody, rules: rulesBody, notice: noticeBody, attend: attendBody, motions: motionsBody, result: resultBody, minutes: minutesBody, sign: signBody, close: closeBody };
  function draw() {
    S.st = {};
    const who = document.getElementById("who");
    who.replaceChildren(el("span", { class: "tiny" }, S.me.email), " ", el("button", { class: "btn ghost small", type: "button", on: { click: signOut } }, "Sign out"));
    const l = list(); const go = (k) => { S.open = k; draw(); window.VL.focusStep(k); };
    if (!l) { root.replaceChildren(el("div", { class: "page" }, el("div", { class: "hero" }, el("h1", {}, "Meetings")), el("section", { class: "card" }, el("p", { class: "note" }, "No Voter List was found for this sign-in. Meetings is for a Voter List.")))); return; }
    const steps = plan().map((s) => ({ ...s, body: () => BODIES[s.key]() }));
    const pick = S.me.lists.length > 1 ? el("p", {}, el("label", { for: "list-pick" }, "List "), el("select", { id: "list-pick", on: { change: async (e) => { S.sid = e.currentTarget.value; S.mid = null; await loadList().catch((x) => drawFailed(x, loadList)); } } }, S.me.lists.map((x) => el("option", { value: x.id, selected: x.id === S.sid }, x.name)))) : null;
    const note = S.d && S.d.meeting.status === "cancelled" ? el("p", { class: "note warn", role: "status" }, "This meeting was cancelled.") : null;
    root.replaceChildren(el("div", { class: "page" }, el("div", { class: "hero" }, el("h1", {}, "Meetings"), el("p", { class: "muted" }, l.name, " (", l.role === "organizer" ? "Organizer" : "Co-organizer", ")", S.d ? ": " + S.d.meeting.title : "")), pick,
      el("p", { class: S.live ? "note ok" : "hidden", role: "status", id: "live" }, S.live), note, window.VL.stepbar(steps, go), window.VL.stepcards(steps, go),
      el("section", { class: "card" }, el("h2", {}, "Not on this page yet"), el("p", { class: "small" }, "Withdrawing and re-sending a notice, postponing, adjourning, declaring an interest, a secret ballot, follow-up actions and the public page are not on this page yet. The server has them.")),
      el("p", { class: "tiny muted" }, "Rules are shown as the Organizer typed them. Please verify with a local lawyer.")));
  }
  boot();
})();
