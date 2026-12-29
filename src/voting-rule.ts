// TOWNHALL, owner's rules (29 Dec 2026): every vote is secret, there is no open-vote option, and only the software collates and publishes results.
// So the earlier ways of voting and counting (a named open vote, a typed show of hands, code-sign-in ballots, paper ballots and typed paper totals) are refused.
// Nothing is deleted: their code and records stay, and their tests still run on a developer machine (TEST_MODE with LEGACY_VOTING), which never sends real mail.
import { HttpError } from "./auth";
import type { Env } from "./db";

export const LEGACY_MESSAGE = "Voting is now secret and by the link emailed to each voter who is marked present. The software adds up and publishes the result after voting ends.";
/** The owner's rule (29 Dec 2026): only the Organizer and the team the Organizer authorizes mark attendance, for online meetings too. Self marking stays reachable only for its old tests. */
export const selfMarkAllowed = (env: Env): boolean => env.TEST_MODE === "1" && env.LEGACY_VOTING === "1";
export const TEAM_MARKS = "Attendance is marked by the Organizer or the team. Please ask them.";

export function refuseLegacyVoting(env: Env): void {
  if (env.TEST_MODE === "1" && env.LEGACY_VOTING === "1") return;
  throw new HttpError(409, LEGACY_MESSAGE, "secret_link_only");
}
