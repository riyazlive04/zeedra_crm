import "server-only";
import type { Lead, LeadStage, Prisma } from "@prisma/client";
import { db } from "../db";
import { parseSettings, type OrgSettings } from "../settings";
import { basicQualification, salesScore } from "../qualification";
import { sizeSystem } from "../solar/sizing";
import { normalizePhone, humanize } from "../text";
import { nextLeadCode, nextLeadCodes } from "../counter";
import { logActivity, notify } from "../activity";
import { fireTrigger } from "../automation/engine";
import { queueConversion } from "../meta-capi";
import { setMarketingConsent } from "../marketing-consent";
import { ApiError } from "../errors";
import { can, isScopedRole } from "../rbac";
import type { Session } from "../session";
import { DIRECTIONS, SEGMENTS, SOURCES, STAGES, defaultDirection, type LeadCreateInput } from "../validators";

/** Prisma where-clause limiting which leads a user may see. */
export function leadScope(session: Session): Prisma.LeadWhereInput {
  const base: Prisma.LeadWhereInput = { organizationId: session.orgId };
  if (!isScopedRole(session.role)) return base;
  return {
    ...base,
    OR: [{ assignedToId: session.userId }, { appointments: { some: { assignedToId: session.userId } } }],
  };
}

// PostgreSQL `contains` is case-sensitive unless mode is set; SQLite is already case-insensitive
// for ASCII and rejects the `mode` option, so it is only added on Postgres.
const ci = (process.env.DATABASE_URL ?? process.env.POSTGRES_PRISMA_URL ?? process.env.POSTGRES_URL ?? "").startsWith("postgres") ? { mode: "insensitive" as const } : {};

/** Translates list filters from the query string into a scoped where-clause. */
export function leadListWhere(q: URLSearchParams, session: Session): Prisma.LeadWhereInput {
  const where: Prisma.LeadWhereInput = { ...leadScope(session) };
  const and: Prisma.LeadWhereInput[] = [];

  const stage = q.get("stage");
  if (stage && (STAGES as readonly string[]).includes(stage)) where.stage = stage as Prisma.LeadWhereInput["stage"];
  const temp = q.get("temperature");
  if (temp && ["HOT", "WARM", "COLD"].includes(temp)) where.temperature = temp as "HOT";
  const source = q.get("source");
  if (source && (SOURCES as readonly string[]).includes(source)) where.source = source as "WEBSITE";
  const direction = q.get("direction");
  if (direction && (DIRECTIONS as readonly string[]).includes(direction)) where.direction = direction as "INBOUND";
  const segment = q.get("segment");
  if (segment && (SEGMENTS as readonly string[]).includes(segment)) where.segment = segment as "RESIDENTIAL";
  const assigned = q.get("assignedToId");
  if (assigned && can(session, "leads:view_all")) where.assignedToId = assigned === "none" ? null : assigned;
  if (q.get("open") === "1") and.push({ stage: { notIn: ["WON", "LOST", "DISQUALIFIED"] } });
  if (q.get("followUpDue") === "1") and.push({ nextFollowUpAt: { lte: new Date() }, stage: { notIn: ["WON", "LOST", "DISQUALIFIED"] } });
  const search = q.get("q")?.trim();
  if (search) {
    const digits = search.replace(/\D/g, "");
    and.push({
      OR: [
        { name: { contains: search, ...ci } },
        { code: { contains: search.toUpperCase() } },
        { city: { contains: search, ...ci } },
        { address: { contains: search, ...ci } },
        ...(digits.length >= 4 ? [{ phone: { contains: digits } }] : []),
      ],
    });
  }
  if (and.length) where.AND = and;
  return where;
}

export async function getLeadForSession(session: Session, id: string) {
  const lead = await db.lead.findFirst({ where: { id, ...leadScope(session) } });
  if (!lead) throw new ApiError(404, "Lead not found");
  return lead;
}

/**
 * Loads who can receive new leads once; each call of the returned function picks the next assignee
 * and remembers it, so a bulk import keeps the round-robin / least-loaded order without more queries.
 */
