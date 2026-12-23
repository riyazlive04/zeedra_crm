import { after } from "next/server";
import { z } from "zod";
import { route, parseBody } from "@/lib/api";
import { db } from "@/lib/db";
import { ApiError } from "@/lib/errors";
import { RETRY_BATCH, advanceRun, claimFailedRuns } from "@/lib/nurture/engine";

export const maxDuration = 300;
const BUDGET_MS = 200_000;

const schema = z.object({ runIds: z.array(z.string()).min(1).max(RETRY_BATCH).optional() });

/**
 * Sends failed messages again, from the step that failed. One run answers with its result. Several run after the response;
 * any not reached in time stay due for the scheduler.
 */
export const POST = route<{ id: string }>("automations:manage", async ({ req, session, params }) => {
  const flow = await db.flow.findFirst({ where: { id: params.id, organizationId: session.orgId }, select: { id: true } });
  if (!flow) throw new ApiError(404, "Flow not found");
  const { runIds } = await parseBody(req, schema);
  const claimed = await claimFailedRuns(session.orgId, flow.id, runIds);
  if (runIds?.length === 1) {
    if (!claimed.length) throw new ApiError(409, "This lead can't be retried: it was already retried or is in the flow again. Refresh the list.");
    await advanceRun(claimed[0]);
    const run = await db.flowRun.findUniqueOrThrow({ where: { id: claimed[0] }, select: { status: true, stopReason: true, nextRunAt: true, currentNodeId: true } });
    return { retried: 1, run };
  }
  after(async () => {
    const until = Date.now() + BUDGET_MS;
    for (const id of claimed) {
      if (Date.now() > until) break;
      await advanceRun(id).catch((e) => console.error("[flow] retry failed", id, e instanceof Error ? e.message : e));
    }
  });
  return { retried: claimed.length };
});
