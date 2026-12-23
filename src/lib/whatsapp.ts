import "server-only";
import { db } from "./db";
import { renderTemplate, templateVariables } from "./text";
import { missingTemplateValues } from "./template-vars";
import { logActivity } from "./activity";
import { WasiKeyError, statusFromHttp, wasiRequest } from "./wasi";
import { templateBlockedReason } from "./wasi-templates";
import { ApiError } from "./errors";
import { setMarketingConsent } from "./marketing-consent";

export interface SendResult {
  id: string;
  status: string;
  error?: string;
  /** WhatsApp was busy (429) and did not accept the message: the only failure that is safe to send again automatically. */
  busy?: true;
  /** Click-to-chat link: a manual fallback when the message wasn't (or couldn't be) sent through Wasi. */
  waLink: string;
}

export function waLink(phone: string, body: string) {
  return `https://wa.me/${phone}?text=${encodeURIComponent(body)}`;
}

const RECONNECT = "WhatsApp needs to be reconnected. Reconnect it in Settings → Integrations.";
const PAYMENT = "Your WhatsApp plan needs payment. Pay it in your WhatsApp service account, then try again.";
const WINDOW_CLOSED = "Outside the 24-hour window. Please use an approved Meta template for this message.";
const BUSY = "WhatsApp is busy. Try again shortly.";
const UNREACHABLE = "The WhatsApp service could not be reached.";
const CONSENT_REQUIRED = "No marketing opt-in is recorded for this lead. Switch on Marketing messages on the lead (WhatsApp tab), or ask an owner or admin to enable Marketing consent in Settings → Integrations.";
const OPTED_OUT_AT_WA = "This customer opted out of marketing messages at WhatsApp. Only they can undo it, by replying START.";
export const MARKETING_OFF = "Marketing messages are switched off for this lead.";
const MAX_RETRY_WAIT_MS = 10_000;

// Wasi allows 300 requests/min per tenant key (answers §2.2): at most 5 sends a second per organisation,
// so one tenant's broadcast never slows another. Per server instance, not across instances.
const PACE_MS = 200;
const nextSlot = new Map<string, number>();
function paceSlot(orgId: string): Promise<void> {
  const now = Date.now();
  const at = Math.max(now, nextSlot.get(orgId) ?? 0);
  nextSlot.set(orgId, at + PACE_MS);
  return at > now ? new Promise((r) => setTimeout(r, at - now)) : Promise.resolve();
}

/** How long a 429 asks us to wait: Retry-After (seconds), else X-RateLimit-Reset (epoch seconds). Null when unusable. */
function resetWaitMs(headers: Headers): number | null {
  const num = (h: string | null) => (h !== null && h.trim() !== "" && Number.isFinite(Number(h)) && Number(h) >= 0 ? Number(h) : null);
  const after = num(headers.get("retry-after"));
  if (after !== null) return after * 1000;
  const reset = num(headers.get("x-ratelimit-reset"));
  return reset === null ? null : Math.max(0, reset * 1000 - Date.now());
}

type OrgFlag = "reconnect_needed" | "payment_needed";
interface Outcome {
  status: "SENT" | "QUEUED" | "FAILED" | "SIMULATED";
  providerId?: string;
  wasiMessageId?: string;
  error?: string;
  orgFlag?: OrgFlag;
  busy?: true;
  /** Wasi contact_opted_out: the lead is switched off in Zeedra too. */
  optedOut?: boolean;
}
const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);

