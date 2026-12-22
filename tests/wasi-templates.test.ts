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
import { templateKeyFromName, templateVariables } from "@/lib/text";
import { toWasiName } from "@/lib/wasi-templates";
import { completeConnect, startConnect } from "@/lib/wasi";
import { POST as broadcastRoute } from "@/app/api/broadcasts/route";
import { POST as whatsappRoute } from "@/app/api/whatsapp/route";
import { runNurture, startFlow } from "@/lib/nurture/engine";
import { fireTrigger } from "@/lib/automation/engine";
// T1 template builder (build-docs/features/template-builder.md, Contract).
import { GET as headerRoute } from "@/app/api/templates/[id]/header/route";
import { POST as automationCreateRoute } from "@/app/api/automations/route";
import { PATCH as automationPatchRoute } from "@/app/api/automations/[id]/route";
import { PATCH as flowPatchRoute } from "@/app/api/flows/[id]/route";
import { customVariables } from "@/lib/template-vars";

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
/** The last Wasi call. A multipart body (T1 header file) gives `body` = the parsed `data` part and `file` = the `file` part. */
const lastCall = () => {
  const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
  const form = init.body instanceof FormData ? init.body : undefined;
  return {
    url: String(url),
    method: init.method,
    auth: new Headers(init.headers).get("authorization") ?? undefined,
    body: form ? JSON.parse(String(form.get("data"))) : init.body ? JSON.parse(init.body as string) : undefined,
    file: (form?.get("file") ?? undefined) as Blob | undefined,
  };
};
const req = (url: string, method: string, body?: unknown) =>
  new Request(`https://crm.test${url}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }) as never;
const BASE = { key: "site_visit", name: "Site visit", category: "UTILITY", language: "en", body: BODY };
const create = async (over: Record<string, unknown> = {}) => {
  const res = await createRoute(req("/api/templates", "POST", { ...BASE, ...over }), { params: Promise.resolve({}) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
};

// T1 multipart: a `data` part (the JSON as a string) and a `file` part whose type is told by its magic bytes.
type Kind = "jpeg" | "png" | "pdf" | "mp4" | "text";
const MAGIC: Record<Kind, number[]> = {
  jpeg: [0xff, 0xd8, 0xff, 0xe0],
  png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  pdf: [...Buffer.from("%PDF-1.7\n")],
  mp4: [0x00, 0x00, 0x00, 0x18, ...Buffer.from("ftypmp42")],
  text: [...Buffer.from("just some text")],
};
const MIME: Record<Kind, string> = { jpeg: "image/jpeg", png: "image/png", pdf: "application/pdf", mp4: "video/mp4", text: "text/plain" };
const FILENAME: Record<Kind, string> = { jpeg: "offer.jpg", png: "offer.png", pdf: "brochure.pdf", mp4: "tour.mp4", text: "notes.txt" };
/** A header file: `kind`'s magic bytes then filler. `type`/`name` can lie, as a browser's can. */
const upload = (kind: Kind, o: { size?: number; type?: string; name?: string } = {}) => {
  const bytes = new Uint8Array(Math.max(o.size ?? 256, MAGIC[kind].length)).fill(0x20);
  bytes.set(MAGIC[kind]);
  return { bytes, file: new File([bytes], o.name ?? FILENAME[kind], { type: o.type ?? MIME[kind] }) };
};
const sameBytes = async (blob: Blob | undefined, bytes: Uint8Array) => !!blob && Buffer.from(await blob.arrayBuffer()).equals(Buffer.from(bytes));
const multipart = (url: string, method: string, data: unknown, file?: File) => {
  const fd = new FormData();
  fd.set("data", typeof data === "string" ? data : JSON.stringify(data));
  if (file) fd.set("file", file);
  return new Request(`https://crm.test${url}`, { method, body: fd }) as never;
};
const createForm = async (over: Record<string, unknown>, file?: File) => {
  const res = await createRoute(multipart("/api/templates", "POST", { ...BASE, ...over }, file), { params: Promise.resolve({}) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
};
const patchForm = async (id: string, body: Record<string, unknown>, file?: File) => {
  const res = await patchRoute(multipart(`/api/templates/${id}`, "PATCH", body, file), { params: Promise.resolve({ id }) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
};
const getHeader = (id: string) => headerRoute(req(`/api/templates/${id}/header`, "GET"), { params: Promise.resolve({ id }) });
/** Stored T1 columns (typed loosely so this file doesn't depend on the generated client). */
type Stored = { headerType: string; headerText: string | null; headerMediaData: Uint8Array | null; headerMediaMime: string | null; headerMediaName: string | null; headerMediaUrl: string | null; footer: string | null; buttons: unknown; paramExamples: unknown };
const stored = async (where?: Record<string, unknown>) => (await tpl(where)) as unknown as Stored;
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
    stubFetch(200, LIST);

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
    stubFetch(200, [LIST[2]]);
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
      stubRoutes({ "/api/partner/token": [200, TOKEN], "/api/v1/templates": [200, [{ id: "tpl_1", name: "site_visit", category: "Utility", language: "en_US", status: "approved", body: BODY }]] });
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

    // T1 AC6 changed this: custom named variables ({{customer_name}}) are fine now; only positional ones stay inactive.
    it("W5 fix 2 + T1 AC6: sync imports positional templates as inactive; custom named variables are active", async () => {
      stubFetch(200, [
        { id: "p1", name: "positional", category: "Utility", language: "en_US", status: "approved", body: "Hi {{1}}, order {{2}} shipped." },
        { id: "u1", name: "unknown_var", category: "Utility", language: "en_US", status: "approved", body: "Hi {{customer_name}}, thanks." },
        { id: "ok", name: "fine", category: "Utility", language: "en_US", status: "approved", body: "Hi {{name}}, thanks." },
      ]);
      expect((await sync()).json).toMatchObject({ imported: 3 });
      expect(await tpl({ key: "positional" })).toMatchObject({ active: false, wasiStatus: "approved" });
      expect((await tpl({ key: "unknown_var" })).active).toBe(true);
      expect((await tpl({ key: "fine" })).active).toBe(true);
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
      stubFetch(200, [{ id: "tpl_9", name: "welcome", category: "Utility", language: "en_US", status: "approved", body: "Hi {{name}}, welcome!" }]);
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


// T1 template builder: build-docs/features/template-builder.md AC1–AC6 and its Contract (AC7 is checked in the browser).
const OFFER = "Hi {{name}}, your solar system now costs {{offer_price}} after subsidy. Reply to book.";
const SAMPLES = { offer_price: "₹1,20,000" };
const URL_BTN = { type: "URL", text: "See offer", url: "https://solar.example.com/offer" };
const QR_BTN = { type: "QUICK_REPLY", text: "Call me" };
const PHONE_BTN = { type: "PHONE_NUMBER", text: "Call us", phone: "+919840055500" };
const count = () => db.messageTemplate.count({ where: { organizationId: orgId } });
/** Every T1 refusal: 400 naming the field, Wasi not called, nothing stored. */
const expectRefused = async (r: { status: number; json: Record<string, unknown> }, field: RegExp, storedBefore = 0) => {
  expect(r.status).toBe(400);
  expect(JSON.stringify(r.json)).toMatch(field); // the message (or its details) names the field
  expect(fetchMock).not.toHaveBeenCalled();
  expect(await count()).toBe(storedBefore);
};

describe("T1 AC1: header, footer, buttons and own variables with samples reach Wasi", () => {
  it("T1 AC1: text header, {{name}} + {{offer_price}} with a sample, footer, URL + quick-reply buttons → saved and submitted with all of them", async () => {
    const footer = "Reply STOP to opt out";
    const r = await create({ headerType: "TEXT", headerText: "Diwali offer", body: OFFER, footer, buttons: [URL_BTN, QR_BTN], paramExamples: SAMPLES });
    expect(r.status).toBe(200);
    expect(r.json.wasiError).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const c = lastCall();
    expect(c).toMatchObject({ url: "https://wasi.test/api/v1/templates", method: "POST", auth: `Bearer ${KEY}` });
    expect(c.file).toBeUndefined();
    expect(c.body).toEqual({
      name: "site_visit", category: "Utility", language: "en_US", body: OFFER,
      bodyParamExamples: { name: "Ravi", offer_price: "₹1,20,000" },
      header: { type: "TEXT", text: "Diwali offer" },
      footer,
      buttons: [{ type: "URL", text: "See offer", url: "https://solar.example.com/offer" }, { type: "QUICK_REPLY", text: "Call me" }],
    });
    expect(await stored()).toMatchObject({ headerType: "TEXT", headerText: "Diwali offer", footer, buttons: [URL_BTN, QR_BTN], paramExamples: SAMPLES, headerMediaData: null });
    expect(await tpl()).toMatchObject({ wasiTemplateId: "tpl_1", wasiStatus: "pending" });
  });

  it("T1 AC1: a phone button reaches Wasi as phone_number", async () => {
    expect((await create({ body: OFFER, paramExamples: SAMPLES, buttons: [PHONE_BTN] })).status).toBe(200);
    expect(lastCall().body.buttons).toEqual([{ type: "PHONE_NUMBER", text: "Call us", phone_number: expect.stringMatching(/919840055500$/) }]);
  });

  it("T1 AC1: a sample typed for a Zeedra variable overrides the built-in one", async () => {
    expect((await create({ body: OFFER, paramExamples: { ...SAMPLES, name: "Priya" } })).status).toBe(200);
    expect(lastCall().body.bodyParamExamples).toEqual({ name: "Priya", offer_price: "₹1,20,000" });
  });

  it("T1 AC1: the largest allowed button set (7 quick replies, 2 links, 1 phone; 10 in all) is accepted", async () => {
    const qr = Array.from({ length: 7 }, (_, i) => ({ type: "QUICK_REPLY", text: `Option ${i + 1}` }));
    const buttons = [...qr, URL_BTN, { ...URL_BTN, text: "Brochure", url: "https://solar.example.com/b" }, PHONE_BTN];
    const r = await create({ body: OFFER, paramExamples: SAMPLES, buttons });
    expect(r.status).toBe(200);
    expect(lastCall().body.buttons).toHaveLength(10);
  });

  it("T1 AC1: customVariables() lists the body variables Zeedra doesn't fill", () => {
    expect(customVariables(OFFER)).toEqual(["offer_price"]);
    expect(customVariables(BODY)).toEqual([]);
  });
});

describe("T1 AC2: a header file reaches Wasi as multipart, and again on every edit", () => {
  it("T1 AC2: an image header uploaded with the template → Wasi gets multipart data + file; the file is stored", async () => {
    const { bytes, file } = upload("png");
    const r = await createForm({ headerType: "IMAGE", body: OFFER, paramExamples: SAMPLES }, file);
    expect(r.status).toBe(200);
    expect(r.json.hasHeaderFile).toBe(true);
    expect(r.json).not.toHaveProperty("headerMediaData");
    const c = lastCall();
    expect(c).toMatchObject({ url: "https://wasi.test/api/v1/templates", method: "POST", auth: `Bearer ${KEY}` });
    expect(c.body).toMatchObject({ name: "site_visit", body: OFFER, header: { type: "IMAGE" }, bodyParamExamples: { offer_price: "₹1,20,000" } });
    expect(await sameBytes(c.file, bytes)).toBe(true);
    expect(c.file?.type).toBe("image/png");
    const s = await stored();
    expect(s).toMatchObject({ headerType: "IMAGE", headerMediaMime: "image/png", headerMediaName: "offer.png", headerMediaUrl: null });
    expect(Buffer.from(s.headerMediaData!).equals(Buffer.from(bytes))).toBe(true);
  });

  it("T1 AC2: JPEG (image), MP4 (video) and PDF (document) are recognised by their bytes", async () => {
    for (const [kind, headerType] of [["jpeg", "IMAGE"], ["mp4", "VIDEO"], ["pdf", "DOCUMENT"]] as const) {
      const { bytes, file } = upload(kind);
      const r = await createForm({ key: `h_${kind}`, headerType, body: OFFER, paramExamples: SAMPLES }, file);
      expect(r.status).toBe(200);
      expect(lastCall().body.header).toEqual({ type: headerType });
      expect(await sameBytes(lastCall().file, bytes)).toBe(true);
      expect((await stored({ key: `h_${kind}` })).headerMediaMime).toBe(MIME[kind]);
    }
  });

  it("T1 AC2: editing the text of a submitted template with a stored file PUTs the file again", async () => {
    const { bytes, file } = upload("png");
    const first = await createForm({ headerType: "IMAGE", body: OFFER, paramExamples: SAMPLES }, file);
    stubFetch(200, { id: "tpl_1", status: "pending" });
    const newBody = "Hello {{name}}, the offer price is {{offer_price}} this week. Reply to book.";
    const r = await patch(String(first.json.id), { body: newBody });
    expect(r.status).toBe(200);
    expect(r.json).not.toHaveProperty("headerMediaData");
    const c = lastCall();
    expect(c).toMatchObject({ url: "https://wasi.test/api/v1/templates/tpl_1", method: "PUT", body: { body: newBody, header: { type: "IMAGE" } } });
    expect(await sameBytes(c.file, bytes)).toBe(true);
  });

  it("T1 AC2: a new file on edit replaces the stored one and is what Wasi gets", async () => {
    const first = await createForm({ headerType: "IMAGE", body: OFFER, paramExamples: SAMPLES }, upload("png").file);
    stubFetch(200, { id: "tpl_1", status: "pending" });
    const { bytes, file } = upload("jpeg", { size: 512 });
    const r = await patchForm(String(first.json.id), { body: OFFER.replace("Reply", "Please reply") }, file);
    expect(r.status).toBe(200);
    expect(lastCall().method).toBe("PUT");
    expect(await sameBytes(lastCall().file, bytes)).toBe(true);
    const s = await stored();
    expect(s.headerMediaMime).toBe("image/jpeg");
    expect(Buffer.from(s.headerMediaData!).equals(Buffer.from(bytes))).toBe(true);
  });

  // Assumption: a footer/button/header change is a content change, so it goes back to review like a body change.
  it("T1 AC2: changing only the footer of a submitted template PUTs it with the file", async () => {
    const { bytes, file } = upload("png");
    const first = await createForm({ headerType: "IMAGE", body: OFFER, paramExamples: SAMPLES }, file);
    stubFetch(200, { id: "tpl_1", status: "pending" });
    expect((await patch(String(first.json.id), { footer: "Offer valid till Sunday" })).status).toBe(200);
    expect(lastCall()).toMatchObject({ method: "PUT", body: { footer: "Offer valid till Sunday" } });
    expect(await sameBytes(lastCall().file, bytes)).toBe(true);
  });

  it("T1 AC2: a public https link instead of a file → JSON with headerMediaUrl, sent again on edit", async () => {
    const link = "https://cdn.example.com/tour.mp4";
    const first = await create({ headerType: "VIDEO", headerMediaUrl: link, body: OFFER, paramExamples: SAMPLES });
    expect(first.status).toBe(200);
    expect(first.json.hasHeaderFile).toBe(false);
    expect(lastCall().file).toBeUndefined();
    expect(lastCall().body).toMatchObject({ header: { type: "VIDEO" }, headerMediaUrl: link });
    stubFetch(200, { id: "tpl_1", status: "pending" });
    await patch(String(first.json.id), { body: OFFER.replace("Reply", "Please reply") });
    expect(lastCall()).toMatchObject({ method: "PUT", body: { headerMediaUrl: link } });
  });

  it("T1 AC2: PATCH to headerType NONE (or TEXT) clears the stored file and link", async () => {
    const png = upload("png").bytes;
    const a = await seedTemplate({ key: "with_file", active: false, headerType: "IMAGE", headerMediaData: Buffer.from(png), headerMediaMime: "image/png", headerMediaName: "offer.png" });
    const b = await seedTemplate({ key: "with_link", active: false, headerType: "VIDEO", headerMediaUrl: "https://cdn.example.com/tour.mp4" });
    expect((await patch(a.id, { headerType: "NONE" })).status).toBe(200);
    const r = await patch(b.id, { headerType: "TEXT", headerText: "Solar tour" });
    expect(r.status).toBe(200);
    expect(r.json.hasHeaderFile).toBe(false);
    expect(await stored({ key: "with_file" })).toMatchObject({ headerType: "NONE", headerMediaData: null, headerMediaMime: null, headerMediaName: null, headerMediaUrl: null });
    expect(await stored({ key: "with_link" })).toMatchObject({ headerType: "TEXT", headerText: "Solar tour", headerMediaData: null, headerMediaUrl: null });
    expect((await getHeader(a.id)).status).toBe(404);
  });
});

describe("T1 AC3: rule violations are refused with a clear message; Wasi is not called; nothing is stored", () => {
  const ok = { body: OFFER, paramExamples: SAMPLES };
  const qr = (n: number) => Array.from({ length: n }, (_, i) => ({ type: "QUICK_REPLY", text: `Option ${i + 1}` }));
  const cases: [string, Record<string, unknown>, RegExp][] = [
    ["a custom variable with no sample", { body: OFFER, paramExamples: {} }, /offer_price/],
    ["a blank sample", { paramExamples: { offer_price: "   " } }, /offer_price|sample/i],
    ["a sample over 200 characters", { paramExamples: { offer_price: "x".repeat(201) } }, /offer_price|sample/i],
    ["{{1}} (numbered variable)", { body: "Hi {{1}}, your offer is ready. Reply to book." }, /\{\{1\}\}|name/i],
    ["a variable at the very start of the body", { body: "{{name}}, your offer is ready. Reply to book." }, /start|first|begin/i],
    ["a variable at the very end of the body (after trimming)", { body: "Your offer is ready, {{name}}\n  " }, /end|last/i],
    ["11 buttons", { buttons: qr(11) }, /button/i],
    ["3 URL buttons", { buttons: [URL_BTN, URL_BTN, URL_BTN].map((b, i) => ({ ...b, text: `Link ${i}` })) }, /button|link|url/i],
    ["2 phone buttons", { buttons: [PHONE_BTN, { ...PHONE_BTN, text: "Call office" }] }, /button|phone/i],
    ["quick replies not grouped together", { buttons: [QR_BTN, URL_BTN, { type: "QUICK_REPLY", text: "Later" }] }, /quick|button/i],
    ["a wa.me link button", { buttons: [{ ...URL_BTN, url: "https://wa.me/919840055500" }] }, /wa\.me|whatsapp|link|url/i],
    ["a whatsapp.com link button", { buttons: [{ ...URL_BTN, url: "https://api.whatsapp.com/send?phone=919840055500" }] }, /whatsapp|link|url/i],
    ["an http (not https) link button", { buttons: [{ ...URL_BTN, url: "http://solar.example.com/offer" }] }, /https|link|url/i],
    ["a phone button without a full number", { buttons: [{ ...PHONE_BTN, phone: "98400" }] }, /phone|number/i],
    ["button text over 25 characters", { buttons: [{ ...QR_BTN, text: "x".repeat(26) }] }, /button|text/i],
    ["headerText over 60 characters", { headerType: "TEXT", headerText: "x".repeat(61) }, /header/i],
    ["a text header without text", { headerType: "TEXT" }, /header/i],
    ["a text header with {{x}}", { headerType: "TEXT", headerText: "Offer for {{name}}" }, /header/i],
    ["a footer over 60 characters", { footer: "x".repeat(61) }, /footer/i],
    ["a footer with {{x}}", { footer: "Thanks {{name}}" }, /footer/i],
    ["a media header with neither a file nor a link", { headerType: "IMAGE" }, /header|file|link/i],
    ["a private-host link: http://127.0.0.1", { headerType: "IMAGE", headerMediaUrl: "http://127.0.0.1/offer.png" }, /link|url|https|address|host/i],
    ["a private-host link: https://10.0.0.5", { headerType: "IMAGE", headerMediaUrl: "https://10.0.0.5/offer.png" }, /link|url|address|host|private/i],
    ["a private-host link: https://localhost", { headerType: "IMAGE", headerMediaUrl: "https://localhost/offer.png" }, /link|url|address|host|private/i],
  ];

  it.each(cases)("T1 AC3: refuses %s", async (_label, over, field) => {
    await expectRefused(await create({ ...ok, ...over }), field);
  });

  it("T1 AC3: refuses link and quick-reply buttons interleaved (URL, quick reply, URL): Meta keeps each kind together", async () => {
    await expectRefused(await create({ ...ok, buttons: [URL_BTN, QR_BTN, { ...URL_BTN, text: "Brochure" }] }), /quick|button/i);
  });

  it("T1 decision: Meta-only rules (samples, variable at the start or end) apply only on Wasi; structural rules apply to every org", async () => {
    await db.organization.update({ where: { id: orgId }, data: { wasiStatus: null, wasiApiKeyEnc: null } });
    const local = await create({ key: "local_edge", body: "{{name}}, your price is {{offer_price}}", paramExamples: {} });
    expect(local.status).toBe(200);
    for (const over of [{ body: "Hi {{1}}, your offer is ready." }, { buttons: [{ ...URL_BTN, url: "https://wa.me/919840055500" }] }, { buttons: [{ ...QR_BTN, text: "x".repeat(26) }] }])
      await expectRefused(await create({ ...ok, key: "local_bad", ...over }), /name|button|wa\.me|text/i, 1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("T1 decision: the shared rules module gives the editor the same answers (Meta-only rules only with wasi)", async () => {
    const { templateErrors, isPublicHttpsUrl, linkError } = await import("@/lib/template-rules");
    const draft = { name: "Offer", key: "", metaTemplateName: "", body: "{{name}}, pay {{offer_price}}", headerType: "NONE" as const, headerText: "", headerMediaUrl: "", hasFile: false, footer: "", buttons: [], samples: {} };
    expect(templateErrors(draft)).toEqual({});
    expect(Object.keys(templateErrors(draft, { wasi: true })).sort()).toEqual(["body", "sample.offer_price"]);
    expect(isPublicHttpsUrl("https://cdn.example.com/a.png")).toBe(true);
    for (const u of ["https://localhost/a.png", "https://10.0.0.5/a.png", "https://[::1]/a.png", "https://intranet/a.png", "https://files.corp/a.png", "https://user:pw@cdn.example.com/a.png"]) expect(isPublicHttpsUrl(u)).toBe(false);
    expect(linkError("http://cdn.example.com/a.png")).toMatch(/https/);
    expect(linkError("https://192.168.1.4/a.png")).toMatch(/private/);
    expect(linkError("https://api.whatsapp.com/send", { button: true })).toMatch(/wa\.me|whatsapp/i);
  });

  it("T1 AC3: refuses a header file over 4 MB and asks for a link", async () => {
    const r = await createForm({ ...ok, headerType: "IMAGE" }, upload("png", { size: 4 * 1024 * 1024 + 1 }).file);
    await expectRefused(r, /link/i);
  });

  it("T1 AC3: refuses a file whose bytes don't match headerType (the browser's type and name are ignored)", async () => {
    const mismatches: [string, File][] = [
      ["IMAGE", upload("pdf").file],
      ["VIDEO", upload("png").file],
      ["DOCUMENT", upload("jpeg").file],
      ["IMAGE", upload("text", { type: "image/png", name: "offer.png" }).file], // lies about being a PNG
    ];
    for (const [headerType, file] of mismatches) await expectRefused(await createForm({ ...ok, headerType }, file), /file|header|type|image|video|document|pdf/i);
  });

  it("T1 AC3: refuses a multipart upload whose data part isn't JSON", async () => {
    const res = await createRoute(multipart("/api/templates", "POST", "{not json", upload("png").file), { params: Promise.resolve({}) });
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await count()).toBe(0);
  });

  it("T1 AC3: PATCH is checked the same way: a wa.me button on an existing template is refused and nothing changes", async () => {
    const t = await seedTemplate({ wasiTemplateId: "tpl_1", wasiStatus: "approved", metaTemplateName: "site_visit" });
    const r = await patch(t.id, { buttons: [{ ...URL_BTN, url: "https://wa.me/919840055500" }] });
    await expectRefused(r, /wa\.me|whatsapp|link|url/i, 1);
    expect(await stored()).toMatchObject({ buttons: null, body: BODY });
  });
});

// AC4 (key from the name) is the "template-auto-key" block at the end of this file.

describe("T1 AC5: an existing body-only template submits exactly the same request as before (regression)", () => {
  it("T1 AC5: create sends byte-identical JSON {name, category, language, body, bodyParamExamples}", async () => {
    expect((await create()).status).toBe(200);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://wasi.test/api/v1/templates");
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("content-type")).toBe("application/json");
    expect(init.body).toBe(JSON.stringify({ name: "site_visit", category: "Utility", language: "en_US", body: BODY, bodyParamExamples: { name: "Ravi", kw: "3.3", date: "Sat, 25 Oct" } }));
  });

  it("T1 AC5: the builder's empty values (no header, no footer, no buttons, no samples) change nothing", async () => {
    expect((await create({ headerType: "NONE", footer: null, buttons: [], paramExamples: {} })).status).toBe(200);
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[1].body).toBe(
      JSON.stringify({ name: "site_visit", category: "Utility", language: "en_US", body: BODY, bodyParamExamples: { name: "Ravi", kw: "3.3", date: "Sat, 25 Oct" } }),
    );
  });

  it("T1 AC5: editing a body-only template PUTs byte-identical JSON {body, bodyParamExamples}", async () => {
    const t = await seedTemplate({ wasiTemplateId: "tpl_1", wasiStatus: "approved", metaTemplateName: "site_visit" });
    stubFetch(200, { id: "tpl_1", status: "pending" });
    const newBody = "Hello {{name}}, we visit on {{date}} at {{time}}. Thanks!";
    expect((await patch(t.id, { body: newBody })).status).toBe(200);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.body).toBe(JSON.stringify({ body: newBody, bodyParamExamples: { name: "Ravi", date: "Sat, 25 Oct", time: "11:00 AM" } }));
  });
});

describe("T1 AC6: sync imports header, footer, buttons and samples; custom named variables are active", () => {
  const RICH = {
    id: "tpl_20", name: "diwali_offer", category: "Marketing", language: "en_US", status: "approved",
    body: "Hi {{name}}, your system now costs {{offer_price}} with {{bonus_item}} free. Reply to book.",
    header: { type: "TEXT", text: "Diwali offer" },
    footer: "Reply STOP to opt out",
    buttons: [
      { type: "URL", text: "See offer", url: "https://solar.example.com/offer" },
      { type: "PHONE_NUMBER", text: "Call us", phone_number: "+919840055500" },
      { type: "QUICK_REPLY", text: "Not now" },
    ],
    bodyParamExamples: { name: "Ravi", offer_price: "₹1,20,000", bonus_item: "a smart meter" },
  };

  it("T1 AC6: a Wasi template with a header, buttons, a footer and custom variables + examples is imported active with paramExamples", async () => {
    stubFetch(200, [RICH, { id: "p1", name: "positional", category: "Utility", language: "en_US", status: "approved", body: "Hi {{1}}, order {{2}} shipped.", header: { type: "TEXT", text: "Order" } }]);
    expect((await sync()).json).toMatchObject({ imported: 2 });
    expect(await stored({ key: "diwali_offer" })).toMatchObject({
      active: true, wasiTemplateId: "tpl_20", wasiStatus: "approved", category: "MARKETING",
      headerType: "TEXT", headerText: "Diwali offer", footer: "Reply STOP to opt out",
      buttons: [
        { type: "URL", text: "See offer", url: "https://solar.example.com/offer" },
        { type: "PHONE_NUMBER", text: "Call us", phone: expect.stringMatching(/919840055500$/) },
        { type: "QUICK_REPLY", text: "Not now" },
      ],
      paramExamples: { offer_price: "₹1,20,000", bonus_item: "a smart meter" },
    });
    expect(await tpl({ key: "positional" })).toMatchObject({ active: false, wasiStatus: "approved" });
  });
});

describe("T1 Contract: header file storage and access", () => {
  it("T1 Contract: GET /api/templates and create responses never contain headerMediaData and do contain hasHeaderFile", async () => {
    const created = await createForm({ headerType: "IMAGE", body: OFFER, paramExamples: SAMPLES }, upload("png").file);
    expect(created.json).not.toHaveProperty("headerMediaData");
    expect(created.json.hasHeaderFile).toBe(true);
    await seedTemplate({ key: "plain" });
    const rows = (await (await listRoute(req("/api/templates", "GET"), { params: Promise.resolve({}) })).json()) as Record<string, unknown>[];
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row).not.toHaveProperty("headerMediaData");
    expect(Object.fromEntries(rows.map((r) => [r.key, r.hasHeaderFile]))).toEqual({ site_visit: true, plain: false });
  });

  it("T1 Contract: GET …/header serves a PNG inline, nosniff, no-store", async () => {
    const { bytes } = upload("png");
    const t = await seedTemplate({ headerType: "IMAGE", headerMediaData: Buffer.from(bytes), headerMediaMime: "image/png", headerMediaName: "offer.png" });
    const res = await getHeader(t.id);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^image\/png/);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toMatch(/no-store/);
    expect(res.headers.get("content-disposition") ?? "inline").toMatch(/^inline/);
    expect(Buffer.from(await res.arrayBuffer()).equals(Buffer.from(bytes))).toBe(true);
  });

  it("T1 Contract: GET …/header serves a PDF as an attachment", async () => {
    const { bytes } = upload("pdf");
    const t = await seedTemplate({ headerType: "DOCUMENT", headerMediaData: Buffer.from(bytes), headerMediaMime: "application/pdf", headerMediaName: "brochure.pdf" });
    const res = await getHeader(t.id);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toMatch(/^attachment/);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("T1 Contract: GET …/header is 404 with no file and for another organisation's template, 403 without templates:manage", async () => {
    const none = await seedTemplate({ key: "no_file" });
    expect((await getHeader(none.id)).status).toBe(404);
    const other = await db.organization.create({ data: { name: "Other", slug: `o-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object } });
    const theirs = await db.messageTemplate.create({
      data: { organizationId: other.id, key: "theirs", name: "Theirs", body: BODY, headerType: "IMAGE", headerMediaData: Buffer.from(upload("png").bytes), headerMediaMime: "image/png" } as Prisma.MessageTemplateUncheckedCreateInput,
    });
    expect((await getHeader(theirs.id)).status).toBe(404);
    const mine = await seedTemplate({ key: "mine", headerType: "IMAGE", headerMediaData: Buffer.from(upload("png").bytes), headerMediaMime: "image/png" });
    session.role = "FIELD_SALES";
    expect((await getHeader(mine.id)).status).toBe(403);
  });
});

describe("T1 Contract: sending and pickers with custom variables", () => {
  const PHONE = "919811111111";
  const seedOffer = (key = "offer") => seedTemplate({ key, body: OFFER, paramExamples: SAMPLES, metaTemplateName: key, wasiTemplateId: `tpl_${key}`, wasiStatus: "approved" });

  it("T1 Contract: sendWhatsApp with a custom variable missing throws and doesn't call Wasi", async () => {
    await seedOffer();
    await expect(sendWhatsApp({ orgId, phone: PHONE, templateKey: "offer", vars: { name: "Ravi" } })).rejects.toThrow('Template "offer" needs a value for {{offer_price}}');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // T2 changed the second half: a missing Zeedra variable used to go out as "-"; it is now refused like a custom one.
  it("T1 Contract + T2 AC2: sendWhatsApp with the value → Wasi gets it in params; a missing Zeedra variable is refused, not sent as -", async () => {
    await seedOffer();
    stubFetch(200, { messages: [{ id: "wamid.1" }], id: "wamid.1" });
    await sendWhatsApp({ orgId, phone: PHONE, templateKey: "offer", vars: { name: "Ravi", offer_price: "₹1,20,000" } });
    expect(lastCall().body).toMatchObject({ type: "template", template: "offer", params: { name: "Ravi", offer_price: "₹1,20,000" } });
    fetchMock.mockClear();
    await expect(sendWhatsApp({ orgId, phone: PHONE, templateKey: "offer", vars: { offer_price: "₹99,000" } })).rejects.toMatchObject({ status: 400, message: expect.stringContaining("{{name}}") });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// Template key from the name: build-docs/features/template-auto-key.md AC1–AC4 (AC5 checked in the browser). This is T1 AC4.
describe("T1 AC4: key from the name (template-auto-key)", () => {
  const keys = async () => (await db.messageTemplate.findMany({ where: { organizationId: orgId }, select: { key: true }, orderBy: { createdAt: "asc" } })).map((t) => t.key);

  it("template-auto-key AC1: no key (missing or blank) → the key is made from the name and used as the WhatsApp name", async () => {
    expect((await create({ key: undefined, name: "Site Visit Reminder!" })).status).toBe(200);
    expect(lastCall().body.name).toBe("site_visit_reminder");
    expect((await create({ key: "  ", name: "Quote sent" })).status).toBe(200);
    expect(await keys()).toEqual(["site_visit_reminder", "quote_sent"]);
  });

  it("template-auto-key AC2: the same name again → _2, then _3", async () => {
    for (let i = 0; i < 3; i++) expect((await create({ key: undefined, name: "Welcome" })).status).toBe(200);
    expect(await keys()).toEqual(["welcome", "welcome_2", "welcome_3"]);
  });

  it("template-auto-key AC3: a non-Latin or symbol-only name → template; a long name → 40 characters or fewer", async () => {
    expect(templateKeyFromName("வணக்கம்")).toBe("template");
    expect(templateKeyFromName("!!! ?")).toBe("template");
    expect(templateKeyFromName("A")).toBe("template");
    expect(templateKeyFromName("x".repeat(35) + " y")).toBe("x".repeat(35));
    await create({ key: undefined, name: "வணக்கம்" });
    await create({ key: undefined, name: "வணக்கம் 2" });
    expect((await create({ key: undefined, name: "Very long ".repeat(8) })).status).toBe(200); // names are capped at 80
    const k = await keys();
    expect(k.slice(0, 2)).toEqual(["template", "template_2"]);
    expect(k[2].length).toBeLessThanOrEqual(40);
    expect(k[2]).toMatch(/^[a-z0-9_]{2,40}$/);
  });

  it("template-auto-key AC4: a typed key is used as given; the same typed key again → 409", async () => {
    expect((await create({ key: "my_key", name: "Anything" })).status).toBe(200);
    const dup = await create({ key: "my_key", name: "Other" });
    expect(dup.status).toBe(409);
    expect(await keys()).toEqual(["my_key"]);
  });
});

// T2 send templates with custom values: build-docs/features/template-send-values.md AC1–AC5.
describe("T2 template-send-values: the inbox send asks for the template's own values", () => {
  const lead = () => db.lead.create({ data: { organizationId: orgId, code: "LD-1", name: "Ravi Kumar", phone: "919811111111" } });
  const send = async (leadId: string, templateKey: string, params?: Record<string, string>) => {
    const res = await whatsappRoute(req("/api/whatsapp", "POST", { action: "send", leadId, templateKey, ...(params ? { params } : {}) }), { params: Promise.resolve({}) });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };
  const seed = (over: Record<string, unknown> = {}) =>
    seedTemplate({ key: "offer", body: OFFER, paramExamples: SAMPLES, metaTemplateName: "offer", wasiTemplateId: "tpl_offer", wasiStatus: "approved", ...over });
  const PHONE = "919811111111";
  let userBefore = "";
  // A successful send logs an activity by the session's user, so the session needs a real user.
  beforeEach(async () => {
    stubFetch(201, { id: "wasi_1", meta_message_id: "wamid.1" });
    userBefore = session.userId;
    session.userId = (await db.user.create({ data: { organizationId: orgId, name: "Owner", email: `o-${crypto.randomUUID()}@t.test`, passwordHash: "x", role: "OWNER" } })).id;
  });
  afterEach(() => {
    session.userId = userBefore;
  });

  it("T2 AC1: the typed {{offer_price}} and the lead's {{name}} both reach Wasi in params", async () => {
    const l = await lead();
    await seed();
    const r = await send(l.id, "offer", { offer_price: " ₹1,20,000 " });
    expect(r.status).toBe(200);
    expect(lastCall().body).toEqual({ to: "919811111111", type: "template", template: "offer", params: { name: "Ravi", offer_price: "₹1,20,000" } });
  });

  it.each([
    ["missing", undefined, /\{\{offer_price\}\}: Type a value/],
    ["blank", { offer_price: "   " }, /\{\{offer_price\}\}: Type a value/],
    ["on two lines", { offer_price: "₹1,20,000\nafter subsidy" }, /one line/],
    ["with 5 spaces in a row", { offer_price: "₹1,20,000     only" }, /4 spaces/],
    ["over 500 characters", { offer_price: "9".repeat(501) }, /500/],
  ])("T2 AC2: a custom value %s is refused, naming the problem; Wasi not called, nothing stored", async (_label, params, message) => {
    const l = await lead();
    await seed();
    const r = await send(l.id, "offer", params);
    expect(r.status).toBe(400);
    expect(String(r.json.error)).toMatch(message);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await db.whatsAppMessage.count({ where: { organizationId: orgId } })).toBe(0);
  });

  it("T2 AC2: a lead missing a Zeedra value ({{city}}) is refused with the variable named; Wasi not called", async () => {
    const l = await lead();
    await seedTemplate({ key: "city_hello", body: "Hello {{name}}, we install in {{city}} every week." });
    const r = await send(l.id, "city_hello");
    expect(r.status).toBe(400);
    expect(String(r.json.error)).toContain("{{city}}");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("T2 AC3: extra param keys are dropped and a typed {{name}} doesn't replace the lead's name", async () => {
    const l = await lead();
    await seed();
    const r = await send(l.id, "offer", { offer_price: "₹99,000", name: "Someone else", extra: "x" });
    expect(r.status).toBe(200);
    expect(lastCall().body.params).toEqual({ name: "Ravi", offer_price: "₹99,000" });
  });

  it("T2 AC4: the thread stores the header, body with values, footer and button labels", async () => {
    const l = await lead();
    await seed({
      headerType: "TEXT",
      headerText: "Solar offer",
      footer: "Reply STOP to opt out",
      buttons: [{ type: "QUICK_REPLY", text: "Book visit" }, { type: "URL", text: "See plans", url: "https://example.com/plans" }],
    });
    expect((await send(l.id, "offer", { offer_price: "₹99,000" })).status).toBe(200);
    const m = await db.whatsAppMessage.findFirstOrThrow({ where: { organizationId: orgId } });
    expect(m.body).toBe("*Solar offer*\n\nHi Ravi, your solar system now costs ₹99,000 after subsidy. Reply to book.\n\nReply STOP to opt out\n\n[Book visit] [See plans]");
  });

  it("T2 AC5: a template without its own variables still sends with no params (one click)", async () => {
    const l = await lead();
    await seedTemplate({ key: "hello", body: "Hello {{name}}, thanks for choosing {{company}}!", metaTemplateName: "hello", wasiTemplateId: "tpl_hello", wasiStatus: "approved" });
    const r = await send(l.id, "hello");
    expect(r.status).toBe(200);
    expect(lastCall().body).toEqual({ to: "919811111111", type: "template", template: "hello", params: { name: "Ravi", company: "Test Solar" } });
  });

  it("T2: a lead value typed on two lines (an address) goes to Meta on one line", async () => {
    await seedTemplate({ key: "addr", body: "Hi {{name}}, see you at {{city}} soon.", metaTemplateName: "addr", wasiTemplateId: "tpl_addr", wasiStatus: "approved" });
    await sendWhatsApp({ orgId, phone: PHONE, templateKey: "addr", vars: { name: "Ravi", city: "Anna Nagar\n  Chennai" } });
    expect(lastCall().body.params).toEqual({ name: "Ravi", city: "Anna Nagar Chennai" });
  });
});

// T3 template-values-automated: build-docs/features/template-values-automated.md AC1–AC4.
describe("T3 template-values-automated: fixed values for a template's own variables", () => {
  let userId = "";
  const PHONE = "919811111111";
  const OWN = { offer_price: "₹1,20,000" };
  const seed = () => seedTemplate({ key: "offer", name: "Offer", body: OFFER, paramExamples: SAMPLES, metaTemplateName: "offer", wasiTemplateId: "tpl_offer", wasiStatus: "approved" });
  const lead = () => db.lead.create({ data: { organizationId: orgId, code: "LD-1", name: "Ravi Kumar", phone: PHONE } });
  const json = async (res: Response) => ({ status: res.status, body: (await res.json()) as Record<string, unknown> });
  beforeEach(async () => {
    // Like Wasi: every send gets its own ids (a broadcast sends several in one test).
    let n = 0;
    fetchMock = vi.fn(async () => (n++, new Response(JSON.stringify({ id: `wasi_${n}`, meta_message_id: `wamid.${n}` }), { status: 201, headers: { "content-type": "application/json" } })));
    vi.stubGlobal("fetch", fetchMock);
    await db.notification.deleteMany();
    await db.broadcast.deleteMany();
    await db.automationRule.deleteMany();
    await db.flow.deleteMany();
    userId = session.userId = (await db.user.create({ data: { organizationId: orgId, name: "Owner", email: `o-${crypto.randomUUID()}@t.test`, passwordHash: "x" } })).id;
  });
  afterEach(() => {
    session.userId = "u1";
  });

  const rule = (params?: Record<string, string>) => ({ name: "Offer rule", trigger: "LEAD_CREATED", actions: [{ type: "SEND_WHATSAPP", templateKey: "offer", ...(params ? { params } : {}) }] });
  const createRule = (params?: Record<string, string>) => automationCreateRoute(req("/api/automations", "POST", rule(params)), { params: Promise.resolve({}) }).then(json);

  it("T3 AC1: an automation saves only with every own value; when it runs, Wasi gets the value and the lead's {{name}}", async () => {
    await seed();
    const refused = await createRule();
    expect(refused.status).toBe(400);
    expect(String(refused.body.error)).toContain("{{offer_price}}");
    expect(await db.automationRule.count({ where: { organizationId: orgId } })).toBe(0);
    expect((await createRule({ offer_price: "  " })).status).toBe(400);

    const ok = await createRule(OWN);
    expect(ok.status).toBe(200);
    const id = String(ok.body.id);
    const edit = await automationPatchRoute(req(`/api/automations/${id}`, "PATCH", { actions: rule().actions }), { params: Promise.resolve({ id }) });
    expect(edit.status).toBe(400);

    const l = await lead();
    await fireTrigger("LEAD_CREATED", { orgId, leadId: l.id });
    expect(lastCall().body).toEqual({ to: PHONE, type: "template", template: "offer", params: { name: "Ravi", offer_price: "₹1,20,000" } });
  });

  it("T3 AC1: a stored value for a Zeedra variable never replaces the lead's own", async () => {
    await seed();
    expect((await createRule({ ...OWN, name: "Someone else" })).status).toBe(200);
    const l = await lead();
    await fireTrigger("LEAD_CREATED", { orgId, leadId: l.id });
    expect(lastCall().body.params).toEqual({ name: "Ravi", offer_price: "₹1,20,000" });
  });

  const graph = (params?: Record<string, string>): FlowGraph => ({
    nodes: [
      { id: "t", position: { x: 0, y: 0 }, data: { kind: "trigger", trigger: "LEAD_CREATED", keywords: [], conditions: [] } },
      { id: "m", position: { x: 0, y: 0 }, data: { kind: "message", templateKey: "offer", body: "", buttons: [], ...(params ? { params } : {}) } },
      { id: "x", position: { x: 0, y: 0 }, data: { kind: "end" } },
    ],
    edges: [
      { id: "e1", source: "t", sourceHandle: "next", target: "m" },
      { id: "e2", source: "m", sourceHandle: "next", target: "x" },
    ],
  });

  it("T3 AC2: a flow step: a draft saves without the value, activating needs it, and the run sends it", async () => {
    await seed();
    // No quiet hours: the default (21:00–09:00 IST) would hold the send when the suite runs at night.
    const flow = await db.flow.create({ data: { organizationId: orgId, name: "Nurture", graph: { nodes: [], edges: [] }, settings: { quietStart: 0, quietEnd: 0 } } });
    const patch = (body: Record<string, unknown>) => flowPatchRoute(req(`/api/flows/${flow.id}`, "PATCH", body), { params: Promise.resolve({ id: flow.id }) }).then(json);
    expect((await patch({ active: false, graph: graph() })).status).toBe(200);
    const refused = await patch({ active: true, graph: graph() });
    expect(refused.status).toBe(400);
    expect(String(refused.body.error)).toContain("{{offer_price}}");
    expect((await patch({ active: true, graph: graph(OWN) })).status).toBe(200);

    const l = await lead();
    await startFlow(await db.flow.findUniqueOrThrow({ where: { id: flow.id } }), l.id, { force: true });
    await runNurture();
    expect(lastCall().body).toEqual({ to: PHONE, type: "template", template: "offer", params: { name: "Ravi", offer_price: "₹1,20,000" } });
  });

  const createBroadcast = (params?: Record<string, string>) =>
    broadcastRoute(req("/api/broadcasts", "POST", { name: "Offer", templateKey: "offer", audience: {}, ...(params ? { params } : {}) }), { params: Promise.resolve({}) }).then(json);

  it("T3 AC2: a broadcast saves only with every own value; each lead gets the same value with their own name", async () => {
    await seed();
    await lead();
    await db.lead.create({ data: { organizationId: orgId, code: "LD-2", name: "Asha Devi", phone: "919822222222" } });
    const refused = await createBroadcast();
    expect(refused.status).toBe(400);
    expect(String(refused.body.error)).toContain("{{offer_price}}");
    expect(await db.broadcast.count()).toBe(0);

    expect((await createBroadcast(OWN)).status).toBe(200);
    await runNurture();
    const sends = fetchMock.mock.calls.map(([, init]) => JSON.parse((init as RequestInit).body as string)).filter((b) => b.type === "template");
    expect(sends.map((b) => b.params).sort((x, y) => x.name.localeCompare(y.name))).toEqual([
      { name: "Asha", offer_price: "₹1,20,000" },
      { name: "Ravi", offer_price: "₹1,20,000" },
    ]);
  });

  it("T3 AC3: the template gains a variable after the broadcast was set up → cancelled once, creator told, nothing sent", async () => {
    await seed();
    await lead();
    const b = await db.broadcast.create({ data: { organizationId: orgId, name: "Offer", templateKey: "offer", params: OWN, audience: {}, scheduledAt: new Date(Date.now() - 60_000), total: 1, createdById: userId } });
    await db.messageTemplate.updateMany({ where: { organizationId: orgId, key: "offer" }, data: { body: "Hi {{name}}, {{offer_price}} until {{offer_end}}. Reply to book." } });
    await runNurture();
    await runNurture();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await db.broadcast.findUniqueOrThrow({ where: { id: b.id } })).toMatchObject({ status: "CANCELLED" });
    const notes = await db.notification.findMany({ where: { userId } });
    expect(notes).toHaveLength(1);
    expect(notes[0].body).toContain("{{offer_end}}");
  });

  it("T3 AC3: an automation whose template gained a variable fails that step with the variable named, and Wasi isn't called", async () => {
    await seed();
    expect((await createRule(OWN)).status).toBe(200);
    await db.messageTemplate.updateMany({ where: { organizationId: orgId, key: "offer" }, data: { body: "Hi {{name}}, {{offer_price}} until {{offer_end}}. Reply to book." } });
    const l = await lead();
    await fireTrigger("LEAD_CREATED", { orgId, leadId: l.id });
    expect(fetchMock).not.toHaveBeenCalled();
    const run = await db.automationRun.findFirstOrThrow({ where: { status: "ERROR" } });
    expect(run.detail).toContain("{{offer_end}}");
  });

  it("T3 AC3: a template edit that adds a variable notifies each manager once, naming the active rule and flow it leaves without a value", async () => {
    await seed();
    await db.user.update({ where: { id: userId }, data: { role: "OWNER" } });
    expect((await createRule(OWN)).status).toBe(200);
    await db.flow.create({ data: { organizationId: orgId, name: "Nurture", active: true, graph: graph(OWN) as never, settings: {} } });
    await db.flow.create({ data: { organizationId: orgId, name: "Draft", active: false, graph: graph(OWN) as never, settings: {} } });
    const t = await db.messageTemplate.findFirstOrThrow({ where: { organizationId: orgId, key: "offer" } });
    const patch = (body: Record<string, unknown>) => patchRoute(req(`/api/templates/${t.id}`, "PATCH", body), { params: Promise.resolve({ id: t.id }) });

    expect((await patch({ body: `${OFFER} Valid till {{offer_end}}.`, paramExamples: { ...SAMPLES, offer_end: "31 March" } })).status).toBe(200);
    const notes = await db.notification.findMany({ where: { userId } });
    expect(notes).toHaveLength(1);
    expect(notes[0].title).toBe('Template "Offer" needs values');
    expect(notes[0].body).toContain('automation "Offer rule"');
    expect(notes[0].body).toContain('flow "Nurture"');
    expect(notes[0].body).not.toContain("Draft");

    expect((await patch({ name: "Offer 2" })).status).toBe(200); // body unchanged: no second notice
    expect((await patch({ body: OFFER, paramExamples: SAMPLES })).status).toBe(200); // every value present again: none either
    expect(await db.notification.count({ where: { userId } })).toBe(1);
  });

  it("T3 AC3: the flow editor warns on a step whose template needs a value it doesn't have", () => {
    const templates = [{ key: "offer", wasiStatus: "approved", body: OFFER }];
    expect(flowWarnings(graph(), templates).map((w) => w.text).join(" ")).toContain("{{offer_price}}");
    expect(flowWarnings(graph(OWN), templates).map((w) => w.text).join(" ")).not.toContain("{{offer_price}}");
  });

  it("T3 AC4: rules, steps and broadcasts without params, on templates without own variables, behave as before", async () => {
    await seedTemplate({ key: "hello", name: "Hello", body: "Hello {{name}}, thanks for choosing {{company}}!", metaTemplateName: "hello", wasiTemplateId: "tpl_hello", wasiStatus: "approved" });
    const created = await automationCreateRoute(req("/api/automations", "POST", { name: "Hello rule", trigger: "LEAD_CREATED", actions: [{ type: "SEND_WHATSAPP", templateKey: "hello" }] }), { params: Promise.resolve({}) });
    expect(created.status).toBe(200);
    const l = await lead();
    await fireTrigger("LEAD_CREATED", { orgId, leadId: l.id });
    expect(lastCall().body).toEqual({ to: PHONE, type: "template", template: "hello", params: { name: "Ravi", company: "Test Solar" } });
    const res = await broadcastRoute(req("/api/broadcasts", "POST", { name: "Hello all", templateKey: "hello", audience: {} }), { params: Promise.resolve({}) });
    expect(res.status).toBe(200);
  });
});

describe("fix template-open-risks: removed parts reach Wasi, sync shapes and notices, Zeedra value fallbacks", () => {
  const submitted = () =>
    seedTemplate({ headerType: "TEXT", headerText: "Diwali offer", body: OFFER, paramExamples: SAMPLES, footer: "Reply STOP to opt out", buttons: [URL_BTN, QR_BTN], metaTemplateName: "site_visit", wasiTemplateId: "tpl_1", wasiStatus: "approved", active: true });

  it("an edit removing the header, footer and buttons PUTs without them (Wasi: PUT replaces the whole template; null is a 400)", async () => {
    const t = await submitted();
    const r = await patch(t.id, { headerType: "NONE", footer: null, buttons: [] });
    expect(r.status).toBe(200);
    expect(lastCall()).toMatchObject({ method: "PUT", url: "https://wasi.test/api/v1/templates/tpl_1" });
    expect(lastCall().body).toEqual({ body: OFFER, bodyParamExamples: { name: "Ravi", offer_price: "₹1,20,000" } });
    expect(JSON.stringify(lastCall().body)).not.toContain("null");
    expect(await stored()).toMatchObject({ headerType: "NONE", footer: null, buttons: null });
  });

  it("an edit that keeps the header, footer and buttons sends all of them again", async () => {
    const t = await submitted();
    expect((await patch(t.id, { footer: "Reply STOP to stop" })).status).toBe(200);
    expect(lastCall().body).toMatchObject({ header: { type: "TEXT", text: "Diwali offer" }, footer: "Reply STOP to stop", buttons: [{ type: "URL", text: "See offer", url: URL_BTN.url }, QR_BTN] });
  });

  it("sync reads Wasi's stored row: header_type, header_content and footer_text", async () => {
    stubFetch(200, [{ id: "tpl_31", name: "row_shape", category: "Marketing", language: "en_US", status: "approved", body: "Hi {{name}}, our Diwali offer is live.", header_type: "TEXT", header_content: "Diwali offer", footer_text: "Reply STOP to opt out", buttons: null }]);
    expect((await sync()).json).toMatchObject({ imported: 1 });
    expect(await stored({ key: "row_shape" })).toMatchObject({ headerType: "TEXT", headerText: "Diwali offer", footer: "Reply STOP to opt out", buttons: null });
  });

  it("sync of a row whose header, footer and buttons were removed (all null) clears them locally", async () => {
    await submitted();
    stubFetch(200, [{ id: "tpl_1", name: "site_visit", category: "Utility", language: "en_US", status: "pending", body: OFFER, header_type: null, header_content: null, footer_text: null, buttons: null }]);
    expect((await sync()).json).toMatchObject({ linked: 1 });
    expect(await stored()).toMatchObject({ headerType: "NONE", headerText: null, footer: null, buttons: null });
  });

  it("sync reads lower-case button types like upper-case ones", async () => {
    stubFetch(200, [{ id: "tpl_30", name: "lc_buttons", category: "Marketing", language: "en_US", status: "approved", body: "Hi {{name}}, want a call?", buttons: [{ type: "quick_reply", text: "Yes" }, { type: "url", text: "Site", url: "https://solar.example.com" }] }]);
    expect((await sync()).json).toMatchObject({ imported: 1 });
    expect(await stored({ key: "lc_buttons" })).toMatchObject({ buttons: [{ type: "QUICK_REPLY", text: "Yes" }, { type: "URL", text: "Site", url: "https://solar.example.com" }] });
  });

  it("a body changed in WhatsApp that adds a variable: sync notifies managers once, naming the active rule", async () => {
    await seedTemplate({ key: "offer", name: "Offer", body: OFFER, paramExamples: SAMPLES, metaTemplateName: "offer", wasiTemplateId: "tpl_offer", wasiStatus: "approved" });
    const owner = await db.user.create({ data: { organizationId: orgId, name: "Owner", email: `o-${crypto.randomUUID()}@t.test`, passwordHash: "x", role: "OWNER" } });
    await db.automationRule.create({ data: { organizationId: orgId, name: "Offer rule", trigger: "LEAD_CREATED", conditions: [], actions: [{ type: "SEND_WHATSAPP", templateKey: "offer", params: { offer_price: "₹1,20,000" } }] } });
    const wa = { id: "tpl_offer", name: "offer", category: "Marketing", language: "en_US", status: "approved", body: `${OFFER} Valid till {{offer_end}}.` };
    stubFetch(200, [wa]);
    await sync();
    await sync(); // body unchanged the second time: no second notice
    const notes = await db.notification.findMany({ where: { userId: owner.id } });
    expect(notes).toHaveLength(1);
    expect(notes[0].body).toContain('automation "Offer rule"');
  });

  it("{{bill}} comes from the units when only units are known; {{salespersonPhone}} falls back to the WhatsApp number", async () => {
    await db.organization.update({ where: { id: orgId }, data: { phone: null, wasiPhoneNumber: "+91 98400 55500" } });
    const l = await db.lead.create({ data: { organizationId: orgId, code: "LD-9", name: "Ravi Kumar", phone: "919811111111", monthlyUnits: 300 } });
    const v = await leadTemplateVars(l as never);
    expect(v.bill).toMatch(/^₹[\d,]+$/);
    expect(v.salespersonPhone).toBe("+91 98400 55500");
    const none = await db.lead.create({ data: { organizationId: orgId, code: "LD-10", name: "Asha", phone: "919811111112" } });
    expect((await leadTemplateVars(none as never)).bill).toBe(""); // no bill or units: no estimate, a {{bill}} template is refused
  });
});
