import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// build-docs/features/flow-send-failures.md AC1–AC12 (the panel half of AC9 is checked in the browser).
const session = { orgId: "", userId: "u", role: "OWNER" };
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

import { NextRequest } from "next/server";
import { POST } from "@/app/api/flows/[id]/retry/route";
import { GET } from "@/app/api/flows/[id]/stats/route";
import { db } from "@/lib/db";
import { advanceRun, claimFailedRuns, handleInboundForFlows, runNurture, startFlow } from "@/lib/nurture/engine";
import { DEFAULT_SETTINGS as FLOW_DEFAULTS, nextSendTime, type FlowGraph } from "@/lib/nurture/types";
import { seal } from "@/lib/secret-box";
import { DEFAULT_SETTINGS } from "@/lib/settings";
import { storeWaChange } from "@/lib/whatsapp-inbound";
import { settleAfter } from "./after-setup";

const at = { x: 0, y: 0 };
const graph: FlowGraph = {
  nodes: [
    { id: "t", position: at, data: { kind: "trigger", trigger: "KEYWORD", keywords: ["hi"], conditions: [] } },
    { id: "a", position: at, data: { kind: "action", action: { type: "CREATE_TASK", title: "Call", dueInHours: 1 } } },
    { id: "m", position: at, data: { kind: "message", templateKey: null, body: "Welcome {{name}}", buttons: [] } },
    { id: "w", position: at, data: { kind: "waitReply", options: ["Yes"], timeoutMinutes: 60 } },
    { id: "m2", position: at, data: { kind: "message", templateKey: null, body: "Second", buttons: [] } },
  ],
  edges: [
    { id: "1", source: "t", sourceHandle: "next", target: "a" },
    { id: "2", source: "a", sourceHandle: "next", target: "m" },
    { id: "3", source: "m", sourceHandle: "next", target: "w" },
    { id: "4", source: "w", sourceHandle: "timeout", target: "m2" },
  ],
};
let seq = 0;
let fetchMock: ReturnType<typeof vi.fn>;
const json = (status: number, body: unknown, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const wasi = (fn: () => Response | Promise<Response>) => vi.stubGlobal("fetch", (fetchMock = vi.fn(async () => fn())));
const ok = () => wasi(() => json(201, { id: `msg_${++seq}`, status: "sent", meta_message_id: `wamid.x${seq}` }));
const refuse = (code = "consent_required", status = 409) => wasi(() => json(status, { error: { code, message: "no" } }));
const busy = () => wasi(() => json(429, {}, { "retry-after": "60" }));

const NO_QUIET = { quietStart: 0, quietEnd: 0 };
const mkFlow = (settings: object = NO_QUIET, orgId = session.orgId, name = "Welcome") => db.flow.create({ data: { organizationId: orgId, name, active: true, graph: graph as object, settings: { ...FLOW_DEFAULTS, ...settings } } });
const mkLead = (orgId = session.orgId, more = {}) => db.lead.create({ data: { organizationId: orgId, code: `L${++seq}`, name: "Ravi", phone: `9198${String(10000000 + seq)}`, ...more } });
const mkOrg = async () => (await db.organization.create({ data: { name: "T", slug: `t-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object, wasiStatus: "connected", wasiApiKeyEnc: seal("KEY") } })).id;
const mkUser = (role: "OWNER" | "TELECALLER") => db.user.create({ data: { organizationId: session.orgId, name: role, email: `${crypto.randomUUID()}@t.in`, role, passwordHash: "x" } });
const run = (leadId: string) => db.flowRun.findFirstOrThrow({ where: { leadId }, orderBy: { startedAt: "desc" } });
const retry = (flowId: string, body: unknown = {}) => POST(new NextRequest("https://crm.test/x", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ id: flowId }) });
const stats = async (flowId: string) => (await GET(new NextRequest("https://crm.test/x"), { params: Promise.resolve({ id: flowId }) })).json();
const receipt = (id: string, status = "failed") => storeWaChange(session.orgId, { statuses: [{ id, status, errors: [{ title: "Not on WhatsApp" }] }] } as never);
async function failed() {
  const [flow, lead] = [await mkFlow(), await mkLead()];
  refuse();
  await startFlow(flow, lead.id);
  return { flow, lead, run: await run(lead.id) };
}

beforeEach(async () => {
  vi.stubEnv("WASI_URL", "https://wasi.test");
  vi.stubEnv("DATA_ENCRYPTION_KEY", crypto.randomBytes(32).toString("base64"));
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {});
  await db.flowRun.deleteMany();
  session.role = "OWNER";
  session.orgId = await mkOrg();
  ok();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("stop on failure", () => {
  it("AC1: a refused message stops the run on that step with the reason, and nothing after it runs", async () => {
    const f = await failed();
    expect(f.run).toMatchObject({ status: "FAILED", currentNodeId: "m", nextRunAt: null });
    expect(f.run.stopReason).toMatch(/No marketing opt-in/);
    expect(await db.flowStep.count({ where: { runId: f.run.id, nodeId: "w" } })).toBe(0);
    await runNurture(new Date(Date.now() + 9 * 864e5));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("AC5: unreachable → FAILED, never retried by the scheduler", async () => {
    const [flow, lead] = [await mkFlow(), await mkLead()];
    wasi(() => { throw new TypeError("timeout"); });
    await startFlow(flow, lead.id);
    expect(await run(lead.id)).toMatchObject({ status: "FAILED", currentNodeId: "m" });
    await runNurture(new Date(Date.now() + 9 * 864e5));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("AC4: busy → 3 automatic retries, then FAILED", async () => {
    const [flow, lead] = [await mkFlow(), await mkLead()];
    busy();
    await startFlow(flow, lead.id);
    for (let i = 1; i <= 3; i++) {
      const r = await run(lead.id);
      expect(r).toMatchObject({ status: "ACTIVE", currentNodeId: "m" });
      await runNurture(new Date(r.nextRunAt!.getTime() + 1));
      expect(fetchMock).toHaveBeenCalledTimes(i + 1);
    }
    expect(await run(lead.id)).toMatchObject({ status: "FAILED", currentNodeId: "m" });
  });

  it("AC4: busy, then free → sent and continues", async () => {
    const [flow, lead] = [await mkFlow(), await mkLead()];
    busy();
    await startFlow(flow, lead.id);
    ok();
    await runNurture(new Date(Date.now() + 6 * 60_000));
    expect(await run(lead.id)).toMatchObject({ status: "WAITING_REPLY", currentNodeId: "w" });
  });

  it("AC11: sent, queued (202) and never-connected still continue", async () => {
    const flow = await mkFlow();
    for (const set of [ok, () => wasi(() => json(202, { id: `msg_${++seq}`, status: "pending" })), async () => void (await db.organization.update({ where: { id: session.orgId }, data: { wasiStatus: null } }))]) {
      await set();
      const lead = await mkLead();
      await startFlow(flow, lead.id);
      expect(await run(lead.id)).toMatchObject({ status: "WAITING_REPLY", currentNodeId: "w" });
    }
  });
});

describe("retry", () => {
  it("AC2/AC9: sends that step once, continues, doesn't repeat earlier steps, and ✕ drops", async () => {
    const f = await failed();
    expect(await stats(f.flow.id)).toMatchObject({ retryable: 1, totals: { FAILED: 1 }, nodes: { m: { failed: 1, entered: 1 } }, runs: [{ currentNodeId: "m", stopReason: expect.stringMatching(/opt-in/) }] });
    ok();
    const res = await retry(f.flow.id, { runIds: [f.run.id] });
    expect(await res.json()).toMatchObject({ retried: 1, run: { status: "WAITING_REPLY", stopReason: null } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await db.task.count({ where: { leadId: f.lead.id } })).toBe(1);
    expect(await stats(f.flow.id)).toMatchObject({ retryable: 0, nodes: { m: { failed: 0, sent: 1, entered: 1 } } });
  });

  it("AC2: a retry that fails again answers with the reason and stays retryable", async () => {
    const f = await failed();
    expect((await (await retry(f.flow.id, { runIds: [f.run.id] })).json()).run).toMatchObject({ status: "FAILED", stopReason: expect.stringMatching(/opt-in/) });
    expect((await stats(f.flow.id)).retryable).toBe(1);
  });

  it("AC3: simultaneous retries (single and all) send one message; the scheduler doesn't pick the run up meanwhile", async () => {
    const f = await failed();
    ok();
    await Promise.all([retry(f.flow.id, { runIds: [f.run.id] }), retry(f.flow.id, { runIds: [f.run.id] }), retry(f.flow.id)]);
    await settleAfter();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const g = await failed();
    ok();
    expect(await claimFailedRuns(session.orgId, g.flow.id)).toEqual([g.run.id]);
    await runNurture();
    expect(fetchMock).not.toHaveBeenCalled();
    await runNurture(new Date(Date.now() + 11 * 60_000)); // the retry crashed: the scheduler finishes it
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("AC2: Retry all sends to every failed lead of this flow only", async () => {
    const [flow, other] = [await mkFlow(), await mkFlow(NO_QUIET, session.orgId, "Other")];
    const leads = await Promise.all([1, 2, 3].map(() => mkLead()));
    refuse();
    for (const l of leads) await startFlow(flow, l.id);
    const outside = await mkLead();
    await startFlow(other, outside.id);
    ok();
    expect(await (await retry(flow.id)).json()).toEqual({ retried: 3 });
    await settleAfter();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    for (const l of leads) expect((await run(l.id)).status).toBe("WAITING_REPLY");
    expect((await run(outside.id)).status).toBe("FAILED");
  });

  it("AC7: STOP, a stop stage and a newer active run send nothing", async () => {
    for (const data of [{ whatsappOptIn: false }, { stage: "WON" as const }]) {
      const f = await failed();
      await db.lead.update({ where: { id: f.lead.id }, data });
      ok();
      expect((await (await retry(f.flow.id, { runIds: [f.run.id] })).json()).run.status).toBe("STOPPED");
      expect(fetchMock).not.toHaveBeenCalled();
    }
    const f = await failed();
    await db.flowRun.create({ data: { organizationId: session.orgId, flowId: f.flow.id, leadId: f.lead.id, status: "WAITING_REPLY", currentNodeId: "w" } });
    ok();
    expect((await retry(f.flow.id, { runIds: [f.run.id] })).status).toBe(409);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("AC7: in quiet hours the retry is held on the step until they end", async () => {
    const f = await failed();
    const h = Math.floor((new Date(Date.now() + 5.5 * 3_600_000).getUTCHours() + 23) % 24);
    await db.flow.update({ where: { id: f.flow.id }, data: { settings: { ...FLOW_DEFAULTS, quietStart: h, quietEnd: (h + 3) % 24 } } });
    ok();
    const { run: r } = await (await retry(f.flow.id, { runIds: [f.run.id] })).json();
    expect(r).toMatchObject({ status: "ACTIVE", currentNodeId: "m" });
    expect(new Date(r.nextRunAt).getTime()).toBeGreaterThan(Date.now());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("starting the flow again replaces the failed run, so it can't be retried as well", async () => {
    const f = await failed();
    ok();
    await startFlow(f.flow, f.lead.id, { force: true });
    expect(await db.flowRun.findUniqueOrThrow({ where: { id: f.run.id } })).toMatchObject({ status: "STOPPED" });
    expect((await retry(f.flow.id, { runIds: [f.run.id] })).status).toBe(409);
  });

  it("a step deleted since → the run ends, nothing is sent", async () => {
    const f = await failed();
    await db.flow.update({ where: { id: f.flow.id }, data: { graph: { ...graph, nodes: graph.nodes.filter((n) => n.id !== "m") } as object } });
    ok();
    expect((await (await retry(f.flow.id, { runIds: [f.run.id] })).json()).run).toMatchObject({ status: "FAILED", stopReason: "Step was deleted from the flow" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("AC8: needs automations:manage and the same organisation; bad input is refused", async () => {
    const f = await failed();
    session.role = "TELECALLER";
    expect((await retry(f.flow.id)).status).toBe(403);
    session.role = "OWNER";
    expect((await retry(f.flow.id, { runIds: [] })).status).toBe(400);
    const own = session.orgId;
    session.orgId = await mkOrg();
    expect((await retry(f.flow.id)).status).toBe(404);
    const mine = await mkFlow();
    expect((await retry(mine.id, { runIds: [f.run.id] })).status).toBe(409);
    session.orgId = own;
    expect((await run(f.lead.id)).status).toBe("FAILED");
  });
});

describe("AC6: WhatsApp reports the failure later", () => {
  async function sent() {
    const [flow, lead] = [await mkFlow(), await mkLead()];
    await startFlow(flow, lead.id);
    const msg = await db.whatsAppMessage.findFirstOrThrow({ where: { leadId: lead.id } });
    return { flow, lead, wamid: msg.providerId! };
  }

  it("the waiting run goes back to the step as failed, and can be retried", async () => {
    const s = await sent();
    await receipt(s.wamid);
    const r = await run(s.lead.id);
    expect(r).toMatchObject({ status: "FAILED", currentNodeId: "m", stopReason: "Not on WhatsApp", nextRunAt: null });
    expect((await stats(s.flow.id)).nodes.m).toMatchObject({ failed: 1, entered: 1 });
    await receipt(s.wamid); // repeated
    expect((await retry(s.flow.id, { runIds: [r.id] })).status).toBe(200);
    await receipt(s.wamid); // repeated after the retry sent a new message
    expect((await run(s.lead.id)).status).toBe("WAITING_REPLY");
  });

  it("not when the lead has replied", async () => {
    const s = await sent();
    await db.whatsAppMessage.create({ data: { organizationId: session.orgId, leadId: s.lead.id, phone: s.lead.phone, direction: "IN", body: "ok", status: "RECEIVED" } });
    await receipt(s.wamid);
    expect((await run(s.lead.id)).status).toBe("WAITING_REPLY");
  });

  it("not when the flow has moved past it", async () => {
    const s = await sent();
    await runNurture(new Date(Date.now() + 61 * 60_000)); // no reply → second message
    const before = await run(s.lead.id);
    await receipt(s.wamid);
    expect(await run(s.lead.id)).toMatchObject({ status: before.status, stopReason: before.stopReason });
  });

  it("delivered and read receipts change nothing", async () => {
    const s = await sent();
    await receipt(s.wamid, "delivered");
    expect((await run(s.lead.id)).status).toBe("WAITING_REPLY");
  });
});

describe("AC10 notices", () => {
  it("many failures → one notice to managers per flow per day", async () => {
    const owner = await mkUser("OWNER");
    const flow = await mkFlow();
    refuse();
    for (let i = 0; i < 3; i++) await startFlow(flow, (await mkLead()).id);
    const list = await db.notification.findMany({ where: { userId: owner.id, href: `/nurture/flows/${flow.id}` } });
    expect(list).toHaveLength(1);
    expect(list[0].body).toMatch(/opt-in/);
    await db.notification.updateMany({ where: { userId: owner.id }, data: { createdAt: new Date(Date.now() - 25 * 3_600_000) } });
    await startFlow(flow, (await mkLead()).id);
    expect(await db.notification.count({ where: { userId: owner.id, href: `/nurture/flows/${flow.id}` } })).toBe(2);
  });

  it("a customer who just wrote → their salesperson is told every time", async () => {
    const rep = await mkUser("TELECALLER");
    await mkFlow();
    refuse();
    for (let i = 0; i < 2; i++) {
      const lead = await mkLead(session.orgId, { assignedToId: rep.id });
      await handleInboundForFlows(session.orgId, lead.id, "hi");
    }
    expect(await db.notification.count({ where: { userId: rep.id, title: { contains: "wasn't sent" } } })).toBe(2);
  });
});

describe("AC12 scheduler", () => {
  it("the daily Vercel run (Hobby: any time within its hour) is outside default quiet hours", () => {
    const [min, hour] = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../vercel.json"), "utf8")).crons[0].schedule.split(" ").map(Number);
    for (const m of [min, 59]) {
      const t = new Date(Date.UTC(2026, 11, 24, hour, m));
      expect(nextSendTime(t, FLOW_DEFAULTS.quietStart, FLOW_DEFAULTS.quietEnd)).toEqual(t);
    }
  });
  it("a run already advanced isn't advanced twice", async () => {
    const f = await failed();
    await advanceRun(f.run.id);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
