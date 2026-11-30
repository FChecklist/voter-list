import { sha256 } from "./hash";
import type { SignatureRow } from "./types";

export const genesisHash = (requestId: string): string => sha256(`signoff-genesis-v1:${requestId}`);

type RowBody = Omit<SignatureRow, "hash">;

export const computeRowHash = (r: RowBody): string =>
  sha256(
    JSON.stringify([
      "signoff-row-v1", r.requestId, r.seq, r.action, r.person,
      r.at, r.docFingerprint, r.codeProof, r.prevHash,
    ]),
  );

export const buildRow = (body: Omit<RowBody, "prevHash">, prevHash: string): SignatureRow => {
  const withPrev = { ...body, prevHash };
  return { ...withPrev, hash: computeRowHash(withPrev) };
};

export interface ChainCheck {
  ok: boolean;
  problems: string[];
}

/**
 * Checks the rows of one request: each hash matches its content, each row points at the
 * one before, numbering has no gaps or swaps. If `head` is given (kept on the request
 * record), a cut-off tail is found too.
 */
export function verifyChain(
  requestId: string,
  rows: SignatureRow[],
  head?: { hash: string; count: number },
): ChainCheck {
  const problems: string[] = [];
  let prev = genesisHash(requestId);
  rows.forEach((r, i) => {
    if (r.requestId !== requestId) problems.push(`row ${i}: belongs to another request`);
    if (r.seq !== i) problems.push(`row ${i}: out of order or missing (found number ${r.seq})`);
    if (r.prevHash !== prev) problems.push(`row ${i}: does not follow the row before it`);
    if (computeRowHash(r) !== r.hash) problems.push(`row ${i}: content was changed`);
    prev = r.hash;
  });
  if (head) {
    if (rows.length !== head.count) problems.push(`expected ${head.count} rows, found ${rows.length}`);
    if (prev !== head.hash) problems.push("last row does not match the recorded head");
  }
  return { ok: problems.length === 0, problems };
}
