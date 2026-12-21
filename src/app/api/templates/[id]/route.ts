import { route, parseBody } from "@/lib/api";
import { db } from "@/lib/db";
import { ApiError } from "@/lib/errors";
import { deleteWasiTemplate, httpFor, submitTemplate, toWasiName } from "@/lib/wasi-templates";
import { assertSubmittable, notConnected, templateSchema } from "../schema";

type P = { id: string };

/**
 * For an organisation on Wasi: a submitted template whose text changed goes back to Meta review (PUT) before it
 * is saved, so Zeedra never holds text WhatsApp doesn't have; a template not yet submitted is submitted (retry).
 */
export const PATCH = route<P>("templates:manage", async ({ req, session, params }) => {
  const body = await parseBody(req, templateSchema.omit({ key: true }).partial());
  const t = await db.messageTemplate.findFirst({ where: { id: params.id, organizationId: session.orgId } });
  if (!t) throw new ApiError(404, "Template not found");
  const org = await db.organization.findUniqueOrThrow({ where: { id: session.orgId }, select: { wasiStatus: true } });
  if (!org.wasiStatus) return db.messageTemplate.update({ where: { id: t.id }, data: body });

  const next = { ...t, ...body, metaTemplateName: body.metaTemplateName === undefined ? t.metaTemplateName : body.metaTemplateName };
  if (t.wasiTemplateId && (next.category !== t.category || next.language !== t.language || toWasiName(next.metaTemplateName || t.key) !== t.metaTemplateName))
    throw new ApiError(400, "WhatsApp doesn't allow changing the category, language or WhatsApp name of a submitted template. Create a new template instead.");
  const bodyChanged = next.body !== t.body;
  const willSubmit = org.wasiStatus === "connected" && (t.wasiTemplateId ? bodyChanged : next.active);
  // An old template with variables Zeedra can't fill can still be renamed or deactivated.
  if (bodyChanged || (next.metaTemplateName ?? null) !== t.metaTemplateName || willSubmit) assertSubmittable(next.body, next.metaTemplateName || t.key);

  if (t.wasiTemplateId && bodyChanged) {
    if (org.wasiStatus !== "connected") throw new ApiError(409, "WhatsApp needs attention in Settings, Integrations, before this template's text can change.");
    const r = await submitTemplate(session.orgId, { ...t, body: next.body });
    if (r.error) throw new ApiError(r.template.wasiStatus === "missing" ? 409 : 400, r.error);
    return db.messageTemplate.update({ where: { id: t.id }, data: body });
  }
  const saved = await db.messageTemplate.update({ where: { id: t.id }, data: body });
  if (saved.wasiTemplateId || !saved.active) return saved;
  if (org.wasiStatus !== "connected") return { ...saved, wasiError: notConnected };
  const r = await submitTemplate(session.orgId, saved);
  return r.error ? { ...r.template, wasiError: r.error } : r.template;
});

export const DELETE = route<P>("templates:manage", async ({ session, params }) => {
  const t = await db.messageTemplate.findFirst({ where: { id: params.id, organizationId: session.orgId } });
  if (!t) throw new ApiError(404, "Template not found");
  const rules = await db.automationRule.findMany({ where: { organizationId: session.orgId }, select: { name: true, actions: true } });
  const using = rules.filter((r) => JSON.stringify(r.actions).includes(`"templateKey":"${t.key}"`));
  if (using.length) throw new ApiError(409, `Used by automation: ${using.map((r) => r.name).join(", ")}. Deactivate instead.`);
  const org = await db.organization.findUniqueOrThrow({ where: { id: session.orgId }, select: { wasiStatus: true } });
  // Removed from WhatsApp first: if Wasi refuses, nothing is deleted. Deleting only here would bring it back on the next sync.
  if (t.wasiTemplateId && org.wasiStatus && org.wasiStatus !== "connected")
    throw new ApiError(409, "This template is in WhatsApp. Fix the WhatsApp connection in Settings, Integrations, before deleting it, or deactivate it instead.");
  if (org.wasiStatus === "connected") {
    const failed = await deleteWasiTemplate(session.orgId, t);
    if (failed && !failed.ok) throw new ApiError(httpFor(failed.status), failed.error);
  }
  await db.messageTemplate.delete({ where: { id: t.id } });
  return { ok: true };
});
