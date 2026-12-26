import "server-only";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "../db";
import { ApiError } from "../errors";
import { logActivity, notify } from "../activity";
import { leadCreateSchema } from "../validators";
import { createLead } from "./leads";
import { isMetaLeadId, queueConversion } from "../meta-capi";
import { mapMetaFields, type MappedMetaLead, type MetaFieldDatum } from "../meta-lead-fields";
import { statusFromHttp, wasiRequest, WasiKeyError } from "../wasi";

// Facebook & Instagram lead forms arrive through Wasi, which holds Meta's Lead Ads permission
// (build-docs/features/wasi-leads.md). The tenant connects Pages in Wasi; Zeedra holds no Page token.
//  - Webhook `lead.received` → ingestWasiLead.
//  - Catch-up: GET /api/v1/leads?since=<cursor> → importWasiLeads (Settings button and /api/cron/run).
// Each submission is recorded once per org in MetaLead, so the webhook and the catch-up never make two leads.

// Wasi documents the lead's fields but not every type, so reading never rejects a lead that has an id:
// numbers become strings, unknown shapes become null, and answers may be an object or a field list.
const text = z.unknown().transform((v) => (typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : null));
const idText = text.transform((v) => v?.trim().slice(0, 100) || null);
const time = z.unknown().transform((v) => {
  // ISO string, or epoch seconds / milliseconds
  const d = typeof v === "number" ? new Date(v < 1e12 ? v * 1000 : v) : typeof v === "string" ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
});
const scalarList = (v: unknown) => (Array.isArray(v) ? v : [v]).filter((x) => x != null && typeof x !== "object").map((x) => String(x).slice(0, 1000));
/** Answers as {key: value} or a list of {name|key|question, values|value|answer} → Meta's [{name, values}]. */
const answers = z.unknown().transform((v): MetaFieldDatum[] => {
  const pairs: [unknown, unknown][] = Array.isArray(v)
    ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object").map((x) => [x.name ?? x.key ?? x.question, x.values ?? x.value ?? x.answer])
    : v && typeof v === "object"
      ? Object.entries(v)
      : [];
  return pairs.flatMap(([name, value]) => {
    const values = scalarList(value);
    return typeof name === "string" && name && values.length ? [{ name: name.slice(0, 200), values }] : [];
  });
});
const wasiLeadSchema = z.object({
  id: idText,
  source: text, // fb_lead_ads | ig_lead_ads
  leadgen_id: idText,
  page_id: idText,
  form_id: idText,
  form_name: text,
  ad_name: text,
  campaign_name: text,
  name: text,
  phone: text,
  email: text,
  answers,
  created_time: time, // submitted at Meta
  created_at: time, // received by Wasi
});
export type WasiLead = z.infer<typeof wasiLeadSchema> & { id: string };

/** One lead as Wasi sends it (GET /api/v1/leads item; `lead.received` data.lead adds waba_id, enqueued_at). Null only without an id. */
export function parseWasiLead(raw: unknown): WasiLead | null {
  const l = wasiLeadSchema.safeParse(raw);
  return l.success && l.data.id ? { ...l.data, id: l.data.id } : null;
}

// L2: a lead Wasi received this long after it was submitted was pulled from Meta's history, not sent live.
const PAST_AFTER_MS = 24 * 3600_000;
const isPast = (l: WasiLead) => Boolean(l.created_time && l.created_at && l.created_at.getTime() - l.created_time.getTime() > PAST_AFTER_MS);

export type IngestResult = "created" | "duplicate" | "skipped" | "seen";

/** Turns one Wasi lead into a CRM lead, or records why it couldn't. Safe to call twice for the same lead. */
export async function ingestWasiLead(orgId: string, l: WasiLead): Promise<IngestResult> {
  // Claimed under Wasi's id, which every copy (webhook or catch-up) carries. Meta's leadgen id, when given,
  // also matches rows the CRM's own Lead Ads integration recorded before W6.
  const leadgenId = `wasi:${l.id}`;
  const keys = l.leadgen_id ? [leadgenId, l.leadgen_id] : [leadgenId];
  if (await db.metaLead.findFirst({ where: { organizationId: orgId, leadgenId: { in: keys } }, select: { id: true } })) return "seen";

  const ig = l.source === "ig_lead_ads";
  // Claim the submission first: if the webhook and a catch-up race, only one of them makes the lead.
  let claimId: string;
  try {
    claimId = (
      await db.metaLead.create({
        data: {
          organizationId: orgId,
          leadgenId,
          metaLeadgenId: isMetaLeadId(l.leadgen_id) ? l.leadgen_id : null,
          pageId: l.page_id ?? "", // "" when Wasi doesn't say which Page
          formId: l.form_id,
          formName: l.form_name,
          adName: l.ad_name,
          campaignName: l.campaign_name,
          platform: ig ? "ig" : "fb",
          submittedAt: l.created_time ?? new Date(),
          fields: l.answers as unknown as Prisma.InputJsonValue,
        },
      })
    ).id;
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return "seen";
    throw e;
  }

  try {
    return await toLead(orgId, claimId, l, mapMetaFields(l.answers), ig);
  } catch (e) {
    // Release the claim so Wasi's redelivery or the next catch-up tries again. If createLead had already
    // succeeded, the retry matches that lead by phone ("duplicate") and adds the form activity once more.
    await db.metaLead.delete({ where: { id: claimId } }).catch(() => {});
    throw e;
  }
}

