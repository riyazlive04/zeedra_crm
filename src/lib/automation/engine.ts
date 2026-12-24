import "server-only";
import { ownValues } from "../template-rules";
import { Prisma, type Lead } from "@prisma/client";
import { format } from "date-fns";
import { db } from "../db";
import { parseSettings } from "../settings";
import { billFromUnits, sizeSystem } from "../solar/sizing";
import { loanPlan } from "../solar/finance";
import { formatINR } from "../text";
import { sendWhatsApp } from "../whatsapp";
import { logActivity, notify } from "../activity";
import { evaluateConditions, type Action, type Condition, type Trigger } from "./types";
import { flowOwnsConversation, inActiveFlow, startFlowsForTrigger } from "../nurture/engine";
import { FLOW_OWNED_TRIGGERS } from "../nurture/types";

type LeadWithUser = Lead & { assignedTo?: { name: string; phone: string | null } | null };

/** Variables available to every WhatsApp template ({{name}}, {{kw}}, {{savings}} …). */
export async function leadTemplateVars(lead: LeadWithUser, extra: Record<string, string | number | null | undefined> = {}) {
  const org = await db.organization.findUniqueOrThrow({ where: { id: lead.organizationId } });
  const s = parseSettings(org.settings);
  const sizing = sizeSystem(
    {
      monthlyBill: lead.monthlyBill,
      monthlyUnits: lead.monthlyUnits,
      segment: lead.segment,
      roofAreaSqft: lead.roofAreaSqft,
      sanctionedLoadKw: lead.sanctionedLoadKw,
      phase: lead.phase,
    },
    s,
  );
  const loan = loanPlan(sizing.netCost, sizing.monthlySavings, s.loanRatePct, s.loanTenureMonths, s.loanDownPaymentPct);
  const assignee =
    lead.assignedTo ??
    (lead.assignedToId ? await db.user.findUnique({ where: { id: lead.assignedToId }, select: { name: true, phone: true } }) : null);
  return {
    name: lead.name.split(" ")[0],
    fullName: lead.name,
    company: org.name,
    companyPhone: org.phone ?? "",
    leadCode: lead.code,
    city: lead.city ?? "",
    // From the units when only those are known; with neither, no estimate exists and a template needing {{bill}} is refused.
    bill: lead.monthlyBill ? formatINR(lead.monthlyBill) : sizing.monthlyUnits > 0 ? formatINR(Math.round(billFromUnits(sizing.monthlyUnits, s))) : "",
    units: sizing.monthlyUnits,
    kw: sizing.recommendedKw,
    panels: sizing.panelCount,
    panelWattage: sizing.panelWattage,
    cost: formatINR(sizing.totalCost),
    subsidy: formatINR(sizing.subsidy),
    netCost: formatINR(sizing.netCost),
    savings: formatINR(sizing.monthlySavings),
    annualSavings: formatINR(sizing.annualSavings),
    payback: sizing.paybackYears,
    emi: formatINR(loan.emi),
    loanTenure: Math.round(s.loanTenureMonths / 12),
    salesperson: assignee?.name ?? org.name,
    // The business WhatsApp number last: the customer can always reach that one.
    salespersonPhone: assignee?.phone || org.phone || org.wasiPhoneNumber || "",
    ...extra,
  };
}

export interface FireContext {
  orgId: string;
  leadId?: string | null;
  /** Unique reference for idempotency (e.g. appointment id). Defaults to leadId + timestamp for events. */
  refKey?: string;
  extra?: Record<string, unknown>;
  vars?: Record<string, string | number | null | undefined>;
  /** Scheduled triggers: run only this rule. Each has its own delay, so the others with the same trigger may not be due yet. */
  ruleId?: string;
  /** A WhatsApp flow already answered this event (e.g. a keyword bot replied to the inbound message). */
  flowHandled?: boolean;
}

/**
 * Runs every active rule for this trigger whose conditions match. Failures are recorded but never
 * thrown — automations must not break the user action that triggered them.
 */
