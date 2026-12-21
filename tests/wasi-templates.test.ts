import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

// W5 wasi-templates: build-docs/features/wasi-templates.md AC1–AC5.
const session = { orgId: "", userId: "u1", role: "OWNER" };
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

import { GET as listRoute, POST as createRoute } from "@/app/api/templates/route";
import { DELETE as deleteRoute, PATCH as patchRoute } from "@/app/api/templates/[id]/route";
import { POST as syncRoute } from "@/app/api/templates/sync/route";
import { POST as webhook } from "@/app/api/webhooks/wasi/[orgId]/route";
import { db } from "@/lib/db";
import { seal } from "@/lib/secret-box";
import { DEFAULT_SETTINGS } from "@/lib/settings";
import { DEFAULT_TEMPLATES } from "@/lib/defaults";
import { TEMPLATE_SAMPLE_VARS } from "@/lib/template-vars";
import { leadTemplateVars } from "@/lib/automation/engine";
import { sendWhatsApp } from "@/lib/whatsapp";
import { flowWarnings, type FlowGraph } from "@/lib/nurture/types";
import { templateVariables } from "@/lib/text";
import { toWasiName } from "@/lib/wasi-templates";
import { completeConnect, startConnect } from "@/lib/wasi";
import { POST as broadcastRoute } from "@/app/api/broadcasts/route";
import { POST as whatsappRoute } from "@/app/api/whatsapp/route";
import { runNurture } from "@/lib/nurture/engine";

const KEY = "wasi_live_KEY123";
const SECRET = "whsec_test_0123456789abcdef";
const BODY = "Hi {{name}}, your {{kw}} kW site visit is on {{date}}. See you!";
let orgId = "";
let fetchMock: ReturnType<typeof vi.fn>;

/** Each call gets a fresh Response (a body can be read once). */
const stubFetch = (status: number, body: unknown) => {
  fetchMock = vi.fn(async () => (status === 204 ? new Response(null, { status }) : new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })));
  vi.stubGlobal("fetch", fetchMock);
};
const lastCall = () => {
  const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
  return { url: String(url), method: init.method, auth: (init.headers as Record<string, string>).authorization, body: init.body ? JSON.parse(init.body as string) : undefined };
};
const req = (url: string, method: string, body?: unknown) =>
  new Request(`https://crm.test${url}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }) as never;
const create = async (over: Record<string, unknown> = {}) => {
  const res = await createRoute(req("/api/templates", "POST", { key: "site_visit", name: "Site visit", category: "UTILITY", language: "en", body: BODY, ...over }), { params: Promise.resolve({}) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
};
const patch = async (id: string, body: Record<string, unknown>) => {
  const res = await patchRoute(req(`/api/templates/${id}`, "PATCH", body), { params: Promise.resolve({ id }) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
};
const remove = async (id: string) => {
  const res = await deleteRoute(req(`/api/templates/${id}`, "DELETE"), { params: Promise.resolve({ id }) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
};
const sync = async () => {
  const res = await syncRoute(req("/api/templates/sync", "POST"), { params: Promise.resolve({}) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
};
const deliver = (body: unknown, signature?: string) => {
  const raw = JSON.stringify(body);
  const sig = signature ?? `sha256=${crypto.createHmac("sha256", SECRET).update(raw).digest("hex")}`;
  return webhook(new Request(`https://crm.test/api/webhooks/wasi/${orgId}`, { method: "POST", headers: { "content-type": "application/json", "x-wasi-signature-256": sig }, body: raw }), { params: Promise.resolve({ orgId }) });
};
const statusEvent = (event: string, over: Record<string, unknown> = {}) => ({
  event: "message_template_status_update",
  data: { event, message_template_id: 1234567890123456, message_template_name: "site_visit", message_template_language: "en_US", reason: "NONE", waba_id: "987654321098765", enqueued_at: new Date().toISOString(), ...over },
});
const tpl = (where: Record<string, unknown> = { key: "site_visit" }) => db.messageTemplate.findFirstOrThrow({ where: { organizationId: orgId, ...where } });
const org = () => db.organization.findUniqueOrThrow({ where: { id: orgId } });
const seedTemplate = (data: Record<string, unknown>) =>
  db.messageTemplate.create({ data: { organizationId: orgId, key: "site_visit", name: "Site visit", category: "UTILITY", language: "en", body: BODY, ...data } as Prisma.MessageTemplateUncheckedCreateInput });

