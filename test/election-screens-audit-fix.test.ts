// Elections page, audit fixes after EL-6 (0.23.0): the page reads around the browser cache, a held Enter does not press Yes, sign-out waits for a write,
// a 401 in the middle of a visit forgets the person, and a co-organizer sees nominees' email addresses masked. The fake browser keeps a real HTTP cache (public, max-age=30),
// so the stale answer of the old page is really reproduced. Each test fails on the page or server as it was before these fixes.
import { describe, expect, test } from "bun:test";
import { DEFAULT_POSTS, RO, asMember, at, base, draft, nominate, notice, staffUrl, toVoting, voterUrl, standardVotes, type World } from "./elections-world";
import { afterWindow, counted } from "./election-signing-world";
import { ELECTION_JS, posts, runElection, stepOpen } from "./election-page-run";
import { runMeeting, PAGE_JS } from "./meeting-page-run";
import { SIGNERS, decidedMeeting, world as meetingWorld } from "./meeting-signing-world";

const q = (w: { h: World["h"] }, sql: string, ...a: unknown[]) => w.h.raw.query(sql).all(...(a as never[])) as any[];
const status = (w: World) => q(w, "SELECT status FROM el_elections WHERE id = ?", w.eid)[0].status as string;
const officialPage = async (w: World, email: string, extra: Record<string, unknown> = {}) => runElection(w.h, await asMember(w, email), { hash: `#/v/${w.slug}/${w.eid}`, ...extra });
const without = (src: string, part: string) => { if (!src.includes(part)) throw new Error("planted variant: text not found: " + part); return src.replace(part, ""); };
const GUARD = `yes.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && ev.repeat) ev.preventDefault(); }); // a held Enter that carried focus here must not press Yes\n    `;

