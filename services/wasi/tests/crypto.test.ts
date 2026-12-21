import { afterEach, describe, expect, it } from "vitest";
import { decrypt, encKey, encrypt, verifyMetaSignature } from "@/lib/crypto";
import { log } from "@/lib/log";
import { metaSignature } from "./helpers";

const goodKey = process.env.WASI_ENC_KEY;
afterEach(() => {
  process.env.WASI_ENC_KEY = goodKey;
  process.env.META_APP_SECRET = "test-app-secret";
});

describe("AC4: token encryption", () => {
  it("round-trips, and the ciphertext never contains the plain text", () => {
    const stored = encrypt("EAAG-business-token");
    expect(stored).toMatch(/^v1:/);
    expect(stored).not.toContain("EAAG");
    expect(decrypt(stored)).toBe("EAAG-business-token");
  });

  it("uses a fresh IV, so the same token encrypts differently", () => {
    expect(encrypt("x")).not.toBe(encrypt("x"));
  });

  it("rejects tampered ciphertext", () => {
    const [v, iv, tag, ct] = encrypt("secret-token").split(":");
    const flipped = Buffer.from(ct, "base64");
    flipped[0] ^= 1;
    expect(() => decrypt([v, iv, tag, flipped.toString("base64")].join(":"))).toThrow();
  });

  it("rejects a truncated auth tag and unknown formats", () => {
    const [v, iv, tag, ct] = encrypt("secret-token").split(":");
    expect(() => decrypt([v, iv, tag.slice(0, 8), ct].join(":"))).toThrow();
    expect(() => decrypt("plain-text-token")).toThrow("Unsupported");
  });

  it("cannot be decrypted with a different key", () => {
    const stored = encrypt("secret-token");
    process.env.WASI_ENC_KEY = Buffer.alloc(32, 9).toString("base64");
    expect(() => decrypt(stored)).toThrow();
  });
});

describe("Encryption key missing or wrong length: service refuses to start", () => {
  it.each([undefined, "", Buffer.alloc(16).toString("base64"), "not-base64!!"])("encKey() throws for %s", (value) => {
    if (value === undefined) delete process.env.WASI_ENC_KEY;
    else process.env.WASI_ENC_KEY = value;
    expect(() => encKey()).toThrow("WASI_ENC_KEY");
  });
});

describe("AC2: Meta signature fails closed", () => {
  const body = '{"entry":[]}';
  it("accepts a valid signature", () => expect(verifyMetaSignature(body, metaSignature(body))).toBe(true));
  it("rejects a missing header, wrong secret or altered body", () => {
    expect(verifyMetaSignature(body, null)).toBe(false);
    expect(verifyMetaSignature(body, metaSignature(body, "other-secret"))).toBe(false);
    expect(verifyMetaSignature(body + " ", metaSignature(body))).toBe(false);
  });
  it("rejects everything when META_APP_SECRET is unset", () => {
    delete process.env.META_APP_SECRET;
    expect(verifyMetaSignature(body, metaSignature(body, "test-app-secret"))).toBe(false);
  });
});

describe("A token is never logged", () => {
  it("redacts secret-looking keys at any depth", () => {
    const lines: string[] = [];
    const orig = console.warn;
    console.warn = (l: string) => lines.push(l);
    try {
      log("warn", "x", { accessToken: "EAAG1", nested: { authorization: "Bearer k", client_secret: "s", pin: "123456" }, mapping: "kept" });
    } finally {
      console.warn = orig;
    }
    expect(lines[0]).not.toMatch(/EAAG1|Bearer k|"s"|123456/);
    expect(lines[0]).toContain('"mapping":"kept"');
  });
});
