import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// W2 wasi-connect: build-docs/features/wasi-connect.md AC1–AC6.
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

import { POST as connectRoute } from "@/app/api/whatsapp/connect/route";
import { POST as disconnectRoute } from "@/app/api/whatsapp/disconnect/route";
import { GET as statusRoute } from "@/app/api/whatsapp/status/route";
import { GET as callbackRoute } from "@/app/api/wasi/callback/route";
import { db } from "@/lib/db";
import { open, seal } from "@/lib/secret-box";
import { DEFAULT_SETTINGS } from "@/lib/settings";

const ENV = {
  WASI_URL: "https://wasi.test",
  WASI_PARTNER_ID: "zeedra",
  WASI_PARTNER_SECRET: "partner-secret-test",
  WASI_REDIRECT_URI: "https://crm.test/api/wasi/callback",
  APP_URL: "https://crm.test",
  DATA_ENCRYPTION_KEY: crypto.randomBytes(32).toString("base64"),
};
const TOKEN = { clientId: "cl_1", apiKey: "wasi_live_KEY123", webhookSecret: "whsec_SECRET456", phoneNumber: "+91 98400 00000", displayName: "Sun Solar", qualityRating: "GREEN" };
const ctx = { params: Promise.resolve({}) };
const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

let orgId = "";
let fetchMock: ReturnType<typeof vi.fn>;
/** Each call gets a fresh Response (a body can be read once). */
const stubFetch = (status: number, body: unknown) => {
  fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
};

