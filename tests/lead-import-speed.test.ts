import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// import-column-mapping AC10–AC12 (build-docs/features/import-column-mapping.md): fast bulk import,
// the automations checkbox, and the same lead as createLead. Queries are counted through a wrapped client.
const counter = { n: 0 };
vi.mock("@/lib/db", async (orig) => {
  const m = (await orig()) as { db: import("@prisma/client").PrismaClient };
  const db = m.db.$extends({ query: { $allModels: { async $allOperations({ args, query }) { counter.n++; return query(args); } } } });
  return { ...m, db };
});
const session = { orgId: "", userId: "", role: "OWNER" };
vi.mock("@/lib/auth", () => ({ requireApiSession: async () => session }));

import { POST } from "@/app/api/leads/import/route";
import { db } from "@/lib/db";
import { provisionOrganization } from "@/lib/services/tenant";
import { createLead } from "@/lib/services/leads";
import { seal } from "@/lib/secret-box";

let fetchMock: ReturnType<typeof vi.fn>;
const phone = (i: number) => `98762${String(i).padStart(5, "0")}`;
const post = async (rows: string[][], extra: Record<string, unknown> = {}) => {
  counter.n = 0;
  const res = await POST(
    new Request("https://crm.test/api/leads/import", { method: "POST", body: JSON.stringify({ rows: [["Name", "Phone", "Bill", "Own", "Notes"], ...rows], mapping: ["name", "phone", "monthlyBill", "ownsProperty", "notes"], source: "INDIAMART", ...extra }) }) as never,
    { params: Promise.resolve({}) },
  );
  return { status: res.status, json: (await res.json()) as { created: number; duplicates: number; failed: number; errors: { row: number; error: string }[] }, queries: counter.n };
};
const telecaller = (name: string) => db.user.create({ data: { organizationId: session.orgId, name, email: `${name}-${crypto.randomUUID()}@t.test`, passwordHash: "x", role: "TELECALLER" } });

beforeEach(async () => {
  vi.stubEnv("WASI_URL", "https://wasi.test");
  vi.stubEnv("DATA_ENCRYPTION_KEY", crypto.randomBytes(32).toString("base64"));
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: crypto.randomUUID(), meta_message_id: `wamid.${crypto.randomUUID()}` }), { status: 201, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "error").mockImplementation(() => {});
  // A tenant as production creates it: default templates and the "Welcome every new lead" rule; WhatsApp connected.
  const { org, owner } = (await provisionOrganization(db as never, { orgName: `Speed ${crypto.randomUUID()}`, ownerName: "Owner", email: `o-${crypto.randomUUID()}@t.test`, password: "x".repeat(10) })) as never as {
    org: { id: string };
    owner: { id: string };
  };
  await db.organization.update({ where: { id: org.id }, data: { wasiStatus: "connected", wasiApiKeyEnc: seal("wasi_live_K") } });
  session.orgId = org.id;
  session.userId = owner.id;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AC10: without automations a batch is a few queries and sends nothing", () => {
  it("AC10: 100 new leads in at most 15 queries; no WhatsApp call, task, automation run or flow", async () => {
    await telecaller("Asha");
    const rows = Array.from({ length: 100 }, (_, i) => [`Lead ${i}`, phone(i), "3000", "yes", i % 2 ? "call evening" : ""]);
    const r = await post(rows);
    expect(r.json).toMatchObject({ created: 100, duplicates: 0, failed: 0 });
    expect(r.queries).toBeLessThanOrEqual(15);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await db.whatsAppMessage.count({ where: { organizationId: session.orgId } })).toBe(0);
    expect(await db.task.count({ where: { organizationId: session.orgId } })).toBe(0);
    // Scoped to this org: test.db is shared across files, and other files leave runs for their own orgs.
    const rules = await db.automationRule.findMany({ where: { organizationId: session.orgId }, select: { id: true } });
    expect(await db.automationRun.count({ where: { ruleId: { in: rules.map((r) => r.id) } } })).toBe(0);
  });
  it("AC10: 100 duplicates in at most 6 queries", async () => {
    const rows = Array.from({ length: 100 }, (_, i) => [`Lead ${i}`, phone(i), "", "", "again"]);
    await post(rows);
    const r = await post(rows);
    expect(r.json).toMatchObject({ created: 0, duplicates: 100 });
    expect(r.queries).toBeLessThanOrEqual(6);
  });
  it("AC10: codes are consecutive and unique, continuing the org's sequence", async () => {
    await createLead(session.orgId, { name: "First", phone: phone(900) });
    const r = await post([["Ann", phone(1), "", "", ""], ["Ben", phone(2), "", "", ""]]);
    expect(r.json).toMatchObject({ created: 2 });
    const codes = (await db.lead.findMany({ where: { organizationId: session.orgId }, orderBy: { code: "asc" }, select: { code: true } })).map((l) => l.code);
    expect(codes).toEqual(["LD-00001", "LD-00002", "LD-00003"]);
  });
  it("AC10: round-robin spreads a batch evenly over the tele-callers; each gets one notification", async () => {
    const [a, b, c] = [await telecaller("A"), await telecaller("B"), await telecaller("C")];
    await post(Array.from({ length: 9 }, (_, i) => [`L${i}`, phone(i), "", "", ""]));
    const counts = await db.lead.groupBy({ by: ["assignedToId"], where: { organizationId: session.orgId }, _count: true });
    expect(Object.fromEntries(counts.map((x) => [x.assignedToId, x._count]))).toEqual({ [a.id]: 3, [b.id]: 3, [c.id]: 3 });
    const notes = await db.notification.findMany({ where: { organizationId: session.orgId, userId: { in: [a.id, b.id, c.id] } } });
    expect(notes.map((n) => n.title)).toEqual(["3 new leads assigned to you", "3 new leads assigned to you", "3 new leads assigned to you"]);
  });
  it("AC10: the same phone twice in one batch → one lead, one duplicate, both notes on it", async () => {
    const r = await post([["Priya", phone(1), "", "", "first"], ["Priya R", `+91 ${phone(1)}`, "", "", "second"]]);
    expect(r.json).toMatchObject({ created: 1, duplicates: 1 });
    const [lead] = await db.lead.findMany({ where: { organizationId: session.orgId } });
    expect((await db.activity.findMany({ where: { leadId: lead.id, type: "NOTE" }, orderBy: { createdAt: "asc" } })).map((a) => a.body).sort()).toEqual(["Notes: first", "Notes: second"]);
  });
  it("AC10: a phone that can't be normalised is reported with its row; the rest import", async () => {
    const r = await post([["Bad", "00000 00000", "", "", ""], ["Good", phone(5), "", "", ""]]);
    expect(r.json).toMatchObject({ created: 1, failed: 1 });
    expect(r.json.errors[0]).toEqual({ row: 2, error: "Invalid mobile number" });
  });
});

