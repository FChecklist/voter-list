// 0.10.0: a column that decides what a person may DO (Authorized to vote, Weight, Allowed to attend, Allowed to vote, Dues paid on, Reason) must never be lost or turned into a right by an upload.
// Before 0.10.0 (measured by running these cases on the 0.9.0 code, see CHANGELOG): when two rows of one person disagreed the FIRST row won, in either order; a value that was not understood, an Excel error cell, a formula with no saved result,
// a shared string that was not there and a value cut by size were all read as BLANK (blank means Yes / no restriction) and the real upload went ahead with a report only; two columns for one right used the first; and an attendance list
// (/api/attendance/rosters) read "Allowed to attend" and then did not store it, so a person marked No could attend. Now each of these refuses the real upload (nothing is stored) and the check says so first.
import { describe, expect, test } from "bun:test";
import { zipStored } from "../src/vendor/zip";
import { makeHarness, newList, PERM, type Harness, type Jar } from "./harness";

const te = new TextEncoder();
const HEAD = "Unit / House / Member ID,Name,Capacity,Phone,Email,Authorized to vote,Weight,Allowed to attend,Allowed to vote,Dues paid on,Reason";
// one person's line: unit, name, email address, then any of the right columns
const line = (unit: string, who: string, o: { voter?: string; weight?: string; attend?: string; vote?: string; dues?: string; reason?: string } = {}) =>
  [unit, `Person ${who}`, "Owner", `90000${String(who.charCodeAt(0)).padStart(5, "0")}`, `${who.toLowerCase()}@sample.example`, o.voter ?? "", o.weight ?? "", o.attend ?? "", o.vote ?? "", o.dues ?? "", o.reason ?? ""].join(",");
const csv = (...lines: string[]) => [HEAD, ...lines].join("\n");

// a sheet in Excel form, one string per cell (a cell may be given as raw XML)
const colName = (i: number): string => (i >= 26 ? colName(Math.floor(i / 26) - 1) : "") + String.fromCharCode(65 + (i % 26));
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const xlsx = (rows: Array<Array<string | { xml: string }>>, sst?: string[]) => {
  const body = rows.map((r, ri) => `<row r="${ri + 1}">${r.map((c, ci) => typeof c === "object" ? c.xml.replace("REF", `${colName(ci)}${ri + 1}`) : c === "" ? "" : `<c r="${colName(ci)}${ri + 1}" t="inlineStr"><is><t>${esc(c)}</t></is></c>`).join("")}</row>`).join("");
  const files: Record<string, string> = {
    "xl/workbook.xml": '<workbook xmlns:r="x"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/worksheets/sheet1.xml": `<worksheet><sheetData>${body}</sheetData></worksheet>`,
  };
  if (sst) files["xl/sharedStrings.xml"] = `<sst>${sst.map((s) => `<si><t>${esc(s)}</t></si>`).join("")}</sst>`;
  return Buffer.from(zipStored(Object.entries(files).map(([name, s]) => ({ name, data: te.encode(s) })))).toString("base64");
};
const HEADS = HEAD.split(",");
const person = (n: string, over: Record<number, string | { xml: string }> = {}): Array<string | { xml: string }> => { const c = line("A-" + n, n).split(","); return c.map((v, i) => over[i] ?? v); };

interface W { h: Harness; jar: Jar; sid: string }
const world = async (): Promise<W> => { const h = await makeHarness(); const { jar, sid } = await newList(h, { ruleCode: 1 }); return { h, jar, sid }; };
const importCsv = (w: W, text: string, dryRun = false, jar: Jar = w.jar) => w.h.call("POST", `/api/lists/${w.sid}/records/import`, { format: "csv", text, dryRun }, jar);
const importXlsx = (w: W, base64: string, dryRun = false, jar: Jar = w.jar) => w.h.call("POST", `/api/lists/${w.sid}/records/import`, { format: "xlsx", base64, dryRun }, jar);
const count = (w: W) => (w.h.raw.query("SELECT COUNT(*) AS n FROM voters WHERE society_id = ?").get(w.sid) as { n: number }).n;
const stored = (w: W) => w.h.raw.query("SELECT unit, email, is_voter, weight_milli, can_attend, can_vote, dues_paid_on, no_vote_reason FROM voters WHERE society_id = ? ORDER BY unit, email").all(w.sid) as Array<Record<string, unknown>>;

