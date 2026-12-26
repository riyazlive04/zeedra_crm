import "server-only";
import crypto from "node:crypto";
import { after } from "next/server";
import { Prisma, type LeadStage, type MetaConversionEvent } from "@prisma/client";
import { audit } from "./activity";
import { db } from "./db";
import { ApiError } from "./errors";
import { open, seal, secretBoxConfigured } from "./secret-box";
import { humanize } from "./text";

// Meta Conversions API: reports the stages a Facebook/Instagram form lead reaches to the tenant's own
// dataset, with the tenant's own token (build-docs/features/meta-capi.md). Only Meta's lead id, the
// stage and the time leave Zeedra. queueConversion writes a row; sendConversions delivers it after the
// response, and /api/cron/run retries what is left.

const GRAPH = "https://graph.facebook.com/v27.0";
const TIMEOUT_MS = 10_000;
const BATCH = 100;
const LEASE_MS = 5 * 60_000;
const MAX_AGE_MS = 7 * 24 * 3600_000 - 3600_000; // Meta takes events up to 7 days old; one hour of margin

export const isMetaLeadId = (v: string | null | undefined): v is string => Boolean(v && /^\d{15,20}$/.test(v));

/** Records that a Meta form lead reached a stage. Never throws: reporting must not break a stage change. */
export async function queueConversion(orgId: string, leadId: string, stage: LeadStage): Promise<void> {
  try {
    const org = await db.organization.findUnique({ where: { id: orgId }, select: { metaCapiTokenEnc: true } });
    if (!org?.metaCapiTokenEnc) return;
    const form = await db.metaLead.findFirst({
      where: { organizationId: orgId, leadId, metaLeadgenId: { not: null } },
      orderBy: { submittedAt: "desc" },
      select: { metaLeadgenId: true, submittedAt: true },
    });
    if (!form?.metaLeadgenId) return;
    // Meta drops an event that isn't later than the form submission.
    const eventTime = new Date(Math.max(Date.now(), form.submittedAt.getTime() + 1000));
    await db.metaConversionEvent.create({ data: { organizationId: orgId, leadId, stage, metaLeadgenId: form.metaLeadgenId, eventTime } });
    after(() => sendConversions(orgId).catch((e) => console.error("[capi] send failed", orgId, e instanceof Error ? e.message : e)));
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return; // this stage was already reported
    console.error("[capi] event not queued", orgId, leadId, e instanceof Error ? e.message : e);
  }
}

type Result = { kind: "ok" } | { kind: "token" | "dataset" | "retry" } | { kind: "invalid"; message: string };
type Event = Pick<MetaConversionEvent, "id" | "metaLeadgenId" | "eventTime"> & { name: string };

