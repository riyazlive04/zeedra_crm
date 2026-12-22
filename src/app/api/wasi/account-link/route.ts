import { z } from "zod";
import { parseBody, route } from "@/lib/api";
import { db } from "@/lib/db";
import { ApiError } from "@/lib/errors";
import { createAccountLink } from "@/lib/wasi";

const body = z.object({ purpose: z.enum(["facebook_pages", "pay"]) });

/** Settings: a one-time Wasi link (no Wasi login) to connect Facebook Pages or pay. Made per click; never stored. */
export const POST = route("settings:manage", async ({ req, session }) => {
  const { purpose } = await parseBody(req, body);
  const org = await db.organization.findUniqueOrThrow({ where: { id: session.orgId }, select: { wasiApiKeyEnc: true } });
  if (!org.wasiApiKeyEnc) throw new ApiError(400, "Connect WhatsApp above first: Facebook Pages and billing use the same Wasi account.");
  return createAccountLink(session.orgId, purpose);
});
