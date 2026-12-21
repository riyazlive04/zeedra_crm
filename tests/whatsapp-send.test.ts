import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { sendWhatsApp } from "@/lib/whatsapp";
import { DEFAULT_SETTINGS } from "@/lib/settings";

const fetchMock = vi.fn<typeof fetch>();
const PHONE = "919811111111";
const makeOrg = async (data: Record<string, unknown>) =>
  (await db.organization.create({ data: { name: "Test Solar", slug: `t-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object, ...data } })).id;

beforeEach(async () => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  await db.whatsAppMessage.deleteMany();
  await db.organization.deleteMany();
});
afterEach(() => vi.unstubAllGlobals());

// Current behaviour until W4 replaces the legacy path with Wasi.
describe("Regression: sendWhatsApp today", () => {
  it("legacy token: straight to Meta with messaging_product, saved as SENT", async () => {
    const orgId = await makeOrg({ waPhoneNumberId: "555", waAccessToken: "legacy-token" });
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ messages: [{ id: "wamid.L1" }] }), { status: 200 }));
    const r = await sendWhatsApp({ orgId, phone: PHONE, body: "Hi" });
    expect(r.status).toBe("SENT");
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/graph\.facebook\.com\/v[\d.]+\/555\/messages$/);
    expect(JSON.parse(fetchMock.mock.calls[0][1]!.body as string)).toMatchObject({ messaging_product: "whatsapp", to: PHONE, type: "text" });
  });

  it("Meta 131047 shows the 24-hour-window explanation", async () => {
    const orgId = await makeOrg({ waPhoneNumberId: "555", waAccessToken: "legacy-token" });
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ error: { code: 131047, message: "Re-engagement" } }), { status: 400 }));
    const r = await sendWhatsApp({ orgId, phone: PHONE, body: "Hi" });
    expect(r.status).toBe("FAILED");
    expect(r.error).toMatch(/24-hour window/);
  });

  it("not connected: SIMULATED with a wa.me link, nothing sent", async () => {
    const orgId = await makeOrg({});
    const r = await sendWhatsApp({ orgId, phone: PHONE, body: "Hi" });
    expect(r).toMatchObject({ status: "SIMULATED", waLink: `https://wa.me/${PHONE}?text=Hi` });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
