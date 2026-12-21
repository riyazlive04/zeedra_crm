import { after, NextResponse } from "next/server";
import type { Prisma } from "@/generated/prisma";
import { db } from "@/lib/db";
import { safeEqual, verifyMetaSignature } from "@/lib/crypto";
import { messageEvents, type MetaPayload } from "@/lib/meta-webhook";
import { dispatchDue, enqueue } from "@/lib/outbox";
import { log } from "@/lib/log";

export const dynamic = "force-dynamic";

/** Meta's verification handshake when the webhook URL is saved in the App Dashboard. */
export async function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  const token = process.env.META_VERIFY_TOKEN;
  if (token && p.get("hub.mode") === "subscribe" && safeEqual(p.get("hub.verify_token") ?? "", token)) {
    return new Response(p.get("hub.challenge") ?? "", { status: 200, headers: { "content-type": "text/plain" } });
  }
  return new Response("Forbidden", { status: 403 });
}

/** Every tenant's webhooks arrive here. Verify, queue per tenant, answer fast; delivery happens after the response. */
export async function POST(req: Request) {
  const raw = Buffer.from(await req.arrayBuffer());
  if (!verifyMetaSignature(raw, req.headers.get("x-hub-signature-256"))) {
    log("warn", "meta webhook rejected: bad or missing signature");
    return new Response("Invalid signature", { status: 401 });
  }

  let payload: MetaPayload;
  try {
    payload = JSON.parse(raw.toString("utf8"));
  } catch {
    return new Response("Bad JSON", { status: 400 });
  }

  let queued = 0;
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      // account_update, template and quality fields are handled by later features (F2, F5, F7).
      if (change.field !== "messages") {
        log("info", "meta webhook field not handled yet", { field: change.field });
        continue;
      }
      const phoneNumberId = change.value?.metadata?.phone_number_id;
      if (!change.value || !phoneNumberId) continue;

      const conn = await db.connection.findUnique({ where: { phoneNumberId }, include: { tenant: true } });
      if (!conn || conn.status === "DISCONNECTED") {
        log("warn", "meta webhook for unknown or disconnected number", { phoneNumberId });
        continue;
      }
      for (const ev of messageEvents(change.value)) {
        // ev.value came from JSON.parse, so it is valid JSON.
        const data = { externalOrgId: conn.tenant.externalOrgId, value: ev.value } as unknown as Prisma.InputJsonValue;
        if (await enqueue(conn.tenant.clientAppId, ev.id, ev.type, data)) queued++;
      }
    }
  }

  if (queued) after(() => dispatchDue().catch((e) => log("error", "dispatch after webhook failed", { error: String(e) })));
  return NextResponse.json({ ok: true });
}