async function toLead(orgId: string, claimId: string, l: WasiLead, m: MappedMetaLead, ig: boolean): Promise<IngestResult> {
  const skip = async (error: string) => {
    await db.metaLead.update({ where: { id: claimId }, data: { error } });
    return "skipped" as const;
  };
  const candidate: Record<string, unknown> = {
    name: l.name?.trim() || m.name || `${ig ? "Instagram" : "Facebook"} lead`,
    phone: l.phone?.trim() || m.phone || "",
    email: l.email?.trim() || m.email,
    city: m.city,
    state: m.state,
    pincode: m.pincode,
    address: m.address,
    monthlyBill: m.monthlyBill,
    monthlyUnits: m.monthlyUnits,
    ownsProperty: m.ownsProperty,
    source: ig ? "INSTAGRAM" : "FACEBOOK",
    campaign: l.campaign_name || l.form_name || null,
    segment: "RESIDENTIAL",
  };
  let parsed = leadCreateSchema.safeParse(candidate);
  if (!parsed.success) {
    // Drop whichever optional answers failed validation: a bad email shouldn't lose the lead.
    const bad = new Set(parsed.error.issues.map((i) => String(i.path[0])));
    if (bad.has("phone")) return skip("No valid phone number in the form");
    if (bad.has("name")) return skip("No name in the form");
    bad.forEach((k) => delete candidate[k]);
    parsed = leadCreateSchema.safeParse(candidate);
    if (!parsed.success) return skip(parsed.error.issues[0]?.message ?? "Invalid form answers");
  }

  let created: Awaited<ReturnType<typeof createLead>>;
  try {
    created = await createLead(orgId, parsed.data, null, { marketingConsent: m.marketingConsent, past: isPast(l) });
  } catch (e) {
    if (e instanceof ApiError && e.status === 400) return skip("No valid phone number in the form");
    throw e;
  }
  await db.metaLead.update({ where: { id: claimId }, data: { leadId: created.lead.id } });
  const answers = m.extras.map((x) => `${x.question}: ${x.answer}`).join("\n");
  await logActivity({
    orgId,
    leadId: created.lead.id,
    type: "SYSTEM",
    title: `${ig ? "Instagram" : "Facebook"} lead form${l.form_name ? ` · ${l.form_name}` : ""}`,
    body: [l.campaign_name && `Campaign: ${l.campaign_name}`, l.ad_name && `Ad: ${l.ad_name}`, answers].filter(Boolean).join("\n") || undefined,
    meta: { metaLeadgenId: l.leadgen_id, wasiLeadId: l.id },
  });
  // Meta can only be told about this form now that the lead is linked to it. Past submissions report
  // later stages only; a repeat form doesn't claim credit for stages the lead reached before it.
  if (!isPast(l)) {
    await queueConversion(orgId, created.lead.id, "NEW");
    if (!created.duplicate) await queueConversion(orgId, created.lead.id, created.lead.stage);
  }
  return created.duplicate ? "duplicate" : "created";
}

export interface LeadPage {
  pageId: string;
  platform: string | null; // fb | ig
  leads: number;
  lastAt: string;
  forms: string[];
}

/** Pages that have sent lead-form submissions, newest first (Wasi has no list of connected Pages). */
export async function leadPages(orgId: string): Promise<{ pages: LeadPage[]; unknownPage: number }> {
  const groups = await db.metaLead.groupBy({
    by: ["pageId", "platform"],
    where: { organizationId: orgId, pageId: { not: "" } },
    _count: { _all: true },
    _max: { submittedAt: true },
    orderBy: { _max: { submittedAt: "desc" } },
    take: 20,
  });
  const forms = groups.length
    ? await db.metaLead.findMany({
        where: { organizationId: orgId, pageId: { in: groups.map((g) => g.pageId) }, formName: { not: null } },
        distinct: ["pageId", "platform", "formName"],
        orderBy: { submittedAt: "desc" },
        select: { pageId: true, platform: true, formName: true },
      })
    : [];
  const pages = groups.map((g) => ({
    pageId: g.pageId,
    platform: g.platform,
    leads: g._count._all,
    lastAt: (g._max.submittedAt ?? new Date(0)).toISOString(),
    forms: forms.filter((f) => f.pageId === g.pageId && f.platform === g.platform).slice(0, 3).map((f) => f.formName!),
  }));
  const unknownPage = await db.metaLead.count({ where: { organizationId: orgId, pageId: "" } });
  return { pages, unknownPage };
}

const leadsPage = z.object({ leads: z.array(z.unknown()), next_since: z.union([z.string().max(500), z.number()]).nullish() });
const MAX_PAGES = 20; // 2,000 leads per run; the stored cursor lets the next run carry on

