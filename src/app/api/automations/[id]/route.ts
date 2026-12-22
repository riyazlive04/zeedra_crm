import type { Prisma } from "@prisma/client";
import { route, parseBody } from "@/lib/api";
import { db } from "@/lib/db";
import { ApiError } from "@/lib/errors";
import { assertTemplateValues } from "@/lib/wasi-templates";
import { ruleSchema } from "../schema";

type P = { id: string };

export const PATCH = route<P>("automations:manage", async ({ req, session, params }) => {
  const body = await parseBody(req, ruleSchema.partial());
  const rule = await db.automationRule.findFirst({ where: { id: params.id, organizationId: session.orgId } });
  if (!rule) throw new ApiError(404, "Automation not found");
  if (body.actions)
    await assertTemplateValues(session.orgId, body.actions.flatMap((a) => (a.type === "SEND_WHATSAPP" ? [{ templateKey: a.templateKey, params: a.params }] : [])), "One of the selected WhatsApp templates does not exist");
  return db.automationRule.update({
    where: { id: rule.id },
    data: {
      ...body,
      conditions: body.conditions as unknown as Prisma.InputJsonValue | undefined,
      actions: body.actions as unknown as Prisma.InputJsonValue | undefined,
    },
  });
});

export const DELETE = route<P>("automations:manage", async ({ session, params }) => {
  const rule = await db.automationRule.findFirst({ where: { id: params.id, organizationId: session.orgId } });
  if (!rule) throw new ApiError(404, "Automation not found");
  await db.automationRule.delete({ where: { id: rule.id } });
  return { ok: true };
});
