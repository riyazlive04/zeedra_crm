import { NextResponse } from "next/server";
import { cronAuthorized } from "@/lib/client-auth";
import { dispatchDue } from "@/lib/outbox";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

/** Safety net for the outbox: retries failed deliveries. Call every minute with `Authorization: Bearer $CRON_SECRET`. */
export async function GET(req: Request) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // Idempotency keys only need to outlive client retries.
  await db.sendRecord.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 24 * 3600_000) } } });
  return NextResponse.json(await dispatchDue());
}

export const POST = GET;
