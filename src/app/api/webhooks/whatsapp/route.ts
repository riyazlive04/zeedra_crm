import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/lib/db";
import { verifyMetaSignature } from "@/lib/whatsapp";
import { processWaChange, type WaValue } from "@/lib/whatsapp-inbound";

/** Meta webhook verification handshake. */
export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  if (p.get("hub.mode") === "subscribe" && p.get("hub.verify_token") === process.env.WHATSAPP_VERIFY_TOKEN) {
    return new Response(p.get("hub.challenge") ?? "", { status: 200 });
  }
  return new Response("Forbidden", { status: 403 });
}

/** Legacy direct mode: Meta posts here for organisations that saved their own token. WASI organisations use /api/webhooks/wasi. */
export async function POST(req: NextRequest) {
  const raw = await req.text();
  if (!verifyMetaSignature(raw, req.headers.get("x-hub-signature-256"))) return new Response("Invalid signature", { status: 401 });

  let payload: { entry?: { changes?: { value?: WaValue }[] }[] };
  try {
    payload = JSON.parse(raw);
  } catch {
    return new Response("Bad JSON", { status: 400 });
  }

  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const phoneNumberId = change.value?.metadata?.phone_number_id;
      if (!change.value || !phoneNumberId) continue;
      const org = await db.organization.findFirst({ where: { waPhoneNumberId: phoneNumberId }, select: { id: true } });
      if (org) await processWaChange(org.id, change.value);
    }
  }
  return NextResponse.json({ ok: true });
}
