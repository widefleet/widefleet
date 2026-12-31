import { sealFor } from "@platform/contracts/keyring";
import { compactDecrypt, decodeProtectedHeader, importJWK } from "jose";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { testKeyring } from "../fixtures/keyring.ts";
import {
  decryptText,
  encryptText,
  receiveText,
  recipientKey,
  sealedUnderActiveVersion,
} from "./secrets.ts";

const encoder = new TextEncoder();

const keyring = (...versions: [kid: string, byte: number][]) => ({
  WIDEFLEET_SECRETS_KEYS: testKeyring(...versions),
});

describe("runtime sealing", () => {
  it("seals under the active key version and opens only for the same context", async () => {
    const environment = { WIDEFLEET_SECRETS_KEYS: testKeyring() };

    const sealed = await encryptText(
      environment,
      "app-secrets",
      "app-secrets/first/1.json",
      "value",
    );

    expect(decodeProtectedHeader(sealed)).toMatchObject({
      kid: "test:app-secrets",
      ctx: "app-secrets/first/1.json",
    });
    expect(sealedUnderActiveVersion(environment, "app-secrets", sealed)).toBe(true);
    expect(await decryptText(environment, "app-secrets", "app-secrets/first/1.json", sealed)).toBe(
      "value",
    );
    await expect(
      decryptText(environment, "app-secrets", "app-secrets/second/1.json", sealed),
    ).rejects.toThrow("The sealed value belongs to another context");
  });

  it("opens a value only for the purpose it was sealed for", async () => {
    const environment = { WIDEFLEET_SECRETS_KEYS: testKeyring() };
    const sealed = await encryptText(environment, "oauth-state", "scope", "value");

    await expect(decryptText(environment, "oauth-access", "scope", sealed)).rejects.toThrow(
      "The sealed value names an unknown key version or purpose",
    );
  });

  it("derives an independent key for each purpose", async () => {
    const environment = { WIDEFLEET_SECRETS_KEYS: testKeyring() };
    const root = new Uint8Array(32).fill(0xab);

    const purposes = [
      "app-secrets",
      "app-keys",
      "workload-keys",
      "oauth-access",
      "oauth-refresh",
      "oauth-state",
    ] as const;

    // The expected key, derived here independently of the runtime's implementation.
    const expectedKey = async (purpose: string) =>
      new Uint8Array(
        await crypto.subtle.deriveBits(
          {
            name: "HKDF",
            hash: "SHA-256",
            salt: new Uint8Array(32),
            info: encoder.encode(`widefleet runtime ${purpose} v1`),
          },
          await crypto.subtle.importKey("raw", root, "HKDF", false, ["deriveBits"]),
          256,
        ),
      );

    for (const purpose of purposes) {
      const sealed = await encryptText(environment, purpose, "scope", "value");
      const { plaintext } = await compactDecrypt(sealed, await expectedKey(purpose));

      expect(new TextDecoder().decode(plaintext)).toBe("value");

      for (const other of purposes.filter((candidate) => candidate !== purpose))
        await expect(compactDecrypt(sealed, await expectedKey(other))).rejects.toThrow();
      await expect(compactDecrypt(sealed, root)).rejects.toThrow();
    }
  });

  it("opens stored values under an earlier key version and bearer values only under the active one", async () => {
    const sealed = await encryptText(keyring(["one", 1]), "app-secrets", "scope", "value");
    const rotated = keyring(["two", 2], ["one", 1]);

    expect(await decryptText(rotated, "app-secrets", "scope", sealed)).toBe("value");
    expect(sealedUnderActiveVersion(rotated, "app-secrets", sealed)).toBe(false);
    await expect(
      decryptText(rotated, "app-secrets", "scope", sealed, { activeOnly: true }),
    ).rejects.toThrow("The sealed value names an unknown key version or purpose");
    expect(
      decodeProtectedHeader(await encryptText(rotated, "app-secrets", "scope", "value")).kid,
    ).toBe("two:app-secrets");
    await expect(decryptText(keyring(["two", 2]), "app-secrets", "scope", sealed)).rejects.toThrow(
      "The sealed value names an unknown key version or purpose",
    );
  });
});

