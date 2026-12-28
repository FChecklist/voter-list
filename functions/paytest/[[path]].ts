// Cloudflare Pages Function for the owner's temporary payment test at /paytest/ (CHG-TOWNHALL-20261228-PAYTEST). All rules are in src/paytest.ts.
import { handlePaytest, type PaytestEnv } from "../../src/paytest";
export const onRequest = (ctx: { request: Request; env: PaytestEnv }) => handlePaytest(ctx.request, ctx.env);
