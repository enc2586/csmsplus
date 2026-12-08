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

export async function keyStatus(): Promise<KeyStatus> {
  const { [MODE_KEY]: mode } = await chrome.storage.local.get(MODE_KEY);
  return {
    mode: (mode as KeyStorage | undefined) ?? null,
    unlocked: (await loadDataKey()) !== null,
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

// "Later" on the LMS unlock prompt holds until the browser closes, like the key itself.
const PROMPT_DISMISSED = "dayliteUnlockDismissed";

export function dismissUnlockPrompt(): Promise<void> {
  return chrome.storage.session.set({ [PROMPT_DISMISSED]: true });
}

// The mode to ask for again on LMS pages, or null when nothing should be asked.
export async function unlockPromptMode(): Promise<KeyStorage | null> {
  const { mode, unlocked } = await keyStatus();
  if (unlocked || (mode !== "session" && mode !== "password")) return null;
  const { [PROMPT_DISMISSED]: dismissed } = await chrome.storage.session.get(PROMPT_DISMISSED);
  return dismissed ? null : mode;
}

export async function unlockWithPassword(password: string): Promise<void> {
  const { [LOCKED_KEY]: locked } = await chrome.storage.local.get(LOCKED_KEY);
  if (!locked) throw new Error("이 기기에 저장된 키가 없습니다.");
  const key = await unlockDataKey(locked as LockedKey, password);
  await chrome.storage.session.set({ [DATA_KEY]: key });
}
