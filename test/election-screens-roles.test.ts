// Elections, EL-6 (0.23.0): roles and refusals, the lists (search and pages), signing through the screens, a cancelled election, the dark module, ballot secrecy and the page files.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { EL } from "../src/election-messages";
import { AGENT, CO, DEFAULT_POSTS, OBSERVER, RO, SCHED, asMember, at, base, draft, emailOf, nominate, notice, standardVotes, staffUrl, toFinal, toVoting, voterUrl, type World } from "./elections-world";
import { SIGNERS, afterWindow, answer, counted, links, status as signStatus } from "./election-signing-world";
import { ELECTION_JS, posts, runElection, st, stepOpen } from "./election-page-run";

const q = (w: { h: World["h"] }, sql: string, ...a: unknown[]) => w.h.raw.query(sql).all(...(a as never[])) as any[];
const staffPage = (w: World, jar = w.jar) => runElection(w.h, jar, { hash: `#/${w.sid}/${w.eid}` });
const officialPage = async (w: World, email: string) => runElection(w.h, await asMember(w, email), { hash: `#/v/${w.slug}/${w.eid}` });
const mk = async (o: { mode?: string; voters?: number } = {}) => draft(await base({ voters: o.voters ?? 8 }), { mode: o.mode });
const SCH = (m: string) => ({ nominationsOpen: `2026-${m}-12T10:00`, nominationsClose: `2026-${m}-14T18:00`, withdrawalClose: `2026-${m}-15T18:00`, votingOpen: `2026-${m}-20T09:00`, votingClose: `2026-${m}-20T18:00` });

