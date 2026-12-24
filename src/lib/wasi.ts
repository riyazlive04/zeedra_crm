import "server-only";
import crypto from "node:crypto";
import { z } from "zod";
import { db } from "./db";
import { open, seal, secretBoxConfigured } from "./secret-box";
import { audit } from "./activity";
import { ApiError } from "./errors";

// Wasi (https://wasi.sirahagents.com) is the WhatsApp gateway; contract in build-docs/wasi-handover.md.
// Connecting: startConnect → tenant on Wasi (popup) → GET /api/wasi/callback → completeConnect.
// These two functions are the only place that changes when Wasi offers a fully in-Zeedra flow.

const STATE_TTL_MS = 15 * 60_000;
const base = () => (process.env.WASI_URL || "https://wasi.sirahagents.com").replace(/\/+$/, "");
const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

export const wasiConnectConfigured = () => Boolean(process.env.WASI_PARTNER_SECRET && process.env.WASI_REDIRECT_URI && process.env.APP_URL && secretBoxConfigured());

/** Where Wasi posts this tenant's events (W3). Must be https on the host registered with Wasi. */
export const wasiWebhookUrl = (orgId: string) => `${process.env.APP_URL!.replace(/\/+$/, "")}/api/webhooks/wasi/${orgId}`;

/** Creates a one-time state and returns the Wasi page the tenant opens. */
export async function startConnect(orgId: string, userId: string): Promise<string> {
  const state = crypto.randomBytes(32).toString("base64url");
  const now = new Date();
  await db.wasiConnectState.deleteMany({ where: { expiresAt: { lt: now } } });
  await db.wasiConnectState.create({ data: { id: sha256(state), organizationId: orgId, userId, expiresAt: new Date(now.getTime() + STATE_TTL_MS) } });
  const url = new URL(`${base()}/marketing/signup.html`);
  url.searchParams.set("partner", process.env.WASI_PARTNER_ID || "zeedra");
  url.searchParams.set("redirect_uri", process.env.WASI_REDIRECT_URI!);
  url.searchParams.set("state", state);
  return url.toString();
}

export type ConnectResult =
  | { ok: true; phoneNumber: string | null }
  | { ok: false; reason: "invalid_state" | "denied" | "expired_code" | "config" | "unavailable" };

const tokenResponse = z.object({
  clientId: z.string().min(1).max(100),
  apiKey: z.string().min(1).max(500),
  webhookSecret: z.string().min(1).max(500),
  phoneNumber: z.string().max(40).nullish(),
  displayName: z.string().max(200).nullish(),
  qualityRating: z.string().max(20).nullish(),
});

