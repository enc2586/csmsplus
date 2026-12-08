import { beforeEach, describe, expect, it } from "vite-plus/test";
import { installFakeChrome } from "../../test-utils/fake-chrome.ts";
import type { ListedAssignment } from "../assignment/groups.ts";
import { type DayliteGateway, DayliteGoneError } from "./client.ts";
import { dayliteTaskFields, dayliteTaskKey, syncDaylite, toDayliteDeadline } from "./sync.ts";

const now = Date.parse("2026-09-30T12:00:00+09:00");
const item = (id: string, deadline: string | null, isSubmitted = false): ListedAssignment => ({
  id,
  url: `https://lms.gist.ac.kr/mod/assign/view.php?id=${id}`,
  title: `과제 ${id}`,
  courseName: "자료구조",
  professor: "",
  deadline,
  isSubmitted,
});

function fakeDaylite() {
  const calls: string[] = [];
  const gone = new Set<string>();
  let next = 1;
  const check = (taskId: string) => {
    if (gone.has(taskId)) throw new DayliteGoneError(404, "Task not found.");
  };
  const gateway: DayliteGateway = {
    async listProjects() {
      return [];
    },
    async findOrCreateSection(projectId, name) {
      calls.push(`section ${projectId} ${name}`);
      return `s-${name}`;
    },
    async addTask(projectId, sectionId, fields) {
      calls.push(
        `add ${projectId}/${sectionId} ${fields.title} ${JSON.stringify(fields.deadline)}`,
      );
      return `t${next++}`;
    },
    async updateTask(taskId, fields) {
      check(taskId);
      calls.push(`update ${taskId} ${JSON.stringify(fields)}`);
    },
    async closeTask(taskId) {
      check(taskId);
      calls.push(`close ${taskId}`);
    },
    async deleteTask(taskId) {
      check(taskId);
      calls.push(`delete ${taskId}`);
    },
  };
  return { gateway, calls, gone };
}

describe("toDayliteDeadline", () => {
  it("keeps the LMS date and time", () => {
    expect(toDayliteDeadline("2026-10-10 23:59")).toEqual({ date: "2026-10-10", time: "23:59" });
    expect(toDayliteDeadline("2025년 12월 10일 (수) 9:05")).toEqual({
      date: "2025-12-10",
      time: "09:05",
    });
    expect(toDayliteDeadline(null)).toBeNull();
    expect(toDayliteDeadline("마감 없음")).toBeNull();
  });
});

