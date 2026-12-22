import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

// wasi-account-links: build-docs/features/wasi-account-links.md AC1–AC5.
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

import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/wasi/account-link/route";
import { db } from "@/lib/db";
import { seal } from "@/lib/secret-box";
import { DEFAULT_SETTINGS } from "@/lib/settings";
import { openWasiLink } from "@/lib/wasi-account-link";

const API_KEY = "wasi_live_KEY123";
const LINK = "https://wasi.test/link/facebook-pages#t=SECRET_TOKEN_abc123";
const ctx = { params: Promise.resolve({}) };
let fetchMock: Mock;
let logs: { mock: { calls: unknown[][] } }[] = [];

const reply = (status: number, body: unknown) => {
  fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
};
const call = (purpose: unknown = "facebook_pages") =>
  POST(new NextRequest("https://crm.test/api/wasi/account-link", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ purpose }) }), ctx);
const org = () => db.organization.findUniqueOrThrow({ where: { id: session.orgId } });
const logged = () => JSON.stringify(logs.flatMap((m) => m.mock.calls));

beforeEach(async () => {
  vi.stubEnv("WASI_URL", "https://wasi.test");
  vi.stubEnv("DATA_ENCRYPTION_KEY", crypto.randomBytes(32).toString("base64"));
  logs = [vi.spyOn(console, "error").mockImplementation(() => {}), vi.spyOn(console, "log").mockImplementation(() => {}), vi.spyOn(console, "warn").mockImplementation(() => {})];
  session.role = "OWNER";
  session.orgId = (
    await db.organization.create({
      data: { name: "Test Solar", slug: `t-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object, wasiApiKeyEnc: seal(API_KEY), wasiStatus: "connected" },
    })
  ).id;
  reply(201, { url: LINK, purpose: "facebook_pages", expires_at: "2026-12-22T12:30:00Z" });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AC1 route asks Wasi for a one-time link", () => {
  it("sends purpose facebook_pages with the tenant's key and returns the url unchanged, fragment kept", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: LINK, expiresAt: "2026-12-22T12:30:00Z" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://wasi.test/api/v1/account/links");
    expect(init.method).toBe("POST");
    expect(init.headers.authorization).toBe(`Bearer ${API_KEY}`);
    expect(JSON.parse(init.body)).toEqual({ purpose: "facebook_pages" });
  });

  it("sends purpose pay for Pay now", async () => {
    reply(201, { url: "https://rzp.test/pay/abc#k=1", purpose: "pay", expires_at: null });
    const res = await call("pay");
    expect((await res.json()).url).toBe("https://rzp.test/pay/abc#k=1");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ purpose: "pay" });
  });

  it("refuses an unknown purpose, a telecaller, and a tenant without WhatsApp, without calling Wasi", async () => {
    expect((await call("anything")).status).toBe(400);
    session.role = "TELECALLER";
    expect((await call()).status).toBe(403);
    session.role = "OWNER";
    await db.organization.update({ where: { id: session.orgId }, data: { wasiApiKeyEnc: null } });
    const res = await call();
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Connect WhatsApp above first/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("AC2 Wasi errors in plain words", () => {
  const err = (code: string) => ({ error: { code, message: "x" } });
  it.each([
    [403, "social_not_enabled", 403, "Facebook leads aren't switched on for this account yet. Contact support."],
    [409, "lead_ads_unavailable", 409, "Connecting Facebook Pages isn't available right now. Try later."],
    [409, "no_plan", 409, "Your WhatsApp account has no plan yet. Contact support."],
  ])("%i %s → its message", async (status, code, want, message) => {
    reply(status, err(code));
    const res = await call();
    expect(res.status).toBe(want);
    expect((await res.json()).error).toBe(message);
    expect((await org()).wasiStatus).toBe("connected");
  });

  it("401 → reconnect message and status reconnect_needed, never a 401 (the client would log the user out)", async () => {
    reply(401, err("invalid_api_key"));
    const res = await call();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/Reconnect WhatsApp/);
    expect((await org()).wasiStatus).toBe("reconnect_needed");
  });

  it("402 → billing message and status payment_needed", async () => {
    reply(402, err("payment_required"));
    const res = await call();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/needs payment/);
    expect((await org()).wasiStatus).toBe("payment_needed");
  });

  it("network failure → Wasi could not be reached", async () => {
    fetchMock = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    vi.stubGlobal("fetch", fetchMock);
    const res = await call();
    expect(res.status).toBe(502);
    expect((await res.json()).error).toBe("Wasi could not be reached. Try again in a few minutes.");
    expect((await org()).wasiStatus).toBe("connected");
  });

  it("a 201 without an https url, or an unknown error, is treated as unreachable", async () => {
    reply(201, { url: "http://wasi.test/link#t=1" });
    expect((await call()).status).toBe(502);
    reply(500, err("internal"));
    expect((await call()).status).toBe(502);
  });
});

describe("AC3 the link is never logged", () => {
  it("success and failure paths log nothing containing the link or token", async () => {
    await call();
    reply(201, { url: "ftp://bad#t=SECRET_TOKEN_abc123" });
    await call();
    reply(500, { url: LINK });
    await call();
    expect(logged()).not.toContain("SECRET_TOKEN_abc123");
    expect(logged()).not.toContain("wasi.test/link");
  });
});

describe("openWasiLink (client)", () => {
  const listeners: Record<string, () => void> = {};
  let tab: { opener: unknown; location: { href: string }; close: Mock } | null;
  beforeEach(() => {
    tab = { opener: {}, location: { href: "about:blank" }, close: vi.fn() };
    vi.stubGlobal("window", {
      open: vi.fn(() => tab),
      addEventListener: vi.fn((t: string, f: () => void) => (listeners[t] = f)),
      removeEventListener: vi.fn((t: string) => delete listeners[t]),
    });
  });

  it("opens the url exactly as returned (fragment kept), cuts opener, and calls onReturn once on focus", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ url: LINK }), { status: 200, headers: { "content-type": "application/json" } })));
    const onReturn = vi.fn();
    await openWasiLink("facebook_pages", onReturn);
    expect(tab!.location.href).toBe(LINK);
    expect(tab!.opener).toBeNull();
    listeners.focus();
    expect(onReturn).toHaveBeenCalledTimes(1);
    expect(listeners.focus).toBeUndefined();
  });

  it("closes the tab and shows the server's message when the route fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "Connecting Facebook Pages isn't available right now. Try later." }), { status: 409, headers: { "content-type": "application/json" } })));
    await expect(openWasiLink("facebook_pages", vi.fn())).rejects.toThrow("Try later");
    expect(tab!.close).toHaveBeenCalled();
    expect(listeners.focus).toBeUndefined();
  });

  it("a blocked pop-up asks to allow pop-ups and creates no link", async () => {
    tab = null;
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    await expect(openWasiLink("pay", vi.fn())).rejects.toThrow(/Allow pop-ups/);
    expect(f).not.toHaveBeenCalled();
  });
});

describe("AC4–AC5 settings card", () => {
  const src = fs.readFileSync(path.resolve(__dirname, "../src/components/settings/settings-panels.tsx"), "utf8");
  const card = src.slice(src.indexOf("function FacebookLeadsCard"), src.indexOf("export function ConnectGoogle"));
  it("Connect Facebook Pages is a button using a one-time link, with no link to Wasi's app", () => {
    expect(card).toContain('openWasiLink("facebook_pages", importNow)');
    expect(card).not.toContain("WASI_APP_URL");
    expect(card).not.toContain("opens Wasi in a new tab");
    expect(card).toContain("full admin of the Page");
  });
  it("Pay now uses a pay link", () => {
    expect(src).toContain('openWasiLink("pay"');
    expect(src).not.toMatch(/href=\{WASI_APP_URL\}[^<]*>\s*Pay now/);
  });
});