/** Handles Wasi's redirect back: checks state, exchanges the code server-side, stores the tenant's credentials encrypted. */
export async function completeConnect(params: { state: string | null; code: string | null; error: string | null }): Promise<ConnectResult> {
  if (!params.state) return { ok: false, reason: "invalid_state" };
  const id = sha256(params.state);
  const row = await db.wasiConnectState.findUnique({ where: { id } });
  // Single use: only the request that deletes the row may continue.
  const claimed = row ? (await db.wasiConnectState.deleteMany({ where: { id } })).count === 1 : false;
  if (!row || !claimed || row.expiresAt < new Date()) return { ok: false, reason: "invalid_state" };

  if (params.error) return { ok: false, reason: "denied" };
  if (!params.code) return { ok: false, reason: "invalid_state" };
  if (!wasiConnectConfigured()) return { ok: false, reason: "config" };

  let res: Response;
  try {
    res = await fetch(`${base()}/api/partner/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        partner: process.env.WASI_PARTNER_ID || "zeedra",
        secret: process.env.WASI_PARTNER_SECRET,
        code: params.code,
        redirect_uri: process.env.WASI_REDIRECT_URI,
        webhook_url: wasiWebhookUrl(row.organizationId),
      }),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    console.error("[wasi] token exchange unreachable", e instanceof Error ? e.message : e);
    return { ok: false, reason: "unavailable" };
  }

  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const code = (json as { error?: unknown } | null)?.error;
    console.error("[wasi] token exchange refused", res.status, typeof code === "string" ? code : "");
    // The code is never retried: a reused code cancels the key it gave out.
    return { ok: false, reason: code === "invalid_grant" ? "expired_code" : res.status >= 500 ? "unavailable" : "config" };
  }
  const t = tokenResponse.safeParse(json);
  if (!t.success) {
    console.error("[wasi] token exchange: unexpected response shape");
    return { ok: false, reason: "unavailable" };
  }

  // Reconnecting overwrites both: Wasi has already cancelled the old key.
  await db.organization.update({
    where: { id: row.organizationId },
    data: {
      wasiClientId: t.data.clientId,
      wasiApiKeyEnc: seal(t.data.apiKey),
      wasiWebhookSecretEnc: seal(t.data.webhookSecret),
      wasiPhoneNumber: t.data.phoneNumber ?? null,
      wasiDisplayName: t.data.displayName ?? null,
      wasiQualityRating: t.data.qualityRating ?? null,
      wasiStatus: "connected",
      wasiConnectedAt: new Date(),
      wasiAccountNotice: null,
      wasiAccountNoticeAt: null,
      wasiLeadsCursor: null, // a cursor from another Wasi account would skip leads; de-duplication makes restarting safe
    },
  });
  await audit({ orgId: row.organizationId, userId: row.userId, action: "connect", entity: "whatsapp", meta: { phoneNumber: t.data.phoneNumber ?? null } });
  // W5: existing templates get their real approval status (and the account's templates come in). Never fails the connect.
  try {
    const { syncTemplates } = await import("./wasi-templates"); // lazy: wasi-templates imports this module
    const s = await syncTemplates(row.organizationId);
    if ("error" in s) console.error("[wasi] template sync after connect failed", s.status);
  } catch (e) {
    console.error("[wasi] template sync after connect failed", e instanceof Error ? e.message : "unknown error");
  }
  return { ok: true, phoneNumber: t.data.phoneNumber ?? null };
}

/** Cancels the tenant's key at Wasi, then forgets the stored credentials. */
export async function disconnect(orgId: string, userId: string): Promise<{ revoked: boolean }> {
  // Cancel the key at Wasi first (answers §3 #4); Wasi then also removes Zeedra's webhook from the account.
  // If Wasi can't be reached we still forget the key and tell the admin to disconnect in Wasi too.
  const org = await db.organization.findUniqueOrThrow({ where: { id: orgId }, select: { wasiApiKeyEnc: true } });
  let revoked = !org.wasiApiKeyEnc;
  if (org.wasiApiKeyEnc && process.env.WASI_PARTNER_SECRET) {
    try {
      const res = await fetch(`${base()}/api/partner/revoke`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ partner: process.env.WASI_PARTNER_ID || "zeedra", secret: process.env.WASI_PARTNER_SECRET, api_key: open(org.wasiApiKeyEnc) }),
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
      revoked = res.ok;
      if (!res.ok) console.error("[wasi] revoke refused", res.status);
    } catch (e) {
      console.error("[wasi] revoke failed", e instanceof Error ? e.name : "error");
    }
  }
  await db.organization.update({
    where: { id: orgId },
    data: { wasiClientId: null, wasiApiKeyEnc: null, wasiWebhookSecretEnc: null, wasiPhoneNumber: null, wasiDisplayName: null, wasiQualityRating: null, wasiStatus: null, wasiConnectedAt: null, wasiAccountNotice: null, wasiAccountNoticeAt: null, wasiLeadsCursor: null },
  });
  await audit({ orgId, userId, action: "disconnect", entity: "whatsapp", meta: { revoked } });
  return { revoked };
}

/** The tenant has no stored key, or it can't be decrypted (DATA_ENCRYPTION_KEY changed): only reconnecting fixes it. */
export class WasiKeyError extends Error {}

/** Calls Wasi's API with the tenant's key and returns the raw Response (W8: files are not JSON). Throws WasiKeyError for a missing or unreadable key; network errors and timeouts throw as-is. */
export async function wasiFetch(orgId: string, method: "GET" | "POST" | "PUT" | "DELETE", path: string, opts: { body?: unknown; timeoutMs?: number; signal?: AbortSignal } = {}) {
  const org = await db.organization.findUniqueOrThrow({ where: { id: orgId }, select: { wasiApiKeyEnc: true } });
  if (!org.wasiApiKeyEnc) throw new WasiKeyError("WhatsApp is not connected");
  let apiKey: string;
  try {
    apiKey = open(org.wasiApiKeyEnc);
  } catch {
    throw new WasiKeyError("The stored WhatsApp key can't be read. Reconnect WhatsApp.");
  }
  // FormData (a template's header file) goes as multipart: fetch sets its content type, and the upload gets longer.
  const form = opts.body instanceof FormData;
  return fetch(`${base()}${path}`, {
    method,
    headers: { authorization: `Bearer ${apiKey}`, ...(opts.body === undefined || form ? {} : { "content-type": "application/json" }) },
    body: opts.body === undefined ? undefined : form ? (opts.body as FormData) : JSON.stringify(opts.body),
    redirect: "error",
    signal: opts.signal ?? AbortSignal.timeout(opts.timeoutMs ?? (form ? 60_000 : 15_000)),
  });
}

/** Calls Wasi's JSON API with the tenant's key (a FormData body is sent as multipart). Throws like wasiFetch. */
export async function wasiRequest(orgId: string, method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown) {
  const res = await wasiFetch(orgId, method, path, { body });
  const data: unknown = res.status === 204 ? null : await res.json().catch(() => null);
  return { status: res.status, ok: res.ok, data, headers: res.headers };
}

/** Wasi's 401 = key cancelled (disconnected or reconnected elsewhere); 402 = plan unpaid or suspended. */
export function statusFromHttp(status: number): "reconnect_needed" | "payment_needed" | null {
  return status === 401 ? "reconnect_needed" : status === 402 ? "payment_needed" : null;
}

// Wasi's plan dates: ISO time, null, or absent (absent = leave the stored value; unreadable = null).
const planDate = z.unknown().transform((v) => {
  const d = typeof v === "string" ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
});
const accountResponse = z
  .object({ connected: z.boolean().optional(), display_name: z.string().nullish(), quality_rating: z.string().nullish(), trial_ends_at: planDate.optional(), paid_until: planDate.optional() })
  .passthrough();

/** Refreshes name, quality and status from GET /api/v1/account. Network trouble leaves the stored state unchanged. */
export async function refreshAccount(orgId: string) {
  let r: Awaited<ReturnType<typeof wasiRequest>>;
  try {
    r = await wasiRequest(orgId, "GET", "/api/v1/account");
  } catch (e) {
    if (e instanceof WasiKeyError) await db.organization.update({ where: { id: orgId }, data: { wasiStatus: "reconnect_needed" } });
    return; // network trouble: keep the stored state
  }
  const flagged = statusFromHttp(r.status);
  if (flagged) {
    await db.organization.update({ where: { id: orgId }, data: { wasiStatus: flagged } });
    return;
  }
  const a = accountResponse.safeParse(r.data);
  if (!r.ok || !a.success) return;
  await db.organization.update({
    where: { id: orgId },
    data: {
      wasiStatus: a.data.connected === false ? "reconnect_needed" : "connected",
      ...(a.data.display_name !== undefined ? { wasiDisplayName: a.data.display_name } : {}),
      ...(a.data.quality_rating !== undefined ? { wasiQualityRating: a.data.quality_rating } : {}),
      ...("trial_ends_at" in a.data ? { wasiTrialEndsAt: a.data.trial_ends_at } : {}),
      ...("paid_until" in a.data ? { wasiPaidUntil: a.data.paid_until } : {}),
    },
  });
}

/**
 * Scheduler: re-checks every usable or payment-blocked tenant with Wasi, blocked ones first, so paying unblocks sends
 * and the lead catch-up within one run (not only when someone opens Settings), and plan dates stay current.
 * refreshAccount never throws for Wasi trouble; tenants not reached by the deadline wait for the next run.
 */
export async function refreshWasiAccounts(deadline: number) {
  const orgs = await db.organization.findMany({ where: { wasiStatus: { in: ["payment_needed", "connected"] } }, select: { id: true, wasiStatus: true } });
  orgs.sort((a, b) => Number(b.wasiStatus === "payment_needed") - Number(a.wasiStatus === "payment_needed"));
  let checked = 0;
  for (const o of orgs) {
    if (Date.now() >= deadline) break;
    try {
      await refreshAccount(o.id);
      checked++;
    } catch (e) {
      console.error("[wasi] account check failed", o.id, e instanceof Error ? e.message : e);
    }
  }
  return { wasiAccountsChecked: checked, wasiAccountsDeferred: orgs.length - checked };
}

export type AccountLinkPurpose = "facebook_pages" | "pay";
const accountLink = z.object({ url: z.string().url().startsWith("https://"), expires_at: z.string().nullish() });
export const WASI_UNREACHABLE = "Wasi could not be reached. Try again in a few minutes.";
const LINK_ERRORS: Record<string, string> = {
  social_not_enabled: "Facebook leads aren't switched on for this account yet. Contact support.",
  lead_ads_unavailable: "Connecting Facebook Pages isn't available right now. Try later.",
  no_plan: "Your WhatsApp account has no plan yet. Contact support.",
};
const FLAGGED_MESSAGE = {
  reconnect_needed: "Wasi no longer accepts this connection. Reconnect WhatsApp above.",
  payment_needed: "Your WhatsApp plan needs payment. Use Pay now in the WhatsApp card above.",
} as const;

/** Stores a cancelled key or unpaid plan, and returns the error to show (409, never 401: the client reads that as "log in again"). */
export async function flagAccount(orgId: string, status: keyof typeof FLAGGED_MESSAGE) {
  await db.organization.update({ where: { id: orgId }, data: { wasiStatus: status } });
  return new ApiError(409, FLAGGED_MESSAGE[status]);
}

/**
 * A one-time Wasi page for this tenant that needs no Wasi login (developers page, "Account links"): connect
 * Facebook Pages, or pay. Single-use, 30 minutes; the token is in the url's # fragment, so the url is passed on
 * unchanged. Never stored or logged. Failures throw an ApiError with a message for the tenant (never 401: the
 * client reads that as "log in again").
 */
export async function createAccountLink(orgId: string, purpose: AccountLinkPurpose): Promise<{ url: string; expiresAt: string | null }> {
  let r: Awaited<ReturnType<typeof wasiRequest>>;
  try {
    r = await wasiRequest(orgId, "POST", "/api/v1/account/links", { purpose });
  } catch (e) {
    if (e instanceof WasiKeyError) throw await flagAccount(orgId, "reconnect_needed");
    console.error("[wasi] account link unreachable", orgId, purpose, e instanceof Error ? e.name : "error");
    throw new ApiError(502, WASI_UNREACHABLE);
  }
  const flagged = statusFromHttp(r.status);
  if (flagged) throw await flagAccount(orgId, flagged);
  const code = (r.data as { error?: { code?: unknown } } | null)?.error?.code;
  if (!r.ok && typeof code === "string" && LINK_ERRORS[code]) throw new ApiError(r.status === 403 ? 403 : 409, LINK_ERRORS[code]);
  const link = accountLink.safeParse(r.data);
  if (!r.ok || !link.success) {
    console.error("[wasi] account link failed", orgId, purpose, r.status, typeof code === "string" ? code : "");
    throw new ApiError(502, WASI_UNREACHABLE);
  }
  return { url: link.data.url, expiresAt: link.data.expires_at ?? null };
}

const orgConsent = z.object({
  marketing_consent: z.object({
    confirmed: z.boolean(),
    confirmed_at: z.string().nullish(),
    statement: z.object({ version: z.string().min(1), text: z.string().trim().min(1) }),
  }),
});
export interface OrgMarketingConsent {
  confirmed: boolean;
  confirmedAt: string | null;
  /** The legal text the business accepts. Shown exactly as Wasi returns it, never hardcoded. */
  statement: { version: string; text: string };
}
const CONSENT_ERRORS: Record<string, string> = {
  statement_outdated: "The wording has changed. Read the new text and confirm again.",
  partner_key_required: "This WhatsApp connection can't change marketing consent. Reconnect WhatsApp, then try again.",
};

/**
 * M4: the business-wide marketing consent, which lives only at Wasi (build-docs/features/marketing-consent-org.md).
 * Without `change` it is read; with it, confirmed or withdrawn. An unexpected answer throws: it never reads as confirmed.
 */
export async function orgMarketingConsent(
  orgId: string,
  change?: ({ confirmed: true; statementVersion: string } | { confirmed: false }) & { confirmedBy: string; userId: string },
): Promise<OrgMarketingConsent> {
  let r: Awaited<ReturnType<typeof wasiRequest>>;
  try {
    r = change
      ? await wasiRequest(orgId, "PUT", "/api/v1/account/marketing-consent", {
          confirmed: change.confirmed,
          confirmed_by: change.confirmedBy,
          ...(change.confirmed ? { statement_version: change.statementVersion } : {}),
        })
      : await wasiRequest(orgId, "GET", "/api/v1/account");
  } catch (e) {
    if (e instanceof WasiKeyError) throw await flagAccount(orgId, "reconnect_needed");
    console.error("[wasi] marketing consent unreachable", orgId, e instanceof Error ? e.name : "error");
    throw new ApiError(502, WASI_UNREACHABLE);
  }
  const flagged = statusFromHttp(r.status);
  if (flagged) throw await flagAccount(orgId, flagged);
  const code = (r.data as { error?: { code?: unknown } } | null)?.error?.code;
  if (!r.ok && typeof code === "string" && CONSENT_ERRORS[code]) throw new ApiError(409, CONSENT_ERRORS[code]);
  // Wasi accepted the change: recorded even if the answer below can't be read.
  if (r.ok && change)
    await audit({
      orgId,
      userId: change.userId,
      action: change.confirmed ? "confirm" : "withdraw",
      entity: "marketing_consent",
      meta: { by: change.confirmedBy, ...(change.confirmed ? { statementVersion: change.statementVersion } : {}) },
    });
  const parsed = orgConsent.safeParse(r.data);
  if (!r.ok || !parsed.success) {
    console.error("[wasi] marketing consent failed", orgId, r.status, typeof code === "string" ? code : "");
    throw new ApiError(502, WASI_UNREACHABLE);
  }
  const c = parsed.data.marketing_consent;
  return { confirmed: c.confirmed, confirmedAt: c.confirmed_at ?? null, statement: c.statement };
}
