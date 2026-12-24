import crypto from "node:crypto";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

// L2: build-docs/features/facebook-pages-past-leads.md AC1–AC6.
const session = vi.hoisted(() => ({ orgId: "", userId: "u1", denied: false }));
vi.mock("@/lib/auth", async (original) => {
  const { ApiError } = await import("@/lib/errors");
  return {
    ...(await original<typeof import("@/lib/auth")>()),
    requireApiSession: async () => {
      if (session.denied) throw new ApiError(403, "Not allowed");
      return session;
    },
  };
});
const fired = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/automation/engine", async (original) => {
  const m = await original<typeof import("@/lib/automation/engine")>();
  return { ...m, fireTrigger: ((trigger, ctx) => (fired.push(trigger), m.fireTrigger(trigger, ctx))) as typeof m.fireTrigger };
});

import { GET, POST } from "@/app/api/integrations/facebook-pages/route";
import { FacebookPages, type PagesState } from "@/components/settings/facebook-pages";
import { runScheduledAutomations } from "@/lib/automation/engine";
import { db } from "@/lib/db";
import { seal } from "@/lib/secret-box";
import { importWasiLeads, ingestWasiLead, parseWasiLead } from "@/lib/services/wasi-leads";
import type { ConnectedPage } from "@/lib/services/wasi-pages";
import { DEFAULT_SETTINGS } from "@/lib/settings";

Object.assign(globalThis, { React }); // classic JSX in Vitest
let fetchMock: Mock;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const wasiPage = (over: Record<string, unknown> = {}) => ({ page_id: "112233", name: "KL Solar", enabled: true, subscribed: true, last_error: null, connected_at: "2026-12-20T10:00:00Z", import: null, ...over });
const ctx = { params: Promise.resolve({}) } as never;
const get = () => GET(new Request("https://crm.test/x") as never, ctx);
const post = (body: unknown) => POST(new Request("https://crm.test/x", { method: "POST", body: JSON.stringify(body) }) as never, ctx);
const lead = (n: number, over: Record<string, unknown> = {}) => ({ id: `l${n}`, source: "fb_lead_ads", leadgen_id: `g${n}`, page_id: "112233", name: `Asha ${n}`, phone: `9198765400${String(n).padStart(2, "0")}`, answers: {}, created_time: "2026-10-20T10:00:00Z", created_at: "2026-12-25T10:00:00Z", ...over });
const live = { created_time: "2026-12-25T09:59:58Z" };