describe("roles: the page draws only what the role may use, and the server's own refusal is shown word for word", () => {
  test("a co-organizer reads everything and cannot change anything; email addresses of nominees are masked", async () => {
    const w = await mk(); expect((await notice(w)).status).toBe(200); w.h.clock.now = at("2026-11-12T11:00"); expect((await nominate(w, 0, 0)).status).toBe(201);
    const p = await staffPage(w, w.coJar);
    expect(p.text()).toContain("Co-organizer");
    await stepOpen(p, "nominations"); expect(p.text()).toMatch(/Email address: [*]+1@sample[.]example/); expect(p.text()).not.toContain("v1@sample.example");
    expect(p.all().some((e) => e.tagName === "button" && /^(nm-|ap-)/.test(e.attrs.id ?? ""))).toBe(false);
    for (const id of ["notice-go", "final-go", "open-go", "close-go", "extend-go", "g-go", "d-go", "cancel-go", "postpone-go"]) expect(p.by(id), id).toBeNull();
    expect(posts(p)).toEqual([]);
    const org = await staffPage(w); await stepOpen(org, "nominations"); expect(org.text()).toContain("v1@sample.example"); // the Organizer sees it in full
  });

  test("a voter who is not named for the election sees no step of the team and the page asks for nothing the server would refuse", async () => {
    const w = await mk(); expect((await notice(w)).status).toBe(200);
    const p = await runElection(w.h, await asMember(w, emailOf(0)), { hash: `#/v/${w.slug}/${w.eid}` });
    expect(p.text()).toContain("not named for this election"); await stepOpen(p, "nominations");
    expect(p.calls.filter((c) => /\/(nominations|count|roll)/.test(c.url))).toEqual([]); // not even asked
    expect(p.all().filter((e) => e.tagName === "button" && /-(go|yes|acc|rej)\b/.test(e.attrs.id ?? ""))).toEqual([]);
  });

  test("an observer reads; a counting agent has the desk but cannot declare; only the inspector of elections decides a nomination", async () => {
    const w = await mk({ mode: "mixed" }); await toVoting(w); await standardVotes(w);
    const agent = await officialPage(w, AGENT); await stepOpen(agent, "voting"); expect(agent.by("v-find")).not.toBeNull();
    await stepOpen(agent, "declare").catch(() => {}); expect(agent.by("declare-go")).toBeNull();
    const obs = await officialPage(w, OBSERVER); await stepOpen(obs, "voting"); expect(obs.by("v-find")).toBeNull(); expect(obs.must("turnout").textContent).toContain("7 of 8 people have voted.");
    const w2 = await mk(); expect((await notice(w2)).status).toBe(200); w2.h.clock.now = at("2026-11-12T11:00"); await nominate(w2, 0, 0);
    const a2 = await officialPage(w2, AGENT); await stepOpen(a2, "nominations"); expect(a2.by("nm-acc-" + q(w2, "SELECT id FROM el_nominations")[0].id)).toBeNull(); expect(a2.text()).toContain("Only the inspector of elections");
  });

  test("a role that changed after the page was drawn: the server's refusal is shown word for word and nothing changed", async () => {
    const w = await mk(); const p = await staffPage(w); await stepOpen(p, "notice"); await p.press("notice-go");
    const co = q(w, "SELECT role FROM memberships WHERE email = ?", CO)[0].role as string;
    w.h.raw.exec(`UPDATE memberships SET role = '${co}' WHERE email = '${w.organizer}'`); // the Organizer was made a co-organizer meanwhile
    const said = await w.h.call("POST", staffUrl(w, "/notice"), { confirm: "NOTICE" }, w.jar); expect(said.status).toBeGreaterThanOrEqual(400); // what the server says to this person
    await p.press("notice-yes");
    expect(st(p, "notice")).toBe("Status: Blocked: " + said.json.error); expect(q(w, "SELECT status FROM el_elections")[0].status).toBe("draft");
  });

  test("a cancelled election: the reason shows, the other steps are locked, no action is drawn", async () => {
    const w = await mk(); expect((await w.h.call("POST", staffUrl(w, "/cancel"), { confirm: "CANCEL", reason: "The hall could not be booked." }, w.jar)).status).toBe(200);
    const p = await staffPage(w); expect(p.must("cancelled-note").textContent).toContain("The hall could not be booked."); expect(st(p, "setup")).toBe("Status: Cancelled");
    for (const k of ["notice", "nominations", "final", "voting", "count", "challenge", "declare", "sign", "report"]) expect(p.step(k)).toContain("This election was canceled");
    for (const id of ["cancel-go", "postpone-go", "d-go", "notice-go"]) expect(p.by(id), id).toBeNull();
  });

  test("the module is dark: the page says so and draws nothing to act on", async () => {
    const b = await base({ voters: 4, flag: false }); const p = await runElection(b.h, b.jar, { hash: `#/${b.sid}` });
    expect(p.text()).toContain("Elections is not switched on"); expect(p.by("d-go")).toBeNull();
  });

  test("signed out: the sign-in comes first, for either kind of person, and nothing else is shown", async () => {
    const b = await base({ voters: 4 });
    const staff = await runElection(b.h, {}, { hash: "" }); expect(staff.by("em")).not.toBeNull(); expect(staff.by("kind-official")).not.toBeNull(); expect(staff.by("d-go")).toBeNull();
    await staff.press("kind-official"); expect(staff.by("l-link")).not.toBeNull();
    staff.set("l-link", "https://example.invalid/not-a-link"); staff.set("em", "ro@sample.example"); await staff.press("em-go");
    expect(staff.text()).toContain("Please paste the common link of the list"); expect(posts(staff)).toEqual([]);
    // an inspector of elections opens the common link, signs in with the email code, and is taken to the election
    const w = await mk(); expect((await notice(w)).status).toBe(200);
    const o = await runElection(w.h, {}, { hash: `#/v/${w.slug}/${w.eid}` }); expect(o.by("em")).not.toBeNull(); expect(o.by("l-link")).toBeNull();
    o.set("em", RO); await o.press("em-go"); o.set("cd", w.h.code(RO)); await o.press("cd-go");
    expect(o.text()).toContain("Signed in as: inspector of elections"); expect(o.by("sign-in-top")).toBeNull();
  });
});

