import { route } from "@/lib/api";
import { db } from "@/lib/db";
import { ApiError, notFound } from "@/lib/errors";
import { isInlineImage } from "@/lib/media-inline";
import { leadScope } from "@/lib/services/leads";
import { statusFromHttp, wasiFetch, WasiKeyError } from "@/lib/wasi";
import { contentLength, mediaPath } from "@/lib/wasi-media";

export const dynamic = "force-dynamic";
export const maxDuration = 300; // a file over 10 MB streams from Wasi for as long as the download takes, up to this
const HEADERS_TIMEOUT_MS = 60_000;

// W8: a customer's file, for users who see the WhatsApp inbox and the lead. The sender's MIME type is never
// trusted: only JPEG/PNG/WebP render inline, everything else downloads as application/octet-stream.

/** Safe for any file system and for the header: no control characters, separators or leading dots. */
function downloadName(kind: string, filename: string | null) {
  const name = (filename ?? "").replace(/[\u0000-\u001f\u007f"\\/:*?<>|]/g, "_").replace(/^[\s.]+/, "").trim().slice(0, 150);
  return name || `whatsapp-${kind.replace(/[^a-z0-9]/g, "") || "file"}`;
}
// RFC 5987 attr-chars: encodeURIComponent leaves ' ( ) * as they are.
const rfc5987 = (s: string) => encodeURIComponent(s).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

function fileHeaders(m: { kind: string; mimeType: string; filename: string | null }, length: number | null): HeadersInit {
  const inline = isInlineImage(m.mimeType);
  return {
    "content-type": inline ? m.mimeType.split(";")[0].trim().toLowerCase() : "application/octet-stream",
    "content-disposition": inline ? "inline" : `attachment; filename*=UTF-8''${rfc5987(downloadName(m.kind, m.filename))}`,
    "x-content-type-options": "nosniff",
    "cache-control": "private, max-age=3600",
    "content-security-policy": "default-src 'none'; sandbox",
    ...(length === null ? {} : { "content-length": String(length) }),
  };
}

export const GET = route<{ id: string }>("whatsapp:send", async ({ session, params }) => {
  const m = await db.whatsAppMedia.findFirst({
    where: { id: params.id, organizationId: session.orgId, message: { lead: leadScope(session) } },
    select: { organizationId: true, kind: true, mimeType: true, filename: true, status: true, data: true, message: { select: { providerId: true } } },
  });
  if (!m) throw notFound("File");
  if (m.status === "stored" && m.data) return new Response(m.data, { headers: fileHeaders(m, m.data.byteLength) });
  if (m.status === "expired") throw new ApiError(410, "File not available any more");
  if (m.status !== "too_large" || !m.message.providerId) throw notFound("File"); // still pending

  // Over the 10 MB cap: streamed from Wasi, never copied. The timeout covers waiting for Wasi's answer only, not the
  // body: a big video may take longer, bounded by maxDuration, and stops when the user cancels.
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new DOMException("Wasi did not answer", "TimeoutError")), HEADERS_TIMEOUT_MS);
  let res: Response;
  try {
    res = await wasiFetch(m.organizationId, "GET", mediaPath(m.message.providerId), { signal: ac.signal });
  } catch (e) {
    throw new ApiError(502, e instanceof WasiKeyError ? e.message : "WhatsApp couldn't be reached. Try again.");
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    const flagged = statusFromHttp(res.status);
    if (flagged) await db.organization.update({ where: { id: m.organizationId }, data: { wasiStatus: flagged } });
    if (res.status === 410) {
      await db.whatsAppMedia.update({ where: { id: params.id }, data: { status: "expired", lastError: "media_expired" } });
      throw new ApiError(410, "File not available any more");
    }
    throw new ApiError(502, flagged ? "Check the WhatsApp connection in Settings." : "WhatsApp couldn't send the file. Try again.");
  }
  return new Response(res.body, { headers: fileHeaders(m, contentLength(res)) });
});
