// Meetings, MT-13 (0.22.0): the stepwise screens at /meeting/ for the Organizer and co-organizers.
// The page is run in a very small browser (test/meeting-page-run.ts) against the real handler with real migrations on SQLite and the harness's fixed clock.
// The server is the authority: a gate is shown from what the server answers, and a refusal is shown word for word. Guards are proved by a planted variant (falsifiability).
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { routeTable } from "../src/handler";
import { MSG } from "../src/meeting-messages";
import { makeHarness, newList } from "./harness";
import { PAGE_JS, runMeeting } from "./meeting-page-run";
import { SIGNERS, START, answer, links, ok, q, world, type W } from "./meeting-signing-world";

const HTML = readFileSync("public/meeting/index.html", "utf8");
const NUM: Record<string, number> = { setup: 1, agenda: 2, rules: 3, notice: 4, attend: 5, motions: 6, result: 7, minutes: 8, sign: 9, close: 10 };
type P = Awaited<ReturnType<typeof runMeeting>>;
const stepOpen = async (p: P, key: string) => { const b = p.all().find((e) => e.tagName === "button" && new RegExp(`^(Open|Change): Step ${NUM[key]}\\.`).test(e.attrs["aria-label"] ?? "")); if (b) await p.fire(b, "click"); else if (!p.by("h-" + key)) throw new Error("no way to open " + key); /* a step that is "now" is already open */ };
const st = (p: P, key: string) => p.by("st-" + key)?.textContent ?? "";
const login = async (w: W) => { w.h.clock.now = START; w.jar.vl = (await w.h.staff("organizer@sample.example")).vl; w.coJar.vl = (await w.h.staff("co@sample.example")).vl; };
const session = async (w: W) => ok(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions`, { title: "Annual meeting", startsAt: "2026-12-05T18:00", place: "Club house", mode: "in_person" }, w.jar), 201).session.id as string;
const mark = async (w: W, aid: string, who: string[]) => { for (const x of who) ok(await w.h.call("POST", `/api/lists/${w.sid}/attendance/sessions/${aid}/mark`, { voterId: w.v[x] }, w.jar), 200); };
const setRule = async (w: W) => ok(await w.h.call("PUT", `${w.base}/rules/annual`, { noticeDays: 21, quorumPercent: 50, clause: "Bylaw 12", adjournClause: "Meet again after seven days." }, w.jar), 200);
const draftMeeting = async (w: W, aid: string) => ok(await w.h.call("POST", w.base, { title: "AGM", type: "annual", startsAt: "2026-12-05T18:00", place: "Club house", mode: "in_person", visibility: "private", attendanceSessionId: aid }, w.jar), 201).meeting.id as string;

describe("MT-13: the full path, from set up to the signed result, closed and minuted", () => {
  test("every step is reached through the page; each status follows the server; refusals are the server's own words and the step is shown as blocked with that reason", async () => {
    const w = await world(); const aid = await session(w);
    let p = await runMeeting(w.h, w.jar);
    expect(p.text()).toContain("Step 1. Set up"); expect(st(p, "setup")).toBe("Status: Not started");
    expect(p.step("agenda")).toContain("Opens after the meeting is set up"); // the next step is not open yet
    // Step 1: create, then name the chair and the secretary
    p.set("n-title", "Annual meeting"); p.set("n-type", "annual"); p.set("n-at", "2026-12-05T18:00"); p.set("n-place", "Club house"); p.set("n-mode", "in_person"); p.set("n-att", aid);
    await p.press("n-go");
    const mid = (q(w.h, "SELECT id FROM mtg_meetings")[0]).id as string;
    expect(st(p, "setup")).toBe("Status: In progress"); // the meeting exists; the chair and the secretary are not named
    p.set("r-cn", "Mr Chair Person"); p.set("r-ce", "chair@sample.example"); p.set("r-sn", "Ms Secretary Person"); p.set("r-se", "secretary@sample.example"); await p.press("r-go");
    expect(p.step("setup")).toContain("Done");
    // Step 2: one decision item
    expect(st(p, "agenda")).toBe("Status: Not started");
    p.set("a-title", "Approve the budget"); p.set("a-kind", "decision"); p.set("a-min", "20"); await p.press("a-go");
    expect(p.step("agenda")).toContain("Done");
    const item = (q(w.h, "SELECT id FROM mtg_items")[0]).id as string;
    // Step 4 before Step 3: the server refuses (no rule); the page shows its words as the reason, keeps the step open, and the meeting is unchanged
    await stepOpen(p, "notice"); await p.press("ntc-go"); await p.press("ntc-yes");
    expect(st(p, "notice")).toBe("Status: Blocked: " + MSG.noRule); expect(p.must("ntc-yes").disabled).toBe(false);
    expect(q(w.h, "SELECT status FROM mtg_meetings")[0].status).toBe("draft");
    // Step 3: the rule (with the lawyer line)
    await stepOpen(p, "rules"); expect(p.must("lawyer").textContent).toMatch(/verify with a local lawyer/i);
    p.set("q-days", "21"); p.set("q-pct", "50"); p.set("q-clause", "Bylaw 12"); p.set("q-adj", "Meet again after seven days."); await p.press("q-go");
    expect(p.step("rules")).toContain("Done");
    // Step 4: the notice goes out
    await stepOpen(p, "notice"); await p.press("ntc-go"); await p.press("ntc-yes");
    expect(p.step("notice")).toContain("Done"); expect(q(w.h, "SELECT status FROM mtg_meetings")[0].status).toBe("noticed");
    // Step 5: too early to open: the server's words; then on the day, with the quorum not met yet
    w.h.clock.now = START - 3_600_000; w.jar.vl = (await w.h.staff("organizer@sample.example")).vl; w.coJar.vl = (await w.h.staff("co@sample.example")).vl;
    p = await runMeeting(w.h, w.jar, { hash: `#/${w.sid}/${mid}` });
    expect(st(p, "attend")).toBe("Status: In progress"); expect(p.must("att-link").attrs.href).toBe(`/attendance/#/${w.sid}`);
    await p.press("open-go"); expect(st(p, "attend")).toBe("Status: Blocked: " + MSG.tooEarlyToOpen);
    await login(w); await p.press("open-go");
    expect(q(w.h, "SELECT status FROM mtg_meetings")[0].status).toBe("open");
    expect(st(p, "attend")).toStartWith("Status: Blocked: Quorum: 50 percent of the 4 homes that may attend, which is 2. Present now: 0."); // the server's own words
    expect(p.step("motions")).toContain("Not started");
    await mark(w, aid, ["asha", "bharat", "chitra"]); await p.press("att-again");
    expect(p.step("attend")).toContain("Done");
    // Step 6: two motions; the counts are typed
    p = await runMeeting(w.h, w.jar, { hash: `#/${w.sid}/${mid}` }); await stepOpen(p, "motions");
    await p.settle(); expect(p.by("x-item")).not.toBeNull();
    for (const text of ["That the budget for the year is approved as circulated.", "That the accounts are adopted."]) { p.set("x-item", item); p.set("x-text", text); p.set("x-maj", "simple"); p.set("x-mover", w.v.asha!); p.set("x-sec", w.v.bharat!); await p.press("x-go"); await stepOpen(p, "motions"); }
    expect(p.text()).toContain("Motion 1"); expect(p.text()).toContain("Motion 2");
    // too many counts: refused by the server with its words
    p.set("c-m-1", "show_of_hands"); p.set("c-for-1", "9"); p.set("c-ag-1", "0"); p.set("c-ab-1", "0"); p.set("c-cn-1", "Mr Counter One"); p.set("c-ce-1", "counter1@sample.example"); await p.press("c-go-1");
    expect(st(p, "motions")).toBe("Status: Blocked: " + MSG.tooManyVotes); expect(p.must("c-for-1").value).toBe("9"); // what was typed is still there
    p.set("c-for-1", "3"); await p.press("c-go-1");
    expect(q(w.h, "SELECT outcome FROM mtg_results")[0].outcome).toBe("passed");
    // Close and Sign are refused while a motion has no result, in the server's words
    await stepOpen(p, "close"); await p.press("close-ask"); await p.press("close-yes");
    expect(st(p, "close")).toBe("Status: Blocked: " + MSG.openMotions); expect(q(w.h, "SELECT status FROM mtg_meetings")[0].status).toBe("open");
    await stepOpen(p, "sign"); p.set("s-emails", SIGNERS.join("\n")); p.set("s-th", "2"); p.set("s-dl", "2026-12-12T18:00"); await p.press("s-go"); await p.press("s-yes");
    expect(st(p, "sign")).toBe("Status: Blocked: " + MSG.signMotionOpen); expect(q(w.h, "SELECT COUNT(*) AS n FROM mtg_sign_requests")[0].n).toBe(0);
    // Step 6 again: the second motion is withdrawn (a reason is needed), Step 7 shows the declared result
    await stepOpen(p, "motions"); p.set("w-2", "The mover took it back."); await p.press("wd-go-2");
    expect(q(w.h, "SELECT status FROM mtg_motions WHERE number = 2")[0].status).toBe("withdrawn");
    await stepOpen(p, "result"); expect(p.must("res-1").textContent).toBe("Passed. For 3, against 0, abstain 0. Show of hands."); expect(p.step("result")).toContain("Done");
    // Step 9: ask the signers; the page shows "Signer 1" and so on, never an email address, a code or a link
    await stepOpen(p, "sign"); p.set("s-emails", SIGNERS.join("\n")); p.set("s-th", "2"); p.set("s-dl", "2026-12-12T18:00"); await p.press("s-go"); await p.press("s-yes");
    expect(st(p, "sign")).toBe("Status: In progress"); expect(p.must("sign-state").textContent).toBe("Waiting for signatures.");
    expect(p.text()).toContain("Signer 1: waiting");
    const shown = p.text(); for (const s of SIGNERS) expect(shown).not.toContain(s);
    for (const x of Object.values(links(w))) { expect(shown).not.toContain(x.code); expect(shown).not.toContain(x.token); }
    ok(await answer(w, mid, "sign", "ann@sample.example"), 200); ok(await answer(w, mid, "sign", "bob@sample.example"), 200);
    // Step 10: close (asks once more first), then Step 8: the minutes
    p = await runMeeting(w.h, w.jar, { hash: `#/${w.sid}/${mid}` });
    expect(p.step("sign")).toContain("Done"); expect(p.step("minutes")).toContain("Opens after the meeting is closed");
    await stepOpen(p, "close"); await p.press("close-ask"); expect(p.by("close-yes")).not.toBeNull(); expect(q(w.h, "SELECT status FROM mtg_meetings")[0].status).toBe("open"); // nothing yet
    await p.press("close-yes"); expect(q(w.h, "SELECT status FROM mtg_meetings")[0].status).toBe("closed"); expect(p.step("close")).toContain("Done");
    await stepOpen(p, "minutes"); expect(st(p, "minutes")).toBe("Status: Not started");
    p.set("min-text", "The meeting approved the budget. Three people were present."); p.set("min-src", "human"); await p.press("min-go");
    expect(p.step("minutes")).toContain("In progress"); expect(q(w.h, "SELECT status FROM mtg_minutes")[0].status).toBe("draft");
    // every call the page made was to this list's own Meetings, Attendance or sign-in addresses
    for (const c of p.calls) expect(c.url, c.url).toMatch(new RegExp(`^/api/(lists/${w.sid}/|attendance/lists$|auth/)`));
  }, 60_000);
});

