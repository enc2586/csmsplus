import { tz } from "@date-fns/tz";
import { format, isBefore, isValid, parse } from "date-fns";
import type { ListedAssignment } from "../assignment/groups.ts";
import { deadlineFields, formatDeadline, parseDeadline } from "../assignment/status.ts";
import type { TodoistCounts, TodoistStatus } from "../todoist/sync.ts";
import {
  type DayliteDeadline,
  type DayliteGateway,
  DayliteGoneError,
  type DayliteTaskFields,
} from "./client.ts";
import { DAYLITE_KEY_ITEMS } from "./key-store.ts";

export type DayliteCounts = TodoistCounts;
// `locked` marks a run stopped because the account is encrypted and no key is unlocked.
export type DayliteStatus = TodoistStatus & { locked?: boolean };

export type DayliteTaskLink = {
  taskId: string;
  deadline: DayliteDeadline | null;
  description: string;
  state: "open" | "closed" | "deleted";
};

export const dayliteTaskKey = (assignmentId: string) => `dayliteTask_${assignmentId}`;

// The Daylite account the stored task links belong to.
export const DAYLITE_USER = "dayliteUser";

export function isDayliteKey(key: string): boolean {
  return key.startsWith("dayliteTask_") || key === DAYLITE_USER || DAYLITE_KEY_ITEMS.includes(key);
}

// Links point at task ids in one account, so a key for another account starts afresh, while a
// new key for the same account keeps them.
export async function forgetLinksOfOtherAccount(userId: string): Promise<void> {
  const stored = await chrome.storage.local.get(null);
  if (stored[DAYLITE_USER] === userId) return;
  if (stored[DAYLITE_USER]) {
    await chrome.storage.local.remove(
      Object.keys(stored).filter((k) => k.startsWith("dayliteTask_")),
    );
  }
  await chrome.storage.local.set({ [DAYLITE_USER]: userId });
}

const seoul = tz("Asia/Seoul");

// Daylite deadlines keep a wall-clock time, so the LMS deadline goes in as it is, read in
// Korean time so a computer set to another time zone writes the same date.
export function toDayliteDeadline(deadline: string | null): DayliteDeadline | null {
  const fields = deadlineFields(deadline);
  if (!fields) return null;
  const date = parse(fields, "yyyy-M-d H:m", 0, { in: seoul });
  if (!isValid(date)) return null;
  return {
    date: format(date, "yyyy-MM-dd", { in: seoul }),
    time: format(date, "HH:mm", { in: seoul }),
  };
}

export function dayliteTaskFields(a: ListedAssignment): DayliteTaskFields {
  return {
    title: a.title,
    description: [a.url, a.deadline ? `${formatDeadline(a.deadline)}까지` : ""]
      .filter(Boolean)
      .join("\n"),
    deadline: toDayliteDeadline(a.deadline),
  };
}

const sameDeadline = (a: DayliteDeadline | null, b: DayliteDeadline | null) =>
  a?.date === b?.date && a?.time === b?.time;

// Same rules as Todoist: tasks are created for open assignments under a section per course
// in the chosen project (Inbox when none), follow the LMS deadline, complete on submission
// and are deleted when the assignment is excluded from tracking. Tasks the user deleted in
// Daylite are left alone, and assignments already past their deadline are not added late.
export async function syncDaylite(
  assignments: ListedAssignment[],
  excluded: ReadonlySet<string>,
  gateway: DayliteGateway,
  projectId: string | null,
  now: number,
): Promise<DayliteCounts> {
  const counts: DayliteCounts = { added: 0, updated: 0, closed: 0, removed: 0 };
  const stored = await chrome.storage.local.get(assignments.map((a) => dayliteTaskKey(a.id)));
  const sections = new Map<string, Promise<string>>();
  const sectionId = (courseName: string) => {
    // Sections live inside a project, so Inbox tasks go without one.
    if (!projectId || !courseName) return null;
    if (!sections.has(courseName)) {
      sections.set(courseName, gateway.findOrCreateSection(projectId, courseName));
    }
    return sections.get(courseName)!;
  };

  for (const a of assignments) {
    const key = dayliteTaskKey(a.id);
    const link = stored[key] as DayliteTaskLink | undefined;
    if (excluded.has(a.id)) {
      // A completed task goes too; one the user deleted in Daylite is not touched again.
      if (!link || link.state === "deleted") continue;
      try {
        await gateway.deleteTask(link.taskId);
        counts.removed++;
      } catch (error) {
        if (!(error instanceof DayliteGoneError)) throw error;
      }
      // Forgetting the link lets the task come back if the assignment is tracked again.
      await chrome.storage.local.remove(key);
      continue;
    }
    if (link && link.state !== "open") continue;
    const fields = dayliteTaskFields(a);

    if (!link) {
      const due = parseDeadline(a.deadline);
      if (a.isSubmitted || (due && isBefore(due, now))) continue;
      // A missing project is not a gone task: the error reaches the status line instead.
      const taskId = await gateway.addTask(projectId, await sectionId(a.courseName), fields);
      const created: DayliteTaskLink = {
        taskId,
        deadline: fields.deadline,
        description: fields.description,
        state: "open",
      };
      await chrome.storage.local.set({ [key]: created });
      counts.added++;
      continue;
    }
    try {
      if (a.isSubmitted) {
        await gateway.closeTask(link.taskId);
        await chrome.storage.local.set({ [key]: { ...link, state: "closed" } });
        counts.closed++;
      } else if (
        !sameDeadline(link.deadline, fields.deadline) ||
        link.description !== fields.description
      ) {
        // Only the deadline and description follow the LMS; a title the user edited is kept.
        const changed = { deadline: fields.deadline, description: fields.description };
        await gateway.updateTask(link.taskId, changed);
        await chrome.storage.local.set({ [key]: { ...link, ...changed } });
        counts.updated++;
      }
    } catch (error) {
      if (!(error instanceof DayliteGoneError)) throw error;
      await chrome.storage.local.set({ [key]: { ...link, state: "deleted" } });
    }
  }
  return counts;
}
