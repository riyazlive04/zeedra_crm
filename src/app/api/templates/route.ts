import { route, parseBody } from "@/lib/api";
import { db } from "@/lib/db";
import { ApiError } from "@/lib/errors";
import { submitTemplate } from "@/lib/wasi-templates";
import { assertSubmittable, notConnected, templateSchema } from "./schema";

export const GET = route(null, async ({ session }) =>
  db.messageTemplate.findMany({ where: { organizationId: session.orgId }, orderBy: { name: "asc" } }),
);

/** Saves the template; for an organisation on Wasi it is then submitted to WhatsApp. A failed submit keeps it (not submitted) with `wasiError`. */
export const POST = route("templates:manage", async ({ req, session }) => {
  const body = await parseBody(req, templateSchema);
  if (await db.messageTemplate.findUnique({ where: { organizationId_key: { organizationId: session.orgId, key: body.key } } }))
    throw new ApiError(409, "A template with this key already exists");
  const org = await db.organization.findUniqueOrThrow({ where: { id: session.orgId }, select: { wasiStatus: true } });
  if (org.wasiStatus) assertSubmittable(body.body, body.metaTemplateName || body.key);
  const t = await db.messageTemplate.create({ data: { ...body, organizationId: session.orgId } });
  if (!org.wasiStatus || !t.active) return t;
  if (org.wasiStatus !== "connected") return { ...t, wasiError: notConnected };
  const r = await submitTemplate(session.orgId, t);
  return r.error ? { ...r.template, wasiError: r.error } : r.template;
});
