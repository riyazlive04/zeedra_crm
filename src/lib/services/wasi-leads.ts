import "server-only";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "../db";
import { ApiError } from "../errors";
import { logActivity } from "../activity";
import { leadCreateSchema } from "../validators";
import { createLead } from "./leads";
import { mapMetaFields, type MappedMetaLead, type MetaFieldDatum } from "../meta-lead-fields";
import { statusFromHttp, wasiRequest, WasiKeyError } from "../wasi";

// Facebook & Instagram lead forms arrive through Wasi, which holds Meta's Lead Ads permission
// (build-docs/features/wasi-leads.md). The tenant connects Pages in Wasi; Zeedra holds no Page token.
//  - Webhook `lead.received` → ingestWasiLead.
//  - Catch-up: GET /api/v1/leads?since=<cursor> → importWasiLeads (Settings button and /api/cron/run).
// Each submission is recorded once per org in MetaLead, so the webhook and the catch-up never make two leads.

const text = z.string().nullish(); // no length cap: a long answer must not lose the lead (the webhook body is capped at 1 MB)
/** One lead as Wasi sends it (GET /api/v1/leads item; `lead.received` data.lead adds waba_id, enqueued_at). */
export const wasiLeadSchema = z.object({
  id: z.string().min(1).max(100),
  source: text, // fb_lead_ads | ig_lead_ads
  leadgen_id: z.string().max(100).nullish(),
  form_name: text,
  ad_name: text,
  campaign_name: text,
  name: text,
  phone: text,
  email: text,
  answers: z.record(z.unknown()).nullish(),
  created_time: z.string().max(40).nullish(),
});
export type WasiLead = z.infer<typeof wasiLeadSchema>;

export type IngestResult = "created" | "duplicate" | "skipped" | "seen";

/** Answers {key: value} → Meta's [{name, values}] shape, which mapMetaFields reads. */
const toFieldData = (answers: Record<string, unknown> | null | undefined): MetaFieldDatum[] =>
  Object.entries(answers ?? {}).flatMap(([name, v]) => {
    const values = (Array.isArray(v) ? v : [v]).filter((x) => x != null && typeof x !== "object").map((x) => String(x).slice(0, 1000));
    return values.length ? [{ name: name.slice(0, 200), values }] : [];
  });

/** Turns one Wasi lead into a CRM lead, or records why it couldn't. Safe to call twice for the same lead. */
export async function ingestWasiLead(orgId: string, l: WasiLead): Promise<IngestResult> {
  // Meta's leadgen id when given: it also matches rows the CRM's own Lead Ads integration recorded before W6.
  const leadgenId = l.leadgen_id || `wasi:${l.id}`;
  if (await db.metaLead.findUnique({ where: { organizationId_leadgenId: { organizationId: orgId, leadgenId } }, select: { id: true } })) return "seen";

  const fields = toFieldData(l.answers);
  const ig = l.source === "ig_lead_ads";
  const submittedAt = new Date(l.created_time ?? "");
  // Claim the submission first: if the webhook and a catch-up race, only one of them makes the lead.
  let claimId: string;
  try {
    claimId = (
      await db.metaLead.create({
        data: {
          organizationId: orgId,
          leadgenId,
          pageId: "", // Wasi doesn't say which Page
          formName: l.form_name ?? null,
          adName: l.ad_name ?? null,
          campaignName: l.campaign_name ?? null,
          platform: ig ? "ig" : "fb",
          submittedAt: Number.isNaN(submittedAt.getTime()) ? new Date() : submittedAt,
          fields: fields as unknown as Prisma.InputJsonValue,
        },
      })
    ).id;
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return "seen";
    throw e;
  }

  try {
    return await toLead(orgId, claimId, l, mapMetaFields(fields), ig);
  } catch (e) {
    // Release the claim so Wasi's redelivery or the next catch-up tries again (createLead matches by phone, so no double lead).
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
    created = await createLead(orgId, parsed.data);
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
    meta: { metaLeadgenId: l.leadgen_id ?? null, wasiLeadId: l.id },
  });
  return created.duplicate ? "duplicate" : "created";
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
}

/**
 * Catch-up: pages GET /api/v1/leads from the stored cursor until Wasi's next_since is null. The last
 * non-null next_since is kept (null would restart from the oldest lead), saved after every page, so a
 * failure part-way resumes there. 401/402 flip the org's Wasi status; network trouble keeps everything.
 */
export async function importWasiLeads(orgId: string): Promise<LeadImportSummary> {
  const org = await db.organization.findUniqueOrThrow({ where: { id: orgId }, select: { wasiLeadsCursor: true } });
  let cursor = org.wasiLeadsCursor;
  const s: LeadImportSummary = { fetched: 0, created: 0, duplicate: 0, skipped: 0, error: null };
  const flag = async (status: "reconnect_needed" | "payment_needed") => {
    await db.organization.update({ where: { id: orgId }, data: { wasiStatus: status } });
    s.error = status;
  };

  for (let i = 0; i < MAX_PAGES; i++) {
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
      const l = wasiLeadSchema.safeParse(item);
      if (!l.success) {
        console.error("[wasi] malformed lead skipped", orgId);
        continue;
      }
      s.fetched++;
      const res = await ingestWasiLead(orgId, l.data);
      if (res !== "seen") s[res]++;
    }
    const next = page.data.next_since == null ? null : String(page.data.next_since);
    if (!next || next === cursor) break;
    cursor = next;
    await db.organization.update({ where: { id: orgId }, data: { wasiLeadsCursor: cursor } });
  }
  if (!s.error) await db.organization.update({ where: { id: orgId }, data: { metaLeadsSyncedAt: new Date() } });
  return s;
}

/** Scheduler: catch up every connected tenant; one failing doesn't stop the others. */
export async function importAllWasiLeads() {
  const orgs = await db.organization.findMany({ where: { wasiStatus: "connected" }, select: { id: true } });
  let created = 0;
  let failed = 0;
  for (const o of orgs) {
    try {
      const r = await importWasiLeads(o.id);
      created += r.created;
      if (r.error && r.error !== "not_enabled") failed++;
    } catch (e) {
      failed++;
      console.error("[wasi] leads import failed", o.id, e instanceof Error ? e.message : e);
    }
  }
  return { wasiLeadOrgs: orgs.length, wasiLeadsCreated: created, wasiLeadsFailed: failed };
}
