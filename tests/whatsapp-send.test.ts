import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Prisma } from "@prisma/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { seal } from "@/lib/secret-box";
import { sendWhatsApp } from "@/lib/whatsapp";
import { DEFAULT_SETTINGS } from "@/lib/settings";

// W4 wasi-send: build-docs/features/wasi-send.md AC1–AC5.
const PHONE = "919811111111";
const MESSAGES_URL = "https://wasi.test/api/v1/messages";
const KEY_A = "wasi_live_KEY_A";
const KEY_B = "wasi_live_KEY_B";
const RECONNECT = /reconnect/i;
const PAYMENT = /needs payment/i;

let fetchMock: ReturnType<typeof vi.fn>;
let logSpies: ReturnType<typeof vi.spyOn>[] = [];
/** Each call gets a fresh Response (a body can be read once). Responses are used in order; the last one repeats. */
const stubFetch = (...responses: { status: number; body?: unknown; headers?: Record<string, string> }[]) => {
  let i = 0;
  fetchMock = vi.fn(async () => {
    const r = responses[Math.min(i++, responses.length - 1)];
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json", ...r.headers } });
  });
  vi.stubGlobal("fetch", fetchMock);
};
const sent = (n = 0) => ({
  url: String(fetchMock.mock.calls[n][0]),
  init: fetchMock.mock.calls[n][1] as RequestInit,
  body: JSON.parse((fetchMock.mock.calls[n][1] as RequestInit).body as string),
  auth: new Headers((fetchMock.mock.calls[n][1] as RequestInit).headers).get("authorization"),
});
const ok201 = (wamid = "wamid.OK1", id = "msg_1") => ({ status: 201, body: { id, chat_id: "chat_1", direction: "out", status: "sent", meta_message_id: wamid, sent_at: "2026-12-21T10:00:00Z" } });
const wasiError = (status: number, code: string, message: string) => ({ status, body: { error: { code, message } } });

