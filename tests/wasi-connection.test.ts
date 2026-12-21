import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const session = { orgId: "", userId: "u1", role: "OWNER" };
vi.mock("@/lib/auth", () => ({ requireApiSession: async () => session }));

import { POST as events } from "@/app/api/webhooks/wasi/route";
import { PATCH as patchSettings } from "@/app/api/settings/route";
import { db } from "@/lib/db";
import { verifyWasiEvent } from "@/lib/wasi";
import { isWhatsAppConnected } from "@/lib/wa-connection";
import { DEFAULT_SETTINGS } from "@/lib/settings";

const SECRET = "crm-test-signing-secret";
let orgId = "";

function signed(body: unknown, opts: { secret?: string; ts?: string; eventId?: string } = {}) {
  const raw = JSON.stringify(body);
  const ts = opts.ts ?? String(Date.now());
  const sig = crypto.createHmac("sha256", opts.secret ?? SECRET).update(`${ts}.${raw}`).digest("hex");
  const id = (body as { id?: string }).id ?? "";
  return new Request("https://crm.test/api/webhooks/wasi", {
    method: "POST",
    body: raw,
    headers: { "x-wasi-timestamp": ts, "x-wasi-signature": sig, "x-wasi-event-id": opts.eventId ?? id },
  });
}

const connection = (status = "CONNECTED") => ({ phoneNumberId: "111222333", wabaId: "444555666", displayPhone: "+1 555-0100", verifiedName: "Test Number", status, quality: "GREEN" });
const ev = (id: string, type: string, data: Record<string, unknown> = {}) => ({ id, type, createdAt: new Date().toISOString(), data: { externalOrgId: orgId, ...data } });

