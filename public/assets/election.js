// Elections: the stepwise page for the election team. Set up, Notice, Nominations, Final candidates, Voting, Count, Challenge, Declare, Sign, Report.
// Plain page, no framework, no storage. Every value goes in as text (never as HTML). The server is the authority: this page only calls the Elections addresses that already exist,
// follows what the server answers, and shows a server refusal word for word as the reason. It decides no gate itself: a step is "not started", "in progress", "done" or "blocked"
// from facts the server returned (the election's status, the signing state), and a button is drawn only for a person whose role may use it.
// Ballot secrecy: the page shows only what the existing answers give that person. It never asks for a ballot, a receipt or a running count; the count is read only once the server's
// status says there is one, and what the server refuses to a role is never drawn.
// Two sign-ins, as the server has them: the Organizer and co-organizers sign in as staff (#/<list>/<election>); the inspector of elections, a counting agent and an observer sign in with the
// email code on the list's common link (#/v/<link>/<election>).
(function () {
  const { el } = window.VL;
  // Every read and write of this page goes around the browser cache: the public answers may be kept for 30 seconds, and this page reads right after its own writes.
  const api = (method, path, body) => window.VL.api(method, path, body, { fresh: true });
  const root = document.getElementById("app");
  const S = { mode: null, me: null, sid: null, slug: null, eid: null, elections: [], efind: "", eshown: 20, d: null, noms: null, cnt: null, chal: null, sg: null, rep: null, roles: [], F: null, answer: null, trailN: 20, paperOn: false,
    open: "setup", R: {}, ask: null, st: {}, drafts: {}, drawn: "", clear: null, busy: false, gen: 0, email: "", codeSent: false, signKind: null, link: "", signed: false };
  const list = () => (S.me ? S.me.lists.find((l) => l.id === S.sid) || null : null);
  const staff = () => S.mode === "staff";
  const isOrg = () => staff() && !!list() && list().role === "organizer";
  const has = (r) => S.roles.includes(r);
  const isRO = () => has("returning_officer");
  const isTeam = () => has("returning_officer") || has("counting_agent");
  // The one status region of the page lives outside the part that is redrawn, so a screen reader hears each new message.
  const liveEl = document.getElementById("live") || (() => { const n = el("p", { id: "live", role: "status" }); document.body.append(n); return n; })();
  const announce = (msg, bad) => { liveEl.className = msg ? (bad ? "note warn" : "note ok") : ""; liveEl.textContent = msg || ""; };
  // Per-election state (the second-step question, refusals, what was typed, every read) and per-list state (the elections, the find box) start again on a switch. A read that was
  // started before a switch finds a different generation when it comes back and is ignored.
  const resetElection = () => { S.gen++; S.ask = null; S.R = {}; S.drafts = {}; S.drawn = ""; S.st = {}; S.open = "setup"; S.d = null; S.noms = null; S.cnt = null; S.chal = null; S.sg = null; S.rep = null; S.roles = []; S.F = null; S.answer = null; S.trailN = 20; S.paperOn = false; announce(""); };
  const resetList = () => { resetElection(); S.elections = []; S.efind = ""; S.eshown = 20; S.eid = null; };
  const LAWYER = "These rules come from the bylaws of the association and the law where it is. Please verify with a local lawyer before relying on them.";
  const STATUS = { draft: "Draft (not public)", notice: "Notice issued, nominations", candidates_final: "Final candidate list published", voting: "Voting", closed: "Voting closed, waiting for the count", counted: "Counted, time for challenges", declared: "Result declared", cancelled: "Canceled" };
  const RANK = { draft: 0, notice: 1, candidates_final: 2, voting: 3, closed: 4, counted: 5, declared: 6 };
  const MODES = [["online", "Online"], ["in_person", "In person"], ["offline", "Offline (paper)"], ["mixed", "Mixed: online and in person"]];
  const ROLE_WORDS = { returning_officer: "inspector of elections", counting_agent: "counting agent", observer: "observer" };
  const opts = (pairs, cur) => pairs.map(([v, t]) => el("option", { value: v, selected: v === cur }, t));
  const field = (id, label, input, help) => [el("label", { for: id }, label), input, help ? el("p", { class: "tiny muted" }, help) : null];
  const text = (id, o) => el("input", { id, type: "text", autocomplete: "off", ...(o || {}) });
  const num = (id, o) => el("input", { id, type: "number", inputmode: "numeric", min: "0", ...(o || {}) });
  const when = (id, v) => el("input", { id, type: "datetime-local", value: v || "" });
  const intOrUndef = (v) => (String(v).trim() === "" ? undefined : Number(v));
  const maskMail = (e) => (/@[^@.]+$/.test(e) ? e.replace(/^(.)[^@]*@/, "$1****@") : e.replace(/^(.).*(@)(.).*(\..+)$/, "$1****$2$3****$4"));
  const plural = (n, a, b) => `${n} ${n === 1 ? a : b || a + "s"}`;
  const none = (why) => el("p", { class: "note" }, why);
  const onlyOrganizer = () => none("Only the Organizer can do this part. A co-organizer can read it here.");
  const onlyRO = () => none("Only the inspector of elections can do this part.");
  const electionName = () => `"${S.d.title}"`;
  const setHash = () => { try { location.hash = S.mode === "official" ? `#/v/${S.slug}${S.eid ? "/" + S.eid : ""}` : S.sid ? `#/${S.sid}${S.eid ? "/" + S.eid : ""}` : ""; } catch { /* the address bar is only a convenience */ } };

  // ------------------------------------------------------------------------------------------------ loading
  function drawFailed(e, again) {
    root.replaceChildren(el("div", { class: "page" }, el("div", { class: "hero" }, el("h1", {}, "Elections")),
      el("section", { class: "card" }, el("p", { class: "note bad", role: "alert" }, e && e.status === 404 ? "Elections is not switched on for this site yet, or this link is not valid." : "This page could not be opened just now. Nothing was changed. Please try again."),
        e && e.status !== 404 && e.status !== 0 && e.message ? el("p", { class: "tiny muted" }, e.message) : null,
        el("div", { class: "row" }, el("button", { class: "btn brass", type: "button", on: { click: again } }, "Try again")))));
  }
  const parseHash = () => { const v = /^#\/v\/([0-9a-f]{16})(?:\/(elc_[0-9a-f]+))?/.exec(location.hash || ""); if (v) return { official: true, slug: v[1], eid: v[2] || null }; const s = /^#\/(soc_[0-9a-f]+)(?:\/(elc_[0-9a-f]+))?/.exec(location.hash || "") || []; return { official: false, sid: s[1] || null, eid: s[2] || null }; };
  async function boot() {
    try {
      const h = parseHash();
      S.me = null; S.d = null;
      if (h.official) {
        S.mode = "official"; S.slug = h.slug; S.sid = null; resetList(); S.eid = h.eid;
        await loadList(); return;
      }
      S.mode = "staff";
      try { S.me = await api("GET", "/api/attendance/lists"); } catch (e) { if (e.status !== 401) throw e; S.me = null; }
      if (!S.me) { S.slug = null; drawSignIn(); return; }
      S.me = { ...S.me, lists: S.me.lists.filter((l) => l.kind === "voter_list") };
      S.sid = S.me.lists.some((l) => l.id === h.sid) ? h.sid : S.me.lists[0] ? S.me.lists[0].id : null;
      resetList(); S.eid = h.eid;
      if (S.sid) { S.slug = String(list().link || "").split("/").pop(); await loadList(); } else draw();
    } catch (e) { drawFailed(e, boot); }
  }
  async function loadList() {
    const g = S.gen;
    const j = staff() ? await api("GET", `/api/lists/${S.sid}/elections`) : await api("GET", `/api/v/${S.slug}/elections`);
    if (g !== S.gen) return;
    S.elections = j.elections;
    if (S.eid) await loadElection(); else draw();
  }
  // Everything one election needs, read through the addresses this role may use. Each read checks the generation, so an answer for an election that is no longer open is dropped.
  async function loadElection(keep) {
    const g = S.gen, eid = S.eid;
    try {
      if (staff()) {
        const d = await api("GET", `/api/lists/${S.sid}/elections/${eid}`); if (g !== S.gen) return;
        const noms = (await api("GET", `/api/lists/${S.sid}/elections/${eid}/nominations`)).nominations; if (g !== S.gen) return;
        const sg = d.status === "cancelled" ? null : (await api("GET", `/api/lists/${S.sid}/elections/${eid}/signing`)).signing; if (g !== S.gen) return;
        S.d = d; S.noms = noms; S.sg = sg; S.roles = [];
      } else {
        const d = await api("GET", `/api/v/${S.slug}/elections/${eid}`); if (g !== S.gen) return;
        const me = await api("GET", `/api/v/${S.slug}/elections/${eid}/me`); if (g !== S.gen) return; S.signed = true; // 401 here means: sign in
        const roles = me.roles || []; let noms = null, cnt = null;
        if (roles.length) { noms = (await api("GET", `/api/v/${S.slug}/elections/${eid}/nominations`)).nominations; if (g !== S.gen) return; }
        if (roles.length && (d.status === "counted" || d.status === "declared")) { cnt = await api("GET", `/api/v/${S.slug}/elections/${eid}/count`); if (g !== S.gen) return; }
        S.d = d; S.roles = roles; S.noms = noms; S.cnt = cnt; S.sg = null;
      }
      const shared = S.d.status === "counted" || S.d.status === "declared";
      const chal = shared ? (await api("GET", `/api/v/${S.slug}/elections/${eid}/challenges`)).challenges : null; if (g !== S.gen) return;
      const rep = S.d.status === "declared" ? await api("GET", `/api/v/${S.slug}/elections/${eid}/report`) : null; if (g !== S.gen) return;
      S.chal = chal; S.rep = rep;
    } catch (e) {
      if (g !== S.gen) return;
      if (e.status === 401) { sessionEnded(); return; }
      throw e;
    }
    settleOpen(!!keep); draw();
  }
  // Which step is open: the one to act on when the election is first read; after an action, the same step unless it is finished, then the next one.
  function settleOpen(keep) {
    const p = plan(), cur = p.find((s) => s.key === S.open);
    if (!keep || !cur || cur.state === "locked" || cur.state === "done") S.open = (p.find((s) => s.state === "now") || p[0]).key;
  }
  async function reload(msg) { S.R = {}; announce(msg || ""); await (S.eid ? loadElection(true) : loadList()); if (S.eid && !S.d) return; window.VL.focusStep(S.open); }
  // The sign-in has ended (a 401 in the middle of a visit): forget everything held for that person, the email address typed too, and show the sign-in screen.
  function sessionEnded() {
    const m = S.mode, eid = S.eid; resetList(); S.eid = eid; /* the address of the election stays, so signing in again comes back to it */ S.me = null; S.sid = null; S.d = null; S.email = ""; S.codeSent = false; S.link = ""; S.signed = false; S.signKind = m === "official" ? "official" : "staff"; S.busy = false; root.setAttribute("aria-busy", "false"); drawSignIn();
  }
  async function signOut() { if (S.busy) { announce("Please wait until the change is saved, then sign out.", true); return; } S.busy = true; try { await api("POST", staff() ? "/api/auth/logout" : `/api/v/${S.slug}/logout`, {}); } catch { /* already out */ } sessionEnded(); }
  // The change was saved but the page could not be refreshed: say so, offer a reload, and draw no form that could send it a second time.
  function drawSaved(msg, e) {
    S.drafts = {}; S.ask = null; S.drawn = "";
    root.replaceChildren(el("div", { class: "page" }, el("div", { class: "hero" }, el("h1", {}, "Elections")),
      el("section", { class: "card" }, el("p", { class: "note warn", role: "alert", id: "saved" }, (msg || "The change") + " It was saved, but this page could not be refreshed just now. Please do not send it again."),
        e && e.message ? el("p", { class: "tiny muted" }, e.message) : null,
        el("div", { class: "row" }, el("button", { class: "btn brass", type: "button", id: "reload-go", on: { click: async () => { try { await (S.eid ? loadElection(true) : loadList()); window.VL.focusStep(S.open); } catch (x) { drawSaved(msg, x); } } } }, "Reload this page")))));
    announce("Saved. The page could not be refreshed. Please reload it.", true);
  }

  // ------------------------------------------------------------------------------------------------ sign in
  function drawSignIn() {
    const kind = S.signKind || (S.mode === "official" ? "official" : "staff"), err = window.VL.err(), body = [];
    const pick = el("div", { class: "row" }, ...[["staff", "Organizer or co-organizer"], ["official", "Inspector of elections, counting agent or observer"]].map(([k, t]) =>
      el("button", { class: "btn " + (kind === k ? "brass" : "ghost"), type: "button", id: "kind-" + k, "aria-pressed": String(kind === k), on: { click: () => { S.signKind = k; S.codeSent = false; drawSignIn(); } } }, t)));
    const link = el("input", { id: "l-link", type: "text", autocomplete: "off", value: S.slug || S.link || "", placeholder: "The common link of the list" });
    const needLink = kind === "official" && !(S.mode === "official" && S.slug);
    const slugNow = () => { if (!needLink) return S.slug; const m = /[0-9a-f]{16}/.exec(link.value); return m ? m[0] : null; };
    if (!S.codeSent) {
      const em = el("input", { id: "em", type: "email", autocomplete: "email", required: true, value: S.email, placeholder: "name@example.com" });
      const btn = el("button", { class: "btn brass big", type: "submit", id: "em-go" }, "Send a code"); const cap = window.VL.captcha();
      body.push(el("p", { class: "muted" }, "We will email a 6-digit code. There is no password."),
        el("form", { on: { submit: (e) => { e.preventDefault(); if (S.busy) return; err.clear(); S.email = em.value.trim(); S.link = link.value; const slug = slugNow();
          if (kind === "official" && !slug) { err.show("Please paste the common link of the list. It ends with 16 letters and numbers."); return; }
          S.busy = true; window.VL.busy(btn, async () => { try {
            if (kind === "staff") await api("POST", "/api/auth/start", { email: S.email, turnstileToken: cap.token() }); else await api("POST", `/api/v/${slug}/start`, { email: S.email, turnstileToken: cap.token() });
            S.codeSent = true; if (kind === "official") S.slug = slug; drawSignIn(); } catch (x) { err.show(x.message); cap.reset(); } }).finally(() => { S.busy = false; }); } } },
          kind === "official" && needLink ? field("l-link", "Common link of the list", link, "The inspector of elections, a counting agent or an observer signs in on the link of the list.") : null,
          el("label", { for: "em" }, "Email address"), em, cap.node, err, el("div", { class: "row" }, btn)));
    } else {
      const cd = el("input", { id: "cd", class: "codebox", type: "text", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "14", required: true, placeholder: "000000" });
      const btn = el("button", { class: "btn brass big", type: "submit", id: "cd-go" }, "Continue");
      body.push(el("p", {}, "If this email address is set up, a 6-digit code is on its way to ", el("b", {}, maskMail(S.email)), ". It works for 10 minutes."),
        el("form", { on: { submit: (e) => { e.preventDefault(); if (S.busy) return; err.clear(); S.busy = true; window.VL.busy(btn, async () => { try {
          if (kind === "staff") await api("POST", "/api/auth/verify", { email: S.email, code: cd.value }); else await api("POST", `/api/v/${S.slug}/verify`, { email: S.email, code: cd.value });
          S.codeSent = false; S.signKind = null; if (kind === "official") { S.mode = "official"; setHash(); } S.busy = false; await boot(); } catch (x) { err.show(x.message); cd.focus(); } }).finally(() => { S.busy = false; }); } } },
          el("label", { for: "cd" }, "The code"), cd, err,
          el("div", { class: "row" }, btn, el("button", { class: "btn ghost", type: "button", on: { click: () => { S.codeSent = false; drawSignIn(); } } }, "Use a different email address"))));
    }
    root.replaceChildren(el("div", { class: "page" }, el("div", { class: "hero" }, el("h1", {}, "Elections"), el("p", { class: "muted" }, "Step by step: set up an election, send the notice, run the voting and the count, and keep the record.")),
      el("section", { class: "step now" }, el("header", {}, el("span", { class: "dot now" }, "1"), el("h2", {}, "Sign in")), el("div", { class: "body" }, pick, body))));
    document.getElementById("who").replaceChildren();
  }

  // ------------------------------------------------------------------------------------------------ what the server says, step by step
  // The state of each step comes only from facts the server returned. A refusal the server gave for a step is kept (S.R) and shown as the reason until the next change.
  function plan() {
    const d = S.d, has_ = !!d, st = has_ ? d.status : "none", rank = RANK[st] ?? -1, cancelled = st === "cancelled", sg = S.sg;
    const waiting = S.chal ? S.chal.filter((c) => c.status === "open").length : 0, undecided = S.noms ? S.noms.filter((n) => n.status === "submitted").length : 0;
    const S_ = (key, short, title, o) => ({ key, short, title, ...o });
    const blocked = (key, why) => ({ word: "Blocked", reason: S.R[key] || why });
    const lock = (why) => ({ lock: why });
    const need = (r, why) => (!has_ ? lock("Opens after an election is chosen or set up") : cancelled ? lock("This election was canceled") : rank < r ? lock(why) : null);
    const out = [
      S_("setup", "Set up", "Step 1. Set up", !has_ ? { word: "Not started", done: false } : cancelled ? { word: "Canceled", done: false } : S.R.setup ? blocked("setup") : rank === 0 ? { word: "In progress", done: false } : { word: "Done", done: true }),
      S_("notice", "Notice", "Step 2. Notice", need(0) || (S.R.notice ? blocked("notice") : rank === 0 ? { word: "Not started" } : { word: "Done", done: true })),
      S_("nominations", "Nominations", "Step 3. Nominations", need(1, "Opens after the notice is issued") || (S.R.nominations ? blocked("nominations") : rank === 1 ? { word: "In progress", reason: undecided ? plural(undecided, "nomination is", "nominations are") + " waiting for a decision" : S.noms && S.noms.length ? "every nomination is decided" : "" } : { word: "Done", done: true })),
      S_("final", "Final candidates", "Step 4. Final candidates", need(1, "Opens after the notice is issued") || (S.R.final ? blocked("final") : rank === 1 ? { word: "Not started" } : { word: "Done", done: true })),
      S_("voting", "Voting", "Step 5. Voting", need(2, "Opens after the final candidate list is published") || (S.R.voting ? blocked("voting") : rank === 2 ? { word: "Not started" } : rank === 3 ? { word: "In progress" } : { word: "Done", done: true })),
      S_("count", "Count", "Step 6. Count", need(4, "Opens after voting has closed") || (S.R.count ? blocked("count") : rank === 4 ? { word: "Not started" } : { word: "Done", done: true })),
      S_("challenge", "Challenge", "Step 7. Challenges", need(5, "Opens after the count") || (S.R.challenge ? blocked("challenge") : rank === 5 ? { word: "In progress", reason: waiting ? plural(waiting, "challenge is", "challenges are") + " waiting for an answer" : "" } : { word: "Done", done: true })),
      S_("declare", "Declare", "Step 8. Declare the result", need(5, "Opens after the count") || (S.R.declare ? blocked("declare") : rank === 6 ? { word: "Done", done: true } : (sg && sg.asked) || S.answer ? { word: "In progress", reason: "waiting for signatures" } : { word: "Not started" })),
      S_("sign", "Sign", "Step 9. Signing rule and signatures", !has_ ? lock("Opens after an election is chosen or set up") : cancelled ? lock("This election was canceled")
        : S.R.sign ? blocked("sign") : sg && (sg.state === "mismatch" || sg.state === "stale" || sg.state === "expired" || sg.state === "cannot_reach") ? blocked("sign", sg.stateText) : sg && sg.final ? { word: "Done", done: true } : sg && sg.asked ? { word: "In progress", reason: "waiting for signatures" } : sg && sg.rule ? { word: "In progress", reason: "the rule is set; the signers are asked when the result is declared" } : rank === 6 ? { word: "Not used", done: true } : { word: "Not started" }),
      S_("report", "Report", "Step 10. Report", need(6, "Opens after the result is declared") || { word: "Ready", done: true }),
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
  // One action: the server decides. The page-wide guard lets only one request run at a time, so nothing can be sent twice. A refusal is shown word for word, the step is marked
  // blocked with that reason, and what the person typed stays where it is. If the write goes through but the reload fails, the page says it was saved and draws no form.
  async function act(key, err, btn, call, done, clear) {
    if (S.busy) return;
    S.busy = true; root.setAttribute("aria-busy", "true"); err.clear();
    try {
      await window.VL.busy(btn, async () => {
        let res;
        try { res = await call(); }
        catch (e) {
          if (e.status === 401) { sessionEnded(); return; }
          S.R[key] = e.message; err.show(e.message); announce("Blocked: " + e.message, true);
          const n = S.st[key]; if (n) { n.className = "note warn"; n.setAttribute("role", "alert"); n.textContent = "Status: Blocked: " + e.message; }
          return;
        }
        S.R[key] = null; S.ask = null; // the write went through: what was typed in that form is done with
        S.clear = clear || null; if (clear) for (const k of Object.keys(S.drafts)) if (clear.test(k)) delete S.drafts[k];
        const msg = typeof done === "function" ? done(res) : done;
        try { await reload(msg); } catch (e) { drawSaved(msg, e); }
      });
    } finally { S.busy = false; root.setAttribute("aria-busy", "false"); }
  }

  // The second step before anything that sends email, opens or closes voting, counts, declares, cancels, postpones or cannot be taken back: it names the election, says what will
  // happen and that it cannot be undone on this page, and offers a way back. No browser dialog and no tick box. Focus goes to the button that confirms.
  function confirmPanel(key, id, question, lines, yesText, run) {
    const err = window.VL.err();
    const yes = el("button", { class: "btn brass", type: "button", id: id + "-yes" }, yesText), back = el("button", { class: "btn ghost", type: "button", id: id + "-back" }, "Go back");
    yes.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && ev.repeat) ev.preventDefault(); }); // a held Enter that carried focus here must not press Yes
    yes.addEventListener("click", () => run(err, yes));
    back.addEventListener("click", () => { if (S.busy) return; S.ask = null; draw(); window.VL.focusStep(key); });
    return [el("div", { class: "note warn", id: id + "-ask" }, el("p", {}, el("b", {}, question)), lines.map((t) => el("p", {}, t))), err, el("div", { class: "row" }, yes, back)];
  }
  const askFor = (key, kind, extra) => { if (S.busy) return; S.ask = { kind, ...(extra || {}) }; draw(); const y = document.getElementById(kind + "-yes"); if (y) { y.scrollIntoView({ block: "nearest" }); y.focus(); } };
  const asking = (kind) => !!S.ask && S.ask.kind === kind;
  const UNDONE = "Once done, it cannot be undone on this page.";
  const url = (tail) => (staff() ? `/api/lists/${S.sid}/elections/${S.eid}${tail}` : `/api/v/${S.slug}/elections/${S.eid}${tail}`);
  const goBtn = (id, label, onClick, cls) => { const b = el("button", { class: cls || "btn brass", type: "button", id }, label); b.addEventListener("click", onClick); return b; };

  // ------------------------------------------------------------------------------------------------ Step 1: set up
  const SCHED = [["nominationsOpen", "no", "Nominations open"], ["nominationsClose", "nc", "Nominations close"], ["withdrawalClose", "wc", "Last time to withdraw"], ["votingOpen", "vo", "Voting opens"], ["votingClose", "vc", "Voting closes"]];
  const lines = (s) => String(s).split(/\n+/).map((x) => x.trim()).filter(Boolean);
  function chooser() {
    const kids = [];
    const q = S.efind.trim().toLowerCase();
    const all = S.elections.filter((x) => !q || x.title.toLowerCase().includes(q) || (x.term || "").toLowerCase().includes(q));
    const shown = all.slice(0, S.eshown);
    const find = el("input", { id: "e-find", type: "text", autocomplete: "off", maxlength: "80", value: S.efind });
    const search = () => { S.efind = find.value; S.eshown = 20; draw(); };
    find.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); search(); } });
    kids.push(...field("e-find", "Find an election by its title, or type its election number to open one that is not listed", find,
      `The list below shows the newest ${staff() ? 100 : 50} elections of this list. Any election can be opened by typing its number here.`),
      el("div", { class: "row" }, el("button", { class: "btn ghost", type: "button", id: "e-find-go", on: { click: search } }, "Search")));
    const typedId = /^elc_[0-9a-f]+$/.exec(S.efind.trim());
    if (typedId) kids.push(el("div", { class: "row" }, goBtn("e-open-id", "Open election " + typedId[0], () => openElection(typedId[0]), "btn brass")));
    if (shown.length) kids.push(el("ul", { class: "plain", id: "e-list" }, shown.map((x) => el("li", {}, el("button", { class: "btn ghost", type: "button", on: { click: () => openElection(x.id) } }, `${x.title}${x.term ? ", " + x.term : ""} (${STATUS[x.status] || x.status})`)))));
    else kids.push(el("p", { class: "note", id: "e-none" }, S.elections.length ? "No election of this list matches this search." : "No election has been set up for this list yet."));
    kids.push(el("p", { class: "tiny muted", role: "status", id: "e-count" }, `${shown.length} of ${all.length} elections shown.`));
    if (all.length > shown.length) kids.push(el("div", { class: "row" }, goBtn("e-more", "More elections", () => { S.eshown += 20; draw(); }, "btn ghost")));
    return kids;
  }
  async function openElection(id) {
    if (S.busy) return;
    resetElection(); S.eid = id; setHash();
    try { await loadElection(false); if (S.d) window.VL.focusStep(S.open); } catch (e) { S.eid = null; S.d = null; setHash(); announce(e && e.message ? e.message : "This election could not be opened.", true); draw(); }
  }
  function summaryBlock() {
    const x = S.d, sc = x.schedule, kids = [];
    kids.push(el("p", {}, el("b", {}, x.title), x.term ? ` (${x.term})` : "", `. ${x.modeText}. Status of the election: ${STATUS[x.status] || x.status}.`));
    kids.push(el("ul", {}, [["Nominations open", sc.nominationsOpen, "nominationsOpen"], ["Nominations close", sc.nominationsClose, "nominationsClose"], ["Last time to withdraw", sc.withdrawalClose, "withdrawalClose"], ["Voting opens", sc.votingOpen, "votingOpen"], ["Voting closes", sc.votingClose, "votingClose"]].map(([t, v, k]) => el("li", {}, `${t}: ${window.VL.localTime(v) || v} ${(x.scheduleZones && x.scheduleZones[k]) || "(" + sc.timeZone + ")"}`))));
    kids.push(el("h3", {}, "Posts"), el("ul", {}, x.posts.map((p) => el("li", {}, `${p.title}: ${plural(p.seats, "seat")}, ${plural(p.maxVotes, "vote")} each voter${p.kind !== "pending" ? " (" + p.kind + ")" : ""}`))));
    if (x.officials) kids.push(el("h3", {}, "People named for the election"), el("ul", {}, x.officials.map((o) => el("li", {}, `${ROLE_WORDS[o.role] || o.role}: ${o.name}${o.email ? " (" + o.email + ")" : ""}`))));
    if (x.rules && x.rules.words && x.rules.words.length) kids.push(el("h3", {}, "Rules"), el("ul", {}, x.rules.words.map((w) => el("li", {}, w))));
    kids.push(el("p", { class: "note warn", id: "lawyer" }, LAWYER));
    if (x.cancelled) kids.push(el("p", { class: "note bad", id: "cancelled-note" }, `This election was canceled. Reason: ${x.cancelled.reason}`));
    if (x.next) kids.push(el("p", { class: "small muted", id: "next-words" }, x.next));
    return kids;
  }
  function draftForm() {
    const x = S.d, err = window.VL.err(), sc = x ? x.schedule : {};
    const ro = x && x.officials ? x.officials.find((o) => o.role === "returning_officer") : null;
    const agents = x && x.officials ? x.officials.filter((o) => o.role === "counting_agent").map((o) => `${o.name} | ${o.email}`).join("\n") : "";
    const obs = x && x.officials ? x.officials.filter((o) => o.role === "observer").map((o) => `${o.name} | ${o.email}`).join("\n") : "";
    const t = text("d-title", { maxlength: "80", required: true, value: x ? x.title : "" }), tm = text("d-term", { maxlength: "60", value: x ? x.term : "" });
    const md = el("select", { id: "d-mode" }, opts(MODES, x ? x.mode : "online")), nt = el("select", { id: "d-nota" }, opts([["yes", "On"], ["no", "Off"]], x && !x.rules.nota ? "no" : "yes"));
    const wt = el("select", { id: "d-weight" }, opts([["equal", "Equal votes"], ["by_list", "Weighted as the voter list says"]], x ? x.rules.weighting : "equal"));
    const ch = num("d-chal", { min: "1", max: "336", value: x ? String(x.rules.challengeHours) : "" }), ap = num("d-appeal", { min: "1", max: "336", value: x ? String(x.rules.appealHours) : "" });
    const tx = {}; for (const [k, k2] of SCHED) tx[k] = when("d-" + k2, sc[k]);
    const posts = el("textarea", { id: "d-posts", rows: "4", spellcheck: "false", value: x ? x.posts.map((p) => `${p.title} | ${p.seats} | ${p.maxVotes}`).join("\n") : "" });
    const rn = text("d-ro-name", { maxlength: "80", value: ro ? ro.name : "" }), re = el("input", { id: "d-ro-email", type: "email", autocomplete: "off", maxlength: "254", value: ro ? ro.email : "" });
    const ag = el("textarea", { id: "d-agents", rows: "3", spellcheck: "false", value: agents }), ob = el("textarea", { id: "d-obs", rows: "2", spellcheck: "false", value: obs });
    const btn = el("button", { class: "btn brass", type: "submit", id: "d-go" }, x ? "Save the draft" : "Create the draft");
    const people = (s, what) => lines(s).map((l, i) => { const p = l.split("|").map((y) => y.trim()); if (p.length !== 2 || !p[0] || !p[1]) throw new Error(`Line ${i + 1} of the ${what} could not be read. Write one person on each line as: name | email address.`); return { name: p[0], email: p[1] }; });
    return el("form", { novalidate: true, on: { submit: (e) => { e.preventDefault(); let body;
      try {
        const ps = lines(posts.value).map((l, i) => { const p = l.split("|").map((y) => y.trim()); const seats = Number(p[1]), mv = p[2] === undefined || p[2] === "" ? seats : Number(p[2]); if (!p[0] || p.length < 2 || p.length > 3 || !Number.isFinite(seats) || !Number.isFinite(mv)) throw new Error(`Line ${i + 1} of the posts could not be read. Write one post on each line as: title | seats | votes for each voter.`); return { title: p[0], seats, maxVotes: mv }; });
        const schedule = {}; for (const [k, k2] of SCHED) if (tx[k].value) schedule[k] = tx[k].value;
        body = { title: t.value.trim(), term: tm.value.trim(), mode: md.value, nota: nt.value === "yes", weighting: wt.value, schedule, posts: ps,
          officials: { ...(rn.value.trim() || re.value.trim() ? { returningOfficer: { name: rn.value.trim(), email: re.value.trim() } } : {}), countingAgents: people(ag.value, "counting agents"), observers: people(ob.value, "observers") } };
        const c = intOrUndef(ch.value), a = intOrUndef(ap.value); if (c !== undefined) body.challengeHours = c; if (a !== undefined) body.appealHours = a;
      } catch (x2) { err.show(x2.message); return; }
      act("setup", err, btn, async () => { if (x) return api("PATCH", `/api/lists/${S.sid}/elections/${S.eid}`, body); const j = await api("POST", `/api/lists/${S.sid}/elections`, body); S.eid = j.election.id; setHash(); return j; }, x ? "The draft was saved." : "The draft was created.", /^d-/); } } },
      el("h3", {}, x ? "Change the draft" : "A new election"), field("d-title", "Title", t), field("d-term", "Term (optional)", tm), field("d-mode", "How people vote", md),
      field("d-nota", "None of the above", nt), field("d-weight", "Weight of a vote", wt, "Weighted votes need online voting. The server says if the voter list does not allow them."),
      field("d-chal", "Hours for challenges after the count (optional)", ch), field("d-appeal", "Hours to appeal a rejected nomination (optional)", ap),
      ...SCHED.flatMap(([k, k2, label]) => field("d-" + k2, label, tx[k], k === "nominationsOpen" ? "Times are in the list's own time zone." : "")),
      field("d-posts", "Posts, one on each line: title | seats | votes for each voter", posts), el("h3", {}, "People named for the election"),
      field("d-ro-name", "Name of the inspector of elections", rn), field("d-ro-email", "Email address of the inspector of elections", re, "The inspector of elections must be a different person from the Organizer."),
      field("d-agents", "Counting agents, one on each line: name | email address", ag), field("d-obs", "Observers, one on each line: name | email address", ob), err, el("div", { class: "row" }, btn));
  }
  function postponePanel() {
    const x = S.d, sc = x.schedule;
    if (asking("postpone")) {
      const b = S.ask.body, ch = Object.entries(b.schedule).map(([k, v]) => `${SCHED.find((s) => s[0] === k)[2]}: from ${window.VL.localTime(sc[k]) || sc[k]} to ${window.VL.localTime(v) || v}`);
      return confirmPanel("setup", "postpone", `Move the dates of ${electionName()} now?`, [ch.length ? ch.join(". ") + "." : "No date was changed; the server will say so.", "The reason is public and a new notice version is made. No email is sent by this version.", UNDONE], "Yes, move the dates",
        (err, yes) => act("setup", err, yes, () => api("POST", url("/postpone"), b), "The dates were moved.", /^p-/));
    }
    const err = window.VL.err(), tx = {}; for (const [k, k2] of SCHED) tx[k] = when("p-" + k2, sc[k]);
    const why = text("p-reason", { maxlength: "300" });
    const go = goBtn("postpone-go", "Postpone", () => { const schedule = {}; for (const [k] of SCHED) if (tx[k].value && tx[k].value !== sc[k]) schedule[k] = tx[k].value; askFor("setup", "postpone", { body: { schedule, reason: why.value.trim() } }); });
    return el("div", {}, el("h3", {}, "Postpone"), el("p", { class: "small muted" }, "Only the dates that are typed differently are sent. The reason is public. Once voting has opened, only the closing time can move, and only later."),
      ...SCHED.flatMap(([k, k2, label]) => field("p-" + k2, label, tx[k])), ...field("p-reason", "Reason (10 to 300 letters)", why), err, el("div", { class: "row" }, go));
  }
  function cancelPanel() {
    if (asking("cancel")) return confirmPanel("setup", "cancel", `Cancel ${electionName()} for good?`, ["No vote will be counted and no result will be declared. The reason is public.", "Ballots already cast stay sealed and are never counted. " + UNDONE], "Yes, cancel the election",
      (err, yes) => act("setup", err, yes, () => api("POST", url("/cancel"), { confirm: "CANCEL", reason: S.ask.reason }), "The election was canceled.", /^cx-/));
    const err = window.VL.err(), why = text("cx-reason", { maxlength: "300" });
    return el("div", {}, el("h3", {}, "Cancel the election"), el("p", { class: "small muted" }, "Possible before the votes are counted. It is final."), ...field("cx-reason", "Reason (10 to 300 letters)", why), err, el("div", { class: "row" }, goBtn("cancel-go", "Cancel the election", () => askFor("setup", "cancel", { reason: why.value.trim() }), "btn ghost")));
  }
  function setupBody() {
    const kids = [statusLine("setup")];
    if (!S.d) {
      kids.push(...chooser()); if (staff()) kids.push(isOrg() ? draftForm() : onlyOrganizer());
      return kids;
    }
    kids.push(...summaryBlock());
    if (asking("postpone")) { kids.push(postponePanel()); return kids; }
    if (asking("cancel")) { kids.push(cancelPanel()); return kids; }
    if (staff() && !isOrg()) kids.push(onlyOrganizer());
    if (isOrg() && S.d.status === "draft") kids.push(draftForm());
    if (isOrg() && ["draft", "notice", "candidates_final", "voting"].includes(S.d.status)) kids.push(postponePanel());
    if (isOrg() && ["draft", "notice", "candidates_final", "voting", "closed"].includes(S.d.status)) kids.push(cancelPanel());
    kids.push(el("div", { class: "row" }, el("button", { class: "btn ghost", type: "button", id: "choose-other", on: { click: () => { if (S.busy) return; resetElection(); S.eid = null; setHash(); draw(); } } }, "Choose another election")));
    return kids;
  }

  // ------------------------------------------------------------------------------------------------ Step 2: notice
  function noticeBody() {
    const x = S.d, kids = [statusLine("notice")];
    if (x.status !== "draft") {
      kids.push(el("p", {}, `The notice was issued (notice version ${x.noticeVersion}). The rules and the final voter list are fixed.${x.roll ? ` ${plural(x.roll.voters, "person")} may vote. Fingerprint of the voter list: ${x.roll.fingerprint}.` : ""}`));
      return kids;
    }
    kids.push(el("p", {}, "The notice fixes the rules and links the latest frozen voter list of this list, so everyone can see who may vote and who may stand."));
    if (!isOrg()) { kids.push(onlyOrganizer()); return kids; }
    if (asking("notice")) { kids.push(...confirmPanel("notice", "notice", `Issue the notice of ${electionName()} now?`,
      ["The rules, the posts and the people named become fixed, and the latest frozen voter list is linked. The notice is public on the common link of the list.", "This version sends no email to the voters; the server's answer says so. " + UNDONE], "Yes, issue the notice",
      (err, yes) => act("notice", err, yes, () => api("POST", url("/notice"), { confirm: "NOTICE" }), (r) => "The notice was issued. " + (r && r.note ? r.note : "")))); return kids; }
    const err = window.VL.err();
    kids.push(el("p", { class: "small muted" }, "The server checks that the posts, an inspector of elections and a frozen voter list are there, and says why if the notice cannot go out."), err, el("div", { class: "row" }, goBtn("notice-go", "Issue the notice", () => askFor("notice", "notice"))));
    return kids;
  }

  // ------------------------------------------------------------------------------------------------ Step 3: nominations
  function nominationCard(n) {
    const post = S.d.posts.find((p) => p.id === n.post), kids = [el("h3", {}, `${n.name}, ${n.unit}`), el("p", { class: "small" }, `Post: ${post ? post.title : ""}. Status: ${n.status}.`)];
    if (n.statement) kids.push(el("p", {}, n.statement));
    if (n.decisionReason) kids.push(el("p", { class: "small muted" }, "Reason given: " + n.decisionReason));
    if (n.email) kids.push(el("p", { class: "tiny muted" }, "Email address: " + n.email));
    if (n.appeal) kids.push(el("p", { class: "small" }, `Appeal: ${n.appeal.status}. ${n.appeal.text || ""}${n.appeal.reason ? " Decision reason: " + n.appeal.reason : ""}`));
    const err = window.VL.err(), why = text("nm-why-" + n.id, { maxlength: "400" });
    if (isRO() && S.d.status === "notice" && n.status === "submitted") {
      const acc = goBtn("nm-acc-" + n.id, "Accept this nomination", () => act("nominations", err, acc, () => api("POST", url(`/nominations/${n.id}/decide`), { decision: "accepted" }), "The nomination was accepted."));
      const rej = goBtn("nm-rej-" + n.id, "Reject this nomination", () => act("nominations", err, rej, () => api("POST", url(`/nominations/${n.id}/decide`), { decision: "rejected", reason: why.value.trim() }), "The nomination was rejected.", new RegExp("^nm-why-" + n.id + "$")), "btn ghost");
      kids.push(...field("nm-why-" + n.id, "Reason (needed to reject)", why), err, el("div", { class: "row" }, acc, rej));
    }
    if (isOrg() && S.d.status === "notice" && n.appeal && n.appeal.status === "open") {
      const dc = el("select", { id: "ap-dec-" + n.id }, opts([["upheld", "Uphold the appeal"], ["dismissed", "Dismiss the appeal"]])), rs = text("ap-why-" + n.id, { maxlength: "400" });
      const ap = goBtn("ap-go-" + n.id, "Decide the appeal", () => act("nominations", err, ap, () => api("POST", url(`/nominations/${n.id}/appeal/decide`), { decision: dc.value, reason: rs.value.trim() }), "The appeal was decided.", new RegExp("^ap-(dec|why)-" + n.id + "$")));
      kids.push(...field("ap-dec-" + n.id, "Decision on the appeal", dc), ...field("ap-why-" + n.id, "Reason (at least 5 letters)", rs), err, el("div", { class: "row" }, ap));
    }
    return el("section", { class: "card" }, kids);
  }
  function nominationsBody() {
    const kids = [statusLine("nominations")];
    if (!S.noms) { kids.push(none("The nominations are shown to the Organizer, the co-organizers and the people named for the election.")); return kids; }
    kids.push(S.noms.length ? el("p", { id: "nom-count" }, `${plural(S.noms.length, "nomination")} received.`) : el("p", { class: "muted", id: "nom-count" }, "No nomination has been sent yet."));
    for (const n of S.noms) kids.push(nominationCard(n));
    if (staff() && !isOrg()) kids.push(none("Accepting or rejecting a nomination is for the inspector of elections. Deciding an appeal is for the Organizer."));
    if (!staff() && !isRO()) kids.push(none("Only the inspector of elections accepts or rejects a nomination."));
    return kids;
  }

  // ------------------------------------------------------------------------------------------------ Step 4: final candidates
  const candidates = () => (staff() ? (S.noms || []).filter((n) => n.status === "accepted").map((n) => ({ id: n.id, post: n.post, name: n.name, unit: n.unit })) : S.d.candidates || []);
  function finalBody() {
    const x = S.d, kids = [statusLine("final")];
    if (RANK[x.status] >= 2) {
      kids.push(el("p", {}, `The final candidate list was published and fixed.${x.candidatesFingerprint ? " Fingerprint: " + x.candidatesFingerprint + "." : ""}`));
      const cs = candidates();
      for (const p of x.posts) kids.push(el("section", { class: "card" }, el("h3", {}, p.title), el("p", { class: "small muted" }, `${plural(p.seats, "seat")}. ${p.kind === "contested" ? "Contested: voters choose." : p.kind === "unopposed" ? "Unopposed: elected without a vote." : p.kind === "vacant" ? "Vacant: no candidate." : ""}`),
        el("ul", {}, cs.filter((c) => c.post === p.id).map((c) => el("li", {}, `${c.name}, ${c.unit}`)))));
      return kids;
    }
    kids.push(el("p", {}, "Each post becomes contested (more candidates than seats), unopposed (elected without a vote) or vacant (no candidate). The list gets a fingerprint."));
    if (!isOrg()) { kids.push(onlyOrganizer()); return kids; }
    if (asking("final")) { kids.push(...confirmPanel("final", "final", `Publish the final candidate list of ${electionName()} now?`,
      ["The candidates become fixed and public. Nominations can no longer be accepted, rejected or withdrawn after this.", UNDONE], "Yes, publish the final candidate list",
      (err, yes) => act("final", err, yes, () => api("POST", url("/candidates/final"), { confirm: "FINAL" }), "The final candidate list was published."))); return kids; }
    const err = window.VL.err();
    kids.push(el("p", { class: "small muted" }, "The server checks that the time to withdraw is over, every nomination is decided and no appeal is open, and says why if it cannot be published."), err, el("div", { class: "row" }, goBtn("final-go", "Publish the final candidate list", () => askFor("final", "final"))));
    return kids;
  }

  // ------------------------------------------------------------------------------------------------ Step 5: voting
  // The desk: the inspector of elections or a counting agent finds a person on the final voter list and gives a paper ballot. The server returns at most 20 matches for what is typed, so a
  // longer or more exact search narrows it; any person can be reached by typing more of the flat number or the name. A failed read can be tried again; an old answer is ignored.
  function loadRoll() {
    const f = S.F, gen = ++f.gen, g = S.gen; f.state = "loading";
    api("GET", `/api/v/${S.slug}/elections/${S.eid}/roll?find=${encodeURIComponent(f.q)}`).then((j) => {
      if (S.F !== f || f.gen !== gen || g !== S.gen) return; f.rows = j.people; f.state = "ready"; draw();
    }).catch((e) => { if (S.F !== f || f.gen !== gen || g !== S.gen) return; f.state = "failed"; f.err = e && e.message; draw(); });
  }
  function deskBlock() {
    const x = S.d;
    if (x.mode === "online") return none("This election is online only, so there are no paper ballots.");
    if (!S.F) S.F = { q: "", rows: [], state: "idle", gen: 0, err: "" };
    const f = S.F;
    if (asking("paper")) return el("div", {}, ...confirmPanel("voting", "paper", `Give a paper ballot of ${electionName()} to ${S.ask.label} now?`,
      ["The person is marked as having voted, so they cannot vote online as well. The day is written to the register; the choice is never recorded. A line goes to the signed trail.", UNDONE], "Yes, give the paper ballot",
      (err, yes) => act("voting", err, yes, async () => { const r = await api("POST", `/api/v/${S.slug}/elections/${S.eid}/paper/issue`, { rollId: S.ask.rollId }); f.state = f.q ? "idle" : "ready"; return r; }, "The paper ballot was given.")));
    const find = el("input", { id: "v-find", type: "text", autocomplete: "off", maxlength: "60", value: f.q });
    const search = () => { f.q = find.value.trim(); f.rows = []; f.state = f.q ? "idle" : "ready"; draw(); };
    find.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); search(); } });
    if (f.state === "idle" && f.q) loadRoll();
    const kids = [el("h3", {}, "Paper ballot desk"), ...field("v-find", "Find a person (unit number or name)", find, "Only people on the final voter list are found. The server shows at most 20 matches: type more of the unit number or the name to narrow it."),
      el("div", { class: "row" }, el("button", { class: "btn ghost", type: "button", id: "v-find-go", on: { click: search } }, "Search"))];
    if (f.state === "failed") kids.push(el("p", { class: "note bad", role: "alert" }, "The search could not be done just now. Nothing was changed."), f.err ? el("p", { class: "tiny muted" }, f.err) : null, el("div", { class: "row" }, goBtn("v-retry", "Try again", () => { f.state = "idle"; draw(); }, "btn ghost")));
    else if (f.state === "loading") kids.push(el("p", { class: "muted", role: "status", id: "v-loading" }, "Searching…"));
    else if (f.q) {
      kids.push(f.rows.length ? el("ul", { class: "plain", id: "v-results" }, f.rows.map((r) => el("li", {}, `${r.unit}, ${r.name}. `, r.voted ? "Has already voted." : goBtn("pp-go-" + r.rollId, "Give a paper ballot", () => askFor("voting", "paper", { rollId: r.rollId, label: `${r.unit}, ${r.name}` }), "btn ghost small"))))
        : el("p", { class: "note", id: "v-none" }, "No person on the final voter list matches this search."));
      if (f.rows.length >= 20) kids.push(el("p", { class: "tiny muted", id: "v-more" }, "These are the first 20 matches. Type more of the unit number or the name to narrow the search."));
    }
    return el("div", {}, kids);
  }
  function votingBody() {
    const x = S.d, kids = [statusLine("voting")];
    if (isOrg()) kids.push(el("p", {}, el("a", { class: "btn ghost", id: "vote-link", href: `/poll/#list=${S.sid}&kind=election&ref=${S.eid}` }, "Secret voting by emailed link")));
    kids.push(el("p", {}, `Voting opens ${window.VL.localTime(x.schedule.votingOpen) || x.schedule.votingOpen} and closes ${window.VL.localTime(x.schedule.votingClose) || x.schedule.votingClose} ${(x.scheduleZones && x.scheduleZones.votingClose) || "(" + x.schedule.timeZone + ")"}. Voting closes by itself at the stated time.`));
    if (x.turnout) kids.push(el("p", { id: "turnout" }, `${x.turnout.voted} of ${x.turnout.eligible} people have voted. Only this number is shown while voting is on; what was chosen is never shown.`));
    if (x.next) kids.push(el("p", { class: "small muted" }, x.next));
    if (x.status === "candidates_final") {
      if (x.linkVote) kids.push(none("Voting is secret, by the link emailed to each voter who is marked present. Its times are on the page for secret voting. Counting opens after it ends."));
      else if (!isOrg()) kids.push(staff() ? onlyOrganizer() : none("The Organizer opens the voting."));
      else if (asking("open")) kids.push(...confirmPanel("voting", "open", `Open the voting of ${electionName()} now?`, ["Voters can vote from now on, between the opening and closing times. The server checks that nobody who runs the election is a candidate.", UNDONE], "Yes, open the voting",
        (err, yes) => act("voting", err, yes, () => api("POST", url("/open"), { confirm: "OPEN" }), "Voting was opened.")));
      else { const err = window.VL.err(); kids.push(err, el("div", { class: "row" }, goBtn("open-go", "Open the voting", () => askFor("voting", "open")))); }
      return kids;
    }
    if (x.status === "voting") {
      if (x.linkVote) return kids; // voting is by emailed link: no paper desk, and the times are those of that vote
      if (isTeam()) kids.push(deskBlock());
      if (!isOrg()) { if (staff()) kids.push(onlyOrganizer()); return kids; }
      if (asking("close")) { kids.push(...confirmPanel("voting", "close", `Close the voting of ${electionName()} now?`, ["No more votes are taken once it is closed. If the stated closing time has not come, the reason typed is public.", UNDONE], "Yes, close the voting",
        (err, yes) => act("voting", err, yes, () => api("POST", url("/close"), { confirm: "CLOSE", reason: S.ask.reason }), "Voting was closed.", /^cl-/))); return kids; }
      if (asking("extend")) { kids.push(...confirmPanel("voting", "extend", `Make the voting time of ${electionName()} longer?`, [`Voting will stay open until ${window.VL.localTime(S.ask.until) || S.ask.until}. The reason is public. Ballots already cast stay sealed and valid. No email is sent by this version.`, UNDONE], "Yes, make it longer",
        (err, yes) => act("voting", err, yes, () => api("POST", url("/extend"), { until: S.ask.until, reason: S.ask.reason }), "The voting time was made longer.", /^ex-/))); return kids; }
      const err = window.VL.err(), cr = text("cl-reason", { maxlength: "300" }), eu = when("ex-until", ""), er = text("ex-reason", { maxlength: "300" });
      kids.push(el("h3", {}, "Close early"), el("p", { class: "small muted" }, "Voting closes by itself at the stated time. To close earlier, a written reason is needed."), ...field("cl-reason", "Reason for closing early", cr), el("div", { class: "row" }, goBtn("close-go", "Close the voting", () => askFor("voting", "close", { reason: cr.value.trim() }), "btn ghost")),
        el("h3", {}, "Make the voting time longer"), el("p", { class: "small muted" }, "Later only, by at most 48 hours, with a written reason."), ...field("ex-until", "New closing time", eu), ...field("ex-reason", "Reason", er), err, el("div", { class: "row" }, goBtn("extend-go", "Make it longer", () => askFor("voting", "extend", { until: eu.value, reason: er.value.trim() }), "btn ghost")));
    }
    return kids;
  }

  // ------------------------------------------------------------------------------------------------ Step 6: count
  function resultCards(result) {
    return result.map((r) => el("section", { class: "card" }, el("h3", {}, r.title), el("p", { class: "small muted" }, `${plural(r.seats, "seat")}. ${r.kind}. Ballots: ${r.ballots}, blank: ${r.blank}, invalid: ${r.invalid}, none of the above: ${r.noneOfTheAbove}.`),
      el("ul", {}, r.candidates.map((c) => el("li", {}, `${c.name}, ${c.unit}: ${c.votes} votes${c.elected ? ". Elected" : ""}${c.tied ? ". Tied" : ""}`))),
      r.draw ? el("p", { class: "small" }, "A tie was settled by a draw; the draw is recorded in the count.") : null));
  }
  function countView() {
    const c = S.cnt, kids = [el("h3", {}, "The count"), el("p", { id: "count-line" }, `Count ${c.count} (${c.kind}). ${c.reconciled ? (S.d.linkVote ? "The register, the ballots and the signed trail match." : "The register, the ballots, the receipts and the signed trail match.") : "These did not match: the result cannot be declared."}`)];
    if (c.reconciliation && c.reconciliation.problems && c.reconciliation.problems.length) kids.push(el("ul", { class: "note warn" }, c.reconciliation.problems.map((p) => el("li", {}, p))));
    const t = c.turnout; if (t) kids.push(el("p", { class: "small" }, `Voted online: ${t.online}. Voted on paper: ${t.paper}.${t.proxy !== undefined ? " Voted by proxy: " + t.proxy + "." : ""} People on the voter list: ${t.eligible}.`));
    kids.push(...resultCards(c.result), el("p", { class: "tiny muted" }, "Fingerprint of the count: " + c.fingerprint));
    if (c.counts.length > 1) kids.push(el("ul", {}, c.counts.map((k) => el("li", {}, `Count ${k.count} (${k.kind}) at ${k.atText || k.at}${k.reason ? ". Reason: " + k.reason : ""}`))));
    return kids;
  }
  function paperFields() {
    const x = S.d, cs = x.candidates || [], kids = [];
    for (const p of x.posts.filter((q) => q.kind === "contested")) {
      kids.push(el("h4", {}, p.title), ...field(`n-b-${p.n}`, "Paper ballots in the box", num(`n-b-${p.n}`)), ...field(`n-bl-${p.n}`, "Blank", num(`n-bl-${p.n}`, { value: "0" })), ...field(`n-i-${p.n}`, "Invalid", num(`n-i-${p.n}`, { value: "0" })));
      if (x.rules.nota) kids.push(...field(`n-nt-${p.n}`, "None of the above", num(`n-nt-${p.n}`, { value: "0" })));
      for (const c of cs.filter((y) => y.post === p.id)) kids.push(...field(`n-c-${p.n}-${c.id}`, `Votes for ${c.name}`, num(`n-c-${p.n}-${c.id}`, { value: "0" })));
    }
    return kids;
  }
  function paperBody() {
    const x = S.d, paper = {}, g = (id) => document.getElementById(id);
    for (const p of x.posts.filter((q) => q.kind === "contested")) {
      const o = { ballots: intOrUndef(g(`n-b-${p.n}`).value), blank: intOrUndef(g(`n-bl-${p.n}`).value), invalid: intOrUndef(g(`n-i-${p.n}`).value), candidates: {} };
      if (x.rules.nota) o.nota = intOrUndef(g(`n-nt-${p.n}`).value);
      for (const c of (x.candidates || []).filter((y) => y.post === p.id)) o.candidates[c.id] = intOrUndef(g(`n-c-${p.n}-${c.id}`).value);
      paper[p.id] = o;
    }
    return paper;
  }
  function countBody() {
    const x = S.d, kids = [statusLine("count")];
    if (S.cnt) kids.push(...countView());
    if (staff()) { kids.push(none("Counting is done by the inspector of elections or a counting agent, who sign in on the common link of the list. The Organizer and the co-organizers read the declared result in the report.")); return kids; }
    if (!isTeam()) { if (!S.cnt) kids.push(none("Only the inspector of elections and the counting agents count. An observer reads the count here once there is one.")); return kids; }
    const recount = x.status === "counted";
    if (asking("count")) { kids.push(...confirmPanel("count", "count", `${recount ? "Count again" : "Count the votes of"} ${electionName()} now?`,
      [recount ? "A recount keeps the earlier counts and needs the reason typed. The challenge time starts again." : "The sealed ballots are opened and added up for the first time, together with the paper counts typed here. The numbers are then shown to the people named for the election.", S.ask.body.paper ? "Paper counts typed on this page are sent with it." : "No paper counts are sent.", UNDONE], recount ? "Yes, count again" : "Yes, count the votes",
      (err, yes) => act("count", err, yes, async () => { const r = await api("POST", `/api/v/${S.slug}/elections/${S.eid}/count`, S.ask.body); S.paperOn = false; return r; }, recount ? "The votes were counted again." : "The votes were counted.", /^n-/))); return kids; }
    const err = window.VL.err(), why = text("n-reason", { maxlength: "300" });
    if (recount) kids.push(el("h3", {}, "Count again"), ...field("n-reason", "Reason for the recount (at least 10 letters)", why));
    else kids.push(el("p", { class: "small muted" }, "The server counts only after voting has closed, and shows its words if something is missing."));
    const pbtn = goBtn("paper-toggle", S.paperOn ? "Do not send paper counts" : "Type in paper counts", () => { S.paperOn = !S.paperOn; draw(); window.VL.focusStep("count"); }, "btn ghost");
    pbtn.setAttribute("aria-pressed", String(S.paperOn));
    if (x.mode !== "online" && !x.linkVote) kids.push(el("p", { class: "small muted" }, "If paper ballots were given out, type in the counts of each box. A recount without paper counts keeps the earlier ones."), pbtn);
    if (S.paperOn && x.mode !== "online" && !x.linkVote) kids.push(...paperFields());
    kids.push(err, el("div", { class: "row" }, goBtn("count-go", recount ? "Count again" : "Count the votes", () => { const body = {}; if (recount) body.reason = why.value.trim(); if (S.paperOn && x.mode !== "online") body.paper = paperBody(); askFor("count", "count", { body }); })));
    return kids;
  }

  // ------------------------------------------------------------------------------------------------ Step 7: challenges
  function challengeBody() {
    const x = S.d, kids = [statusLine("challenge")];
    kids.push(el("p", { class: "small muted" }, `Any person on the voter list can send a question about the count for ${plural(x.rules.challengeHours, "hour")} after the count. The inspector of elections answers each one in writing. Sending a challenge is not on this page yet.`));
    if (!S.chal) { kids.push(none("The challenges are shown once there is a count.")); return kids; }
    kids.push(S.chal.length ? el("p", { id: "chal-count" }, `${plural(S.chal.length, "challenge")}.`) : el("p", { class: "muted", id: "chal-count" }, "No challenge has been sent."));
    for (const c of S.chal) {
      const err = window.VL.err(), ans = el("textarea", { id: "ch-a-" + c.n, rows: "3", maxlength: "600" });
      const send = goBtn("ch-go-" + c.n, "Send the answer", () => act("challenge", err, send, () => api("POST", `/api/v/${S.slug}/elections/${S.eid}/challenges/${c.n}/answer`, { answer: ans.value.trim() }), `The answer to challenge ${c.n} was sent.`, new RegExp("^ch-a-" + c.n + "$")));
      kids.push(el("section", { class: "card" }, el("h3", {}, `Challenge ${c.n}`), el("p", {}, c.text), el("p", { class: "small muted" }, `Sent ${c.filedAtText || c.filedAt}. ${c.status === "open" ? "Waiting for an answer." : "Answered " + (c.answeredAtText || c.answeredAt) + "."}`), c.answer ? el("p", { id: "ch-ans-" + c.n }, "Answer: " + c.answer) : null,
        isRO() && c.status === "open" && x.status === "counted" ? [...field("ch-a-" + c.n, "The answer (10 to 600 letters)", ans), err, el("div", { class: "row" }, send)] : null));
    }
    if (!isRO() && S.chal.some((c) => c.status === "open")) kids.push(none("Only the inspector of elections answers a challenge."));
    return kids;
  }

  // ------------------------------------------------------------------------------------------------ Step 8: declare
  function declareBody() {
    const x = S.d, kids = [statusLine("declare")];
    if (x.status === "declared") { kids.push(el("p", { id: "declared-line" }, `The result was declared${x.signoff && x.signoff.by ? " (" + x.signoff.by + ")" : ""}. It is in the report.`)); return kids; }
    kids.push(el("p", {}, "The inspector of elections declares the result once the challenge time is over, every challenge has an answer, and a fresh look at the box matches the stored count. With a signing rule, the named signers are asked first and the result is declared only when enough of them sign."));
    if (S.answer) kids.push(el("div", { class: "note ok", id: "declare-answer" }, el("p", {}, S.answer.text), S.answer.line ? el("p", { class: "small" }, S.answer.line) : null));
    if (!isRO()) { kids.push(staff() ? none("The inspector of elections declares the result. The Organizer and the co-organizers read the state here.") : onlyRO()); return kids; }
    if (asking("declare")) { kids.push(...confirmPanel("declare", "declare", `Declare the result of ${electionName()} now?`,
      ["If the Organizer has set a signing rule, an email with a personal link and a code goes to each named signer and the result is declared only when enough of them sign. If there is no rule, the result is declared at once and becomes public.", UNDONE], "Yes, declare the result",
      (err, yes) => act("declare", err, yes, async () => { const r = await api("POST", `/api/v/${S.slug}/elections/${S.eid}/declare`, { confirm: "DECLARE" }); S.answer = r.declared ? null : { text: r.text || "The signers were asked.", line: `${r.mailed} emails were sent${r.notMailed ? ", " + r.notMailed + " could not be sent" : ""}.${r.notice ? " " + r.notice : ""}` }; return r; }, (r) => (r.declared ? "The result was declared." : "The signers were asked. " + (r.text || ""))))); return kids; }
    const err = window.VL.err();
    kids.push(err, el("div", { class: "row" }, goBtn("declare-go", "Declare the result", () => askFor("declare", "declare"))));
    return kids;
  }

  // ------------------------------------------------------------------------------------------------ Step 9: signing
  function signBody() {
    const x = S.d, sg = S.sg, kids = [statusLine("sign")];
    kids.push(el("p", { class: "note warn", id: "sign-words" }, (sg && sg.words) || "A confirmation by email code is not a certified electronic signature. Please verify with a local lawyer whether it counts as a signature where you are."));
    if (!staff()) { kids.push(none("The signing rule is set by the Organizer, and the state is shown to the Organizer and the co-organizers. The inspector of elections's answer to DECLARE shows who was asked.")); return kids; }
    if (sg) {
      if (sg.rule) kids.push(el("p", { id: "sign-rule" }, `Rule: ${sg.rule.threshold} of ${plural(sg.rule.signers, "person", "people")} must sign. The links last ${plural(sg.rule.windowHours, "hour")}.`));
      kids.push(el("p", { id: "sign-state" }, sg.stateText));
      if (sg.counts) kids.push(el("p", { class: "small" }, `${sg.threshold} of ${sg.askedCount} needed. Signed ${sg.counts.signed}, declined ${sg.counts.declined}, waiting ${sg.counts.waiting}.`));
      if (sg.signers) kids.push(el("ul", {}, sg.signers.map((s) => el("li", {}, `${s.label}: ${s.state}${s.reason ? ". Reason: " + s.reason : ""}`))));
    } else kids.push(el("p", { class: "muted", id: "sign-state" }, "No signing rule is set. The inspector of elections's DECLARE then declares the result at once."));
    if (!isOrg()) { kids.push(onlyOrganizer()); return kids; }
    if (x.status === "declared" || (sg && sg.final)) return kids;
    if (asking("rule")) { const n = S.ask.n; kids.push(...confirmPanel("sign", "rule", `Save the signing rule of ${electionName()} now?`,
      [`${n} ${n === 1 ? "person" : "people"} will be asked by email, with a personal link and a code, when the inspector of elections declares the result. The email addresses typed are not shown again here. Nothing is emailed by saving the rule.`, "An earlier request that nobody has answered is replaced. A rule cannot be removed on this page. " + UNDONE], "Yes, save the rule",
      (err, yes) => act("sign", err, yes, () => api("PUT", url("/signing-rule"), S.ask.body), "The signing rule was saved.", /^g-/))); return kids; }
    const err = window.VL.err(), em = el("textarea", { id: "g-emails", rows: "4", autocomplete: "off", spellcheck: "false" }), th = num("g-th", { min: "1" }), hr = num("g-hrs", { min: "1", max: "720" });
    kids.push(el("h3", {}, sg && sg.rule ? "Change the rule" : "Set the rule"), ...field("g-emails", "Email addresses of the signers, one on each line (1 to 10)", em), ...field("g-th", "How many must sign", th), ...field("g-hrs", "Hours the links last (1 to 720)", hr), err,
      el("div", { class: "row" }, goBtn("g-go", "Save the rule", () => { const signers = em.value.split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean); askFor("sign", "rule", { n: signers.length, body: { signers, threshold: intOrUndef(th.value), windowHours: intOrUndef(hr.value) } }); })));
    return kids;
  }

  // ------------------------------------------------------------------------------------------------ Step 10: report
  function reportBody() {
    const kids = [statusLine("report")], r = S.rep;
    if (!r) { kids.push(none("The report is shown once the result is declared.")); return kids; }
    kids.push(el("p", { id: "report-line" }, `Result of ${r.result.election.title}, declared ${r.result.declaredAtText || r.result.declaredAt}.`), ...resultCards(r.result.result));
    const t = r.result.turnout; if (t) kids.push(el("p", { class: "small" }, `Voted online: ${t.online}. Voted on paper: ${t.paper}.${t.proxy !== undefined ? " Voted by proxy: " + t.proxy + "." : ""} People on the voter list: ${t.eligible}.`));
    kids.push(el("p", { class: "tiny muted" }, "Fingerprint of the count: " + r.result.countFingerprint), el("p", { class: "small" }, `${plural(r.counts.length, "count")}, ${plural(r.challenges.length, "challenge")}.`));
    if (r.signing) kids.push(el("p", { class: "small", id: "report-signing" }, r.signing.stateText));
    kids.push(el("h3", {}, "Election trail"), el("ol", { id: "trail" }, r.trail.slice(0, S.trailN).map((e) => el("li", {}, `${e.atText || e.at}: ${e.summary}`))), el("p", { class: "tiny muted", role: "status", id: "trail-count" }, `${Math.min(S.trailN, r.trail.length)} of ${r.trail.length} lines shown.`));
    if (r.trail.length > S.trailN) kids.push(el("div", { class: "row" }, goBtn("trail-more", "More lines", () => { S.trailN += 20; draw(); }, "btn ghost")));
    kids.push(el("p", { class: "small muted" }, r.secrecy));
    return kids;
  }

  // ------------------------------------------------------------------------------------------------ the page
  const BODIES = { setup: setupBody, notice: noticeBody, nominations: nominationsBody, final: finalBody, voting: votingBody, count: countBody, challenge: challengeBody, declare: declareBody, sign: signBody, report: reportBody };
  const FIELD = /^(input|textarea|select)$/i;
  const walk = (n, f) => { f(n); for (const c of Array.from(n.children || [])) walk(c, f); };
  function draw() {
    // what was typed in any open form is kept across a redraw, for this list and election only
    const scope = S.mode + "/" + (S.sid || S.slug) + "/" + S.eid;
    if (S.drawn !== scope) S.drafts = {};
    else walk(root, (n) => { const id = n.getAttribute && n.getAttribute("id"); if (id && !(S.clear && S.clear.test(id)) && FIELD.test(n.tagName) && n.value !== undefined && n.getAttribute("type") !== "submit" && id !== "l-link") S.drafts[id] = n.value; });
    S.st = {};
    const who = document.getElementById("who");
    who.replaceChildren(...(staff() || S.signed ? [el("span", { class: "tiny" }, staff() ? S.me.email : S.email || "Signed in"), " ", el("button", { class: "btn ghost small", type: "button", on: { click: signOut } }, "Sign out")]
      : [el("button", { class: "btn ghost small", type: "button", id: "sign-in-top", on: { click: () => { S.signKind = "official"; drawSignIn(); } } }, "Sign in")]));
    const l = list(); const go = (k) => { if (S.busy) return; S.open = k; S.ask = null; draw(); window.VL.focusStep(k); };
    if (staff() && !l) { root.replaceChildren(el("div", { class: "page" }, el("div", { class: "hero" }, el("h1", {}, "Elections")), el("section", { class: "card" }, el("p", { class: "note" }, "No Voter List was found for this sign-in. Elections is for a Voter List.")))); return; }
    const steps = plan().map((s) => ({ ...s, body: () => BODIES[s.key]() }));
    const pick = staff() && S.me.lists.length > 1 ? el("p", {}, el("label", { for: "list-pick" }, "List "), el("select", { id: "list-pick", on: { change: async (e) => { if (S.busy) { e.currentTarget.value = S.sid; return; } resetList(); S.sid = e.currentTarget.value; S.slug = String(list().link || "").split("/").pop(); setHash(); await loadList().catch((x) => drawFailed(x, loadList)); } } }, S.me.lists.map((x) => el("option", { value: x.id, selected: x.id === S.sid }, x.name)))) : null;
    const role = staff() ? (l.role === "organizer" ? "Organizer" : "Co-organizer") : S.roles.length ? S.roles.map((r) => ROLE_WORDS[r] || r).join(", ") : "not named for this election";
    const note = S.d && S.d.status === "cancelled" ? el("p", { class: "note warn", role: "status" }, "This election was canceled.") : null;
    root.replaceChildren(el("div", { class: "page" }, el("div", { class: "hero" }, el("h1", {}, "Elections"), el("p", { class: "muted" }, staff() ? l.name : "", staff() ? " (" + role + ")" : "Signed in as: " + role, S.d ? ": " + S.d.title : "")), pick,
      note, window.VL.stepbar(steps, go), window.VL.stepcards(steps, go),
      el("section", { class: "card", id: "not-yet" }, el("h2", {}, "Not on this page yet"), el("p", { class: "small" }, "Sending a nomination, withdrawing it, appealing a rejection, voting online, the receipt check, sending a challenge, choosing an earlier frozen voter list for the notice, removing a signing rule, proxy ballots and a Hindi version are not on this page yet. The server has most of them.")),
      el("p", { class: "tiny muted" }, "Rules are shown as the Organizer typed them. Please verify with a local lawyer.")));
    S.drawn = scope; S.clear = null;
    for (const [id, v] of Object.entries(S.drafts)) { const n = document.getElementById(id); if (n && FIELD.test(n.tagName)) n.value = v; }
  }
  boot();
})();