describe("the page reads around the browser cache", () => {
  test("the public answers really are kept for 30 seconds by a browser (the premise), and the page's own reads never come from that cache", async () => {
    const w = await counted(); const p = await officialPage(w, RO);
    expect((await w.h.call("GET", voterUrl(w), undefined, w.jar)).headers.get("cache-control")).toBe("public, max-age=30");
    expect(p.cacheHits).toEqual([]);
  });

  test("Declare: after the write the page shows the declared result at once and offers no second Declare", async () => {
    const w = await counted(); afterWindow(w);
    const p = await officialPage(w, RO); await stepOpen(p, "declare"); await p.press("declare-go"); await p.press("declare-yes");
    expect(status(w)).toBe("declared");
    expect(p.text()).toContain("Result declared"); expect(p.by("declare-go")).toBeNull(); expect(p.by("declare-yes")).toBeNull();
    expect(p.cacheHits).toEqual([]); expect(p.calls.filter((c) => c.method === "GET").every((c) => c.cache === "no-store")).toBe(true);
  });

  test("Count: after the write the page shows the counted election, not the closed one", async () => {
    const w = await base({ voters: 8 }).then((b) => draft(b)); await toVoting(w); await standardVotes(w); w.h.clock.now = at("2026-11-20T18:05");
    expect((await w.h.call("GET", staffUrl(w), undefined, w.jar)).json.status).toBe("closed");
    const p = await officialPage(w, RO); await stepOpen(p, "count"); await p.press("count-go"); await p.press("count-yes");
    expect(status(w)).toBe("counted"); expect(p.by("count-yes")).toBeNull(); expect(p.by("count-go")).toBeNull(); expect(p.step("challenge")).toContain("In progress");
  });

  test("planted: the same page without the no-store request shows the old status", async () => {
    const w = await counted(); afterWindow(w);
    const p = await officialPage(w, RO, { src: ELECTION_JS.replace("{ fresh: true }", "{}") }); await stepOpen(p, "declare"); await p.press("declare-go"); await p.press("declare-yes");
    expect(status(w)).toBe("declared"); expect(p.cacheHits.length).toBeGreaterThan(0);
    expect(p.text()).not.toContain("Result declared");
  });

  test("the Meetings page reads only staff addresses and does not change how it reads", async () => {
    const w = await meetingWorld(); await decidedMeeting(w);
    const p = await runMeeting(w.h, w.jar, { hash: `#/${w.sid}` });
    expect(p.calls.length).toBeGreaterThan(0);
    expect(p.calls.filter((c) => c.method === "GET").every((c) => /^\/api\/(lists|attendance)\//.test(c.url) && c.cache === undefined)).toBe(true);
    expect(p.calls.some((c) => c.url.startsWith("/api/v/"))).toBe(false);
  });
});

describe("a held Enter does not press Yes", () => {
  test("Elections: a repeated Enter on Yes does nothing; a fresh Enter presses it; planted without the guard it sends the write", async () => {
    for (const planted of [false, true]) {
      const w = await counted(); afterWindow(w);
      const p = await officialPage(w, RO, planted ? { src: without(ELECTION_JS, GUARD) } : {});
      await stepOpen(p, "declare"); await p.press("declare-go");
      const yes = p.must("declare-yes");
      await p.key(yes, "Enter", true);
      if (planted) { expect(posts(p).length).toBe(1); continue; }
      expect(posts(p)).toEqual([]); expect(status(w)).toBe("counted");
      await p.key(yes, "Enter", false);
      expect(posts(p).length).toBe(1); expect(status(w)).toBe("declared");
    }
  });

  test("Meetings: the same, on Ask the signers", async () => {
    for (const planted of [false, true]) {
      const w = await meetingWorld(); const { mid } = await decidedMeeting(w);
      const p = await runMeeting(w.h, w.jar, { hash: `#/${w.sid}/${mid}`, src: planted ? without(PAGE_JS, GUARD) : PAGE_JS });
      const open = p.all().find((e) => e.tagName === "button" && /^(Open|Change): Step \d+\. Sign/i.test(e.attrs["aria-label"] ?? "")); if (open) await p.fire(open, "click");
      p.set("s-emails", SIGNERS.join("\n")); p.set("s-th", "2"); p.set("s-dl", "2026-12-12T18:00"); await p.press("s-go");
      const yes = p.must("s-yes"); await p.key(yes, "Enter", true);
      const sent = () => p.calls.filter((c) => c.method === "POST" && c.url.endsWith("/signing")).length;
      if (planted) { expect(sent()).toBe(1); continue; }
      expect(sent()).toBe(0); await p.key(yes, "Enter", false); expect(sent()).toBe(1);
    }
  });
});

describe("sign out during a write", () => {
  test("Sign out waits: the write finishes, the election is drawn, the person is still signed in; planted without the wait the sign-in screen replaces it", async () => {
    for (const planted of [false, true]) {
      const w = await base({ voters: 8 }).then((b) => draft(b));
      let page: Awaited<ReturnType<typeof runElection>> | null = null; let pressed = false;
      const src = planted ? ELECTION_JS.replace('if (S.busy) { announce("Please wait until the change is saved, then sign out.", true); return; } S.busy = true; try {', "try {") : ELECTION_JS;
      expect(planted ? src !== ELECTION_JS : true).toBe(true);
      page = await runElection(w.h, w.jar, { hash: `#/${w.sid}/${w.eid}`, src, wrap: (m, u, r) => {
        if (m === "POST" && /\/notice$/.test(u) && !pressed) { pressed = true; const b = page!.by("who")!.children.find((e: any) => e.tagName === "button" && e.textContent === "Sign out") as any; void page!.fire(b!, "click"); }
        return r;
      } });
      await stepOpen(page, "notice"); await page.press("notice-go"); await page.press("notice-yes"); await page.settle();
      expect(status(w)).toBe("notice");
      if (planted) { expect(page.by("em")).not.toBeNull(); continue; }
      expect(page.by("em")).toBeNull(); expect(page.text()).toContain("Committee election 2027"); expect(page.by("who")!.children.some((e: any) => e.tagName === "button" && e.textContent === "Sign out")).toBe(true);
      expect(page.calls.some((c) => /logout/.test(c.url))).toBe(false);
    }
  });
});

describe("a 401 in the middle of a visit forgets the person", () => {
  test("the email address typed, the code stage and the election are gone; the sign-in asks again from an empty box; planted keeps the email", async () => {
    for (const planted of [false, true]) {
      const w = await counted(); await asMember(w, RO);
      let lost = 0;
      const src = planted ? ELECTION_JS.replace(' S.email = "";', "") : ELECTION_JS;
      expect(planted ? src !== ELECTION_JS : true).toBe(true);
      const p = await runElection(w.h, {}, { hash: `#/v/${w.slug}/${w.eid}`, src, wrap: (m, u, r) => (m === "GET" && /\/me$/.test(u) && lost++ < 2 ? { status: 401, json: { code: "signed_out", error: "Please sign in." } } : r) });
      p.set("em", RO); await p.press("em-go"); p.set("cd", w.h.code(RO)); await p.press("cd-go");
      expect(lost).toBe(2); // the session was lost again right after signing in
      expect(p.by("em")).not.toBeNull(); expect(p.by("cd")).toBeNull();
      if (planted) { expect(p.must("em").value).toBe(RO); continue; }
      expect(p.must("em").value).toBe("");
      expect(p.text()).not.toContain("Committee election"); expect(p.text()).not.toContain("ro@");
    }
  });
});

describe("a co-organizer sees nominees' email addresses masked", () => {
  async function story() {
    const w = await base({ voters: 8 }).then((b) => draft(b)); expect((await notice(w)).status).toBe(200);
    w.h.clock.now = at("2026-11-12T11:00");
    for (let p = 0; p < DEFAULT_POSTS.length; p++) for (const who of DEFAULT_POSTS[p]!.run) expect((await nominate(w, who, p)).status).toBe(201);
    const emails = q(w, "SELECT DISTINCT email FROM el_nominations").map((r) => r.email as string); expect(emails.length).toBeGreaterThan(2);
    return { w, emails };
  }
  test("GET election: the Organizer reads full email addresses, a co-organizer reads them masked, exactly as the nominations list does", async () => {
    const { w, emails } = await story();
    const org = await w.h.call("GET", staffUrl(w), undefined, w.jar), co = await w.h.call("GET", staffUrl(w), undefined, w.coJar);
    expect([org.status, co.status]).toEqual([200, 200]);
    expect(org.json.nominations.map((n: any) => n.email).sort()).toEqual(q(w, "SELECT email FROM el_nominations").map((r) => r.email as string).sort());
    for (const e of emails) { expect(co.text).not.toContain(e); expect(org.text).toContain(e); }
    const list = (await w.h.call("GET", staffUrl(w, "/nominations"), undefined, w.coJar)).json.nominations as any[];
    const byId = (a: any[]) => Object.fromEntries(a.map((n) => [n.id, n.email]));
    expect(byId(co.json.nominations)).toEqual(byId(list));
    for (const n of co.json.nominations) expect(n.email).toMatch(/\*\*\*\*/);
  });
  test("no other staff answer carries a nominee's email address to a co-organizer", async () => {
    const { w, emails } = await story();
    const reads = [staffUrl(w), staffUrl(w, "/nominations"), staffUrl(w, "/signing"), `/api/lists/${w.sid}/elections`];
    for (const u of reads) { const r = await w.h.call("GET", u, undefined, w.coJar); expect([u, r.status]).toEqual([u, 200]); for (const e of emails) expect([u, r.text.includes(e)]).toEqual([u, false]); }
    const patch = await w.h.call("PATCH", staffUrl(w), { title: "Committee election 2027" }, w.coJar);
    for (const e of emails) expect(patch.text.includes(e)).toBe(false);
  });
});