beforeEach(async () => {
  vi.stubEnv("WASI_URL", "https://wasi.test");
  vi.stubEnv("DATA_ENCRYPTION_KEY", crypto.randomBytes(32).toString("base64"));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  stubFetch(201, { id: "tpl_1", name: "site_visit", status: "pending" });
  await db.processedWasiEvent.deleteMany();
  await db.whatsAppMessage.deleteMany();
  await db.messageTemplate.deleteMany();
  await db.lead.deleteMany();
  await db.organization.deleteMany();
  orgId = session.orgId = (
    await db.organization.create({
      data: { name: "Test Solar", slug: `t-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object, wasiStatus: "connected", wasiApiKeyEnc: seal(KEY), wasiWebhookSecretEnc: seal(SECRET) },
    })
  ).id;
  session.role = "OWNER";
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("W5 AC1: creating a template submits the right body and examples; stored with wasiTemplateId and pending", () => {
  it("W5 AC1: POSTs name, Wasi category, en_US, body and bodyParamExamples with the tenant's Bearer key", async () => {
    const r = await create();
    expect(r.status).toBe(200);
    expect(r.json.wasiError).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(lastCall()).toEqual({
      url: "https://wasi.test/api/v1/templates",
      method: "POST",
      auth: `Bearer ${KEY}`,
      body: { name: "site_visit", category: "Utility", language: "en_US", body: BODY, bodyParamExamples: { name: "Ravi", kw: "3.3", date: "Sat, 25 Oct" } },
    });
    expect(await tpl()).toMatchObject({ wasiTemplateId: "tpl_1", wasiStatus: "pending", metaTemplateName: "site_visit", rejectionReason: null });
  });

  it("W5 AC1: Marketing category, other languages pass through, the WhatsApp name is normalised", async () => {
    await create({ key: "diwali", category: "MARKETING", language: "hi", metaTemplateName: "Diwali Offer-2026!" });
    expect(lastCall().body).toMatchObject({ name: "diwali_offer_2026", category: "Marketing", language: "hi" });
    expect(toWasiName("__A  b--C__")).toBe("a_b_c");
  });

  it("W5 AC1: an unknown variable is rejected before calling Wasi and nothing is stored", async () => {
    const r = await create({ body: "Hi {{name}}, your order {{order_id}} is ready." });
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/\{\{order_id\}\}/);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await db.messageTemplate.count({ where: { organizationId: orgId } })).toBe(0);
  });

  it("W5 AC1: organisations not on Wasi keep templates local (no call, not submitted)", async () => {
    await db.organization.update({ where: { id: orgId }, data: { wasiStatus: null, wasiApiKeyEnc: null } });
    const r = await create({ body: "Hi {{name}}, anything {{custom}} goes locally." });
    expect(r.status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await tpl()).toMatchObject({ wasiStatus: null, wasiTemplateId: null });
  });

  it("W5 AC1: an inactive template is saved but not submitted", async () => {
    await create({ active: false });
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await tpl()).wasiStatus).toBeNull();
  });

  it("W5 AC1: editing the text of a submitted template PUTs body and examples and goes back to pending", async () => {
    const t = await seedTemplate({ wasiTemplateId: "tpl_1", wasiStatus: "approved", metaTemplateName: "site_visit" });
    stubFetch(200, { id: "tpl_1", status: "pending" });
    const newBody = "Hello {{name}}, we visit on {{date}} at {{time}}. Thanks!";
    const r = await patch(t.id, { body: newBody, metaTemplateName: null });
    expect(r.status).toBe(200);
    expect(lastCall()).toMatchObject({ url: "https://wasi.test/api/v1/templates/tpl_1", method: "PUT", body: { body: newBody, bodyParamExamples: { name: "Ravi", date: "Sat, 25 Oct", time: "11:00 AM" } } });
    expect(lastCall().body.name).toBeUndefined();
    expect(await tpl()).toMatchObject({ body: newBody, wasiStatus: "pending" });
  });

  it("W5 AC1: name/active-only edits don't call Wasi; category or language changes after submitting are refused", async () => {
    const t = await seedTemplate({ wasiTemplateId: "tpl_1", wasiStatus: "approved", metaTemplateName: "site_visit" });
    expect((await patch(t.id, { name: "Visit", active: false })).status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
    const r = await patch(t.id, { category: "MARKETING" });
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/category, language or WhatsApp name/);
    expect((await patch(t.id, { language: "ta" })).status).toBe(400);
    expect((await patch(t.id, { metaTemplateName: "other_name" })).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await tpl()).toMatchObject({ category: "UTILITY", language: "en", name: "Visit" });
  });

  it("W5 AC1: delete removes it in WhatsApp first; a refusal keeps it", async () => {
    const t = await seedTemplate({ wasiTemplateId: "tpl_1", wasiStatus: "approved", metaTemplateName: "site_visit" });
    stubFetch(502, { error: { code: "meta_template_delete_failed", message: "Meta refused the delete." } });
    const refused = await remove(t.id);
    expect(refused.status).toBe(502);
    expect(refused.json.error).toBe("Meta refused the delete.");
    expect(await db.messageTemplate.count({ where: { id: t.id } })).toBe(1);
    stubFetch(204, null);
    expect((await remove(t.id)).status).toBe(200);
    expect(lastCall()).toMatchObject({ url: "https://wasi.test/api/v1/templates/tpl_1", method: "DELETE" });
    expect(await db.messageTemplate.count({ where: { id: t.id } })).toBe(0);
  });

  it("W5 AC1: a template already gone from Wasi (404) is deleted locally", async () => {
    const t = await seedTemplate({ wasiTemplateId: "tpl_1", wasiStatus: "approved" });
    stubFetch(404, { error: { code: "template_not_found", message: "Not found" } });
    expect((await remove(t.id)).status).toBe(200);
    expect(await db.messageTemplate.count({ where: { id: t.id } })).toBe(0);
  });

  it("W5 AC1: every variable Zeedra fills has a Meta sample, and the default templates use only those", async () => {
    const lead = await db.lead.create({ data: { organizationId: orgId, code: "LD-1", name: "Ravi Kumar", phone: "919811111111" } });
    const missing = Object.keys(await leadTemplateVars(lead)).filter((k) => !Object.hasOwn(TEMPLATE_SAMPLE_VARS, k));
    expect(missing).toEqual([]);
    expect(DEFAULT_TEMPLATES.flatMap((t) => templateVariables(t.body)).filter((v) => !Object.hasOwn(TEMPLATE_SAMPLE_VARS, v))).toEqual([]);
  });

  it("W5 AC1: only template managers can create or sync", async () => {
    session.role = "FIELD_SALES";
    expect((await create()).status).toBe(403);
    expect((await sync()).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("W5 AC2: a status webhook moves it to approved, or to rejected with the reason", () => {
  beforeEach(async () => {
    await seedTemplate({ wasiTemplateId: "tpl_1", wasiStatus: "pending", metaTemplateName: "site_visit" });
  });

  it("W5 AC2: APPROVED → approved; the event is recorded and a replay is a duplicate", async () => {
    const ev = statusEvent("APPROVED");
    const res = await deliver(ev);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(await tpl()).toMatchObject({ wasiStatus: "approved", rejectionReason: null });
    expect(await db.processedWasiEvent.count()).toBe(1);
    expect(await (await deliver(ev)).json()).toMatchObject({ duplicate: true });
  });

  it("W5 AC2: REJECTED stores Meta's reason; a later approval clears it", async () => {
    await deliver(statusEvent("REJECTED", { reason: "INCORRECT_CATEGORY" }));
    expect(await tpl()).toMatchObject({ wasiStatus: "rejected", rejectionReason: "INCORRECT_CATEGORY" });
    await deliver(statusEvent("APPROVED", { enqueued_at: "2026-12-22T00:00:00Z" }));
    expect(await tpl()).toMatchObject({ wasiStatus: "approved", rejectionReason: null });
  });

  it("W5 AC2: PAUSED and DISABLED are stored; only the matching language changes", async () => {
    await seedTemplate({ key: "site_visit_hi", language: "hi", metaTemplateName: "site_visit", wasiTemplateId: "tpl_2", wasiStatus: "approved" });
    await deliver(statusEvent("PAUSED"));
    expect((await tpl()).wasiStatus).toBe("paused");
    expect((await tpl({ key: "site_visit_hi" })).wasiStatus).toBe("approved");
    await deliver(statusEvent("DISABLED", { message_template_language: "hi" }));
    expect((await tpl({ key: "site_visit_hi" })).wasiStatus).toBe("disabled");
  });

  it("W5 AC2: unknown events and unknown templates are acknowledged and change nothing", async () => {
    expect((await deliver(statusEvent("FLAGGED"))).status).toBe(200);
    expect((await deliver(statusEvent("APPROVED", { message_template_name: "nope" }))).status).toBe(200);
    expect((await tpl()).wasiStatus).toBe("pending");
  });

  it("W5 AC2: a bad signature changes nothing", async () => {
    expect((await deliver(statusEvent("APPROVED"), "sha256=00")).status).toBe(401);
    expect((await tpl()).wasiStatus).toBe("pending");
  });

  it("W5 AC2: another tenant's template with the same name is untouched", async () => {
    const other = await db.organization.create({ data: { name: "Other", slug: `o-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object } });
    const theirs = await db.messageTemplate.create({ data: { organizationId: other.id, key: "site_visit", name: "x", body: BODY, metaTemplateName: "site_visit", wasiStatus: "pending" } });
    await deliver(statusEvent("APPROVED"));
    expect((await db.messageTemplate.findUniqueOrThrow({ where: { id: theirs.id } })).wasiStatus).toBe("pending");
  });
});