describe("a sheet that is fine still goes in exactly as before (Organizer's upload)", () => {
  test("every right column is stored: No to attend, No to vote with a reason, a weight, a dues date, an Authorized mark", async () => {
    const w = await world();
    const r = await importCsv(w, csv(line("A-1", "A", { voter: "Yes", weight: "2", attend: "No", dues: "15/11/2026" }), line("A-2", "B", { vote: "No", reason: "Tenant" }), line("A-3", "C"), line("A-4", "D", { attend: "Yes", vote: "Yes", weight: '"1,000"' })));
    expect(r.status).toBe(200); expect(r.json.dryRun).toBe(false); expect(r.json.added).toBe(4); expect(r.json.rights?.wouldRefuse ?? null).toBeNull();
    // a lone person in a flat is authorized by default (is_voter 1) unless the sheet says No; "Allowed to vote: No" is its own switch (can_vote 0), as before
    expect(stored(w)).toEqual([
      { unit: "A-1", email: "a@sample.example", is_voter: 1, weight_milli: 2000, can_attend: 0, can_vote: 1, dues_paid_on: "2026-11-15", no_vote_reason: null },
      { unit: "A-2", email: "b@sample.example", is_voter: 1, weight_milli: null, can_attend: 1, can_vote: 0, dues_paid_on: null, no_vote_reason: "tenant" },
      { unit: "A-3", email: "c@sample.example", is_voter: 1, weight_milli: null, can_attend: 1, can_vote: 1, dues_paid_on: null, no_vote_reason: null },
      { unit: "A-4", email: "d@sample.example", is_voter: 1, weight_milli: 1_000_000, can_attend: 1, can_vote: 1, dues_paid_on: null, no_vote_reason: null },
    ]);
  });

  test("the same person twice with the SAME answers is one person and one 'duplicate', as before; so is a person already on the list, whatever the sheet says about them", async () => {
    const w = await world();
    const a = await importCsv(w, csv(line("A-1", "A", { attend: "No", weight: "2" }), line("A-1", "A", { attend: "No", weight: "2" })));
    expect(a.status).toBe(200); expect(a.json.added).toBe(1); expect(a.json.skipped.duplicate).toBe(1);
    const b = await importCsv(w, csv(line("A-1", "A", { attend: "Yes", weight: "5" }), line("B-1", "B")));   // A is already on the list: the sheet's row for A is not used, so what it says changes nothing
    expect(b.status).toBe(200); expect(b.json.added).toBe(1); expect(b.json.skipped.duplicate).toBe(1);
    expect(stored(w).find((x) => x.unit === "A-1")).toMatchObject({ can_attend: 0, weight_milli: 2000 });
  });

  test("rows that are left out anyway (no unit, no email address, a unit that is really a phone number) cannot stop an upload, even if their right columns hold junk", async () => {
    const w = await world();
    const junk = ["", "Total: 2 people", "", "", "", "maybe", "heavy", "Nope", "Nope", "soon", "call 9000000299"].join(",");
    const noMail = ["A-9", "No Mail", "Owner", "9000000299", "", "maybe", "heavy", "Nope", "Nope", "soon", ""].join(",");
    const r = await importCsv(w, csv(line("A-1", "A"), junk, noMail));
    expect(r.status).toBe(200); expect(r.json.added).toBe(1); expect(r.json.rights?.wouldRefuse ?? null).toBeNull();
  });

  test("a Host's upload does not read 'Authorized to vote' (it is not stored), so a bad value there does not stop it; a bad value in a column that IS stored does", async () => {
    const w = await world(); const host = await w.h.staff(PERM);
    const ok = await importCsv(w, csv(line("A-1", "A", { voter: "maybe" })), false, host);
    expect(ok.status).toBe(200); expect(ok.json.added).toBe(1);
    const bad = await importCsv(w, csv(line("B-1", "B", { attend: "maybe" })), false, host);
    expect(bad.status).toBe(400); expect(bad.json.code).toBe("bad_rights");
  });
});

