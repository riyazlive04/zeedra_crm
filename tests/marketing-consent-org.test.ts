import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

// M4: build-docs/features/marketing-consent-org.md AC1–AC10 (AC2 and the dialog half of AC7 are checked in the browser).
const session: { orgId: string; userId: string; role: string; email: string; perms?: string[]; imp?: { adminId: string; adminName: string } } = { orgId: "", userId: "", role: "OWNER", email: "old-token@test.in" };
vi.mock("@/lib/auth", async () => {
  const { can } = await import("@/lib/rbac");
  const { ApiError } = await import("@/lib/errors");
  return {
    requireApiSession: async (p?: string) => {
      if (p && !(session.perms?.includes(p) || can(session.role as never, p as never))) throw new ApiError(403, "forbidden");
      return session;
    },
  };
});

import { NextRequest } from "next/server";
import { GET, PUT } from "@/app/api/wasi/marketing-consent/route";
import { db } from "@/lib/db";
import { seal } from "@/lib/secret-box";
import { DEFAULT_SETTINGS } from "@/lib/settings";
import { sendWhatsApp } from "@/lib/whatsapp";

const TEXT = "I confirm that my business only sends…  <b>exact</b> text.";
const consent = (confirmed: boolean, version = "v1") => ({ marketing_consent: { confirmed, confirmed_at: confirmed ? "2026-12-23T10:00:00Z" : null, statement: { version, text: TEXT } } });
const ctx = { params: Promise.resolve({}) };
let fetchMock: Mock;
const reply = (status: number, body: unknown) => {
  fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
};
const get = () => GET(new NextRequest("https://crm.test/api/wasi/marketing-consent"), ctx);
const put = (body: unknown) => PUT(new NextRequest("https://crm.test/api/wasi/marketing-consent", { method: "PUT", body: JSON.stringify(body) }), ctx);
const YES = { confirmed: true, statementVersion: "v1" };
const audits = (orgId = session.orgId) => db.auditLog.findMany({ where: { organizationId: orgId, entity: "marketing_consent" } });
const mkOrg = async (key: string) =>
  (await db.organization.create({ data: { name: "T", slug: `t-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object, wasiApiKeyEnc: seal(key), wasiStatus: "connected" } })).id;

let email = "";
beforeEach(async () => {
  vi.stubEnv("WASI_URL", "https://wasi.test");
  vi.stubEnv("DATA_ENCRYPTION_KEY", crypto.randomBytes(32).toString("base64"));
  vi.spyOn(console, "error").mockImplementation(() => {});
  session.role = "OWNER";
  session.perms = undefined;
  session.imp = undefined;
  session.orgId = await mkOrg("KEY_A");
  email = `owner-${crypto.randomUUID()}@test.in`;
  session.userId = (await db.user.create({ data: { organizationId: session.orgId, name: "Owner", email, role: "OWNER", passwordHash: "x" } })).id;
  reply(200, consent(false));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("M4 read", () => {
  it("AC1: returns Wasi's live state and the exact statement", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ confirmed: false, confirmedAt: null, statement: { version: "v1", text: TEXT }, refusal: null });
    expect(fetchMock.mock.calls[0][0]).toBe("https://wasi.test/api/v1/account");
    reply(200, consent(true));
    expect(await (await get()).json()).toMatchObject({ confirmed: true, confirmedAt: "2026-12-23T10:00:00Z" });
  });

  it.each([
    ["no marketing_consent", { connected: true }],
    ["confirmed is not a boolean", { marketing_consent: { ...consent(true).marketing_consent, confirmed: "true" } }],
    ["no statement", { marketing_consent: { confirmed: true, confirmed_at: null } }],
    ["empty statement", { marketing_consent: { confirmed: true, confirmed_at: null, statement: { version: "v1", text: " " } } }],
  ])("AC8: %s → an error, never confirmed", async (_n, body) => {
    reply(200, body);
    const res = await get();
    expect(res.status).toBe(502);
    expect(await res.json()).not.toHaveProperty("confirmed");
  });
});

describe("M4 change", () => {
  it("AC3: confirm sends the user's current email and the shown version, and is audited", async () => {
    reply(200, consent(true));
    const res = await put({ ...YES, confirmed_by: "someone@else.in", confirmedBy: "someone@else.in" });
    expect(res.status).toBe(200);
    expect((await res.json()).confirmed).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect([url, init.method]).toEqual(["https://wasi.test/api/v1/account/marketing-consent", "PUT"]);
    expect(JSON.parse(init.body)).toEqual({ confirmed: true, confirmed_by: email, statement_version: "v1" });
    expect(await audits()).toMatchObject([{ userId: session.userId, action: "confirm", meta: { by: email, statementVersion: "v1" } }]);
  });

  it("AC4: withdraw sends confirmed false, and is audited", async () => {
    const res = await put({ confirmed: false });
    expect((await res.json()).confirmed).toBe(false);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ confirmed: false, confirmed_by: email });
    expect(await audits()).toMatchObject([{ userId: session.userId, action: "withdraw", meta: { by: email } }]);
  });

  it("AC3: an admin may confirm", async () => {
    session.role = "ADMIN";
    reply(200, consent(true));
    expect((await put(YES)).status).toBe(200);
  });

  it("AC5: another role that was given Settings can read but not change; Wasi isn't called", async () => {
    session.role = "SALES_MANAGER";
    session.perms = ["settings:manage"];
    expect((await (await get()).json()).refusal).toMatch(/owner or admin/);
    fetchMock.mockClear();
    for (const b of [YES, { confirmed: false }]) expect((await put(b)).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await audits()).toEqual([]);
  });

  it("AC5: a role without Settings can't read it either", async () => {
    session.role = "TELECALLER";
    expect((await get()).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("AC6: a View as session can't change it; Wasi isn't called", async () => {
    session.imp = { adminId: "a", adminName: "Support" };
    expect((await (await get()).json()).refusal).toMatch(/viewing as/);
    fetchMock.mockClear();
    for (const b of [YES, { confirmed: false }]) expect((await put(b)).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([[{}], [{ confirmed: true }], [{ confirmed: true, statementVersion: "" }], [{ confirmed: "true", statementVersion: "v1" }]])("bad input %j → 400, Wasi isn't called", async (b) => {
    expect((await put(b)).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [409, "statement_outdated", 409, /wording has changed/],
    [403, "partner_key_required", 409, /Reconnect WhatsApp/],
    [400, "validation_failed", 502, /could not be reached/],
    [500, "internal", 502, /could not be reached/],
  ])("AC7/AC8: %i %s → a clear error, sent once, not audited", async (status, code, want, msg) => {
    reply(status, { error: { code, message: "x" } });
    const res = await put(YES);
    expect(res.status).toBe(want);
    expect((await res.json()).error).toMatch(msg);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await audits()).toEqual([]);
  });

  it.each([[401, "reconnect_needed"], [402, "payment_needed"]])("AC8: %i flags the connection and never answers 401", async (status, flag) => {
    reply(status, { error: { code: "x" } });
    expect((await put(YES)).status).toBe(409);
    expect((await db.organization.findUniqueOrThrow({ where: { id: session.orgId } })).wasiStatus).toBe(flag);
  });

  it("AC8: Wasi unreachable → 502, connection status kept", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    expect((await put(YES)).status).toBe(502);
    expect((await db.organization.findUniqueOrThrow({ where: { id: session.orgId } })).wasiStatus).toBe("connected");
  });

  it("AC8: accepted by Wasi but the answer is unreadable → error shown, still audited", async () => {
    reply(200, {});
    expect((await put(YES)).status).toBe(502);
    expect(await audits()).toHaveLength(1);
  });

  it("AC10: only this organisation's key is used, and only its audit log is written", async () => {
    const other = await mkOrg("KEY_B");
    reply(200, consent(true));
    await put(YES);
    expect(fetchMock.mock.calls.map((c) => c[1].headers.authorization)).toEqual(["Bearer KEY_A"]);
    expect(await audits(other)).toEqual([]);
  });
});

describe("M4 texts", () => {
  it("AC9: consent_required names the Zeedra page, not Wasi's", async () => {
    reply(409, { error: { code: "consent_required" } });
    const r = await sendWhatsApp({ orgId: session.orgId, phone: "919876543210", body: "hi" });
    expect(r.error).toContain("Settings → Integrations");
    expect(r.error).not.toContain("Wasi");
  });
  it("AC1: the statement isn't hardcoded in the UI", () => {
    const src = fs.readFileSync(path.resolve(__dirname, "../src/components/settings/marketing-consent-row.tsx"), "utf8");
    expect(src).toContain("{state?.statement.text}");
    expect(src).not.toMatch(/I confirm that/);
  });
});