describe("W5 AC3: only approved templates are sent as templates; nurture warnings use the real status", () => {
  const PHONE = "919811111111";
  // The org is connected with a sealed key, so sends really go to Wasi (POST /api/v1/messages).
  const sendType = async (data: Record<string, unknown>, key = "site_visit") => {
    await seedTemplate({ key, metaTemplateName: key, wasiTemplateId: `tpl_${key}`, ...data });
    const wamid = `wamid.${key}`;
    stubFetch(200, { messages: [{ id: wamid }], id: wamid, message_id: wamid });
    await sendWhatsApp({ orgId, phone: PHONE, templateKey: key, vars: { name: "Ravi", kw: 3, date: "Mon" } });
    return lastCall().body.type as string;
  };

  it("W5 AC3: an approved template is sent as a template", async () => {
    expect(await sendType({ wasiStatus: "approved" })).toBe("template");
  });

  it("W5 AC3: a pending, rejected or never-submitted template is sent as text, even with a name typed", async () => {
    expect(await sendType({ wasiStatus: "pending" }, "a_pending")).toBe("text");
    expect(await sendType({ wasiStatus: "rejected" }, "a_rejected")).toBe("text");
    expect(await sendType({ wasiStatus: null, wasiTemplateId: null }, "a_local")).toBe("text");
  });

  it("W5 AC3: a paused or disabled template is blocked (400) before anything is sent, on an org that can send", async () => {
    expect((await org()).wasiStatus).toBe("connected");
    expect(await sendType({ wasiStatus: "approved" }, "control")).toBe("template"); // the same org does reach Wasi
    stubFetch(201, { id: "m1" });
    for (const wasiStatus of ["paused", "disabled"]) {
      await seedTemplate({ key: `t_${wasiStatus}`, metaTemplateName: `t_${wasiStatus}`, wasiTemplateId: `tpl_${wasiStatus}`, wasiStatus });
      await expect(sendWhatsApp({ orgId, phone: PHONE, templateKey: `t_${wasiStatus}`, vars: {} })).rejects.toMatchObject({ status: 400, message: expect.stringContaining(wasiStatus) });
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await db.whatsAppMessage.count({ where: { templateKey: { startsWith: "t_" } } })).toBe(0);
  });

  it("W5 AC3: flow warnings treat only approved as approved and flag paused/disabled templates", () => {
    const g = (k: string): FlowGraph => ({
      nodes: [
        { id: "t", position: { x: 0, y: 0 }, data: { kind: "trigger", trigger: "LEAD_CREATED", keywords: [], conditions: [] } },
        { id: "m", position: { x: 0, y: 0 }, data: { kind: "message", templateKey: k, body: "", buttons: [] } },
      ],
      edges: [{ id: "e", source: "t", sourceHandle: "next", target: "m" }],
    });
    const templates = [{ key: "ok", wasiStatus: "approved" }, { key: "review", wasiStatus: "pending" }, { key: "stop", wasiStatus: "paused" }];
    expect(flowWarnings(g("ok"), templates)).toEqual([]);
    expect(flowWarnings(g("review"), templates).map((w) => w.text).join(" ")).toMatch(/not a Meta-approved template/);
    expect(flowWarnings(g("stop"), templates).map((w) => w.text).join(" ")).toMatch(/paused by WhatsApp/);
  });
});

