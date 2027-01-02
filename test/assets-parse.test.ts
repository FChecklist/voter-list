// TownHall (TH). A browser script that does not parse stops as a whole, and the page still looks almost right, so every file is parsed here.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = join(import.meta.dir, "..", "public", "assets");
const files = [...readdirSync(dir), ...readdirSync(join(dir, "lang")).map((f) => "lang/" + f)].filter((f) => f.endsWith(".js"));

describe("browser scripts parse", () => {
  for (const f of files) test(f, () => { expect(() => new Function(readFileSync(join(dir, f), "utf8"))).not.toThrow(); });
});