async function assigneePicker(orgId: string, s: OrgSettings): Promise<() => string | null> {
  if (s.autoAssign === "NONE") return () => null;
  // First touch goes to tele-callers when the company has them, otherwise to field sales.
  for (const role of ["TELECALLER", "FIELD_SALES"] as const) {
    const users = await db.user.findMany({
      where: { organizationId: orgId, role, active: true },
      select: { id: true, _count: { select: { assignedLeads: { where: { stage: { notIn: ["WON", "LOST", "DISQUALIFIED"] } } } } } },
      orderBy: { createdAt: "asc" },
    });
    if (!users.length) continue;
    if (s.autoAssign === "LEAST_LOADED") {
      const load = new Map(users.map((u) => [u.id, u._count.assignedLeads]));
      return () => {
        const id = users.map((u) => u.id).sort((a, b) => load.get(a)! - load.get(b)!)[0];
        load.set(id, load.get(id)! + 1);
        return id;
      };
    }
    // Round-robin: whoever received a lead least recently.
    const last = await db.lead.findMany({
      where: { organizationId: orgId, assignedToId: { in: users.map((u) => u.id) } },
      orderBy: { createdAt: "desc" },
      select: { assignedToId: true },
      take: users.length * 3,
    });
    // Rank = position in the most-recent-first list; users who never got a lead rank last (best).
    const order = last.map((l) => l.assignedToId);
    const rank = (id: string) => (order.indexOf(id) === -1 ? 1e9 : order.indexOf(id));
    return () => {
      const id = users.map((u) => u.id).sort((a, b) => rank(b) - rank(a))[0];
      order.unshift(id);
      return id;
    };
  }
  return () => null;
}

type QualifyInput = Parameters<typeof basicQualification>[0] &
  Pick<Lead, "stage" | "temperature" | "basicQualified"> &
  Partial<Pick<Lead, "segment" | "roofAreaSqft" | "sanctionedLoadKw" | "phase">>;

/** Qualification, score, temperature, sizing and stage for a lead's data, plus the timeline entries for what changed. */
export function qualify(lead: QualifyInput, s: OrgSettings) {
  const basic = basicQualification(lead, s);
  const score = salesScore(lead, s, basic);
  const hasEnergyData = Boolean(lead.monthlyBill || lead.monthlyUnits);
  const sizing = hasEnergyData
    ? sizeSystem(
        {
          monthlyBill: lead.monthlyBill,
          monthlyUnits: lead.monthlyUnits,
          segment: lead.segment,
          roofAreaSqft: lead.roofAreaSqft,
          sanctionedLoadKw: lead.sanctionedLoadKw,
          phase: lead.phase,
        },
        s,
      )
    : null;

  const basicQualified = basic.status === "INCOMPLETE" ? null : basic.status === "QUALIFIED";
  let stage: LeadStage = lead.stage;
  if (basic.status === "DISQUALIFIED" && ["NEW", "CONTACTED", "QUALIFIED"].includes(lead.stage)) stage = "DISQUALIFIED";
  if (basic.status === "QUALIFIED" && ["NEW", "CONTACTED", "DISQUALIFIED"].includes(lead.stage)) stage = "QUALIFIED";

  const data = {
    basicQualified,
    basicCheckReason: [...basic.reasons, ...basic.warnings].join(" ") || null,
    score: score.score,
    temperature: score.temperature,
    scoreBreakdown: { breakdown: score.breakdown, nextActions: score.nextActions, missing: basic.missing } as unknown as Prisma.InputJsonValue,
    recommendedKw: sizing?.recommendedKw ?? null,
    estimatedCost: sizing?.totalCost ?? null,
    subsidyAmount: sizing?.subsidy ?? null,
    stage,
  };
  const qualification =
    lead.basicQualified !== basicQualified && basicQualified !== null
      ? { title: basicQualified ? "Passed basic qualification" : "Failed basic qualification", body: basicQualified ? basic.warnings.join(" ") || null : basic.reasons.join(" ") }
      : null;
  const temperature = lead.temperature !== score.temperature ? { title: `Temperature ${humanize(lead.temperature)} → ${humanize(score.temperature)} (score ${score.score})` } : null;
  const stageChange = lead.stage !== stage ? { title: stageTitle(lead.stage, stage) } : null;
  return { data, qualification, temperature, stageChange };
}

