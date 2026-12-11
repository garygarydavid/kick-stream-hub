import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseCommand } from "../src/commands";
import { importPublicKey, pkceChallenge, verifySignatureWithKey } from "../src/kick";

describe("parseCommand", () => {
  it("parses commands and args", () => {
    expect(parseCommand("!points")).toEqual({ name: "points", args: [], rest: "" });
    expect(parseCommand("  !Points @Bob ")).toEqual({ name: "points", args: ["@Bob"], rest: "@Bob" });
    expect(parseCommand("!gary hello chat")?.rest).toBe("hello chat");
  });
  it("ignores normal chat", () => {
    expect(parseCommand("hello !points")).toBeNull();
    expect(parseCommand("!")).toBeNull();
  });
});

describe("webhook signature", () => {
  it("accepts a correctly signed message and rejects a tampered one", async () => {
    const pair = (await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const spki = new Uint8Array((await crypto.subtle.exportKey("spki", pair.publicKey)) as ArrayBuffer);
    const pem = `-----BEGIN PUBLIC KEY-----\n${btoa(String.fromCharCode(...spki)).match(/.{1,64}/g)!.join("\n")}\n-----END PUBLIC KEY-----`;
    const key = await importPublicKey(pem);
    const body = '{"content":"hi"}';
    const sig = new Uint8Array(
      await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(`id1.2025-01-01T00:00:00Z.${body}`)),
    );
    const sigB64 = btoa(String.fromCharCode(...sig));
    expect(await verifySignatureWithKey(key, "id1", "2025-01-01T00:00:00Z", body, sigB64)).toBe(true);
    expect(await verifySignatureWithKey(key, "id1", "2025-01-01T00:00:00Z", body + " ", sigB64)).toBe(false);
    expect(await verifySignatureWithKey(key, "id1", "2025-01-01T00:00:00Z", body, "not base64!!")).toBe(false);
  });
});

describe("pkce", () => {
  it("is the base64url SHA-256 of the verifier", async () => {
    const v = "test-verifier-123";
    const expected = createHash("sha256").update(v).digest("base64url");
    expect(await pkceChallenge(v)).toBe(expected);
  });
});
