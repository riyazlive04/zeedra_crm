import { route } from "@/lib/api";
import { db } from "@/lib/db";
import { ApiError } from "@/lib/errors";
import { importWasiLeads } from "@/lib/services/wasi-leads";

/** Settings → Integrations → Facebook & Instagram leads → "Check for missed leads" (catch-up from Wasi). `more` = call again. */
export const maxDuration = 300;
const BUDGET_MS = 60_000;

export const POST = route("settings:manage", async ({ session }) => {
  const org = await db.organization.findUniqueOrThrow({ where: { id: session.orgId }, select: { wasiApiKeyEnc: true } });
  if (!org.wasiApiKeyEnc) throw new ApiError(400, "Connect WhatsApp through Wasi first: Facebook leads come through the same Wasi account.");
  return importWasiLeads(session.orgId, Date.now() + BUDGET_MS);
});