const stageTitle = (from: LeadStage, to: LeadStage) => `Stage ${humanize(from)} → ${humanize(to)}`;

/** Recomputes qualification, score, temperature and sizing; fires automations on changes. */
export async function requalify(leadId: string, actorId?: string | null, opts: { quiet?: boolean } = {}): Promise<Lead> {
  const lead = await db.lead.findUniqueOrThrow({ where: { id: leadId } });
  const org = await db.organization.findUniqueOrThrow({ where: { id: lead.organizationId }, select: { settings: true } });
  const q = qualify(lead, parseSettings(org.settings));
  const { basicQualified, temperature } = q.data;
  const updated = await db.lead.update({ where: { id: lead.id }, data: q.data });

  if (q.qualification) {
    await logActivity({ orgId: lead.organizationId, leadId: lead.id, userId: actorId, type: "QUALIFICATION", ...q.qualification });
    if (!opts.quiet) await fireTrigger(basicQualified ? "LEAD_QUALIFIED" : "LEAD_DISQUALIFIED", {
      orgId: lead.organizationId,
      leadId: lead.id,
      refKey: `basic:${lead.id}:${basicQualified}`,
    });
  }
  if (q.temperature) {
    await logActivity({ orgId: lead.organizationId, leadId: lead.id, userId: actorId, type: "QUALIFICATION", ...q.temperature });
    if (!opts.quiet) await fireTrigger("TEMPERATURE_CHANGED", {
      orgId: lead.organizationId,
      leadId: lead.id,
      refKey: `temp:${lead.id}:${temperature}:${Date.now()}`,
      extra: { previousTemperature: lead.temperature },
    });
  }
  if (q.stageChange) await onStageChanged(updated, lead.stage, actorId, opts);
  return updated;
}

export async function onStageChanged(lead: Lead, from: LeadStage, actorId?: string | null, opts: { quiet?: boolean } = {}) {
  await logActivity({
    orgId: lead.organizationId,
    leadId: lead.id,
    userId: actorId,
    type: "STAGE_CHANGE",
    title: stageTitle(from, lead.stage),
  });
  await queueConversion(lead.organizationId, lead.id, lead.stage);
  if (!opts.quiet) await fireTrigger("STAGE_CHANGED", {
    orgId: lead.organizationId,
    leadId: lead.id,
    refKey: `stage:${lead.id}:${lead.stage}:${Date.now()}`,
    extra: { previousStage: from },
  });
}

export async function changeStage(session: Session, leadId: string, stage: LeadStage, opts: { lostReason?: string | null; dealValue?: number | null } = {}) {
  const lead = await getLeadForSession(session, leadId);
  if (lead.stage === stage) return lead;
  if (stage === "LOST" && !opts.lostReason) throw new ApiError(400, "Please record why the lead was lost");
  const updated = await db.lead.update({
    where: { id: lead.id },
    data: {
      stage,
      lostReason: stage === "LOST" ? opts.lostReason : lead.lostReason,
      wonAt: stage === "WON" ? new Date() : lead.wonAt,
      dealValue: stage === "WON" ? (opts.dealValue ?? lead.dealValue ?? lead.estimatedCost) : lead.dealValue,
    },
  });
  await onStageChanged(updated, lead.stage, session.userId);
  return updated;
}

export interface CreateLeadResult {
  lead: Lead;
  duplicate: boolean;
}

/**
 * Creates a lead from any channel (form, API, CSV, WhatsApp). De-duplicates by phone within the
 * organisation: a repeat enquiry is logged on the existing lead instead of creating a clone.
 */