export async function fireTrigger(trigger: Trigger, ctx: FireContext): Promise<number> {
  // WhatsApp nurture flows listen to the same events.
  await startFlowsForTrigger(trigger, ctx).catch((e) => console.error("[flows] start failed", e));
  const rules = await db.automationRule.findMany({ where: { organizationId: ctx.orgId, trigger, active: true, id: ctx.ruleId } });
  if (!rules.length) return 0;

  const lead = ctx.leadId
    ? await db.lead.findFirst({
        where: { id: ctx.leadId, organizationId: ctx.orgId },
        include: { assignedTo: { select: { name: true, phone: true } } },
      })
    : null;
  const evalCtx: Record<string, unknown> = { ...(lead ?? {}), ...(ctx.extra ?? {}) };
  let ran = 0;
  // One conversation owner: when a live flow has just messaged this lead (or is nurturing a silent
  // one), a rule's WhatsApp message on the same kind of event is skipped. Its other actions still run.
  let flowOwned: boolean | null = null;
  const skipWhatsApp = async () => {
    if (!lead || !FLOW_OWNED_TRIGGERS.includes(trigger)) return false;
    flowOwned ??= !!ctx.flowHandled || (await flowOwnsConversation(lead.id)) || (trigger === "NO_RESPONSE" && (await inActiveFlow(lead.id)));
    return flowOwned;
  };

  for (const rule of rules) {
    if (!evaluateConditions((rule.conditions as unknown as Condition[]) ?? [], evalCtx)) continue;
    const refKey = ctx.refKey ?? `${ctx.leadId ?? "org"}:${Date.now()}`;
    try {
      await db.automationRun.create({ data: { ruleId: rule.id, refKey } });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") continue; // already ran
      throw e;
    }
    const errors: string[] = [];
    const notes: string[] = [];
    for (const action of (rule.actions as unknown as Action[]) ?? []) {
      try {
        if (action.type === "SEND_WHATSAPP" && (await skipWhatsApp())) {
          notes.push("WhatsApp message skipped because a WhatsApp flow is already talking to this lead");
          continue;
        }
        await runAction(action, ctx, lead, rule.name, trigger);
      } catch (e) {
        errors.push(`${action.type}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    ran++;
    await db.automationRule.update({ where: { id: rule.id }, data: { runCount: { increment: 1 }, lastRunAt: new Date() } });
    if (errors.length || notes.length)
      await db.automationRun.update({
        where: { ruleId_refKey: { ruleId: rule.id, refKey } },
        data: { status: errors.length ? "ERROR" : "OK", detail: [...errors, ...notes].join("; ").slice(0, 1000) },
      });
    if (lead)
      await logActivity({
        orgId: ctx.orgId,
        leadId: lead.id,
        type: "AUTOMATION",
        title: `Automation: ${rule.name}`,
        body: errors.length ? `Completed with errors: ${errors.join("; ")}` : notes.length ? notes.join("; ") : undefined,
      });
  }
  return ran;
}

async function runAction(action: Action, ctx: FireContext, lead: LeadWithUser | null, ruleName: string, trigger: Trigger) {
  switch (action.type) {
    case "SEND_WHATSAPP": {
      if (!lead) throw new Error("No lead in context");
      if (!lead.whatsappOptIn) return;
      // T3: the rule's fixed values for the template's own variables; Zeedra's own come from the lead.
      const vars = { ...(await leadTemplateVars(lead, ctx.vars)), ...ownValues(action.params) };
      const r = await sendWhatsApp({
        orgId: ctx.orgId,
        phone: lead.phone,
        templateKey: action.templateKey,
        vars,
        leadId: lead.id,
        automated: true,
        // A no-contact nudge isn't contact: it would restart the silence, repeat forever and keep longer rules from ever running.
        countsAsContact: trigger !== "NO_RESPONSE",
      });
      if (r.status === "FAILED") throw new Error(r.error ?? "WhatsApp send failed");
      return;
    }
    case "CREATE_TASK": {
      await db.task.create({
        data: {
          organizationId: ctx.orgId,
          leadId: lead?.id,
          assignedToId: lead?.assignedToId,
          title: lead ? `${action.title} · ${lead.name}` : action.title,
          dueAt: new Date(Date.now() + action.dueInHours * 3_600_000),
          priority: action.priority ?? "NORMAL",
        },
      });
      return;
    }
    case "NOTIFY_ASSIGNEE": {
      if (lead?.assignedToId)
        await notify(ctx.orgId, lead.assignedToId, action.title, `${lead.name} · ${lead.code}`, `/leads/${lead.id}`);
      return;
    }
    case "NOTIFY_MANAGERS": {
      const managers = await db.user.findMany({
        where: { organizationId: ctx.orgId, active: true, role: { in: ["OWNER", "ADMIN", "SALES_MANAGER"] } },
        select: { id: true },
      });
      const href = typeof ctx.extra?.href === "string" ? ctx.extra.href : lead ? `/leads/${lead.id}` : undefined;
      await Promise.all(
        managers.map((m) => notify(ctx.orgId, m.id, action.title, lead ? `${lead.name} · ${lead.code} (${ruleName})` : ruleName, href)),
      );
      return;
    }
    case "SET_FOLLOW_UP": {
      if (lead) await db.lead.update({ where: { id: lead.id }, data: { nextFollowUpAt: new Date(Date.now() + action.inHours * 3_600_000) } });
      return;
    }
  }
}

/** Most no-contact runs per rule and scheduler run; the rest go out on the next one. */
const STALE_BATCH = 500;

/**
 * Time-based automations. Called by /api/cron/run every 5–15 minutes from an external scheduler.
 * Each rule's delayMinutes is the look-ahead / inactivity threshold; AutomationRun keeps it idempotent.
 */
export async function runScheduledAutomations(now = new Date()) {
  const summary: Record<string, number> = { reminders: 0, noResponse: 0, expiring: 0, expired: 0 };

  const reminderRules = await db.automationRule.findMany({ where: { trigger: "APPOINTMENT_REMINDER", active: true } });
  for (const rule of reminderRules) {
    const horizon = new Date(now.getTime() + rule.delayMinutes * 60_000);
    const appts = await db.appointment.findMany({
      where: { organizationId: rule.organizationId, status: "SCHEDULED", startAt: { gt: now, lte: horizon } },
      include: { assignedTo: { select: { name: true, phone: true } } },
    });
    for (const a of appts) {
      summary.reminders += await fireTrigger("APPOINTMENT_REMINDER", {
        orgId: rule.organizationId,
        ruleId: rule.id,
        leadId: a.leadId,
        refKey: `appt:${a.id}:${rule.delayMinutes}`,
        extra: { appointmentType: a.type },
        vars: {
          date: format(a.startAt, "EEE, d MMM"),
          time: format(a.startAt, "h:mm a"),
          salesperson: a.assignedTo.name,
          salespersonPhone: a.assignedTo.phone ?? "",
        },
      });
    }
  }

  const staleRules = await db.automationRule.findMany({ where: { trigger: "NO_RESPONSE", active: true } });
  for (const rule of staleRules) {
    const cutoff = new Date(now.getTime() - rule.delayMinutes * 60_000);
    let fired = 0;
    // Page through every silent lead; matching and already-handled leads are sorted out here, so only due ones cost a run.
    for (let after: string | undefined; fired < STALE_BATCH; ) {
      const leads = await db.lead.findMany({
        where: {
          organizationId: rule.organizationId,
          stage: { notIn: ["WON", "LOST", "DISQUALIFIED"] },
          OR: [{ lastContactAt: { lt: cutoff } }, { lastContactAt: null, createdAt: { lt: cutoff } }],
          // A past lead pulled from Meta isn't nudged until someone has contacted it.
          NOT: { pastLead: true, lastContactAt: null },
          id: { gt: after },
        },
        orderBy: { id: "asc" },
        take: STALE_BATCH,
      });
      const due = leads
        .filter((l) => evaluateConditions((rule.conditions as unknown as Condition[]) ?? [], l as unknown as Record<string, unknown>))
        .map((l) => ({ id: l.id, refKey: `stale:${l.id}:${(l.lastContactAt ?? l.createdAt).toISOString()}` }));
      const runs = await db.automationRun.findMany({ where: { ruleId: rule.id, refKey: { in: due.map((l) => l.refKey) } }, select: { refKey: true } });
      const done = new Set(runs.map((r) => r.refKey));
      for (const l of due.filter((x) => !done.has(x.refKey)).slice(0, STALE_BATCH - fired)) {
        fired += await fireTrigger("NO_RESPONSE", { orgId: rule.organizationId, ruleId: rule.id, leadId: l.id, refKey: l.refKey });
      }
      if (leads.length < STALE_BATCH) break;
      after = leads[leads.length - 1].id;
    }
    summary.noResponse += fired;
  }

  const expiringRules = await db.automationRule.findMany({ where: { trigger: "QUOTATION_EXPIRING", active: true } });
  for (const rule of expiringRules) {
    const horizon = new Date(now.getTime() + rule.delayMinutes * 60_000);
    const quotes = await db.quotation.findMany({
      where: { organizationId: rule.organizationId, status: "SENT", validUntil: { gt: now, lte: horizon } },
      select: { id: true, leadId: true, number: true, validUntil: true },
    });
    for (const q of quotes) {
      summary.expiring += await fireTrigger("QUOTATION_EXPIRING", {
        orgId: rule.organizationId,
        ruleId: rule.id,
        leadId: q.leadId,
        refKey: `qexp:${q.id}`,
        vars: { quoteNumber: q.number, validUntil: format(q.validUntil, "d MMM yyyy") },
      });
    }
  }

  const expired = await db.quotation.updateMany({
    where: { status: { in: ["DRAFT", "SENT"] }, validUntil: { lt: now } },
    data: { status: "EXPIRED" },
  });
  summary.expired = expired.count;

  // Housekeeping: drop rate-limit windows and old idempotency rows.
  await db.rateLimit.deleteMany({ where: { resetAt: { lt: now } } });
  await db.automationRun.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - 90 * 86_400_000) } } });
  return summary;
}
