// Code may be deployed a moment before migration 0020 is applied (the notes say: apply 0019, then 0020, then the code). Until then the proxy tables do not exist, and the older
// features (erase, document upload, the plain snapshot) must go on working. These helpers are the only place that asks. A positive answer is remembered for that database,
// because tables do not go away; a negative one is asked again every time, so the first request after the migration already sees them.
import type { Env } from "./db";

const seen = new WeakSet<object>();
/** True once migration 0020 has been applied to this database. */
export async function proxyTablesExist(env: Env): Promise<boolean> {
  if (seen.has(env.DB)) return true;
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('proxies', 'proxy_events', 'proxy_docs', 'proxy_rules')").first<{ n: number }>();
  if ((r?.n ?? 0) === 4) seen.add(env.DB);
  return seen.has(env.DB);
}
/** Bytes of documents one list keeps: the record documents and, when the proxy tables exist, the proxy forms (they share the same space). */
export async function usedDocBytes(env: Env, societyId: string): Promise<number> {
  const sql = (await proxyTablesExist(env))
    ? "SELECT (SELECT IFNULL(SUM(size), 0) FROM voter_docs WHERE society_id = ?1) + (SELECT IFNULL(SUM(size), 0) FROM proxy_docs WHERE society_id = ?1) AS n"
    : "SELECT IFNULL(SUM(size), 0) AS n FROM voter_docs WHERE society_id = ?1";
  return (await env.DB.prepare(sql).bind(societyId).first<{ n: number }>())?.n ?? 0;
}
