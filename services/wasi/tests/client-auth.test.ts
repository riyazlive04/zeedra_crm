import { beforeEach, describe, expect, it } from "vitest";
import { POST as ping } from "@/app/api/v1/ping/route";
import { createClient, resetDb, signedClientRequest } from "./helpers";

const URL_ = "https://wasi.test/api/v1/ping";
const body = '{"hello":"wasi"}';

beforeEach(resetDb);

describe("AC5: client app requests are authenticated", () => {
  it("accepts a correctly signed request", async () => {
    const { apiKey, secret } = await createClient();
    const res = await ping(signedClientRequest(URL_, body, apiKey, secret));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, clientApp: "CRM" });
  });

  it("rejects an unknown API key", async () => {
    const { secret } = await createClient();
    expect((await ping(signedClientRequest(URL_, body, "wasi_unknown", secret))).status).toBe(401);
  });

  it("rejects a wrong signature or a body changed after signing", async () => {
    const { apiKey, secret } = await createClient();
    expect((await ping(signedClientRequest(URL_, body, apiKey, "wrong-secret"))).status).toBe(401);
    const req = signedClientRequest(URL_, body, apiKey, secret);
    const tampered = new Request(URL_, { method: "POST", body: '{"hello":"evil"}', headers: req.headers });
    expect((await ping(tampered)).status).toBe(401);
  });

  it("rejects a timestamp more than 5 minutes off, either way, or not a number", async () => {
    const { apiKey, secret } = await createClient();
    for (const ts of [String(Date.now() - 6 * 60_000), String(Date.now() + 6 * 60_000), "yesterday"]) {
      expect((await ping(signedClientRequest(URL_, body, apiKey, secret, ts))).status).toBe(401);
    }
  });

  it("rejects missing headers", async () => {
    expect((await ping(new Request(URL_, { method: "POST", body }))).status).toBe(401);
  });
});
