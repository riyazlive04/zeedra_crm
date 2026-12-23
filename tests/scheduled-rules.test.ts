import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { fireTrigger, runScheduledAutomations } from "@/lib/automation/engine";
import type { Action, Condition, Trigger } from "@/lib/automation/types";

// Each scheduled rule runs for its own delay only, and a no-contact nudge doesn't restart the silence.
const HOUR = 3_600_000, DAY = 24 * HOUR;
let n = 0, orgId = "", userId = "";
const send: Action = { type: "SEND_WHATSAPP", templateKey: "note" };
const task: Action = { type: "CREATE_TASK", title: "Call", dueInHours: 1 };
const rule = (trigger: Trigger, delayMinutes: number, action: Action, conditions: Condition[] = []) =>
  db.automationRule.create({ data: { organizationId: orgId, name: `${trigger} ${delayMinutes}`, trigger, delayMinutes, conditions: conditions as object[], actions: [action] as object[] } });
const lead = (data: object = {}) => db.lead.create({ data: { organizationId: orgId, code: `S${++n}`, name: "Ravi", phone: `91980${String(n).padStart(7, "0")}`, assignedToId: userId, ...data } });
const runs = (r: { id: string }) => db.automationRun.count({ where: { ruleId: r.id } });
const sent = (l: { id: string }) => db.whatsAppMessage.count({ where: { leadId: l.id, direction: "OUT" } });
const quote = (leadId: string, validUntil: Date) => ({
  organizationId: orgId, leadId, createdById: userId, number: `Q${++n}`, status: "SENT" as const, validUntil, lineItems: [],
  systemKw: 3, panelBrand: "P", panelWattage: 550, panelCount: 6, inverterBrand: "I", inverterKw: 3, subtotal: 1, gstRate: 0, gstAmount: 0, totalAmount: 1, subsidyAmount: 0,
  netCost: 1, annualGenerationKwh: 1, annualSavings: 1, paybackYears: 1, savings25Years: 1, co2TonnesPerYear: 1,
});
const at = (ms: number) => new Date(Date.now() + ms);

beforeEach(async () => {
  await db.automationRule.deleteMany({ where: { organizationId: orgId } });
  const slug = `sched-${Date.now()}-${++n}`;
  orgId = (await db.organization.create({ data: { name: slug, slug, apiKey: slug, settings: {} } })).id;
  userId = (await db.user.create({ data: { organizationId: orgId, name: "Asha", email: `${slug}@example.test`, passwordHash: "x" } })).id;
  await db.messageTemplate.create({ data: { organizationId: orgId, key: "note", name: "Note", body: "Hello" } });
});

describe("scheduled rules with different delays", () => {
  it("24-hour and 2-hour visit reminders: one message each, at their own time", async () => {
    const day = await rule("APPOINTMENT_REMINDER", 1440, send), hours = await rule("APPOINTMENT_REMINDER", 120, send);
    const l = await lead();
    const startAt = at(23 * HOUR);
    await db.appointment.create({ data: { organizationId: orgId, leadId: l.id, assignedToId: userId, startAt, endAt: new Date(startAt.getTime() + HOUR) } });
    await runScheduledAutomations();
    await runScheduledAutomations();
    expect([await sent(l), await runs(day), await runs(hours)]).toEqual([1, 1, 0]);
    await runScheduledAutomations(new Date(startAt.getTime() - HOUR));
    await runScheduledAutomations(new Date(startAt.getTime() - HOUR));
    expect([await sent(l), await runs(day), await runs(hours)]).toEqual([2, 1, 1]);
  });

  it("5-day and 2-day quotation expiry rules each run at their own time", async () => {
    const five = await rule("QUOTATION_EXPIRING", 5 * 1440, task), two = await rule("QUOTATION_EXPIRING", 2 * 1440, task);
    const l = await lead();
    await db.quotation.create({ data: quote(l.id, at(4 * DAY)) });
    await runScheduledAutomations();
    expect([await runs(five), await runs(two)]).toEqual([1, 0]);
    await runScheduledAutomations(at(3 * DAY));
    expect([await runs(five), await runs(two)]).toEqual([1, 1]);
  });

  it("an event trigger still runs every matching rule", async () => {
    const a = await rule("LEAD_CREATED", 0, task), b = await rule("LEAD_CREATED", 0, task);
    const l = await lead();
    expect(await fireTrigger("LEAD_CREATED", { orgId, leadId: l.id, refKey: `created:${l.id}` })).toBe(2);
    expect([await runs(a), await runs(b)]).toEqual([1, 1]);
  });
});

describe("no-contact rules", () => {
  it("3-day nudge goes out once per silence, and the 7-day rule waits for day 7", async () => {
    const three = await rule("NO_RESPONSE", 3 * 1440, send), seven = await rule("NO_RESPONSE", 7 * 1440, task);
    const lastContactAt = at(-4 * DAY);
    const l = await lead({ lastContactAt });
    await runScheduledAutomations();
    expect([await sent(l), await runs(three), await runs(seven)]).toEqual([1, 1, 0]);
    expect((await db.lead.findUniqueOrThrow({ where: { id: l.id } })).lastContactAt).toEqual(lastContactAt);
    await runScheduledAutomations(at(4 * DAY));
    await runScheduledAutomations(at(20 * DAY));
    expect([await sent(l), await runs(three), await runs(seven)]).toEqual([1, 1, 1]);
    // The customer wrote back, then went silent again: a new silence, a new nudge.
    await db.lead.update({ where: { id: l.id }, data: { lastContactAt: new Date() } });
    await runScheduledAutomations(at(4 * DAY));
    expect(await sent(l)).toBe(2);
  });

  it("other automated messages still count as contact", async () => {
    await rule("LEAD_CREATED", 0, send);
    const l = await lead();
    await fireTrigger("LEAD_CREATED", { orgId, leadId: l.id, refKey: `created:${l.id}` });
    expect((await db.lead.findUniqueOrThrow({ where: { id: l.id } })).lastContactAt).not.toBeNull();
  });

  it("a due lead is reached behind 500 that don't match, and closed leads are left alone", async () => {
    const r = await rule("NO_RESPONSE", 60, task, [{ field: "temperature", op: "eq", value: "HOT" }]);
    const old = { createdAt: at(-DAY) };
    await db.lead.createMany({ data: Array.from({ length: 500 }, (_, i) => ({ id: `a-${orgId}-${String(i).padStart(3, "0")}`, organizationId: orgId, code: `C${i}`, name: "Cold", phone: `9170${String(i).padStart(8, "0")}`, ...old })) });
    const hot = await lead({ id: `b-${orgId}`, temperature: "HOT", ...old });
    await lead({ id: `c-${orgId}`, temperature: "HOT", stage: "LOST", ...old });
    await runScheduledAutomations();
    expect((await db.automationRun.findMany({ where: { ruleId: r.id } })).map((x) => x.refKey)).toEqual([`stale:${hot.id}:${hot.createdAt.toISOString()}`]);
  });
});
