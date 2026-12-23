import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// lead-direction: build-docs/features/lead-direction.md AC1–AC10.
const session = { orgId: "", userId: "", role: "OWNER" };
vi.mock("@/lib/auth", async () => {
  const { can } = await import("@/lib/rbac");
  const { ApiError } = await import("@/lib/errors");
  return {
    requireApiSession: async (p?: string) => {
      if (p && !can(session.role as never, p as never)) throw new ApiError(403, "forbidden");
      return session;
    },
  };
});

import { POST as createRoute } from "@/app/api/leads/route";
import { PATCH as patchRoute } from "@/app/api/leads/[id]/route";
import { POST as importRoute } from "@/app/api/leads/import/route";
import { db } from "@/lib/db";
import { createLead, leadListWhere } from "@/lib/services/leads";
import { DEFAULT_SETTINGS } from "@/lib/settings";
import { DEFAULT_SETTINGS as FLOW_DEFAULTS, type FlowGraph } from "@/lib/nurture/types";
import { defaultDirection } from "@/lib/validators";

const json = (url: string, method: string, body: unknown) =>
  new Request(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) as never;
const create = async (body: Record<string, unknown>) => {
  const res = await createRoute(json("https://crm.test/api/leads", "POST", body), { params: Promise.resolve({}) });
  return { status: res.status, json: (await res.json()) as { lead?: { id: string; direction: string } } };
};
const patch = (id: string, body: unknown) => patchRoute(json(`https://crm.test/api/leads/${id}`, "PATCH", body), { params: Promise.resolve({ id }) });
let n = 0;
const phone = () => `98${String(10000000 + ++n).padStart(8, "0")}`;

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 }))); // no outside calls
  await db.flowStep.deleteMany();
  await db.flowRun.deleteMany();
  await db.flow.deleteMany();
  await db.automationRun.deleteMany();
  await db.automationRule.deleteMany();
  await db.task.deleteMany();
  await db.activity.deleteMany();
  await db.lead.deleteMany();
  await db.user.deleteMany();
  await db.organization.deleteMany();
  session.orgId = (await db.organization.create({ data: { name: "Test Co", slug: `t-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object } })).id;
  session.userId = (await db.user.create({ data: { organizationId: session.orgId, name: "Owner", email: `o-${crypto.randomUUID()}@t.test`, passwordHash: "x", role: "OWNER" } })).id;
  session.role = "OWNER";
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AC1–AC3: direction on create", () => {
  it("AC1: a chosen direction is saved whatever the source", async () => {
    const r = await create({ name: "Ravi", phone: phone(), source: "WEBSITE", direction: "OUTBOUND" });
    expect(r.status).toBe(201);
    expect(r.json.lead?.direction).toBe("OUTBOUND");
  });
  it("AC2: no direction → cold call / exhibition are Outbound; channel partner, website, WhatsApp and others are Inbound", async () => {
    const expected: Record<string, string> = { COLD_CALL: "OUTBOUND", EXHIBITION: "OUTBOUND", CHANNEL_PARTNER: "INBOUND", WEBSITE: "INBOUND", WHATSAPP: "INBOUND", WALK_IN: "INBOUND", OTHER: "INBOUND" };
    for (const [source, dir] of Object.entries(expected)) {
      const { lead } = await createLead(session.orgId, { name: "Lead", phone: phone(), source: source as "WEBSITE" });
      expect(lead.direction, source).toBe(dir);
    }
    expect(defaultDirection(undefined)).toBe("INBOUND");
    expect(defaultDirection("SOMETHING_NEW")).toBe("INBOUND");
  });
  it("AC3: an invalid direction is a 400 and no lead is created", async () => {
    const r = await create({ name: "Ravi", phone: phone(), direction: "SIDEWAYS" });
    expect(r.status).toBe(400);
    expect(await db.lead.count()).toBe(0);
  });
  it("AC10: a duplicate create keeps the existing lead's direction", async () => {
    const p = phone();
    await create({ name: "Ravi", phone: p, source: "COLD_CALL" });
    const again = await create({ name: "Ravi", phone: p, source: "WEBSITE", direction: "INBOUND" });
    expect(again.status).toBe(200);
    expect(again.json.lead?.direction).toBe("OUTBOUND");
    expect((await db.lead.findFirstOrThrow()).direction).toBe("OUTBOUND");
  });
});

describe("AC4 + AC5: trigger conditions on direction see it on creation", () => {
  const graph: FlowGraph = {
    nodes: [
      { id: "t", position: { x: 0, y: 0 }, data: { kind: "trigger", trigger: "LEAD_CREATED", keywords: [], conditions: [{ field: "direction", op: "eq", value: "OUTBOUND" }] } },
      { id: "e", position: { x: 0, y: 0 }, data: { kind: "end" } },
    ],
    edges: [{ id: "1", source: "t", sourceHandle: "next", target: "e" }],
  };
  it("AC4: a flow with Direction = Outbound starts for an outbound lead and not for an inbound one", async () => {
    const f = await db.flow.create({ data: { organizationId: session.orgId, name: "Outbound intro", active: true, graph: graph as object, settings: { ...FLOW_DEFAULTS, quietStart: 0, quietEnd: 0 } as object } });
    const out = await createLead(session.orgId, { name: "Out", phone: phone(), source: "WEBSITE", direction: "OUTBOUND" });
    const inb = await createLead(session.orgId, { name: "In", phone: phone(), source: "WEBSITE" });
    expect(await db.flowRun.count({ where: { flowId: f.id, leadId: out.lead.id } })).toBe(1);
    expect(await db.flowRun.count({ where: { flowId: f.id, leadId: inb.lead.id } })).toBe(0);
  });
  it("AC5: an automation rule with Direction = Outbound runs only for the outbound lead", async () => {
    await db.automationRule.deleteMany({ where: { organizationId: session.orgId } });
    const rule = await db.automationRule.create({
      data: { organizationId: session.orgId, name: "Outbound call task", trigger: "LEAD_CREATED", conditions: [{ field: "direction", op: "eq", value: "OUTBOUND" }], actions: [{ type: "CREATE_TASK", title: "Call outbound lead", dueInHours: 1 }] },
    });
    const out = await createLead(session.orgId, { name: "Out", phone: phone(), source: "COLD_CALL" });
    const inb = await createLead(session.orgId, { name: "In", phone: phone(), source: "WEBSITE" });
    expect(await db.task.count({ where: { leadId: out.lead.id, title: { startsWith: "Call outbound lead" } } })).toBe(1);
    expect(await db.task.count({ where: { leadId: inb.lead.id, title: { startsWith: "Call outbound lead" } } })).toBe(0);
    expect(await db.automationRun.count({ where: { ruleId: rule.id } })).toBe(1);
  });
});

describe("AC6: import", () => {
  it("AC6: a valid Direction column is used; blank or unknown falls back to the source default", async () => {
    const res = await importRoute(
      json("https://crm.test/api/leads/import", "POST", {
        rows: [["n", "p", "src", "dir"], ["Asha", phone(), "website", "outbound"], ["Bala", phone(), "cold_call", ""], ["Chitra", phone(), "cold_call", "maybe"], ["Dev", phone(), "website", ""]],
        mapping: ["name", "phone", "source", "direction"],
        source: "OTHER",
      }),
      { params: Promise.resolve({}) },
    );
    expect(res.status).toBe(200);
    const byName = Object.fromEntries((await db.lead.findMany()).map((l) => [l.name, l.direction]));
    expect(byName).toEqual({ Asha: "OUTBOUND", Bala: "OUTBOUND", Chitra: "OUTBOUND", Dev: "INBOUND" });
  });
});

describe("AC7: migration backfill", () => {
  it("AC7: the backfill marks existing cold-call and exhibition leads Outbound and leaves the rest", async () => {
    const sql = fs.readFileSync(path.resolve(__dirname, "../prisma/migrations/20261223030000_lead_direction/migration.sql"), "utf8");
    const update = sql.split("\n").find((l) => l.startsWith("UPDATE"))!;
    for (const source of ["COLD_CALL", "EXHIBITION", "CHANNEL_PARTNER", "WEBSITE"] as const)
      await db.lead.create({ data: { organizationId: session.orgId, code: `LD-${source}`, name: source, phone: phone(), source } }); // pre-feature rows: INBOUND
    await db.$executeRawUnsafe(update);
    const byName = Object.fromEntries((await db.lead.findMany()).map((l) => [l.name, l.direction]));
    expect(byName).toEqual({ COLD_CALL: "OUTBOUND", EXHIBITION: "OUTBOUND", CHANNEL_PARTNER: "INBOUND", WEBSITE: "INBOUND" });
  });
});

describe("AC8 + AC9: edit and list filter", () => {
  it("AC8: switching direction saves it and logs one activity; saving the same value logs nothing", async () => {
    const { lead } = await createLead(session.orgId, { name: "Ravi", phone: phone(), source: "WEBSITE" });
    const log = () => db.activity.count({ where: { leadId: lead.id, title: { startsWith: "Direction changed" } } });
    expect((await patch(lead.id, { direction: "OUTBOUND" })).status).toBe(200);
    expect((await db.lead.findUniqueOrThrow({ where: { id: lead.id } })).direction).toBe("OUTBOUND");
    expect(await log()).toBe(1);
    await patch(lead.id, { direction: "OUTBOUND" });
    expect(await log()).toBe(1);
    expect((await patch(lead.id, { direction: "BAD" })).status).toBe(400);
  });
  it("AC8: a user without leads:edit can't change it", async () => {
    const { lead } = await createLead(session.orgId, { name: "Ravi", phone: phone(), source: "WEBSITE" });
    session.role = "INSTALLER";
    expect((await patch(lead.id, { direction: "OUTBOUND" })).status).toBe(403);
    expect((await db.lead.findUniqueOrThrow({ where: { id: lead.id } })).direction).toBe("INBOUND");
  });
  it("AC9: ?direction=OUTBOUND lists only outbound leads; an unknown value is ignored", async () => {
    await createLead(session.orgId, { name: "Out", phone: phone(), source: "COLD_CALL" });
    await createLead(session.orgId, { name: "In", phone: phone(), source: "WEBSITE" });
    const s = { orgId: session.orgId, userId: session.userId, role: "OWNER" } as never;
    const names = async (q: string) => (await db.lead.findMany({ where: leadListWhere(new URLSearchParams(q), s) })).map((l) => l.name).sort();
    expect(await names("direction=OUTBOUND")).toEqual(["Out"]);
    expect(await names("direction=SIDEWAYS")).toEqual(["In", "Out"]);
  });
});