beforeEach(async () => {
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  vi.spyOn(console, "error").mockImplementation(() => {});
  stubFetch(200, TOKEN);
  await db.wasiConnectState.deleteMany();
  await db.auditLog.deleteMany();
  await db.organization.deleteMany();
  orgId = session.orgId = (await db.organization.create({ data: { name: "Test Solar", slug: `t-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object } })).id;
  session.role = "OWNER";
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const startConnect = async () => {
  const res = await connectRoute(new Request("https://crm.test/api/whatsapp/connect", { method: "POST" }) as never, ctx);
  return { res, body: (await res.json()) as { url?: string; error?: string } };
};
const callback = (q: Record<string, string>) => callbackRoute(new Request(`https://crm.test/api/wasi/callback?${new URLSearchParams(q)}`));
const stateOf = (url: string) => new URL(url).searchParams.get("state")!;
const org = () => db.organization.findUniqueOrThrow({ where: { id: orgId } });
const tokenCalls = () => fetchMock.mock.calls.filter(([u]) => String(u).endsWith("/api/partner/token")).length;

describe("AC1: Connect returns the Wasi page; state is stored hashed with a 15-minute expiry", () => {
  it("admin gets the Wasi signup URL with partner, exact redirect_uri and a strong state", async () => {
    const { res, body } = await startConnect();
    expect(res.status).toBe(200);
    const url = new URL(body.url!);
    expect(`${url.origin}${url.pathname}`).toBe("https://wasi.test/marketing/signup.html");
    expect(url.searchParams.get("partner")).toBe("zeedra");
    expect(url.searchParams.get("redirect_uri")).toBe(ENV.WASI_REDIRECT_URI);
    const state = stateOf(body.url!);
    expect(Buffer.from(state, "base64url").length).toBeGreaterThanOrEqual(32);

    const rows = await db.wasiConnectState.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(sha256(state)); // the raw state is never stored
    expect(rows[0]).toMatchObject({ organizationId: orgId, userId: "u1" });
    const ttl = rows[0].expiresAt.getTime() - Date.now();
    expect(ttl).toBeGreaterThan(14 * 60_000);
    expect(ttl).toBeLessThanOrEqual(15 * 60_000);
  });

  it("a telecaller gets 403 and no state is created", async () => {
    session.role = "TELECALLER";
    expect((await startConnect()).res.status).toBe(403);
    expect(await db.wasiConnectState.count()).toBe(0);
  });

  it("503 with a clear message when the server isn't configured", async () => {
    vi.stubEnv("WASI_PARTNER_SECRET", "");
    const { res, body } = await startConnect();
    expect(res.status).toBe(503);
    expect(body.error).toMatch(/isn't configured/);
  });
});

describe("AC2: the callback exchanges the code server-side and stores the credentials encrypted", () => {
  it("exact redirect_uri and per-tenant webhook_url; key and secret sealed; shows connected", async () => {
    const state = stateOf((await startConnect()).body.url!);
    const res = await callback({ code: "code-1", state });
    expect(res.status).toBe(200);

    expect(tokenCalls()).toBe(1); // then W5's template sync (GET /api/v1/templates)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://wasi.test/api/partner/token");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      partner: "zeedra",
      secret: ENV.WASI_PARTNER_SECRET,
      code: "code-1",
      redirect_uri: ENV.WASI_REDIRECT_URI,
      webhook_url: `https://crm.test/api/webhooks/wasi/${orgId}`,
    });

    const o = await org();
    expect(o).toMatchObject({ wasiStatus: "connected", wasiClientId: "cl_1", wasiPhoneNumber: TOKEN.phoneNumber, wasiDisplayName: "Sun Solar", wasiQualityRating: "GREEN" });
    expect(o.wasiApiKeyEnc).not.toContain(TOKEN.apiKey);
    expect(o.wasiWebhookSecretEnc).not.toContain(TOKEN.webhookSecret);
    expect(open(o.wasiApiKeyEnc!)).toBe(TOKEN.apiKey);
    expect(open(o.wasiWebhookSecretEnc!)).toBe(TOKEN.webhookSecret);
    expect(await db.auditLog.count({ where: { organizationId: orgId, action: "connect", entity: "whatsapp" } })).toBe(1);

    // The page reports to the Settings tab; it never echoes secrets.
    const html = await res.text();
    expect(html).toContain('"type":"wasi-connect"');
    expect(html).toContain("/settings?tab=integrations&whatsapp=connected");
    expect(html).not.toContain(TOKEN.apiKey);
    expect(html).not.toContain(TOKEN.webhookSecret);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("the Settings view returned to the browser never contains the key or secret", async () => {
    await callback({ code: "c", state: stateOf((await startConnect()).body.url!) });
    stubFetch(200, { connected: true, display_name: "Sun Solar", quality_rating: "GREEN" });
    const text = await (await statusRoute(new Request("https://crm.test/api/whatsapp/status") as never, ctx)).text();
    expect(text).not.toContain("Enc");
    expect(text).not.toContain(TOKEN.apiKey);
    expect(JSON.parse(text)).toMatchObject({ connected: true, wasi: { status: "connected", phoneNumber: TOKEN.phoneNumber } });
  });
});

describe("AC3: bad, expired or reused state is rejected without calling Wasi; access_denied = not connected", () => {
  it("unknown or missing state", async () => {
    expect((await callback({ code: "c", state: "not-a-real-state" })).status).toBe(400);
    expect((await callback({ code: "c" })).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await org()).wasiStatus).toBeNull();
  });

  it("reused state: the second callback is refused and Wasi is called once", async () => {
    const state = stateOf((await startConnect()).body.url!);
    expect((await callback({ code: "c1", state })).status).toBe(200);
    const again = await callback({ code: "c2", state });
    expect(again.status).toBe(400);
    expect(await again.text()).toContain("whatsapp=invalid_state");
    expect(tokenCalls()).toBe(1);
  });

  it("expired state", async () => {
    const state = stateOf((await startConnect()).body.url!);
    await db.wasiConnectState.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    const res = await callback({ code: "c", state });
    expect(await res.text()).toContain("whatsapp=invalid_state");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("access_denied: not connected, Wasi not called, state used up", async () => {
    const state = stateOf((await startConnect()).body.url!);
    const res = await callback({ error: "access_denied", state });
    expect(await res.text()).toContain("whatsapp=denied");
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await org()).wasiStatus).toBeNull();
    expect(await db.wasiConnectState.count()).toBe(0);
  });
});

describe("AC4: exchange errors give the right message and are never retried", () => {
  const cases: [number, unknown, string][] = [
    [400, { error: "invalid_grant" }, "expired_code"],
    [401, { error: "invalid_client" }, "config"],
    [400, { error: "invalid_request" }, "config"],
    [503, { error: "server_error" }, "unavailable"],
    [200, { unexpected: true }, "unavailable"],
  ];
  for (const [status, body, reason] of cases) {
    it(`${status} ${JSON.stringify(body)} → ${reason}, one call, nothing stored`, async () => {
      const state = stateOf((await startConnect()).body.url!);
      stubFetch(status, body);
      const res = await callback({ code: "c", state });
      expect(res.status).toBe(400);
      expect(await res.text()).toContain(`whatsapp=${reason}`);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect((await org()).wasiApiKeyEnc).toBeNull();
    });
  }

  it("network failure → unavailable", async () => {
    const state = stateOf((await startConnect()).body.url!);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    expect(await (await callback({ code: "c", state })).text()).toContain("whatsapp=unavailable");
  });

  it("the partner secret and code are never logged", async () => {
    const state = stateOf((await startConnect()).body.url!);
    stubFetch(401, { error: "invalid_client" });
    await callback({ code: "secret-code-xyz", state });
    const logged = JSON.stringify((console.error as unknown as ReturnType<typeof vi.fn>).mock.calls);
    expect(logged).not.toContain(ENV.WASI_PARTNER_SECRET);
    expect(logged).not.toContain("secret-code-xyz");
  });
});

describe("AC5: the account check flags a cancelled key or an unpaid plan", () => {
  const connected = () => db.organization.update({ where: { id: orgId }, data: { wasiStatus: "connected", wasiApiKeyEnc: seal(TOKEN.apiKey), wasiPhoneNumber: "+91 1" } });
  const status = () => statusRoute(new Request("https://crm.test/api/whatsapp/status") as never, ctx);

  it("401 → reconnect_needed and sending is off", async () => {
    await connected();
    stubFetch(401, { error: { code: "unauthorized", message: "key cancelled" } });
    expect(await (await status()).json()).toMatchObject({ connected: false, wasi: { status: "reconnect_needed" } });
    expect((await org()).wasiStatus).toBe("reconnect_needed");
  });

  it("402 → payment_needed", async () => {
    await connected();
    stubFetch(402, { error: { code: "payment_required", message: "unpaid" } });
    expect((await (await status()).json()).wasi.status).toBe("payment_needed");
  });

  it("200 → connected; name and quality refreshed; called with the tenant's key", async () => {
    await db.organization.update({ where: { id: orgId }, data: { wasiStatus: "payment_needed", wasiApiKeyEnc: seal(TOKEN.apiKey) } });
    stubFetch(200, { client_id: "cl_1", connected: true, display_name: "New Name", quality_rating: "YELLOW" });
    expect(await (await status()).json()).toMatchObject({ connected: true, wasi: { status: "connected", displayName: "New Name", qualityRating: "YELLOW" } });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://wasi.test/api/v1/account");
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN.apiKey}`);
  });

  it("an unreadable stored key → reconnect_needed without calling Wasi", async () => {
    await db.organization.update({ where: { id: orgId }, data: { wasiStatus: "connected", wasiApiKeyEnc: "v1:garbage:x:y" } });
    expect((await (await status()).json()).wasi.status).toBe("reconnect_needed");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("network trouble keeps the stored state", async () => {
    await connected();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    expect((await (await status()).json()).wasi.status).toBe("connected");
  });

  it("never connected: Wasi is not called", async () => {
    expect(await (await status()).json()).toMatchObject({ connected: false, wasi: null });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("AC6: Disconnect wipes the credentials and writes an audit entry", () => {
  it("all Wasi fields cleared, audit written", async () => {
    await callback({ code: "c", state: stateOf((await startConnect()).body.url!) });
    const res = await disconnectRoute(new Request("https://crm.test/api/whatsapp/disconnect", { method: "POST" }) as never, ctx);
    expect(res.status).toBe(200);
    const o = await org();
    for (const k of ["wasiClientId", "wasiApiKeyEnc", "wasiWebhookSecretEnc", "wasiPhoneNumber", "wasiDisplayName", "wasiQualityRating", "wasiStatus", "wasiConnectedAt"] as const) expect(o[k]).toBeNull();
    expect(await db.auditLog.count({ where: { organizationId: orgId, action: "disconnect", entity: "whatsapp" } })).toBe(1);
  });

  it("a telecaller cannot disconnect", async () => {
    session.role = "TELECALLER";
    const res = await disconnectRoute(new Request("https://crm.test/api/whatsapp/disconnect", { method: "POST" }) as never, ctx);
    expect(res.status).toBe(403);
  });
});