/** opts.marketingConsent (M3): recorded before LEAD_CREATED fires, so a flow's first Marketing template already carries it.
 * opts.past (L2): an old submission pulled from Meta. No automations, flows or per-lead notifications, and an old "yes" never changes a consent already set. */
export async function createLead(orgId: string, input: LeadCreateInput, actorId?: string | null, opts: { marketingConsent?: { note: string } | null; past?: boolean } = {}): Promise<CreateLeadResult> {
  const formConsent = (leadId: string) =>
    opts.marketingConsent ? setMarketingConsent(orgId, leadId, "OPTED_IN", { method: "website_form", note: opts.marketingConsent.note, actorId }) : null;
  const phone = normalizePhone(input.phone);
  if (!phone) throw new ApiError(400, "Invalid mobile number");

  const existing = await db.lead.findFirst({ where: { organizationId: orgId, phone } });
  if (existing) {
    await logActivity({
      orgId,
      leadId: existing.id,
      userId: actorId,
      type: "SYSTEM",
      title: `Repeat enquiry via ${humanize(input.source ?? "OTHER")}`,
      body: input.campaign ? `Campaign: ${input.campaign}` : undefined,
    });
    if (existing.assignedToId && !opts.past)
      await notify(orgId, existing.assignedToId, "Existing lead enquired again", `${existing.name} · ${existing.code}`, `/leads/${existing.id}`);
    if (!opts.past || !existing.marketingConsent) await formConsent(existing.id);
    return { lead: existing, duplicate: true };
  }

  const org = await db.organization.findUniqueOrThrow({ where: { id: orgId }, select: { settings: true } });
  const s = parseSettings(org.settings);
  let assignedToId = input.assignedToId ?? null;
  if (assignedToId) {
    const ok = await db.user.count({ where: { id: assignedToId, organizationId: orgId, active: true } });
    if (!ok) assignedToId = null;
  }
  assignedToId ??= (await assigneePicker(orgId, s))();

  const { assignedToId: _ignored, phone: _p, ...rest } = input;
  void _ignored;
  void _p;
  const lead = await db.lead.create({
    data: {
      ...rest,
      organizationId: orgId,
      code: await nextLeadCode(orgId),
      phone,
      direction: input.direction ?? defaultDirection(input.source),
      altPhone: input.altPhone ? normalizePhone(input.altPhone) : null,
      state: input.state ?? s.state,
      assignedToId,
      createdById: actorId ?? null,
      pastLead: Boolean(opts.past),
      sitePinned: false,
    },
  });

  await logActivity({
    orgId,
    leadId: lead.id,
    userId: actorId,
    type: "SYSTEM",
    title: `Lead created from ${humanize(lead.source)}`,
  });
  if (assignedToId && !opts.past) {
    await notify(orgId, assignedToId, "New lead assigned to you", `${lead.name} · ${lead.city ?? ""}`, `/leads/${lead.id}`);
  }
  await formConsent(lead.id);
  if (!opts.past) await fireTrigger("LEAD_CREATED", { orgId, leadId: lead.id, refKey: `created:${lead.id}` });
  const final = await requalify(lead.id, actorId, { quiet: opts.past });
  return { lead: final, duplicate: false };
}

export interface ImportRow {
  /** Row number in the file, for error messages. */
  row: number;
  input: LeadCreateInput;
  /** Text for an imported note, or "". */
  note: string;
}

/**
 * Bulk import without automations: the same lead, codes, assignment, score and timeline as
 * createLead, in a fixed number of queries per batch instead of ~14 per lead (each round trip to the
 * database counts). No triggers fire: no welcome message, tasks or flows. Assignees get one
 * notification per batch instead of one per lead. A phone already in the org, or earlier in the
 * batch, is a duplicate: it gets a "Repeat enquiry" entry (and its note) on the existing lead.
 */
