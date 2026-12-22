import crypto from "node:crypto";
import { NextResponse, after } from "next/server";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { open } from "@/lib/secret-box";
import { fromWasi, reactToInbound, storeWaChange, type NewInbound } from "@/lib/whatsapp-inbound";
import { applyTemplateStatus } from "@/lib/wasi-templates";
import { ingestWasiLead, parseWasiLead } from "@/lib/services/wasi-leads";
import { fetchInboundMedia } from "@/lib/wasi-media";

export const dynamic = "force-dynamic";

// Wasi → Zeedra events for one tenant (build-docs/wasi-handover.md §7). The URL was given to Wasi
// at connect time; the per-tenant webhook secret proves the sender. What must never be lost is stored
// before answering 200, so a failure answers 500 and Wasi redelivers (1 min … 2 h); duplicates are skipped.
// Reactions to a new message (activity, notify, flows, triggers, media) run after the answer, since
// Wasi waits only 10 s (build-docs/features/wasi-webhook-fast-ack.md).

const MAX_BODY = 1_000_000;
const json = (status: number, body: object = {}) => NextResponse.json(body, { status });
const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

/** Per-step durations for one delivery, logged as one line (build-docs/features/wasi-webhook-fast-ack.md). */
function stepTimer(start: number) {
  const steps: Record<string, number> = {};
  let last = start;
  return {
    mark: (step: string) => {
      const now = Date.now();
      steps[step] = (steps[step] ?? 0) + now - last;
      last = now;
    },
    log: (event: string, orgId: string, status: number) =>
      console.info("[wasi] timing", event || "-", orgId, status, JSON.stringify({ ...steps, total: Date.now() - start })),
  };
}

function validSignature(secret: string, raw: string, header: string | null) {
  const expected = Buffer.from(`sha256=${crypto.createHmac("sha256", secret).update(raw).digest("hex")}`);
  const given = Buffer.from(header ?? "");
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

/** Wasi's at-least-once delivery: same event + message (Wasi's id, else the wamid; + status for receipts); otherwise the exact body. */
function eventKey(orgId: string, event: string, data: Record<string, unknown>, raw: string) {
  const msgId = typeof data.wasi_message_id === "string" ? data.wasi_message_id : typeof data.message_id === "string" ? data.message_id : null;
  const id = msgId ? `${msgId}:${typeof data.status === "string" ? data.status : ""}` : null;
  return sha256(`${orgId}|${event}|${id ?? sha256(raw)}`);
}

export async function POST(req: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const arrived = Date.now();
  const { orgId } = await params;
  const t = stepTimer(arrived);
  const raw = await req.text();
  if (raw.length > MAX_BODY) return json(413, { error: "Too large" });

  const org = await db.organization.findUnique({ where: { id: orgId }, select: { wasiWebhookSecretEnc: true } });
  t.mark("orgLookup"); // the first query: includes a database cold start
  if (!org?.wasiWebhookSecretEnc) return json(404, { error: "Unknown tenant" });
  let secret: string;
  try {
    secret = open(org.wasiWebhookSecretEnc);
  } catch {
    console.error("[wasi] webhook secret can't be decrypted (DATA_ENCRYPTION_KEY changed?)", orgId);
    return json(500, { error: "Server misconfigured" });
  }
  if (!validSignature(secret, raw, req.headers.get("x-wasi-signature-256"))) return json(401, { error: "Bad signature" });
  t.mark("signature");

  let body: { event?: unknown; data?: unknown };
  try {
    body = JSON.parse(raw);
  } catch {
    return json(400, { error: "Invalid JSON" });
  }
  const event = typeof body?.event === "string" ? body.event : "";
  const data = body?.data && typeof body.data === "object" ? (body.data as Record<string, unknown>) : null;
  if (!event || !data) return json(400, { error: "Expected {event, data}" });

  const key = eventKey(orgId, event, data, raw);
  const seen = await db.processedWasiEvent.findUnique({ where: { id: key } });
  t.mark("dedupe");
  if (seen) {
    t.log(event, orgId, 200);
    return json(200, { ok: true, duplicate: true });
  }

  let fresh: NewInbound[] = [];
  let hasMedia = new Set<string>();
  try {
    switch (event) {
      case "message.received":
      case "message.status": {
        const value = fromWasi(event, data);
        if (!value) {
          console.error("[wasi] malformed event", event, orgId);
          return json(400, { error: "Malformed event data" });
        }
        fresh = await storeWaChange(orgId, value, t.mark);
        hasMedia = new Set(value.messages?.filter((m) => m.media).map((m) => m.id));
        break;
      }
      case "account_update": {
        // Meta's account news (restriction, ban, limit change…): shown in Settings, never acted on.
        const name = typeof data.event === "string" && data.event ? data.event.slice(0, 100) : "ACCOUNT_UPDATE";
        await db.organization.update({ where: { id: orgId }, data: { wasiAccountNotice: name, wasiAccountNoticeAt: new Date() } });
        break;
      }
      case "message_template_status_update":
        await applyTemplateStatus(orgId, data);
        break;
      case "lead.received": {
        // Documented as data.lead; a lead sent as data itself is accepted too. Only a lead without an id is refused.
        const lead = parseWasiLead(data.lead ?? data);
        if (!lead) {
          console.error("[wasi] malformed event", event, orgId);
          return json(400, { error: "Malformed event data" });
        }
        await ingestWasiLead(orgId, lead);
        break;
      }
      default:
        // Anything new: acknowledged, not recorded.
        console.info("[wasi] event not handled", event);
        return json(200, { ok: true, ignored: true });
    }
  } catch (e) {
    console.error("[wasi] event processing failed", event, orgId, e instanceof Error ? e.message : e);
    t.log(event, orgId, 500);
    return json(500, { error: "Processing failed" });
  }

  await db.processedWasiEvent.create({ data: { id: key } }).catch((e) => {
    if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) throw e; // a parallel delivery won
  });
  t.mark("record");
  t.log(event, orgId, 200);
  if (fresh.length) {
    // Only messages this delivery inserted, so flows run once per message; in today's order, one message at a time.
    after(async () => {
      const a = stepTimer(Date.now());
      for (const n of fresh) {
        await reactToInbound(orgId, n, a.mark);
        if (hasMedia.has(n.messageId)) {
          await fetchInboundMedia(orgId, n.messageId, Infinity); // one try (its own 5 s timeout); never throws; the cron retries
          a.mark("media");
        }
      }
      a.log(`${event} after`, orgId, 200);
    });
  }
  return json(200, { ok: true });
}
