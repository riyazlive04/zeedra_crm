import "server-only";
import { Prisma, type MessageTemplate } from "@prisma/client";
import { z } from "zod";
import { notify } from "./activity";
import { db } from "./db";
import { ApiError } from "./errors";
import { templateVariables } from "./text";
import { TEMPLATE_SAMPLE_VARS } from "./template-vars";
import { HEADER_TYPES, LIMITS, MEDIA_HEADERS, missingOwnValues, paramValueError, VAR_NAME, type TemplateButton } from "./template-rules";
import { statusFromHttp, wasiRequest, WasiKeyError } from "./wasi";

// W5: WhatsApp templates are submitted to Meta through Wasi (build-docs/features/wasi-templates.md).
// Only for organisations connected through Wasi; for the others templates stay local.

const STATUSES = ["pending", "approved", "rejected", "paused", "disabled"] as const;
const normStatus = (s: unknown) => {
  const v = typeof s === "string" ? s.toLowerCase() : "";
  return (STATUSES as readonly string[]).includes(v) ? v : "pending";
};

/** WhatsApp template names: lowercase letters, digits and `_`. */
export const toWasiName = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "").slice(0, 512);
export const wasiNameOf = (t: { metaTemplateName: string | null; key: string }) => toWasiName(t.metaTemplateName || t.key);
export const toWasiLanguage = (l: string) => (l === "en" ? "en_US" : l);
const fromWasiLanguage = (l: string) => (l === "en_US" ? "en" : l);
const toWasiCategory = (c: string) => (c === "MARKETING" ? "Marketing" : "Utility");
const fromWasiCategory = (c: unknown) => (c === "Marketing" ? "MARKETING" : c === "Utility" ? "UTILITY" : null);

// T1 template builder (build-docs/features/template-builder.md): header, footer, buttons, the user's own variables.

const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
/** Meta's sample for each body variable: the user's sample, else Zeedra's own. Undefined for a variable that has neither. */
const sampleOf = (t: Pick<MessageTemplate, "paramExamples">, v: string) => {
  const own = record(t.paramExamples)[v];
  return typeof own === "string" && own ? own : Object.hasOwn(TEMPLATE_SAMPLE_VARS, v) ? String(TEMPLATE_SAMPLE_VARS[v]) : undefined;
};

/** Header, footer, buttons and link, only those that are set: a body-only template sends exactly what it sent before T1. */
function extras(t: MessageTemplate) {
  const buttons = Array.isArray(t.buttons) ? (t.buttons as TemplateButton[]) : [];
  return {
    ...(t.headerType !== "NONE" ? { header: t.headerType === "TEXT" ? { type: "TEXT", text: t.headerText } : { type: t.headerType } } : {}),
    ...(t.footer ? { footer: t.footer } : {}),
    ...(buttons.length
      ? { buttons: buttons.map((b) => (b.type === "URL" ? { type: b.type, text: b.text, url: b.url } : b.type === "PHONE_NUMBER" ? { type: b.type, text: b.text, phone_number: b.phone } : { type: b.type, text: b.text })) }
      : {}),
    ...(MEDIA_HEADERS.includes(t.headerType) && !t.headerMediaData && t.headerMediaUrl ? { headerMediaUrl: t.headerMediaUrl } : {}),
  };
}

/** JSON, or multipart (`data` + `file`) when the template has a stored header file: Wasi needs it on every submit and edit. */
function withFile(t: MessageTemplate, json: Record<string, unknown>): Record<string, unknown> | FormData {
  if (!MEDIA_HEADERS.includes(t.headerType) || !t.headerMediaData) return json;
  const form = new FormData();
  form.set("data", JSON.stringify(json));
  form.set("file", new Blob([new Uint8Array(t.headerMediaData)], { type: t.headerMediaMime ?? "application/octet-stream" }), t.headerMediaName || "header");
  return form;
}

/**
 * T3: an automation, flow step or broadcast sends with no one to type, so each of the template's own variables needs
 * its fixed value when the step is saved. Also refuses keys this organisation doesn't have, with `missing` as the message.
 */
export async function assertTemplateValues(orgId: string, steps: { templateKey: string; params?: Record<string, string> | null }[], missing: string, { values = true } = {}) {
  if (!steps.length) return;
  const found = await db.messageTemplate.findMany({ where: { organizationId: orgId, key: { in: steps.map((s) => s.templateKey) } }, select: { key: true, name: true, body: true } });
  for (const s of steps) {
    const t = found.find((x) => x.key === s.templateKey);
    if (!t) throw new ApiError(400, missing);
    if (!values) continue;
    const v = missingOwnValues(t.body, s.params)[0];
    if (v) throw new ApiError(400, `Template "${t.name}": {{${v}}}: ${paramValueError(s.params?.[v] ?? "")}`);
  }
}

