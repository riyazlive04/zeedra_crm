import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

// W6 wasi-leads: build-docs/features/wasi-leads.md AC1–AC3.
// One test fails lead creation once (spying on a Prisma delegate breaks its original method).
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
import { importAllWasiLeads, importWasiLeads } from "@/lib/services/wasi-leads";
import { DEFAULT_SETTINGS } from "@/lib/settings";

const SECRET = "whsec_test_0123456789abcdef";
const API_KEY = "wasi_live_key_abcdef0123456789";
const ROOT = path.resolve(__dirname, "..");
let orgId = "";
let fetchMock: Mock;

const newOrg = async (data: Record<string, unknown> = {}) =>
  (await db.organization.create({ data: { name: "Test Solar", slug: `t-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object, ...data } })).id;
const sign = (raw: string) => `sha256=${crypto.createHmac("sha256", SECRET).update(raw).digest("hex")}`;
const deliver = (body: unknown) => {
  const raw = JSON.stringify(body);
  return POST(new Request(`https://crm.test/api/webhooks/wasi/${orgId}`, { method: "POST", headers: { "content-type": "application/json", "x-wasi-signature-256": sign(raw) }, body: raw }), {
    params: Promise.resolve({ orgId }),
  });
};
/** A lead as Wasi documents it (GET /api/v1/leads item). */
const wasiLead = (n: number, over: Record<string, unknown> = {}) => ({
  id: `8f0c2a4e-0000-4f7a-9a51-${String(n).padStart(12, "0")}`,
  source: "fb_lead_ads",
  leadgen_id: `12345678901234${n}`,
  form_name: "Rooftop solar enquiry",
  ad_name: "Winter offer",
  campaign_name: "Winter",
  name: `Asha Kumar ${n}`,
  phone: `9198765432${String(n).padStart(2, "0")}`,
  email: `asha${n}@example.com`,
  answers: { full_name: `Asha Kumar ${n}`, city: "Vellore", "what_is_your_monthly_electricity_bill?": "₹2,000 - ₹3,000", best_time_to_call: "evening" },
  contact_id: null,
  created_time: "2026-12-10T10:00:00.000Z",
  ...over,
});
const leadEvent = (lead: unknown, enqueuedAt = "2026-12-10T10:00:01.000Z") => ({ event: "lead.received", data: { lead: { ...(lead as object), waba_id: "w1", enqueued_at: enqueuedAt } } });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
/** Wasi's leads API: `pages[since ?? ""]` answers that cursor. A fresh Response per call. */
const servePages = (pages: Record<string, { leads: unknown[]; next_since: string | null }>) =>
  fetchMock.mockImplementation(async (url: string) => {
    const since = new URL(url).searchParams.get("since") ?? "";
    return pages[since] ? json(pages[since]) : json({ error: "bad since" }, 400);
  });
const sinceOf = (call: unknown[]) => new URL(call[0] as string).searchParams.get("since");
const org = () => db.organization.findUniqueOrThrow({ where: { id: orgId } });

beforeEach(async () => {
  vi.stubEnv("DATA_ENCRYPTION_KEY", crypto.randomBytes(32).toString("base64"));
  vi.stubEnv("WASI_URL", "https://wasi.test");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  fetchMock = vi.fn(async () => json({ leads: [], next_since: null }));
  vi.stubGlobal("fetch", fetchMock);
  failNext.createLead = false;
  await db.processedWasiEvent.deleteMany();
  await db.metaLead.deleteMany();
  await db.activity.deleteMany();
  await db.lead.deleteMany();
  await db.organization.deleteMany();
  orgId = await newOrg({ wasiStatus: "connected", wasiWebhookSecretEnc: seal(SECRET), wasiApiKeyEnc: seal(API_KEY) });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("W6 AC1: lead.received creates one lead with the mapped fields; a replay creates nothing", () => {
  it("W6 AC1: a signed lead.received through the webhook route creates one lead with mapped fields", async () => {
    const res = await deliver(leadEvent(wasiLead(1)));
    expect(res.status).toBe(200);
    const lead = await db.lead.findFirstOrThrow({ where: { organizationId: orgId } });
    expect(lead).toMatchObject({ name: "Asha Kumar 1", phone: "919876543201", email: "asha1@example.com", city: "Vellore", monthlyBill: 2500, source: "FACEBOOK", campaign: "Winter" });
    expect(await db.metaLead.findFirstOrThrow({ where: { organizationId: orgId } })).toMatchObject({ leadgenId: `wasi:${wasiLead(1).id}`, leadId: lead.id, error: null, platform: "fb", formName: "Rooftop solar enquiry" });
    const act = await db.activity.findFirstOrThrow({ where: { leadId: lead.id, title: { startsWith: "Facebook lead form" } } });
    expect(act.body).toContain("Best time to call: evening");
    expect(fetchMock).not.toHaveBeenCalled(); // the webhook carries the whole lead
  });

  it("W6 AC1: replaying the delivery, or a redelivery with a different envelope, creates nothing", async () => {
    await deliver(leadEvent(wasiLead(1)));
    const again = await deliver(leadEvent(wasiLead(1)));
    expect(await again.json()).toMatchObject({ duplicate: true });
    expect((await deliver(leadEvent(wasiLead(1), "2026-12-10T11:00:00.000Z"))).status).toBe(200);
    expect(await db.lead.count({ where: { organizationId: orgId } })).toBe(1);
    expect(await db.metaLead.count({ where: { organizationId: orgId } })).toBe(1);
    expect(await db.activity.count({ where: { title: { startsWith: "Facebook lead form" } } })).toBe(1);
  });

  it("W6 AC1: a lead without a phone number is stored with the reason and makes no lead", async () => {
    const res = await deliver(leadEvent(wasiLead(2, { phone: null, answers: { full_name: "No Phone" } })));
    expect(res.status).toBe(200);
    expect(await db.lead.count()).toBe(0);
    expect(await db.metaLead.findFirstOrThrow({ where: { organizationId: orgId } })).toMatchObject({ leadId: null, error: "No valid phone number in the form" });
  });

  it("W6 AC1: the phone and name can come from the form answers; Instagram leads keep their source", async () => {
    await deliver(leadEvent(wasiLead(3, { source: "ig_lead_ads", name: null, phone: null, email: null, answers: { first_name: "Anitha", last_name: "S", phone_number: "+91 98400 12345", email: "not-an-email" } })));
    const lead = await db.lead.findFirstOrThrow({ where: { organizationId: orgId } });
    expect(lead).toMatchObject({ name: "Anitha S", phone: "919840012345", email: null, source: "INSTAGRAM" });
  });

  it("W6 AC1: a malformed lead answers 400 and stores nothing", async () => {
    expect((await deliver({ event: "lead.received", data: { lead: { name: "no id" } } })).status).toBe(400);
    expect(await db.metaLead.count()).toBe(0);
  });

  it("W6 AC1: a processing failure answers 500 and releases the claim, so Wasi's redelivery creates the lead", async () => {
    failNext.createLead = true;
    expect((await deliver(leadEvent(wasiLead(4)))).status).toBe(500);
    expect(await db.metaLead.count()).toBe(0);
    expect((await deliver(leadEvent(wasiLead(4)))).status).toBe(200);
    expect(await db.lead.count()).toBe(1);
  });

  it("W6 AC1: a leadgen_id already recorded by the pre-W6 Lead Ads integration is not imported again", async () => {
    await db.metaLead.create({ data: { organizationId: orgId, leadgenId: "123456789012341", pageId: "104512345678901", submittedAt: new Date(), fields: [] } });
    expect((await deliver(leadEvent(wasiLead(1)))).status).toBe(200);
    expect(await db.lead.count()).toBe(0);
    expect(await db.metaLead.count()).toBe(1);
  });

  it("W6 AC1: a lead without a leadgen_id is recorded under wasi:<id>", async () => {
    await deliver(leadEvent(wasiLead(1, { leadgen_id: null })));
    expect(await db.metaLead.findFirstOrThrow({ where: { organizationId: orgId } })).toMatchObject({ leadgenId: `wasi:${wasiLead(1).id}` });
    expect(await db.lead.count()).toBe(1);
  });

  it("W6 AC1: undocumented shapes are read: numeric ids, epoch created_time, answers as a field list", async () => {
    const res = await deliver(leadEvent(wasiLead(1, { id: 987654, leadgen_id: 1234, created_time: 1765360800, name: null, phone: null, answers: [{ name: "full_name", values: ["Kavya R"] }, { name: "phone_number", values: ["9840012399"] }, { name: "city", value: "Salem" }] })));
    expect(res.status).toBe(200);
    expect(await db.lead.findFirstOrThrow({ where: { organizationId: orgId } })).toMatchObject({ name: "Kavya R", phone: "919840012399", city: "Salem" });
    const row = await db.metaLead.findFirstOrThrow({ where: { organizationId: orgId } });
    expect(row).toMatchObject({ leadgenId: "wasi:987654" });
    expect(row.submittedAt.toISOString()).toBe("2025-12-10T10:00:00.000Z");
  });

  it("W6 AC1: a lead with an id but unreadable fields is recorded with the reason and answered 200", async () => {
    const res = await deliver(leadEvent({ id: "odd-1", phone: { n: 1 }, name: ["x"], answers: "garbage", created_time: { t: 1 } }));
    expect(res.status).toBe(200);
    expect(await db.metaLead.findFirstOrThrow({ where: { organizationId: orgId } })).toMatchObject({ leadgenId: "wasi:odd-1", leadId: null, error: "No valid phone number in the form" });
  });
});

describe("W6 AC1: the webhook copy and the catch-up copy of one submission make one row", () => {
  it.each([
    ["webhook without leadgen_id, then catch-up with it", { leadgen_id: null }, {}],
    ["webhook with leadgen_id, then catch-up without it", {}, { leadgen_id: null }],
  ])("W6 AC1: %s", async (_label, hook, page) => {
    await deliver(leadEvent(wasiLead(1, hook)));
    servePages({ "": { leads: [wasiLead(1, page)], next_since: null } });
    expect(await importWasiLeads(orgId)).toMatchObject({ fetched: 1, created: 0, duplicate: 0 });
    expect(await db.metaLead.count()).toBe(1);
    expect(await db.activity.count({ where: { title: { startsWith: "Facebook lead form" } } })).toBe(1);
  });
});

describe("W6 AC2: backfill pages through next_since until null and stores the cursor", () => {
  it("W6 AC2: pages until next_since is null, creates every lead, stores the last cursor and the import time", async () => {
    servePages({ "": { leads: [wasiLead(1), wasiLead(2)], next_since: "c1" }, c1: { leads: [wasiLead(3)], next_since: "c2" }, c2: { leads: [], next_since: null } });
    const r = await importWasiLeads(orgId);
    expect(r).toEqual({ fetched: 3, created: 3, duplicate: 0, skipped: 0, error: null });
    expect(fetchMock.mock.calls.map(sinceOf)).toEqual([null, "c1", "c2"]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/^https:\/\/wasi\.test\/api\/v1\/leads\?/);
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${API_KEY}`);
    expect(await db.lead.count({ where: { organizationId: orgId, source: "FACEBOOK" } })).toBe(3);
    const o = await org();
    expect(o.wasiLeadsCursor).toBe("c2");
    expect(o.metaLeadsSyncedAt).toBeInstanceOf(Date);

    // The next run resumes from the stored cursor.
    fetchMock.mockClear();
    servePages({ c2: { leads: [wasiLead(5)], next_since: null } });
    expect((await importWasiLeads(orgId)).created).toBe(1);
    expect(fetchMock.mock.calls.map(sinceOf)).toEqual(["c2"]);
  });

  it("W6 AC2: de-duplicates against leads the webhook already created", async () => {
    await deliver(leadEvent(wasiLead(1)));
    servePages({ "": { leads: [wasiLead(1), wasiLead(2)], next_since: null } });
    const r = await importWasiLeads(orgId);
    expect(r).toMatchObject({ fetched: 2, created: 1, error: null });
    expect(await db.lead.count({ where: { organizationId: orgId } })).toBe(2);
    expect(await db.metaLead.count({ where: { organizationId: orgId } })).toBe(2);
  });

  it("W6 AC2: a lead already in the CRM under the same phone is matched, not duplicated", async () => {
    await deliver(leadEvent(wasiLead(1)));
    servePages({ "": { leads: [wasiLead(9, { phone: "919876543201" })], next_since: null } });
    expect(await importWasiLeads(orgId)).toMatchObject({ created: 0, duplicate: 1 });
    expect(await db.lead.count()).toBe(1);
  });

  it.each([
    [401, "reconnect_needed"],
    [402, "payment_needed"],
  ] as const)("W6 AC2: a %i flips the org's Wasi status to %s and keeps the cursor", async (status, flagged) => {
    await db.organization.update({ where: { id: orgId }, data: { wasiLeadsCursor: "c7" } });
    fetchMock.mockImplementation(async () => json({ error: { code: "x" } }, status));
    expect((await importWasiLeads(orgId)).error).toBe(flagged);
    const o = await org();
    expect(o).toMatchObject({ wasiStatus: flagged, wasiLeadsCursor: "c7", metaLeadsSyncedAt: null });
  });

  it("W6 AC2: a network error keeps the cursor of the last page that was imported", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (sinceOf([url]) === "c1") throw new TypeError("fetch failed");
      return json({ leads: [wasiLead(1)], next_since: "c1" });
    });
    const r = await importWasiLeads(orgId);
    expect(r).toMatchObject({ created: 1, error: "unavailable" });
    expect(await org()).toMatchObject({ wasiStatus: "connected", wasiLeadsCursor: "c1", metaLeadsSyncedAt: null });
  });

  it("W6 AC2: lead forms not enabled (403) is reported and changes nothing", async () => {
    fetchMock.mockImplementation(async () => json({ code: "social_not_enabled" }, 403));
    expect((await importWasiLeads(orgId)).error).toBe("not_enabled");
    expect(await org()).toMatchObject({ wasiStatus: "connected", wasiLeadsCursor: null });
  });

  it("W6 AC2: a catch-up item without an id is skipped, the rest are imported and the cursor moves on", async () => {
    servePages({ "": { leads: [{ name: "no id", phone: "9840000000" }, wasiLead(1), { id: 77, answers: { phone_number: "9840000077", full_name: "Numeric Id" } }], next_since: "c1" }, c1: { leads: [], next_since: null } });
    expect(await importWasiLeads(orgId)).toMatchObject({ fetched: 2, created: 2, error: null });
    expect((await org()).wasiLeadsCursor).toBe("c1");
    expect(await db.metaLead.count()).toBe(2);
  });

  it("W6 AC2: past the deadline, an org stops after its first page and the next run resumes from the cursor", async () => {
    servePages({ "": { leads: [wasiLead(1)], next_since: "c1" }, c1: { leads: [wasiLead(2)], next_since: null } });
    expect(await importWasiLeads(orgId, Date.now() - 1)).toMatchObject({ created: 1, error: null });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await org()).wasiLeadsCursor).toBe("c1");
    expect((await importWasiLeads(orgId)).created).toBe(1);
  });

  it("W6 AC2: the scheduler starts no org after the deadline", async () => {
    await newOrg({ wasiStatus: "connected", wasiApiKeyEnc: seal(API_KEY) });
    expect(await importAllWasiLeads(Date.now() - 1)).toEqual({ wasiLeadOrgs: 2, wasiLeadsCreated: 0, wasiLeadsFailed: 0, wasiLeadsDeferred: 2 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("W6 AC2: the scheduler imports for connected orgs only, and one failing org doesn't stop the others", async () => {
    const other = await newOrg({ wasiStatus: "connected", wasiApiKeyEnc: "not-decryptable" });
    await newOrg({ wasiStatus: "reconnect_needed", wasiApiKeyEnc: seal(API_KEY) });
    servePages({ "": { leads: [wasiLead(1)], next_since: null } });
    const r = await importAllWasiLeads();
    expect(r).toEqual({ wasiLeadOrgs: 2, wasiLeadsCreated: 1, wasiLeadsFailed: 1, wasiLeadsDeferred: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await db.organization.findUniqueOrThrow({ where: { id: other } })).wasiStatus).toBe("reconnect_needed");
  });
});

describe("W6 AC3: the CRM holds no Meta Page token and the old Lead Ads routes are gone", () => {
  const read = (p: string) => fs.readFileSync(path.join(ROOT, p), "utf8");
  const sources = (dir: string): string[] =>
    fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []));

  it("W6 AC3: the schema has no Meta Page fields; the migration drops them and keeps MetaLead", () => {
    const schema = read("prisma/schema.prisma");
    expect(schema).not.toMatch(/metaPage(Id|Name|Token)/);
    expect(schema).toMatch(/model MetaLead \{/);
    const sql = read("prisma/migrations/20261221050000_wasi_leads/migration.sql");
    expect(sql).toContain('DROP COLUMN "metaPageToken"');
    expect(sql).not.toMatch(/DROP TABLE "MetaLead"/);
  });

  it("W6 AC3: the Meta Lead Ads webhook, Page connect route and Graph client are gone", () => {
    for (const f of ["src/app/api/webhooks/meta-leads/route.ts", "src/app/api/integrations/meta/route.ts", "src/lib/services/meta-leads.ts"]) expect(fs.existsSync(path.join(ROOT, f)), f).toBe(false);
    const offenders = sources("src").filter((f) => /metaPageToken|connectMetaPage|syncAllMetaLeads|api\/webhooks\/meta-leads|leadgen_forms/.test(read(f)));
    expect(offenders).toEqual([]);
  });
});

// M3 marketing consent from the form (build-docs/features/marketing-consent.md AC6).
describe("M3 AC6: a Facebook form's consent answer is recorded on the lead", () => {
  it("M3 AC6: 'Yes' to a WhatsApp updates question → OPTED_IN, method website_form, the question as the note", async () => {
    await deliver(leadEvent(wasiLead(21, { answers: { full_name: "Meena", "can_we_send_you_updates_on_whatsapp?": "Yes" } })));
    const lead = await db.lead.findFirstOrThrow({ where: { organizationId: orgId, phone: "919876543221" } });
    expect(lead).toMatchObject({ marketingConsent: "OPTED_IN", marketingConsentMethod: "website_form" });
    expect(lead.marketingConsentNote).toMatch(/updates on whatsapp/i);
  });

  it("M3 AC6: 'No' to the question, or no question → consent stays unknown", async () => {
    await deliver(leadEvent(wasiLead(22, { answers: { full_name: "Ravi", "can_we_send_you_updates_on_whatsapp?": "No" } })));
    await deliver(leadEvent(wasiLead(23)));
    const leads = await db.lead.findMany({ where: { organizationId: orgId, phone: { in: ["919876543222", "919876543223"] } } });
    expect(leads).toHaveLength(2);
    for (const l of leads) expect(l.marketingConsent).toBeNull();
  });
});
