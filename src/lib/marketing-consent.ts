import "server-only";
import { db } from "./db";
import { logActivity } from "./activity";
import { CONSENT_METHOD_LABELS, CONSENT_NOTE_MAX, type ConsentMethod } from "./validators";

export type MarketingConsent = "OPTED_IN" | "OPTED_OUT";

/**
 * M1: the one place a lead's marketing consent changes (lead page, flow step, form, STOP/START, Wasi errors).
 * Off is Zeedra-only: Wasi is never told (its API opt-out can't be undone by the team).
 * Returns false when nothing changed (same value and method), so repeats don't fill the timeline.
 */
export async function setMarketingConsent(
  orgId: string,
  leadId: string,
  value: MarketingConsent,
  opts: { method?: ConsentMethod; note?: string | null; actorId?: string | null } = {},
): Promise<boolean> {
  const lead = await db.lead.findFirst({ where: { id: leadId, organizationId: orgId }, select: { marketingConsent: true, marketingConsentMethod: true } });
  if (!lead) return false;
  const method = value === "OPTED_IN" ? (opts.method ?? "other") : null;
  if (lead.marketingConsent === value && lead.marketingConsentMethod === method) return false;
  const note = opts.note?.trim().slice(0, CONSENT_NOTE_MAX) || null;
  await db.lead.update({
    where: { id: leadId },
    data: { marketingConsent: value, marketingConsentMethod: method, marketingConsentNote: note, marketingConsentAt: new Date() },
  });
  await logActivity({
    orgId,
    leadId,
    userId: opts.actorId ?? null,
    type: "WHATSAPP",
    title: value === "OPTED_IN" ? `Marketing messages switched on · ${CONSENT_METHOD_LABELS[method!]}` : "Marketing messages switched off",
    body: note,
  });
  return true;
}
