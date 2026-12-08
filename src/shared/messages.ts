import type { PageKind, PageOf } from "./sync/pages.ts";
import type { SyncStatus } from "./sync/sync-all.ts";
import type { DayliteProject } from "./daylite/client.ts";
import type { KeyStorage } from "./daylite/key-store.ts";

// The service worker cannot parse HTML, so it hands fetched pages to the offscreen document.
export type ParseRequest = { target: "offscreen"; kind: PageKind; html: string; url: string };
export type ParseResponse<K extends PageKind = PageKind> = PageOf<K>;

export type SyncRequest = { action: "syncNow" };
export type SyncResponse = SyncStatus;

// Answered with the run's TodoistStatus, or null when the service is off.
export type TaskSyncRequest = { action: "syncTodoist" | "syncDaylite" };

// The options page asks with the token being edited, which may not be saved yet.
export type TodoistLabelsRequest = { action: "todoistLabels"; token: string };
export type TodoistLabelsResponse = { labels: string[] } | { error: string };

export type DayliteProjectsRequest = { action: "dayliteProjects"; token: string };
export type DayliteProjectsResponse = { projects: DayliteProject[] } | { error: string };

// Unlocks with the account's encryption passphrase, or with the device password that guards
// a key kept on this device. The passphrase itself is never stored.
export type DayliteUnlockRequest =
  | {
      action: "dayliteUnlock";
      token: string;
      passphrase: string;
      storage: KeyStorage;
      password: string;
    }
  | { action: "dayliteUnlockPassword"; password: string };
export type DayliteUnlockResponse = { ok: true } | { error: string };

// Content scripts cannot read the session area, so LMS pages ask whether to show the prompt.
export type DayliteForgetRequest = { action: "dayliteForget" };
export type DaylitePromptRequest = { action: "daylitePrompt" };
export type DaylitePromptResponse = KeyStorage | null;
