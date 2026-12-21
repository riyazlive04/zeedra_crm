import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// W7 wasi-contract-fixes: build-docs/features/wasi-contract-fixes.md AC1–AC6 (AC4 pacing: tests/whatsapp-send.test.ts).
// Payloads follow Wasi's verified answers: build-docs/wasi-answers-2026-12-21.md.
const session = { orgId: "", userId: "u1", role: "OWNER" };
vi.mock("@/lib/auth", () => ({ requireApiSession: async () => session }));

import { POST as disconnectRoute } from "@/app/api/whatsapp/disconnect/route";
import { GET as callbackRoute } from "@/app/api/wasi/callback/route";
import { POST as webhook } from "@/app/api/webhooks/wasi/[orgId]/route";
import { db } from "@/lib/db";
import { seal } from "@/lib/secret-box";
import { sendWhatsApp } from "@/lib/whatsapp";
import { importWasiLeads } from "@/lib/services/wasi-leads";
import { DEFAULT_SETTINGS } from "@/lib/settings";

const KEY = "wasi_live_TENANT_KEY";
const SECRET = "whsec_tenant_secret";
const PARTNER_SECRET = "partner-secret-test";
const PHONE = "919811111111";
let orgId = "";
let fetchMock: ReturnType<typeof vi.fn>;

type Reply = { status: number; body?: unknown } | Error;
/** Answers in order (the last one repeats); each call gets a fresh Response. */
const stubFetch = (...replies: Reply[]) => {
  let i = 0;
  fetchMock = vi.fn(async () => {
    const r = replies[Math.min(i++, replies.length - 1)];
    if (r instanceof Error) throw r;
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
  });
  vi.stubGlobal("fetch", fetchMock);
};
const call = (n: number) => ({ url: String(fetchMock.mock.calls[n][0]), init: fetchMock.mock.calls[n][1] as RequestInit });

