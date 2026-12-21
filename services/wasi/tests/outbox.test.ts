import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { signBody } from "@/lib/crypto";
import { backoffMs, dispatchDue, enqueue } from "@/lib/outbox";
import { GET as cron } from "@/app/api/cron/dispatch/route";
import { createClient, resetDb } from "./helpers";

const fetchMock = vi.fn<typeof fetch>();

beforeEach(async () => {
  await resetDb();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("AC6: dispatcher", () => {
  it("POSTs a signed event the client can verify, then marks it delivered", async () => {
    const { app, secret } = await createClient();
    await enqueue(app.id, "msg:wamid.A", "message.received", { externalOrgId: "org_1", value: { messages: [{ id: "wamid.A" }] } });
    fetchMock.mockResolvedValue(new Response("ok", { status: 200 }));

    expect(await dispatchDue()).toEqual({ delivered: 1, failed: 0 });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://crm.test/api/webhooks/wasi");
    const headers = init!.headers as Record<string, string>;
    const body = init!.body as string;
    expect(headers["x-wasi-event-id"]).toBe("msg:wamid.A");
    expect(headers["x-wasi-signature"]).toBe(signBody(secret, headers["x-wasi-timestamp"], body));
    expect(JSON.parse(body)).toMatchObject({ id: "msg:wamid.A", type: "message.received", data: { externalOrgId: "org_1" } });

    const ev = await db.outboxEvent.findUniqueOrThrow({ where: { id: "msg:wamid.A" } });
    expect(ev.deliveredAt).not.toBeNull();
    expect(ev.lockedUntil).toBeNull();
  });

  it("schedules a retry with backoff when the client answers 500 or is unreachable", async () => {
    const { app } = await createClient();
    await enqueue(app.id, "e1", "message.status", {});
    await enqueue(app.id, "e2", "message.status", {});
    fetchMock.mockResolvedValueOnce(new Response("down", { status: 500 })).mockRejectedValueOnce(new Error("ECONNREFUSED"));

    const before = Date.now();
    expect(await dispatchDue()).toEqual({ delivered: 0, failed: 2 });

    const [e1, e2] = await db.outboxEvent.findMany({ orderBy: { id: "asc" } });
    expect([e1.lastError, e2.lastError]).toEqual(["HTTP 500", "ECONNREFUSED"]);
    expect(e1.attempts).toBe(1);
    expect(e1.deliveredAt).toBeNull();
    expect(e1.deadAt).toBeNull();
    expect(e1.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(before + 60_000);

    // Not due yet: a second run sends nothing.
    fetchMock.mockClear();
    await dispatchDue();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("backoff doubles from 1 minute and caps at 1 hour", () => {
    expect([1, 2, 3, 7, 20].map(backoffMs)).toEqual([60_000, 120_000, 240_000, 3_600_000, 3_600_000]);
  });

  it("two dispatch runs at the same time never send an event twice", async () => {
    const { app } = await createClient();
    for (let i = 0; i < 5; i++) await enqueue(app.id, `e${i}`, "message.status", {});
    fetchMock.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 20));
      return new Response("ok");
    });

    const [a, b] = await Promise.all([dispatchDue(), dispatchDue()]);
    expect(a.delivered + b.delivered).toBe(5);
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(new Set(fetchMock.mock.calls.map(([, init]) => (init!.headers as Record<string, string>)["x-wasi-event-id"])).size).toBe(5);
  });

  it("gives up after 72 hours and marks the event dead", async () => {
    const { app } = await createClient();
    await db.outboxEvent.create({ data: { id: "old", clientAppId: app.id, type: "message.status", payload: {}, createdAt: new Date(Date.now() - 73 * 3600_000) } });
    fetchMock.mockResolvedValue(new Response("down", { status: 503 }));
    await dispatchDue();
    const ev = await db.outboxEvent.findUniqueOrThrow({ where: { id: "old" } });
    expect(ev.deadAt).not.toBeNull();
    fetchMock.mockClear();
    await db.outboxEvent.update({ where: { id: "old" }, data: { nextAttemptAt: new Date(0) } });
    await dispatchDue();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("purges delivered events older than 7 days and keeps recent ones", async () => {
    const { app } = await createClient();
    const day = 24 * 3600_000;
    await db.outboxEvent.create({ data: { id: "stale", clientAppId: app.id, type: "t", payload: {}, deliveredAt: new Date(Date.now() - 8 * day) } });
    await db.outboxEvent.create({ data: { id: "fresh", clientAppId: app.id, type: "t", payload: {}, deliveredAt: new Date(Date.now() - day) } });
    await dispatchDue();
    expect((await db.outboxEvent.findMany()).map((e) => e.id)).toEqual(["fresh"]);
  });

  it("enqueue ignores a duplicate id", async () => {
    const { app } = await createClient();
    expect(await enqueue(app.id, "dup", "t", {})).toBe(true);
    expect(await enqueue(app.id, "dup", "t", {})).toBe(false);
  });
});

describe("Cron route requires CRON_SECRET as a bearer token", () => {
  const call = (auth?: string) => cron(new Request("https://wasi.test/api/cron/dispatch", { headers: auth ? { authorization: auth } : {} }));
  it("401 without or with a wrong secret, 200 with the right one", async () => {
    expect((await call()).status).toBe(401);
    expect((await call("Bearer nope")).status).toBe(401);
    const res = await call("Bearer test-cron-secret");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ delivered: 0, failed: 0 });
  });
});
