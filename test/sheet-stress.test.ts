// 0.10.0 (the ReDoS fix): the sheet reader, every cleaner and every scan that reads uploaded text must run in time proportional to the input, for ANY content, at the FULL allowed sizes
// (an 8 MB zip that unpacks to 20 MB, a 3 MB CSV or paste, a 12 MB request). Each worst case runs in its own process (test/stress/worker.ts) with a kill timer, so the OLD quadratic code fails
// this test (by being killed) instead of hanging the whole suite for hours. The cases run two at a time; the times are printed (run `bun test test/sheet-stress.test.ts` to see them) and are in the CHANGELOG.
import { beforeAll, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

// Two limits, chosen so that every case ran in at most a third of its limit on the build machine (checked: see the CHANGELOG), because a CI runner has 2 slower cores and a timing test must not fail by chance.
// The limits are NOT what proves linear time: the old code is quadratic and takes minutes to hours at these sizes, so it is killed at KILL_MS and fails either way. The limits only catch a reader that has become a few times slower.
const LIMIT_MS = 2000;         // the scans, the exports and the single huge cell cases: 25 to 700 ms here, one case at a time
const LIMIT_HEAVY_MS = 8000;   // a file of up to 20 MB unpacked, 400,000 cells, 6,000 full rows and so on: reading that much text takes 0.1 to 2.1 s here
const KILL_MS = 30_000;
const CONCURRENCY = 2;         // a GitHub runner has 2 cores; four processes at once made every case look twice as slow as it is
const heavy = (name: string) => name.startsWith("xlsx:") || name.startsWith("worst accepted") || name.startsWith("route:") || name.includes("6,000 rows");
const limitOf = (name: string) => heavy(name) ? LIMIT_HEAVY_MS : LIMIT_MS;
const worker = fileURLToPath(new URL("./stress/worker.ts", import.meta.url));

interface Res { ms: number; outcome: string; rssMB?: number }
const run = async (name: string): Promise<Res> => {
  const p = Bun.spawn([process.execPath, worker, name], { stdout: "pipe", stderr: "pipe" });
  let killed = false; const timer = setTimeout(() => { killed = true; p.kill(); }, KILL_MS);
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  await p.exited; clearTimeout(timer);
  if (killed) return { ms: Infinity, outcome: `killed after ${KILL_MS} ms` };
  if (p.exitCode !== 0) return { ms: Infinity, outcome: `failed: ${err.slice(0, 300)}` };
  return JSON.parse(out.trim().split("\n").pop()!) as Res;
};

const names = JSON.parse(new TextDecoder().decode(Bun.spawnSync([process.execPath, worker, "--list"]).stdout)) as string[];
const results = new Map<string, Res>();

beforeAll(async () => {
  const queue = [...names];
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => { for (let n = queue.shift(); n !== undefined; n = queue.shift()) results.set(n, await run(n)); }));
}, KILL_MS * names.length);

describe("worst-case input finishes in seconds, in time proportional to its size", () => {
  test("the set of worst cases covers xlsx, csv, paste, the route's own steps and the scans", () => {
    expect(names.filter((n) => n.startsWith("xlsx:")).length).toBeGreaterThanOrEqual(19);
    expect(names.filter((n) => n.endsWith("(csv)")).length).toBeGreaterThanOrEqual(16);
    expect(names.filter((n) => n.endsWith("(paste)")).length).toBeGreaterThanOrEqual(16);
    expect(names.filter((n) => n.startsWith("worst accepted")).length).toBeGreaterThanOrEqual(10);
    expect(names.filter((n) => n.startsWith("route:")).length).toBeGreaterThanOrEqual(4);
    expect(names.filter((n) => n.startsWith("scan:")).length).toBeGreaterThanOrEqual(8);
    expect(names.filter((n) => n.startsWith("text:") && !n.endsWith(")")).length).toBeGreaterThanOrEqual(2);
  });
  for (const name of names) {
    test(`${name}: under ${limitOf(name) / 1000} s`, () => {
      const r = results.get(name)!;
      console.log(`  ${String(r.ms).padStart(6)} ms  ${String(r.rssMB ?? "?").padStart(4)} MB rss  ${name}  -> ${r.outcome}`);
      if (name.startsWith("worst accepted") || name.startsWith("scan:") || name.includes("(the normal case)")) expect(r.outcome, name).toBe("ok");   // these must be ACCEPTED or run to the end (a refusal would hide the cost)
      expect(r.ms, `${name}: ${r.outcome}`).toBeLessThan(limitOf(name));
    });
  }
  test("the slowest case, for the record", () => {
    const worst = [...results].sort((a, b) => b[1].ms - a[1].ms)[0];
    console.log(`  slowest: ${worst?.[1].ms} ms  ${worst?.[0]}`);
    expect(results.size).toBe(names.length);
  });
});
