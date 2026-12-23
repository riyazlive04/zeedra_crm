import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { seal } from "@/lib/secret-box";
import { sendWhatsApp, MARKETING_OFF } from "@/lib/whatsapp";
import { setMarketingConsent } from "@/lib/marketing-consent";
import { handleInboundForFlows } from "@/lib/nurture/engine";
import { marketingConsentSchema } from "@/lib/validators";
import { DEFAULT_SETTINGS } from "@/lib/settings";

// M1 marketing consent: build-docs/features/marketing-consent.md AC1–AC4, AC7.
const PHONE = "919811111111";

let fetchMock: ReturnType<typeof vi.fn>;
const stubFetch = (...responses: { status: number; body?: unknown }[]) => {
  let i = 0;
  fetchMock = vi.fn(async () => {
    const r = responses[Math.min(i++, responses.length - 1)];
    // A fresh WhatsApp id per send: providerId is unique in the database.
    const b = r.status === 201 ? { ...(r.body as object), id: `msg_${i}`, meta_message_id: `wamid.${i}` } : r.body;
    return new Response(b === undefined ? null : JSON.stringify(b), { status: r.status, headers: { "content-type": "application/json" } });
  });
  vi.stubGlobal("fetch", fetchMock);
};
const ok201 = { status: 201, body: { id: "msg_1", status: "sent", meta_message_id: "wamid.OK1" } };
const body = (n = 0) => JSON.parse((fetchMock.mock.calls[n][1] as RequestInit).body as string);

let orgId: string;
let leadId: string;
const addTemplate = (key: string, category: "MARKETING" | "UTILITY") =>
  db.messageTemplate.create({ data: { organizationId: orgId, key, name: key, category, body: "Hi {{name}}, thanks for contacting us today.", metaTemplateName: key, wasiStatus: "approved" } });
const send = (templateKey?: string) =>
  sendWhatsApp({ orgId, phone: PHONE, leadId, automated: true, ...(templateKey ? { templateKey, vars: { name: "Ravi" } } : { body: "Hello" }) });
const lead = () => db.lead.findUniqueOrThrow({ where: { id: leadId } });

beforeEach(async () => {
  vi.stubEnv("WASI_URL", "https://wasi.test");
  vi.stubEnv("DATA_ENCRYPTION_KEY", crypto.randomBytes(32).toString("base64"));
  for (const m of ["log", "info", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {});
  stubFetch(ok201);
  await db.activity.deleteMany();
  await db.whatsAppMessage.deleteMany();
  await db.messageTemplate.deleteMany();
  await db.lead.deleteMany();
  await db.organization.deleteMany();
  orgId = (await db.organization.create({
    data: { name: "Test Co", slug: `t-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object, wasiStatus: "connected", wasiApiKeyEnc: seal("wasi_live_KEY") },
  })).id;
  leadId = (await db.lead.create({ data: { organizationId: orgId, code: "LD-1", name: "Ravi", phone: PHONE } })).id;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("M1 AC1: switching on records consent and sends it to Wasi with the template", () => {
  it("M1 AC1: on with a method stores it, writes the timeline, and the template payload carries optIn {method, note}", async () => {
    expect(await setMarketingConsent(orgId, leadId, "OPTED_IN", { method: "website_form", note: "Facebook form tick box" })).toBe(true);
    expect(await lead()).toMatchObject({ marketingConsent: "OPTED_IN", marketingConsentMethod: "website_form", marketingConsentNote: "Facebook form tick box" });
    expect((await lead()).marketingConsentAt).toBeInstanceOf(Date);
    expect(await db.activity.findFirst({ where: { leadId, title: { contains: "Marketing messages switched on" } } })).not.toBeNull();

    await addTemplate("sd_welcome", "MARKETING");
    const r = await send("sd_welcome");
    expect(r.status).toBe("SENT");
    expect(body()).toEqual({ to: PHONE, type: "template", template: "sd_welcome", params: { name: "Ravi" }, optIn: { method: "website_form", note: "Facebook form tick box" } });
  });

  it("M1 AC1: switching on again with the same method is a no-op (no second timeline entry)", async () => {
    await setMarketingConsent(orgId, leadId, "OPTED_IN", { method: "other" });
    expect(await setMarketingConsent(orgId, leadId, "OPTED_IN", { method: "other" })).toBe(false);
    expect(await db.activity.count({ where: { leadId } })).toBe(1);
  });

  it("M1 AC1: a lead of another organisation is never changed", async () => {
    const other = (await db.organization.create({ data: { name: "Other", slug: `o-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object } })).id;
    expect(await setMarketingConsent(other, leadId, "OPTED_IN", { method: "other" })).toBe(false);
    expect((await lead()).marketingConsent).toBeNull();
  });
});

