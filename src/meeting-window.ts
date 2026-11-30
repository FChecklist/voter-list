// The notice window of Meetings (MT-4): the least and the most days between the notice and the meeting, counted the way the Organizer chose.
// Pure functions, no database. No number of days is written here: every number comes from the rules the Organizer typed. Nothing is defaulted.
//   - day type null (a rule made before MT-4): the old count, whole 24-hour days from the moment the notice is sent. There is no latest day then.
//   - "calendar": days on the calendar of the list's own time zone. Notice on the 1st, meeting on the 8th = 7 days.
//   - "clear": the same, but neither the day the notice is sent nor the day of the meeting counts. Notice on the 1st, meeting on the 8th = 6 clear days.
// Working days are not built (they need holiday data); see docs/MEETINGS.md.
import { msToLocal } from "./lists";

const DAY = 86_400_000;
export type DayType = "calendar" | "clear";
export const DAY_TYPES = ["calendar", "clear"] as const;
export interface NoticeWindow { minDays: number; maxDays: number | null; dayType: DayType | null }
export type WindowVerdict = { ok: true } | { ok: false; code: "short_notice" | "long_notice"; message: string; earliest: string; latest: string | null };

const utcText = (min: number) => { const a = Math.abs(min); return `UTC${min < 0 ? "-" : "+"}${String(Math.floor(a / 60)).padStart(2, "0")}:${String(a % 60).padStart(2, "0")}`; };
/** The calendar day number (days since 1970-01-01) of a moment in the list's own time zone. A moment just after local midnight is the next day. */
export const dayNumber = (ms: number, tzOffsetMin: number): number => Math.floor((ms + tzOffsetMin * 60_000) / DAY);
export const dayText = (n: number): string => new Date(n * DAY).toISOString().slice(0, 10);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** Whether a meeting at `startsAt` may be noticed at `now`. All dates in the answer are dates of the list's time zone. */
export function checkWindow(w: NoticeWindow, now: number, startsAt: number, tzOffsetMin: number): WindowVerdict {
  const tz = utcText(tzOffsetMin);
  if (w.dayType === null) { // as before MT-4: the meeting may not be earlier than now plus the days, and nothing is said about a latest day
    const earliest = now + w.minDays * DAY;
    if (earliest > startsAt) return { ok: false, code: "short_notice", earliest: msToLocal(earliest, tzOffsetMin), latest: null, message: `This notice is too short. The bye-laws need ${plural(w.minDays, "day")} of notice, so the meeting cannot be earlier than ${msToLocal(earliest, tzOffsetMin).replace("T", " ")} (${tz}). Please move the meeting later, or send the notice sooner.` };
    return { ok: true };
  }
  const today = dayNumber(now, tzOffsetMin), extra = w.dayType === "clear" ? 1 : 0;
  const first = today + w.minDays + extra, last = w.maxDays === null ? null : today + w.maxDays + extra;
  const meetingDay = dayNumber(startsAt, tzOffsetMin);
  const kind = w.dayType === "clear" ? "clear days (the day the notice is sent and the day of the meeting do not count)" : "calendar days";
  const range = `The meeting date must be from ${dayText(first)}${last === null ? "" : ` to ${dayText(last)}`} (${tz}).`;
  if (meetingDay < first || startsAt < now) return { ok: false, code: "short_notice", earliest: dayText(first), latest: last === null ? null : dayText(last), message: `This notice is too short. The bye-laws need at least ${plural(w.minDays, w.dayType === "clear" ? "clear day" : "calendar day")} of notice, counted in ${kind}. ${range} Please move the meeting later, or send the notice sooner.` };
  if (last !== null && meetingDay > last) return { ok: false, code: "long_notice", earliest: dayText(first), latest: dayText(last), message: `This notice is too early. The bye-laws allow at most ${plural(w.maxDays!, w.dayType === "clear" ? "clear day" : "calendar day")} of notice, counted in ${kind}. ${range} Please move the meeting earlier, or send the notice later.` };
  return { ok: true };
}