describe("W5 AC4: Wasi's validation errors are shown and the draft is kept", () => {
  it("W5 AC4: a 400 invalid_template_body keeps the template, not submitted, with Wasi's message and details", async () => {
    stubFetch(400, { error: { code: "invalid_template_body", message: "The template text breaks a WhatsApp rule.", details: ["A variable cannot be the very last thing in the body."] } });
    const r = await create();
    expect(r.status).toBe(200);
    expect(r.json.wasiError).toBe("The template text breaks a WhatsApp rule.: A variable cannot be the very last thing in the body.");
    expect(await tpl()).toMatchObject({ body: BODY, wasiStatus: null, wasiTemplateId: null });
  });

  it("W5 AC4: retry = save again: the kept draft is submitted on the next save", async () => {
    stubFetch(400, { error: { code: "params_mismatch", message: "Missing example for kw" } });
    const first = await create();
    expect(first.json.wasiError).toBe("Missing example for kw");
    stubFetch(201, { id: "tpl_7", status: "pending" });
    const again = await patch(String(first.json.id), { body: BODY });
    expect(again.status).toBe(200);
    expect(again.json.wasiError).toBeUndefined();
    expect(lastCall()).toMatchObject({ method: "POST", url: "https://wasi.test/api/v1/templates" });
    expect(await tpl()).toMatchObject({ wasiTemplateId: "tpl_7", wasiStatus: "pending" });
  });

  it("W5 AC4: Wasi unreachable keeps the template as not submitted", async () => {
    fetchMock = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    vi.stubGlobal("fetch", fetchMock);
    const r = await create();
    expect(r.json.wasiError).toMatch(/could not be reached/);
    expect(await tpl()).toMatchObject({ wasiStatus: null, wasiTemplateId: null });
  });

  it("W5 AC4: a refused edit of a submitted template returns the message and keeps the old text", async () => {
    const t = await seedTemplate({ wasiTemplateId: "tpl_1", wasiStatus: "approved", metaTemplateName: "site_visit" });
    stubFetch(400, { error: { code: "validation_failed", message: "The request is malformed.", details: [{ message: "body: too many variables" }] } });
    const r = await patch(t.id, { body: "Hi {{name}} {{kw}} {{date}} {{time}} ok." });
    expect(r.status).toBe(400);
    expect(r.json.error).toBe("The request is malformed.: body: too many variables");
    expect(await tpl()).toMatchObject({ body: BODY, wasiStatus: "approved" });
  });

  it("W5 AC4: an edit of a template Wasi no longer has marks it missing; saving again submits it as new", async () => {
    const t = await seedTemplate({ wasiTemplateId: "tpl_1", wasiStatus: "approved", metaTemplateName: "site_visit" });
    stubFetch(404, { error: { code: "template_not_found", message: "Wrong id" } });
    const newBody = "Hello {{name}}, see you soon. Thanks!";
    const r = await patch(t.id, { body: newBody });
    expect(r.status).toBe(409);
    expect(await tpl()).toMatchObject({ wasiStatus: "missing", wasiTemplateId: null, body: BODY });
    stubFetch(201, { id: "tpl_8", status: "pending" });
    await patch(t.id, { body: newBody });
    expect(lastCall().method).toBe("POST");
    expect(await tpl()).toMatchObject({ wasiTemplateId: "tpl_8", wasiStatus: "pending", body: newBody });
  });

  it("W5 AC4: 401 flips the organisation to reconnect_needed, 402 to payment_needed", async () => {
    stubFetch(401, { error: { code: "unauthorized", message: "Key cancelled" } });
    expect((await create()).json.wasiError).toMatch(/Reconnect/);
    expect((await org()).wasiStatus).toBe("reconnect_needed");
    expect((await tpl()).wasiStatus).toBeNull();

    await db.organization.update({ where: { id: orgId }, data: { wasiStatus: "connected" } });
    stubFetch(402, { error: { code: "payment_required", message: "Unpaid" } });
    expect((await sync()).status).toBe(502);
    expect((await org()).wasiStatus).toBe("payment_needed");
  });

  it("W5 AC4: while WhatsApp needs attention, templates are saved but not submitted", async () => {
    await db.organization.update({ where: { id: orgId }, data: { wasiStatus: "reconnect_needed" } });
    const r = await create();
    expect(r.json.wasiError).toMatch(/not submitted/);
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await sync()).status).toBe(409);
  });

  it("W5 AC4: an unreadable stored key flags reconnect_needed", async () => {
    await db.organization.update({ where: { id: orgId }, data: { wasiApiKeyEnc: "garbage" } });
    expect((await create()).json.wasiError).toMatch(/Reconnect/);
    expect((await org()).wasiStatus).toBe("reconnect_needed");
  });
});

