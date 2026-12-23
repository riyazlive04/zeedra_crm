import "server-only";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { db } from "./db";
import { createLead } from "./services/leads";
import { fireTrigger } from "./automation/engine";
import { failRunForMessage, handleInboundForFlows } from "./nurture/engine";
import { logActivity, notify } from "./activity";

/** W8: a file attached to an inbound message; downloaded later by lib/wasi-media. */
export interface InboundMedia {
  kind: string;
  mimeType: string;
  filename: string | null;
}

/** The `value` of a Meta WhatsApp `messages` webhook change. Wasi events are mapped to it by `fromWasi`. */
export interface WaValue {
  metadata?: { phone_number_id?: string };
  contacts?: { profile?: { name?: string }; wa_id?: string }[];
  messages?: { id: string; from: string; type: string; text?: { body?: string }; button?: { text?: string }; interactive?: { button_reply?: { title?: string } }; media?: InboundMedia }[];
  /** `id` = WhatsApp's wamid; `wasiId` = Wasi's message id (also known for sends Wasi queued, before any wamid). */
  statuses?: { id?: string; wasiId?: string; status: string; errors?: { title?: string }[] }[];
}

const STATUS_MAP: Record<string, string> = { sent: "SENT", delivered: "DELIVERED", read: "READ", failed: "FAILED" };
const STATUS_RANK: Record<string, number> = { QUEUED: 0, SENT: 1, DELIVERED: 2, READ: 3, FAILED: 4 };

/** A message `storeWaChange` inserted just now: the input for `reactToInbound`. */
export interface NewInbound {
  messageId: string;
  lead: { id: string; name: string; assignedToId: string | null };
  text: string;
  receivedAt: Date;
}

/**
 * The part that must never be lost: delivery receipts, the lead (found or created) and the inbound message row.
 * Returns only messages inserted by this call, so a redelivery or a parallel delivery reacts nothing twice.
 */
export async function storeWaChange(orgId: string, v: WaValue, mark: (step: string) => void = () => {}): Promise<NewInbound[]> {
  for (const s of v.statuses ?? []) {
    const status = STATUS_MAP[s.status];
    if (!status) continue;
    const msg =
      (s.wasiId ? await db.whatsAppMessage.findFirst({ where: { organizationId: orgId, wasiMessageId: s.wasiId } }) : null) ??
      (s.id ? await db.whatsAppMessage.findUnique({ where: { providerId: s.id } }) : null);
    if (!msg || msg.organizationId !== orgId) continue;
    const data: { providerId?: string; status?: string; error?: string | null } = {};
    // A send Wasi queued gets its wamid with its first status.
    if (s.id && !msg.providerId) data.providerId = s.id;
    // Receipts can arrive out of order — never downgrade READ to DELIVERED.
    if ((STATUS_RANK[status] ?? 0) > (STATUS_RANK[msg.status] ?? 0)) Object.assign(data, { status, error: s.errors?.[0]?.title ?? msg.error });
    if (Object.keys(data).length) await db.whatsAppMessage.update({ where: { id: msg.id }, data });
    // The receipt is stored; a problem here must not make Wasi send it again.
    if (data.status === "FAILED" && msg.flowId)
      await failRunForMessage(msg, data.error).catch((e) => console.error("[flow] could not stop a run after a failed receipt", msg.id, e instanceof Error ? e.message : e));
  }
  if (v.statuses?.length) mark("statuses");

  const inserted: NewInbound[] = [];
  for (const m of v.messages ?? []) {
    if (await db.whatsAppMessage.findUnique({ where: { providerId: m.id } })) continue; // a redelivery
    const text = m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? `[${m.type} message]`;
    const name = v.contacts?.find((c) => c.wa_id === m.from)?.profile?.name ?? "WhatsApp enquiry";
    const receivedAt = new Date();
    let lead = await db.lead.findFirst({ where: { organizationId: orgId, phone: m.from } });
    if (!lead) {
      const r = await createLead(orgId, { name, phone: m.from, source: "WHATSAPP" });
      lead = r.lead;
      mark("leadCreate");
    } else mark("leadFind");
    try {
      await db.whatsAppMessage.create({
        data: {
          organizationId: orgId, leadId: lead.id, phone: m.from, direction: "IN", body: text, status: "RECEIVED", providerId: m.id,
          // Created with the message, so a redelivery can never leave a message without its file record.
          ...(m.media ? { media: { create: { organizationId: orgId, ...m.media } } } : {}),
        },
      });
    } catch (e) {
      // A parallel delivery inserted it first: that one reacts, this one doesn't.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") continue;
      throw e;
    }
    mark("insert");
    await db.lead.update({ where: { id: lead.id }, data: { lastContactAt: new Date() } });
    mark("leadUpdate");
    inserted.push({ messageId: m.id, lead: { id: lead.id, name: lead.name, assignedToId: lead.assignedToId }, text, receivedAt });
  }
  return inserted;
}