describe("MT-13: the gate is the server's (falsifiable)", () => {
  test("the quorum step follows what the server answers: its words are shown as they are, and a page that decided for itself would not pass this check", async () => {
    const w = await world(); const aid = await session(w); await setRule(w);
    const m = await draftMeeting(w, aid);
    ok(await w.h.call("POST", `${w.base}/${m}/agenda`, { title: "Budget", kind: "decision", minutes: 5 }, w.jar), 201);
    ok(await w.h.call("POST", `${w.base}/${m}/notice`, {}, w.jar), 201);
    ok(await w.h.call("PUT", `${w.base}/${m}/roles`, { chair: { name: "Mr Chair Person", email: "chair@sample.example" }, secretary: { name: "Ms Secretary Person", email: "secretary@sample.example" } }, w.jar), 200);
    await login(w); ok(await w.h.call("POST", `${w.base}/${m}/open`, {}, w.jar), 200);
    const hash = `#/${w.sid}/${m}`; const isMeeting = (u: string) => u === `/api/lists/${w.sid}/meetings/${m}`;
    const real = await runMeeting(w.h, w.jar, { hash }); // nobody is marked: the server says the quorum is not met
    expect(st(real, "attend")).toStartWith("Status: Blocked: Quorum: 50 percent");
    const yes = await runMeeting(w.h, w.jar, { hash, wrap: (_m, u, r) => (isMeeting(u) ? { ...r, json: { ...r.json, quorum: { ...r.json.quorum, met: true } } } : r) });
    expect(real.step("attend")).not.toContain("Done"); expect(yes.step("attend")).toContain("Done"); // the display flips with the server's answer, and with nothing else
    const words = await runMeeting(w.h, w.jar, { hash, wrap: (_m, u, r) => (isMeeting(u) ? { ...r, json: { ...r.json, quorum: { ...r.json.quorum, words: "The server says this." } } } : r) });
    expect(st(words, "attend")).toBe("Status: Blocked: The server says this."); expect(words.must("quorum-words").textContent).toBe("The server says this.");
    // the planted variant: a page that decides the quorum for itself shows "Done" where the server said no, so the first expectation above is what catches it
    expect(PAGE_JS).toContain("q && q.met");
    const planted = await runMeeting(w.h, w.jar, { hash, src: PAGE_JS.replace("q && q.met", "true") });
    expect(planted.step("attend")).toContain("Done"); expect(planted.step("attend")).not.toContain("Blocked");
  });

  test("a step does not open until the server's own fact allows it, and no dead button is drawn", async () => {
    const w = await world(); await setRule(w);
    const p = await runMeeting(w.h, w.jar);
    for (const k of ["agenda", "rules", "notice", "attend", "motions", "result", "minutes", "sign", "close"]) { expect(p.step(k), k).toContain("Not started"); expect(p.step(k), k).toContain("Opens after"); }
    // the only disabled buttons are the nine locked steps in the step bar; nothing in the open step is disabled
    expect(p.all().filter((e) => e.tagName === "button" && e.disabled).length).toBe(9);
    expect(p.must("n-go").disabled).toBe(false);
  });
});