export async function importLeads(orgId: string, rows: ImportRow[], actorId: string | null) {
  const errors: { row: number; error: string }[] = [];
  const valid: (ImportRow & { phone: string })[] = [];
  for (const r of rows) {
    const phone = normalizePhone(r.input.phone);
    if (phone) valid.push({ ...r, phone });
    else errors.push({ row: r.row, error: "Invalid mobile number" });
  }
  const [existing, org] = await Promise.all([
    db.lead.findMany({ where: { organizationId: orgId, phone: { in: [...new Set(valid.map((r) => r.phone))] } }, select: { id: true, phone: true } }),
    db.organization.findUniqueOrThrow({ where: { id: orgId }, select: { settings: true } }),
  ]);
  const s = parseSettings(org.settings);
  // Phone → lead id; a phone first seen in this batch is created once, its later rows are duplicates.
  const known = new Map(existing.map((l) => [l.phone, l.id]));
  const seen = new Set(known.keys());
  const fresh: typeof valid = [];
  const repeats: typeof valid = [];
  for (const r of valid) {
    (seen.has(r.phone) ? repeats : fresh).push(r);
    seen.add(r.phone);
  }

  const pick = fresh.length ? await assigneePicker(orgId, s) : () => null;
  const codes = fresh.length ? await nextLeadCodes(orgId, fresh.length) : [];
  const drafts = fresh.map((r, i) => {
    const { assignedToId: _a, phone: _p, ...rest } = r.input;
    void _a;
    void _p;
    const base = {
      ...rest,
      organizationId: orgId,
      code: codes[i],
      phone: r.phone,
      direction: r.input.direction ?? defaultDirection(r.input.source),
      altPhone: r.input.altPhone ? normalizePhone(r.input.altPhone) : null,
      state: r.input.state ?? s.state,
      assignedToId: pick(),
      createdById: actorId,
      sitePinned: false,
    };
    return { r, base, q: qualify({ ...base, stage: "NEW", temperature: "COLD", basicQualified: null }, s) };
  });

  return db.$transaction(
    async (tx) => {
      const created = drafts.length ? await tx.lead.createManyAndReturn({ data: drafts.map((d) => ({ ...d.base, ...d.q.data })), select: { id: true, phone: true, assignedToId: true } }) : [];
      for (const l of created) known.set(l.phone, l.id);
      const activities: Prisma.ActivityCreateManyInput[] = [];
      const add = (leadId: string, type: Prisma.ActivityCreateManyInput["type"], title: string, body?: string | null) =>
        activities.push({ organizationId: orgId, leadId, userId: actorId, type, title, body: body ?? null });
      drafts.forEach((d) => {
        const id = known.get(d.base.phone)!;
        add(id, "SYSTEM", `Lead created from ${humanize(d.base.source ?? "OTHER")}`);
        if (d.q.qualification) add(id, "QUALIFICATION", d.q.qualification.title, d.q.qualification.body);
        if (d.q.temperature) add(id, "QUALIFICATION", d.q.temperature.title);
        if (d.q.stageChange) add(id, "STAGE_CHANGE", d.q.stageChange.title);
        if (d.r.note) add(id, "NOTE", "Note (imported)", d.r.note);
      });
      for (const r of repeats) {
        const id = known.get(r.phone)!;
        add(id, "SYSTEM", `Repeat enquiry via ${humanize(r.input.source ?? "OTHER")}`, r.input.campaign ? `Campaign: ${r.input.campaign}` : null);
        if (r.note) add(id, "NOTE", "Note (imported)", r.note);
      }
      if (activities.length) await tx.activity.createMany({ data: activities });
      const perAssignee = new Map<string, number>();
      for (const l of created) if (l.assignedToId) perAssignee.set(l.assignedToId, (perAssignee.get(l.assignedToId) ?? 0) + 1);
      if (perAssignee.size)
        await tx.notification.createMany({
          data: [...perAssignee].map(([userId, n]) => ({ organizationId: orgId, userId, title: n === 1 ? "New lead assigned to you" : `${n} new leads assigned to you`, body: "From an import", href: "/leads" })),
        });
      return { created: created.length, duplicates: repeats.length, errors };
    },
    { timeout: 30_000 },
  );
}