describe("values sealed to the runtime's public key", () => {
  const environment = { WIDEFLEET_SECRETS_KEYS: testKeyring() };

  it("opens what a sender without keys sealed, only for the same context and purpose", async () => {
    const key = await recipientKey(environment, "app-secret-delivery");
    const sealed = await sealFor(key, "first", encoder.encode("value"));

    expect(decodeProtectedHeader(sealed)).toMatchObject({
      alg: "ECDH-ES",
      enc: "A256GCM",
      kid: "test:app-secret-delivery",
      ctx: "first",
    });
    expect(await receiveText(environment, "app-secret-delivery", "first", sealed)).toBe("value");
    await expect(receiveText(environment, "app-secret-delivery", "second", sealed)).rejects.toThrow(
      "The sealed value belongs to another context",
    );
    await expect(receiveText(environment, "app-secrets", "first", sealed)).rejects.toThrow(
      "The sealed value names an unknown key version or purpose",
    );
  });

  it("gives the sender nothing that opens the value", async () => {
    const key = await recipientKey(environment, "app-secret-delivery");
    const sealed = await sealFor(key, "scope", encoder.encode("value"));

    expect(Object.keys(key).sort()).toEqual(["crv", "kid", "kty", "x"]);
    await expect(compactDecrypt(sealed, await importJWK(key, "ECDH-ES"))).rejects.toThrow();
    // The runtime's symmetric keys do not open it either.
    await expect(
      decryptText(environment, "app-secret-delivery", "scope", sealed),
    ).rejects.toThrow();
  });

  it("derives one stable key pair for each purpose and key version", async () => {
    // The expected public key, derived here independently of the runtime's implementation.
    const expectedKey = async (purpose: string) => {
      const seed = await crypto.subtle.deriveBits(
        {
          name: "HKDF",
          hash: "SHA-256",
          salt: new Uint8Array(32),
          info: encoder.encode(`widefleet runtime ${purpose} x25519 v1`),
        },
        await crypto.subtle.importKey("raw", new Uint8Array(32).fill(0xab), "HKDF", false, [
          "deriveBits",
        ]),
        256,
      );

      const framing = [
        0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04,
        0x20,
      ];

      return z
        .object({ x: z.string() })
        .parse(
          await crypto.subtle.exportKey(
            "jwk",
            await crypto.subtle.importKey(
              "pkcs8",
              new Uint8Array([...framing, ...new Uint8Array(seed)]),
              "X25519",
              true,
              ["deriveBits"],
            ),
          ),
        ).x;
    };

    const delivery = await recipientKey(environment, "app-secret-delivery");

    expect(delivery.x).toBe(await expectedKey("app-secret-delivery"));
    expect(await recipientKey(environment, "app-secret-delivery")).toEqual(delivery);
    expect((await recipientKey(environment, "app-keys")).x).not.toBe(delivery.x);
    expect((await recipientKey(keyring(["test", 1]), "app-secret-delivery")).x).not.toBe(
      delivery.x,
    );
  });

  it("opens a value sealed to an earlier key version and publishes the active one", async () => {
    const earlier = await recipientKey(keyring(["one", 1]), "app-secret-delivery");
    const sealed = await sealFor(earlier, "scope", encoder.encode("value"));
    const rotated = keyring(["two", 2], ["one", 1]);

    expect(await receiveText(rotated, "app-secret-delivery", "scope", sealed)).toBe("value");
    expect((await recipientKey(rotated, "app-secret-delivery")).kid).toBe(
      "two:app-secret-delivery",
    );
    await expect(
      receiveText(keyring(["two", 2]), "app-secret-delivery", "scope", sealed),
    ).rejects.toThrow("The sealed value names an unknown key version or purpose");
  });
});
