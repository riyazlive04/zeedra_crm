import crypto from "node:crypto";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));
vi.mock("@/components/toast", () => ({ useToast: () => ({ success() {}, error() {} }) }));

import { FacebookLeadsCard, type FacebookLeadsState } from "@/components/settings/settings-panels";
import { db } from "@/lib/db";
import { ingestWasiLead, leadPages, parseWasiLead } from "@/lib/services/wasi-leads";
import { DEFAULT_SETTINGS } from "@/lib/settings";

// Vitest compiles the component's JSX in classic mode (React.createElement); Next uses the automatic runtime.
Object.assign(globalThis, { React });

let orgId = "";
let n = 0;
const ingest = (over: Record<string, unknown>) => {
  n++;
  return ingestWasiLead(
    orgId,
    parseWasiLead({ id: `lead-${n}`, source: "fb_lead_ads", name: `Asha ${n}`, phone: `91987654${String(n).padStart(4, "0")}`, form_name: "Rooftop enquiry", created_time: "2026-12-10T10:00:00.000Z", ...over })!,
  );
};

beforeEach(async () => {
  vi.spyOn(console, "info").mockImplementation(() => {});
  await db.metaLead.deleteMany();
  await db.activity.deleteMany();
  await db.lead.deleteMany();
  await db.organization.deleteMany();
  orgId = (await db.organization.create({ data: { name: "Test Solar", slug: `t-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object } })).id;
});

describe("L1 AC1: a Wasi lead's page_id and form_id are stored", () => {
  it("L1 AC1: string and numeric ids are stored as text", async () => {
    await ingest({ page_id: "112233445566778", form_id: 998877665544332 });
    expect(await db.metaLead.findFirstOrThrow({ where: { organizationId: orgId } })).toMatchObject({ pageId: "112233445566778", formId: "998877665544332" });
  });

  it("L1 AC1: a lead without them is stored with pageId '' and formId null, and still becomes a lead", async () => {
    expect(await ingest({})).toBe("created");
    expect(await db.metaLead.findFirstOrThrow({ where: { organizationId: orgId } })).toMatchObject({ pageId: "", formId: null });
  });
});

describe("L1 AC2: Pages are grouped by Page and platform, newest first", () => {
  it("L1 AC2: counts, last time, up to 3 forms, FB and IG apart, blank Pages counted separately", async () => {
    await ingest({ page_id: "111", form_name: "A", created_time: "2026-12-01T00:00:00Z" });
    await ingest({ page_id: "111", form_name: "B", created_time: "2026-12-03T00:00:00Z" });
    await ingest({ page_id: "111", form_name: "C", created_time: "2026-12-02T00:00:00Z" });
    await ingest({ page_id: "111", form_name: "D", created_time: "2026-11-01T00:00:00Z" });
    await ingest({ page_id: "111", source: "ig_lead_ads", form_name: "IG form", created_time: "2026-12-05T00:00:00Z" });
    await ingest({ page_id: "222", phone: null, created_time: "2026-11-15T00:00:00Z" }); // skipped submission still counts
    await ingest({});
    await ingest({});
    const r = await leadPages(orgId);
    expect(r.unknownPage).toBe(2);
    expect(r.pages).toEqual([
      { pageId: "111", platform: "ig", leads: 1, lastAt: "2026-12-05T00:00:00.000Z", forms: ["IG form"] },
      { pageId: "111", platform: "fb", leads: 4, lastAt: "2026-12-03T00:00:00.000Z", forms: ["B", "C", "A"] },
      { pageId: "222", platform: "fb", leads: 1, lastAt: "2026-11-15T00:00:00.000Z", forms: ["Rooftop enquiry"] },
    ]);
  });

  it("L1 AC2: at most 20 Pages, and none from another org", async () => {
    for (let i = 0; i < 22; i++) await ingest({ page_id: String(1000 + i) });
    const other = orgId;
    orgId = (await db.organization.create({ data: { name: "Other", slug: `t-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object } })).id;
    expect(await leadPages(orgId)).toEqual({ pages: [], unknownPage: 0 });
    expect((await leadPages(other)).pages).toHaveLength(20);
  });
});

describe("L1 AC3: the Settings card lists the Pages", () => {
  const base: FacebookLeadsState = { connected: true, syncedAt: null, imported: 0, skipped: [], pages: [], unknownPage: 0 };
  const render = (s: Partial<FacebookLeadsState>) => renderToStaticMarkup(createElement(FacebookLeadsCard, { leads: { ...base, ...s } }));

  it("L1 AC3: shows the empty state when no Page has sent a lead", () => {
    expect(render({})).toContain("No Page has sent a lead yet");
  });

  it("L1 AC3: links an all-digit Page id to Facebook in a new tab, with forms and count", () => {
    const html = render({ pages: [{ pageId: "112233", platform: "fb", leads: 2, lastAt: new Date().toISOString(), forms: ["Rooftop enquiry"] }] });
    expect(html).toContain('href="https://www.facebook.com/112233"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain("Rooftop enquiry");
    expect(html).toContain("2 leads");
    expect(html).not.toContain("No Page has sent a lead yet");
  });

  it("L1 AC3: a non-digit Page id is shown as text with no link", () => {
    const html = render({ pages: [{ pageId: "javascript:alert(1)", platform: "ig", leads: 1, lastAt: new Date().toISOString(), forms: [] }] });
    expect(html).not.toContain("facebook.com/javascript");
    expect(html).toContain("Page javascript:alert(1)");
    expect(html).toContain("Instagram");
  });

  it("L1 AC3: says how many earlier leads didn't name their Page", () => {
    expect(render({ unknownPage: 3 })).toContain("3 earlier leads didn&#x27;t say which Page they came from.");
    expect(render({ unknownPage: 1 })).toContain("1 earlier lead didn&#x27;t say which Page it came from.");
  });
});
