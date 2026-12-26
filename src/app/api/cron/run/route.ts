import { NextResponse, type NextRequest } from "next/server";
import crypto from "node:crypto";
import { runScheduledAutomations } from "@/lib/automation/engine";
import { runNurture } from "@/lib/nurture/engine";
import { importAllWasiLeads } from "@/lib/services/wasi-leads";
import { retryPendingMedia } from "@/lib/wasi-media";
import { refreshWasiAccounts } from "@/lib/wasi";
import { sendAllConversions } from "@/lib/meta-capi";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 300;
const LEAD_IMPORT_BUDGET_MS = 200_000;
const ACCOUNT_CHECK_BUDGET_MS = 30_000;
const CONVERSIONS_BUDGET_MS = 230_000;

function authorized(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const header = req.headers.get("authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice(7) : (req.nextUrl.searchParams.get("secret") ?? "");
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Call every 5–15 minutes from Vercel Cron, GitHub Actions, cron-job.org or a system crontab. */
async function handler(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const started = Date.now();
  const summary = await runScheduledAutomations();
  const nurture = await runNurture();
  // Wasi redelivers for about 3 hours (1 min … 2 h backoff), so a week of processed event ids is plenty.
  await db.processedWasiEvent.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 7 * 24 * 3600_000) } } });
  // Before the catch-up: a tenant who has paid since a 402 is unblocked and caught up in this same run.
  const accounts = await refreshWasiAccounts(Math.min(Date.now() + ACCOUNT_CHECK_BUDGET_MS, started + LEAD_IMPORT_BUDGET_MS));
  // Last, with a deadline inside maxDuration: an unfinished catch-up resumes from the stored cursor next run.
  const leads = await importAllWasiLeads(started + LEAD_IMPORT_BUDGET_MS);
  // W8: files whose download failed, within the same deadline; the rest wait for the next run.
  const media = await retryPendingMedia(started + LEAD_IMPORT_BUDGET_MS);
  const conversions = await sendAllConversions(started + CONVERSIONS_BUDGET_MS);
  return NextResponse.json({ ok: true, ...conversions, ...summary, ...accounts, ...leads, ...media, ...nurture, ms: Date.now() - started });
}

export { handler as GET, handler as POST };