describe("W5 AC5: sync imports existing templates without duplicating them", () => {
  const LIST = [
    { id: "tpl_1", name: "site_visit", category: "Utility", language: "en_US", status: "approved", body: BODY },
    { id: "tpl_9", name: "welcome", category: "Utility", language: "en_US", status: "approved", body: "Hi {{name}}, welcome to {{company}}!" },
    { id: "tpl_10", name: "order_update", category: "Marketing", language: "en_US", status: "rejected", body: "Hello {{customer_name}}, news for you." },
    { id: "tpl_11", name: "login_code", category: "Authentication", language: "en_US", status: "approved" },
    { nonsense: true },
  ];

  it("W5 AC5: matches by id, then by name + identical text; imports the rest; skips OTP and malformed; marks vanished ones missing", async () => {
    await seedTemplate({ wasiTemplateId: "tpl_1", wasiStatus: "pending", metaTemplateName: "site_visit" });
    await seedTemplate({ key: "welcome", name: "Welcome", body: "Hi {{name}}, welcome to {{company}}!" });
    await seedTemplate({ key: "gone", name: "Gone", wasiTemplateId: "tpl_gone", wasiStatus: "approved", metaTemplateName: "gone" });
    await seedTemplate({ key: "local_only", name: "Local" });
    stubFetch(200, { templates: LIST });

    const r = await sync();
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ linked: 2, imported: 1, missing: 1, skipped: 2 });
    expect(lastCall()).toMatchObject({ url: "https://wasi.test/api/v1/templates", method: "GET", auth: `Bearer ${KEY}` });
    expect(await tpl()).toMatchObject({ wasiStatus: "approved" });
    expect(await tpl({ key: "welcome" })).toMatchObject({ wasiTemplateId: "tpl_9", wasiStatus: "approved", metaTemplateName: "welcome", body: "Hi {{name}}, welcome to {{company}}!" });
    expect(await tpl({ key: "order_update" })).toMatchObject({ wasiTemplateId: "tpl_10", wasiStatus: "rejected", category: "MARKETING", language: "en", name: "order_update" });
    expect(await tpl({ key: "gone" })).toMatchObject({ wasiStatus: "missing", wasiTemplateId: null });
    expect(await tpl({ key: "local_only" })).toMatchObject({ wasiStatus: null, wasiTemplateId: null });
  });

  it("W5 AC5: syncing again (bare-array answer) creates no duplicates", async () => {
    stubFetch(200, LIST);
    await sync();
    const count = await db.messageTemplate.count({ where: { organizationId: orgId } });
    const again = await sync();
    expect(again.json).toMatchObject({ imported: 0, linked: 3 });
    expect(await db.messageTemplate.count({ where: { organizationId: orgId } })).toBe(count);
  });

  it("W5 AC5: an imported name that clashes with a local key gets its own key", async () => {
    await seedTemplate({ key: "order_update", name: "Local order", language: "hi" });
    stubFetch(200, { data: [LIST[2]] });
    expect((await sync()).json).toMatchObject({ imported: 1 });
    expect(await tpl({ key: "order_update_2" })).toMatchObject({ wasiTemplateId: "tpl_10" });
    expect((await tpl({ key: "order_update" })).wasiTemplateId).toBeNull();
  });

  it("W5 AC5: an unexpected answer changes nothing", async () => {
    await seedTemplate({ wasiTemplateId: "tpl_1", wasiStatus: "approved" });
    stubFetch(200, { weird: 1 });
    expect((await sync()).status).toBe(502);
    expect((await tpl()).wasiStatus).toBe("approved");
  });

  it("W5 AC5: the list route returns the WhatsApp status fields", async () => {
    await seedTemplate({ wasiTemplateId: "tpl_1", wasiStatus: "rejected", rejectionReason: "INVALID_FORMAT" });
    const rows = (await (await listRoute(req("/api/templates", "GET"), { params: Promise.resolve({}) })).json()) as Record<string, unknown>[];
    expect(rows[0]).toMatchObject({ wasiStatus: "rejected", rejectionReason: "INVALID_FORMAT", wasiTemplateId: "tpl_1" });
  });
});