async function post(datasetId: string, token: string, events: Event[], testCode?: string): Promise<Result> {
  const body = JSON.stringify({
    data: events.map((e) => ({
      event_name: e.name,
      event_time: Math.floor(e.eventTime.getTime() / 1000),
      event_id: e.id,
      action_source: "system_generated",
      user_data: { lead_id: e.metaLeadgenId },
      custom_data: { event_source: "crm", lead_event_source: "Zeedra" },
    })),
    ...(testCode ? { test_event_code: testCode } : {}),
    access_token: token,
  }).replace(/"lead_id":"(\d+)"/g, '"lead_id":$1'); // Meta wants a number, but these are too long for a JS number
  let res: Response;
  let data: { error?: { code?: number; error_subcode?: number; is_transient?: boolean; message?: string; error_user_msg?: string } } | null;
  try {
    res = await fetch(`${GRAPH}/${datasetId}/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    data = await res.json().catch(() => null);
  } catch {
    return { kind: "retry" };
  }
  if (res.ok) return { kind: "ok" };
  const err = data?.error ?? {};
  if (err.code === 190 || res.status === 401) return { kind: "token" };
  // 10/200-299: the token has no access to this dataset. 100/33: the dataset doesn't exist or isn't visible to it.
  if (err.code === 10 || (err.code && err.code >= 200 && err.code < 300) || (err.code === 100 && err.error_subcode === 33) || res.status === 404) return { kind: "dataset" };
  const throttled = err.code !== undefined && ([1, 2, 4, 17, 32, 341, 613].includes(err.code) || err.code >= 80000);
  if (res.status !== 400 || err.is_transient || throttled || !data?.error) return { kind: "retry" };
  return { kind: "invalid", message: (err.error_user_msg || err.message || "Meta refused the event").replaceAll(token, "…").slice(0, 300) };
}

/** Sends one organisation's waiting events. Safe to run twice at once: each row is claimed by one sender. */
export async function sendConversions(orgId: string, deadline = Infinity): Promise<number> {
  const now = new Date();
  await db.metaConversionEvent.updateMany({
    where: { organizationId: orgId, status: "pending", eventTime: { lt: new Date(now.getTime() - MAX_AGE_MS) } },
    data: { status: "expired" },
  });
  let sent = 0;
  while (Date.now() < deadline) {
    const org = await db.organization.findUnique({ where: { id: orgId }, select: { metaDatasetId: true, metaCapiTokenEnc: true, metaCapiError: true } });
    if (!org?.metaDatasetId || !org.metaCapiTokenEnc || org.metaCapiError) break;
    const token = open(org.metaCapiTokenEnc);

    const due = { status: "pending", nextTryAt: { lte: new Date() } };
    const ids = (await db.metaConversionEvent.findMany({ where: { organizationId: orgId, ...due }, orderBy: { eventTime: "asc" }, take: BATCH, select: { id: true } })).map((e) => e.id);
    if (!ids.length) break;
    const claim = crypto.randomUUID();
    // The lease frees the rows if this sender dies.
    await db.metaConversionEvent.updateMany({ where: { id: { in: ids }, ...due }, data: { claim, attempts: { increment: 1 }, nextTryAt: new Date(Date.now() + LEASE_MS) } });
    const rows = await db.metaConversionEvent.findMany({ where: { claim }, orderBy: { eventTime: "asc" } });
    if (!rows.length) break; // another sender has them

    const settle = (batch: typeof rows, data: Prisma.MetaConversionEventUpdateManyMutationInput) =>
      db.metaConversionEvent.updateMany({ where: { id: { in: batch.map((r) => r.id) }, claim }, data: { claim: null, ...data } });
    const send = async (batch: typeof rows): Promise<"next" | "stop"> => {
      const r = await post(org.metaDatasetId!, token, batch.map((e) => ({ ...e, name: humanize(e.stage) })));
      if (r.kind === "ok") {
        sent += (await settle(batch, { status: "sent", sentAt: new Date(), error: null })).count;
        return "next";
      }
      if (r.kind === "invalid") {
        // Meta discards the whole batch for one bad event, so find it by sending them one at a time.
        if (batch.length === 1) await settle(batch, { status: "failed", error: r.message });
        else
          for (let i = 0; i < batch.length; i++) {
            // Out of time or refused: free the rest for the next run.
            if (Date.now() >= deadline || (await send([batch[i]])) === "stop") {
              await settle(batch.slice(i), { nextTryAt: new Date() });
              return "stop";
            }
          }
        return "next";
      }
      if (r.kind === "retry") {
        const minutes = Math.min(2 ** Math.max(...batch.map((e) => e.attempts)), 360);
        await settle(batch, { nextTryAt: new Date(Date.now() + minutes * 60_000) });
        return "stop";
      }
      // Pause until the tenant fixes it, unless they reconnected while this was being sent.
      await db.organization.updateMany({ where: { id: orgId, metaCapiTokenEnc: org.metaCapiTokenEnc }, data: { metaCapiError: r.kind } });
      await settle(batch, { nextTryAt: new Date() });
      return "stop";
    };
    if ((await send(rows)) === "stop") break;
  }
  return sent;
}

/** Scheduler: every organisation with waiting events; one failing doesn't stop the others. */
export async function sendAllConversions(deadline = Infinity) {
  const orgs = await db.metaConversionEvent.findMany({ where: { status: "pending" }, distinct: ["organizationId"], select: { organizationId: true } });
  let conversionsSent = 0;
  for (const o of orgs) {
    if (Date.now() >= deadline) break;
    try {
      conversionsSent += await sendConversions(o.organizationId, deadline);
    } catch (e) {
      console.error("[capi] send failed", o.organizationId, e instanceof Error ? e.message : e);
    }
  }
  return { conversionsSent };
}

export async function connectCapi(orgId: string, userId: string, datasetId: string, token: string) {
  if (!secretBoxConfigured()) throw new ApiError(503, "This server can't store the token safely yet. Please contact support.");
  await db.organization.update({ where: { id: orgId }, data: { metaDatasetId: datasetId, metaCapiTokenEnc: seal(token), metaCapiError: null } });
  await db.metaConversionEvent.updateMany({ where: { organizationId: orgId, status: "pending" }, data: { nextTryAt: new Date() } });
  await audit({ orgId, userId, action: "connect", entity: "meta_capi", meta: { datasetId } });
  after(() => sendConversions(orgId).catch((e) => console.error("[capi] send failed", orgId, e instanceof Error ? e.message : e)));
}

export async function disconnectCapi(orgId: string, userId: string) {
  await db.organization.update({ where: { id: orgId }, data: { metaDatasetId: null, metaCapiTokenEnc: null, metaCapiError: null } });
  await db.metaConversionEvent.deleteMany({ where: { organizationId: orgId, status: "pending" } });
  await audit({ orgId, userId, action: "disconnect", entity: "meta_capi" });
}

/** Sends one "Zeedra Test" event for the newest form lead, visible under Events Manager → Test events. */
export async function testCapi(orgId: string, testCode: string) {
  const org = await db.organization.findUniqueOrThrow({ where: { id: orgId }, select: { metaDatasetId: true, metaCapiTokenEnc: true } });
  if (!org.metaDatasetId || !org.metaCapiTokenEnc) throw new ApiError(400, "Connect your dataset first.");
  const form = await db.metaLead.findFirst({ where: { organizationId: orgId, metaLeadgenId: { not: null } }, orderBy: { submittedAt: "desc" }, select: { metaLeadgenId: true } });
  if (!form?.metaLeadgenId) throw new ApiError(400, "Meta only accepts a test for a real lead. Submit one of your Facebook lead forms first, then try again.");
  const r = await post(org.metaDatasetId, open(org.metaCapiTokenEnc), [{ id: crypto.randomUUID(), metaLeadgenId: form.metaLeadgenId, eventTime: new Date(), name: "Zeedra Test" }], testCode);
  if (r.kind === "retry") throw new ApiError(502, "Facebook could not be reached. Try again in a few minutes.");
  if (r.kind === "invalid") throw new ApiError(400, `Facebook refused the test: ${r.message}`);
  await db.organization.updateMany({ where: { id: orgId, metaCapiTokenEnc: org.metaCapiTokenEnc }, data: { metaCapiError: r.kind === "ok" ? null : r.kind } });
  if (r.kind !== "ok") throw new ApiError(400, CAPI_ERROR[r.kind]);
}

const CAPI_ERROR: Record<"token" | "dataset", string> = {
  token: "Facebook no longer accepts this access token. Generate a new one in Events Manager and connect again.",
  dataset: "This access token can't send to this dataset. Check the dataset ID, and generate the token inside that dataset.",
};

/** What Settings shows. Never includes the token. */
export async function metaCapiView(org: { id: string; metaDatasetId: string | null; metaCapiTokenEnc: string | null; metaCapiError: string | null }) {
  const where = { organizationId: org.id };
  const [sent, waiting, last, refused] = await Promise.all([
    db.metaConversionEvent.count({ where: { ...where, status: "sent" } }),
    db.metaConversionEvent.count({ where: { ...where, status: "pending" } }),
    db.metaConversionEvent.findFirst({ where: { ...where, status: "sent" }, orderBy: { sentAt: "desc" }, select: { sentAt: true } }),
    db.metaConversionEvent.findMany({ where: { ...where, status: { in: ["failed", "expired"] } }, orderBy: { createdAt: "desc" }, take: 5, select: { stage: true, createdAt: true, error: true } }),
  ]);
  return {
    connected: Boolean(org.metaCapiTokenEnc),
    datasetId: org.metaDatasetId,
    error: org.metaCapiError ? CAPI_ERROR[org.metaCapiError === "token" ? "token" : "dataset"] : null,
    sent,
    waiting,
    lastSentAt: last?.sentAt?.toISOString() ?? null,
    refused: refused.map((e) => ({ stage: humanize(e.stage), at: e.createdAt.toISOString(), error: e.error ?? "Not sent within Meta's 7-day limit" })),
  };
}
export type MetaCapiView = Awaited<ReturnType<typeof metaCapiView>>;
