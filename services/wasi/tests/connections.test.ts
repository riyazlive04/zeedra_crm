import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { connectTestNumber } from "@/lib/connections";
import { createClient, createConnection, resetDb } from "./helpers";

const fetchMock = vi.fn<typeof fetch>();
const numbers = (list: object[]) => new Response(JSON.stringify({ data: list }), { status: 200 });
const testNumber = { id: "111222333", display_phone_number: "+1 555-0100", verified_name: "Test Number", quality_rating: "GREEN" };

let clientAppId: string;
const opts = () => ({ clientAppId, externalOrgId: "org_9", phoneNumberId: "111222333", wabaId: "444555666", token: "EAAtest" });

beforeEach(async () => {
  await resetDb();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  clientAppId = (await createClient()).app.id;
});
afterEach(() => vi.unstubAllGlobals());

describe("Test-number connection script", () => {
  it("checks the number belongs to the WABA, stores the token encrypted and queues connection.created", async () => {
    fetchMock.mockImplementation(async () => numbers([testNumber]));
    const conn = await connectTestNumber(opts());

    expect(String(fetchMock.mock.calls[0][0])).toContain("/444555666/phone_numbers");
    expect(conn).toMatchObject({ status: "CONNECTED", displayPhone: "+1 555-0100", verifiedName: "Test Number", quality: "GREEN" });
    expect(conn.tokenEnc).not.toContain("EAAtest");
    expect(decrypt(conn.tokenEnc!)).toBe("EAAtest");

    const ev = await db.outboxEvent.findFirstOrThrow();
    expect(ev.type).toBe("connection.created");
    expect(ev.payload).toMatchObject({ externalOrgId: "org_9", connection: { phoneNumberId: "111222333", wabaId: "444555666", status: "CONNECTED" } });
    expect(JSON.stringify(ev.payload)).not.toContain("EAAtest");
  });

  it("running again with a new token updates the same connection (connection.updated)", async () => {
    fetchMock.mockImplementation(async () => numbers([testNumber]));
    await connectTestNumber(opts());
    await db.connection.updateMany({ data: { status: "TOKEN_INVALID" } });
    const conn = await connectTestNumber({ ...opts(), token: "EAAnew" });
    expect(await db.connection.count()).toBe(1);
    expect(conn.status).toBe("CONNECTED");
    expect(decrypt(conn.tokenEnc!)).toBe("EAAnew");
    expect((await db.outboxEvent.findMany()).map((e) => e.type).sort()).toEqual(["connection.created", "connection.updated"]);
  });

  it("refuses a number that is not in the WABA, and saves nothing", async () => {
    fetchMock.mockResolvedValue(numbers([{ ...testNumber, id: "999" }]));
    await expect(connectTestNumber(opts())).rejects.toThrow("not in WABA");
    expect(await db.connection.count()).toBe(0);
  });

  it("refuses when Meta rejects the token", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: { code: 190, message: "Invalid OAuth access token" } }), { status: 401 }));
    await expect(connectTestNumber(opts())).rejects.toThrow("Invalid OAuth access token");
    expect(await db.connection.count()).toBe(0);
  });

  it("refuses a number already connected to another organisation", async () => {
    await createConnection(clientAppId, { externalOrgId: "org_other", phoneNumberId: "111222333" });
    fetchMock.mockImplementation(async () => numbers([testNumber]));
    await expect(connectTestNumber(opts())).rejects.toThrow("another organisation");
  });

  it("validates inputs before calling Meta", async () => {
    await expect(connectTestNumber({ ...opts(), phoneNumberId: "12;drop" })).rejects.toThrow("numeric");
    await expect(connectTestNumber({ ...opts(), token: " " })).rejects.toThrow("empty");
    await expect(connectTestNumber({ ...opts(), clientAppId: "nope" })).rejects.toThrow("Unknown client app");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
