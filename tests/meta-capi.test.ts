import crypto from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

// Meta Conversions API: build-docs/features/meta-capi.md AC1–AC10 (AC11 is the Postgres migration's backfill).
const signedIn = vi.hoisted(() => ({ session: null as unknown }));
vi.mock("@/lib/auth", async (importOriginal) => {
  const m = await importOriginal<typeof import("@/lib/auth")>();
  const { can } = await import("@/lib/rbac");
  const { ApiError } = await import("@/lib/errors");
  return {
    ...m,
    requireApiSession: async (p?: Parameters<typeof can>[1]) => {
      if (p && !can(signedIn.session as Parameters<typeof can>[0], p)) throw new ApiError(403, "Not allowed");
      return signedIn.session;
    },
  };
});
import { settleAfter } from "./after-setup";
import { POST as capiRoute } from "@/app/api/integrations/meta-capi/route";
import { POST as leadAction } from "@/app/api/leads/[id]/actions/route";
import { db } from "@/lib/db";
import { connectCapi, metaCapiView, queueConversion, sendAllConversions, sendConversions } from "@/lib/meta-capi";
import { startFlow } from "@/lib/nurture/engine";
import { open, seal } from "@/lib/secret-box";
import { changeStage } from "@/lib/services/leads";
import { ingestWasiLead, parseWasiLead } from "@/lib/services/wasi-leads";
import type { Session } from "@/lib/session";
import { DEFAULT_SETTINGS } from "@/lib/settings";