const makeOrg = async (data: Record<string, unknown> = {}) =>
  (await db.organization.create({ data: { name: "Test Solar", slug: `t-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object, ...data } })).id;
const connectedOrg = (key = KEY_A) => makeOrg({ wasiStatus: "connected", wasiApiKeyEnc: seal(key) });
const orgStatus = async (id: string) => (await db.organization.findUniqueOrThrow({ where: { id } })).wasiStatus;
const stored = (id: string) => db.whatsAppMessage.findUniqueOrThrow({ where: { id } });
const addTemplate = (organizationId: string, data: { key: string; body: string; metaTemplateName?: string | null; wasiStatus?: string | null }) =>
  db.messageTemplate.create({ data: { organizationId, name: data.key, ...data } });

beforeEach(async () => {
  vi.stubEnv("WASI_URL", "https://wasi.test");
  vi.stubEnv("DATA_ENCRYPTION_KEY", crypto.randomBytes(32).toString("base64"));
  logSpies = (["log", "info", "warn", "error"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
  stubFetch(ok201());
  await db.activity.deleteMany();
  await db.whatsAppMessage.deleteMany();
  await db.messageTemplate.deleteMany();
  await db.organization.deleteMany();
});
afterEach(() => {
  // The tenant's key is never written to the logs.
  for (const spy of logSpies) expect(JSON.stringify(spy.mock.calls)).not.toMatch(/KEY_[AB]/);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("W4 AC1: documented request shapes with the tenant's bearer key; 201 stores the wamid", () => {
  it("W4 AC1: text → POST /api/v1/messages {to, type:text, body}; SENT with providerId = meta_message_id and wasiMessageId = id", async () => {
    const orgId = await connectedOrg();
    const r = await sendWhatsApp({ orgId, phone: PHONE, body: "Hi Ravi" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const req = sent();
    expect(req.url).toBe(MESSAGES_URL);
    expect(req.init.method).toBe("POST");
    expect(req.auth).toBe(`Bearer ${KEY_A}`);
    expect(req.body).toEqual({ to: PHONE, type: "text", body: "Hi Ravi" });
    expect(r).toMatchObject({ status: "SENT", waLink: `https://wa.me/${PHONE}?text=Hi%20Ravi` });
    expect(await stored(r.id)).toMatchObject({ status: "SENT", providerId: "wamid.OK1", wasiMessageId: "msg_1", error: null, direction: "OUT" });
  });

  it("W4 AC1: template → {to, type:template, template, params} by variable name, no language field", async () => {
    const orgId = await connectedOrg();
    await addTemplate(orgId, { key: "quote", body: "Hi {{name}}, your {{kw}} kW quote is ready. {{name}}, call {{companyPhone}}", metaTemplateName: "quote_ready", wasiStatus: "approved" }); // W5: only approved templates go out as templates
    const r = await sendWhatsApp({ orgId, phone: PHONE, templateKey: "quote", vars: { name: "Ravi", kw: 5, companyPhone: "+91 98400 55500" } });

    expect(sent().body).toEqual({ to: PHONE, type: "template", template: "quote_ready", params: { name: "Ravi", kw: "5", companyPhone: "+91 98400 55500" } });
    expect(r.status).toBe("SENT");
    expect((await stored(r.id)).body).toBe("Hi Ravi, your 5 kW quote is ready. Ravi, call +91 98400 55500");
  });

  // T2 changed this: an empty value used to go out as "-"; now the send is refused before anything is stored or sent.
  it("T2 AC2: an empty Zeedra value (blank company phone) refuses the send, naming the variable; Wasi not called, nothing stored", async () => {
    const orgId = await connectedOrg();
    await addTemplate(orgId, { key: "quote", body: "Hi {{name}}, call {{companyPhone}} today.", metaTemplateName: "quote_ready", wasiStatus: "approved" });
    await expect(sendWhatsApp({ orgId, phone: PHONE, templateKey: "quote", vars: { name: "Ravi", companyPhone: "  " } })).rejects.toMatchObject({ status: 400, message: expect.stringContaining("{{companyPhone}}") });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await db.whatsAppMessage.count({ where: { organizationId: orgId } })).toBe(0);
  });

  it("W4 AC1: a template without an approved name is sent as text with the rendered body", async () => {
    const orgId = await connectedOrg();
    await addTemplate(orgId, { key: "hello", body: "Hello {{name}}" });
    await sendWhatsApp({ orgId, phone: PHONE, templateKey: "hello", vars: { name: "Asha" } });
    expect(sent().body).toEqual({ to: PHONE, type: "text", body: "Hello Asha" });
  });

  it("W4 AC1: reply buttons → {to, type:interactive, body, buttons:[{id,title}]}, at most 3, title ≤ 20, body ≤ 1024", async () => {
    const orgId = await connectedOrg();
    const longBody = "x".repeat(1100);
    const r = await sendWhatsApp({ orgId, phone: PHONE, body: longBody, buttons: ["Yes", " ", "Call me back tomorrow please", "Later", "Fourth"] });

    expect(sent().body).toEqual({
      to: PHONE,
      type: "interactive",
      body: "x".repeat(1024),
      buttons: [
        { id: "b0", title: "Yes" },
        { id: "b1", title: "Call me back tomorro" },
        { id: "b2", title: "Later" },
      ],
    });
    // The stored / wa.me text lists the options so they also work as plain text.
    expect((await stored(r.id)).body).toBe(`${longBody}\n\n1. Yes\n2. Call me back tomorrow please\n3. Later`);
  });

  it("W4 AC1: button titles are cut by character (no split emoji) and never duplicated", async () => {
    const orgId = await connectedOrg();
    const emoji = "Book a site visit 🌞🌞"; // 18 letters + 2 emoji = 20 characters, 22 UTF-16 units
    await sendWhatsApp({ orgId, phone: PHONE, body: "Pick one", buttons: [emoji, "Call me back tomorrow please", "Call me back tomorrow evening"] });
    expect((sent().body as { buttons: unknown }).buttons).toEqual([
      { id: "b0", title: emoji },
      { id: "b1", title: "Call me back tomorro" },
    ]);
  });

  it("W4 AC1: an empty message is refused before anything is stored or sent", async () => {
    const orgId = await connectedOrg();
    await expect(sendWhatsApp({ orgId, phone: PHONE, body: "   " })).rejects.toThrow(/empty/);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await db.whatsAppMessage.count()).toBe(0);
  });
});

