import { route } from "@/lib/api";
import { db } from "@/lib/db";
import { ApiError } from "@/lib/errors";
import { httpFor, syncTemplates } from "@/lib/wasi-templates";

/** "Sync from WhatsApp": statuses, plus templates the tenant already has in WhatsApp Manager. */
export const POST = route("templates:manage", async ({ session }) => {
  const org = await db.organization.findUniqueOrThrow({ where: { id: session.orgId }, select: { wasiStatus: true } });
  if (org.wasiStatus !== "connected") throw new ApiError(409, "Connect WhatsApp in Settings, Integrations, first.");
  const r = await syncTemplates(session.orgId);
  if ("error" in r) throw new ApiError(httpFor(r.status), r.error);
  return r;
});
