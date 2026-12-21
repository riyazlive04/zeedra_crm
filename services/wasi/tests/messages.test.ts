import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as send } from "@/app/api/v1/tenants/[externalOrgId]/messages/route";
import { db } from "@/lib/db";
import { signBody } from "@/lib/crypto";
import { createClient, createConnection, resetDb } from "./helpers";

const fetchMock = vi.fn<typeof fetch>();
const graphOk = (id = "wamid.SENT1") => new Response(JSON.stringify({ messages: [{ id }] }), { status: 200 });
const graphErr = (code: number, message: string, status = 400) => new Response(JSON.stringify({ error: { code, message } }), { status });

const text = { to: "919811111111", type: "text", text: { body: "Hello from the CRM" } };

let client: Awaited<ReturnType<typeof createClient>>;

function call(body: unknown, opts: { org?: string; key?: string | null; apiKey?: string; secret?: string } = {}) {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const ts = String(Date.now());
  const headers: Record<string, string> = {
    authorization: `Bearer ${opts.apiKey ?? client.apiKey}`,
    "x-wasi-timestamp": ts,
    "x-wasi-signature": signBody(opts.secret ?? client.secret, ts, raw),
  };
  if (opts.key !== null) headers["idempotency-key"] = opts.key ?? "crm-msg-1";
  const org = opts.org ?? "org_1";
  return send(new Request(`https://wasi.test/api/v1/tenants/${org}/messages`, { method: "POST", body: raw, headers }), { params: Promise.resolve({ externalOrgId: org }) });
}

beforeEach(async () => {
  await resetDb();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  client = await createClient();
  await createConnection(client.app.id, { externalOrgId: "org_1", phoneNumberId: "111222333" });
});
afterEach(() => vi.unstubAllGlobals());

describe("F4 AC1: sends through Meta with the tenant's token", () => {
  it("text message: posts to the tenant's number with its token and returns providerId", async () => {
    fetchMock.mockImplementation(async () => graphOk());
    const res = await call(text);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ providerId: "wamid.SENT1" });

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/graph\.facebook\.com\/v[\d.]+\/111222333\/messages$/);
    expect((init!.headers as Record<string, string>).Authorization).toBe("Bearer tenant-token");
    expect(JSON.parse(init!.body as string)).toEqual({ messaging_product: "whatsapp", recipient_type: "individual", ...text });
  });

  it("template and interactive shapes pass through unchanged", async () => {
    fetchMock.mockImplementation(async () => graphOk());
    const template = { to: "919811111111", type: "template", template: { name: "visit_reminder", language: { code: "en" }, components: [{ type: "body", parameters: [{ type: "text", text: "Ravi" }] }] } };
    const interactive = { to: "919811111111", type: "interactive", interactive: { type: "button", body: { text: "Pick one" }, action: { buttons: [{ type: "reply", reply: { id: "b0", title: "Yes" } }] } } };
    expect((await call(template, { key: "t1" })).status).toBe(200);
    expect((await call(interactive, { key: "i1" })).status).toBe(200);
    expect(JSON.parse(fetchMock.mock.calls[0][1]!.body as string).template.name).toBe("visit_reminder");
    expect(JSON.parse(fetchMock.mock.calls[1][1]!.body as string).interactive.type).toBe("button");
  });
});

describe("Idempotency: a repeated request never sends twice", () => {
  it("replays the first answer for the same key and body", async () => {
    fetchMock.mockImplementation(async () => graphOk());
    await call(text);
    const again = await call(text);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ providerId: "wamid.SENT1" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refuses the same key with a different body (422)", async () => {
    fetchMock.mockImplementation(async () => graphOk());
    await call(text);
    const res = await call({ ...text, text: { body: "Different" } });
    expect(res.status).toBe(422);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("two identical requests at the same time send once", async () => {
    fetchMock.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 30));
      return graphOk();
    });
    const results = await Promise.all([call(text), call(text)]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it("a network failure is final for that key, so a retry cannot duplicate", async () => {
    fetchMock.mockRejectedValueOnce(new Error("timeout"));
    const res = await call(text);
    expect(res.status).toBe(502);
    expect((await res.json()).code).toBe("UPSTREAM");
    const retry = await call(text);
    expect(retry.status).toBe(502);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("F4 AC5: tenant isolation and connection state", () => {
  it("another client app cannot send from this tenant's number (404)", async () => {
    const other = await createClient("https://other.test/events");
    const res = await call(text, { apiKey: other.apiKey, secret: other.secret });
    expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("unknown organisation 404; disconnected or token-invalid 409", async () => {
    expect((await call(text, { org: "org_missing" })).status).toBe(404);
    await db.connection.updateMany({ data: { status: "TOKEN_INVALID" } });
    const res = await call(text, { key: "k2" });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("NOT_CONNECTED");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("unauthenticated requests get 401", async () => {
    expect((await call(text, { secret: "wrong" })).status).toBe(401);
  });
});

describe("Input validation (400, nothing sent)", () => {
  it.each([
    ["missing Idempotency-Key", text, null],
    ["bad JSON", "{not json", "k"],
    ["number with +", { ...text, to: "+919811111111" }, "k"],
    ["type without its object", { to: "919811111111", type: "template" }, "k"],
    ["two message objects", { ...text, template: { name: "x", language: { code: "en" } } }, "k"],
    ["unknown field", { ...text, biz_opaque: "x" }, "k"],
    ["empty text", { ...text, text: { body: "  " } }, "k"],
  ])("%s", async (_name, body, key) => {
    expect((await call(body, { key })).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("Meta errors", () => {
  it("131047 (outside the 24-hour window) comes back as 422 with Meta's code", async () => {
    fetchMock.mockResolvedValue(graphErr(131047, "Re-engagement message"));
    const res = await call(text);
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: "Re-engagement message", code: 131047 });
  });

  it("190 (token invalid) marks the connection TOKEN_INVALID and tells the client app", async () => {
    fetchMock.mockResolvedValue(graphErr(190, "Error validating access token", 401));
    expect((await call(text)).status).toBe(422);
    const conn = await db.connection.findFirstOrThrow();
    expect(conn.status).toBe("TOKEN_INVALID");
    const ev = await db.outboxEvent.findFirstOrThrow();
    expect(ev.type).toBe("connection.updated");
    expect(ev.payload).toMatchObject({ externalOrgId: "org_1", connection: { status: "TOKEN_INVALID", phoneNumberId: "111222333" } });
    expect(JSON.stringify(ev.payload)).not.toContain("tenant-token");
  });
});