const newOrg = async (data: Record<string, unknown> = {}) =>
  (await db.organization.create({ data: { name: "Test Solar", slug: `t-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object, ...data } })).id;
const connected = (key = KEY, secret = SECRET) => ({ wasiStatus: "connected", wasiApiKeyEnc: seal(key), wasiWebhookSecretEnc: seal(secret), wasiPhoneNumber: "+91 98400 00000" });
const deliver = (body: unknown, org = orgId, secret = SECRET) => {
  const raw = JSON.stringify(body);
  const sig = `sha256=${crypto.createHmac("sha256", secret).update(raw).digest("hex")}`;
  return webhook(new Request(`https://crm.test/api/webhooks/wasi/${org}`, { method: "POST", headers: { "x-wasi-signature-256": sig }, body: raw }), { params: Promise.resolve({ orgId: org }) });
};

beforeEach(async () => {
  vi.stubEnv("WASI_URL", "https://wasi.test");
  vi.stubEnv("WASI_PARTNER_ID", "zeedra");
  vi.stubEnv("WASI_PARTNER_SECRET", PARTNER_SECRET);
  vi.stubEnv("DATA_ENCRYPTION_KEY", crypto.randomBytes(32).toString("base64"));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  await db.processedWasiEvent.deleteMany();
  await db.whatsAppMessage.deleteMany();
  await db.metaLead.deleteMany();
  await db.messageTemplate.deleteMany();
  await db.activity.deleteMany();
  await db.lead.deleteMany();
  await db.auditLog.deleteMany();
  await db.organization.deleteMany();
  orgId = session.orgId = await newOrg(connected());
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("W7 AC1: Disconnect revokes the key at Wasi, then wipes it", () => {
  const disconnect = async () => (await disconnectRoute(new Request("https://crm.test/api/whatsapp/disconnect", { method: "POST" }) as never, { params: Promise.resolve({}) })).json();
  const wiped = async () => {
    const o = await db.organization.findUniqueOrThrow({ where: { id: orgId } });
    expect([o.wasiApiKeyEnc, o.wasiWebhookSecretEnc, o.wasiStatus, o.wasiPhoneNumber]).toEqual([null, null, null, null]);
  };

  it("W7 AC1: POST /api/partner/revoke with partner, secret and the tenant key; revoked: true", async () => {
    stubFetch({ status: 200, body: { ok: true } });
    expect(await disconnect()).toMatchObject({ ok: true, revoked: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(call(0).url).toBe("https://wasi.test/api/partner/revoke");
    expect(JSON.parse(String(call(0).init.body))).toEqual({ partner: "zeedra", secret: PARTNER_SECRET, api_key: KEY });
    await wiped();
    expect(await db.auditLog.findFirst({ where: { organizationId: orgId, action: "disconnect" } })).toMatchObject({ meta: { revoked: true } });
  });

  it.each([
    ["Wasi unreachable", new TypeError("fetch failed")],
    ["Wasi refuses (401 wrong partner secret)", { status: 401, body: { error: "invalid_client" } }],
    ["Wasi errors (500)", { status: 500, body: {} }],
  ] as const)("W7 AC1: %s → still wiped in Zeedra, revoked: false so the admin is told", async (_n, reply) => {
    stubFetch(reply as Reply);
    expect(await disconnect()).toMatchObject({ ok: true, revoked: false });
    await wiped();
    const logged = JSON.stringify((console.error as unknown as ReturnType<typeof vi.fn>).mock.calls);
    expect(logged).not.toContain(KEY);
    expect(logged).not.toContain(PARTNER_SECRET);
  });

  it("W7 AC1: an org with nothing stored doesn't call Wasi", async () => {
    await db.organization.update({ where: { id: orgId }, data: { wasiApiKeyEnc: null } });
    stubFetch({ status: 200, body: { ok: true } });
    expect(await disconnect()).toMatchObject({ revoked: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("W7 AC2: a queued (202) send gets its ticks through wasi_message_id", () => {
  const queued = { id: "6f1c2c8e-1b7a-4c0e-9d3b-2f9a7e5b1c44", chat_id: "c1", direction: "out", status: "pending", meta_message_id: null, error_reason: "Queued for retry", queued: true };
  const status = (s: string, wamid: string | null) => ({ event: "message.status", data: { message_id: wamid, wasi_message_id: queued.id, status: s, error: null, waba_id: "w1" } });

  it("W7 AC2: QUEUED → SENT (wamid stored) → DELIVERED → READ", async () => {
    stubFetch({ status: 202, body: queued });
    const r = await sendWhatsApp({ orgId, phone: PHONE, body: "Your quote is ready" });
    expect(r.status).toBe("QUEUED");
    const msg = () => db.whatsAppMessage.findUniqueOrThrow({ where: { id: r.id } });
    expect(await msg()).toMatchObject({ status: "QUEUED", wasiMessageId: queued.id, providerId: null });

    expect((await deliver(status("sent", "wamid.Q1"))).status).toBe(200);
    expect(await msg()).toMatchObject({ status: "SENT", providerId: "wamid.Q1" });
    await deliver(status("delivered", "wamid.Q1"));
    await deliver(status("read", "wamid.Q1"));
    expect((await msg()).status).toBe("READ");
  });

  it("W7 AC2: a status with only wasi_message_id still matches; a failed one keeps Wasi's reason", async () => {
    stubFetch({ status: 202, body: queued });
    const r = await sendWhatsApp({ orgId, phone: PHONE, body: "Hi" });
    await deliver({ event: "message.status", data: { message_id: null, wasi_message_id: queued.id, status: "failed", error: { code: 131026, message: "Message undeliverable" } } });
    expect(await db.whatsAppMessage.findUniqueOrThrow({ where: { id: r.id } })).toMatchObject({ status: "FAILED", error: "Message undeliverable", providerId: null });
  });

  it("W7 AC2: another organisation's message with the same Wasi id is never touched", async () => {
    const other = await newOrg(connected("other-key", "other-secret"));
    const theirs = await db.whatsAppMessage.create({ data: { organizationId: other, phone: PHONE, direction: "OUT", body: "x", status: "QUEUED", wasiMessageId: queued.id } });
    expect((await deliver(status("read", "wamid.X"))).status).toBe(200);
    expect(await db.whatsAppMessage.findUniqueOrThrow({ where: { id: theirs.id } })).toMatchObject({ status: "QUEUED", providerId: null });
  });

  it("W7 AC2: a status with neither id is refused (400)", async () => {
    expect((await deliver({ event: "message.status", data: { message_id: null, status: "read" } })).status).toBe(400);
  });
});

describe("W7 AC3: template status matches Meta's template id first", () => {
  const tpl = (key: string, metaTemplateId: string | null) =>
    db.messageTemplate.create({ data: { organizationId: orgId, key, name: key, body: "Hi {{name}}", metaTemplateName: "promo", wasiTemplateId: `tpl_${key}`, metaTemplateId, wasiStatus: "approved", language: "en" } });
  const event = (id: number | string, name = "promo") => ({
    event: "message_template_status_update",
    data: { event: "PAUSED", reason: "NONE", message_template_id: id, message_template_name: name, message_template_category: "UTILITY", message_template_language: "en_US", waba_id: "w1" },
  });

  it("W7 AC3: two templates share a name; only the one with the matching Meta id changes (numeric id compared as string)", async () => {
    const a = await tpl("promo_a", "1173526842109709");
    const b = await tpl("promo_b", "2222222222222222");
    expect((await deliver(event(2222222222222222))).status).toBe(200);
    expect((await db.messageTemplate.findUniqueOrThrow({ where: { id: a.id } })).wasiStatus).toBe("approved");
    expect(await db.messageTemplate.findUniqueOrThrow({ where: { id: b.id } })).toMatchObject({ wasiStatus: "paused", rejectionReason: null });
  });

  it("W7 AC3: unknown Meta id → falls back to name + language", async () => {
    const a = await tpl("promo_a", null);
    await deliver(event("999"));
    expect((await db.messageTemplate.findUniqueOrThrow({ where: { id: a.id } })).wasiStatus).toBe("paused");
  });

  it("W7 AC3: sync stores meta_template_id from Wasi's bare-array list", async () => {
    const { syncTemplates } = await import("@/lib/wasi-templates");
    stubFetch({ status: 200, body: [{ id: "tpl_new", name: "site_visit", language: "en_US", category: "Utility", status: "approved", body: "Hi {{name}}", meta_template_id: "1173526842109709" }] });
    expect(await syncTemplates(orgId)).toMatchObject({ imported: 1 });
    expect(await db.messageTemplate.findFirstOrThrow({ where: { organizationId: orgId, wasiTemplateId: "tpl_new" } })).toMatchObject({ metaTemplateId: "1173526842109709" });
  });
});

describe("W7 AC5: the callback page works without window.opener", () => {
  it("W7 AC5: the page posts to the opener only if it exists, closes itself, and otherwise returns to Settings", async () => {
    const html = await (await callbackRoute(new Request("https://crm.test/api/wasi/callback?state=nope&code=x"))).text();
    expect(html).toContain("if(window.opener&&!window.opener.closed)window.opener.postMessage(");
    expect(html).toContain("window.close();");
    expect(html).toContain('location.replace("/settings?tab=integrations&whatsapp=invalid_state")');
  });
});

describe("W7 AC6: a rejected stored leads cursor restarts the catch-up once", () => {
  const lead = {
    id: "3c1d6b0e-5f2a-4d8e-9b71-0a2f4c6e8d10", source: "fb_lead_ads", leadgen_id: "1234567890123456", page_id: "112233445566778", form_id: "998877665544332",
    form_name: "Rooftop solar enquiry", ad_id: null, ad_name: null, adset_id: null, campaign_id: null, campaign_name: "December",
    name: "Priya", email: "priya@example.com", phone: "+919876543210", contact_id: null, status: "new",
    answers: { full_name: "Priya", monthly_bill: "3000-5000" }, created_time: "2026-12-21T09:30:00.000Z", created_at: "2026-12-21T09:30:04.512Z",
  };

  it("W7 AC6: 400 on the stored cursor → cleared, restarted from the oldest lead, lead imported once", async () => {
    await db.organization.update({ where: { id: orgId }, data: { wasiLeadsCursor: "not-a-cursor" } });
    stubFetch({ status: 400, body: { error: { code: "validation_failed", message: "since must be ISO with an offset" } } }, { status: 200, body: { leads: [lead], next_since: null } });
    const s = await importWasiLeads(orgId);
    expect(s).toMatchObject({ fetched: 1, created: 1, error: null });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(new URL(call(0).url).searchParams.get("since")).toBe("not-a-cursor");
    expect(new URL(call(1).url).searchParams.get("since")).toBeNull();
    expect((await db.organization.findUniqueOrThrow({ where: { id: orgId } })).wasiLeadsCursor).toBeNull();
    expect(await db.lead.count({ where: { organizationId: orgId } })).toBe(1);
  });

  it("W7 AC6: a 400 again after the restart stops (no loop) and reports it", async () => {
    await db.organization.update({ where: { id: orgId }, data: { wasiLeadsCursor: "not-a-cursor" } });
    stubFetch({ status: 400, body: { error: { code: "validation_failed", message: "bad" } } });
    const s = await importWasiLeads(orgId);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(s.error).toBe("unavailable");
  });

  it("W7 AC6: next_since is passed back exactly; null keeps the last value", async () => {
    const next = "2026-12-21T09:30:04.512345+00:00";
    stubFetch({ status: 200, body: { leads: [lead], next_since: next } }, { status: 200, body: { leads: [], next_since: null } });
    await importWasiLeads(orgId);
    expect(new URL(call(1).url).searchParams.get("since")).toBe(next);
    expect((await db.organization.findUniqueOrThrow({ where: { id: orgId } })).wasiLeadsCursor).toBe(next);
  });
});