/** Runs one reaction step; a failure is logged and never stops the next step. */
async function step<T>(name: string, orgId: string, messageId: string, fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (e) {
    console.error("[wasi] after-work failed", name, orgId, messageId, e instanceof Error ? e.message : e);
    return undefined;
  }
}

/** Everything that only reacts to a stored message, in the original order. Never throws. */
export async function reactToInbound(orgId: string, n: NewInbound, mark: (step: string) => void = () => {}) {
  const { lead, text, messageId } = n;
  await step("activity", orgId, messageId, () => logActivity({ orgId, leadId: lead.id, type: "WHATSAPP", title: "WhatsApp received", body: text }));
  mark("activity");
  if (lead.assignedToId) {
    const to = lead.assignedToId;
    await step("notify", orgId, messageId, () => notify(orgId, to, `💬 ${lead.name}`, text.slice(0, 140), `/whatsapp?lead=${lead.id}`));
    mark("notify");
  }
  // Flows first: opt-out, reply branches, keyword bots.
  const flowHandled = (await step("flows", orgId, messageId, () => handleInboundForFlows(orgId, lead.id, text, { receivedAt: n.receivedAt }))) ?? false;
  mark("flows");
  await step("trigger", orgId, messageId, () => fireTrigger("WHATSAPP_RECEIVED", { orgId, leadId: lead.id, refKey: `wa-in:${messageId}`, flowHandled }));
  mark("trigger");
}

/** Store, then react, inline. The Wasi webhook instead reacts after answering (see its route). */
export async function processWaChange(orgId: string, v: WaValue) {
  for (const n of await storeWaChange(orgId, v)) await reactToInbound(orgId, n);
}

const wasiReceived = z.object({
  message_id: z.string().min(1).max(200),
  message_type: z.string().max(40).nullish(),
  contact: z.object({ wa_id: z.string().regex(/^\d{6,20}$/), name: z.string().max(200).nullish() }),
  message: z.object({ body: z.string().max(10_000).nullish(), interactive: z.unknown().optional(), media: z.unknown().optional() }).passthrough().nullish(),
});
// Parsed apart: a malformed `media` keeps the message (with its placeholder text) instead of refusing the event.
const wasiMedia = z.object({
  kind: z.string().trim().toLowerCase().min(1).max(40),
  mime_type: z.string().trim().toLowerCase().max(200).nullish(),
  filename: z.string().max(500).nullish(),
  caption: z.string().max(10_000).nullish(),
});
const wasiStatus = z.object({
  message_id: z.string().min(1).max(200).nullish(),
  wasi_message_id: z.string().min(1).max(200).nullish(),
  status: z.string().max(20),
  error: z.object({ message: z.string().max(1000).nullish() }).passthrough().nullish(),
});

/** Title (else id) of a tapped button or list row: a plain string, `{title,id}`, or Meta's `{button_reply|list_reply:{…}}`. */
function tapped(i: unknown): string | undefined {
  if (typeof i === "string") return i || undefined;
  if (!i || typeof i !== "object") return undefined;
  const o = i as Record<string, unknown>;
  for (const k of ["title", "id"]) if (typeof o[k] === "string" && o[k]) return o[k] as string;
  return tapped(o.button_reply) ?? tapped(o.list_reply);
}

/** Maps Wasi's `message.received` / `message.status` data (handover §7) to the pipeline's shape; null when malformed. */
export function fromWasi(event: "message.received" | "message.status", data: unknown): WaValue | null {
  if (event === "message.status") {
    const d = wasiStatus.safeParse(data);
    if (!d.success || !(d.data.message_id || d.data.wasi_message_id)) return null;
    return { statuses: [{ id: d.data.message_id ?? undefined, wasiId: d.data.wasi_message_id ?? undefined, status: d.data.status, errors: d.data.error?.message ? [{ title: d.data.error.message }] : undefined }] };
  }
  const d = wasiReceived.safeParse(data);
  if (!d.success) return null;
  const media = wasiMedia.safeParse(d.data.message?.media);
  // The tapped button's title is the reply text, so nurture keywords and reply branches keep working. A file's caption is its text.
  const text = d.data.message?.body || tapped(d.data.message?.interactive) || (media.success ? media.data.caption : null);
  return {
    contacts: [{ wa_id: d.data.contact.wa_id, profile: d.data.contact.name ? { name: d.data.contact.name } : undefined }],
    messages: [
      {
        id: d.data.message_id,
        from: d.data.contact.wa_id,
        type: d.data.message_type || (media.success ? media.data.kind : "text"),
        text: text ? { body: text } : undefined,
        media: media.success ? { kind: media.data.kind, mimeType: media.data.mime_type || "application/octet-stream", filename: media.data.filename || null } : undefined,
      },
    ],
  };
}