describe("AC11: the checkbox runs automations", () => {
  it("AC11: automations on → the welcome rule runs (WhatsApp attempted, call task created)", async () => {
    const r = await post([["Priya", phone(1), "", "", ""]], { automations: true });
    expect(r.json).toMatchObject({ created: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await db.whatsAppMessage.count({ where: { organizationId: session.orgId, templateKey: "welcome" } })).toBe(1);
    expect(await db.task.count({ where: { organizationId: session.orgId } })).toBe(1);
  });
});

describe("AC12: the bulk path stores the same lead as createLead", () => {
  it("AC12: score, temperature, qualification, stage, sizing and timeline titles match", async () => {
    // Automations off for both: a successful welcome message marks the lead contacted (+7 engagement), which is the rule's doing, not scoring.
    await db.automationRule.updateMany({ where: { organizationId: session.orgId }, data: { active: false } });
    const input = { name: "Same", monthlyBill: 4200, ownsProperty: true, segment: "RESIDENTIAL" as const, city: "Chennai", source: "INDIAMART" as const };
    const viaCreate = (await createLead(session.orgId, { ...input, phone: phone(1) })).lead;
    await post([["Same", phone(2), "4200", "yes", ""]], {});
    const viaImport = await db.lead.findFirstOrThrow({ where: { organizationId: session.orgId, phone: { contains: phone(2) } } });
    const pick = (l: typeof viaImport) => ({
      score: l.score, temperature: l.temperature, basicQualified: l.basicQualified, basicCheckReason: l.basicCheckReason, stage: l.stage,
      recommendedKw: l.recommendedKw, estimatedCost: l.estimatedCost, subsidyAmount: l.subsidyAmount, scoreBreakdown: l.scoreBreakdown, state: l.state,
    });
    expect(pick(viaImport)).toEqual(pick(viaCreate));
    const titles = async (id: string) => (await db.activity.findMany({ where: { leadId: id }, select: { title: true } })).map((a) => a.title).sort();
    expect(await titles(viaImport.id)).toEqual(await titles(viaCreate.id));
  });
});