describe("lists: every list that can pass a server limit is searchable and paged, so any item can be chosen", () => {
  test("elections: 25 of them, 20 at first, a search by title, and any election by its number", async () => {
    const b = await base({ voters: 4 }); const ids: string[] = [];
    for (let i = 1; i <= 25; i++) { const r = await b.h.call("POST", `/api/lists/${b.sid}/elections`, { title: `Election ${String(i).padStart(2, "0")}`, mode: "online", schedule: SCH("12"), posts: [{ title: "Chair", seats: 1 }] }, b.jar); expect(r.status).toBe(201); ids.push(r.json.election.id); b.h.clock.now += 1000; }
    const p = await runElection(b.h, b.jar, { hash: `#/${b.sid}` });
    expect(p.must("e-count").textContent).toBe("20 of 25 elections shown."); await p.press("e-more"); expect(p.must("e-count").textContent).toBe("25 of 25 elections shown.");
    p.set("e-find", "Election 03"); await p.press("e-find-go"); expect(p.must("e-count").textContent).toBe("1 of 1 elections shown."); expect(p.must("e-list").textContent).toContain("Election 03");
    p.set("e-find", "No such title"); await p.press("e-find-go"); expect(p.must("e-none").textContent).toContain("No election of this list matches");
    p.set("e-find", ids[0]!); await p.press("e-find-go"); await p.press("e-open-id"); expect(p.text()).toContain("Election 01"); expect(p.text()).toContain("Status of the election: Draft");
  }, 60_000);

  test("the paper desk: a search that matches more than 20 people says so, and a longer search reaches any one person", async () => {
    const w = await mk({ mode: "in_person", voters: 12 }); await toVoting(w);
    const p = await officialPage(w, AGENT); await stepOpen(p, "voting");
    p.set("v-find", "Sample"); await p.press("v-find-go"); expect(p.must("v-results").children.length).toBe(12); expect(p.by("v-more")).toBeNull();
    p.set("v-find", "A-112"); await p.press("v-find-go"); expect(p.must("v-results").children.length).toBe(1); expect(p.text()).toContain("A-112");
    p.set("v-find", "no one by this name"); await p.press("v-find-go"); expect(p.must("v-none").textContent).toContain("No person");
  }, 60_000);

  test("the trail of the report is paged", async () => {
    const w = await counted(); afterWindow(w);
    expect((await w.h.call("POST", voterUrl(w, "/declare"), { confirm: "DECLARE" }, await asMember(w, RO))).status).toBe(200);
    const p = await staffPage(w); await stepOpen(p, "report");
    const total = Number(/of (\d+) lines/.exec(p.must("trail-count").textContent)![1]); expect(total).toBeGreaterThan(20);
    expect(p.must("trail").children.length).toBe(20); await p.press("trail-more"); expect(p.must("trail").children.length).toBe(Math.min(40, total));
  }, 60_000);
});

describe("signing through the screens", () => {
  test("the Organizer sets the rule (second step), DECLARE asks the signers, the page shows who signed, and the result is declared when enough have", async () => {
    const w = await counted(); afterWindow(w);
    const org = await staffPage(w); await stepOpen(org, "sign");
    expect(org.must("sign-words").textContent).toMatch(/not a certified electronic signature/i); expect(org.must("sign-words").textContent).toMatch(/verify with a local lawyer/i);
    org.set("g-emails", SIGNERS.join("\n")); org.set("g-th", "2"); org.set("g-hrs", "0"); await org.press("g-go");
    expect(org.must("rule-ask").textContent).toContain("3 people"); for (const s of SIGNERS) expect(org.text()).not.toContain(s);
    await org.press("rule-yes"); expect(st(org, "sign")).toBe("Status: Blocked: " + EL.signRuleHours); // the server's words for a bad number of hours
    await org.press("rule-back"); expect(org.must("g-emails").value).toBe(SIGNERS.join("\n")); // what was typed is still there
    org.set("g-hrs", "48"); await org.press("g-go"); await org.press("rule-yes");
    expect(q(w, "SELECT COUNT(*) AS n FROM el_sign_rules")[0].n).toBe(1); expect(st(org, "sign")).toBe("Status: In progress: the rule is set; the signers are asked when the result is declared");
    expect(q(w, "SELECT COUNT(*) AS n FROM mail_outbox WHERE kind = 'sign-invite'")[0].n).toBe(0); // saving the rule sends no email
    const ro = await officialPage(w, RO); await stepOpen(ro, "declare"); await ro.press("declare-go"); expect(ro.must("declare-ask").textContent).toContain("signing rule"); await ro.press("declare-yes");
    expect(q(w, "SELECT status FROM el_elections")[0].status).toBe("counted");
    expect(ro.must("declare-answer").textContent).toContain("3 emails were sent."); expect(st(ro, "declare")).toBe("Status: In progress: waiting for signatures");
    for (const s of SIGNERS) expect(ro.text()).not.toContain(s);
    const org2 = await staffPage(w); await stepOpen(org2, "sign"); expect(org2.must("sign-state").textContent).toContain("waiting for signatures");
    expect(org2.text()).toContain("Signer 1: waiting"); for (const s of SIGNERS) expect(org2.text()).not.toContain(s);
    for (const who of SIGNERS.slice(0, 2)) expect((await answer(w, "sign", who)).status).toBe(200);
    const org3 = await staffPage(w); await stepOpen(org3, "sign"); expect(org3.must("sign-state").textContent).toContain("Signed and final"); expect(st(org3, "sign")).toBe("Status: Done");
    expect(q(w, "SELECT status FROM el_elections")[0].status).toBe("declared");
    void links; void signStatus;
  }, 60_000);
});