describe("MT-13: roles and other lists", () => {
  test("a co-organizer sees what the Organizer set up, and no setup, notice, signing or closing button; the server refuses the same calls", async () => {
    const w = await world(); const aid = await session(w); await setRule(w);
    const m = await draftMeeting(w, aid);
    ok(await w.h.call("POST", `${w.base}/${m}/agenda`, { title: "Budget", kind: "decision", minutes: 5 }, w.jar), 201);
    const co = await runMeeting(w.h, w.coJar, { hash: `#/${w.sid}/${m}` });
    expect(co.text()).toContain("(Co-organizer)"); expect(co.text()).toContain("AGM");
    expect(co.by("r-go")).toBeNull(); expect(co.text()).toContain("Only the Organizer can do this part.");
    await stepOpen(co, "agenda"); expect(co.by("a-go")).toBeNull(); await stepOpen(co, "rules"); expect(co.by("q-go")).toBeNull(); expect(co.must("lawyer").textContent).toMatch(/local lawyer/);
    await stepOpen(co, "notice"); expect(co.by("ntc-go")).toBeNull();
    for (const [method, path, body] of [["POST", `${w.base}/${m}/notice`, {}], ["PUT", `${w.base}/${m}/roles`, { chair: { name: "Mr Chair", email: "c@sample.example" } }], ["POST", `${w.base}/${m}/signing`, { signers: SIGNERS, threshold: 1, deadline: "2026-12-12T18:00" }], ["POST", `${w.base}/${m}/close`, {}]] as const) {
      const r = await w.h.call(method, path, body, w.coJar); expect([method + " " + path, r.status]).toEqual([method + " " + path, 403]);
    }
    const none = await runMeeting(w.h, w.coJar); expect(none.by("n-go")).toBeNull(); expect(none.text()).toContain("Only the Organizer can do this part.");
  });

  test("another list's meeting is never reached: a link to it opens the person's own list, and the server refuses the same call", async () => {
    const w = await world(); const other = await newList(w.h, { email: "other@sample.example" });
    const om = ok(await w.h.call("POST", `/api/lists/${other.sid}/meetings`, { title: "Other list meeting", type: "annual", startsAt: "2026-12-05T18:00", place: "Elsewhere", mode: "in_person" }, other.jar), 201).meeting.id as string;
    const p = await runMeeting(w.h, w.jar, { hash: `#/${other.sid}/${om}` });
    expect(p.text()).not.toContain("Other list meeting"); expect(p.text()).toContain("Step 1. Set up");
    for (const c of p.calls) expect(c.url).not.toContain(other.sid);
    for (const [m, path] of [["GET", `/api/lists/${other.sid}/meetings`], ["GET", `/api/lists/${other.sid}/meetings/${om}`], ["GET", `/api/lists/${other.sid}/meetings/${om}/decisions`]] as const) expect([path, (await w.h.call(m, path, undefined, w.jar)).status]).not.toEqual([path, 200]);
  });

  test("Meetings switched off: a plain message and no step; with no sign-in only the sign-in is shown", async () => {
    const h = await makeHarness({ MEETINGS_ENABLED: "0" }); const { jar } = await newList(h);
    const off = await runMeeting(h, jar); expect(off.text()).toContain("Meetings is not switched on for this site yet."); expect(off.text()).not.toContain("Step 1.");
    const out = await runMeeting(h, {}); expect(out.text()).toContain("Send a code"); expect(out.text()).not.toContain("Step 1.");
  });
});

