import { route } from "@/lib/api";
import { db } from "@/lib/db";
import { refreshAccount } from "@/lib/wasi";
import { whatsappView } from "@/lib/wa-connection";

/** Settings card: refreshes number name, quality and status from Wasi, then returns what the card shows. */
export const GET = route("settings:manage", async ({ session }) => {
  const before = await db.organization.findUniqueOrThrow({ where: { id: session.orgId }, select: { wasiStatus: true } });
  if (before.wasiStatus) await refreshAccount(session.orgId);
  return whatsappView(await db.organization.findUniqueOrThrow({ where: { id: session.orgId } }));
});
