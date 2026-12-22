import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { route, parseBody } from "@/lib/api";
import { db } from "@/lib/db";
import { ApiError } from "@/lib/errors";
import { sanitizeGraph, validateFlow, type FlowGraph } from "@/lib/nurture/types";
import { parseGraph, stopRunsOnMissingSteps } from "@/lib/nurture/engine";
import { assertTemplateValues } from "@/lib/wasi-templates";

type P = { id: string };

async function getFlow(orgId: string, id: string) {
  const f = await db.flow.findFirst({ where: { id, organizationId: orgId } });
  if (!f) throw new ApiError(404, "Flow not found");
  return f;
}

export const GET = route<P>(null, async ({ session, params }) => getFlow(session.orgId, params.id));

const patchSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(500).nullable().optional(),
  active: z.boolean().optional(),
  graph: z.object({ nodes: z.array(z.any()).max(200), edges: z.array(z.any()).max(400) }).optional(),
  settings: z
    .object({
      stopOnReply: z.boolean(),
      stopStages: z.array(z.string()),
      quietStart: z.number().int().min(0).max(23),
      quietEnd: z.number().int().min(0).max(23),
      reentry: z.boolean(),
    })
    .optional(),
});

export const PATCH = route<P>("automations:manage", async ({ req, session, params }) => {
  const flow = await getFlow(session.orgId, params.id);
  const input = await parseBody(req, patchSchema);
  // Never store links to steps or reply options that no longer exist.
  const graph: FlowGraph = input.graph ? sanitizeGraph(input.graph as FlowGraph) : parseGraph(flow.graph);
  if (input.active ?? flow.active) {
    const issues = validateFlow(graph);
    if (issues.length) throw new ApiError(400, `Fix before activating: ${issues.join("; ")}`);
  }
  // Templates referenced by message nodes must exist in this org.
  // T3: and, once the flow runs, each template's own variables need their fixed value (a draft may still be missing them).
  const steps = graph.nodes.flatMap((n) => (n.data.kind === "message" && n.data.templateKey ? [{ templateKey: n.data.templateKey, params: n.data.params }] : []));
  await assertTemplateValues(session.orgId, steps, "A message step uses a template that no longer exists", { values: input.active ?? flow.active });
  const updated = await db.flow.update({
    where: { id: flow.id },
    data: {
      name: input.name,
      description: input.description,
      active: input.active,
      graph: input.graph ? (graph as unknown as Prisma.InputJsonValue) : undefined,
      settings: input.settings as unknown as Prisma.InputJsonValue | undefined,
    },
  });
  // Leads sitting on a step that was just deleted leave the flow instead of getting stuck.
  const removedRuns = input.graph ? await stopRunsOnMissingSteps(flow.id, graph) : 0;
  return { ...updated, removedRuns };
});

export const DELETE = route<P>("automations:manage", async ({ session, params }) => {
  const flow = await getFlow(session.orgId, params.id);
  await db.flow.delete({ where: { id: flow.id } });
  return { ok: true };
});
