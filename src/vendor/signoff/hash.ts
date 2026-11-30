// Small crypto helpers. Uses only the built-in node:crypto (works in bun and node).
import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from "node:crypto";

export const sha256 = (data: string | Uint8Array): string =>
  createHash("sha256").update(data).digest("hex");

/** Fingerprint of a document (text or bytes). */
export const fingerprintDocument = (doc: string | Uint8Array): string => sha256(doc);

export const randomToken = (): string => randomBytes(32).toString("base64url");
export const randomSalt = (): string => randomBytes(16).toString("hex");
export const randomCode = (): string => String(randomInt(0, 1_000_000)).padStart(6, "0");
export const randomId = (): string => randomBytes(12).toString("hex");

/**
 * Code proof: scrypt (deliberately slow, built into node:crypto) over the code, with the
 * invitation's own random salt (hex). A 6-digit code has only 10^6 values, so a fast hash
 * would let anyone who can read the store find every code offline in seconds.
 */
export const hashCode = (salt: string, code: string): Promise<string> =>
  new Promise((resolve, reject) =>
    scrypt(code, Buffer.from(salt, "hex"), 32, (err, key) => (err ? reject(err) : resolve(key.toString("hex")))));

export const safeEqualHex = (a: string, b: string): boolean => {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  return x.length === y.length && timingSafeEqual(x, y);
};
