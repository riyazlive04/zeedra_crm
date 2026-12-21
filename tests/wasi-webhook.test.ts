import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// W3 wasi-webhook: build-docs/features/wasi-webhook.md AC1–AC5.
// AC4 fails lead creation once (spying on a Prisma delegate breaks its original method).
const failNext = vi.hoisted(() => ({ createLead: false }));
vi.mock("@/lib/services/leads", async (importOriginal) => {
  const m = await importOriginal<typeof import("@/lib/services/leads")>();
  return {
    ...m,
    createLead: (async (...args: Parameters<typeof m.createLead>) => {
      if (failNext.createLead) {
        failNext.createLead = false;
        throw new Error("database unavailable");
      }
      return m.createLead(...args);
    }) as typeof m.createLead,
  };
});
import { POST } from "@/app/api/webhooks/wasi/[orgId]/route";
import { db } from "@/lib/db";
import { seal } from "@/lib/secret-box";
import { fromWasi } from "@/lib/whatsapp-inbound";
import { whatsappView } from "@/lib/wa-connection";
import { DEFAULT_SETTINGS } from "@/lib/settings";

const SECRET = "whsec_test_0123456789abcdef";
let orgId = "";

const newOrg = async (data: Record<string, unknown> = {}) =>
  (await db.organization.create({ data: { name: "Test Solar", slug: `t-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object, ...data } })).id;
const sign = (raw: string, secret = SECRET) => `sha256=${crypto.createHmac("sha256", secret).update(raw).digest("hex")}`;
const deliver = (body: unknown, opts: { org?: string; signature?: string | null } = {}) => {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const headers: Record<string, string> = { "content-type": "application/json" };
  const sig = opts.signature === undefined ? sign(raw) : opts.signature;
  if (sig !== null) headers["x-wasi-signature-256"] = sig;
  const org = opts.org ?? orgId;
  return POST(new Request(`https://crm.test/api/webhooks/wasi/${org}`, { method: "POST", headers, body: raw }), { params: Promise.resolve({ orgId: org }) });
};
const received = (messageId: string, over: Record<string, unknown> = {}) => ({
  event: "message.received",
  data: { chat_id: "c1", message_id: messageId, message_type: "text", contact: { wa_id: "919811111111", name: "Ravi" }, message: { body: "Hi, I need solar", sent_at: "2026-12-21T10:00:00Z" }, waba_id: "w1", ...over },
});
const status = (messageId: string, s: string, error: unknown = null) => ({ event: "message.status", data: { message_id: messageId, status: s, error, waba_id: "w1" } });

beforeEach(async () => {
  vi.stubEnv("DATA_ENCRYPTION_KEY", crypto.randomBytes(32).toString("base64"));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  await db.processedWasiEvent.deleteMany();
  await db.whatsAppMessage.deleteMany();
  await db.activity.deleteMany();
  await db.lead.deleteMany();
  await db.organization.deleteMany();
  orgId = await newOrg({ wasiStatus: "connected", wasiWebhookSecretEnc: seal(SECRET) });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("AC1: a signed message.received creates or matches the lead and stores the message; a replay changes nothing", () => {
  it("creates the lead and the inbound message", async () => {
    expect((await deliver(received("wamid.IN1"))).status).toBe(200);
    const lead = await db.lead.findFirstOrThrow({ where: { organizationId: orgId } });
    expect(lead).toMatchObject({ name: "Ravi", phone: "919811111111", source: "WHATSAPP" });
    expect(await db.whatsAppMessage.findUniqueOrThrow({ where: { providerId: "wamid.IN1" } })).toMatchObject({ direction: "IN", status: "RECEIVED", body: "Hi, I need solar", leadId: lead.id, organizationId: orgId });
  });

  it("an existing lead with that number is matched, not duplicated", async () => {
    await deliver(received("wamid.IN1"));
    await deliver(received("wamid.IN2", { message: { body: "Second" } }));
    expect(await db.lead.count({ where: { organizationId: orgId } })).toBe(1);
    expect(await db.whatsAppMessage.count({ where: { organizationId: orgId } })).toBe(2);
  });

  it("replaying the same delivery is acknowledged as a duplicate and stores nothing new", async () => {
    await deliver(received("wamid.IN1"));
    const again = await deliver(received("wamid.IN1"));
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ duplicate: true });
    expect(await db.whatsAppMessage.count()).toBe(1);
    expect(await db.lead.count()).toBe(1);
    expect(await db.activity.count({ where: { title: "WhatsApp received" } })).toBe(1);
  });

  it("a tapped button's title is the reply text; media keeps a placeholder", async () => {
    await deliver(received("wamid.BTN", { message_type: "interactive", message: { body: null, interactive: { type: "button_reply", button_reply: { id: "yes_call", title: "Yes, call me" } } } }));
    await deliver(received("wamid.IMG", { message_type: "image", message: { body: "" } }));
    expect((await db.whatsAppMessage.findUniqueOrThrow({ where: { providerId: "wamid.BTN" } })).body).toBe("Yes, call me");
    expect((await db.whatsAppMessage.findUniqueOrThrow({ where: { providerId: "wamid.IMG" } })).body).toBe("[image message]");
  });

  it("fromWasi accepts a plain interactive id and rejects malformed data", () => {
    expect(fromWasi("message.received", { message_id: "m", contact: { wa_id: "919800000000" }, message: { interactive: "row_7" } })?.messages?.[0].text?.body).toBe("row_7");
    expect(fromWasi("message.received", { message_id: "m", contact: { wa_id: "not-a-number" } })).toBeNull();
    expect(fromWasi("message.status", { status: "read" })).toBeNull();
  });
});

describe("AC2: missing or wrong signature → 401; unknown org → 404; nothing stored", () => {
  for (const [name, signature] of [
    ["missing", null],
    ["wrong secret", sign(JSON.stringify(received("wamid.X")), "another-secret")],
    ["garbage", "sha256=zz"],
    ["no prefix", crypto.createHmac("sha256", SECRET).update(JSON.stringify(received("wamid.X"))).digest("hex")],
  ] as const) {
    it(`${name} signature → 401`, async () => {
      expect((await deliver(received("wamid.X"), { signature })).status).toBe(401);
      expect(await db.whatsAppMessage.count()).toBe(0);
      expect(await db.processedWasiEvent.count()).toBe(0);
    });
  }

  it("a body changed after signing → 401", async () => {
    const raw = JSON.stringify(received("wamid.X"));
    expect((await deliver(raw.replace("Hi, I need solar", "Tampered"), { signature: sign(raw) })).status).toBe(401);
  });

  it("unknown org, or an org that isn't connected → 404", async () => {
    expect((await deliver(received("wamid.X"), { org: "no-such-org" })).status).toBe(404);
    const plain = await newOrg();
    expect((await deliver(received("wamid.X"), { org: plain })).status).toBe(404);
    expect(await db.whatsAppMessage.count()).toBe(0);
  });

  it("another tenant's secret can't post into this tenant", async () => {
    const other = await newOrg({ wasiWebhookSecretEnc: seal("other-secret") });
    const raw = JSON.stringify(received("wamid.X"));
    expect((await deliver(raw, { org: other, signature: sign(raw) })).status).toBe(401);
  });

  it("signed but malformed → 400", async () => {
    expect((await deliver("not json")).status).toBe(400);
    expect((await deliver({ event: "message.received" })).status).toBe(400);
    expect((await deliver({ event: "message.received", data: { message_id: "m" } })).status).toBe(400);
  });
});

describe("AC3: message.status updates by wamid, never downgrades, never touches another org's message", () => {
  const sent = (org: string, providerId: string) => db.whatsAppMessage.create({ data: { organizationId: org, phone: "919811111111", direction: "OUT", body: "Quote", status: "SENT", providerId } });

  it("delivered then read; a late delivered is ignored", async () => {
    await sent(orgId, "wamid.OUT");
    await deliver(status("wamid.OUT", "delivered"));
    await deliver(status("wamid.OUT", "read"));
    await deliver(status("wamid.OUT", "delivered"));
    expect((await db.whatsAppMessage.findUniqueOrThrow({ where: { providerId: "wamid.OUT" } })).status).toBe("READ");
  });

  it("failed stores Wasi's error message", async () => {
    await sent(orgId, "wamid.OUT");
    await deliver(status("wamid.OUT", "failed", { code: 131047, message: "Re-engagement message" }));
    expect(await db.whatsAppMessage.findUniqueOrThrow({ where: { providerId: "wamid.OUT" } })).toMatchObject({ status: "FAILED", error: "Re-engagement message" });
  });

  it("another org's message is untouched", async () => {
    const other = await newOrg();
    await sent(other, "wamid.OTHER");
    expect((await deliver(status("wamid.OTHER", "read"))).status).toBe(200);
    expect((await db.whatsAppMessage.findUniqueOrThrow({ where: { providerId: "wamid.OTHER" } })).status).toBe("SENT");
  });

  it("a status for a message not stored yet is acknowledged and ignored", async () => {
    expect((await deliver(status("wamid.UNKNOWN", "delivered"))).status).toBe(200);
    expect(await db.whatsAppMessage.count()).toBe(0);
  });
});

describe("AC4: a processing failure answers 500 and isn't recorded, so the redelivery is processed", () => {
  it("500, then the retry stores the message", async () => {
    failNext.createLead = true;
    expect((await deliver(received("wamid.RETRY"))).status).toBe(500);
    expect(await db.processedWasiEvent.count()).toBe(0);
    expect(await db.whatsAppMessage.count()).toBe(0);

    expect((await deliver(received("wamid.RETRY"))).status).toBe(200);
    expect(await db.whatsAppMessage.count({ where: { providerId: "wamid.RETRY" } })).toBe(1);
    expect(await db.processedWasiEvent.count()).toBe(1);
  });
});

describe("AC5: account_update is stored and shown; other events → 200", () => {
  it("account_update is stored and appears in the Settings view", async () => {
    expect((await deliver({ event: "account_update", data: { event: "ACCOUNT_RESTRICTION", restriction_info: [{ restriction_type: "RESTRICTED_ADD_PHONE_NUMBER_ACTION" }] } })).status).toBe(200);
    const org = await db.organization.findUniqueOrThrow({ where: { id: orgId } });
    expect(org.wasiAccountNotice).toBe("ACCOUNT_RESTRICTION");
    expect(whatsappView(org).wasi?.notice).toMatchObject({ event: "ACCOUNT_RESTRICTION" });
    expect(org.wasiStatus).toBe("connected"); // shown, not acted on
  });

  it("unknown events are acknowledged without being recorded (templates: wasi-templates.test.ts; leads: wasi-leads.test.ts)", async () => {
    for (const event of ["something.new", "another.unknown"]) {
      expect((await deliver({ event, data: { id: "x" } })).status).toBe(200);
    }
    expect(await db.processedWasiEvent.count()).toBe(0);
  });
});
