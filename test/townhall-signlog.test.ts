// TOWNHALL (CHG-TOWNHALL-20261229-SIGNLOG, 29 Dec 2026): the Terms say lines about a list are erased with the list. Actions taken through e-mailed links must therefore be logged under their list.
import { describe, expect, test } from "bun:test";
import { answer, ask, decidedMeeting, ok, q, world } from "./meeting-signing-world";

const lines = (w: Awaited<ReturnType<typeof world>>, like: string) => q(w.h, "SELECT society_id, email, ip, status FROM activity_log WHERE action LIKE ?", like);

describe("the log of actions taken through e-mailed links", () => {
  test("an accepted signature and a decline are under the list, with the signer's email address", async () => {
    const w = await world(); const m = await decidedMeeting(w); ok(await ask(w, m.mid), 201);
    ok(await answer(w, m.mid, "sign", "ann@sample.example"), 200);
    ok(await answer(w, m.mid, "decline", "bob@sample.example"), 200);
    for (const [action, who] of [["sign", "ann@sample.example"], ["decline", "bob@sample.example"]]) {
      const got = lines(w, `POST /api/v/:slug/meetings/:mid/signing/${action}`);
      expect(got.map((x) => [x.society_id, x.email])).toEqual([[w.sid, who]]);
    }
  });

  test("every link address is under the list, refused ones too and without the typed address; sign-in lines are under none", async () => {
    const w = await world(); const m = await decidedMeeting(w);
    const slug = String(q(w.h, "SELECT verify_slug FROM societies WHERE id = ?", w.sid)[0].verify_slug);
    const paths = ["meetings/:mid/signing/view", "meetings/:mid/signing/sign", "meetings/:mid/signing/decline", "meetings/:mid/minutes-read/view", "meetings/:mid/minutes-signing/view", "meetings/:mid/minutes-signing/sign", "meetings/:mid/minutes-signing/decline", "elections/:eid/signing/view", "elections/:eid/signing/sign", "elections/:eid/signing/decline"];
    for (const p of paths) {
      await w.h.call("POST", `/api/v/${slug}/${p.replace(":mid", m.mid).replace(":eid", "none")}`, { token: "x".repeat(32), code: "000000", email: "typed@sample.example" });
      const got = lines(w, `POST /api/v/:slug/${p}`);
      expect([p, got.length, got[0]?.society_id, got[0]?.email, (got[0]?.status ?? 0) >= 300]).toEqual([p, 1, w.sid, "", true]);
    }
    await w.h.call("POST", `/api/v/${slug}/start`, { email: "typed@sample.example" });
    expect([...new Set(lines(w, "POST /api/v/:slug/start").map((x) => x.society_id))]).toEqual([""]);
  });

  test("an erased list takes no new line", async () => {
    const w = await world(); const m = await decidedMeeting(w);
    const slug = String(q(w.h, "SELECT verify_slug FROM societies WHERE id = ?", w.sid)[0].verify_slug);
    w.h.raw.query("UPDATE societies SET erased_at = 1 WHERE id = ?").run(w.sid);
    await w.h.call("POST", `/api/v/${slug}/meetings/${m.mid}/signing/view`, { token: "x".repeat(32) });
    expect(lines(w, "POST /api/v/:slug/meetings/:mid/signing/view").map((x) => x.society_id)).toEqual([""]);
  });
});
