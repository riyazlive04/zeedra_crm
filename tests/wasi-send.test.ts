import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { sendWhatsApp } from "@/lib/whatsapp";
import { DEFAULT_SETTINGS } from "@/lib/settings";
// WASI's real validator: the CRM's payloads must pass it (contract test across the two apps).
import { sendSchema } from "../services/wasi/src/lib/send-schema";

const fetchMock = vi.fn<typeof fetch>();
const wasiOk = (providerId = "wamid.W1") => new Response(JSON.stringify({ providerId }), { status: 200 });
const wasiErr = (status: number, body: object) => new Response(JSON.stringify(body), { status });

let orgId = "";
const PHONE = "919811111111";

async function makeOrg(data: Record<string, unknown>) {
  const org = await db.organization.create({
    data: { name: "Test Solar", slug: `t-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object, ...data },
  });
  return org.id;
}

const sentBody = (i = 0) => JSON.parse(fetchMock.mock.calls[i][1]!.body as string);
const sentHeaders = (i = 0) => fetchMock.mock.calls[i][1]!.headers as Record<string, string>;

beforeEach(async () => {
  Object.assign(process.env, { WASI_URL: "https://wasi.test", WASI_API_KEY: "wasi_key", WASI_SIGNING_SECRET: "crm-secret" });
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  await db.whatsAppMessage.deleteMany();
  await db.messageTemplate.deleteMany();
  await db.organization.deleteMany();
  orgId = await makeOrg({ waProvider: "WASI", waStatus: "CONNECTED", waPhoneNumberId: "111222333" });
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ["WASI_URL", "WASI_API_KEY", "WASI_SIGNING_SECRET"]) delete process.env[k];
});

describe("F4 AC1: a WASI organisation sends through WASI", () => {
  it("text: signed POST to the tenant's messages endpoint with the CRM message id as Idempotency-Key", async () => {
    fetchMock.mockImplementation(async () => wasiOk());
    const r = await sendWhatsApp({ orgId, phone: PHONE, body: "Hello from Zeedra" });

    expect(r.status).toBe("SENT");
    const [url] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(`https://wasi.test/v1/tenants/${orgId}/messages`);
    const h = sentHeaders();
    expect(h.authorization).toBe("Bearer wasi_key");
    expect(h["idempotency-key"]).toBe(r.id);
    const raw = fetchMock.mock.calls[0][1]!.body as string;
    expect(h["x-wasi-signature"]).toBe(crypto.createHmac("sha256", "crm-secret").update(`${h["x-wasi-timestamp"]}.${raw}`).digest("hex"));
    expect(sentBody()).toEqual({ to: PHONE, type: "text", text: { preview_url: true, body: "Hello from Zeedra" } });

    const msg = await db.whatsAppMessage.findUniqueOrThrow({ where: { id: r.id } });
    expect(msg).toMatchObject({ status: "SENT", providerId: "wamid.W1", direction: "OUT" });
  });

  it("an approved Meta template goes out as a template message with ordered parameters", async () => {
    await db.messageTemplate.create({
      data: { organizationId: orgId, key: "visit", name: "Visit", body: "Hi {{name}}, visit on {{date}}", metaTemplateName: "visit_reminder", language: "en" },
    });
    fetchMock.mockImplementation(async () => wasiOk());
    await sendWhatsApp({ orgId, phone: PHONE, templateKey: "visit", vars: { name: "Ravi", date: "Monday" } });
    expect(sentBody()).toEqual({
      to: PHONE,
      type: "template",
      template: { name: "visit_reminder", language: { code: "en" }, components: [{ type: "body", parameters: [{ type: "text", text: "Ravi" }, { type: "text", text: "Monday" }] }] },
    });
  });

  it("quick-reply buttons go out as an interactive message", async () => {
    fetchMock.mockImplementation(async () => wasiOk());
    await sendWhatsApp({ orgId, phone: PHONE, body: "Book a visit?", buttons: ["Yes", "Later"] });
    expect(sentBody()).toMatchObject({ to: PHONE, type: "interactive", interactive: { type: "button", body: { text: "Book a visit?" } } });
  });

  it("contract: every payload shape the CRM sends passes WASI's validator", async () => {
    await db.messageTemplate.create({ data: { organizationId: orgId, key: "t", name: "T", body: "Hi {{name}}", metaTemplateName: "hi", language: "en" } });
    let n = 0;
    fetchMock.mockImplementation(async () => wasiOk(`wamid.C${++n}`)); // Meta never reuses an id
    await sendWhatsApp({ orgId, phone: PHONE, body: "text" });
    await sendWhatsApp({ orgId, phone: PHONE, templateKey: "t", vars: { name: "Ravi" } });
    await sendWhatsApp({ orgId, phone: PHONE, body: "pick", buttons: ["A", "B", "C"] });
    for (let i = 0; i < 3; i++) expect(sendSchema.safeParse(sentBody(i)).error?.issues ?? []).toEqual([]);
  });
});

describe("F4 AC2: failures are recorded, never lost", () => {
  it("Meta 131047 through WASI shows the 24-hour-window explanation", async () => {
    fetchMock.mockImplementation(async () => wasiErr(422, { error: "Re-engagement message", code: 131047 }));
    const r = await sendWhatsApp({ orgId, phone: PHONE, body: "Hi" });
    expect(r.status).toBe("FAILED");
    expect(r.error).toMatch(/24-hour window/);
  });

  it("WASI says not connected: FAILED with its reason and a wa.me fallback link", async () => {
    fetchMock.mockImplementation(async () => wasiErr(409, { error: "WhatsApp is not connected (TOKEN_INVALID)", code: "NOT_CONNECTED" }));
    const r = await sendWhatsApp({ orgId, phone: PHONE, body: "Hi" });
    expect(r).toMatchObject({ status: "FAILED", error: "WhatsApp is not connected (TOKEN_INVALID)" });
    expect(r.waLink).toBe(`https://wa.me/${PHONE}?text=Hi`);
    expect((await db.whatsAppMessage.findUniqueOrThrow({ where: { id: r.id } })).status).toBe("FAILED");
  });

  it("WASI unreachable or not configured: FAILED with a clear error", async () => {
    fetchMock.mockRejectedValue(new Error("ECONNREFUSED"));
    expect((await sendWhatsApp({ orgId, phone: PHONE, body: "Hi" })).error).toBe("WhatsApp service unavailable: ECONNREFUSED");

    delete process.env.WASI_URL;
    const r = await sendWhatsApp({ orgId, phone: PHONE, body: "Hi" });
    expect(r.status).toBe("FAILED");
    expect(r.error).toMatch(/not configured/);
  });
});

describe("Regression: legacy and unconnected organisations behave as before", () => {
  it("legacy token: straight to Meta with messaging_product, WASI not called", async () => {
    const legacy = await makeOrg({ waPhoneNumberId: "555", waAccessToken: "legacy-token" });
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ messages: [{ id: "wamid.L1" }] }), { status: 200 }));
    const r = await sendWhatsApp({ orgId: legacy, phone: PHONE, body: "Hi" });
    expect(r.status).toBe("SENT");
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/graph\.facebook\.com\/v[\d.]+\/555\/messages$/);
    expect(sentBody()).toMatchObject({ messaging_product: "whatsapp", to: PHONE, type: "text" });
    expect(sentHeaders().Authorization).toBe("Bearer legacy-token");
  });

  it("not connected at all: SIMULATED, nothing sent", async () => {
    const none = await makeOrg({});
    const r = await sendWhatsApp({ orgId: none, phone: PHONE, body: "Hi" });
    expect(r.status).toBe("SIMULATED");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