describe("two rows of one person that disagree refuse the upload, in either order (before 0.10.0 the first row won)", () => {
  const cols: Array<[string, Record<string, string>, Record<string, string>]> = [
    ["Allowed to attend: Yes then No", { attend: "Yes" }, { attend: "No" }], ["Allowed to attend: No then Yes", { attend: "No" }, { attend: "Yes" }], ["Allowed to attend: blank then No", {}, { attend: "No" }],
    ["Allowed to vote: Yes then No", { vote: "Yes" }, { vote: "No" }], ["Allowed to vote: No then blank", { vote: "No" }, {}],
    ["Authorized to vote: Yes then No", { voter: "Yes" }, { voter: "No" }], ["Authorized to vote: Yes then blank", { voter: "Yes" }, {}],
    ["Weight: 1 then 3", { weight: "1" }, { weight: "3" }], ["Weight: 3 then 1", { weight: "3" }, { weight: "1" }],
    ["Dues paid on: early then late", { dues: "01/01/2026" }, { dues: "31/12/2026" }], ["Dues paid on: a date then blank", { dues: "01/01/2026" }, {}],
    ["Reason: none then Tenant (with No)", { vote: "No" }, { vote: "No", reason: "Tenant" }],
  ];
  for (const [name, one, two] of cols) {
    test(name, async () => {
      const w = await world();
      const text = csv(line("A-1", "A", one), line("A-1", "A", two), line("B-1", "B"));
      const dry = await importCsv(w, text, true);
      expect(dry.status).toBe(200); expect(dry.json.rights.wouldRefuse).toMatch(/same person with different answers/); expect(dry.json.rights.conflicts).toEqual([2, 3]);
      const real = await importCsv(w, text);
      expect(real.status).toBe(400); expect(real.json.code).toBe("bad_rights"); expect(real.json.error).toMatch(/Rows 2, 3 are the same person with different answers.*Nothing was uploaded\./);
      expect(count(w)).toBe(0);
    });
  }
  test("the same email address in another case, and the unit written another way (A 1 / A-1), is still the same person", async () => {
    const w = await world();
    const r = await importCsv(w, csv(line("A-1", "A", { attend: "Yes" }), line("a 1", "A", { attend: "No" }).replace("a@sample.example", "A@Sample.Example")));
    expect(r.status).toBe(400); expect(r.json.code).toBe("bad_rights"); expect(count(w)).toBe(0);
  });
  test("a weight on one row and a blank on the other is not a disagreement: the blank takes the weight of the unit, as the importer has always done", async () => {
    const w = await world();
    const r = await importCsv(w, csv(line("A-1", "A", { weight: "2" }), line("A-1", "A")));
    expect(r.status).toBe(200); expect(r.json.added).toBe(1); expect(stored(w)[0]).toMatchObject({ weight_milli: 2000 });
  });
  test("two people in one unit are not the same person: different answers there are fine", async () => {
    const w = await world();
    const r = await importCsv(w, csv(line("A-1", "A", { attend: "Yes" }), line("A-1", "B", { attend: "No" })));
    expect(r.status).toBe(200); expect(r.json.added).toBe(2);
  });
});

