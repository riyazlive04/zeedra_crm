import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { seal } from "@/lib/secret-box";
import { startFlow } from "@/lib/nurture/engine";
import { createLead } from "@/lib/services/leads";
import { DEFAULT_SETTINGS as FLOW_DEFAULTS, validateFlow, type FlowGraph } from "@/lib/nurture/types";
import { DEFAULT_SETTINGS } from "@/lib/settings";

// M2: flow step "Record marketing consent" (build-docs/features/marketing-consent.md AC5).
const PHONE = "919822222222";
let fetchMock: ReturnType<typeof vi.fn>;
let orgId: string;
let leadId: string;

const graph = (value: string): FlowGraph => ({
  nodes: [
    { id: "t", position: { x: 0, y: 0 }, data: { kind: "trigger", trigger: "MANUAL", keywords: [], conditions: [] } },
    { id: "a", position: { x: 0, y: 0 }, data: { kind: "action", action: { type: "SET_MARKETING_CONSENT", value } as never } },
    { id: "m", position: { x: 0, y: 0 }, data: { kind: "message", templateKey: "offer", body: "", buttons: [] } },
    { id: "e", position: { x: 0, y: 0 }, data: { kind: "end" } },
  ],
  edges: [
    { id: "1", source: "t", sourceHandle: "next", target: "a" },
    { id: "2", source: "a", sourceHandle: "next", target: "m" },
    { id: "3", source: "m", sourceHandle: "next", target: "e" },
  ],
});
const makeFlow = (value: string) =>
  db.flow.create({
    data: { organizationId: orgId, name: "Updates opt-in", active: true, graph: graph(value) as object, settings: { ...FLOW_DEFAULTS, quietStart: 0, quietEnd: 0 } as object },
  });
const lead = () => db.lead.findUniqueOrThrow({ where: { id: leadId } });

beforeEach(async () => {
  vi.stubEnv("WASI_URL", "https://wasi.test");
  vi.stubEnv("DATA_ENCRYPTION_KEY", crypto.randomBytes(32).toString("base64"));
  for (const m of ["log", "info", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {});
  let i = 0;
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: `msg_${++i}`, status: "sent", meta_message_id: `wamid.f${i}` }), { status: 201, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
  await db.flowStep.deleteMany();
  await db.flowRun.deleteMany();
  await db.flow.deleteMany();
  await db.activity.deleteMany();
  await db.whatsAppMessage.deleteMany();
  await db.messageTemplate.deleteMany();
  await db.lead.deleteMany();
  await db.organization.deleteMany();
  orgId = (await db.organization.create({
    data: { name: "Test Co", slug: `t-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object, wasiStatus: "connected", wasiApiKeyEnc: seal("wasi_live_KEY") },
  })).id;
  leadId = (await db.lead.create({ data: { organizationId: orgId, code: "LD-1", name: "Ravi", phone: PHONE } })).id;
  await db.messageTemplate.create({ data: { organizationId: orgId, key: "offer", name: "offer", category: "MARKETING", body: "Hi {{name}}, a free call this week?", metaTemplateName: "offer", wasiStatus: "approved" } });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("M2 AC5: the flow step records consent and the next Marketing template carries optIn", () => {
  it("M2 AC5: switch on → lead OPTED_IN (method other, note names the flow) and the template goes out with optIn", async () => {
    const f = await makeFlow("OPTED_IN");
    expect(validateFlow(graph("OPTED_IN"))).toEqual([]);
    await startFlow(f, leadId);
    expect(await lead()).toMatchObject({ marketingConsent: "OPTED_IN", marketingConsentMethod: "other", marketingConsentNote: "Agreed in WhatsApp chat · flow Updates opt-in" });
    const sent = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(sent.optIn).toEqual({ method: "other", note: "Agreed in WhatsApp chat · flow Updates opt-in" });
  });

  it("M2 AC5: switch off → lead OPTED_OUT, the Marketing template is refused and Wasi is never called", async () => {
    const f = await makeFlow("OPTED_OUT");
    await startFlow(f, leadId);
    expect((await lead()).marketingConsent).toBe("OPTED_OUT");
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await db.flowRun.findFirstOrThrow({ where: { leadId } })).status).toBe("FAILED");
  });

  it("M2: an unknown value (hand-edited graph) fails only that step and leaves consent unknown", async () => {
    const f = await makeFlow("MAYBE");
    await startFlow(f, leadId);
    expect((await lead()).marketingConsent).toBeNull();
    const step = await db.flowStep.findFirstOrThrow({ where: { nodeId: "a" } });
    expect(step.outcome).toMatch(/^failed: Unknown consent value/);
  });
});

describe("M3: form consent is saved before LEAD_CREATED, so the flow's first template carries it", () => {
  it("M3: a new form lead with consent → the LEAD_CREATED flow's Marketing template goes out with optIn website_form", async () => {
    const g = graph("OPTED_IN");
    g.nodes[0].data = { kind: "trigger", trigger: "LEAD_CREATED", keywords: [], conditions: [] };
    g.edges = [{ id: "1", source: "t", sourceHandle: "next", target: "m" }, { id: "3", source: "m", sourceHandle: "next", target: "e" }];
    g.nodes = g.nodes.filter((n) => n.id !== "a");
    await db.flow.create({ data: { organizationId: orgId, name: "Welcome", active: true, graph: g as object, settings: { ...FLOW_DEFAULTS, quietStart: 0, quietEnd: 0 } as object } });
    await createLead(orgId, { name: "Meena", phone: "9840099999", source: "FACEBOOK" } as never, null, { marketingConsent: { note: "Lead form: Updates on WhatsApp? → Yes" } });
    const sent = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(sent).toMatchObject({ type: "template", template: "offer", optIn: { method: "website_form", note: "Lead form: Updates on WhatsApp? → Yes" } });
  });
});
