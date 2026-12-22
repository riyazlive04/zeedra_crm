import { route } from "@/lib/api";
import { db } from "@/lib/db";
import { notFound } from "@/lib/errors";

export const dynamic = "force-dynamic";

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "video/mp4": "mp4", "application/pdf": "pdf" };

/** A template's stored header file, for the editor. Images show inline; anything else downloads. Never cached. */
export const GET = route<{ id: string }>("templates:manage", async ({ session, params }) => {
  const t = await db.messageTemplate.findFirst({ where: { id: params.id, organizationId: session.orgId }, select: { headerMediaData: true, headerMediaMime: true } });
  if (!t?.headerMediaData || !t.headerMediaMime) throw notFound("Header file");
  const inline = t.headerMediaMime === "image/jpeg" || t.headerMediaMime === "image/png";
  return new Response(t.headerMediaData, {
    headers: {
      "content-type": t.headerMediaMime,
      "content-disposition": inline ? "inline" : `attachment; filename="header.${EXT[t.headerMediaMime] ?? "bin"}"`,
      "content-length": String(t.headerMediaData.byteLength),
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
      "content-security-policy": "default-src 'none'; sandbox",
    },
  });
});
