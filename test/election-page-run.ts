// The small fake browser of the Meetings page tests, used here for the Elections page: the real handler, real migrations on SQLite and the harness's fixed clock.
// One jar holds the cookies of whoever is signed in: `vl` for the Organizer and co-organizers, `vlm` for the inspector of elections, a counting agent or an observer.
import { readFileSync } from "node:fs";
import type { Harness, Jar } from "./harness";
import { runMeeting } from "./meeting-page-run";

export const ELECTION_JS = readFileSync("public/assets/election.js", "utf8");
export const runElection = (h: Harness, jar: Jar, o: { hash?: string; src?: string; wrap?: (method: string, url: string, r: { status: number; json: any }) => { status: number; json: any }; httpCache?: boolean } = {}) => runMeeting(h, jar, { ...o, src: o.src ?? ELECTION_JS });
export type P = Awaited<ReturnType<typeof runElection>>;

export const NUM: Record<string, number> = { setup: 1, notice: 2, nominations: 3, final: 4, voting: 5, count: 6, challenge: 7, declare: 8, sign: 9, report: 10 };
/** Open a step the way a person does: its Open or Change button. A step that is "now" is already open. */
export const stepOpen = async (p: P, key: string) => {
  const b = p.all().find((e) => e.tagName === "button" && new RegExp(`^(Open|Change): Step ${NUM[key]}\\.`).test(e.attrs["aria-label"] ?? ""));
  if (b) await p.fire(b, "click"); else if (!p.by("h-" + key)) throw new Error("no way to open " + key);
};
export const st = (p: P, key: string) => p.by("st-" + key)?.textContent ?? "";
export const posts = (p: P) => p.calls.filter((c) => c.method !== "GET");
