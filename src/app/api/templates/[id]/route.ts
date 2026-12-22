import { route } from "@/lib/api";
import { db } from "@/lib/db";
import { ApiError } from "@/lib/errors";
import { deleteWasiTemplate, httpFor, notifyUnfilledSteps, publicTemplate, submitTemplate, toWasiName } from "@/lib/wasi-templates";
import { assertContent, assertWasiName, contentChanged, contentData, nextContent, notConnected, readTemplateRequest, templateSchema } from "../schema";

type P = { id: string };

export const maxDuration = 60; // a header file goes on to Wasi in the same request

/**
 * JSON, or multipart with a header file. For an organisation on Wasi: a submitted template whose content changed goes
 * back to Meta review (PUT, with the header file again) before it is saved, so Zeedra never holds a template WhatsApp
 * doesn't have; a template not yet submitted is submitted (retry). `headerType` NONE or TEXT clears the stored file and link.
 */
export const PATCH = route<P>("templates:manage", async ({ req, session, params }) => {
  const { input, file } = await readTemplateRequest(req, templateSchema.omit({ key: true }).partial());
  const t = await db.messageTemplate.findFirst({ where: { id: params.id, organizationId: session.orgId } });
  if (!t) throw new ApiError(404, "Template not found");
  const content = nextContent(t, input, file);
  const changed = contentChanged(t, content);
  const save = async () => {
    const saved = await db.messageTemplate.update({ where: { id: t.id }, data });
    if (saved.body !== t.body) await notifyUnfilledSteps(session.orgId, saved);
    return saved;
  };
  const data = { name: input.name, category: input.category, metaTemplateName: input.metaTemplateName, language: input.language, active: input.active, ...contentData(content, t) };
  const org = await db.organization.findUniqueOrThrow({ where: { id: session.orgId }, select: { wasiStatus: true } });
  if (!org.wasiStatus) {
    if (changed) assertContent(content, { wasi: false });
    return publicTemplate(await save());
  }

  const next = {
    ...t, ...content,
    name: input.name ?? t.name, category: input.category ?? t.category, language: input.language ?? t.language, active: input.active ?? t.active,
    metaTemplateName: input.metaTemplateName === undefined ? t.metaTemplateName : input.metaTemplateName,
  };
  if (t.wasiTemplateId && (next.category !== t.category || next.language !== t.language || toWasiName(next.metaTemplateName || t.key) !== t.metaTemplateName))
    throw new ApiError(400, "WhatsApp doesn't allow changing the category, language or WhatsApp name of a submitted template. Create a new template instead.");
  const willSubmit = org.wasiStatus === "connected" && (t.wasiTemplateId ? changed : next.active);
  // An old template with variables Zeedra can't fill can still be renamed or deactivated.
  if (changed || willSubmit) assertContent(content, { wasi: true });
  if (changed || (next.metaTemplateName ?? null) !== t.metaTemplateName || willSubmit) assertWasiName(next.metaTemplateName || t.key);

  if (t.wasiTemplateId && changed) {
    if (org.wasiStatus !== "connected") throw new ApiError(409, "WhatsApp needs attention in Settings, Integrations, before this template's content can change.");
    const r = await submitTemplate(session.orgId, next, t);
    if (r.error) throw new ApiError(r.template.wasiStatus === "missing" ? 409 : 400, r.error);
    const saved = publicTemplate(await save());
    return r.warning ? { ...saved, wasiWarning: r.warning } : saved;
  }
  const saved = await save();
  if (saved.wasiTemplateId || !saved.active) return publicTemplate(saved);
  if (org.wasiStatus !== "connected") return { ...publicTemplate(saved), wasiError: notConnected };
  const r = await submitTemplate(session.orgId, saved);
  return r.error ? { ...publicTemplate(r.template), wasiError: r.error } : publicTemplate(r.template);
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
