import { type DataKey, type LockedKey, lockDataKey, unlockDataKey } from "./crypto.ts";

// Where the unwrapped data key lives between browser restarts:
// - "session": memory only (chrome.storage.session); the passphrase is asked again.
// - "password": memory, plus a copy sealed with a device password; the password is asked again.
// - "local": kept on disk as is; nothing is asked again.
export type KeyStorage = "session" | "password" | "local";

// Keys in chrome.storage.local. The session area uses DATA_KEY too.
const MODE_KEY = "dayliteKeyMode";
const DATA_KEY = "dayliteKey";
const LOCKED_KEY = "dayliteLockedKey";
export const DAYLITE_KEY_ITEMS = [MODE_KEY, DATA_KEY, LOCKED_KEY];

export type KeyStatus = { mode: KeyStorage | null; unlocked: boolean };

// A key the last run found locked out (another account, or a new key in Daylite) is held but
// not usable, so it counts as locked and can be replaced.
export async function keyStatus(): Promise<KeyStatus> {
  const { [MODE_KEY]: mode, dayliteStatus } = await chrome.storage.local.get([
    MODE_KEY,
    "dayliteStatus",
  ]);
  const rejected = (dayliteStatus as { locked?: boolean } | undefined)?.locked === true;
  return {
    mode: (mode as KeyStorage | undefined) ?? null,
    unlocked: !rejected && (await loadDataKey()) !== null,
  };
}

export async function loadDataKey(): Promise<DataKey | null> {
  const inMemory = (await chrome.storage.session.get(DATA_KEY))[DATA_KEY];
  const onDisk = (await chrome.storage.local.get(DATA_KEY))[DATA_KEY];
  return ((inMemory ?? onDisk) as DataKey | undefined) ?? null;
}

export async function forgetDataKey(): Promise<void> {
  await chrome.storage.session.remove(DATA_KEY);
  await chrome.storage.local.remove(DAYLITE_KEY_ITEMS);
}

export async function saveDataKey(key: DataKey, mode: KeyStorage, password = ""): Promise<void> {
  if (mode === "password" && !password) throw new Error("잠금 비밀번호를 입력하세요.");
  // Sealed before anything is removed, so a failure leaves the previous choice in place.
  const locked = mode === "password" ? await lockDataKey(key, password) : null;
  await forgetDataKey();
  if (mode === "local") await chrome.storage.local.set({ [DATA_KEY]: key });
  else await chrome.storage.session.set({ [DATA_KEY]: key });
  await chrome.storage.local.set({ [MODE_KEY]: mode, ...(locked && { [LOCKED_KEY]: locked }) });
}

// LMS pages offer to unlock once per browser session: ignored or closed, it is not asked again
// on every page, and the popup and settings still show the lock.
const PROMPT_SHOWN = "dayliteUnlockPrompted";

// Marked by the prompt once it renders, since a page replaced right away never showed it.
export function markUnlockPromptShown(): Promise<void> {
  return chrome.storage.session.set({ [PROMPT_SHOWN]: true });
}

// The mode to ask for on this LMS page, or null when nothing should be asked.
export async function unlockPromptMode(): Promise<KeyStorage | null> {
  const { mode, unlocked } = await keyStatus();
  if (unlocked || (mode !== "session" && mode !== "password")) return null;
  const { [PROMPT_SHOWN]: shown } = await chrome.storage.session.get(PROMPT_SHOWN);
  return shown ? null : mode;
}

export async function unlockWithPassword(password: string): Promise<void> {
  const { [LOCKED_KEY]: locked } = await chrome.storage.local.get(LOCKED_KEY);
  if (!locked) throw new Error("이 기기에 저장된 키가 없습니다.");
  const key = await unlockDataKey(locked as LockedKey, password);
  await chrome.storage.session.set({ [DATA_KEY]: key });
}
