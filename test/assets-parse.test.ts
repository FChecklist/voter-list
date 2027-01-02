// Every script of the pages must parse: typecheck does not read public/assets, and a broken file makes a whole step vanish.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "public", "assets");
const scripts = (readdirSync(root, { recursive: true }) as string[]).filter((f) => f.endsWith(".js"));

test("there are page scripts to check", () => expect(scripts.length).toBeGreaterThan(10));
for (const f of scripts) test(`${f} parses`, () => { expect(() => new Function(readFileSync(join(root, f), "utf8"))).not.toThrow(); });
