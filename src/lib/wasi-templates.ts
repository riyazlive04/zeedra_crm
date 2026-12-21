import "server-only";
import { Prisma, type MessageTemplate } from "@prisma/client";
import { z } from "zod";
import { db } from "./db";
import { templateVariables } from "./text";
import { TEMPLATE_SAMPLE_VARS } from "./template-vars";
import { statusFromHttp, wasiOrigin, wasiRequest, WasiKeyError } from "./wasi";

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

/** Variables in the body that Zeedra has no value (and no Meta sample) for. */
export const unknownTemplateVars = (body: string) => templateVariables(body).filter((v) => !Object.hasOwn(TEMPLATE_SAMPLE_VARS, v));
const paramExamples = (body: string) => Object.fromEntries(templateVariables(body).map((v) => [v, String(TEMPLATE_SAMPLE_VARS[v])]));

type Call = { ok: true; data: unknown } | { ok: false; status: number; error: string };

/** Wasi's `{error: {code, message, details}}` as one readable line. */
function wasiError(data: unknown, status: number): string {
  const e = (data as { error?: { message?: unknown; details?: unknown } } | null)?.error;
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

const created = z.object({ id: z.union([z.string().min(1), z.number()]).transform(String).optional(), status: z.string().optional() }).passthrough();

/**
 * Submits a template: POST for a new one, PUT (back to review) for one Wasi already has.
 * Returns the stored template, or Wasi's error with the template left as it was.
 */
export async function submitTemplate(orgId: string, t: MessageTemplate): Promise<{ template: MessageTemplate; error: string | null }> {
  const name = wasiNameOf(t);
  if (!name) return { template: t, error: "The WhatsApp name needs at least one letter or digit." };
  const unknown = unknownTemplateVars(t.body);
  if (unknown.length) return { template: t, error: `Unknown variable {{${unknown[0]}}}.` };
  const bodyParamExamples = paramExamples(t.body);
  const r = t.wasiTemplateId
    ? await call(orgId, "PUT", `/api/v1/templates/${encodeURIComponent(t.wasiTemplateId)}`, { body: t.body, bodyParamExamples })
    : await call(orgId, "POST", "/api/v1/templates", { name, category: toWasiCategory(t.category), language: toWasiLanguage(t.language), body: t.body, bodyParamExamples });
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
    data: { metaTemplateName: name, wasiTemplateId: (w.success && w.data.id) || t.wasiTemplateId, wasiStatus: normStatus(w.success ? w.data.status : null), rejectionReason: null },
  });
  return { template, error: null };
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
 * `message_template_status_update`: `data` is Meta's notification (event, message_template_name,
 * message_template_language, reason; its id is Meta's, not Wasi's), so templates match by name and language,
 * among those submitted to Wasi. Without a language and with several matches it doesn't guess.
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
  id: z.union([z.string().min(1), z.number()]).transform(String),
  name: z.string().min(1).max(512),
  category: z.string().optional(),
  language: z.string().max(20).default("en_US"),
  status: z.string().optional(),
  body: z.string().nullish(),
});

export type SyncResult = { linked: number; imported: number; missing: number; skipped: number };

const MAX_PAGES = 20;
const LIST = "/api/v1/templates";
const nonEmpty = (v: unknown) => (typeof v === "string" && v ? v : null);

/** A next-page link Wasi gave: same host and the templates list only (the key must never go elsewhere). Null = unusable. */
function nextPath(next: string): string | null {
  if (/^https?:\/\//i.test(next)) {
    let u: URL;
    try {
      u = new URL(next);
    } catch {
      return null;
    }
    return u.origin === wasiOrigin() && u.pathname === LIST ? `${u.pathname}${u.search}` : null;
  }
  if (next.startsWith("/")) return next.split("?")[0] === LIST ? next : null;
  return `${LIST}?cursor=${encodeURIComponent(next)}`; // a bare cursor (parameter name undocumented)
}

/**
 * One page of the list. Wrapper and paging are undocumented: items in a bare array, `templates` or `data`;
 * more pages if `next`, `next_cursor`, `paging.next`, `paging.cursors.after` or `has_more` + `cursor` say so.
 */
function readPage(d: unknown): { items: unknown[] | null; more: boolean; next: string | null } {
  if (Array.isArray(d)) return { items: d, more: false, next: null };
  const o = (d && typeof d === "object" ? d : {}) as Record<string, unknown>;
  const items = Array.isArray(o.templates) ? o.templates : Array.isArray(o.data) ? o.data : null;
  const paging = (o.paging && typeof o.paging === "object" ? o.paging : {}) as { next?: unknown; cursors?: { after?: unknown } };
  const next = nonEmpty(o.next_cursor) ?? nonEmpty(o.next) ?? nonEmpty(paging.next) ?? (paging.next ? nonEmpty(paging.cursors?.after) : null) ?? (o.has_more === true ? nonEmpty(o.cursor) : null);
  return { items, more: Boolean(next) || o.has_more === true, next };
}

/**
 * Pulls every template from Wasi: matches by Wasi id, then by name + language + identical text (a local draft is
 * never overwritten); imports the tenant's other templates (inactive when Zeedra can't fill their variables);
 * marks submitted ones Wasi no longer has as `missing`, but only when the whole list was read.
 */
export async function syncTemplates(orgId: string): Promise<SyncResult | { error: string; status: number }> {
  const raw: unknown[] = [];
  let path: string | null = LIST;
  let complete = false;
  const seen = new Set<string>();
  for (let page = 0; path && page < MAX_PAGES; page++) {
    const r = await call(orgId, "GET", path);
    if (!r.ok) return { error: r.error, status: r.status };
    const p = readPage(r.data);
    if (!p.items) return { error: "Unexpected answer from WhatsApp (Wasi). Try again later.", status: 502 };
    raw.push(...p.items);
    if (!p.more) complete = true;
    seen.add(path);
    path = p.next ? nextPath(p.next) : null;
    if (path && seen.has(path)) path = null; // the same page again: stop, list not known complete
  }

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
    const body = w.body?.trim() && w.body.length <= 1024 ? w.body : null;
    const category = fromWasiCategory(w.category);
    if (local) {
      done.add(local.id);
      await db.messageTemplate.update({
        where: { id: local.id },
        data: { wasiTemplateId: w.id, wasiStatus: status, metaTemplateName: w.name, rejectionReason: status === "rejected" ? local.rejectionReason : null, ...(body ? { body } : {}), ...(category ? { category } : {}) },
      });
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
          organizationId: orgId, key, name: w.name.slice(0, 80), category, language: fromWasiLanguage(w.language), body, metaTemplateName: w.name, wasiTemplateId: w.id, wasiStatus: status,
          // Positional ({{1}}) or unknown variables: Zeedra can't fill them, so it isn't used until edited.
          active: unknownTemplateVars(body).length === 0,
        },
      });
      keys.add(key);
      out.imported++;
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) throw e;
      out.skipped++; // a parallel sync created it
    }
  }

  if (complete) {
    const gone = locals.filter((l) => !done.has(l.id) && l.wasiTemplateId && !remoteIds.has(l.wasiTemplateId)).map((l) => l.id);
    if (gone.length) out.missing = (await db.messageTemplate.updateMany({ where: { id: { in: gone } }, data: { wasiTemplateId: null, wasiStatus: "missing" } })).count;
  }
  return out;
}
