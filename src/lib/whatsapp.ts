import "server-only";
import crypto from "node:crypto";
import { db } from "./db";
import { renderTemplate, templateVariables } from "./text";
import { logActivity } from "./activity";
import { wasiPost } from "./wasi";

const GRAPH = `https://graph.facebook.com/${process.env.WHATSAPP_API_VERSION || "v23.0"}`;

export interface SendResult {
  id: string;
  status: string;
  error?: string;
  /** Click-to-chat link — used as a manual fallback when the Cloud API is not configured. */
  waLink: string;
}

export function waLink(phone: string, body: string) {
  return `https://wa.me/${phone}?text=${encodeURIComponent(body)}`;
}

interface SendOutcome {
  providerId?: string;
  error?: string;
  code?: number | string;
}

/** Legacy direct mode: the organisation's own token, straight to Meta. */
async function sendViaGraph(phoneNumberId: string, token: string, payload: object): Promise<SendOutcome> {
  try {
    const res = await fetch(`${GRAPH}/${phoneNumberId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", ...payload }),
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await res.json().catch(() => ({}))) as { messages?: { id: string }[]; error?: { message?: string; code?: number } };
    if (res.ok && json.messages?.[0]?.id) return { providerId: json.messages[0].id };
    return { error: json.error?.message ?? `HTTP ${res.status}`, code: json.error?.code };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Network error" };
  }
}

/** Through WASI, which holds the tenant's token. */
async function sendViaWasi(orgId: string, messageId: string, payload: object): Promise<SendOutcome> {
  try {
    const r = await wasiPost<{ providerId?: string }>(`/v1/tenants/${encodeURIComponent(orgId)}/messages`, payload, { "idempotency-key": messageId });
    if (r.ok && r.data.providerId) return { providerId: r.data.providerId };
    return { error: r.data.error ?? `WhatsApp service answered HTTP ${r.status}`, code: r.data.code };
  } catch (e) {
    return { error: `WhatsApp service unavailable: ${e instanceof Error ? e.message : "network error"}` };
  }
}

/**
 * Sends a WhatsApp message via the Meta Cloud API, through WASI or (legacy) the organisation's own token.
 * - If the template has an approved Meta template name, sends a template message (works outside the 24h window).
 * - Otherwise sends a free-form text (valid inside the 24h customer-service window).
 * - If the tenant has not connected WhatsApp, the message is recorded as SIMULATED with a wa.me link.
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
  /** Up to 3 quick-reply buttons (interactive message — valid inside the 24h service window). */
  buttons?: string[];
  /** Nurture analytics tags. */
  flowId?: string | null;
  flowNodeId?: string | null;
  broadcastId?: string | null;
}): Promise<SendResult> {
  const org = await db.organization.findUniqueOrThrow({
    where: { id: opts.orgId },
    select: { waProvider: true, waPhoneNumberId: true, waAccessToken: true },
  });

  let body = opts.body ?? "";
  let metaTemplate: { name: string; language: string; params: string[] } | null = null;
  if (opts.templateKey) {
    const t = await db.messageTemplate.findUnique({
      where: { organizationId_key: { organizationId: opts.orgId, key: opts.templateKey } },
    });
    if (!t || !t.active) throw new Error(`Template "${opts.templateKey}" not found or inactive`);
    body = renderTemplate(t.body, opts.vars ?? {});
    if (t.metaTemplateName) {
      metaTemplate = {
        name: t.metaTemplateName,
        language: t.language,
        params: templateVariables(t.body).map((v) => String(opts.vars?.[v] ?? "-")),
      };
    }
  }
  if (!body.trim()) throw new Error("Message body is empty");
  const buttons = (opts.buttons ?? []).map((b) => b.trim()).filter(Boolean).slice(0, 3);
  // Stored/fallback text lists the options so they also work as a plain wa.me message.
  const storedBody = buttons.length && !metaTemplate ? `${body}\n\n${buttons.map((b, i) => `${i + 1}. ${b}`).join("\n")}` : body;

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

  let status = "SIMULATED";
  let error: string | undefined;
  let providerId: string | undefined;

  const usesWasi = org.waProvider === "WASI";
  if (usesWasi || (org.waPhoneNumberId && org.waAccessToken)) {
    const payload = metaTemplate
      ? {
          to: opts.phone,
          type: "template",
          template: {
            name: metaTemplate.name,
            language: { code: metaTemplate.language },
            components: metaTemplate.params.length
              ? [{ type: "body", parameters: metaTemplate.params.map((text) => ({ type: "text", text })) }]
              : [],
          },
        }
      : buttons.length
        ? {
            to: opts.phone,
            type: "interactive",
            interactive: {
              type: "button",
              body: { text: body.slice(0, 1024) },
              action: { buttons: buttons.map((title, i) => ({ type: "reply", reply: { id: `b${i}`, title: title.slice(0, 20) } })) },
            },
          }
        : { to: opts.phone, type: "text", text: { preview_url: true, body } };
    // The CRM message id is WASI's Idempotency-Key, so a retried request can never send twice.
    const r = usesWasi ? await sendViaWasi(opts.orgId, msg.id, payload) : await sendViaGraph(org.waPhoneNumberId!, org.waAccessToken!, payload);
    status = r.providerId ? "SENT" : "FAILED";
    providerId = r.providerId;
    error = r.code === 131047 ? "Outside the 24-hour window. Please use an approved Meta template for this message." : r.error;
  }

  await db.whatsAppMessage.update({ where: { id: msg.id }, data: { status, providerId, error } });
  if (opts.leadId) {
    await db.lead.update({ where: { id: opts.leadId }, data: { lastContactAt: new Date() } });
    await logActivity({
      orgId: opts.orgId,
      leadId: opts.leadId,
      userId: opts.userId,
      type: "WHATSAPP",
      title: `${opts.automated ? "Auto " : ""}WhatsApp ${status === "FAILED" ? "failed" : "sent"}${opts.templateKey ? ` · ${opts.templateKey}` : ""}`,
      body: error ? `${storedBody}\n\nError: ${error}` : storedBody,
    });
  }
  return { id: msg.id, status, error, waLink: waLink(opts.phone, storedBody) };
}

/** Verifies Meta's X-Hub-Signature-256 header when WHATSAPP_APP_SECRET is configured. */
export function verifyMetaSignature(rawBody: string, header: string | null): boolean {
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (!secret) return true;
  if (!header?.startsWith("sha256=")) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(header.slice(7));
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
