import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { db } from "@/lib/db";
import { can } from "@/lib/rbac";
import { seal } from "@/lib/secret-box";
import { importAllWasiLeads } from "@/lib/services/wasi-leads";
import { DEFAULT_SETTINGS } from "@/lib/settings";
import { wasiPlanNotice, whatsappView } from "@/lib/wa-connection";
import { refreshAccount, refreshWasiAccounts } from "@/lib/wasi";

// wasi-plan-expiry: build-docs/features/wasi-plan-expiry.md AC1–AC5.
let orgId = "";
let fetchMock: Mock;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const account = (over: Record<string, unknown> = {}) => ({ connected: true, display_name: "KL Solar", quality_rating: "GREEN", ...over });
const org = () => db.organization.findUniqueOrThrow({ where: { id: orgId } });

beforeEach(async () => {
  vi.stubEnv("WASI_URL", "https://wasi.test");
  vi.stubEnv("APP_TIMEZONE", "Asia/Kolkata");
  vi.stubEnv("DATA_ENCRYPTION_KEY", crypto.randomBytes(32).toString("base64"));
  vi.spyOn(console, "error").mockImplementation(() => {});
  await db.organization.updateMany({ data: { wasiStatus: null } }); // only this test's tenant is checked
  orgId = (
    await db.organization.create({
      data: { name: "KL Solar", slug: `t-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object, wasiApiKeyEnc: seal("wasi_live_KEY"), wasiStatus: "connected" },
    })
  ).id;
  fetchMock = vi.fn(async () => json(account({ trial_ends_at: "2026-12-29T06:24:00Z" })));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AC1 refreshAccount stores Wasi's plan dates", () => {
  it("stores trial_ends_at and paid_until", async () => {
    await refreshAccount(orgId);
    expect((await org()).wasiTrialEndsAt?.toISOString()).toBe("2026-12-29T06:24:00.000Z");
    fetchMock.mockImplementation(async () => json(account({ trial_ends_at: null, paid_until: "2027-01-29T06:24:00Z" })));
    await refreshAccount(orgId);
    const o = await org();
    expect(o.wasiTrialEndsAt).toBeNull();
    expect(o.wasiPaidUntil?.toISOString()).toBe("2027-01-29T06:24:00.000Z");
  });

  it("a missing field leaves the stored date; an unreadable one becomes null", async () => {
    await refreshAccount(orgId);
    fetchMock.mockImplementation(async () => json(account({ paid_until: "not a date" })));
    await refreshAccount(orgId);
    const o = await org();
    expect(o.wasiTrialEndsAt?.toISOString()).toBe("2026-12-29T06:24:00.000Z");
    expect(o.wasiPaidUntil).toBeNull();
  });
});

describe("AC2 the scheduler unblocks a tenant who has paid", () => {
  it("payment_needed becomes connected once Wasi answers 200, and the lead catch-up then includes the tenant", async () => {
    await db.organization.update({ where: { id: orgId }, data: { wasiStatus: "payment_needed" } });
    fetchMock.mockImplementation(async (url: string) => (url.includes("/api/v1/leads") ? json({ leads: [], next_since: null }) : json(account({ paid_until: "2027-01-29T06:24:00Z" }))));
    expect(await refreshWasiAccounts(Date.now() + 30_000)).toEqual({ wasiAccountsChecked: 1, wasiAccountsDeferred: 0 });
    expect((await org()).wasiStatus).toBe("connected");
    await importAllWasiLeads();
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/api/v1/leads"))).toBe(true);
  });

  it("still 402 → stays payment_needed; network trouble changes nothing; a passed deadline defers", async () => {
    await db.organization.update({ where: { id: orgId }, data: { wasiStatus: "payment_needed" } });
    fetchMock.mockImplementation(async () => json({ error: { code: "payment_required", message: "x" } }, 402));
    await refreshWasiAccounts(Date.now() + 30_000);
    expect((await org()).wasiStatus).toBe("payment_needed");
    fetchMock.mockImplementation(async () => {
      throw new TypeError("fetch failed");
    });
    await refreshWasiAccounts(Date.now() + 30_000);
    expect((await org()).wasiStatus).toBe("payment_needed");
    expect(await refreshWasiAccounts(Date.now() - 1)).toEqual({ wasiAccountsChecked: 0, wasiAccountsDeferred: 1 });
  });

  it("checks blocked tenants first and skips reconnect_needed ones", async () => {
    const blocked = (await db.organization.create({ data: { name: "B", slug: `t-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object, wasiApiKeyEnc: seal("k2"), wasiStatus: "payment_needed" } })).id;
    await db.organization.create({ data: { name: "C", slug: `t-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object, wasiApiKeyEnc: seal("k3"), wasiStatus: "reconnect_needed" } });
    const keys: string[] = [];
    fetchMock.mockImplementation(async (_u: string, init: { headers: Record<string, string> }) => (keys.push(init.headers.authorization), json(account())));
    await refreshWasiAccounts(Date.now() + 30_000);
    expect(keys).toEqual(["Bearer k2", "Bearer wasi_live_KEY"]);
    expect((await db.organization.findUniqueOrThrow({ where: { id: blocked } })).wasiStatus).toBe("connected");
  });
});

describe("AC3 notice text", () => {
  const now = new Date("2026-12-27T06:24:00Z");
  const o = (over: Partial<Parameters<typeof wasiPlanNotice>[0]>) => ({ wasiStatus: "connected", wasiTrialEndsAt: null, wasiPaidUntil: null, ...over });
  beforeEach(() => vi.stubEnv("APP_TIMEZONE", "Asia/Kolkata"));

  it("trial ending within 3 days, in IST", () => {
    const n = wasiPlanNotice(o({ wasiTrialEndsAt: new Date("2026-12-29T06:24:00Z") }), now);
    expect(n?.tone).toBe("ending");
    expect(n?.text).toMatch(/^Your WhatsApp trial ends on 29 Dec 2026, 11:54 am\. Pay to keep sending and receiving WhatsApp messages\.$/i);
  });
  it("plan ending, and a date already past", () => {
    expect(wasiPlanNotice(o({ wasiPaidUntil: new Date("2026-12-28T00:00:00Z") }), now)?.text).toMatch(/^Your WhatsApp plan ends on /);
    expect(wasiPlanNotice(o({ wasiPaidUntil: new Date("2026-12-26T00:00:00Z") }), now)?.text).toMatch(/^Your WhatsApp plan ended on /);
  });
  it("more than 3 days away, no dates (offline billing), or never connected → none", () => {
    expect(wasiPlanNotice(o({ wasiTrialEndsAt: new Date("2026-12-31T00:00:00Z") }), now)).toBeNull();
    expect(wasiPlanNotice(o({}), now)).toBeNull();
    expect(wasiPlanNotice(o({ wasiStatus: null }), now)).toBeNull();
    expect(wasiPlanNotice(o({ wasiStatus: "reconnect_needed", wasiTrialEndsAt: now }), now)).toBeNull();
  });
  it("payment_needed → sending paused, leads still arrive (AC5: never says leads are lost)", () => {
    const n = wasiPlanNotice(o({ wasiStatus: "payment_needed" }), now);
    expect(n).toEqual({ tone: "expired", text: "WhatsApp sending is paused until payment. Facebook leads still arrive." });
    expect(n?.text).not.toMatch(/lost/i);
  });
  it("the Settings view carries the notice", async () => {
    await db.organization.update({ where: { id: orgId }, data: { wasiStatus: "payment_needed" } });
    expect(whatsappView(await org()).wasi?.planNotice?.tone).toBe("expired");
  });
});

describe("AC4 banner for those who can pay", () => {
  it("OWNER and ADMIN can manage settings; other roles can't", () => {
    expect(can("OWNER" as never, "settings:manage")).toBe(true);
    expect(can("ADMIN" as never, "settings:manage")).toBe(true);
    expect(can("TELECALLER" as never, "settings:manage")).toBe(false);
  });
  it("the layout gates the WhatsApp notice on settings:manage and links to Integrations", () => {
    const src = fs.readFileSync(path.resolve(__dirname, "../src/app/(app)/layout.tsx"), "utf8");
    expect(src).toContain('can(session, "settings:manage") ? wasiPlanNotice(org) : null');
    expect(src).toContain('href: "/settings?tab=integrations"');
  });
});
