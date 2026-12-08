import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { bytesToUtf8, randomBytes, utf8ToBytes } from "@noble/ciphers/utils.js";
import { argon2idAsync } from "@noble/hashes/argon2.js";

// Daylite's account encryption: https://docs.daylite.me/encryption

export type Envelope = { version: number; key_id: string; nonce: string; ciphertext: string };
type Kdf = { alg: string; m: number; t: number; p: number; salt: string };
export type DayliteEncryption = {
  user_id: string;
  state: "off" | "enabling" | "on" | "disabling";
  key_id: string | null;
  key: { v: number; kdf: Kdf; wrap: { nonce: string; ciphertext: string } } | null;
};
// The unwrapped data key, base64url, with what it is bound to.
export type DataKey = { userId: string; keyId: string; key: string };
// A data key sealed with a password of the user's choosing, for "remember on this device".
export type LockedKey = {
  userId: string;
  keyId: string;
  kdf: Kdf;
  nonce: string;
  ciphertext: string;
};

export function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function fromBase64Url(text: string): Uint8Array {
  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export class WrongSecretError extends Error {}

// Bounds from the docs, checked before running the KDF so a hostile response cannot make it
// allocate gigabytes or spin for minutes.
function deriveKey(secret: string, kdf: Kdf): Promise<Uint8Array> {
  const salt = fromBase64Url(kdf.salt);
  if (
    kdf.alg !== "argon2id" ||
    kdf.p !== 1 ||
    salt.length !== 16 ||
    !(kdf.m >= 19456 && kdf.m <= 1048576) ||
    !(kdf.t >= 2 && kdf.t <= 10)
  ) {
    throw new Error("지원하지 않는 Daylite 암호화 키 형식입니다.");
  }
  return argon2idAsync(utf8ToBytes(secret.normalize("NFKC")), salt, {
    t: kdf.t,
    m: kdf.m,
    p: 1,
    dkLen: 32,
  });
}

function open(key: Uint8Array, nonce: string, ciphertext: string, aad: string): Uint8Array {
  try {
    return xchacha20poly1305(key, fromBase64Url(nonce), utf8ToBytes(aad)).decrypt(
      fromBase64Url(ciphertext),
    );
  } catch {
    throw new WrongSecretError();
  }
}

const keyAad = (userId: string, keyId: string) =>
  `daylite:e2ee:v1:key\n${userId}\n${keyId.toUpperCase()}`;

export async function unwrapDataKey(
  passphrase: string,
  encryption: DayliteEncryption,
): Promise<DataKey> {
  const { user_id: userId, key_id: keyId, key } = encryption;
  if (encryption.state !== "on" || !keyId || !key) {
    throw new Error("이 Daylite 계정은 종단간 암호화를 쓰지 않습니다.");
  }
  if (key.v !== 1) throw new Error("지원하지 않는 Daylite 암호화 키 형식입니다.");
  const kek = await deriveKey(passphrase, key.kdf);
  const data = open(kek, key.wrap.nonce, key.wrap.ciphertext, keyAad(userId, keyId));
  return { userId, keyId, key: toBase64Url(data) };
}

const lockAad = ({ userId, keyId }: Pick<DataKey, "userId" | "keyId">) =>
  `csmsplus:daylite-key\n${userId}\n${keyId.toUpperCase()}`;

// The same costs Daylite uses for its passphrase.
export async function lockDataKey(dataKey: DataKey, password: string): Promise<LockedKey> {
  const kdf: Kdf = { alg: "argon2id", m: 65536, t: 3, p: 1, salt: toBase64Url(randomBytes(16)) };
  const kek = await deriveKey(password, kdf);
  const nonce = randomBytes(24);
  const sealed = xchacha20poly1305(kek, nonce, utf8ToBytes(lockAad(dataKey))).encrypt(
    fromBase64Url(dataKey.key),
  );
  const { userId, keyId } = dataKey;
  return { userId, keyId, kdf, nonce: toBase64Url(nonce), ciphertext: toBase64Url(sealed) };
}

export async function unlockDataKey(locked: LockedKey, password: string): Promise<DataKey> {
  const kek = await deriveKey(password, locked.kdf);
  const key = open(kek, locked.nonce, locked.ciphertext, lockAad(locked));
  return { userId: locked.userId, keyId: locked.keyId, key: toBase64Url(key) };
}

export type RecordKind = "task" | "project" | "section";
export type RecordCipher = {
  seal(kind: RecordKind, id: string, value: object): Envelope;
  open<T>(kind: RecordKind, id: string, envelope: Envelope): T;
};

export function recordCipher(dataKey: DataKey): RecordCipher {
  const key = fromBase64Url(dataKey.key);
  const aad = (kind: RecordKind, id: string) =>
    `daylite:e2ee:v1:record\n${dataKey.userId}\n${kind}\n${id.toUpperCase()}\n${dataKey.keyId.toUpperCase()}`;
  return {
    seal(kind, id, value) {
      // A fresh random nonce for every encryption, as the format requires.
      const nonce = randomBytes(24);
      const ciphertext = xchacha20poly1305(key, nonce, utf8ToBytes(aad(kind, id))).encrypt(
        utf8ToBytes(JSON.stringify(value)),
      );
      return {
        version: 1,
        key_id: dataKey.keyId,
        nonce: toBase64Url(nonce),
        ciphertext: toBase64Url(ciphertext),
      };
    },
    open(kind, id, envelope) {
      try {
        return JSON.parse(
          bytesToUtf8(open(key, envelope.nonce, envelope.ciphertext, aad(kind, id))),
        );
      } catch {
        // Content that fails authentication is corrupt or foreign, never empty text.
        throw new Error("Daylite의 암호화된 항목을 읽을 수 없습니다.");
      }
    },
  };
}
