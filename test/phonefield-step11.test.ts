// New-work plan step 11: one mobile-number field (country code list, then the number). A tiny stand-in page, no browser library.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const code = readFileSync(join(import.meta.dir, "../public/assets/phonefield.js"), "utf8");
const node = (tag: string) => {
  const n: any = { tag, id: "", value: "", style: {}, attrs: {} as Record<string, string>, kids: [] as any[], on: {} as Record<string, () => void>, previousElementSibling: null, parentNode: null };
  n.setAttribute = (k: string, v: string) => { n.attrs[k] = v; };
  n.hasAttribute = (k: string) => k in n.attrs;
  n.appendChild = (c: any) => { n.kids.push(c); };
  n.addEventListener = (k: string, f: () => void) => { n.on[k] = f; };
  return n;
};
function page(saved: string) {
  const input = node("input");
  input.id = "mb"; input.value = saved;
  input.parentNode = { insertBefore: (sel: any) => { input.previousElementSibling = sel; } };
  const win: any = { document: { readyState: "complete", getElementById: (id: string) => (id === "mb" ? input : null), createElement: node, querySelectorAll: () => [] } };
  new Function("window", code)(win);
  return { win, input, list: input.previousElementSibling, value: () => win.PhoneField.value(input) as string };
}

test("India when the country is unknown, and the code is put in front of a typed number", () => {
  const p = page("");
  expect(p.list.value).toBe("IN");
  p.input.value = "98765 43210";
  expect(p.value()).toBe("+91 98765 43210");
});

test("a number already saved is sent as saved unless the person changes it", () => {
  expect(page("9876543210").value()).toBe("9876543210");
  const uk = page("+447700900123");
  expect(uk.list.value).toBe("GB");
  expect(uk.input.value).toBe("7700900123");
  expect(uk.value()).toBe("+447700900123");
  uk.input.value = "7700900124";
  expect(uk.value()).toBe("+44 7700900124");
});
