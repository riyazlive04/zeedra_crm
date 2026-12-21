import crypto from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const session = { orgId: "", userId: "u1", role: "OWNER" };
vi.mock("@/lib/auth", () => ({ requireApiSession: async () => session }));

import { PATCH as patchSettings } from "@/app/api/settings/route";
import { db } from "@/lib/db";
import { processWaChange } from "@/lib/whatsapp-inbound";
import { isWhatsAppConnected } from "@/lib/wa-connection";
import { DEFAULT_SETTINGS } from "@/lib/settings";

let orgId = "";
const newOrg = async (data: Record<string, unknown> = {}) =>
  (await db.organization.create({ data: { name: "Test Solar", slug: `t-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object, ...data } })).id;

beforeEach(async () => {
  await db.processedWasiEvent.deleteMany();
  await db.whatsAppMessage.deleteMany();
  await db.activity.deleteMany();
  await db.lead.deleteMany();
  await db.organization.deleteMany();
  orgId = session.orgId = await newOrg();
});

const inbound = (id: string, from = "919811111111", body = "Hi, I need solar") => ({
  contacts: [{ wa_id: from, profile: { name: "Ravi" } }],
  messages: [{ id, from, type: "text", text: { body } }],
});

describe("Shared inbound pipeline (processWaChange): used by every WhatsApp transport", () => {
  it("an inbound message creates the lead and stores the message", async () => {
    await processWaChange(orgId, inbound("wamid.A"));
    const lead = await db.lead.findFirstOrThrow({ where: { organizationId: orgId } });
    expect(lead).toMatchObject({ name: "Ravi", phone: "919811111111", source: "WHATSAPP" });
    expect(await db.whatsAppMessage.findFirstOrThrow({ where: { providerId: "wamid.A" } })).toMatchObject({
      direction: "IN",
      status: "RECEIVED",
      body: "Hi, I need solar",
      leadId: lead.id,
      organizationId: orgId,
    });
  });

  it("a second message reuses the lead; a repeated message id is stored once", async () => {
    await processWaChange(orgId, inbound("wamid.A"));
    await processWaChange(orgId, inbound("wamid.B", "919811111111", "Price?"));
    await processWaChange(orgId, inbound("wamid.A"));
    expect(await db.lead.count({ where: { organizationId: orgId } })).toBe(1);
    expect(await db.whatsAppMessage.count({ where: { organizationId: orgId } })).toBe(2);
  });

  it("receipts upgrade but never downgrade, and never touch another organisation's message", async () => {
    const other = await newOrg({ name: "Other" });
    await db.whatsAppMessage.create({ data: { organizationId: orgId, phone: "919811111111", direction: "OUT", body: "x", status: "SENT", providerId: "wamid.OUT" } });
    await db.whatsAppMessage.create({ data: { organizationId: other, phone: "919800000000", direction: "OUT", body: "y", status: "SENT", providerId: "wamid.OTHER" } });

    await processWaChange(orgId, { statuses: [{ id: "wamid.OUT", status: "read" }] });
    await processWaChange(orgId, { statuses: [{ id: "wamid.OUT", status: "delivered" }] });
    await processWaChange(orgId, { statuses: [{ id: "wamid.OTHER", status: "read" }] });
    expect((await db.whatsAppMessage.findUniqueOrThrow({ where: { providerId: "wamid.OUT" } })).status).toBe("READ");
    expect((await db.whatsAppMessage.findUniqueOrThrow({ where: { providerId: "wamid.OTHER" } })).status).toBe("SENT");
  });
});

describe("Connection helper", () => {
  const org = (o: Partial<Parameters<typeof isWhatsAppConnected>[0]>) => ({ waProvider: "NONE", waStatus: null, waPhoneNumberId: null, waAccessToken: null, ...o });
  it("legacy needs a number and a token; a provider-managed org needs CONNECTED", () => {
    expect(isWhatsAppConnected(org({}))).toBe(false);
    expect(isWhatsAppConnected(org({ waPhoneNumberId: "1", waAccessToken: "t" }))).toBe(true);
    expect(isWhatsAppConnected(org({ waProvider: "WASI", waStatus: "CONNECTED" }))).toBe(true);
    expect(isWhatsAppConnected(org({ waProvider: "WASI", waStatus: "TOKEN_INVALID", waPhoneNumberId: "1", waAccessToken: "t" }))).toBe(false);
  });
});

describe("Settings: manual WhatsApp form is refused while provider-managed", () => {
  const patch = (body: unknown) => patchSettings(new Request("https://crm.test/api/settings", { method: "PATCH", body: JSON.stringify(body) }) as never, { params: Promise.resolve({}) });

  it("409 for a provider-managed organisation, saved for a legacy one", async () => {
    const form = { whatsapp: { phoneNumberId: "999", businessId: null, accessToken: "manual-token" } };
    await db.organization.update({ where: { id: orgId }, data: { waProvider: "WASI", waStatus: "CONNECTED", waPhoneNumberId: "111222333" } });
    expect((await patch(form)).status).toBe(409);
    expect((await db.organization.findUniqueOrThrow({ where: { id: orgId } })).waPhoneNumberId).toBe("111222333");

    await db.organization.update({ where: { id: orgId }, data: { waProvider: "NONE" } });
    expect((await patch(form)).status).toBe(200);
    expect((await db.organization.findUniqueOrThrow({ where: { id: orgId } })).waAccessToken).toBe("manual-token");
  });
});
