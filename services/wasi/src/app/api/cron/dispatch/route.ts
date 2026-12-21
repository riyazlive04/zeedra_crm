import { NextResponse } from "next/server";
import { cronAuthorized } from "@/lib/client-auth";
import { dispatchDue } from "@/lib/outbox";

export const dynamic = "force-dynamic";

/** Safety net for the outbox: retries failed deliveries. Call every minute with `Authorization: Bearer $CRON_SECRET`. */
export async function GET(req: Request) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json(await dispatchDue());
}

export const POST = GET;
