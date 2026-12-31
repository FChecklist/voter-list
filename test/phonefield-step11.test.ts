// New-work plan step 11: one mobile-number field (country code list, then the number). A tiny stand-in page, no browser library.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const code = readFileSync(join(import.meta.dir, "../public/assets/phonefield.js"), "utf8");
const node = (tag: string) => {
  const n: any = { tagName: tag.toUpperCase(), id: "", value: "", style: {}, attrs: {} as Record<string, string>, kids: [] as any[], on: {} as Record<string, () => void>, previousElementSibling: null, parentNode: null };
  n.setAttribute = (k: string, v: string) => { n.attrs[k] = v; };
  n.hasAttribute = (k: string) => k in n.attrs;
  n.appendChild = (c: any) => { n.kids.push(c); };
  n.insertBefore = (c: any) => { n.kids.unshift(c); };
  n.addEventListener = (k: string, f: () => void) => { n.on[k] = f; };
  return n;
};
function page(saved: string, loc = "") {
  const input = node("input");
  input.id = "mb"; input.value = saved;
  input.parentNode = { insertBefore: (sel: any) => { input.previousElementSibling = sel; } };
  const win: any = { document: { readyState: "complete", getElementById: (id: string) => (id === "mb" ? input : null), createElement: node, querySelectorAll: () => [] } };
  if (loc) win.fetch = async () => ({ ok: true, text: async () => "loc=" + loc + "\n" });
  new Function("window", code)(win);
  const list = input.previousElementSibling;
  return { input, list, pick: (iso: string) => { list.value = iso; list.on.change(); }, type: (v: string) => { input.value = v; input.on.input(); }, value: () => win.PhoneField.value(input) as string };
}

test("India when the country is unknown, and the code is put in front of a typed number", () => {
  const p = page("");
  expect(p.list.value).toBe("IN");
  p.type("98765 43210");
  expect(p.value()).toBe("+91 98765 43210");
});

test("a saved number without a code keeps none when corrected from another country", () => {
  const p = page("4155550134", "IN"); // a United States list, edited from India
  expect(p.list.value).toBe("");
  expect(p.value()).toBe("4155550134");
  p.type("4155550135");
  expect(p.value()).toBe("4155550135");
  p.pick("US");
  expect(p.value()).toBe("+1 4155550135");
});

test("a saved number with a code is sent as saved unless changed", () => {
  const uk = page("+447700900123");
  expect(uk.list.value).toBe("GB");
  expect(uk.input.value).toBe("7700900123");
  expect(uk.value()).toBe("+447700900123");
  uk.type("7700900124");
  expect(uk.value()).toBe("+44 7700900124");
});

test("a code typed without + is not doubled (United Arab Emirates, Singapore)", () => {
  for (const [iso, typed] of [["AE", "971501234567"], ["SG", "6591234567"]]) {
    const p = page("");
    p.pick(iso!);
    p.type(typed!);
    expect(p.value()).toBe("+" + typed);
  }
});
