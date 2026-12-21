import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { open, seal, secretBoxConfigured } from "@/lib/secret-box";

const KEY = Buffer.alloc(32, 7).toString("base64");
beforeEach(() => {
  process.env.DATA_ENCRYPTION_KEY = KEY;
});
afterEach(() => {
  delete process.env.DATA_ENCRYPTION_KEY;
});

describe("W1 AC2: secret box", () => {
  it("round-trips, never stores the plain text, and uses a fresh IV each time", () => {
    const stored = seal("wasi_tenant_api_key");
    expect(stored).toMatch(/^v1:/);
    expect(stored).not.toContain("wasi_tenant");
    expect(open(stored)).toBe("wasi_tenant_api_key");
    expect(seal("x")).not.toBe(seal("x"));
  });

  it("rejects tampered ciphertext, a truncated tag and unknown formats", () => {
    const [v, iv, tag, ct] = seal("secret").split(":");
    const flipped = Buffer.from(ct, "base64");
    flipped[0] ^= 1;
    expect(() => open([v, iv, tag, flipped.toString("base64")].join(":"))).toThrow();
    expect(() => open([v, iv, tag.slice(0, 8), ct].join(":"))).toThrow();
    expect(() => open("plain-secret")).toThrow("Unsupported");
  });

  it("fails with a different key", () => {
    const stored = seal("secret");
    process.env.DATA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    expect(() => open(stored)).toThrow();
  });

  it.each([undefined, "", Buffer.alloc(16).toString("base64")])("missing or short key (%s): not configured, and seal throws a clear error", (value) => {
    if (value === undefined) delete process.env.DATA_ENCRYPTION_KEY;
    else process.env.DATA_ENCRYPTION_KEY = value;
    expect(secretBoxConfigured()).toBe(false);
    expect(() => seal("x")).toThrow("DATA_ENCRYPTION_KEY");
  });
});
