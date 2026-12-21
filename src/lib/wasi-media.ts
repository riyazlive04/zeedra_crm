import "server-only";
import { db } from "./db";
import { statusFromHttp, wasiFetch, WasiKeyError } from "./wasi";

// W8 (build-docs/features/wasi-media.md): customers' photos, voice notes and documents.
// The webhook stores the message and a `pending` WhatsAppMedia row, then tries one quick download;
// the cron retries the rest. Files over 10 MB are not copied (`too_large`): the media route streams them from Wasi.

export const MEDIA_MAX_BYTES = 10 * 1024 * 1024;
export const MEDIA_RETRY_LIMIT = 10;
const KEEP_MS = 30 * 24 * 3600_000; // WhatsApp keeps files about 30 days
const WEBHOOK_TIMEOUT_MS = 5_000; // Wasi waits 10 s for the webhook

export type MediaOutcome = "stored" | "too_large" | "expired" | "failed" | "pending" | "blocked" | "skipped";

export const mediaPath = (providerId: string) => `/api/v1/messages/${encodeURIComponent(providerId)}/media`;

export function contentLength(res: Response): number | null {
  const n = Number(res.headers.get("content-length") ?? NaN);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/** The body, or null when it is over `max` bytes: Content-Length is checked first, otherwise the stream is cut off past the cap. */
export async function readCapped(res: Response, max = MEDIA_MAX_BYTES): Promise<Uint8Array<ArrayBuffer> | null> {
  if ((contentLength(res) ?? 0) > max) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/** One download attempt for a `pending` row. Network trouble, 404 and 502 stay pending (failed after the retry limit); 410 = expired. */
export async function downloadMedia(id: string, timeoutMs: number): Promise<MediaOutcome> {
  const row = await db.whatsAppMedia.findUnique({ where: { id }, select: { organizationId: true, status: true, attempts: true, message: { select: { providerId: true } } } });
  if (!row || row.status !== "pending" || !row.message.providerId) return "skipped";
  const orgId = row.organizationId;
  const save = async (status: MediaOutcome, data: { data?: Uint8Array<ArrayBuffer>; size?: number | null; attempts?: number; lastError?: string | null } = {}) => {
    await db.whatsAppMedia.update({ where: { id }, data: { status, ...data } });
    return status;
  };
  const retryLater = (lastError: string) => save(row.attempts + 1 >= MEDIA_RETRY_LIMIT ? "failed" : "pending", { attempts: row.attempts + 1, lastError });
  // 401/402: the account needs the admin, not more retries. Attempts are not spent; the cron resumes once it is connected again.
  const blocked = async (wasiStatus: string, lastError: string) => {
    await db.organization.update({ where: { id: orgId }, data: { wasiStatus } });
    await save("pending", { lastError });
    return "blocked" as const;
  };

  let res: Response;
  try {
    res = await wasiFetch(orgId, "GET", mediaPath(row.message.providerId), { timeoutMs });
  } catch (e) {
    if (e instanceof WasiKeyError) return blocked("reconnect_needed", "no_key");
    return retryLater(e instanceof Error ? e.name : "network_error"); // TimeoutError, TypeError (unreachable) …
  }
  const flagged = statusFromHttp(res.status);
  if (flagged || !res.ok) await res.body?.cancel().catch(() => {});
  if (flagged) return blocked(flagged, `http_${res.status}`);
  if (res.status === 410) return save("expired", { lastError: "media_expired" });
  if (!res.ok) return retryLater(`http_${res.status}`); // 404 media_not_found, 502 media_download_failed, 429, 5xx

  let bytes: Uint8Array<ArrayBuffer> | null;
  try {
    bytes = await readCapped(res);
  } catch (e) {
    return retryLater(e instanceof Error ? e.name : "read_error"); // cut off mid-file (timeout)
  }
  if (!bytes) return save("too_large", { size: contentLength(res), lastError: null });
  return save("stored", { data: bytes, size: bytes.byteLength, lastError: null });
}

/** Webhook: one quick try for a new message's file. Never throws: the message is already stored and the cron retries. */
export async function fetchInboundMedia(orgId: string, providerId: string) {
  try {
    const row = await db.whatsAppMedia.findFirst({ where: { organizationId: orgId, message: { providerId } }, select: { id: true } });
    if (row) await downloadMedia(row.id, WEBHOOK_TIMEOUT_MS);
  } catch (e) {
    console.error("[wasi] media download failed", orgId, e instanceof Error ? e.name : "error");
  }
}

/** Cron: retries pending files (each org on its own; stops at the deadline). Files past WhatsApp's ~30 days are marked expired. */
export async function retryPendingMedia(deadline = Infinity) {
  const since = new Date(Date.now() - KEEP_MS);
  await db.whatsAppMedia.updateMany({ where: { status: "pending", createdAt: { lt: since } }, data: { status: "expired" } });
  const rows = await db.whatsAppMedia.findMany({
    where: { status: "pending", attempts: { lt: MEDIA_RETRY_LIMIT }, createdAt: { gte: since }, organization: { wasiStatus: "connected" } },
    select: { id: true, organizationId: true },
    orderBy: { createdAt: "asc" },
    take: 200,
  });
  const blockedOrgs = new Set<string>();
  let stored = 0;
  let failed = 0;
  let deferred = 0;
  for (const r of rows) {
    const left = deadline - Date.now();
    if (left < 1_000) {
      deferred++;
      continue;
    }
    if (blockedOrgs.has(r.organizationId)) continue;
    try {
      const out = await downloadMedia(r.id, Math.min(30_000, left));
      if (out === "stored") stored++;
      if (out === "blocked") blockedOrgs.add(r.organizationId);
    } catch (e) {
      failed++;
      console.error("[wasi] media retry failed", r.organizationId, e instanceof Error ? e.message : "error");
    }
  }
  return { wasiMediaRetried: rows.length, wasiMediaStored: stored, wasiMediaFailed: failed, wasiMediaDeferred: deferred };
}