describe("a right column the reader cannot read refuses the upload (before 0.10.0 it was read as blank = Yes and the upload went ahead)", () => {
  const bad: Array<[string, Record<string, string>]> = [
    ["Allowed to attend: Nope", { attend: "Nope" }], ["Allowed to attend: N/A", { attend: "N/A" }], ["Allowed to vote: maybe", { vote: "maybe" }], ["Authorized to vote: maybe", { voter: "maybe" }],
    ["Weight: heavy", { weight: "heavy" }], ["Weight: 0", { weight: "0" }], ["Weight: -3", { weight: "-3" }], ["Dues paid on: soon", { dues: "soon" }], ["Dues paid on: 30/02/2026", { dues: "30/02/2026" }],
  ];
  for (const [name, o] of bad) {
    test(name, async () => {
      const w = await world(); const text = csv(line("A-1", "A", o), line("B-1", "B"));
      const dry = await importCsv(w, text, true); expect(dry.status).toBe(200); expect(dry.json.rights.wouldRefuse).toMatch(/must hold a value that can be read.*Row 2 holds/); expect(dry.json.rights.unreadable[0].rows).toEqual([2]);
      const real = await importCsv(w, text); expect(real.status).toBe(400); expect(real.json.code).toBe("bad_rights"); expect(count(w)).toBe(0);
    });
  }
  test("a reason written for a person the sheet also says may vote is a contradiction: refused (it used to be dropped, leaving the person able to vote)", async () => {
    const w = await world(); const text = csv(line("A-1", "A", { voter: "Yes", reason: "Tenant" }));
    const dry = await importCsv(w, text, true); expect(dry.json.rights.wouldRefuse).toMatch(/gives a reason for not voting, but the sheet also says the person may vote/); expect(dry.json.rights.contradictions).toEqual([2]);
    expect((await importCsv(w, text)).status).toBe(400); expect(count(w)).toBe(0);
  });
  test("a value of 200 characters or more in a right column is cut by the cell limit, so it is refused instead of being read as its first 200 characters", async () => {
    const w = await world();
    const r = await importCsv(w, csv(line("A-1", "A", { attend: "No" + " ".repeat(300) + "x" })));
    expect(r.status).toBe(400); expect(r.json.error).toMatch(/Allowed to attend.*over 200 characters/); expect(count(w)).toBe(0);
  });
  test("the same words in a column that is not a right (a Name of 150 characters, a bad Capacity) only report a problem, as before", async () => {
    const w = await world();
    const r = await importCsv(w, csv(line("A-1", "A").replace("Person A", "N".repeat(150)).replace("Owner", "Wizard")));
    expect(r.status).toBe(200); expect(r.json.problems.length).toBeGreaterThan(0); expect(r.json.rights?.wouldRefuse ?? null).toBeNull();
  });
});

describe("Excel cells the reader could not read refuse the upload (an error cell, a formula with no saved result, a shared string that is not there)", () => {
  const cellsFor: Array<[string, { xml: string }]> = [
    ["an error cell (#N/A)", { xml: '<c r="REF" t="e"><v>#N/A</v></c>' }], ["a formula with no saved result", { xml: '<c r="REF"><f>VLOOKUP(A1,B:C,2,0)</f></c>' }],
    ["a shared string that is not there", { xml: '<c r="REF" t="s"><v>99</v></c>' }], ["a shared string with no number", { xml: '<c r="REF" t="s"></c>' }],
  ];
  for (const [col, idx] of [["Allowed to attend", 7], ["Allowed to vote", 8], ["Authorized to vote", 5], ["Weight", 6], ["Dues paid on", 9], ["Reason", 10]] as const) for (const [what, cell] of cellsFor) {
    test(`${col}: ${what}`, async () => {
      const w = await world(); const b64 = xlsx([HEADS, person("A", { [idx]: cell }), person("B")], ["Yes"]);
      const dry = await importXlsx(w, b64, true); expect(dry.status).toBe(200); expect(dry.json.rights.wouldRefuse).toMatch(/Row 2 holds something that cannot be used/);
      const real = await importXlsx(w, b64); expect(real.status).toBe(400); expect(real.json.code).toBe("bad_rights"); expect(count(w)).toBe(0);
    });
  }
  test("a formula WITH a saved result is read as that result: No stores No; a boolean FALSE is No; a number 0 is No; a shared-string No is No", async () => {
    const w = await world();
    const b64 = xlsx([HEADS, person("A", { 7: { xml: '<c r="REF" t="str"><f>IF(1,"No","Yes")</f><v>No</v></c>' } }), person("B", { 7: { xml: '<c r="REF" t="b"><v>0</v></c>' } }), person("C", { 7: { xml: '<c r="REF"><v>0</v></c>' } }), person("D", { 7: { xml: '<c r="REF" t="s"><v>0</v></c>' } }), person("E")], ["No"]);
    const r = await importXlsx(w, b64); expect(r.status).toBe(200);
    expect(stored(w).map((x) => [x.unit, x.can_attend])).toEqual([["A-A", 0], ["A-B", 0], ["A-C", 0], ["A-D", 0], ["A-E", 1]]);
  });
  test("a blank cell (no <c> at all, or an empty <c/>) is blank, as before: it is Yes / no restriction", async () => {
    const w = await world();
    const r = await importXlsx(w, xlsx([HEADS, person("A", { 7: "" }), person("B", { 7: { xml: '<c r="REF"/>' } })])); expect(r.status).toBe(200); expect(stored(w).map((x) => x.can_attend)).toEqual([1, 1]);
  });
  test("an unreadable cell in a row that is left out anyway (no email address) does not stop the upload", async () => {
    const w = await world();
    const rows = [HEADS, person("A"), person("B", { 4: "", 7: { xml: '<c r="REF" t="e"><v>#N/A</v></c>' } })];
    const r = await importXlsx(w, xlsx(rows)); expect(r.status).toBe(200); expect(r.json.added).toBe(1);
  });
});

