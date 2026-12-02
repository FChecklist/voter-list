// Shared types and the five "who may vote" rules.
import type { Capacity } from "./text";

export interface Settings {
  ruleCode: 1 | 2 | 3 | 4 | 5;
  weightMode: "equal" | "unequal";
  duesEnabled: boolean;
  duesCutoff: string | null;
  country: string;
  /** what the public list may show of a "not allowed" reason: nothing, the reasons that follow from the role (default), or all */
  reasonPublic?: "none" | "role" | "all";
}

/** One line of a list as it is stored (a working draft or a published version). weight null = not given (counts as 1). */
export interface ListRow {
  id: number;
  rowNo: number;
  unit: string;
  unitKey: string;
  name: string;
  capacity: Capacity | null;
  mobile: string;
  email: string;
  isVoter: boolean | null;
  weightMilli: number | null;
  canAttend: boolean;
  canVote: boolean;
  duesPaidOn: string | null;
  sourceRow?: number | null;
  /** why this person is marked "not allowed" (a code from reasons.ts) and their own words */
  noVoteReason?: string | null;
  noVoteNote?: string | null;
}

export type NewRow = Omit<ListRow, "id">;

export interface Rule { code: 1 | 2 | 3 | 4 | 5; name: string; capacities: Capacity[]; proxy: boolean; blurb: string }
export const RULES: Rule[] = [
  { code: 1, name: "Owner only", capacities: ["Owner", "Co-owner"], proxy: false, blurb: "Only the registered owner may vote." },
  { code: 2, name: "Owner or tenant", capacities: ["Owner", "Co-owner", "Tenant"], proxy: false, blurb: "The owner, or the tenant living in the unit, may vote." },
  { code: 3, name: "Owner or authorized proxy", capacities: ["Owner", "Co-owner", "Proxy"], proxy: true, blurb: "The owner, or a proxy the owner has authorized." },
  { code: 4, name: "Owner, tenant or authorized proxy", capacities: ["Owner", "Co-owner", "Tenant", "Proxy"], proxy: true, blurb: "The owner, the tenant, or an authorized proxy." },
  { code: 5, name: "Member only", capacities: ["Member"], proxy: false, blurb: "Only a member of the association may vote." },
];
export const ruleOf = (code: number): Rule => RULES.find((r) => r.code === code) ?? RULES[0]!;

export const EQUAL_WEIGHT = 1000;
export const rowFields = ["unit", "name", "capacity", "mobile", "email", "isVoter", "weightMilli", "canAttend", "canVote", "duesPaidOn"] as const;
export type RowField = (typeof rowFields)[number];

/** The only fields a person can ask to have corrected through the verification link. */
export const CLAIM_FIELDS = ["name", "mobile", "email", "capacity"] as const;

// ------------------------------------------------------------------------------------------------------------------ eligibility snapshot contract v1
// The frozen final list, read for one date by Attendance, Meetings and Elections. The shape is fixed in docs/snapshot-v1.json (a JSON Schema); changes are additive only.
export const SNAPSHOT_VERSION = 1;
/** The versions a consumer may meet. 1 is the plain snapshot (what every call without proxyEvent returns, unchanged). 2 is the snapshot that names a meeting or election with proxyEvent and carries the proxy data. 3 is asked for with snapshotVersion=3: it adds the person's name, issuedTo and the list's name, country and time zone (see docs/snapshot-v3.json). */
export const SNAPSHOT_VERSIONS = [1, 2, 3] as const;
export type SnapshotVersion = (typeof SNAPSHOT_VERSIONS)[number];
/** head = one vote per person, unit = a flat or house counts as one share, share = a stated share value. No list stores a weight basis yet, so every snapshot says null; see docs/SNAPSHOT.md. */
export type WeightBasis = "head" | "unit" | "share";
export interface SnapshotPerson {
  /** the person's email address, tidied (lower case) */
  emailId: string;
  /** the flat, house or member ID, as on the list; several people of one unit carry the same unit weight, so a consumer must count each unit's weight once */
  unit: string;
  /** version 3 only: the person's name as on the final list. Personal data. */
  name?: string;
  capacity: string;
  canVote: boolean;
  canAttend: boolean;
  /** the weight of the person's unit in thousandths (1000 = 1); 0 when the person is not authorized to vote */
  weightMilli: number;
  /** null: the list has no weight basis stored */
  weightBasis: WeightBasis | null;
  /** true / false at the asOf date; null when the list cannot say (the dues check is off, or the list was frozen before dues dates were kept) */
  arrears: boolean | null;
  /** version 1: always null (the plain snapshot carries no proxy data). Version 2: the first, in email order, of the people this one holds an approved, unrevoked, unexpired proxy for; null when there is none. Never guessed. */
  proxyFor: string | null;
  /** version 2 only, and only on a person who holds at least one proxy: all of the email addresses they hold a proxy for, sorted; proxyFor is the first of them. */
  proxiesFor?: string[];
}
export interface SnapshotBody {
  snapshotVersion: SnapshotVersion;
  /** versions 2 and 3: the meeting or election (an id of this list) that the proxy data is for (version 3: only when the caller named one) */
  proxyEvent?: string;
  /** version 3 only: the email address of the Organizer who asked for this file. Personal data. */
  issuedTo?: string;
  /** version 3 only: the list's own name, country and time zone (minutes east of UTC) */
  list?: { name: string; country: string; tzOffsetMin: number };
  asOf: string;
  listId: string;
  event: { name: string; type: "meeting" | "election" };
  frozenList: { id: string; seq: number; fingerprint: string; cutoffAt: number; auditSeq: number };
  rules: { weightMode: "equal" | "unequal"; duesEnabled: boolean; duesCutoff: string | null; duesDatesKept: boolean };
  issuedAt: number;
  people: SnapshotPerson[];
  counts: { people: number; canVote: number; canAttend: number; inArrears: number };
}
export interface SignedSnapshot extends SnapshotBody {
  /** sha256 of "voter-list/snapshot/v<snapshotVersion>\n" + canonical JSON of every other field (not this one and not the signature) */
  snapshotFingerprint: string;
  signature: { algorithm: "Ed25519"; publicKey: string; sig: string };
}
