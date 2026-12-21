import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// End to end: one tenant through the whole WhatsApp-through-Wasi flow (W2–W6), driving the real route
// handlers against a tiny in-test fake Wasi. Tests share state and run in order (fileParallelism: false).
const session = { orgId: "", userId: "", role: "OWNER" };
vi.mock("@/lib/auth", async () => {
  const { can } = await import("@/lib/rbac");
  const { ApiError } = await import("@/lib/errors");
  return {
    requireApiSession: async (p?: string) => {
      if (p && !can(session.role as never, p as never)) throw new ApiError(403, "forbidden");
      return { ...session };
    },
  };
});

import { POST as connectRoute } from "@/app/api/whatsapp/connect/route";
import { POST as disconnectRoute } from "@/app/api/whatsapp/disconnect/route";
import { GET as statusRoute } from "@/app/api/whatsapp/status/route";
import { POST as whatsappRoute } from "@/app/api/whatsapp/route";
import { GET as callbackRoute } from "@/app/api/wasi/callback/route";
import { POST as webhookRoute } from "@/app/api/webhooks/wasi/[orgId]/route";
import { POST as facebookLeadsRoute } from "@/app/api/integrations/facebook-leads/route";
import { db } from "@/lib/db";
import { open } from "@/lib/secret-box";
import { sendWhatsApp } from "@/lib/whatsapp";
import { DEFAULT_SETTINGS } from "@/lib/settings";

const ENV = {
  WASI_URL: "https://wasi.test",
  WASI_PARTNER_ID: "zeedra",
  WASI_PARTNER_SECRET: "wps_partner_SECRET_e2e",
  WASI_REDIRECT_URI: "https://crm.test/api/wasi/callback",
  APP_URL: "https://crm.test",
  DATA_ENCRYPTION_KEY: crypto.randomBytes(32).toString("base64"),
};
const API_KEY = "wasi_live_TENANTKEY_e2e";
const WEBHOOK_SECRET = "whsec_TENANT_e2e_0123456789";
const CUSTOMER = "919811111111";
const TEMPLATE = { id: "tpl_77", name: "site_visit_reminder", category: "Utility", language: "en_US", status: "APPROVED", body: "Hi {{name}}, your site visit is on {{date}} at {{time}}." };
const FB_LEAD = {
  id: "8f0c2a4e-0000-4f7a-9a51-000000000001",
  source: "fb_lead_ads",
  leadgen_id: "123456789012341",
  form_name: "Rooftop solar enquiry",
  ad_name: "Winter offer",
  campaign_name: "Winter",
  name: "Asha Kumar",
  phone: "919876543201",
  email: "asha@example.com",
  answers: { full_name: "Asha Kumar", city: "Vellore", "what_is_your_monthly_electricity_bill?": "₹2,000 - ₹3,000", best_time_to_call: "evening" },
  contact_id: null,
  created_time: "2026-12-10T10:00:00.000Z",
};

// ---------- fake Wasi: one fetch mock routing by method + path, recording every request ----------
interface Recorded { method: string; url: string; path: string; headers: Record<string, string>; body: string }
const wasi = {
  requests: [] as Recorded[],
  keyCancelled: false,
  sent: 0,
  leads: [] as unknown[],
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const fakeWasi = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
  const url = new URL(String(input));
  const method = (init.method ?? "GET").toUpperCase();
  const headers = Object.fromEntries(new Headers(init.headers).entries());
  const body = typeof init.body === "string" ? init.body : "";
  wasi.requests.push({ method, url: url.toString(), path: url.pathname, headers, body });
  if (url.origin !== ENV.WASI_URL) return json({ error: "unexpected host" }, 599);

  if (method === "POST" && url.pathname === "/api/partner/token") {
    const b = JSON.parse(body) as Record<string, string>;
    if (b.secret !== ENV.WASI_PARTNER_SECRET) return json({ error: "invalid_client" }, 401);
    return json({ clientId: "cl_e2e", apiKey: API_KEY, webhookSecret: WEBHOOK_SECRET, phoneNumber: "+91 98400 00000", displayName: "Sun Solar", qualityRating: "GREEN" });
  }
  if (method === "POST" && url.pathname === "/api/partner/revoke") {
    const b = JSON.parse(body) as Record<string, string>;
    if (b.partner !== "zeedra" || b.secret !== ENV.WASI_PARTNER_SECRET) return json({ error: "invalid_client" }, 401);
    if (b.api_key === API_KEY) wasi.keyCancelled = true;
    return json({ ok: true }); // also when already revoked (answers §3 #4)
  }
  if (!url.pathname.startsWith("/api/v1/")) return json({ error: { code: "not_found", message: "no route" } }, 404);
  if (wasi.keyCancelled || headers.authorization !== `Bearer ${API_KEY}`) return json({ error: { code: "unauthorized", message: "API key revoked" } }, 401);
  if (method === "GET" && url.pathname === "/api/v1/account") return json({ client_id: "cl_e2e", connected: true, display_name: "Sun Solar", quality_rating: "GREEN" });
  if (method === "GET" && url.pathname === "/api/v1/templates") return json([TEMPLATE]);
  if (method === "POST" && url.pathname === "/api/v1/messages") {
    wasi.sent++;
    return json({ id: `msg_${wasi.sent}`, chat_id: "chat_1", direction: "out", status: "sent", meta_message_id: `wamid.OUT${wasi.sent}`, sent_at: new Date().toISOString() }, 201);
  }
  if (method === "GET" && url.pathname === "/api/v1/leads") return json({ leads: wasi.leads, next_since: null });
  return json({ error: { code: "not_found", message: "no route" } }, 404);
});
const since = (n: number) => wasi.requests.slice(n);
const v1 = (reqs: Recorded[], method: string, path: string) => reqs.filter((r) => r.method === method && r.path === path);