describe("two columns for one right, or a heading too far out to be read, refuse the upload", () => {
  test("two columns headed 'Allowed to attend' and 'Attend' (before: only the first was read, the second was listed as an unknown column)", async () => {
    const w = await world();
    const text = ["Unit / House / Member ID,Name,Email,Allowed to attend,Attend", "A-1,Asha,a@sample.example,Yes,No"].join("\n");
    const dry = await importCsv(w, text, true); expect(dry.json.rights.wouldRefuse).toMatch(/Two columns are headed like 'Allowed to attend' \('Allowed to attend', 'Attend'\)/); expect(dry.json.unknownColumns).toEqual(["Attend"]);
    const real = await importCsv(w, text); expect(real.status).toBe(400); expect(count(w)).toBe(0);
  });
  for (const [right, a, b] of [["Weight", "Weight", "Weightage"], ["Allowed to vote", "Allowed to vote", "Can vote"], ["Authorized to vote", "Authorized to vote", "Voter"], ["Dues paid on", "Dues paid on", "Dues paid"], ["Reason (if not allowed to vote)", "Reason", "Reason if not allowed to vote"]] as const)
    test(`two columns for ${right}`, async () => {
      const w = await world(); const r = await importCsv(w, `Unit / House / Member ID,Name,Email,${a},${b}\nA-1,Asha,a@sample.example,,`);
      expect(r.status).toBe(400); expect(r.json.error).toMatch(/Two columns are headed like/); expect(count(w)).toBe(0);
    });
  test("a heading that is not a right (a second Name column) is only an unknown column, as before", async () => {
    const w = await world(); const r = await importCsv(w, "Unit / House / Member ID,Name,Email,Name\nA-1,Asha,a@sample.example,Other");
    expect(r.status).toBe(200); expect(r.json.unknownColumns).toEqual(["Name"]);
  });
  test("an Excel heading for a right in the 62nd column or further is not read (as before) but is now SAID: the upload is refused; a heading past the limit that is not a right changes nothing", async () => {
    const w = await world();
    const wide = (extra: string) => { const head = [...HEADS.slice(0, 5)]; while (head.length < 61) head.push(""); head.push(extra); const row = ["A-1", "Asha", "Owner", "9000000201", "a@sample.example"]; while (row.length < 61) row.push(""); row.push("No"); return [head, row]; };
    const r1 = await importXlsx(w, xlsx(wide("Allowed to attend")), true); expect(r1.json.rights.wouldRefuse).toMatch(/column headed 'Allowed to attend' \('Allowed to attend'\) is past the 61st column/);
    expect((await importXlsx(w, xlsx(wide("Allowed to attend")))).status).toBe(400); expect(count(w)).toBe(0);
    const r2 = await importXlsx(w, xlsx(wide("Notes"))); expect(r2.status).toBe(200); expect(r2.json.added).toBe(1);
  });
});

