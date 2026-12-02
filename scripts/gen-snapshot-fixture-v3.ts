// Writes docs/snapshot-v3.example.json: a made-up signed version 3 snapshot, signed with a throwaway key that is not kept anywhere (only its public half is written, as "trustedPublicKey").
// Every name and email address is made up (sample.example). Never put a real snapshot in a file like this. Other repos copy docs/snapshot-v3.json and this file as test fixtures. Run: bun run scripts/gen-snapshot-fixture-v3.ts
import { writeFileSync } from "node:fs";
import { signSnapshot } from "../src/checks";
import type { SnapshotBody } from "../src/model";
import { generateSigningKey } from "../src/vendor/crypto";

const k = await generateSigningKey();
const person = (emailId: string, name: string, unit: string, capacity: string, canVote: boolean, weightMilli: number, arrears: boolean | null, proxyFor: string | null = null) =>
  ({ emailId, name, unit, capacity, canVote, canAttend: true, weightMilli, weightBasis: null, arrears, proxyFor, ...(proxyFor ? { proxiesFor: [proxyFor] } : {}) });
const people = [
  person("asha@sample.example", "Asha Sample", "A-101", "Owner", true, 1000, false, "ravi@sample.example"),
  person("ravi@sample.example", "Ravi Sample", "A-102", "Owner", false, 0, true),
  person("meera@sample.example", "Meera Sample", "B-201", "Tenant", true, 2500, false),
];
const body: SnapshotBody = {
  snapshotVersion: 3, proxyEvent: "mtg_example0001", asOf: "2026-12-15", listId: "soc_example0001", event: { name: "Annual general meeting 2026", type: "meeting" },
  frozenList: { id: "pub_example0001", seq: 1, fingerprint: "0".repeat(63) + "1", cutoffAt: Date.UTC(2026, 11, 1, 6, 0, 0), auditSeq: 42 },
  rules: { weightMode: "unequal", duesEnabled: true, duesCutoff: "2026-12-01", duesDatesKept: true },
  issuedAt: Date.UTC(2026, 11, 15, 6, 0, 0), issuedTo: "organizer@sample.example", list: { name: "Sample Heights Residents Welfare Association (made up)", country: "India", tzOffsetMin: 330 },
  people, counts: { people: 3, canVote: 2, canAttend: 3, inArrears: 1 },
};
const signed = await signSnapshot(body, k.privateKeyPkcs8, k.publicKeyRaw);
writeFileSync("docs/snapshot-v3.example.json", JSON.stringify({ trustedPublicKey: k.publicKeyRaw, snapshot: signed }, null, 2) + "\n");
console.log("written docs/snapshot-v3.example.json");
