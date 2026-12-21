import { route } from "@/lib/api";
import { db } from "@/lib/db";
import { getLeadForSession } from "@/lib/services/leads";

export const GET = route<{ id: string }>(null, async ({ session, params }) => {
  const lead = await getLeadForSession(session, params.id);
  return db.whatsAppMessage.findMany({
    where: { organizationId: session.orgId, leadId: lead.id },
    orderBy: { createdAt: "asc" },
    take: 300,
    // W8: file details only, never the bytes (served by /api/whatsapp/media/[id]).
    include: { media: { select: { id: true, kind: true, mimeType: true, filename: true, status: true, attempts: true } } },
  });
});
