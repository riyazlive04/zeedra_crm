import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { verifyWasiEvent } from "@/lib/wasi";
import { processWaChange, type WaValue } from "@/lib/whatsapp-inbound";

export const dynamic = "force-dynamic";

const connectionSchema = z.object({
  phoneNumberId: z.string().min(1).max(40),
  wabaId: z.string().min(1).max(40),
  displayPhone: z.string().max(40).nullable(),
  verifiedName: z.string().max(200).nullable(),
  status: z.string().max(30),
  quality: z.string().max(20).nullable(),
});
const eventSchema = z.object({
  id: z.string().min(1).max(200),
  type: z.string().max(60),
  data: z.object({ externalOrgId: z.string().min(1).max(60) }).passthrough(),
});

/** Signed events from WASI: connection changes, inbound messages and delivery receipts. */
export async function POST(req: Request) {
  const raw = await req.text();
  if (!verifyWasiEvent(raw, req.headers)) return NextResponse.json({ error: "Invalid signature" }, { status: 401 });

  let event: z.infer<typeof eventSchema>;
  try {
    event = eventSchema.parse(JSON.parse(raw));
  } catch {
    return NextResponse.json({ error: "Bad event" }, { status: 400 });
  }
  if (event.id !== req.headers.get("x-wasi-event-id")) return NextResponse.json({ error: "Event id mismatch" }, { status: 400 });
  if (await db.processedWasiEvent.findUnique({ where: { id: event.id } })) return NextResponse.json({ ok: true, duplicate: true });

  const org = await db.organization.findUnique({ where: { id: event.data.externalOrgId }, select: { id: true } });
  if (!org) {
    console.warn("[wasi] event for unknown organisation", event.type, event.data.externalOrgId);
    return NextResponse.json({ ok: true, ignored: "unknown organisation" });
  }

  switch (event.type) {
    case "connection.created":
    case "connection.updated": {
      const parsed = connectionSchema.safeParse(event.data.connection);
      if (!parsed.success) return NextResponse.json({ error: "Bad connection payload", details: parsed.error.issues }, { status: 400 });
      const c = parsed.data;
      await db.organization.update({
        where: { id: org.id },
        data: {
          waProvider: "WASI",
          waStatus: c.status,
          waPhoneNumberId: c.phoneNumberId,
          waBusinessId: c.wabaId,
          waDisplayPhone: c.displayPhone,
          waVerifiedName: c.verifiedName,
          waQuality: c.quality,
          waAccessToken: null, // WASI holds the token; a legacy token must not linger
          ...(event.type === "connection.created" ? { waConnectedAt: new Date() } : {}),
        },
      });
      break;
    }
    case "connection.removed":
      await db.organization.update({
        where: { id: org.id },
        data: { waProvider: "NONE", waStatus: "DISCONNECTED", waPhoneNumberId: null, waBusinessId: null, waAccessToken: null, waQuality: null },
      });
      break;
    case "message.received":
    case "message.status":
      await processWaChange(org.id, (event.data.value ?? {}) as WaValue);
      break;
    default:
      console.warn("[wasi] unhandled event type", event.type);
  }

  // Recorded after processing: if processing throws, WASI gets a 500 and redelivers.
  await db.processedWasiEvent.create({ data: { id: event.id } }).catch(() => undefined);
  return NextResponse.json({ ok: true });
}