const TOKEN = "EAAB" + "x".repeat(80);
const DATASET = "123456789012345";
const META_ID = "98765432109876543"; // 17 digits: larger than a JS number can hold exactly
const DAY = 24 * 3600_000;
let orgId = "";
let userId = "";
let fetchMock: Mock;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ok = async () => json({ events_received: 1 });
const metaError = (code: number, over: object = {}, status = 400) => json({ error: { code, message: `bad ${TOKEN}`, ...over } }, status);
const session = (role = "OWNER") => ({ orgId, userId, role, name: "Owner" }) as unknown as Session;
async function newOrg(connected = true, dataset = DATASET, token = TOKEN) {
  const o = await db.organization.create({
    data: {
      name: "Test Solar", slug: `t-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object,
      ...(connected ? { metaDatasetId: dataset, metaCapiTokenEnc: seal(token) } : {}),
    },
  });
  return o.id;
}
let n = 0;
async function newLead(org = orgId, metaId: string | null = META_ID) {
  n++;
  const lead = await db.lead.create({ data: { organizationId: org, code: `L-${n}`, name: "Asha", phone: `9198765${String(n).padStart(5, "0")}`, source: "FACEBOOK" } });
  if (metaId) await db.metaLead.create({ data: { organizationId: org, leadgenId: `wasi:${crypto.randomUUID()}`, metaLeadgenId: metaId, pageId: "1", submittedAt: new Date(Date.now() - 3600_000), fields: [], leadId: lead.id } });
  return lead;
}
const wasiLead = (over: object = {}) =>
  parseWasiLead({
    id: crypto.randomUUID(), source: "fb_lead_ads", leadgen_id: META_ID, name: "Ravi", phone: "9876500001", answers: {},
    created_time: new Date(Date.now() - 5000).toISOString(), created_at: new Date().toISOString(), ...over,
  })!;
const events = (org = orgId) => db.metaConversionEvent.findMany({ where: { organizationId: org }, orderBy: { createdAt: "asc" } });
const sentBody = (i = 0) => JSON.parse(fetchMock.mock.calls[i][1].body);
const request = (url: string, body: unknown) => new NextRequest(`https://crm.test${url}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const capi = (body: unknown) => capiRoute(request("/api/integrations/meta-capi", body), { params: Promise.resolve({}) });
const act = (id: string, body: unknown) => leadAction(request(`/api/leads/${id}/actions`, body), { params: Promise.resolve({ id }) });

beforeEach(async () => {
  vi.stubEnv("DATA_ENCRYPTION_KEY", crypto.randomBytes(32).toString("base64"));
  vi.spyOn(console, "error").mockImplementation(() => {});
  fetchMock = vi.fn(ok);
  vi.stubGlobal("fetch", fetchMock);
  orgId = await newOrg();
  userId = (await db.user.create({ data: { organizationId: orgId, name: "Owner", email: `${crypto.randomUUID()}@t.in`, passwordHash: "x", role: "OWNER" } })).id;
  signedIn.session = session();
});
afterEach(async () => {
  await settleAfter();
  await db.metaLead.deleteMany();
  await db.organization.deleteMany();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("connecting", () => {
  it("AC1: the token is stored encrypted and never returned", async () => {
    await db.organization.update({ where: { id: orgId }, data: { metaDatasetId: null, metaCapiTokenEnc: null } });
    const res = await capi({ action: "connect", datasetId: DATASET, token: TOKEN });
    expect(res.status).toBe(200);
    const o = await db.organization.findUniqueOrThrow({ where: { id: orgId } });
    expect(o.metaCapiTokenEnc).not.toContain(TOKEN);
    expect(open(o.metaCapiTokenEnc!)).toBe(TOKEN);
    const shown = (await res.text()) + JSON.stringify(await metaCapiView(o)) + JSON.stringify(await db.auditLog.findMany({ where: { organizationId: orgId } }));
    expect(shown).not.toContain(TOKEN);
    expect(shown).not.toContain(o.metaCapiTokenEnc!);
  });
  it("AC1: bad input is refused, and so is a role without settings access", async () => {
    expect((await capi({ action: "connect", datasetId: "12/../34", token: TOKEN })).status).toBe(400);
    expect((await capi({ action: "connect", datasetId: DATASET, token: "short" })).status).toBe(400);
    signedIn.session = session("TELECALLER");
    expect((await capi({ action: "disconnect" })).status).toBe(403);
  });
  it("disconnecting deletes the token and the waiting events", async () => {
    const lead = await newLead();
    await queueConversion(orgId, lead.id, "NEW");
    expect((await capi({ action: "disconnect" })).status).toBe(200);
    await settleAfter();
    expect(await events()).toHaveLength(0);
    expect((await db.organization.findUniqueOrThrow({ where: { id: orgId } })).metaCapiTokenEnc).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("sending", () => {
  it("AC2: a stage change sends exactly Meta's CRM payload and no personal data", async () => {
    const lead = await newLead();
    await changeStage(session(), lead.id, "SITE_VISIT_DONE");
    await settleAfter();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://graph.facebook.com/v27.0/${DATASET}/events`);
    expect(init.body).toContain(`"lead_id":${META_ID}}`); // a number, with every digit kept
    const e = sentBody().data[0];
    expect(Object.keys(e).sort()).toEqual(["action_source", "custom_data", "event_id", "event_name", "event_time", "user_data"]);
    expect(e).toMatchObject({ event_name: "Site Visit Done", action_source: "system_generated", custom_data: { event_source: "crm", lead_event_source: "Zeedra" } });
    expect(Object.keys(e.user_data)).toEqual(["lead_id"]);
    expect(Math.abs(e.event_time - Date.now() / 1000)).toBeLessThan(30);
    expect(await events()).toMatchObject([{ status: "sent", stage: "SITE_VISIT_DONE" }]);
  });
  it("AC2: a new form lead reports New, and Qualified when the form already qualifies it", async () => {
    await ingestWasiLead(orgId, wasiLead({ answers: { "what_is_your_monthly_electricity_bill?": "₹5,000", "do_you_own_the_property?": "yes" } }));
    await settleAfter();
    const lead = await db.lead.findFirstOrThrow({ where: { organizationId: orgId } });
    expect((await events()).map((e) => e.stage)).toEqual(lead.stage === "NEW" ? ["NEW"] : ["NEW", lead.stage]);
    expect((await events()).every((e) => e.status === "sent" && e.metaLeadgenId === META_ID)).toBe(true);
  });
  it("a past submission reports only later stages; a repeat form doesn't claim earlier ones", async () => {
    await ingestWasiLead(orgId, wasiLead({ created_time: new Date(Date.now() - 30 * DAY).toISOString() }));
    expect(await events()).toHaveLength(0);
    const lead = await db.lead.findFirstOrThrow({ where: { organizationId: orgId } });
    await changeStage(session(), lead.id, "NEGOTIATION");
    expect((await events()).map((e) => e.stage)).toEqual(["NEGOTIATION"]);

    const won = await db.lead.create({ data: { organizationId: orgId, code: "W", name: "Old", phone: "919876500002", stage: "WON" } });
    await ingestWasiLead(orgId, wasiLead({ phone: "9876500002", leadgen_id: "111111111111111" }));
    expect(await db.metaConversionEvent.findMany({ where: { leadId: won.id }, select: { stage: true } })).toEqual([{ stage: "NEW" }]);
  });
  it("AC3: nothing is sent without a Meta lead id or a connection", async () => {
    await changeStage(session(), (await newLead(orgId, null)).id, "CONTACTED");
    const other = await newOrg(false);
    await queueConversion(other, (await newLead(other)).id, "CONTACTED");
    await settleAfter();
    expect(await db.metaConversionEvent.count()).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("AC4: a logged call reports Contacted and starts no automation", async () => {
    const rule = await db.automationRule.create({ data: { organizationId: orgId, name: "r", trigger: "STAGE_CHANGED", conditions: [], actions: [{ type: "CREATE_TASK", title: "x", dueInHours: 1 }] } });
    const lead = await newLead();
    expect((await act(lead.id, { action: "note", kind: "CALL", body: "Spoke", callOutcome: "CONNECTED" })).status).toBe(200);
    await settleAfter();
    expect(await events()).toMatchObject([{ stage: "CONTACTED", status: "sent" }]);
    expect(await db.automationRun.count({ where: { ruleId: rule.id } })).toBe(0);
  });
  it("AC4: a flow's stage step reports the stage", async () => {
    const graph = {
      nodes: [
        { id: "t", position: { x: 0, y: 0 }, data: { kind: "trigger", trigger: "MANUAL", keywords: [], conditions: [] } },
        { id: "a", position: { x: 0, y: 0 }, data: { kind: "action", action: { type: "SET_STAGE", value: "QUALIFIED" } } },
      ],
      edges: [{ id: "e", source: "t", sourceHandle: "next", target: "a" }],
    };
    const flow = await db.flow.create({ data: { organizationId: orgId, name: "f", active: true, graph, settings: { quietStart: 0, quietEnd: 0 } } });
    const lead = await newLead();
    await startFlow(flow, lead.id);
    await settleAfter();
    expect((await db.lead.findUniqueOrThrow({ where: { id: lead.id } })).stage).toBe("QUALIFIED");
    expect(await events()).toMatchObject([{ stage: "QUALIFIED", status: "sent" }]);
  });
  it("AC5: a stage reached twice is sent once, also with two senders at once", async () => {
    const lead = await newLead();
    for (const s of ["CONTACTED", "QUALIFIED", "CONTACTED"] as const) await changeStage(session(), lead.id, s);
    await Promise.all([sendConversions(orgId), sendConversions(orgId)]);
    await settleAfter();
    const names = fetchMock.mock.calls.flatMap((_, i) => sentBody(i).data.map((e: { event_name: string }) => e.event_name));
    expect(names.sort()).toEqual(["Contacted", "Qualified"]);
  });
});

describe("failures", () => {
  it("AC6: an unreachable Facebook doesn't affect the stage change, and the scheduler retries later", async () => {
    fetchMock.mockRejectedValueOnce(new Error("network"));
    const lead = await newLead();
    expect((await changeStage(session(), lead.id, "WON")).stage).toBe("WON");
    await settleAfter();
    const [e] = await events();
    expect(e).toMatchObject({ status: "pending", attempts: 1, claim: null });
    expect(e.nextTryAt.getTime()).toBeGreaterThan(Date.now());
    expect(await sendAllConversions()).toEqual({ conversionsSent: 0 }); // not due yet
    await db.metaConversionEvent.updateMany({ data: { nextTryAt: new Date() } });
    expect(await sendAllConversions()).toEqual({ conversionsSent: 1 });
  });
  it("AC6: throttling and server errors are retried, not failed", async () => {
    const lead = await newLead();
    for (const r of [metaError(80004), metaError(2, {}, 500), metaError(100, { is_transient: true })]) {
      await db.metaConversionEvent.deleteMany();
      fetchMock.mockResolvedValueOnce(r);
      await queueConversion(orgId, lead.id, "WON");
      await settleAfter();
      expect(await events()).toMatchObject([{ status: "pending" }]);
    }
  });
  it("AC6: a failure while queueing never reaches the caller", async () => {
    await expect(queueConversion(orgId, "no-such-lead", "WON")).resolves.toBeUndefined();
    // A real database error: the form is linked to a lead that no longer exists.
    const lead = await newLead();
    await db.lead.delete({ where: { id: lead.id } });
    await expect(queueConversion(orgId, lead.id, "WON")).resolves.toBeUndefined();
    expect(console.error).toHaveBeenCalledWith("[capi] event not queued", orgId, lead.id, expect.anything());
  });
  it("a refused token pauses sending, and reconnecting sends what waited", async () => {
    fetchMock.mockResolvedValueOnce(metaError(190));
    await changeStage(session(), (await newLead()).id, "WON");
    await settleAfter();
    const o = await db.organization.findUniqueOrThrow({ where: { id: orgId } });
    expect(o.metaCapiError).toBe("token");
    expect((await metaCapiView(o)).error).toContain("Generate a new one");
    await sendAllConversions();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await connectCapi(orgId, userId, DATASET, TOKEN);
    await settleAfter();
    expect(await events()).toMatchObject([{ status: "sent" }]);
  });
  it("AC7: an event over 7 days old is never sent", async () => {
    await queueConversion(orgId, (await newLead()).id, "WON");
    await db.metaConversionEvent.updateMany({ data: { eventTime: new Date(Date.now() - 7 * DAY) } });
    await settleAfter();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await events()).toMatchObject([{ status: "expired" }]);
  });
  it("AC8: one bad event fails alone, and its message never holds the token", async () => {
    const bad = "222222222222222";
    fetchMock.mockImplementation(async (_u: string, init: { body: string }) => (init.body.includes(bad) ? metaError(100) : ok()));
    for (const id of [META_ID, bad, "333333333333333"]) await queueConversion(orgId, (await newLead(orgId, id)).id, "WON");
    await sendConversions(orgId);
    const rows = await events();
    expect(rows.map((r) => r.status).sort()).toEqual(["failed", "sent", "sent"]);
    expect(rows.find((r) => r.status === "failed")).toMatchObject({ metaLeadgenId: bad, error: "bad …" });
  });
  it("AC8: Facebook going down while sending one at a time frees the rest", async () => {
    for (const id of [META_ID, "222222222222222", "333333333333333"]) await queueConversion(orgId, (await newLead(orgId, id)).id, "WON");
    fetchMock.mockResolvedValueOnce(metaError(100)).mockRejectedValueOnce(new Error("network"));
    await sendConversions(orgId);
    expect((await events()).every((r) => r.status === "pending" && r.claim === null)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("test event and tenants", () => {
  it("AC9: the test carries the code and a real lead id; without a form lead it explains why not", async () => {
    const none = await capi({ action: "test", testCode: "TEST123" });
    expect(none.status).toBe(400);
    expect((await none.json()).error).toContain("Submit one of your Facebook lead forms");
    await newLead();
    expect((await capi({ action: "test", testCode: "TEST123" })).status).toBe(200);
    expect(sentBody()).toMatchObject({ test_event_code: "TEST123", data: [{ event_name: "Zeedra Test" }] });
    fetchMock.mockResolvedValueOnce(metaError(100, { error_subcode: 33 }));
    expect((await capi({ action: "test", testCode: "TEST123" })).status).toBe(400);
  });
  it("AC10: each tenant's events go to its own dataset with its own token", async () => {
    const token2 = "EAAC" + "y".repeat(80);
    const org2 = await newOrg(true, "999999999999999", token2);
    await queueConversion(orgId, (await newLead()).id, "WON");
    await queueConversion(org2, (await newLead(org2, "444444444444444")).id, "WON");
    await sendAllConversions();
    const calls = fetchMock.mock.calls.map(([url, init]) => `${url.split("/")[4]} ${JSON.parse(init.body).access_token} ${/"lead_id":(\d+)/.exec(init.body)![1]}`).sort();
    expect(calls).toEqual([`${DATASET} ${TOKEN} ${META_ID}`, `999999999999999 ${token2} 444444444444444`].sort());
    // A lead id from another tenant matches no form of this one.
    await db.metaConversionEvent.deleteMany();
    const foreign = await db.lead.findFirstOrThrow({ where: { organizationId: org2 } });
    await queueConversion(orgId, foreign.id, "WON");
    expect(await db.metaConversionEvent.count()).toBe(0);
  });
});
