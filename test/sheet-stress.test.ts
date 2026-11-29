// 0.10.0 (the ReDoS fix): the sheet reader, every cleaner and every scan that reads uploaded text must run in time proportional to the input, for ANY content, at the FULL allowed sizes
// (an 8 MB zip that unpacks to 20 MB, a 3 MB CSV or paste, a 12 MB request). Each worst case runs in its own process (test/stress/worker.ts) with a kill timer, so the OLD quadratic code fails
// this test (by being killed) instead of hanging the whole suite for hours. The cases run four at a time; the times are printed (run `bun test test/sheet-stress.test.ts` to see them) and are in the CHANGELOG.
import { beforeAll, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

const LIMIT_MS = 2000;     // about 2 seconds on the build machine; the real times are printed and are below it
const LIMIT_WORST_MS = 3000;   // the one file that uses every limit at once (400,000 cells, 400,000 strings, 65,000 styles: about 2.0 s here with four cases running at the same time) gets a little more
const KILL_MS = 12_000;    // the old code takes minutes to hours: killed here, and the test fails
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
  await Promise.all(Array.from({ length: 4 }, async () => { for (let n = queue.shift(); n !== undefined; n = queue.shift()) results.set(n, await run(n)); }));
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
    test(`${name}: under ${(name.startsWith("worst accepted: ALL parts") ? LIMIT_WORST_MS : LIMIT_MS) / 1000} s`, () => {
      const r = results.get(name)!;
      console.log(`  ${String(r.ms).padStart(6)} ms  ${String(r.rssMB ?? "?").padStart(4)} MB rss  ${name}  -> ${r.outcome}`);
      if (name.startsWith("worst accepted") || name.startsWith("scan:") || name.includes("(the normal case)")) expect(r.outcome, name).toBe("ok");   // these must be ACCEPTED or run to the end (a refusal would hide the cost)
      expect(r.ms, `${name}: ${r.outcome}`).toBeLessThan(name.startsWith("worst accepted: ALL parts") ? LIMIT_WORST_MS : LIMIT_MS);
    });
  }
  test("the slowest case, for the record", () => {
    const worst = [...results].sort((a, b) => b[1].ms - a[1].ms)[0];
    console.log(`  slowest: ${worst?.[1].ms} ms  ${worst?.[0]}`);
    expect(results.size).toBe(names.length);
  });
});
