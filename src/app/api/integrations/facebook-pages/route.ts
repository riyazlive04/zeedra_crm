import { z } from "zod";
import { parseBody, route } from "@/lib/api";
import { audit } from "@/lib/activity";
import { db } from "@/lib/db";
import { ApiError } from "@/lib/errors";
import { connectedPages, pullPastLeads } from "@/lib/services/wasi-pages";

const requireWasi = async (orgId: string) => {
  const org = await db.organization.findUniqueOrThrow({ where: { id: orgId }, select: { wasiApiKeyEnc: true } });
  if (!org.wasiApiKeyEnc) throw new ApiError(400, "Connect WhatsApp above first: Facebook Pages use the same Wasi account.");
};

/** Settings → Integrations: the Facebook Pages connected at Wasi, and how their last pull is going. */
export const GET = route("settings:manage", async ({ session }) => {
  await requireWasi(session.orgId);
  return { pages: await connectedPages(session.orgId) };
});

/** "Pull past leads": starts Wasi's background pull for one Page. */
export const POST = route("settings:manage", async ({ req, session }) => {
  const { pageId } = await parseBody(req, z.object({ pageId: z.string().regex(/^\d{1,30}$/) }));
  await requireWasi(session.orgId);
  await pullPastLeads(session.orgId, pageId);
  await audit({ orgId: session.orgId, userId: session.userId, action: "pull_past_leads", entity: "facebook_page", meta: { pageId } });
  return { started: true };
});