describe("an attendance list (/api/attendance/rosters): Allowed to attend is now stored, and the same refusals hold for it", () => {
  const post = (w: W, body: Record<string, unknown>) => w.h.call("POST", "/api/attendance/rosters", { title: "Annual meeting", country: "India", ...body }, w.jar);
  const att = (text: string) => ["Unit / House / Member ID,Name,Email,Allowed to attend", text].join("\n");
  test("a person marked No is stored as not allowed to attend (before 0.10.0 the column was read and dropped, so they could attend)", async () => {
    const w = await world();
    const r = await post(w, { format: "csv", text: att(["A-1,Asha,a@sample.example,No", "A-2,Bala,b@sample.example,Yes", "A-3,Chitra,c@sample.example,"].join("\n")) });
    expect(r.status).toBe(201); expect(r.json.added).toBe(3);
    const sid = r.json.list.id as string;
    expect((w.h.raw.query("SELECT unit, can_attend FROM voters WHERE society_id = ? ORDER BY unit").all(sid) as unknown[])).toEqual([{ unit: "A-1", can_attend: 0 }, { unit: "A-2", can_attend: 1 }, { unit: "A-3", can_attend: 1 }]);
  });
  test("a list with no Allowed to attend column stores everyone as allowed (the default), as before", async () => {
    const w = await world(); const r = await post(w, { format: "csv", text: "Unit / House / Member ID,Name,Email\nA-1,Asha,a@sample.example" });
    expect(r.status).toBe(201); expect(w.h.raw.query("SELECT can_attend FROM voters WHERE society_id = ?").all(r.json.list.id)).toEqual([{ can_attend: 1 }]);
  });
  test("one person twice, Yes on one row and No on the other: refused, in either order, and no list is made", async () => {
    const w = await world();
    for (const text of [att("A-1,Asha,a@sample.example,Yes\nA-1,Asha,a@sample.example,No"), att("A-1,Asha,a@sample.example,No\nA-1,Asha,A@sample.example,Yes")]) {
      const r = await post(w, { format: "csv", text }); expect(r.status).toBe(400); expect(r.json.code).toBe("bad_rights"); expect(r.json.error).toMatch(/Rows 2, 3 are the same person/);
    }
    expect((w.h.raw.query("SELECT COUNT(*) AS n FROM societies WHERE purpose = 'attendance_upload'").get() as { n: number }).n).toBe(0);
  });
  test("a value that is not Yes / No, an Excel error cell, two Attend columns: refused; the check (dry run) says so", async () => {
    const w = await world();
    const a = await post(w, { format: "csv", text: att("A-1,Asha,a@sample.example,Nope"), dryRun: true }); expect(a.status).toBe(200); expect(a.json.rights.wouldRefuse).toMatch(/Allowed to attend/);
    expect((await post(w, { format: "csv", text: att("A-1,Asha,a@sample.example,Nope") })).status).toBe(400);
    const cells = [["Unit / House / Member ID", "Name", "Email", "Allowed to attend"], ["A-1", "Asha", "a@sample.example", { xml: '<c r="REF" t="e"><v>#N/A</v></c>' }]] as Array<Array<string | { xml: string }>>;
    expect((await post(w, { format: "xlsx", base64: xlsx(cells) })).status).toBe(400);
    expect((await post(w, { format: "csv", text: "Unit / House / Member ID,Name,Email,Allowed to attend,Attend\nA-1,Asha,a@sample.example,Yes,No" })).status).toBe(400);
  });
  test("the other right columns mean nothing on an attendance list, so a bad value there does not stop it", async () => {
    const w = await world(); const r = await post(w, { format: "csv", text: "Unit / House / Member ID,Name,Email,Weight,Allowed to vote\nA-1,Asha,a@sample.example,heavy,maybe" });
    expect(r.status).toBe(201);
  });
});