/**
 * T3 AC3: after an edit to a template's body, managers get one notice naming the active automation rules and flows
 * whose steps now lack a value for one of its variables (those steps fail until a value is added).
 */
export async function notifyUnfilledSteps(orgId: string, t: { key: string; name: string; body: string }) {
  type Step = { templateKey?: string; params?: Record<string, string> | null };
  const unfilled = (s: Step) => s.templateKey === t.key && missingOwnValues(t.body, s.params).length > 0;
  const [rules, flows] = await Promise.all([
    db.automationRule.findMany({ where: { organizationId: orgId, active: true }, select: { name: true, actions: true } }),
    db.flow.findMany({ where: { organizationId: orgId, active: true }, select: { name: true, graph: true } }),
  ]);
  const names = [
    ...rules.filter((r) => ((r.actions ?? []) as Step[]).some(unfilled)).map((r) => `automation "${r.name}"`),
    ...flows.filter((f) => ((f.graph as { nodes?: { data?: Step }[] } | null)?.nodes ?? []).some((n) => n.data && unfilled(n.data))).map((f) => `flow "${f.name}"`),
  ];
  if (!names.length) return;
  const managers = await db.user.findMany({ where: { organizationId: orgId, active: true, role: { in: ["OWNER", "ADMIN", "SALES_MANAGER"] } }, select: { id: true } });
  const body = `Add a value for its new variables in ${names.join(", ")}. Until then those steps fail.`;
  await Promise.all(managers.map((m) => notify(orgId, m.id, `Template "${t.name}" needs values`, body, "/automations")));
}

/** A template as the API and pages return it: never the header file's bytes (served by /api/templates/[id]/header). */
export function publicTemplate<T extends { headerMediaMime: string | null; headerMediaData?: unknown }>(t: T): Omit<T, "headerMediaData"> & { hasHeaderFile: boolean } {
  const { headerMediaData: _bytes, ...rest } = t;
  return { ...rest, hasHeaderFile: t.headerMediaMime != null };
}

type Call = { ok: true; data: unknown } | { ok: false; status: number; error: string };

/** Wasi's `{error: {code, message, details}}` as one readable line. */
function wasiError(data: unknown, status: number): string {
  const e = (data as { error?: { code?: unknown; message?: unknown; details?: unknown } } | null)?.error;
  if (e?.code === "template_name_taken") return "That WhatsApp name is already used. Change the WhatsApp name and save again.";
  const msg = typeof e?.message === "string" && e.message ? e.message : `WhatsApp (Wasi) refused the request (HTTP ${status})`;
  const details = Array.isArray(e?.details)
    ? e.details.map((d) => (typeof d === "string" ? d : typeof d?.message === "string" ? d.message : "")).filter(Boolean)
    : [];
  return (details.length ? `${msg}: ${details.join("; ")}` : msg).slice(0, 500);
}

