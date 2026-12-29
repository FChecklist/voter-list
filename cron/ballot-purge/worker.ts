// TOWNHALL (CHG-TOWNHALL-20261229-SECRETVOTING): deletes ballot copies once their 24 hours are over (the owner's rule). A small scheduled Worker of its own, because Pages has no timer.
// Prepared only: it is not created or switched on until the owner orders it (docs/TOWNHALL-VOTING.md).
interface Env { DB: { prepare(sql: string): { bind(...v: unknown[]): { run(): Promise<unknown> } } } }
export default {
  async scheduled(_event: unknown, env: Env): Promise<void> {
    await env.DB.prepare("DELETE FROM pl_pdfs WHERE expires_at <= ?").bind(Date.now()).run();
  },
};