describe("ballot secrecy: only what the server gives that role", () => {
  test("no page address ever reaches a ballot, a receipt or a vote, and the count is read only once the server says there is one", () => {
    const urls = [...ELECTION_JS.matchAll(/api\(\s*"[A-Z]+"\s*,\s*[`"]([^`"]*)/g)].map((m) => m[1]!);
    expect(urls.length).toBeGreaterThan(20);
    for (const u of urls) expect(/\/(ballot|ballot-code|vote|receipt|own-nominations|proxies?)\b/.test(u), u).toBe(false);
  });

  test("while voting is on the team sees a head count and the register at the desk, and nothing of any choice; after the count the officials read the same numbers the server gives", async () => {
    const w = await mk({ mode: "mixed" }); await toVoting(w); await standardVotes(w);
    const ro = await officialPage(w, RO); const org = await staffPage(w);
    for (const p of [ro, org]) { await stepOpen(p, "voting"); expect(p.must("turnout").textContent).toBe("7 of 8 people have voted. Only this number is shown while voting is on; what was chosen is never shown."); }
    for (const p of [ro, org]) { expect(p.text()).not.toMatch(/votes\b.*Elected|Elected|Ballots:/); expect(p.calls.filter((c) => /\/(count|results|report)$/.test(c.url))).toEqual([]); }
    // the server itself refuses the count before the close: this page never asks
    expect((await w.h.call("GET", voterUrl(w, "/count"), undefined, await asMember(w, RO))).json.code).toBe("results_locked");
  }, 60_000);
});

describe("the page files", () => {
  const HTML = readFileSync("public/election/index.html", "utf8"), HEADERS = readFileSync("public/_headers", "utf8");
  test("the page exists, loads only its own scripts, has a persistent status region and a skip link; no inline script or handler", () => {
    expect(existsSync("public/election/index.html")).toBe(true); expect(HTML).toContain('src="/assets/election.js"');
    expect(/<script(?![^>]*\bsrc=)/i.test(HTML)).toBe(false); expect(/\son[a-z]+\s*=/i.test(HTML)).toBe(false);
    for (const m of HTML.matchAll(/(?:src|href)="([^"]+)"/g)) expect(m[1]!.startsWith("/") || m[1]!.startsWith("#"), m[1]).toBe(true); // nothing from another site
    expect(HTML).toContain('id="live" role="status" aria-live="polite"'); expect(HTML).toContain('class="skip"'); expect(HTML).toContain('name="viewport"'); expect(HTML).toContain("noindex");
  });
  test("the strict policy of the site covers the page: no script from another site except the sign-in box the other pages load", () => {
    expect(HEADERS).toMatch(/\/\*\n(?:  .*\n)*?  Content-Security-Policy: default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' https:\/\/challenges\.cloudflare\.com;/);
  });
  test("the controls are 44 px high on a phone and every field has a label", () => {
    const css = readFileSync("public/assets/app.css", "utf8"); expect(css).toMatch(/\.btn\{[^}]*min-height:\s*44px/); expect(css).toMatch(/(?:input|select|textarea)[^{]*\{[^}]*min-height:\s*44px/);
    for (const m of ELECTION_JS.matchAll(/\b(?:text|num|when)\("([a-z][\w-]*)"/g)) expect(ELECTION_JS.includes(`field("${m[1]}"`) || ELECTION_JS.includes(`"${m[1]}", "`), m[1]).toBe(true);
  });
  test("every address the page calls is a real route (the shared scan of pages.test.ts covers election.js as well)", () => { expect(readFileSync("test/pages.test.ts", "utf8")).toContain("public/election/index.html"); expect(readFileSync("test/wording.test.ts", "utf8")).toContain("public/election/index.html"); });
  test("wording: gentle, no possessives, the lawyer line where rules show, the open items are listed", () => {
    expect(ELECTION_JS).toMatch(/verify with a local lawyer/i); expect(ELECTION_JS).toContain("Not on this page yet"); expect(ELECTION_JS).toContain("Sending a nomination");
    expect(/\b(your|yours|my|mine)\b/i.test(ELECTION_JS.replace(/\/\/.*$/gm, ""))).toBe(false);
  });
});
void SCHED;
