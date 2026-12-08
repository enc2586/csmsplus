import { loadTracked } from "../shared/assignment/tracked.ts";
import {
  createDayliteGateway,
  DayliteError,
  DayliteLockedError,
  fetchEncryption,
} from "../shared/daylite/client.ts";
import { recordCipher, unwrapDataKey, WrongSecretError } from "../shared/daylite/crypto.ts";
import {
  loadDataKey,
  saveDataKey,
  unlockPromptMode,
  unlockWithPassword,
} from "../shared/daylite/key-store.ts";
import { loadOptions } from "../shared/options.ts";
import { type DayliteStatus, syncDaylite } from "../shared/daylite/sync.ts";
import type {
  DayliteProjectsResponse,
  DaylitePromptResponse,
  DayliteUnlockRequest,
  DayliteUnlockResponse,
} from "../shared/messages.ts";

export const DAYLITE_ORIGIN = "https://api.daylite.me/*";

function describe(error: unknown): string {
  if (error instanceof DayliteError && error.status === 401) return "API 키가 올바르지 않습니다.";
  return error instanceof Error ? error.message : String(error);
}

// Asked on every run, so turning encryption on or off in Daylite is followed without setup.
async function gatewayFor(token: string) {
  const encryption = await fetchEncryption(token);
  if (encryption.state === "off") return createDayliteGateway(token);
  if (encryption.state !== "on") {
    throw new DayliteError(
      409,
      "Daylite 암호화 설정을 바꾸는 중입니다. 끝난 뒤 다시 동기화합니다.",
    );
  }
  const key = await loadDataKey();
  // A key for another account or an older encryption key cannot seal anything Daylite accepts.
  if (
    key?.userId !== encryption.user_id ||
    key.keyId.toUpperCase() !== encryption.key_id?.toUpperCase()
  ) {
    throw new DayliteLockedError();
  }
  return createDayliteGateway(token, undefined, recordCipher(key));
}

async function run(): Promise<DayliteStatus | null> {
  const { assignments, excluded, options } = await loadTracked();
  const { enable, token, projectId } = options.daylite;
  if (!enable || !token) return null;
  if (!(await chrome.permissions.contains({ origins: [DAYLITE_ORIGIN] }))) return null;

  let dayliteStatus: DayliteStatus;
  try {
    const gateway = await gatewayFor(token);
    const counts = await syncDaylite(assignments, excluded, gateway, projectId || null, Date.now());
    dayliteStatus = { state: "ok", at: Date.now(), ...counts };
  } catch (error) {
    dayliteStatus = {
      state: "error",
      message: describe(error),
      at: Date.now(),
      ...(error instanceof DayliteLockedError && { locked: true }),
    };
  }
  await chrome.storage.local.set({ dayliteStatus });
  return dayliteStatus;
}

// Runs one at a time: two overlapping runs would both see an assignment without a task and
// add it twice.
let queue: Promise<unknown> = Promise.resolve();
export function runDaylite(): Promise<DayliteStatus | null> {
  const next = queue.then(run, run);
  queue = next.catch(() => {});
  return next;
}

export async function listDayliteProjects(token: string): Promise<DayliteProjectsResponse> {
  if (!(await chrome.permissions.contains({ origins: [DAYLITE_ORIGIN] }))) {
    return { error: "Daylite 접근 권한이 없습니다." };
  }
  try {
    return { projects: await (await gatewayFor(token)).listProjects() };
  } catch (error) {
    return { error: describe(error) };
  }
}

export async function unlockDaylite(request: DayliteUnlockRequest): Promise<DayliteUnlockResponse> {
  try {
    if (request.action === "dayliteUnlockPassword") {
      await unlockWithPassword(request.password);
    } else {
      if (!(await chrome.permissions.contains({ origins: [DAYLITE_ORIGIN] }))) {
        return { error: "Daylite 접근 권한이 없습니다." };
      }
      const key = await unwrapDataKey(request.passphrase, await fetchEncryption(request.token));
      await saveDataKey(key, request.storage, request.password);
    }
  } catch (error) {
    if (error instanceof WrongSecretError) {
      return {
        error:
          request.action === "dayliteUnlock"
            ? "암호화 패스프레이즈가 올바르지 않습니다."
            : "잠금 비밀번호가 올바르지 않습니다.",
      };
    }
    return { error: describe(error) };
  }
  // Tasks held back while locked go out now rather than at the next sync.
  void runDaylite();
  return { ok: true };
}

export async function daylitePrompt(): Promise<DaylitePromptResponse> {
  const { daylite } = await loadOptions();
  return daylite.enable && daylite.token ? unlockPromptMode() : null;
}