describe("syncDaylite", () => {
  let store: Record<string, unknown>;
  beforeEach(() => {
    store = installFakeChrome().store;
  });

  it("adds open assignments once under their course in the chosen project", async () => {
    const { gateway, calls } = fakeDaylite();
    const assignments = [
      item("1", "2026-10-10 23:59"),
      item("2", null),
      item("3", "2026-09-29 12:00"), // already overdue: not added late
      item("4", "2026-10-10 23:59", true), // submitted
      item("5", "2026-10-10 23:59"), // excluded
      { ...item("6", null), courseName: "" },
    ];
    expect(await syncDaylite(assignments, new Set(["5"]), gateway, "P1", now, "u1")).toEqual({
      added: 3,
      updated: 0,
      closed: 0,
      removed: 0,
    });
    await syncDaylite(assignments, new Set(["5"]), gateway, "P1", now, "u1");
    expect(calls).toEqual([
      "section P1 자료구조",
      'add P1/s-자료구조 과제 1 {"date":"2026-10-10","time":"23:59"}',
      "add P1/s-자료구조 과제 2 null",
      "add P1/null 과제 6 null",
    ]);
    expect(store[dayliteTaskKey("u1", "1")]).toMatchObject({
      taskId: "t1",
      deadline: { date: "2026-10-10", time: "23:59" },
      state: "open",
    });
  });

  it("uses the Seoul deadline to decide whether to add an assignment", async () => {
    const { gateway, calls } = fakeDaylite();
    const deadline = "2026-12-08 18:00";
    const due = Date.parse("2026-12-08T18:00:00+09:00");
    await syncDaylite([item("1", deadline)], new Set(), gateway, null, due + 1, "u1");
    expect(calls).toEqual([]);
    await syncDaylite([item("1", deadline)], new Set(), gateway, null, due, "u1");
    expect(calls).toEqual(['add null/null 과제 1 {"date":"2026-12-08","time":"18:00"}']);
  });

  it("puts tasks in the Inbox without sections when no project is chosen", async () => {
    const { gateway, calls } = fakeDaylite();
    await syncDaylite([item("1", null)], new Set(), gateway, null, now, "u1");
    expect(calls).toEqual(["add null/null 과제 1 null"]);
  });

  it("moves the deadline, completes on submission and respects deleted tasks", async () => {
    const { gateway, calls, gone } = fakeDaylite();
    await syncDaylite(
      [item("1", "2026-10-10 23:59"), item("2", "2026-10-11 23:59"), item("3", "2026-10-12 23:59")],
      new Set(),
      gateway,
      "P1",
      now,
      "u1",
    );
    calls.length = 0;
    gone.add("t3");

    const later = [
      item("1", "2026-10-12 18:00"),
      item("2", "2026-10-11 23:59", true),
      item("3", "2026-10-15 23:59"),
    ];
    expect(await syncDaylite(later, new Set(), gateway, "P1", now, "u1")).toEqual({
      added: 0,
      updated: 1,
      closed: 1,
      removed: 0,
    });
    await syncDaylite(later, new Set(), gateway, "P1", now, "u1");
    const { deadline, description } = dayliteTaskFields(later[0]!);
    expect(calls).toEqual([`update t1 ${JSON.stringify({ deadline, description })}`, "close t2"]);
    expect(store[dayliteTaskKey("u1", "2")]).toMatchObject({ state: "closed" });
    expect(store[dayliteTaskKey("u1", "3")]).toMatchObject({ state: "deleted" });
  });

  it("deletes the task of an excluded assignment and adds it back when tracked again", async () => {
    const { gateway, calls } = fakeDaylite();
    const a = [item("1", "2026-10-10 23:59")];
    await syncDaylite(a, new Set(), gateway, "P1", now, "u1");
    calls.length = 0;

    expect(await syncDaylite(a, new Set(["1"]), gateway, "P1", now, "u1")).toMatchObject({
      removed: 1,
    });
    expect(store).not.toHaveProperty(dayliteTaskKey("u1", "1"));
    // Excluded and never added: nothing is created.
    await syncDaylite(a, new Set(["1"]), gateway, "P1", now, "u1");
    await syncDaylite(a, new Set(), gateway, "P1", now, "u1");
    expect(calls).toEqual([
      "delete t1",
      "section P1 자료구조",
      'add P1/s-자료구조 과제 1 {"date":"2026-10-10","time":"23:59"}',
    ]);
  });

  it("forgets an excluded assignment's task the user already deleted", async () => {
    const { gateway, gone } = fakeDaylite();
    const a = [item("1", null)];
    await syncDaylite(a, new Set(), gateway, "P1", now, "u1");
    gone.add("t1");
    expect(await syncDaylite(a, new Set(["1"]), gateway, "P1", now, "u1")).toMatchObject({
      removed: 0,
    });
    expect(store).not.toHaveProperty(dayliteTaskKey("u1", "1"));
  });

  it("deletes a completed task when its assignment is excluded", async () => {
    const { gateway, calls } = fakeDaylite();
    const a = [item("1", "2026-10-10 23:59")];
    await syncDaylite(a, new Set(), gateway, "P1", now, "u1");
    await syncDaylite([item("1", "2026-10-10 23:59", true)], new Set(), gateway, "P1", now, "u1");
    calls.length = 0;
    expect(await syncDaylite(a, new Set(["1"]), gateway, "P1", now, "u1")).toMatchObject({
      removed: 1,
    });
    expect(calls).toEqual(["delete t1"]);
    expect(store).not.toHaveProperty(dayliteTaskKey("u1", "1"));
  });

  it("keeps each account's links when returning to an earlier account", async () => {
    const first = fakeDaylite();
    const second = fakeDaylite();
    const assignments = [item("1", null)];
    await syncDaylite(assignments, new Set(), first.gateway, null, now, "u1");
    await syncDaylite(assignments, new Set(), second.gateway, null, now, "u2");
    await syncDaylite(assignments, new Set(), first.gateway, null, now, "u1");
    expect(first.calls).toEqual(["add null/null 과제 1 null"]);
    expect(second.calls).toEqual(["add null/null 과제 1 null"]);
  });

  it("migrates legacy links to their recorded owner even if another account syncs first", async () => {
    store.dayliteUser = "u1";
    store.dayliteTask_1 = {
      taskId: "existing",
      state: "open",
      deadline: null,
      description: item("1", null).url,
    };
    const first = fakeDaylite();
    const second = fakeDaylite();
    const assignments = [item("1", null)];
    await syncDaylite(assignments, new Set(), second.gateway, null, now, "u2");
    await syncDaylite(assignments, new Set(), first.gateway, null, now, "u1");
    expect(first.calls).toEqual([]);
    expect(second.calls).toEqual(["add null/null 과제 1 null"]);
    expect(store[dayliteTaskKey("u1", "1")]).toMatchObject({ taskId: "existing" });
    expect(store).not.toHaveProperty("dayliteTask_1");
  });

  it("stops with an error when the chosen project is gone", async () => {
    const { gateway } = fakeDaylite();
    gateway.findOrCreateSection = async () => {
      throw new DayliteGoneError(404, "Project not found.");
    };
    await expect(
      syncDaylite([item("1", null)], new Set(), gateway, "P1", now, "u1"),
    ).rejects.toThrow("Project not found.");
    expect(store).not.toHaveProperty(dayliteTaskKey("u1", "1"));
  });
});
