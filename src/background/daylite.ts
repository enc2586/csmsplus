import { loadTracked } from "../shared/assignment/tracked.ts";
import { createDayliteGateway, DayliteError } from "../shared/daylite/client.ts";
import { type DayliteStatus, syncDaylite } from "../shared/daylite/sync.ts";
import type { DayliteProjectsResponse } from "../shared/messages.ts";

export const DAYLITE_ORIGIN = "https://api.daylite.me/*";

function describe(error: unknown): string {
  if (error instanceof DayliteError && error.status === 401) return "API 키가 올바르지 않습니다.";
  return error instanceof Error ? error.message : String(error);
}

async function run(): Promise<DayliteStatus | null> {
  const { assignments, excluded, options } = await loadTracked();
  const { enable, token, projectId } = options.daylite;
  if (!enable || !token) return null;
  if (!(await chrome.permissions.contains({ origins: [DAYLITE_ORIGIN] }))) return null;

  let dayliteStatus: DayliteStatus;
  try {
    const gateway = createDayliteGateway(token);
    const counts = await syncDaylite(assignments, excluded, gateway, projectId || null, Date.now());
    dayliteStatus = { state: "ok", at: Date.now(), ...counts };
  } catch (error) {
    dayliteStatus = { state: "error", message: describe(error), at: Date.now() };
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
    return { projects: await createDayliteGateway(token).listProjects() };
  } catch (error) {
    return { error: describe(error) };
  }
}
