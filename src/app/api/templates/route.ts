import { route } from "@/lib/api";
import { db } from "@/lib/db";
import { ApiError } from "@/lib/errors";
import { publicTemplate, submitTemplate } from "@/lib/wasi-templates";
import { templateKeyFromName } from "@/lib/text";
import { assertContent, assertWasiName, contentData, EMPTY_CONTENT, nextContent, notConnected, readTemplateRequest, templateSchema } from "./schema";

export const maxDuration = 60; // a header file goes on to Wasi in the same request

export const GET = route(null, async ({ session }) =>
  (await db.messageTemplate.findMany({ where: { organizationId: session.orgId }, omit: { headerMediaData: true }, orderBy: { name: "asc" } })).map(publicTemplate),
);

/**
 * Saves the template (JSON, or multipart with a header file); for an organisation on Wasi it is then submitted to
 * WhatsApp. A failed submit keeps it (not submitted) with `wasiError`.
 */
export const POST = route("templates:manage", async ({ req, session }) => {
  const { input, file } = await readTemplateRequest(req, templateSchema);
  const content = nextContent({ body: input.body, ...EMPTY_CONTENT }, input, file);
  const org = await db.organization.findUniqueOrThrow({ where: { id: session.orgId }, select: { wasiStatus: true } });
  assertContent(content, { wasi: !!org.wasiStatus });
  let key = input.key;
  if (key) {
    if (await db.messageTemplate.findUnique({ where: { organizationId_key: { organizationId: session.orgId, key } } }))
      throw new ApiError(409, "A template with this key already exists");
  } else {
    // No key typed: made from the name, with _2, _3… when it's taken.
    const base = templateKeyFromName(input.name);
    const taken = new Set((await db.messageTemplate.findMany({ where: { organizationId: session.orgId, key: { startsWith: base } }, select: { key: true } })).map((t) => t.key));
    key = base;
    for (let n = 2; taken.has(key); n++) key = `${base}_${n}`;
  }
  if (org.wasiStatus) assertWasiName(input.metaTemplateName || key);
  const t = await db.messageTemplate.create({
    data: {
      organizationId: session.orgId, key, name: input.name, category: input.category, metaTemplateName: input.metaTemplateName, language: input.language, active: input.active,
      ...contentData(content, null),
    },
  });
  if (!org.wasiStatus || !t.active) return publicTemplate(t);
  if (org.wasiStatus !== "connected") return { ...publicTemplate(t), wasiError: notConnected };
  const r = await submitTemplate(session.orgId, t);
  return r.error ? { ...publicTemplate(r.template), wasiError: r.error } : publicTemplate(r.template);
});
