import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { bytesToUtf8, randomBytes, utf8ToBytes } from "@noble/ciphers/utils.js";
import { argon2id } from "@noble/hashes/argon2.js";
import { describe, expect, it } from "vite-plus/test";
import {
  type DayliteEncryption,
  fromBase64Url,
  lockDataKey,
  recordCipher,
  toBase64Url,
  unlockDataKey,
  unwrapDataKey,
  WrongSecretError,
} from "./crypto.ts";

// The smallest costs the docs accept, so the test stays fast.
const kdf = { alg: "argon2id", m: 19456, t: 2, p: 1 };
const dataKey = randomBytes(32);

// Built the way the docs describe Daylite wrapping the key, independently of crypto.ts.
function accountWith(passphrase: string): DayliteEncryption {
  const salt = randomBytes(16);
  const kek = argon2id(utf8ToBytes(passphrase.normalize("NFKC")), salt, { ...kdf, dkLen: 32 });
  const nonce = randomBytes(24);
  const aad = utf8ToBytes("daylite:e2ee:v1:key\nuser-1\n0B5E6C1A-7C0D-4B6F-9A3E-2F1D8C4B7A90");
  return {
    user_id: "user-1",
    state: "on",
    epoch: 1,
    key_id: "0b5e6c1a-7c0d-4b6f-9a3e-2f1d8c4b7a90",
    key: {
      v: 1,
      kdf: { ...kdf, salt: toBase64Url(salt) },
      wrap: {
        nonce: toBase64Url(nonce),
        ciphertext: toBase64Url(xchacha20poly1305(kek, nonce, aad).encrypt(dataKey)),
      },
    },
  } as DayliteEncryption;
}

describe("Daylite encryption", () => {
  it("unwraps the data key with the NFKC-normalized passphrase", async () => {
    const account = accountWith("ｆｕｌｌｗｉｄｔｈ passphrase");
    const unwrapped = await unwrapDataKey("fullwidth passphrase", account);
    expect(fromBase64Url(unwrapped.key)).toEqual(dataKey);
    await expect(unwrapDataKey("wrong passphrase!!", account)).rejects.toBeInstanceOf(
      WrongSecretError,
    );
  });

  it("refuses key parameters outside the documented bounds", async () => {
    const account = accountWith("correct horse battery");
    account.key!.kdf.m = 4 * 1024 * 1024;
    await expect(unwrapDataKey("correct horse battery", account)).rejects.toThrow("형식");
    await expect(
      unwrapDataKey("x", { ...account, state: "off", key: null, key_id: null }),
    ).rejects.toThrow("암호화를 쓰지 않습니다");
  });

  it("seals records with the documented associated data", () => {
    const cipher = recordCipher({ userId: "user-1", keyId: "kid-1", key: toBase64Url(dataKey) });
    const envelope = cipher.seal("task", "6f1c-task", { title: "과제 1", notes: "n" });
    expect(envelope).toMatchObject({ version: 1, key_id: "kid-1" });
    const aad = utf8ToBytes("daylite:e2ee:v1:record\nuser-1\ntask\n6F1C-TASK\nKID-1");
    const plain = xchacha20poly1305(dataKey, fromBase64Url(envelope.nonce), aad).decrypt(
      fromBase64Url(envelope.ciphertext),
    );
    expect(bytesToUtf8(plain)).toBe('{"title":"과제 1","notes":"n"}');
    expect(cipher.open("task", "6F1C-TASK", envelope)).toEqual({ title: "과제 1", notes: "n" });
    // Ciphertext moved to another record must not open.
    expect(() => cipher.open("task", "other", envelope)).toThrow();
    expect(() => cipher.open("section", "6F1C-TASK", envelope)).toThrow();
  });

  it("locks the data key with a device password", async () => {
    const key = { userId: "user-1", keyId: "kid-1", key: toBase64Url(dataKey) };
    const locked = await lockDataKey(key, "1234");
    expect(JSON.stringify(locked)).not.toContain(key.key);
    expect(await unlockDataKey(locked, "1234")).toEqual(key);
    await expect(unlockDataKey(locked, "4321")).rejects.toBeInstanceOf(WrongSecretError);
  }, 20_000);
});