beforeEach(async () => {
  vi.stubEnv("DATA_ENCRYPTION_KEY", crypto.randomBytes(32).toString("base64"));
  vi.stubEnv("WASI_URL", "https://wasi.test");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  fetchMock = vi.fn(async () => json({ pages: [wasiPage()] }));
  vi.stubGlobal("fetch", fetchMock);
  await db.metaLead.deleteMany();
  await db.activity.deleteMany();
  await db.lead.deleteMany();
  await db.organization.deleteMany();
  session.denied = false;
  session.orgId = (await db.organization.create({ data: { name: "Test Solar", slug: `t-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object, wasiStatus: "connected", wasiApiKeyEnc: seal("tenant-key") } })).id;
  fired.length = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("L2 AC1–AC2: the Pages list", () => {
  it("L2 AC1/AC5: returns name and state using the tenant's own key; no token passes through", async () => {
    fetchMock.mockImplementation(async () => json({ pages: [wasiPage({ access_token: "leak" }), wasiPage({ page_id: "2", subscribed: false, last_error: "Session expired" }), wasiPage({ page_id: "3", enabled: false })] }));
    const text = await (await get()).text();
    expect(text).not.toContain("leak");
    expect(JSON.parse(text).pages.map((p: ConnectedPage) => [p.pageId, p.name, p.state, p.error])).toEqual([["112233", "KL Solar", "connected", null], ["2", "KL Solar", "reconnect", "Session expired"], ["3", "KL Solar", "paused", null]]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://wasi.test/api/v1/pages");
    expect(init.headers.authorization).toBe("Bearer tenant-key");
  });

  it.each([
    ["Wasi without the endpoint (404)", () => json({ error: { code: "not_found" } }, 404), 502],
    ["an unexpected answer", () => json({ nope: 1 }), 502],
    ["a network failure", () => { throw new TypeError("fetch failed"); }, 502],
    ["an unpaid plan", () => json({}, 402), 409],
    ["a cancelled key", () => json({}, 401), 409],
  ])("L2 AC2: %s is an error, never an empty list", async (_l, answer, status) => {
    fetchMock.mockImplementation(async () => answer());
    const res = await get();
    expect(res.status).toBe(status);
    expect((await res.json()).pages).toBeUndefined();
  });

  it("L2 AC5: needs settings permission and a connected account; neither case calls Wasi", async () => {
    session.denied = true;
    expect((await get()).status).toBe(403);
    expect((await post({ pageId: "112233" })).status).toBe(403);
    session.denied = false;
    await db.organization.update({ where: { id: session.orgId }, data: { wasiApiKeyEnc: null } });
    expect((await get()).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("L2 AC3/AC6: starting a pull", () => {
  it.each([
    [202, { page: {} }, 200],
    [409, { error: { code: "import_running" } }, 200],
    [404, { error: { code: "page_not_found" } }, 404],
    [404, { error: { code: "not_found" } }, 502],
    [500, {}, 502],
  ])("L2 AC6: Wasi %i %j answers %i", async (status, body, expected) => {
    fetchMock.mockImplementation(async () => json(body, status));
    expect((await post({ pageId: "112233" })).status).toBe(expected);
    expect(fetchMock.mock.calls[0][0]).toBe("https://wasi.test/api/v1/pages/112233/import-leads");
  });

  it("L2 AC5: a Page id that isn't digits is refused before Wasi", async () => {
    expect((await post({ pageId: "../account" })).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("L2 AC3–AC4: past leads come in quietly", () => {
  const rule = (trigger: string) =>
    db.automationRule.create({ data: { organizationId: session.orgId, name: trigger, trigger: trigger as never, conditions: [], actions: [{ type: "ADD_NOTE", note: "auto" }] as never, delayMinutes: 0, active: true } });

  it("L2 AC3/AC4: a past lead is added with no trigger; a live lead still fires LEAD_CREATED; a second run adds 0", async () => {
    fetchMock.mockImplementation(async () => json({ leads: [lead(1, { answers: { monthly_bill: "5000", do_you_own_the_house: "yes" } })], next_since: null }));
    expect(await importWasiLeads(session.orgId)).toMatchObject({ fetched: 1, created: 1, error: null });
    expect(fired).toEqual([]);
    expect(await db.lead.findFirstOrThrow()).toMatchObject({ pastLead: true, monthlyBill: 5000, lastContactAt: null });
    expect(await importWasiLeads(session.orgId)).toMatchObject({ fetched: 1, created: 0 });
    await ingestWasiLead(session.orgId, parseWasiLead(lead(2, live))!);
    expect(fired).toContain("LEAD_CREATED");
    expect(await db.lead.findFirstOrThrow({ where: { phone: "919876540002" } })).toMatchObject({ pastLead: false });
  });

  it("L2 AC4: exactly 24 h late is still live, later is past; without both times it's live", async () => {
    const past = async (n: number, over: Record<string, unknown>) => {
      await ingestWasiLead(session.orgId, parseWasiLead(lead(n, over))!);
      return (await db.lead.findFirstOrThrow({ where: { phone: `9198765400${String(n).padStart(2, "0")}` } })).pastLead;
    };
    expect(await past(1, { created_time: "2026-12-24T10:00:00Z" })).toBe(false);
    expect(await past(2, { created_time: "2026-12-24T09:59:59Z" })).toBe(true);
    expect(await past(3, { created_time: null })).toBe(false);
    expect(await past(4, { created_at: undefined })).toBe(false);
  });

  it("L2 AC4: a NO_RESPONSE rule skips a past lead until it has been contacted", async () => {
    const r = await rule("NO_RESPONSE");
    await ingestWasiLead(session.orgId, parseWasiLead(lead(1))!);
    await ingestWasiLead(session.orgId, parseWasiLead(lead(2, live))!);
    const later = new Date(Date.now() + 3600_000);
    await runScheduledAutomations(later);
    const nudged = async () => (await db.automationRun.findMany({ where: { ruleId: r.id } })).map((x) => x.refKey.split(":")[1]);
    const id = async (phone: string) => (await db.lead.findFirstOrThrow({ where: { phone } })).id;
    expect(await nudged()).toEqual([await id("919876540002")]);
    await db.lead.update({ where: { id: await id("919876540001") }, data: { lastContactAt: new Date() } });
    await runScheduledAutomations(later);
    expect(await nudged()).toContain(await id("919876540001"));
  });

  it("L2 AC4: an old form's 'yes' never switches back on consent the team switched off", async () => {
    await ingestWasiLead(session.orgId, parseWasiLead(lead(1, live))!);
    await db.lead.updateMany({ data: { marketingConsent: "OPTED_OUT" } });
    await ingestWasiLead(session.orgId, parseWasiLead(lead(9, { phone: "919876540001", answers: { "can_we_send_you_updates_on_whatsapp?": "Yes" } }))!);
    expect((await db.lead.findFirstOrThrow()).marketingConsent).toBe("OPTED_OUT");
  });

  it("L2 AC4: each assignee gets one notification per run, not one per lead", async () => {
    const user = await db.user.create({ data: { organizationId: session.orgId, name: "Ravi", email: `${crypto.randomUUID()}@t.test`, passwordHash: "x", role: "FIELD_SALES" } });
    fetchMock.mockImplementation(async () => json({ leads: [lead(1), lead(2), lead(3)], next_since: null }));
    await importWasiLeads(session.orgId);
    const mine = await db.lead.count({ where: { assignedToId: user.id } });
    const notes = await db.notification.findMany({ where: { userId: user.id } });
    expect(mine).toBe(3);
    expect(notes.map((x) => x.title)).toEqual(["3 past leads assigned to you"]);
  });

  it("L2 AC3: a run cut short by its deadline says there is more", async () => {
    fetchMock.mockImplementation(async (url: string) => json(url.includes("since=") ? { leads: [lead(2)], next_since: null } : { leads: [lead(1)], next_since: "c1" }));
    expect((await importWasiLeads(session.orgId, Date.now() - 1)).more).toBe(true);
    expect((await importWasiLeads(session.orgId)).more).toBeUndefined();
    expect(await db.lead.count()).toBe(2);
  });
});

describe("L2 AC1/AC2/AC6: what the card says", () => {
  const p = (over: Partial<ConnectedPage> = {}): ConnectedPage => ({ pageId: "1", name: "KL Solar", state: "connected", error: null, pull: null, ...over });
  const render = (state: PagesState) => renderToStaticMarkup(createElement(FacebookPages, { state, starting: null, onPull() {}, onRetry() {} }));
  const ready = (...pages: ConnectedPage[]) => render({ status: "ready", pages });

  it("L2 AC1: a connected Page with no leads shows its name, Connected and Pull past leads", () => {
    const html = ready(p());
    for (const t of ["KL Solar", "Connected</span>", "Pull past leads"]) expect(html).toContain(t);
  });
  it("L2 AC2: not connected, needs reconnecting and couldn't check are told apart", () => {
    expect(ready()).toContain("Not connected.");
    const again = ready(p({ state: "reconnect", error: "Session expired" }));
    expect(again).toContain("Needs reconnecting");
    expect(again).toContain("Session expired");
    expect(again).not.toContain("Pull past leads");
    const failed = render({ status: "error", message: "Wasi could not be reached." });
    expect(failed).toContain("Couldn&#x27;t check your Pages.");
    expect(failed).not.toContain("Not connected");
  });
  it("L2 AC6: a running pull can't be started twice; a failed one shows its reason", () => {
    const html = ready(p({ pull: { status: "running", imported: 25, error: null, at: null } }));
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>.*Pulling past leads/);
    expect(html).toContain("25 found so far");
    expect(ready(p({ pull: { status: "failed", imported: 0, error: "Missing permission", at: null } }))).toContain("Missing permission");
  });
});