describe("M1 AC2: switching off blocks Marketing templates only, and Wasi is never told", () => {
  it("M1 AC2: off → a Marketing template is refused before Wasi is called", async () => {
    await setMarketingConsent(orgId, leadId, "OPTED_OUT", { note: "Asked us not to" });
    await addTemplate("offer", "MARKETING");
    await expect(send("offer")).rejects.toMatchObject({ status: 400, message: MARKETING_OFF });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("M1 AC2: off → a Utility template and a normal text still send, without optIn", async () => {
    await setMarketingConsent(orgId, leadId, "OPTED_OUT");
    await addTemplate("visit_reminder", "UTILITY");
    expect((await send("visit_reminder")).status).toBe("SENT");
    expect(body(0).optIn).toBeUndefined();
    expect((await send()).status).toBe("SENT");
    // Zeedra-only: no consent call to Wasi, only the two sends.
    expect(fetchMock.mock.calls.map((c) => String(c[0]))).toEqual(["https://wasi.test/api/v1/messages", "https://wasi.test/api/v1/messages"]);
  });

  it("M1 AC2: off then on again works (the team can undo its own switch)", async () => {
    await setMarketingConsent(orgId, leadId, "OPTED_OUT");
    await setMarketingConsent(orgId, leadId, "OPTED_IN", { method: "in_store" });
    await addTemplate("offer", "MARKETING");
    expect((await send("offer")).status).toBe("SENT");
    expect(body().optIn).toEqual({ method: "in_store" });
  });
});

describe("M1 AC3: unknown consent leaves the send unchanged (regression)", () => {
  it("M1 AC3: no consent recorded → template payload has no optIn field", async () => {
    await addTemplate("offer", "MARKETING");
    await send("offer");
    expect(body()).toEqual({ to: PHONE, type: "template", template: "offer", params: { name: "Ravi" } });
  });
});

describe("M1 AC4: Wasi consent errors get clear text", () => {
  it("M1 AC4: 409 consent_required → FAILED with the switch-on hint", async () => {
    stubFetch({ status: 409, body: { error: { code: "consent_required", message: "This contact has not opted in" } } });
    await addTemplate("offer", "MARKETING");
    const r = await send("offer");
    expect(r.status).toBe("FAILED");
    expect(r.error).toMatch(/Switch on Marketing messages/);
    expect((await lead()).marketingConsent).toBeNull();
  });

  it("M1 AC4: 409 contact_opted_out → FAILED and the lead is switched off in Zeedra", async () => {
    stubFetch({ status: 409, body: { error: { code: "contact_opted_out", message: "opted out" } } });
    await setMarketingConsent(orgId, leadId, "OPTED_IN", { method: "other" });
    await addTemplate("offer", "MARKETING");
    const r = await send("offer");
    expect(r.status).toBe("FAILED");
    expect(r.error).toMatch(/replying START/);
    expect(await lead()).toMatchObject({ marketingConsent: "OPTED_OUT", marketingConsentNote: "Opted out at WhatsApp" });
  });
});

describe("M1 AC7: STOP and START change marketing consent", () => {
  it("M1 AC7: STOP → OPTED_OUT; START → OPTED_IN with method other", async () => {
    await handleInboundForFlows(orgId, leadId, "STOP");
    expect(await lead()).toMatchObject({ whatsappOptIn: false, marketingConsent: "OPTED_OUT" });
    await handleInboundForFlows(orgId, leadId, "START");
    expect(await lead()).toMatchObject({ whatsappOptIn: true, marketingConsent: "OPTED_IN", marketingConsentMethod: "other" });
  });
});

describe("M1: input validation for the lead-page switch", () => {
  it("M1: a method outside Wasi's four is refused; on needs a method; a note over 200 characters is refused", () => {
    expect(marketingConsentSchema.safeParse({ value: "OPTED_IN", method: "facebook" }).success).toBe(false);
    expect(marketingConsentSchema.safeParse({ value: "OPTED_IN" }).success).toBe(false);
    expect(marketingConsentSchema.safeParse({ value: "OPTED_IN", method: "website_form", note: "x".repeat(201) }).success).toBe(false);
    expect(marketingConsentSchema.safeParse({ value: "OPTED_OUT" }).success).toBe(true);
    expect(marketingConsentSchema.safeParse({ value: "MAYBE" }).success).toBe(false);
  });
});