describe("MT-13: the page files", () => {
  const JS = PAGE_JS;
  test("the page exists, is served by the shared headers rule (strict policy, no framing, no sniffing), and is not an address to be rewritten", () => {
    expect(existsSync("public/meeting/index.html")).toBe(true);
    const headers = readFileSync("public/_headers", "utf8"); expect(headers.split("\n")[0]).toBe("/*"); // one rule for every address, /meeting/ included
    expect(headers).toContain("script-src 'self' https://challenges.cloudflare.com"); expect(headers).toContain("frame-ancestors 'none'");
    expect(readFileSync("public/_redirects", "utf8")).not.toContain("/meeting"); expect(JSON.parse(readFileSync("public/_routes.json", "utf8")).include).toEqual(["/api/*", "/paytest", "/paytest/*"]); // the two /paytest entries are the owner's temporary payment test
    for (const s of HTML.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) expect(existsSync("public" + s[1]), s[1]).toBe(true);
    expect(HTML).toContain('src="/assets/meeting.js"'); expect(/<script(?![^>]*\bsrc=)/i.test(HTML)).toBe(false); expect(/\son[a-z]+\s*=/i.test(HTML)).toBe(false);
    expect(HTML).toContain('name="robots" content="noindex,nofollow"'); expect(HTML).toContain('name="referrer" content="no-referrer"');
  });
  test("no third party, no innerHTML, no tick box, no agree button, no my / your, and the lawyer line is there", () => {
    for (const [n, t] of [["html", HTML], ["js", JS]] as const) { expect(t, n).not.toMatch(/https?:\/\//i); expect(t, n).not.toMatch(/cloudflare|google|analytics|cdn\./i); }
    expect(JS).not.toMatch(/\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML|document\.write|\beval\(|new Function\(/); expect(JS).not.toMatch(/checkbox|type: "radio"/);
    expect(JS).not.toMatch(/"[^"]*\b(I agree|Agree|I accept|Accept)\b[^"]*"/); expect(JS).not.toMatch(/localStorage|sessionStorage|document\.cookie/);
    const shown = [...JS.matchAll(/(["`])((?:\\.|(?!\1)[^\\\n])*)\1/g)].map((m) => m[2]!).join("\n");
    expect(shown).not.toMatch(/\b(my|mine|your|yours)\b/i); expect(shown).not.toMatch(/\b(legally (valid|binding)|is legal|guarantee)/i);
    expect(JS).toContain("Please verify with a local lawyer");
    expect(JS).toContain('role: bad ? "alert" : "status"'); // status messages are announced
  });
  test("every address the page calls is a real route, and a mistyped one is not", () => {
    const table = routeTable(); const bad: string[] = []; let n = 0;
    for (const m of JS.matchAll(/api\(\s*"(GET|POST|PUT|PATCH|DELETE)"\s*,\s*([`"])([^`"]*?)\2/g)) { n++; const path = m[3]!.replace(/\$\{[^}]*\}/g, "x1").replace(/\?.*$/, ""); if (!table.some((r) => r.method === m[1] && r.re.test(path))) bad.push(m[1] + " " + path); }
    expect(n).toBeGreaterThanOrEqual(20); expect(bad).toEqual([]);
    expect(table.some((r) => r.method === "POST" && r.re.test("/api/lists/x1/meetings/x1/notise"))).toBe(false);
  });
  test("phone first: the form controls are the shared ones (44 px by the shared style), every text field has a label, and there is a skip link", () => {
    const css = readFileSync("public/assets/app.css", "utf8"); expect(css).toMatch(/input,select\{min-height:44px\}/); expect(css).toMatch(/\.btn\{min-height:44px/);
    expect(HTML).toContain('<a class="skip" href="#app">'); expect(HTML).toContain('name="viewport"');
    for (const id of [...JS.matchAll(/\b(?:text|num)\(\s*(?:"|`)([a-z0-9-]+)/g)].map((m) => m[1]!)) expect(JS, id).toMatch(new RegExp("field\\(\\s*[`\"]" + id));
  });
});
