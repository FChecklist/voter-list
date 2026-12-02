// Time zones of a list. A list has EITHER an IANA zone name (tz_name, for example "America/Chicago": the offset is worked out for the very day an event falls on, so daylight saving is right)
// OR, for lists made before 0.27.0, only the fixed number of minutes east of UTC it was saved with (tz_offset_min). Both are read; an old number is never turned into a name or lost.
export type Tz = number | string;

/** The zone of a list row. A name wins; without one the stored number is used as it always was. */
export const tzOf = (s: { tz_offset_min: number; tz_name?: string | null }): Tz => (s.tz_name ? s.tz_name : s.tz_offset_min);

export function isZoneName(name: unknown): name is string {
  if (typeof name !== "string" || !/^[A-Za-z][A-Za-z0-9_+\-]*(\/[A-Za-z0-9_+\-]+){0,2}$/.test(name) || name.length > 64) return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: name }); return true; } catch { return false; }
}

const fmts = new Map<string, Intl.DateTimeFormat>();
const fmtOf = (zone: string) => { let f = fmts.get(zone); if (!f) { f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }); fmts.set(zone, f); } return f; };

/** Minutes east of UTC that the zone is at the instant `ms`. */
export function offsetAt(tz: Tz, ms: number): number {
  if (typeof tz === "number") return tz;
  const p: Record<string, number> = {};
  for (const x of fmtOf(tz).formatToParts(new Date(Math.floor(ms / 1000) * 1000))) if (x.type !== "literal") p[x.type] = Number(x.value);
  const asUtc = Date.UTC(p.year!, p.month! - 1, p.day!, p.hour! % 24, p.minute!, p.second!);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60_000);
}

/** "2026-12-05T18:00" (wall time in the zone) -> UTC milliseconds. A wall time that does not exist (spring forward) is read as the time after the jump; one that happens twice (fall back) as its first. */
export function wallToMs(y: number, mo: number, d: number, h: number, mi: number, tz: Tz): number {
  const naive = Date.UTC(y, mo - 1, d, h, mi);
  if (typeof tz === "number") return naive - tz * 60_000;
  const o1 = offsetAt(tz, naive - 12 * 3_600_000), o2 = offsetAt(tz, naive + 12 * 3_600_000);
  if (o1 === o2) return naive - o1 * 60_000;
  const a = naive - o1 * 60_000, b = naive - o2 * 60_000;
  const okA = offsetAt(tz, a) === o1, okB = offsetAt(tz, b) === o2;
  if (okA && okB) return Math.min(a, b);
  if (okA) return a;
  if (okB) return b;
  return naive - o1 * 60_000; // in the gap: the clock jumped over it, so the time is read on the old clock, which is the same moment as the time after the jump
}

export const msToLocal = (ms: number, tz: Tz): string => new Date(ms + offsetAt(tz, ms) * 60_000).toISOString().slice(0, 16);

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** The short name of the zone at that instant ("CST", "CDT", "EST"); a fixed offset is written "UTC+05:30". */
export function zoneName(tz: Tz, ms: number): string {
  if (typeof tz === "number") { const a = Math.abs(tz); return `UTC${tz < 0 ? "-" : "+"}${String(Math.floor(a / 60)).padStart(2, "0")}:${String(a % 60).padStart(2, "0")}`; }
  try { return new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" }).formatToParts(new Date(ms)).find((x) => x.type === "timeZoneName")?.value ?? tz; } catch { return tz; }
}
/** A US-style date and 12-hour time with the zone: "Dec 5, 2026, 6:00 PM CST". */
export function usWhen(ms: number, tz: Tz): string {
  const l = msToLocal(ms, tz), y = +l.slice(0, 4), mo = +l.slice(5, 7), d = +l.slice(8, 10), h = +l.slice(11, 13), mi = l.slice(14, 16);
  return `${MON[mo - 1]} ${d}, ${y}, ${h % 12 || 12}:${mi} ${h < 12 ? "AM" : "PM"} ${zoneName(tz, ms)}`;
}
/** How a time reads in messages: a list with a named (US) zone gets the US style; an older list with a fixed number keeps the form it always had, "2026-12-05 18:00 (UTC+05:30)". */
export function whenWords(ms: number, tz: Tz): string { return typeof tz === "string" ? usWhen(ms, tz) : `${msToLocal(ms, tz).replace("T", " ")} (${zoneName(tz, ms)})`; }
/** A US-style date only: "Dec 5, 2026". */
export function usDay(ms: number, tz: Tz): string { const l = msToLocal(ms, tz); return `${MON[+l.slice(5, 7) - 1]} ${+l.slice(8, 10)}, ${l.slice(0, 4)}`; }
/** The label of a zone for a schedule: the IANA name ("America/Chicago") or, for an older list, "UTC+05:30". */
export const tzLabel = (tz: Tz): string => (typeof tz === "string" ? tz : zoneName(tz, 0));
/** A moment for a sentence: a named (US) zone reads "Dec 5, 2026, 6:00 PM CST"; an older list keeps "2026-12-05 18:00" and the sentence names the zone itself. */
export const stamp = (ms: number, tz: Tz): string => (typeof tz === "string" ? usWhen(ms, tz) : msToLocal(ms, tz).replace("T", " "));
/** A local date or date and time ("2026-12-05", "2026-12-05T18:00") for a sentence: US style for a named zone, as it was for an older list. */
export function localText(local: string, tz: Tz): string {
  if (typeof tz === "number") return local.replace("T", " ");
  const y = +local.slice(0, 4), mo = +local.slice(5, 7), d = +local.slice(8, 10);
  if (local.length < 16) return `${MON[mo - 1]} ${d}, ${y}`;
  const h = +local.slice(11, 13);
  return `${MON[mo - 1]} ${d}, ${y}, ${h % 12 || 12}:${local.slice(14, 16)} ${h < 12 ? "AM" : "PM"}`;
}
/** The zone name that goes with `localText`: "UTC+05:30" for an older list, "CST" or "CDT" for the day named. */
export function localZone(local: string, tz: Tz): string {
  if (typeof tz === "number") return zoneName(tz, 0);
  return zoneName(tz, wallToMs(+local.slice(0, 4), +local.slice(5, 7), +local.slice(8, 10), local.length < 16 ? 12 : +local.slice(11, 13), local.length < 16 ? 0 : +local.slice(14, 16), tz));
}