describe("W4 AC2: 202 pending → QUEUED with Wasi's id, never resent", () => {
  it("W4 AC2: 202 {status:pending, queued:true, id} → QUEUED, wasiMessageId stored, one call", async () => {
    const orgId = await connectedOrg();
    stubFetch({ status: 202, body: { status: "pending", queued: true, id: "msg_9" } });
    const r = await sendWhatsApp({ orgId, phone: PHONE, body: "Hi" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(r.status).toBe("QUEUED");
    expect(r.waLink).toContain("wa.me");
    expect(await stored(r.id)).toMatchObject({ status: "QUEUED", wasiMessageId: "msg_9", providerId: null, error: null });
  });

  it("W4 AC2: 202 without an id is still QUEUED and not resent", async () => {
    const orgId = await connectedOrg();
    stubFetch({ status: 202, body: { status: "pending", queued: true } });
    const r = await sendWhatsApp({ orgId, phone: PHONE, body: "Hi" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await stored(r.id)).toMatchObject({ status: "QUEUED", wasiMessageId: null });
  });
});

describe("W4 AC3: Wasi errors map to clear results and org states; every result keeps the wa.me link", () => {
  it("W4 AC3: 401 → FAILED 'reconnect', org flips to reconnect_needed, and the next send doesn't call Wasi", async () => {
    const orgId = await connectedOrg();
    stubFetch(wasiError(401, "invalid_api_key", "Invalid API key"));
    const r = await sendWhatsApp({ orgId, phone: PHONE, body: "Hi" });

    expect(r).toMatchObject({ status: "FAILED", waLink: `https://wa.me/${PHONE}?text=Hi` });
    expect(r.error).toMatch(RECONNECT);
    expect(await orgStatus(orgId)).toBe("reconnect_needed");
    expect((await stored(r.id)).error).toMatch(RECONNECT);

    const again = await sendWhatsApp({ orgId, phone: PHONE, body: "Hi again" });
    expect(again.status).toBe("FAILED");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("W4 AC3: 402 → FAILED 'needs payment', org flips to payment_needed", async () => {
    const orgId = await connectedOrg();
    stubFetch(wasiError(402, "subscription_suspended", "Subscription suspended"));
    const r = await sendWhatsApp({ orgId, phone: PHONE, body: "Hi" });
    expect(r.status).toBe("FAILED");
    expect(r.error).toMatch(PAYMENT);
    expect(r.waLink).toContain("wa.me");
    expect(await orgStatus(orgId)).toBe("payment_needed");
  });

  it("W4 AC3: 409 whatsapp_not_connected → reconnect_needed", async () => {
    const orgId = await connectedOrg();
    stubFetch(wasiError(409, "whatsapp_not_connected", "No WhatsApp number connected"));
    const r = await sendWhatsApp({ orgId, phone: PHONE, body: "Hi" });
    expect(r.error).toMatch(RECONNECT);
    expect(await orgStatus(orgId)).toBe("reconnect_needed");
  });

  it("W4 AC3: 409 session_window_closed → the 24-hour-window explanation; connection unchanged", async () => {
    const orgId = await connectedOrg();
    stubFetch(wasiError(409, "session_window_closed", "Session window closed"));
    const r = await sendWhatsApp({ orgId, phone: PHONE, body: "Hi" });
    expect(r).toMatchObject({ status: "FAILED", error: "Outside the 24-hour window. Please use an approved Meta template for this message." });
    expect(r.waLink).toContain("wa.me");
    expect(await orgStatus(orgId)).toBe("connected");
  });

  it.each([
    [400, "invalid_params", "Template params do not match: missing kw"],
    [403, "forbidden", "Recipient opted out"],
    [404, "template_not_found", "Template quote_ready not found"],
    [409, "template_not_approved", "Template is not approved yet"],
    [502, "meta_error", "Meta refused the message (131026)"],
  ])("W4 AC3: %i %s → FAILED with Wasi's message, connection unchanged, no retry", async (status, code, message) => {
    const orgId = await connectedOrg();
    stubFetch(wasiError(status, code, message));
    const r = await sendWhatsApp({ orgId, phone: PHONE, body: "Hi" });
    expect(r).toMatchObject({ status: "FAILED", error: message });
    expect(r.waLink).toContain("wa.me");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await orgStatus(orgId)).toBe("connected");
    expect((await stored(r.id)).error).toBe(message);
  });

  it("W4 AC3: an error without a body still fails with the HTTP status", async () => {
    const orgId = await connectedOrg();
    stubFetch({ status: 500 });
    const r = await sendWhatsApp({ orgId, phone: PHONE, body: "Hi" });
    expect(r).toMatchObject({ status: "FAILED", error: "WhatsApp send failed (HTTP 500)." });
  });

  it("W7 AC4: 429 with Retry-After (seconds, ≤ 10 s) → retried once, then SENT", async () => {
    const orgId = await connectedOrg();
    stubFetch({ ...wasiError(429, "rate_limited", "Too many requests"), headers: { "Retry-After": "1", "X-RateLimit-Reset": String(Math.ceil(Date.now() / 1000) + 3600) } }, ok201("wamid.RETRY"));
    const r = await sendWhatsApp({ orgId, phone: PHONE, body: "Hi" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(r.status).toBe("SENT");
    expect((await stored(r.id)).providerId).toBe("wamid.RETRY");
  });

  it("W4 AC3: 429 with X-RateLimit-Reset as epoch seconds (≤ 10 s away) → retried once", async () => {
    const orgId = await connectedOrg();
    const reset = String(Math.ceil(Date.now() / 1000) + 1);
    stubFetch({ ...wasiError(429, "rate_limited", "Too many requests"), headers: { "X-RateLimit-Reset": reset } }, ok201());
    const r = await sendWhatsApp({ orgId, phone: PHONE, body: "Hi" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(r.status).toBe("SENT");
  });

  it("W4 AC3: 429 twice → FAILED 'busy' after exactly one retry", async () => {
    const orgId = await connectedOrg();
    stubFetch({ ...wasiError(429, "rate_limited", "Too many requests"), headers: { "X-RateLimit-Reset": "0" } });
    const r = await sendWhatsApp({ orgId, phone: PHONE, body: "Hi" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(r).toMatchObject({ status: "FAILED", error: "WhatsApp is busy. Try again shortly." });
    expect(r.waLink).toContain("wa.me");
  });

  it.each([[{ "Retry-After": "60" }], [{ "X-RateLimit-Reset": String(Math.ceil(Date.now() / 1000) + 3600) }], [{}], [{ "X-RateLimit-Reset": "soon" }]])(
    "W4 AC3: 429 with %o (> 10 s or unusable) → FAILED 'busy' without retry",
    async (headers: Record<string, string>) => {
      const orgId = await connectedOrg();
      stubFetch({ ...wasiError(429, "rate_limited", "Too many requests"), headers });
      const r = await sendWhatsApp({ orgId, phone: PHONE, body: "Hi" });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(r).toMatchObject({ status: "FAILED", error: "WhatsApp is busy. Try again shortly." });
      expect(await orgStatus(orgId)).toBe("connected");
    },
  );

  it("W4 AC3: network failure → FAILED 'could not be reached', connection unchanged", async () => {
    const orgId = await connectedOrg();
    fetchMock = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    vi.stubGlobal("fetch", fetchMock);
    const r = await sendWhatsApp({ orgId, phone: PHONE, body: "Hi" });
    expect(r).toMatchObject({ status: "FAILED", error: "The WhatsApp service could not be reached." });
    expect(r.waLink).toContain("wa.me");
    expect(await orgStatus(orgId)).toBe("connected");
  });

  it("W4 AC3: stored key missing → FAILED 'reconnect' and reconnect_needed, Wasi not called", async () => {
    const orgId = await makeOrg({ wasiStatus: "connected" });
    const r = await sendWhatsApp({ orgId, phone: PHONE, body: "Hi" });
    expect(r.status).toBe("FAILED");
    expect(r.error).toMatch(RECONNECT);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await orgStatus(orgId)).toBe("reconnect_needed");
  });

  it("W4 AC3: stored key can't be decrypted (DATA_ENCRYPTION_KEY changed) → FAILED 'reconnect' and reconnect_needed", async () => {
    const orgId = await connectedOrg();
    vi.stubEnv("DATA_ENCRYPTION_KEY", crypto.randomBytes(32).toString("base64"));
    const r = await sendWhatsApp({ orgId, phone: PHONE, body: "Hi" });
    expect(r.error).toMatch(RECONNECT);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await orgStatus(orgId)).toBe("reconnect_needed");
  });

  it.each([
    ["reconnect_needed", RECONNECT],
    ["payment_needed", PAYMENT],
  ])("W4 AC3: org already %s → FAILED with the reason and wa.me link, without calling Wasi", async (wasiStatus, reason) => {
    const orgId = await makeOrg({ wasiStatus, wasiApiKeyEnc: seal(KEY_A) });
    const leadId = (await db.lead.create({ data: { organizationId: orgId, code: "L-1", name: "Ravi", phone: PHONE } })).id;
    const r = await sendWhatsApp({ orgId, phone: PHONE, body: "Hi", leadId });
    expect(r.status).toBe("FAILED");
    expect(r.error).toMatch(reason);
    expect(r.waLink).toBe(`https://wa.me/${PHONE}?text=Hi`);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await orgStatus(orgId)).toBe(wasiStatus);
    // The lead timeline shows the failure and why.
    const act = await db.activity.findFirstOrThrow({ where: { leadId } });
    expect(act.title).toMatch(/failed/);
    expect(act.body).toMatch(reason);
  });
});

describe("W4 AC4: each organisation sends with its own key only", () => {
  it("W4 AC4: org A uses key A and org B uses key B; A's 401 doesn't touch B", async () => {
    const orgA = await connectedOrg(KEY_A);
    const orgB = await connectedOrg(KEY_B);
    stubFetch(ok201("wamid.A", "msg_A"), ok201("wamid.B", "msg_B")); // Meta ids are unique per message
    await sendWhatsApp({ orgId: orgA, phone: PHONE, body: "From A" });
    await sendWhatsApp({ orgId: orgB, phone: PHONE, body: "From B" });
    expect(sent(0).auth).toBe(`Bearer ${KEY_A}`);
    expect(sent(1).auth).toBe(`Bearer ${KEY_B}`);

    stubFetch(wasiError(401, "invalid_api_key", "Invalid API key"));
    await sendWhatsApp({ orgId: orgA, phone: PHONE, body: "Again" });
    expect(sent(0).auth).toBe(`Bearer ${KEY_A}`);
    expect(await orgStatus(orgA)).toBe("reconnect_needed");
    expect(await orgStatus(orgB)).toBe("connected");
  });
});

describe("W4 AC5: no Meta tokens; unconnected organisations stay SIMULATED", () => {
  it("W4 AC5: never connected → SIMULATED with a wa.me link, nothing sent", async () => {
    const orgId = await makeOrg();
    const r = await sendWhatsApp({ orgId, phone: PHONE, body: "Hi" });
    expect(r).toMatchObject({ status: "SIMULATED", waLink: `https://wa.me/${PHONE}?text=Hi` });
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await stored(r.id)).status).toBe("SIMULATED");
  });

  it("W4 AC5: the schema has no Meta token fields and no source file reads them", () => {
    const orgFields = Object.keys(Prisma.OrganizationScalarFieldEnum);
    for (const f of ["waAccessToken", "waPhoneNumberId", "waBusinessId"]) expect(orgFields).not.toContain(f);
    expect(Object.keys(Prisma.WhatsAppMessageScalarFieldEnum)).toContain("wasiMessageId");

    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
    const offenders = walk(path.resolve(__dirname, "../src")).filter((f) => /waAccessToken|waPhoneNumberId|sendViaGraph|verifyMetaSignature/.test(fs.readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
    expect(fs.existsSync(path.resolve(__dirname, "../src/app/api/webhooks/whatsapp"))).toBe(false);
  });
});

describe("W7 AC4: ≤ 5 Wasi sends a second per organisation (Wasi's limit is per tenant key)", () => {
  it("W7 AC4: 6 concurrent sends of one organisation span at least a second (no more than 5 a second)", async () => {
    const orgId = await connectedOrg();
    const times: number[] = [];
    let n = 0;
    fetchMock = vi.fn(async () => {
      times.push(Date.now());
      return new Response(JSON.stringify(ok201(`wamid.P${n}`, `msg_${n++}`).body), { status: 201 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => sendWhatsApp({ orgId, phone: PHONE, body: `Hi ${i}` })));
    expect(results.every((r) => r.status === "SENT")).toBe(true);
    times.sort((a, b) => a - b);
    // Measured at fetch, after a DB read whose time varies, so single gaps jitter; the rate over 6 sends doesn't.
    expect(times[5] - times[0]).toBeGreaterThanOrEqual(950);
  });

  it("W7 AC4: one organisation's burst doesn't delay another organisation's send", async () => {
    const orgA = await connectedOrg(KEY_A);
    const orgB = await connectedOrg(KEY_B);
    const at: Record<string, number[]> = { [KEY_A]: [], [KEY_B]: [] };
    let n = 0;
    fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const key = new Headers(init.headers).get("authorization")!.slice(7);
      at[key].push(Date.now());
      return new Response(JSON.stringify(ok201(`wamid.X${n}`, `msg_x${n++}`).body), { status: 201 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const started = Date.now();
    const burst = Promise.all(Array.from({ length: 5 }, (_, i) => sendWhatsApp({ orgId: orgA, phone: PHONE, body: `A ${i}` })));
    await sendWhatsApp({ orgId: orgB, phone: PHONE, body: "B" });
    expect(at[KEY_B][0] - started).toBeLessThan(150); // not queued behind A's 5 sends (≥ 800 ms)
    await burst;
    expect(at[KEY_A][4] - at[KEY_A][0]).toBeGreaterThanOrEqual(790);
  });
});