/** POST /api/v1/messages with the tenant's own key (handover §6). Never resends a message Wasi accepted. */
async function sendViaWasi(orgId: string, payload: object): Promise<Outcome> {
  for (let attempt = 0; ; attempt++) {
    await paceSlot(orgId);
    let r: Awaited<ReturnType<typeof wasiRequest>>;
    try {
      r = await wasiRequest(orgId, "POST", "/api/v1/messages", payload);
    } catch (e) {
      if (e instanceof WasiKeyError) return { status: "FAILED", error: RECONNECT, orgFlag: "reconnect_needed" };
      return { status: "FAILED", error: UNREACHABLE };
    }
    const data = (r.data ?? {}) as { id?: unknown; status?: unknown; meta_message_id?: unknown; error?: { code?: unknown; message?: unknown } };
    if (r.ok) {
      // 201 = sent (meta_message_id matches status webhooks); 202 = queued by Wasi, it sends it later.
      const queued = r.status === 202 || data.status === "pending";
      return { status: queued ? "QUEUED" : "SENT", providerId: str(data.meta_message_id), wasiMessageId: str(data.id) };
    }
    if (r.status === 429) {
      const wait = resetWaitMs(r.headers);
      if (attempt === 0 && wait !== null && wait <= MAX_RETRY_WAIT_MS) {
        await new Promise((res) => setTimeout(res, wait));
        continue;
      }
      return { status: "FAILED", error: BUSY, busy: true };
    }
    const code = str(data.error?.code);
    const flag = statusFromHttp(r.status) ?? (r.status === 409 && code === "whatsapp_not_connected" ? "reconnect_needed" : null);
    if (flag) return { status: "FAILED", error: flag === "payment_needed" ? PAYMENT : RECONNECT, orgFlag: flag };
    if (code === "session_window_closed") return { status: "FAILED", error: WINDOW_CLOSED };
    if (code === "consent_required") return { status: "FAILED", error: CONSENT_REQUIRED };
    if (code === "contact_opted_out") return { status: "FAILED", error: OPTED_OUT_AT_WA, optedOut: true };
    return { status: "FAILED", error: str(data.error?.message)?.slice(0, 500) ?? `WhatsApp send failed (HTTP ${r.status}).` };
  }
}

/**
 * Sends a WhatsApp message through the organisation's Wasi connection.
 * - If the template has an approved Meta template name, sends a template message (works outside the 24h window).
 * - Otherwise sends free text, or reply buttons (valid inside the 24h customer-service window).
 * - Connection cancelled or unpaid: FAILED with the reason, without calling Wasi.
 * - Never connected: recorded as SIMULATED with a wa.me link.
 */