// ---------- helpers ----------
const ctx = { params: Promise.resolve({}) };
let orgId = "";
let ownerId = "";
let salesId = "";
let consoleSpies: ReturnType<typeof vi.spyOn>[] = [];
const sign = (raw: string, secret = WEBHOOK_SECRET) => `sha256=${crypto.createHmac("sha256", secret).update(raw).digest("hex")}`;
const deliver = (body: unknown) => {
  const raw = JSON.stringify(body);
  return webhookRoute(
    new Request(`https://crm.test/api/webhooks/wasi/${orgId}`, { method: "POST", headers: { "content-type": "application/json", "x-wasi-signature-256": sign(raw) }, body: raw }),
    { params: Promise.resolve({ orgId }) },
  );
};
const apiReq = (path: string, method = "GET", body?: unknown) =>
  new Request(`https://crm.test${path}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }) as never;
const as = (role: string, userId: string) => {
  session.role = role;
  session.userId = userId;
};
const org = () => db.organization.findUniqueOrThrow({ where: { id: orgId } });
const customerLead = () => db.lead.findFirstOrThrow({ where: { organizationId: orgId, phone: CUSTOMER } });
const statusEvent = (messageId: string, status: string) => ({ event: "message.status", data: { message_id: messageId, status, error: null, waba_id: "w1" } });

beforeAll(async () => {
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  vi.stubGlobal("fetch", fakeWasi);
  consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
  await db.processedWasiEvent.deleteMany();
  await db.metaLead.deleteMany();
  await db.whatsAppMessage.deleteMany();
  await db.activity.deleteMany();
  await db.messageTemplate.deleteMany();
  await db.lead.deleteMany();
  await db.auditLog.deleteMany();
  await db.wasiConnectState.deleteMany();
  await db.organization.deleteMany();
  orgId = session.orgId = (await db.organization.create({ data: { name: "Sun Solar", slug: `e2e-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object } })).id;
  const user = async (role: string, name: string) =>
    (await db.user.create({ data: { organizationId: orgId, name, email: `${role.toLowerCase()}-${crypto.randomUUID()}@t.test`, passwordHash: "x", role: role as never } })).id;
  ownerId = await user("OWNER", "Owner");
  salesId = await user("TELECALLER", "Priya");
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Wasi end to end: one tenant from Connect to Disconnect", () => {
  it("E2E 1: admin connects; the code is exchanged server-side, credentials stored sealed, the approved template imported", async () => {
    as("OWNER", ownerId);
    const start = await connectRoute(apiReq("/api/whatsapp/connect", "POST"), ctx);
    expect(start.status).toBe(200);
    const signup = new URL(((await start.json()) as { url: string }).url);
    expect(`${signup.origin}${signup.pathname}`).toBe("https://wasi.test/marketing/signup.html");
    expect(signup.searchParams.get("partner")).toBe("zeedra");
    expect(signup.searchParams.get("redirect_uri")).toBe(ENV.WASI_REDIRECT_URI);
    const state = signup.searchParams.get("state")!;
    expect(state).toBeTruthy();
    expect(fakeWasi).not.toHaveBeenCalled(); // Connect itself never calls Wasi

    const res = await callbackRoute(new Request(`https://crm.test/api/wasi/callback?${new URLSearchParams({ code: "code-e2e", state })}`));
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("whatsapp=connected");
    expect(html).not.toContain(API_KEY);
    expect(html).not.toContain(WEBHOOK_SECRET);

    const token = v1(wasi.requests, "POST", "/api/partner/token");
    expect(token).toHaveLength(1);
    expect(JSON.parse(token[0].body)).toEqual({
      partner: "zeedra",
      secret: ENV.WASI_PARTNER_SECRET,
      code: "code-e2e",
      redirect_uri: ENV.WASI_REDIRECT_URI,
      webhook_url: `https://crm.test/api/webhooks/wasi/${orgId}`,
    });

    const o = await org();
    expect(o).toMatchObject({ wasiStatus: "connected", wasiClientId: "cl_e2e", wasiPhoneNumber: "+91 98400 00000", wasiDisplayName: "Sun Solar" });
    expect(o.wasiApiKeyEnc).not.toContain(API_KEY);
    expect(o.wasiWebhookSecretEnc).not.toContain(WEBHOOK_SECRET);
    expect(open(o.wasiApiKeyEnc!)).toBe(API_KEY);
    expect(open(o.wasiWebhookSecretEnc!)).toBe(WEBHOOK_SECRET);

    // Template sync ran right after connecting, with the new key.
    const list = v1(wasi.requests, "GET", "/api/v1/templates");
    expect(list).toHaveLength(1);
    expect(list[0].headers.authorization).toBe(`Bearer ${API_KEY}`);
    expect(await db.messageTemplate.findFirstOrThrow({ where: { organizationId: orgId, metaTemplateName: TEMPLATE.name } })).toMatchObject({
      key: "site_visit_reminder",
      wasiTemplateId: "tpl_77",
      wasiStatus: "approved",
      language: "en",
      category: "UTILITY",
      body: TEMPLATE.body,
      active: true,
    });

    const view = await (await statusRoute(apiReq("/api/whatsapp/status"), ctx)).text();
    expect(view).not.toContain(API_KEY);
    expect(JSON.parse(view)).toMatchObject({ connected: true, wasi: { status: "connected", phoneNumber: "+91 98400 00000" } });
  });

  it("E2E 2: the customer writes; a WHATSAPP lead and the inbound message appear; a replay adds nothing", async () => {
    const before = wasi.requests.length;
    const event = { event: "message.received", data: { chat_id: "c1", message_id: "wamid.IN1", message_type: "text", contact: { wa_id: CUSTOMER, name: "Ravi" }, message: { body: "Hi, I need solar for my house", sent_at: "2026-12-21T10:00:00Z" }, waba_id: "w1" } };
    const res = await deliver(event);
    expect(res.status).toBe(200);
    const lead = await customerLead();
    expect(lead).toMatchObject({ name: "Ravi", source: "WHATSAPP" });
    expect(await db.whatsAppMessage.findUniqueOrThrow({ where: { providerId: "wamid.IN1" } })).toMatchObject({ direction: "IN", status: "RECEIVED", body: "Hi, I need solar for my house", leadId: lead.id, organizationId: orgId });

    const again = await deliver(event);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ duplicate: true });
    expect(await db.lead.count({ where: { organizationId: orgId } })).toBe(1);
    expect(await db.whatsAppMessage.count({ where: { organizationId: orgId } })).toBe(1);
    expect(since(before)).toHaveLength(0); // receiving never calls Wasi
  });

  it("E2E 3: the salesperson replies through /api/whatsapp; Wasi gets {to, type:text, body} with the tenant key; stored SENT with the wamid", async () => {
    as("TELECALLER", salesId);
    const before = wasi.requests.length;
    const lead = await customerLead();
    const res = await whatsappRoute(apiReq("/api/whatsapp", "POST", { action: "send", leadId: lead.id, body: "Thanks Ravi, we will call you at 4 pm." }), ctx);
    expect(res.status).toBe(200);
    const out = (await res.json()) as { id: string; status: string };
    expect(out.status).toBe("SENT");

    const sends = v1(since(before), "POST", "/api/v1/messages");
    expect(sends).toHaveLength(1);
    expect(sends[0].headers.authorization).toBe(`Bearer ${API_KEY}`);
    expect(JSON.parse(sends[0].body)).toEqual({ to: CUSTOMER, type: "text", body: "Thanks Ravi, we will call you at 4 pm." });
    expect(await db.whatsAppMessage.findUniqueOrThrow({ where: { id: out.id } })).toMatchObject({ direction: "OUT", status: "SENT", providerId: "wamid.OUT1", wasiMessageId: "msg_1", sentById: salesId, leadId: lead.id, error: null });
  });

  it("E2E 4: delivery ticks: delivered then read → READ; late receipts never downgrade it", async () => {
    const msg = () => db.whatsAppMessage.findUniqueOrThrow({ where: { providerId: "wamid.OUT1" } });
    expect((await deliver(statusEvent("wamid.OUT1", "delivered"))).status).toBe(200);
    expect((await msg()).status).toBe("DELIVERED");
    expect((await deliver(statusEvent("wamid.OUT1", "read"))).status).toBe(200);
    expect((await msg()).status).toBe("READ");

    // A late "delivered" (Wasi's redelivery) and a late "sent" both arrive after "read".
    // The redelivered "delivered" is caught by de-duplication; the late "sent" (a new event) by the no-downgrade rule.
    const lateDelivered = await deliver(statusEvent("wamid.OUT1", "delivered"));
    expect(lateDelivered.status).toBe(200);
    expect(await lateDelivered.json()).toMatchObject({ duplicate: true });
    const lateSent = await deliver(statusEvent("wamid.OUT1", "sent"));
    expect(lateSent.status).toBe(200);
    expect(await lateSent.json()).not.toHaveProperty("duplicate");
    expect((await msg()).status).toBe("READ");
  });

  it("E2E 5: the imported approved template sends as {type:template, template, params} with no language; once paused it is refused before Wasi", async () => {
    const before = wasi.requests.length;
    const lead = await customerLead();
    const vars = { name: "Ravi", date: "Sat, 27 Dec", time: "11:00 AM" };
    const r = await sendWhatsApp({ orgId, phone: CUSTOMER, templateKey: "site_visit_reminder", vars, leadId: lead.id, userId: salesId });
    expect(r.status).toBe("SENT");
    const sends = v1(since(before), "POST", "/api/v1/messages");
    expect(sends).toHaveLength(1);
    expect(sends[0].headers.authorization).toBe(`Bearer ${API_KEY}`);
    const payload = JSON.parse(sends[0].body) as Record<string, unknown>;
    expect(payload).toEqual({ to: CUSTOMER, type: "template", template: TEMPLATE.name, params: vars });
    expect(payload).not.toHaveProperty("language");
    expect(await db.whatsAppMessage.findUniqueOrThrow({ where: { id: r.id } })).toMatchObject({ status: "SENT", providerId: "wamid.OUT2", templateKey: "site_visit_reminder", body: "Hi Ravi, your site visit is on Sat, 27 Dec at 11:00 AM." });

    // Meta pauses it.
    const paused = await deliver({ event: "message_template_status_update", data: { event: "PAUSED", message_template_id: 1234567890123456, message_template_name: TEMPLATE.name, message_template_language: "en_US", reason: "NONE", waba_id: "w1" } });
    expect(paused.status).toBe(200);
    expect((await db.messageTemplate.findFirstOrThrow({ where: { organizationId: orgId, key: "site_visit_reminder" } })).wasiStatus).toBe("paused");

    const mark = wasi.requests.length;
    const stored = await db.whatsAppMessage.count({ where: { organizationId: orgId } });
    await expect(sendWhatsApp({ orgId, phone: CUSTOMER, templateKey: "site_visit_reminder", vars, leadId: lead.id, userId: salesId })).rejects.toThrow(/paused by WhatsApp/);
    // The same refusal through the salesperson's send route answers 400 with the reason.
    const viaRoute = await whatsappRoute(apiReq("/api/whatsapp", "POST", { action: "send", leadId: lead.id, templateKey: "site_visit_reminder" }), ctx);
    expect(viaRoute.status).toBe(400);
    expect(((await viaRoute.json()) as { error: string }).error).toMatch(/paused by WhatsApp/);
    expect(since(mark)).toHaveLength(0);
    expect(await db.whatsAppMessage.count({ where: { organizationId: orgId } })).toBe(stored);
  });

  it("E2E 6: a Facebook lead arrives by webhook with mapped fields; the catch-up import with the same lead creates nothing new", async () => {
    const res = await deliver({ event: "lead.received", data: { lead: { ...FB_LEAD, waba_id: "w1", enqueued_at: "2026-12-10T10:00:01.000Z" } } });
    expect(res.status).toBe(200);
    const fb = await db.lead.findMany({ where: { organizationId: orgId, source: "FACEBOOK" } });
    expect(fb).toHaveLength(1);
    expect(fb[0]).toMatchObject({ name: "Asha Kumar", phone: "919876543201", email: "asha@example.com", city: "Vellore", monthlyBill: 2500, campaign: "Winter" });

    as("OWNER", ownerId);
    wasi.leads = [FB_LEAD];
    const before = wasi.requests.length;
    const imp = await facebookLeadsRoute(apiReq("/api/integrations/facebook-leads", "POST"), ctx);
    expect(imp.status).toBe(200);
    expect(await imp.json()).toMatchObject({ fetched: 1, created: 0, duplicate: 0, error: null });
    const pulls = v1(since(before), "GET", "/api/v1/leads");
    expect(pulls).toHaveLength(1);
    expect(pulls[0].headers.authorization).toBe(`Bearer ${API_KEY}`);
    expect(await db.lead.count({ where: { organizationId: orgId, source: "FACEBOOK" } })).toBe(1);
    expect(await db.metaLead.count({ where: { organizationId: orgId } })).toBe(1);
  });

  it("E2E 7: Wasi cancels the key; the status check flags reconnect_needed; the next send fails without calling Wasi and offers wa.me", async () => {
    as("OWNER", ownerId);
    wasi.keyCancelled = true;
    const view = await (await statusRoute(apiReq("/api/whatsapp/status"), ctx)).json();
    expect(view).toMatchObject({ connected: false, wasi: { status: "reconnect_needed" } });
    expect((await org()).wasiStatus).toBe("reconnect_needed");

    as("TELECALLER", salesId);
    const before = wasi.requests.length;
    const lead = await customerLead();
    const res = await whatsappRoute(apiReq("/api/whatsapp", "POST", { action: "send", leadId: lead.id, body: "Are you free tomorrow?" }), ctx);
    expect(res.status).toBe(200);
    const out = (await res.json()) as { id: string; status: string; error: string; waLink: string };
    expect(out).toMatchObject({ status: "FAILED", waLink: `https://wa.me/${CUSTOMER}?text=${encodeURIComponent("Are you free tomorrow?")}` });
    expect(out.error).toMatch(/reconnect/i);
    expect(since(before)).toHaveLength(0);
    expect((await db.whatsAppMessage.findUniqueOrThrow({ where: { id: out.id } })).status).toBe("FAILED");
  });

  it("E2E 8: disconnect revokes the key at Wasi, wipes the credentials; a webhook for this org then gets 404", async () => {
    as("OWNER", ownerId);
    const res = await disconnectRoute(apiReq("/api/whatsapp/disconnect", "POST"), ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, revoked: true });
    const revoke = v1(wasi.requests, "POST", "/api/partner/revoke");
    expect(revoke).toHaveLength(1);
    expect(JSON.parse(revoke[0].body)).toEqual({ partner: "zeedra", secret: ENV.WASI_PARTNER_SECRET, api_key: API_KEY });
    const o = await org();
    for (const k of ["wasiClientId", "wasiApiKeyEnc", "wasiWebhookSecretEnc", "wasiPhoneNumber", "wasiStatus", "wasiConnectedAt"] as const) expect(o[k]).toBeNull();

    const late = await deliver({ event: "message.received", data: { message_id: "wamid.IN9", message_type: "text", contact: { wa_id: CUSTOMER, name: "Ravi" }, message: { body: "Hello?" } } });
    expect(late.status).toBe(404);
    expect(await db.whatsAppMessage.findUnique({ where: { providerId: "wamid.IN9" } })).toBeNull();
  });

  it("E2E secrets: the partner secret only in the token exchange and revoke bodies; the tenant key only in Authorization headers and the revoke body; neither in any log", () => {
    expect(wasi.requests.length).toBeGreaterThan(0);
    for (const r of wasi.requests) {
      const isRevoke = r.method === "POST" && r.path === "/api/partner/revoke";
      const isToken = isRevoke || (r.method === "POST" && r.path === "/api/partner/token");
      const { authorization, ...otherHeaders } = r.headers;
      expect(r.url).not.toContain(ENV.WASI_PARTNER_SECRET);
      expect(JSON.stringify(r.headers)).not.toContain(ENV.WASI_PARTNER_SECRET);
      if (!isToken) expect(r.body).not.toContain(ENV.WASI_PARTNER_SECRET);
      expect(r.url).not.toContain(API_KEY);
      if (!isRevoke) expect(r.body).not.toContain(API_KEY);
      expect(JSON.stringify(otherHeaders)).not.toContain(API_KEY);
      if (r.path.startsWith("/api/v1/")) expect(authorization).toBe(`Bearer ${API_KEY}`);
      else expect(authorization).toBeUndefined();
    }
    const logged = JSON.stringify(consoleSpies.map((s) => s.mock.calls));
    for (const secret of [ENV.WASI_PARTNER_SECRET, API_KEY, WEBHOOK_SECRET, "code-e2e"]) expect(logged).not.toContain(secret);
  });
});
