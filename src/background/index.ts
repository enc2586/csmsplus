import { watchOptions } from "../shared/options.ts";
import { BADGE_ALARM, updateBadge } from "./badge.ts";
import {
  daylitePrompt,
  forgetDayliteKey,
  listDayliteProjects,
  runDaylite,
  unlockDaylite,
} from "./daylite.ts";
import { listenForReminderClicks, sendReminders } from "./reminders.ts";
import { runSync, SYNC_ALARM, scheduleSync } from "./sync.ts";
import { listTodoistLabels, runTodoist } from "./todoist.ts";

// Document viewer images are on doc.coursemos.co.kr, which the content script cannot
// fetch across origins, so the service worker downloads them and returns base64.
async function downloadImage(url: string) {
  try {
    const response = await fetch(url);
    if (!response.ok) return { success: false, status: response.status };
    const bytes = new Uint8Array(await response.arrayBuffer());
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return { success: true, data: btoa(binary) };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
}

chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
  if (request.action === "downloadImage") {
    void downloadImage(request.url).then(sendResponse);
  } else if (request.action === "syncNow") {
    void runSync().then(sendResponse);
  } else if (request.action === "syncTodoist") {
    void runTodoist().then(sendResponse);
  } else if (request.action === "todoistLabels") {
    void listTodoistLabels(request.token).then(sendResponse);
  } else if (request.action === "syncDaylite") {
    void runDaylite().then(sendResponse);
  } else if (request.action === "dayliteProjects") {
    void listDayliteProjects(request.token).then(sendResponse);
  } else if (request.action === "dayliteUnlock" || request.action === "dayliteUnlockPassword") {
    void unlockDaylite(request).then(sendResponse);
  } else if (request.action === "dayliteForget") {
    void forgetDayliteKey().then(sendResponse);
  } else if (request.action === "daylitePrompt") {
    void daylitePrompt().then(sendResponse);
  } else {
    return;
  }
  // Keeps the message channel open for the asynchronous response.
  return true;
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === SYNC_ALARM) void runSync();
  if (alarm.name === BADGE_ALARM) {
    void updateBadge();
    void sendReminders();
  }
});

// Alarms survive browser restarts but not every update, so they are re-registered here.
function scheduleAll() {
  void chrome.alarms.create(BADGE_ALARM, { periodInMinutes: 5 });
  void updateBadge();
  return scheduleSync();
}
chrome.runtime.onInstalled.addListener(() => {
  void scheduleAll().then(runSync);
});
chrome.runtime.onStartup.addListener(() => {
  void scheduleAll();
});
watchOptions(() => void scheduleSync());
listenForReminderClicks();

// Sync results, exclusions and options all live in storage, so any change can move the count.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  void updateBadge();
  // Excluding an assignment removes its task right away instead of at the next sync.
  if (Object.keys(changes).some((key) => key.startsWith("excludedAssignment_"))) {
    void runTodoist();
    void runDaylite();
  }
});
