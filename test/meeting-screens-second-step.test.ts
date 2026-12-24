// Meetings, MT-13 (0.22.0), the audit fixes: a second step before email goes out or the meeting closes, any approved voter can be chosen on a long list,
// per-list and per-meeting state starts again on a switch, a saved change is never reported as "nothing changed", focus and the status region stay, typed text survives a redraw.
// Each test fails on the page as it was before these fixes.
import { describe, expect, test } from "bun:test";
import { runMeeting } from "./meeting-page-run";
import { SIGNERS, START, decidedMeeting, ok, q, world, type W } from "./meeting-signing-world";

const posts = (p: Awaited<ReturnType<typeof runMeeting>>, tail: string) => p.calls.filter((c) => c.method === "POST" && c.url.endsWith(tail));
const live = (p: Awaited<ReturnType<typeof runMeeting>>) => p.body.children.find((c: any) => c.attrs?.id === "live") as any;
const open = async (p: Awaited<ReturnType<typeof runMeeting>>, key: string) => { if (p.by("h-" + key) && p.all().some((e) => e.attrs.id === "step-" + key && /now/.test(e.attrs.class ?? ""))) return; const b = p.all().find((e) => e.tagName === "button" && /^(Open|Change): Step/.test(e.attrs["aria-label"] ?? "") && e.attrs["aria-label"]!.includes(`Step ${["setup", "agenda", "rules", "notice", "attend", "motions", "result", "minutes", "sign", "close"].indexOf(key) + 1}.`)); if (b) await p.fire(b, "click"); };
const draft = async (w: W) => {
  ok(await w.h.call("PUT", `${w.base}/rules/annual`, { noticeDays: 21, quorumPercent: 50, clause: "Bylaw 12", adjournClause: "Meet again after seven days." }, w.jar), 200);
  const m = ok(await w.h.call("POST", w.base, { title: "AGM", type: "annual", startsAt: "2026-12-05T18:00", place: "Club house", mode: "in_person", visibility: "private" }, w.jar), 201).meeting.id as string;
  ok(await w.h.call("POST", `${w.base}/${m}/agenda`, { title: "Budget", kind: "decision", minutes: 5 }, w.jar), 201);
  w.h.clock.now = START - 30 * 86_400_000; w.jar.vl = (await w.h.staff("organizer@sample.example")).vl;
  return m;
};
const hash = (w: W, m: string) => `#/${w.sid}/${m}`;
const more = (w: W, n: number) => { // n more approved voters, copied from a real one, so the list is longer than one page of the server
  const cols = (w.h.raw.query("PRAGMA table_info(voters)").all() as { name: string }[]).map((c) => c.name);
  const src = w.h.raw.query("SELECT * FROM voters WHERE id = ?").get(w.v.asha!) as Record<string, unknown>;
  for (let i = 0; i < n; i++) {
    const row = { ...src, id: "vtr_x" + String(i).padStart(4, "0"), unit: "Z-" + (1000 + i), unit_key: "z-" + (1000 + i), name: "Late Voter " + i, email: `late${i}@sample.example`, mobile: String(8000000000 + i) };
    w.h.raw.query(`INSERT INTO voters (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(...(cols.map((c) => (row as any)[c] ?? null) as never[]));
  }
};

describe("MT-13 second step: nothing is emailed or closed on one click", () => {
  test("Send the notice: the first click only asks; the question names the meeting and says it cannot be taken back here; Go back sends nothing; Yes sends", async () => {
    const w = await world(); const m = await draft(w);
    const p = await runMeeting(w.h, w.jar, { hash: hash(w, m) }); await open(p, "notice");
    await p.press("ntc-go");
    expect(posts(p, "/notice").length).toBe(0); expect(q(w.h, "SELECT status FROM mtg_meetings")[0].status).toBe("draft");
    const t = p.must("ntc-ask").textContent; expect(t).toContain('"AGM" (meeting number 1)'); expect(t).toContain("everyone on the list"); expect(t).toContain("cannot be taken back on this page");
    expect(p.by("ntc-back")).not.toBeNull();
    await p.press("ntc-back"); expect(p.by("ntc-ask")).toBeNull(); expect(p.by("ntc-go")).not.toBeNull(); expect(posts(p, "/notice").length).toBe(0);
    await p.press("ntc-go"); await p.press("ntc-yes");
    expect(posts(p, "/notice").length).toBe(1); expect(q(w.h, "SELECT status FROM mtg_meetings")[0].status).toBe("noticed");
  });

  test("Ask the signers: the first click only asks and says how many email addresses were typed; Go back keeps what was typed; Yes sends", async () => {
    const w = await world(); const { mid } = await decidedMeeting(w);
    const p = await runMeeting(w.h, w.jar, { hash: hash(w, mid) }); await open(p, "sign");
    p.set("s-emails", SIGNERS.join("\n")); p.set("s-th", "2"); p.set("s-dl", "2026-12-12T18:00");
    await p.press("s-go");
    expect(posts(p, "/signing").length).toBe(0); expect(q(w.h, "SELECT COUNT(*) AS n FROM mtg_sign_requests")[0].n).toBe(0);
    const t = p.must("s-ask").textContent; expect(t).toContain('"Annual meeting" (meeting number 1)'); expect(t).toContain("each of the 3 email addresses"); expect(t).toContain("cannot be taken back on this page");
    for (const s of SIGNERS) expect(p.text()).not.toContain(s);
    await p.press("s-back"); expect(p.must("s-emails").value).toBe(SIGNERS.join("\n")); expect(p.must("s-th").value).toBe("2");
    await p.press("s-go"); await p.press("s-yes");
    expect(posts(p, "/signing").length).toBe(1); expect(q(w.h, "SELECT COUNT(*) AS n FROM mtg_sign_requests")[0].n).toBeGreaterThan(0);
  });

  test("Close: the question names the meeting and says what stops; a switch to another meeting starts it again", async () => {
    const w = await world(); const { mid } = await decidedMeeting(w);
    const p = await runMeeting(w.h, w.jar, { hash: hash(w, mid) }); await open(p, "close");
    await p.press("close-ask"); const t = p.must("close-ask").textContent;
    expect(t).toContain('"Annual meeting" (meeting number 1)'); expect(t).toContain("no motion can be moved"); expect(t).toContain("cannot be reopened on this page");
    expect(p.calls.filter((c) => c.url.endsWith("/close")).length).toBe(0);
    // leave this meeting and come back: the question is not still waiting
    await p.press("close-ask"); await open(p, "setup");
    const choose = p.all().find((e) => e.tagName === "button" && e.textContent === "Choose another meeting")!; await p.fire(choose, "click");
    const again = p.all().find((e) => e.tagName === "button" && /Annual meeting/.test(e.textContent))!; await p.fire(again, "click");
    await open(p, "close"); expect(p.by("close-yes")).toBeNull(); expect(p.by("close-ask")).not.toBeNull();
  });
});

describe("MT-13: any approved voter can be chosen as mover or seconder", () => {
  test("on a list longer than one page: search finds a late voter, paging reaches the rest, and the motion is moved by that voter", async () => {
    const w = await world(); const { mid, items } = await decidedMeeting(w); more(w, 250);
    const total = (q(w.h, "SELECT COUNT(*) AS n FROM voters WHERE status = 'approved'")[0].n as number); expect(total).toBeGreaterThan(200);
    const p = await runMeeting(w.h, w.jar, { hash: hash(w, mid) }); await open(p, "motions"); await p.settle();
    const opts = (id: string) => p.must(id).children.map((c: any) => c.value) as string[];
    expect(opts("x-mover").length).toBeLessThanOrEqual(200); expect(opts("x-mover")).not.toContain("vtr_x0249"); // the first page cannot hold everybody
    expect(p.must("x-count").textContent).toContain(`of ${total}`);
    await p.press("x-next"); expect(opts("x-mover")).toContain("vtr_x0249");
    await p.press("x-prev"); expect(opts("x-mover")).toContain(w.v.asha!);
    p.set("x-find", "Z-124"); await p.press("x-find-go"); expect(opts("x-mover")).toContain("vtr_x0249"); expect(opts("x-mover").length).toBe(10); expect(p.calls.at(-1)!.url).toContain("q=Z-124");
    p.set("x-item", items[2]!); p.set("x-text", "That the committee is elected."); p.set("x-maj", "simple"); p.set("x-mover", "vtr_x0249"); p.set("x-sec", "vtr_x0248"); await p.press("x-go");
    expect(q(w.h, "SELECT mover_voter_id FROM mtg_motions ORDER BY number DESC")[0]?.mover_voter_id ?? "").toBe("vtr_x0249");
  });

  test("a failed read can be tried again", async () => {
    const w = await world(); const { mid } = await decidedMeeting(w); let fail = true;
    const p = await runMeeting(w.h, w.jar, { hash: hash(w, mid), wrap: (_m, u, r) => (fail && u.includes("/records?") ? { status: 500, json: { error: "Down just now." } } : r) });
    await open(p, "motions"); await p.settle();
    expect(p.by("x-retry")).not.toBeNull(); expect(p.text()).toContain("Nothing was changed"); expect(p.by("x-text")).toBeNull();
    fail = false; await p.press("x-retry"); await p.settle(); expect(p.by("x-text")).not.toBeNull(); expect(p.must("x-mover").children.length).toBe(4);
  });

  test("text typed in another open form is still there after the people are searched", async () => {
    const w = await world(); const { mid } = await decidedMeeting(w);
    const p = await runMeeting(w.h, w.jar, { hash: hash(w, mid) }); await open(p, "motions"); await p.settle();
    p.set("x-text", "A motion half typed"); p.set("x-find", "A-1"); await p.press("x-find-go");
    expect(p.must("x-text").value).toBe("A motion half typed"); expect(p.must("x-find").value).toBe("A-1");
  });
});

describe("MT-13: a saved change, focus, and the status region", () => {
  test("write succeeds and the reload fails: it says it was saved, never 'nothing changed', and draws no form that could send it twice", async () => {
    const w = await world(); const m = await draft(w); let fail = false;
    const p = await runMeeting(w.h, w.jar, { hash: hash(w, m), wrap: (_m, u, r) => (fail && u.endsWith(`/meetings/${m}`) ? { status: 500, json: { error: "Down just now." } } : r) });
    await open(p, "notice"); await p.press("ntc-go"); fail = true; await p.press("ntc-yes");
    expect(q(w.h, "SELECT status FROM mtg_meetings")[0].status).toBe("noticed");
    expect(p.must("saved").textContent).toContain("It was saved"); expect(p.text()).not.toContain("Nothing was changed"); expect(p.by("ntc-go")).toBeNull(); expect(p.by("ntc-yes")).toBeNull();
    expect(live(p).textContent).toContain("Saved"); fail = false; await p.press("reload-go");
    expect(p.step("notice")).toContain("Done"); expect(posts(p, "/notice").length).toBe(1);
  });

  test("focus goes to the current step after an action, and the one status region is the same element before and after", async () => {
    const w = await world(); const m = await draft(w);
    const p = await runMeeting(w.h, w.jar, { hash: hash(w, m) }); await open(p, "notice"); const region = live(p); expect(region).toBeTruthy();
    await p.press("ntc-go"); p.focusLog.length = 0; await p.press("ntc-yes");
    expect(live(p)).toBe(region); expect(region.textContent).toBe("The notice was issued. Now send it by email."); expect(region.attrs.role).toBe("status");
    expect(p.focusLog.at(-1)).toMatch(/^h-/);
  });

  test("a cancelled meeting is not shown as Done at the Notice step, before or after a notice", async () => {
    const w = await world(); const m = await draft(w);
    ok(await w.h.call("POST", `${w.base}/${m}/cancel`, { reason: "The date clashed with a holiday." }, w.jar), 200);
    const a = await runMeeting(w.h, w.jar, { hash: hash(w, m) });
    expect(a.step("notice")).not.toContain("Done"); expect(a.step("notice")).toContain("Canceled"); expect(a.step("attend")).not.toContain("Done");
    const w2 = await world(); const m2 = await draft(w2);
    ok(await w2.h.call("POST", `${w2.base}/${m2}/notice`, {}, w2.jar), 201);
    ok(await w2.h.call("POST", `${w2.base}/${m2}/cancel`, { reason: "The date clashed with a holiday." }, w2.jar), 200);
    const b = await runMeeting(w2.h, w2.jar, { hash: hash(w2, m2) });
    expect(q(w2.h, "SELECT status FROM mtg_meetings")[0].status).toBe("cancelled"); expect(b.step("notice")).not.toContain("Done"); expect(b.step("notice")).toContain("Canceled");
  });
});
