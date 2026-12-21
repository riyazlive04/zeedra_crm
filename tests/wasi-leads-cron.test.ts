import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// W6 wasi-leads AC2: the scheduler runs the lead catch-up last, with a deadline inside maxDuration.
const calls = vi.hoisted(() => [] as string[]);
const deadlines = vi.hoisted(() => [] as number[]);
vi.mock("@/lib/automation/engine", () => ({ runScheduledAutomations: async () => (calls.push("automations"), {}) }));
vi.mock("@/lib/nurture/engine", () => ({ runNurture: async () => (calls.push("nurture"), {}) }));
vi.mock("@/lib/services/wasi-leads", () => ({
  importAllWasiLeads: async (deadline: number) => (calls.push("leads"), deadlines.push(deadline), { wasiLeadsDeferred: 0 }),
}));
// W8 added the media retry after the lead import, with the same deadline.
vi.mock("@/lib/wasi-media", () => ({ retryPendingMedia: async (deadline: number) => (calls.push("media"), deadlines.push(deadline), {}) }));
vi.mock("@/lib/db", () => ({ db: { processedWasiEvent: { deleteMany: async () => (calls.push("purge"), { count: 0 }) } } }));
import { NextRequest } from "next/server";
import { POST } from "@/app/api/cron/run/route";

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", "cron-secret-for-tests");
  calls.length = 0;
  deadlines.length = 0;
});
afterEach(() => vi.unstubAllEnvs());

describe("W6 AC2: cron ordering and lead-import deadline", () => {
  it("W6 AC2: nurture and the event purge run before the lead import, which gets a deadline about 200 s from the start", async () => {
    const before = Date.now();
    const res = await POST(new NextRequest("https://crm.test/api/cron/run", { method: "POST", headers: { authorization: "Bearer cron-secret-for-tests" } }));
    expect(res.status).toBe(200);
    expect(calls).toEqual(["automations", "nurture", "purge", "leads", "media"]);
    expect(deadlines[1]).toBe(deadlines[0]);
    expect(deadlines[0]).toBeGreaterThanOrEqual(before + 200_000);
    expect(deadlines[0]).toBeLessThanOrEqual(Date.now() + 200_000);
  });
});