/** One Wasi call. A cancelled key (401) or unpaid plan (402) also updates the organisation's connection status. */
async function call(orgId: string, method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<Call> {
  let r: Awaited<ReturnType<typeof wasiRequest>>;
  try {
    r = await wasiRequest(orgId, method, path, body);
  } catch (e) {
    if (e instanceof WasiKeyError) {
      await db.organization.update({ where: { id: orgId }, data: { wasiStatus: "reconnect_needed" } });
      return { ok: false, status: 0, error: e.message };
    }
    console.error("[wasi] templates: unreachable", e instanceof Error ? e.message : e);
    return { ok: false, status: 0, error: "WhatsApp (Wasi) could not be reached. Try again in a minute." };
  }
  const flagged = statusFromHttp(r.status);
  if (flagged) {
    await db.organization.update({ where: { id: orgId }, data: { wasiStatus: flagged } });
    return {
      ok: false,
      status: r.status,
      error: flagged === "reconnect_needed" ? "WhatsApp is disconnected. Reconnect it in Settings, Integrations." : "Your WhatsApp plan is unpaid or suspended. Check it in Wasi.",
    };
  }
  return r.ok ? { ok: true, data: r.data } : { ok: false, status: r.status, error: wasiError(r.data, r.status) };
}

/** Status code for Zeedra's API when a Wasi call failed. */
export const httpFor = (status: number) => ([400, 404, 409].includes(status) ? status : 502);

const idString = z.union([z.string().min(1), z.number()]).transform(String);
const created = z.object({ id: idString.optional(), status: z.string().optional(), meta_template_id: idString.nullish() }).passthrough();

/**
 * Submits a template: POST for a new one, PUT (back to review) for one Wasi already has.
 * Returns the stored template, or Wasi's error with the template left as it was.
 */
export async function submitTemplate(orgId: string, t: MessageTemplate, previous?: MessageTemplate): Promise<{ template: MessageTemplate; error: string | null; warning?: string }> {
  const name = wasiNameOf(t);
  if (!name) return { template: t, error: "The WhatsApp name needs at least one letter or digit." };
  const vars = templateVariables(t.body);
  const noSample = vars.find((v) => sampleOf(t, v) === undefined);
  if (noSample) return { template: t, error: `Add a sample for {{${noSample}}}.` };
  if (MEDIA_HEADERS.includes(t.headerType) && !t.headerMediaData && !t.headerMediaUrl)
    return { template: t, error: "Header: add the header file again, or a public https link to it. WhatsApp needs it on every edit." };
  const bodyParamExamples = Object.fromEntries(vars.map((v) => [v, sampleOf(t, v)!]));
  const r = t.wasiTemplateId
    ? await call(orgId, "PUT", `/api/v1/templates/${encodeURIComponent(t.wasiTemplateId)}`, withFile(t, { body: t.body, bodyParamExamples, ...cleared(previous, t), ...extras(t) }))
    : await call(orgId, "POST", "/api/v1/templates", withFile(t, { name, category: toWasiCategory(t.category), language: toWasiLanguage(t.language), body: t.body, bodyParamExamples, ...extras(t) }));
  if (!r.ok) {
    if (t.wasiTemplateId && r.status === 404) {
      // Gone from Wasi: the next save submits it as new.
      const template = await db.messageTemplate.update({ where: { id: t.id }, data: { wasiTemplateId: null, wasiStatus: "missing" } });
      return { template, error: "This template no longer exists in WhatsApp. Save again to submit it as new." };
    }
    return { template: t, error: r.error };
  }
  const w = created.safeParse(r.data);
  const template = await db.messageTemplate.update({
    where: { id: t.id },
    data: {
      metaTemplateName: name,
      wasiTemplateId: (w.success && w.data.id) || t.wasiTemplateId,
      metaTemplateId: (w.success && w.data.meta_template_id) || t.metaTemplateId,
      wasiStatus: normStatus(w.success ? w.data.status : null),
      rejectionReason: null,
    },
  });
  const kept = previous ? stillThere(r.data, cleared(previous, t)) : [];
  return { template, error: null, ...(kept.length ? { warning: `Saved, but WhatsApp kept the old ${kept.join(" and ")}. Remove ${kept.length > 1 ? "them" : "it"} in WhatsApp Manager, or create a new template without ${kept.length > 1 ? "them" : "it"}.` } : {}) };
}

const hasButtons = (t: MessageTemplate) => Array.isArray(t.buttons) && t.buttons.length > 0;
/** An edit that removes the header, footer or buttons says so (null / []): leaving them out may keep the old ones. */
function cleared(previous: MessageTemplate | undefined, t: MessageTemplate) {
  if (!previous) return {};
  return {
    ...(previous.headerType !== "NONE" && t.headerType === "NONE" ? { header: null } : {}),
    ...(previous.footer && !t.footer ? { footer: null } : {}),
    ...(hasButtons(previous) && !hasButtons(t) ? { buttons: [] } : {}),
  };
}
/** Which of the removed parts Wasi's returned template still has. */
function stillThere(data: unknown, removed: object): string[] {
  const back = (data ?? {}) as { header?: unknown; footer?: unknown; buttons?: unknown };
  return [
    "header" in removed && back.header && (back.header as { type?: unknown }).type !== "NONE" ? "header" : null,
    "footer" in removed && typeof back.footer === "string" && back.footer ? "footer" : null,
    "buttons" in removed && Array.isArray(back.buttons) && back.buttons.length ? "buttons" : null,
  ].filter((x): x is string => x !== null);
}

/** Removes a submitted template from WhatsApp. Returns Wasi's error, or null when gone (already gone counts). */
export async function deleteWasiTemplate(orgId: string, t: MessageTemplate): Promise<Call | null> {
  if (!t.wasiTemplateId) return null;
  const r = await call(orgId, "DELETE", `/api/v1/templates/${encodeURIComponent(t.wasiTemplateId)}`);
  return r.ok || r.status === 404 ? null : r;
}

/** Why a template can't be sent at all (Meta paused or disabled it), or null. */
export const templateBlockedReason = (t: { key: string; wasiStatus: string | null }) =>
  t.wasiStatus === "paused" || t.wasiStatus === "disabled" ? `Template "${t.key}" is ${t.wasiStatus} by WhatsApp and can't be sent. Pick another template or wait until Meta reinstates it.` : null;

// Meta's template events (data.event); REINSTATED = approved again after a pause.
const EVENT_STATUS: Record<string, string> = { APPROVED: "approved", REJECTED: "rejected", PAUSED: "paused", DISABLED: "disabled", PENDING: "pending", REINSTATED: "approved" };

/**
 * `message_template_status_update`: `data` is Meta's notification (event, message_template_id = Meta's id,
 * message_template_name, message_template_language, reason). Matches Meta's id first (answers §2.5), then name +
 * language among templates submitted to Wasi. Without a language and with several matches it doesn't guess.
 * Returns how many templates changed; unknown events and templates are acknowledged and change nothing.
 */
export async function applyTemplateStatus(orgId: string, data: Record<string, unknown>): Promise<number> {
  const name = typeof data.message_template_name === "string" ? data.message_template_name : "";
  const event = typeof data.event === "string" ? data.event.toUpperCase() : "";
  const status = EVENT_STATUS[event];
  if (!name || !status) {
    console.info("[wasi] template status not applied", event || "(no event)");
    return 0;
  }
  const lang = typeof data.message_template_language === "string" && data.message_template_language ? data.message_template_language : null;
  const reason = status === "rejected" && typeof data.reason === "string" && data.reason !== "NONE" ? data.reason.slice(0, 200) : null;
  const metaId = typeof data.message_template_id === "string" || typeof data.message_template_id === "number" ? String(data.message_template_id) : "";
  if (metaId) {
    const n = (await db.messageTemplate.updateMany({ where: { organizationId: orgId, metaTemplateId: metaId }, data: { wasiStatus: status, rejectionReason: reason } })).count;
    if (n) return n;
  }
  const ids = (await db.messageTemplate.findMany({ where: { organizationId: orgId, metaTemplateName: name, wasiTemplateId: { not: null } }, select: { id: true, language: true } }))
    .filter((t) => !lang || toWasiLanguage(t.language) === lang)
    .map((t) => t.id);
  if (!ids.length) return 0;
  if (!lang && ids.length > 1) {
    console.info("[wasi] template status not applied: no language and several templates named", name);
    return 0;
  }
  return (await db.messageTemplate.updateMany({ where: { id: { in: ids } }, data: { wasiStatus: status, rejectionReason: reason } })).count;
}

const listed = z.object({
  id: idString,
  meta_template_id: idString.nullish(),
  name: z.string().min(1).max(512),
  category: z.string().optional(),
  language: z.string().max(20).default("en_US"),
  status: z.string().optional(),
  body: z.string().nullish(),
  // T1: undefined = Wasi didn't say (left as it is); null = none.
  header: z.object({ type: z.preprocess((v) => (typeof v === "string" ? v.toUpperCase() : v), z.enum(HEADER_TYPES)), text: z.string().max(LIMITS.headerText).nullish() }).nullish().catch(undefined),
  footer: z.string().max(LIMITS.footer).nullish().catch(undefined),
  buttons: z
    .array(z.object({ type: z.preprocess((v) => (typeof v === "string" ? v.toUpperCase() : v), z.enum(["QUICK_REPLY", "URL", "PHONE_NUMBER"])), text: z.string().max(LIMITS.buttonText), url: z.string().max(2000).nullish(), phone_number: z.string().max(20).nullish() }))
    .max(LIMITS.buttons)
    .nullish()
    .catch(undefined),
  bodyParamExamples: z.record(z.union([z.string().max(LIMITS.sample), z.number()]).transform(String)).nullish().catch(undefined),
});

/** Header, footer, buttons and samples from Wasi's list, only those it returned. */
function remoteContent(w: z.infer<typeof listed>) {
  const buttons = w.buttons?.map((b): TemplateButton => (b.type === "URL" ? { type: b.type, text: b.text, url: b.url ?? "" } : b.type === "PHONE_NUMBER" ? { type: b.type, text: b.text, phone: b.phone_number ?? "" } : { type: b.type, text: b.text }));
  return {
    ...(w.header !== undefined ? { headerType: w.header?.type ?? "NONE", headerText: w.header?.type === "TEXT" ? (w.header.text ?? null) : null } : {}),
    ...(w.footer !== undefined ? { footer: w.footer || null } : {}),
    ...(buttons !== undefined ? { buttons: buttons?.length ? buttons : Prisma.DbNull } : {}),
    ...(w.bodyParamExamples !== undefined ? { paramExamples: w.bodyParamExamples && Object.keys(w.bodyParamExamples).length ? w.bodyParamExamples : Prisma.DbNull } : {}),
  };
}

export type SyncResult = { linked: number; imported: number; missing: number; skipped: number };

/**
 * Pulls every template from Wasi: matches by Wasi id, then by name + language + identical text (a local draft is
 * never overwritten); imports the tenant's other templates with header, footer, buttons and samples (inactive when
 * their variables are numbered);
 * marks submitted ones Wasi no longer has as `missing`.
 */
export async function syncTemplates(orgId: string): Promise<SyncResult | { error: string; status: number }> {
  // Not paged: a bare array of every template on the account (answers §2.3).
  const r = await call(orgId, "GET", "/api/v1/templates");
  if (!r.ok) return { error: r.error, status: r.status };
  if (!Array.isArray(r.data)) return { error: "Unexpected answer from WhatsApp (Wasi). Try again later.", status: 502 };
  const raw: unknown[] = r.data;

  const remote = raw.map((x) => listed.safeParse(x)).flatMap((p) => (p.success ? [p.data] : []));
  const out: SyncResult = { linked: 0, imported: 0, missing: 0, skipped: raw.length - remote.length };
  const locals = await db.messageTemplate.findMany({ where: { organizationId: orgId } });
  const remoteIds = new Set(remote.map((w) => w.id));
  const keys = new Set(locals.map((l) => l.key));
  const done = new Set<string>();

  for (const w of remote) {
    const local =
      locals.find((l) => l.wasiTemplateId === w.id) ??
      locals.find(
        (l) =>
          !done.has(l.id) &&
          !(l.wasiTemplateId && remoteIds.has(l.wasiTemplateId)) &&
          wasiNameOf(l) === w.name &&
          toWasiLanguage(l.language) === w.language &&
          l.body.trim() === (w.body ?? "").trim(),
      );
    const status = normStatus(w.status);
    const body = w.body?.trim() && w.body.length <= LIMITS.body ? w.body : null;
    const category = fromWasiCategory(w.category);
    const content = remoteContent(w);
    if (local) {
      done.add(local.id);
      // Another header type in WhatsApp: the stored file or link belongs to the old one.
      const headerChanged = content.headerType !== undefined && content.headerType !== local.headerType;
      await db.messageTemplate.update({
        where: { id: local.id },
        data: {
          wasiTemplateId: w.id, metaTemplateId: w.meta_template_id ?? local.metaTemplateId, wasiStatus: status, metaTemplateName: w.name, rejectionReason: status === "rejected" ? local.rejectionReason : null, ...(body ? { body } : {}), ...(category ? { category } : {}),
          ...content,
          ...(headerChanged ? { headerMediaData: null, headerMediaMime: null, headerMediaName: null, headerMediaUrl: null } : {}),
        },
      });
      if (body && body !== local.body) await notifyUnfilledSteps(orgId, { key: local.key, name: local.name, body }); // T3 AC3 for edits made in WhatsApp
      out.linked++;
      continue;
    }
    // Authentication templates (OTP) and header-only ones are not something Zeedra sends.
    if (!category || !body) {
      out.skipped++;
      continue;
    }
    const base = (toWasiName(w.name) || "template").slice(0, 40).padEnd(2, "_");
    let key = base;
    for (let i = 2; keys.has(key); i++) key = `${base.slice(0, 40 - String(i).length - 1)}_${i}`;
    try {
      await db.messageTemplate.create({
        data: {
          organizationId: orgId, key, name: w.name.slice(0, 80), category, language: fromWasiLanguage(w.language), body, metaTemplateName: w.name, wasiTemplateId: w.id, metaTemplateId: w.meta_template_id ?? null, wasiStatus: status,
          ...content,
          // Positional ({{1}}) variables can't be named or filled, so it isn't used until edited. Named ones are fine (T1).
          active: templateVariables(body).every((v) => VAR_NAME.test(v)),
        },
      });
      keys.add(key);
      out.imported++;
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) throw e;
      out.skipped++; // a parallel sync created it
    }
  }

  const gone = locals.filter((l) => !done.has(l.id) && l.wasiTemplateId && !remoteIds.has(l.wasiTemplateId)).map((l) => l.id);
  if (gone.length) out.missing = (await db.messageTemplate.updateMany({ where: { id: { in: gone } }, data: { wasiTemplateId: null, wasiStatus: "missing" } })).count;
  return out;
}