describe("W5 review fixes", () => {
  const JSON_HEADERS = { "content-type": "application/json" };
  /** Answers by path + query; anything else is a 404 (and is visible in fetchMock.mock.calls). */
  const stubRoutes = (routes: Record<string, [number, unknown] | (() => never)>) => {
    fetchMock = vi.fn(async (u: string) => {
      const url = new URL(String(u));
      const r = routes[`${url.pathname}${url.search}`];
      if (typeof r === "function") return r();
      const [status, body] = r ?? [404, { error: { code: "not_found", message: "no route" } }];
      return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
    });
    vi.stubGlobal("fetch", fetchMock);
  };
  const paths = () => fetchMock.mock.calls.map(([u]) => String(u));

  describe("W5 fix 1: connecting syncs templates", () => {
    const TOKEN = { clientId: "cl_1", apiKey: "wasi_live_NEW", webhookSecret: "whsec_NEW", phoneNumber: "+91 98400 00000" };
    beforeEach(async () => {
      for (const [k, v] of Object.entries({ WASI_PARTNER_SECRET: "partner-secret", WASI_REDIRECT_URI: "https://crm.test/api/wasi/callback", APP_URL: "https://crm.test" })) vi.stubEnv(k, v);
      await db.organization.update({ where: { id: orgId }, data: { wasiStatus: null, wasiApiKeyEnc: null, wasiWebhookSecretEnc: null } });
    });
    const connect = async () => {
      const state = new URL(await startConnect(orgId, "u1")).searchParams.get("state");
      return completeConnect({ state, code: "code-1", error: null });
    };

    it("W5 fix 1: after the token exchange, existing templates get their real status with the new key", async () => {
      await seedTemplate({});
      stubRoutes({ "/api/partner/token": [200, TOKEN], "/api/v1/templates": [200, { templates: [{ id: "tpl_1", name: "site_visit", category: "Utility", language: "en_US", status: "approved", body: BODY }] }] });
      expect(await connect()).toMatchObject({ ok: true });
      expect(paths()).toEqual(["https://wasi.test/api/partner/token", "https://wasi.test/api/v1/templates"]);
      expect((fetchMock.mock.calls[1][1] as RequestInit).headers).toMatchObject({ authorization: "Bearer wasi_live_NEW" });
      expect(await tpl()).toMatchObject({ wasiTemplateId: "tpl_1", wasiStatus: "approved" });
    });

    it("W5 fix 1: a failing or unreachable sync never fails the connect", async () => {
      await seedTemplate({});
      stubRoutes({ "/api/partner/token": [200, TOKEN], "/api/v1/templates": [500, { error: { message: "boom" } }] });
      expect(await connect()).toMatchObject({ ok: true });
      expect((await org()).wasiStatus).toBe("connected");
      stubRoutes({ "/api/partner/token": [200, TOKEN], "/api/v1/templates": () => { throw new TypeError("fetch failed"); } });
      expect(await connect()).toMatchObject({ ok: true });
      expect((await tpl()).wasiStatus).toBeNull();
    });
  });

  describe("W5 fix 2: unfillable variables", () => {
    it("W5 fix 2: an old template with {{1}} can be deactivated and renamed; text edits and re-activating are still checked", async () => {
      const t = await seedTemplate({ body: "Hi {{1}}, your order is ready." });
      expect((await patch(t.id, { active: false })).status).toBe(200);
      expect((await patch(t.id, { name: "Old order note" })).status).toBe(200);
      expect(fetchMock).not.toHaveBeenCalled();
      expect((await patch(t.id, { body: "Hi {{1}}, it shipped." })).status).toBe(400);
      expect((await patch(t.id, { active: true })).status).toBe(400); // would be submitted
      expect(await tpl()).toMatchObject({ active: false, name: "Old order note", body: "Hi {{1}}, your order is ready." });
    });

    it("W5 fix 2: sync imports templates Zeedra can't fill as inactive", async () => {
      stubFetch(200, [
        { id: "p1", name: "positional", category: "Utility", language: "en_US", status: "approved", body: "Hi {{1}}, order {{2}} shipped." },
        { id: "u1", name: "unknown_var", category: "Utility", language: "en_US", status: "approved", body: "Hi {{customer_name}}, thanks." },
        { id: "ok", name: "fine", category: "Utility", language: "en_US", status: "approved", body: "Hi {{name}}, thanks." },
      ]);
      expect((await sync()).json).toMatchObject({ imported: 3 });
      expect(await tpl({ key: "positional" })).toMatchObject({ active: false, wasiStatus: "approved" });
      expect((await tpl({ key: "unknown_var" })).active).toBe(false);
      expect((await tpl({ key: "fine" })).active).toBe(true);
    });
  });

  describe("W5 fix 3: paging; missing only when the list is complete", () => {
    const item = (id: string, name: string) => ({ id, name, category: "Utility", language: "en_US", status: "approved", body: `Hi {{name}}, ${name} here.` });
    beforeEach(async () => {
      await seedTemplate({ key: "gone", metaTemplateName: "gone", wasiTemplateId: "tpl_gone", wasiStatus: "approved" });
    });

    it("W5 fix 3: follows next_cursor to the end, then marks unlisted templates missing", async () => {
      stubRoutes({
        "/api/v1/templates": [200, { templates: [item("a", "alpha")], next_cursor: "c2" }],
        "/api/v1/templates?cursor=c2": [200, { templates: [item("b", "beta")], next_cursor: null }],
      });
      expect((await sync()).json).toMatchObject({ imported: 2, missing: 1 });
      expect((await tpl({ key: "gone" })).wasiStatus).toBe("missing");
    });

    it("W5 fix 3: follows a same-host paging.next link", async () => {
      stubRoutes({
        "/api/v1/templates": [200, { data: [item("a", "alpha")], paging: { next: "https://wasi.test/api/v1/templates?after=X" } }],
        "/api/v1/templates?after=X": [200, { data: [item("b", "beta")], paging: {} }],
      });
      expect((await sync()).json).toMatchObject({ imported: 2, missing: 1 });
    });

    it("W5 fix 3: an unusable, foreign or repeating next page: nothing is marked missing and the key never leaves Wasi", async () => {
      stubRoutes({ "/api/v1/templates": [200, { templates: [item("a", "alpha")], has_more: true }] });
      expect((await sync()).json).toMatchObject({ imported: 1, missing: 0 });

      stubRoutes({ "/api/v1/templates": [200, { templates: [item("a", "alpha")], next: "https://evil.test/api/v1/templates?p=2" }] });
      expect((await sync()).json).toMatchObject({ missing: 0 });
      expect(paths().every((u) => u.startsWith("https://wasi.test/"))).toBe(true);

      stubRoutes({ "/api/v1/templates": [200, { templates: [item("a", "alpha")], next: "/api/v1/templates" }] });
      expect((await sync()).json).toMatchObject({ missing: 0 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect((await tpl({ key: "gone" })).wasiStatus).toBe("approved");
    });
  });

  it("W5 fix 4: deleting a submitted template while WhatsApp needs attention is refused (409) and nothing is deleted", async () => {
    const t = await seedTemplate({ wasiTemplateId: "tpl_1", wasiStatus: "approved", metaTemplateName: "site_visit" });
    const local = await seedTemplate({ key: "draft_only" });
    for (const wasiStatus of ["reconnect_needed", "payment_needed"]) {
      await db.organization.update({ where: { id: orgId }, data: { wasiStatus } });
      const r = await remove(t.id);
      expect(r.status).toBe(409);
      expect(r.json.error).toMatch(/connection/);
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await db.messageTemplate.count({ where: { id: t.id } })).toBe(1);
    expect((await remove(local.id)).status).toBe(200); // never submitted: nothing to bring back
  });

  describe("W5 fix 5: webhook and sync never touch drafts", () => {
    it("W5 fix 5: the webhook only updates templates linked to Wasi", async () => {
      await seedTemplate({ metaTemplateName: "site_visit", wasiStatus: null });
      expect((await deliver(statusEvent("APPROVED"))).status).toBe(200);
      expect((await tpl()).wasiStatus).toBeNull();
    });

    it("W5 fix 5: no language and several matches → nothing changes; one match → updated", async () => {
      await seedTemplate({ metaTemplateName: "site_visit", wasiTemplateId: "tpl_1", wasiStatus: "pending" });
      await seedTemplate({ key: "site_visit_hi", language: "hi", metaTemplateName: "site_visit", wasiTemplateId: "tpl_2", wasiStatus: "pending" });
      await deliver(statusEvent("APPROVED", { message_template_language: undefined }));
      expect((await tpl()).wasiStatus).toBe("pending");
      expect((await tpl({ key: "site_visit_hi" })).wasiStatus).toBe("pending");
      await db.messageTemplate.delete({ where: { organizationId_key: { organizationId: orgId, key: "site_visit_hi" } } });
      await deliver(statusEvent("APPROVED", { message_template_language: undefined, enqueued_at: "2026-12-22T01:00:00Z" }));
      expect((await tpl()).wasiStatus).toBe("approved");
    });

    it("W5 fix 5: a local draft with the same name but other text is kept; Wasi's comes in under its own key", async () => {
      await seedTemplate({ key: "welcome", name: "Welcome", body: "My new draft text for {{name}}." });
      stubFetch(200, { templates: [{ id: "tpl_9", name: "welcome", category: "Utility", language: "en_US", status: "approved", body: "Hi {{name}}, welcome!" }] });
      expect((await sync()).json).toMatchObject({ linked: 0, imported: 1 });
      expect(await tpl({ key: "welcome" })).toMatchObject({ body: "My new draft text for {{name}}.", wasiTemplateId: null, wasiStatus: null });
      expect(await tpl({ key: "welcome_2" })).toMatchObject({ body: "Hi {{name}}, welcome!", wasiTemplateId: "tpl_9", wasiStatus: "approved" });
    });
  });

  describe("W5 fix 6: paused or disabled templates in broadcasts and manual sends", () => {
    let userId = "";
    beforeEach(async () => {
      await db.notification.deleteMany();
      await db.broadcast.deleteMany();
      userId = session.userId = (await db.user.create({ data: { organizationId: orgId, name: "Owner", email: `o-${crypto.randomUUID()}@t.test`, passwordHash: "x" } })).id;
      await db.lead.create({ data: { organizationId: orgId, code: "LD-1", name: "Ravi Kumar", phone: "919811111111" } });
    });
    afterEach(() => {
      session.userId = "u1";
    });

    it("W5 fix 6: creating a broadcast with a paused template is refused with the reason", async () => {
      await seedTemplate({ metaTemplateName: "site_visit", wasiTemplateId: "tpl_1", wasiStatus: "paused" });
      const res = await broadcastRoute(req("/api/broadcasts", "POST", { name: "Offer", templateKey: "site_visit", audience: {} }), { params: Promise.resolve({}) });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toMatch(/paused by WhatsApp/);
      expect(await db.broadcast.count()).toBe(0);
    });

    const scheduled = () => db.broadcast.create({ data: { organizationId: orgId, name: "Offer", templateKey: "site_visit", audience: {}, scheduledAt: new Date(Date.now() - 60_000), total: 1, createdById: userId } });

    it("W5 fix 6: a running broadcast whose template got paused is held (no sends, no failures) until reinstated", async () => {
      await seedTemplate({ metaTemplateName: "site_visit", wasiTemplateId: "tpl_1", wasiStatus: "paused" });
      const b = await scheduled();
      await runNurture();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(await db.broadcast.findUniqueOrThrow({ where: { id: b.id } })).toMatchObject({ status: "SENDING", failed: 0, processed: 0 });
    });

    it("W5 fix 6: a disabled template cancels the broadcast once and tells its creator", async () => {
      await seedTemplate({ metaTemplateName: "site_visit", wasiTemplateId: "tpl_1", wasiStatus: "disabled" });
      const b = await scheduled();
      await runNurture();
      await runNurture();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(await db.broadcast.findUniqueOrThrow({ where: { id: b.id } })).toMatchObject({ status: "CANCELLED", failed: 0 });
      const notes = await db.notification.findMany({ where: { userId } });
      expect(notes).toHaveLength(1);
      expect(notes[0].body).toMatch(/disabled by WhatsApp/);
    });

    it("W5 fix 6: a manual send of a paused template answers 400 with the reason", async () => {
      await seedTemplate({ metaTemplateName: "site_visit", wasiTemplateId: "tpl_1", wasiStatus: "paused" });
      const lead = await db.lead.findFirstOrThrow({ where: { organizationId: orgId } });
      const res = await whatsappRoute(req("/api/whatsapp", "POST", { action: "send", leadId: lead.id, templateKey: "site_visit" }), { params: Promise.resolve({}) });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toMatch(/paused by WhatsApp/);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});