beforeEach(async () => {
  process.env.WASI_SIGNING_SECRET = SECRET;
  await db.processedWasiEvent.deleteMany();
  await db.whatsAppMessage.deleteMany();
  await db.activity.deleteMany();
  await db.lead.deleteMany();
  await db.organization.deleteMany();
  const org = await db.organization.create({
    data: { name: "Test Solar", slug: `t-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object },
  });
  orgId = session.orgId = org.id;
});
afterEach(() => {
  delete process.env.WASI_SIGNING_SECRET;
});

describe("F3 AC3: event signature", () => {
  const raw = '{"id":"e"}';
  const headers = (ts: string, secret = SECRET) =>
    new Headers({ "x-wasi-timestamp": ts, "x-wasi-signature": crypto.createHmac("sha256", secret).update(`${ts}.${raw}`).digest("hex") });

  it("accepts a fresh, correctly signed event", () => expect(verifyWasiEvent(raw, headers(String(Date.now())))).toBe(true));
  it("rejects a wrong secret, a stale or future timestamp, and an unset secret", () => {
    expect(verifyWasiEvent(raw, headers(String(Date.now()), "other"))).toBe(false);
    expect(verifyWasiEvent(raw, headers(String(Date.now() - 6 * 60_000)))).toBe(false);
    expect(verifyWasiEvent(raw, headers(String(Date.now() + 6 * 60_000)))).toBe(false);
    delete process.env.WASI_SIGNING_SECRET;
    expect(verifyWasiEvent(raw, headers(String(Date.now())))).toBe(false);
  });

  it("route: unsigned or wrongly signed events get 401 and change nothing", async () => {
    const body = ev("e1", "connection.created", { connection: connection() });
    expect((await events(signed(body, { secret: "attacker" }))).status).toBe(401);
    expect((await events(new Request("https://crm.test/api/webhooks/wasi", { method: "POST", body: JSON.stringify(body) }))).status).toBe(401);
    expect((await db.organization.findUniqueOrThrow({ where: { id: orgId } })).waProvider).toBe("NONE");
  });

  it("route: body id must match the X-Wasi-Event-Id header", async () => {
    expect((await events(signed(ev("e1", "connection.created", { connection: connection() }), { eventId: "other" }))).status).toBe(400);
  });
});

describe("F3 AC2: connection events update the organisation", () => {
  it("connection.created switches the org to WASI, fills the status fields and wipes a legacy token", async () => {
    await db.organization.update({ where: { id: orgId }, data: { waPhoneNumberId: "old", waAccessToken: "legacy-token" } });
    const res = await events(signed(ev("c1", "connection.created", { connection: connection() })));
    expect(res.status).toBe(200);
    const org = await db.organization.findUniqueOrThrow({ where: { id: orgId } });
    expect(org).toMatchObject({
      waProvider: "WASI",
      waStatus: "CONNECTED",
      waPhoneNumberId: "111222333",
      waBusinessId: "444555666",
      waDisplayPhone: "+1 555-0100",
      waVerifiedName: "Test Number",
      waQuality: "GREEN",
      waAccessToken: null,
    });
    expect(org.waConnectedAt).not.toBeNull();
    expect(isWhatsAppConnected(org)).toBe(true);
  });

  it("replaying the same event id has no further effect", async () => {
    await events(signed(ev("c1", "connection.created", { connection: connection() })));
    await db.organization.update({ where: { id: orgId }, data: { waStatus: "CHANGED" } });
    const again = await events(signed(ev("c1", "connection.created", { connection: connection() })));
    expect(await again.json()).toEqual({ ok: true, duplicate: true });
    expect((await db.organization.findUniqueOrThrow({ where: { id: orgId } })).waStatus).toBe("CHANGED");
  });

  it("connection.updated with TOKEN_INVALID makes the org not connected; connection.removed resets it", async () => {
    await events(signed(ev("c1", "connection.created", { connection: connection() })));
    await events(signed(ev("c2", "connection.updated", { connection: connection("TOKEN_INVALID") })));
    let org = await db.organization.findUniqueOrThrow({ where: { id: orgId } });
    expect(org.waStatus).toBe("TOKEN_INVALID");
    expect(isWhatsAppConnected(org)).toBe(false);

    await events(signed(ev("c3", "connection.removed", { connection: connection("DISCONNECTED") })));
    org = await db.organization.findUniqueOrThrow({ where: { id: orgId } });
    expect(org).toMatchObject({ waProvider: "NONE", waStatus: "DISCONNECTED", waPhoneNumberId: null });
    expect(isWhatsAppConnected(org)).toBe(false);
  });

  it("an event for an unknown organisation is acknowledged and ignored", async () => {
    const res = await events(signed({ ...ev("x1", "connection.created", { connection: connection() }), data: { externalOrgId: "nope", connection: connection() } }));
    expect(res.status).toBe(200);
    expect((await res.json()).ignored).toBe("unknown organisation");
  });

  it("a malformed connection payload is refused (400) and not marked processed, so WASI redelivers", async () => {
    const res = await events(signed(ev("bad1", "connection.created", { connection: { phoneNumberId: "" } })));
    expect(res.status).toBe(400);
    expect(await db.processedWasiEvent.count()).toBe(0);
  }, 10_000);
});

describe("F4 AC3: WASI message events run the same inbound pipeline", () => {
  const inbound = (id: string, from = "919811111111", body = "Hi, I need solar") => ({
    value: {
      metadata: { phone_number_id: "111222333" },
      contacts: [{ wa_id: from, profile: { name: "Ravi" } }],
      messages: [{ id, from, type: "text", text: { body } }],
    },
  });

  it("message.received creates the lead and stores the inbound message", async () => {
    const res = await events(signed(ev("msg:wamid.A", "message.received", inbound("wamid.A"))));
    expect(res.status).toBe(200);
    const lead = await db.lead.findFirstOrThrow({ where: { organizationId: orgId } });
    expect(lead).toMatchObject({ name: "Ravi", phone: "919811111111", source: "WHATSAPP" });
    const msg = await db.whatsAppMessage.findFirstOrThrow({ where: { providerId: "wamid.A" } });
    expect(msg).toMatchObject({ direction: "IN", status: "RECEIVED", body: "Hi, I need solar", leadId: lead.id, organizationId: orgId });
  });

  it("a second message from the same number reuses the lead; a repeated wamid is stored once", async () => {
    await events(signed(ev("msg:wamid.A", "message.received", inbound("wamid.A"))));
    await events(signed(ev("msg:wamid.B", "message.received", inbound("wamid.B", "919811111111", "Price?"))));
    await events(signed(ev("msg:wamid.A-again", "message.received", inbound("wamid.A"))));
    expect(await db.lead.count({ where: { organizationId: orgId } })).toBe(1);
    expect(await db.whatsAppMessage.count({ where: { organizationId: orgId } })).toBe(2);
  });

  it("message.status upgrades but never downgrades, and never touches another organisation's message", async () => {
    await db.whatsAppMessage.create({ data: { organizationId: orgId, phone: "919811111111", direction: "OUT", body: "x", status: "SENT", providerId: "wamid.OUT" } });
    const other = await db.organization.create({ data: { name: "Other", slug: `o-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object } });
    await db.whatsAppMessage.create({ data: { organizationId: other.id, phone: "919800000000", direction: "OUT", body: "y", status: "SENT", providerId: "wamid.OTHER" } });
    const status = (id: string, wamid: string, s: string) => events(signed(ev(id, "message.status", { value: { statuses: [{ id: wamid, status: s }] } })));

    await status("s1", "wamid.OUT", "read");
    await status("s2", "wamid.OUT", "delivered");
    await status("s3", "wamid.OTHER", "read");
    expect((await db.whatsAppMessage.findUniqueOrThrow({ where: { providerId: "wamid.OUT" } })).status).toBe("READ");
    expect((await db.whatsAppMessage.findUniqueOrThrow({ where: { providerId: "wamid.OTHER" } })).status).toBe("SENT");
  });
});

describe("Settings: manual WhatsApp form is refused while connected through WASI", () => {
  const patch = (body: unknown) => patchSettings(new Request("https://crm.test/api/settings", { method: "PATCH", body: JSON.stringify(body) }) as never, { params: Promise.resolve({}) });

  it("409 for a WASI organisation, saved for a legacy one", async () => {
    const form = { whatsapp: { phoneNumberId: "999", businessId: null, accessToken: "manual-token" } };
    await db.organization.update({ where: { id: orgId }, data: { waProvider: "WASI", waStatus: "CONNECTED", waPhoneNumberId: "111222333" } });
    expect((await patch(form)).status).toBe(409);
    expect((await db.organization.findUniqueOrThrow({ where: { id: orgId } })).waPhoneNumberId).toBe("111222333");

    await db.organization.update({ where: { id: orgId }, data: { waProvider: "NONE" } });
    expect((await patch(form)).status).toBe(200);
    expect((await db.organization.findUniqueOrThrow({ where: { id: orgId } })).waAccessToken).toBe("manual-token");
  });
});
