// Writes docs/snapshot-v1.example.json: a made-up signed snapshot, signed with a throwaway key that is not kept anywhere (only its public half is written, as "trustedPublicKey").
// Other repos copy docs/snapshot-v1.json and this file as test fixtures. Run: bun run scripts/gen-snapshot-fixture.ts
import { writeFileSync } from "node:fs";
import { signSnapshot } from "../src/checks";
import type { SnapshotBody } from "../src/model";
import { generateSigningKey } from "../src/vendor/crypto";

const k = await generateSigningKey();
const person = (emailId: string, unit: string, capacity: string, canVote: boolean, weightMilli: number, arrears: boolean | null) => ({ emailId, unit, capacity, canVote, canAttend: true, weightMilli, weightBasis: null, arrears, proxyFor: null });
const people = [person("asha@sample.example", "A-101", "Owner", true, 1000, false), person("ravi@sample.example", "A-102", "Owner", false, 0, true), person("meera@sample.example", "B-201", "Tenant", true, 2500, false)];
const body: SnapshotBody = {
  snapshotVersion: 1, asOf: "2026-12-15", listId: "soc_example0001", event: { name: "Annual general meeting 2026", type: "meeting" },
  frozenList: { id: "pub_example0001", seq: 1, fingerprint: "0".repeat(63) + "1", cutoffAt: Date.UTC(2026, 11, 1, 6, 0, 0), auditSeq: 42 },
  rules: { weightMode: "unequal", duesEnabled: true, duesCutoff: "2026-12-01", duesDatesKept: true },
  issuedAt: Date.UTC(2026, 11, 15, 6, 0, 0), people, counts: { people: 3, canVote: 2, canAttend: 3, inArrears: 1 },
};
const signed = await signSnapshot(body, k.privateKeyPkcs8, k.publicKeyRaw);
writeFileSync("docs/snapshot-v1.example.json", JSON.stringify({ trustedPublicKey: k.publicKeyRaw, snapshot: signed }, null, 2) + "\n");
console.log("written docs/snapshot-v1.example.json");