export async function sendWhatsApp(opts: {
  orgId: string;
  phone: string;
  body?: string;
  templateKey?: string;
  vars?: Record<string, string | number | null | undefined>;
  leadId?: string | null;
  userId?: string | null;
  automated?: boolean;
  /** false: leave the lead's lastContactAt alone (default true). */
  countsAsContact?: boolean;
  /** Up to 3 quick-reply buttons (interactive message — valid inside the 24h service window). */
  buttons?: string[];
  /** Nurture analytics tags. */
  flowId?: string | null;
  flowNodeId?: string | null;
  broadcastId?: string | null;
}): Promise<SendResult> {
  const org = await db.organization.findUniqueOrThrow({ where: { id: opts.orgId }, select: { wasiStatus: true } });

  let body = opts.body ?? "";
  let metaTemplate: { name: string; params: Record<string, string> } | null = null;
  let templateParts: { header: string | null; footer: string | null; buttons: string[] } | null = null;
  let optIn: { method: string; note?: string } | null = null;
  if (opts.templateKey) {
    const t = await db.messageTemplate.findUnique({
      where: { organizationId_key: { organizationId: opts.orgId, key: opts.templateKey } },
    });
    if (!t || !t.active) throw new Error(`Template "${opts.templateKey}" not found or inactive`);
    // Paused or disabled first: no value would make it sendable.
    const blocked = templateBlockedReason(t);
    if (blocked) throw new ApiError(400, blocked);
    // M1: switched off in Zeedra → no Marketing template (Utility and chat still go). Switched on → Wasi records it with the send.
    const consent = opts.leadId
      ? await db.lead.findFirst({ where: { id: opts.leadId, organizationId: opts.orgId }, select: { marketingConsent: true, marketingConsentMethod: true, marketingConsentNote: true } })
      : null;
    if (consent?.marketingConsent === "OPTED_OUT" && t.category === "MARKETING") throw new ApiError(400, MARKETING_OFF);
    if (consent?.marketingConsent === "OPTED_IN" && consent.marketingConsentMethod)
      optIn = { method: consent.marketingConsentMethod, ...(consent.marketingConsentNote ? { note: consent.marketingConsentNote } : {}) };
    // T2: every variable needs a real value; a "-" stand-in would mislead the customer.
    const missing = missingTemplateValues(t.body, opts.vars ?? {});
    if (missing.length) throw new ApiError(400, `Template "${t.key}" needs a value for ${missing.map((v) => `{{${v}}}`).join(", ")}`);
    body = renderTemplate(t.body, opts.vars ?? {});
    if (t.metaTemplateName && t.wasiStatus === "approved") {
      metaTemplate = {
        name: t.metaTemplateName,
        // Wasi needs every named parameter; Meta refuses newlines and long space runs in them (an address typed on two lines).
        params: Object.fromEntries(templateVariables(t.body).map((v) => [v, String(opts.vars?.[v]).replace(/\s+/g, " ").trim()])),
      };
    }
    templateParts = { header: t.headerType === "TEXT" ? t.headerText : null, footer: t.footer, buttons: Array.isArray(t.buttons) ? (t.buttons as { text?: unknown }[]).map((b) => String(b?.text ?? "")).filter(Boolean) : [] };
  }
  if (!body.trim()) throw new Error("Message body is empty");
  const buttons = (opts.buttons ?? []).map((b) => b.trim()).filter(Boolean).slice(0, 3);
  // Stored/fallback text lists the options so they also work as a plain wa.me message.
  const storedBody = templateParts
    ? // T2: the thread shows the template as the customer saw it: header, body, footer and its buttons.
      [templateParts.header && `*${templateParts.header}*`, body, templateParts.footer, templateParts.buttons.map((b) => `[${b}]`).join(" ")].filter(Boolean).join("\n\n")
    : buttons.length ? `${body}\n\n${buttons.map((b, i) => `${i + 1}. ${b}`).join("\n")}` : body;

  const msg = await db.whatsAppMessage.create({
    data: {
      organizationId: opts.orgId,
      leadId: opts.leadId ?? null,
      phone: opts.phone,
      direction: "OUT",
      body: storedBody,
      templateKey: opts.templateKey ?? null,
      status: "QUEUED",
      automated: opts.automated ?? false,
      sentById: opts.userId ?? null,
      flowId: opts.flowId ?? null,
      flowNodeId: opts.flowNodeId ?? null,
      broadcastId: opts.broadcastId ?? null,
    },
  });

  let r: Outcome;
  if (org.wasiStatus === "connected") {
    const payload = metaTemplate
      ? { to: opts.phone, type: "template", template: metaTemplate.name, params: metaTemplate.params, ...(optIn ? { optIn } : {}) }
      : buttons.length
        ? { to: opts.phone, type: "interactive", body: body.slice(0, 1024), // Cut by characters, not UTF-16 units (no split emoji); Meta refuses duplicate titles.
          buttons: [...new Set(buttons.map((t) => Array.from(t).slice(0, 20).join("")))].map((title, i) => ({ id: `b${i}`, title })) }
        : { to: opts.phone, type: "text", body };
    r = await sendViaWasi(opts.orgId, payload);
    // Flip once: only a connection still marked connected changes, so the UI shows Reconnect / Payment needed.
    if (r.orgFlag) await db.organization.updateMany({ where: { id: opts.orgId, wasiStatus: "connected" }, data: { wasiStatus: r.orgFlag } });
  } else if (org.wasiStatus) {
    r = { status: "FAILED", error: org.wasiStatus === "payment_needed" ? PAYMENT : RECONNECT };
  } else {
    r = { status: "SIMULATED" };
  }
  const { status, error } = r;

  await db.whatsAppMessage.update({ where: { id: msg.id }, data: { status, providerId: r.providerId, wasiMessageId: r.wasiMessageId, error } });
  if (r.optedOut && opts.leadId) await setMarketingConsent(opts.orgId, opts.leadId, "OPTED_OUT", { note: "Opted out at WhatsApp" });
  if (opts.leadId) {
    if (opts.countsAsContact !== false) await db.lead.update({ where: { id: opts.leadId }, data: { lastContactAt: new Date() } });
    await logActivity({
      orgId: opts.orgId,
      leadId: opts.leadId,
      userId: opts.userId,
      type: "WHATSAPP",
      title: `${opts.automated ? "Auto " : ""}WhatsApp ${status === "FAILED" ? "failed" : "sent"}${opts.templateKey ? ` · ${opts.templateKey}` : ""}`,
      body: error ? `${storedBody}\n\nError: ${error}` : storedBody,
    });
  }
  return { id: msg.id, status, error, busy: r.busy, waLink: waLink(opts.phone, storedBody) };
}
