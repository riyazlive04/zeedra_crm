import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: vi.fn() }));

import { after } from "next/server";
import { GET, POST } from "@/app/api/meta/webhook/route";
import { db } from "@/lib/db";
import { createClient, createConnection, metaSignature, resetDb } from "./helpers";

const URL_ = "https://wasi.test/api/meta/webhook";

function payload(phoneNumberId = "pn_1", field = "messages") {
  return JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: "waba_1",
        changes: [
          {
            field,
            value: {
              messaging_product: "whatsapp",
              metadata: { phone_number_id: phoneNumberId, display_phone_number: "919800000000" },
              contacts: [{ wa_id: "919811111111", profile: { name: "Ravi" } }],
              messages: [
                { id: "wamid.A", from: "919811111111", type: "text", text: { body: "Hi" } },
                { id: "wamid.B", from: "919811111111", type: "text", text: { body: "Price?" } },
              ],
              statuses: [{ id: "wamid.OUT1", status: "delivered" }],
            },
          },
        ],
      },
    ],
  });
}

const post = (body: string, signature: string | null = metaSignature(body)) =>
  POST(new Request(URL_, { method: "POST", body, headers: signature ? { "x-hub-signature-256": signature } : {} }));

beforeEach(async () => {
  await resetDb();
  vi.mocked(after).mockClear();
});
afterEach(() => {
  process.env.META_APP_SECRET = "test-app-secret";
});

describe("AC3: verify handshake", () => {
  const get = (q: string) => GET(new Request(`${URL_}?${q}`));
  it("echoes hub.challenge when the token matches", async () => {
    const res = await get("hub.mode=subscribe&hub.verify_token=test-verify-token&hub.challenge=12345");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("12345");
  });
  it("refuses a wrong token or mode", async () => {
    expect((await get("hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1")).status).toBe(403);
    expect((await get("hub.mode=unsubscribe&hub.verify_token=test-verify-token&hub.challenge=1")).status).toBe(403);
  });
});

describe("AC2: bad or missing signature returns 401", () => {
  it("rejects unsigned, wrongly signed and secret-unset requests, storing nothing", async () => {
    const { app } = await createClient();
    await createConnection(app.id);
    const body = payload();
    expect((await post(body, null)).status).toBe(401);
    expect((await post(body, metaSignature(body, "attacker"))).status).toBe(401);
    delete process.env.META_APP_SECRET;
    expect((await post(body, metaSignature(body, "test-app-secret"))).status).toBe(401);
    expect(await db.outboxEvent.count()).toBe(0);
  });

  it("returns 400 for a correctly signed body that is not JSON", async () => {
    expect((await post("not json")).status).toBe(400);
  });
});

describe("AC1: valid webhook queues one event per message and status", () => {
  it("creates three events for the tenant and schedules delivery", async () => {
    const { app } = await createClient();
    await createConnection(app.id, { externalOrgId: "org_42" });

    const res = await post(payload());
    expect(res.status).toBe(200);

    const events = await db.outboxEvent.findMany({ orderBy: { id: "asc" } });
    expect(events.map((e) => [e.id, e.type])).toEqual([
      ["msg:wamid.A", "message.received"],
      ["msg:wamid.B", "message.received"],
      ["status:wamid.OUT1:delivered", "message.status"],
    ]);
    const first = events[0].payload as { externalOrgId: string; value: { messages: { id: string }[]; contacts: unknown[] } };
    expect(first.externalOrgId).toBe("org_42");
    expect(first.value.messages).toHaveLength(1);
    expect(first.value.contacts).toHaveLength(1);
    expect(events.every((e) => e.clientAppId === app.id)).toBe(true);
    expect(after).toHaveBeenCalledTimes(1);
  });

  it("Meta retrying the same webhook queues nothing new", async () => {
    const { app } = await createClient();
    await createConnection(app.id);
    await post(payload());
    vi.mocked(after).mockClear();
    expect((await post(payload())).status).toBe(200);
    expect(await db.outboxEvent.count()).toBe(3);
    expect(after).not.toHaveBeenCalled();
  });
});

describe("Unknown or disconnected numbers and unhandled fields are acknowledged and dropped", () => {
  it("returns 200 without queueing", async () => {
    const { app } = await createClient();
    await createConnection(app.id, { phoneNumberId: "pn_off", status: "DISCONNECTED" });
    expect((await post(payload("pn_unknown"))).status).toBe(200);
    expect((await post(payload("pn_off"))).status).toBe(200);
    expect((await post(payload("pn_off", "account_update"))).status).toBe(200);
    expect(await db.outboxEvent.count()).toBe(0);
  });
});