export type LeadImportError = "reconnect_needed" | "payment_needed" | "not_enabled" | "unavailable";
export interface LeadImportSummary {
  fetched: number;
  created: number;
  duplicate: number;
  skipped: number;
  error: LeadImportError | null;
  more?: true; // stopped by the deadline or page limit: the next run carries on
}

/**
 * Catch-up: pages GET /api/v1/leads from the stored cursor until Wasi's next_since is null. The last
 * non-null next_since is kept (null would restart from the oldest lead), saved after every page, so a
 * failure part-way resumes there. 401/402 flip the org's Wasi status; network trouble keeps everything.
 * A stored cursor Wasi rejects (400) restarts once from the oldest lead; de-duplication makes that safe (answers §2.6).
 */
export async function importWasiLeads(orgId: string, deadline = Infinity): Promise<LeadImportSummary> {
  const org = await db.organization.findUniqueOrThrow({ where: { id: orgId }, select: { wasiLeadsCursor: true } });
  const started = new Date();
  let cursor = org.wasiLeadsCursor;
  let restarted = false;
  const s: LeadImportSummary = { fetched: 0, created: 0, duplicate: 0, skipped: 0, error: null };
  const flag = async (status: "reconnect_needed" | "payment_needed") => {
    await db.organization.update({ where: { id: orgId }, data: { wasiStatus: status } });
    s.error = status;
  };

  // The first page always runs; later pages stop at the deadline and the next run resumes from the cursor.
  for (let i = 0; i < MAX_PAGES && (i === 0 || Date.now() < deadline); i++) {
    const qs = new URLSearchParams({ limit: "100" });
    if (cursor) qs.set("since", cursor);
    let r: Awaited<ReturnType<typeof wasiRequest>>;
    try {
      r = await wasiRequest(orgId, "GET", `/api/v1/leads?${qs}`);
    } catch (e) {
      if (e instanceof WasiKeyError) await flag("reconnect_needed");
      else {
        console.error("[wasi] leads import unreachable", orgId, e instanceof Error ? e.message : e);
        s.error = "unavailable";
      }
      break;
    }
    const flagged = statusFromHttp(r.status);
    if (flagged) {
      await flag(flagged);
      break;
    }
    if (r.status === 400 && cursor && !restarted) {
      console.error("[wasi] stored leads cursor rejected; restarting from the oldest lead", orgId);
      restarted = true;
      cursor = null;
      await db.organization.update({ where: { id: orgId }, data: { wasiLeadsCursor: null } });
      continue;
    }
    if (r.status === 403) {
      s.error = "not_enabled"; // Lead forms not switched on for this Wasi account (social_not_enabled)
      break;
    }
    const page = leadsPage.safeParse(r.data);
    if (!r.ok || !page.success) {
      console.error("[wasi] leads import failed", orgId, r.status);
      s.error = "unavailable";
      break;
    }
    for (const item of page.data.leads) {
      const l = parseWasiLead(item);
      if (!l) {
        // Nothing identifies it, so it can't be recorded or fetched again on its own.
        console.error("[wasi] lead without an id skipped", orgId);
        continue;
      }
      s.fetched++;
      const res = await ingestWasiLead(orgId, l);
      if (res !== "seen") s[res]++;
    }
    const next = page.data.next_since == null ? null : String(page.data.next_since);
    if (!next || next === cursor) break;
    cursor = next;
    await db.organization.update({ where: { id: orgId }, data: { wasiLeadsCursor: cursor } });
    if (i + 1 >= MAX_PAGES || Date.now() >= deadline) s.more = true;
  }
  if (s.created) await notifyPastLeads(orgId, started);
  if (!s.error) await db.organization.update({ where: { id: orgId }, data: { metaLeadsSyncedAt: new Date() } });
  return s;
}

/** Past leads don't notify one by one: each assignee gets one line per run. */
async function notifyPastLeads(orgId: string, since: Date) {
  const groups = await db.lead.groupBy({
    by: ["assignedToId"],
    where: { organizationId: orgId, pastLead: true, assignedToId: { not: null }, createdAt: { gte: since } },
    _count: { _all: true },
  });
  for (const g of groups) await notify(orgId, g.assignedToId!, g._count._all === 1 ? "1 past lead assigned to you" : `${g._count._all} past leads assigned to you`, "From your Facebook lead forms", "/leads");
}

/** Scheduler: catch up every connected tenant; one failing doesn't stop the others. Orgs not started by the deadline wait for the next run. */
export async function importAllWasiLeads(deadline = Infinity) {
  const orgs = await db.organization.findMany({ where: { wasiStatus: "connected" }, select: { id: true } });
  let created = 0;
  let failed = 0;
  let deferred = 0;
  for (const o of orgs) {
    if (Date.now() >= deadline) {
      deferred++;
      continue;
    }
    try {
      const r = await importWasiLeads(o.id, deadline);
      created += r.created;
      if (r.error && r.error !== "not_enabled") failed++;
    } catch (e) {
      failed++;
      console.error("[wasi] leads import failed", o.id, e instanceof Error ? e.message : e);
    }
  }
  return { wasiLeadOrgs: orgs.length, wasiLeadsCreated: created, wasiLeadsFailed: failed, wasiLeadsDeferred: deferred };
}
