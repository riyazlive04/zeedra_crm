import "server-only";
import { db } from "./db";
import { createLead } from "./services/leads";
import { fireTrigger } from "./automation/engine";
import { handleInboundForFlows } from "./nurture/engine";
import { logActivity, notify } from "./activity";

/** The `value` of a Meta WhatsApp `messages` webhook change (arrives directly, or forwarded by WASI). */
export interface WaValue {
  metadata?: { phone_number_id?: string };
  contacts?: { profile?: { name?: string }; wa_id?: string }[];
  messages?: { id: string; from: string; type: string; text?: { body?: string }; button?: { text?: string }; interactive?: { button_reply?: { title?: string } } }[];
  statuses?: { id: string; status: string; errors?: { title?: string }[] }[];
}

const STATUS_MAP: Record<string, string> = { sent: "SENT", delivered: "DELIVERED", read: "READ", failed: "FAILED" };
const STATUS_RANK: Record<string, number> = { QUEUED: 0, SENT: 1, DELIVERED: 2, READ: 3, FAILED: 4 };

/** Applies delivery receipts and inbound messages for one organisation. The one inbound pipeline for every transport. */
export async function processWaChange(orgId: string, v: WaValue) {
  for (const s of v.statuses ?? []) {
    const status = STATUS_MAP[s.status];
    if (!status) continue;
    const msg = await db.whatsAppMessage.findUnique({ where: { providerId: s.id } });
    // Receipts can arrive out of order — never downgrade READ to DELIVERED.
    if (msg && msg.organizationId === orgId && (STATUS_RANK[status] ?? 0) > (STATUS_RANK[msg.status] ?? 0))
      await db.whatsAppMessage.update({ where: { id: msg.id }, data: { status, error: s.errors?.[0]?.title ?? msg.error } });
  }

  for (const m of v.messages ?? []) {
    if (await db.whatsAppMessage.findUnique({ where: { providerId: m.id } })) continue; // Meta retries
    const text = m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? `[${m.type} message]`;
    const name = v.contacts?.find((c) => c.wa_id === m.from)?.profile?.name ?? "WhatsApp enquiry";
    const receivedAt = new Date();
    let lead = await db.lead.findFirst({ where: { organizationId: orgId, phone: m.from } });
    if (!lead) {
      const r = await createLead(orgId, { name, phone: m.from, source: "WHATSAPP" });
      lead = r.lead;
    }
    await db.whatsAppMessage.create({
      data: { organizationId: orgId, leadId: lead.id, phone: m.from, direction: "IN", body: text, status: "RECEIVED", providerId: m.id },
    });
    await db.lead.update({ where: { id: lead.id }, data: { lastContactAt: new Date() } });
    await logActivity({ orgId, leadId: lead.id, type: "WHATSAPP", title: "WhatsApp received", body: text });
    if (lead.assignedToId) await notify(orgId, lead.assignedToId, `💬 ${lead.name}`, text.slice(0, 140), `/whatsapp?lead=${lead.id}`);
    // Flows first: opt-out, reply branches, keyword bots. A failure here must not lose the message.
    const flowHandled = await handleInboundForFlows(orgId, lead.id, text, { receivedAt }).catch((e) => {
      console.error("[flows] inbound failed", e);
      return false;
    });
    await fireTrigger("WHATSAPP_RECEIVED", { orgId, leadId: lead.id, refKey: `wa-in:${m.id}`, flowHandled });
  }
}
