import { describe, expect, it } from "vite-plus/test";
import { randomBytes } from "@noble/ciphers/utils.js";
import {
  createDayliteGateway,
  DayliteError,
  DayliteGoneError,
  DayliteLockedError,
} from "./client.ts";
import { type Envelope, recordCipher, toBase64Url } from "./crypto.ts";

type Call = {
  method: string;
  path: string;
  body: unknown;
  auth: string | null;
  ifMatch: string | null;
};

function fakeFetch(respond: (call: Call) => { status?: number; body?: unknown }) {
  const calls: Call[] = [];
  const fetchImpl = async (url: string, init?: RequestInit) => {
    const call = {
      method: init?.method ?? "GET",
      path: new URL(url).pathname + new URL(url).search,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      auth: new Headers(init?.headers).get("authorization"),
      ifMatch: new Headers(init?.headers).get("if-match"),
    };
    calls.push(call);
    const { status = 200, body } = respond(call);
    return new Response(body === undefined ? null : JSON.stringify(body), { status });
  };
  return { calls, fetchImpl };
}

describe("createDayliteGateway", () => {
  it("creates a task in the project and section with the hard deadline", async () => {
    const { calls, fetchImpl } = fakeFetch(() => ({ status: 201, body: { id: "T1" } }));
    const daylite = createDayliteGateway("dl_key", fetchImpl);
    const fields = {
      title: "과제 1",
      description: "d",
      deadline: { date: "2026-10-10", time: "23:59" },
    };
    expect(await daylite.addTask("P1", "S1", fields)).toBe("T1");
    expect(calls).toEqual([
      {
        method: "POST",
        path: "/v1/tasks",
        auth: "Bearer dl_key",
        ifMatch: null,
        body: { ...fields, project_id: "P1", section_id: "S1" },
      },
    ]);
  });

  it("reads every page of projects", async () => {
    const { calls, fetchImpl } = fakeFetch((call) =>
      call.path.includes("cursor=")
        ? { body: { results: [{ id: "P2", name: "B", archived: false }], next_cursor: null } }
        : { body: { results: [{ id: "P1", name: "A", archived: false }], next_cursor: "c 1" } },
    );
    expect(await createDayliteGateway("k", fetchImpl).listProjects()).toEqual([
      { id: "P1", name: "A" },
      { id: "P2", name: "B" },
    ]);
    expect(calls.map((c) => c.path)).toEqual([
      "/v1/projects?limit=200",
      "/v1/projects?limit=200&cursor=c%201",
    ]);
  });

  it("finds a course section in the project before creating one", async () => {
    const { calls, fetchImpl } = fakeFetch((call) =>
      call.method === "GET"
        ? { body: { results: [{ id: "S9", name: "자료구조" }], next_cursor: null } }
        : { status: 201, body: { id: "S10" } },
    );
    const daylite = createDayliteGateway("k", fetchImpl);
    expect(await daylite.findOrCreateSection("P1", "자료구조")).toBe("S9");
    expect(await daylite.findOrCreateSection("P1", "선형대수")).toBe("S10");
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "GET /v1/sections?project_id=P1&limit=200",
      "GET /v1/sections?project_id=P1&limit=200",
      "POST /v1/sections",
    ]);
    expect(calls[2]?.body).toEqual({ project_id: "P1", name: "선형대수" });
  });

  it("closes, updates and deletes by task id", async () => {
    const { calls, fetchImpl } = fakeFetch((call) =>
      call.method === "DELETE" ? { status: 204 } : { body: { id: "T1" } },
    );
    const daylite = createDayliteGateway("k", fetchImpl);
    await daylite.updateTask("T1", { deadline: null });
    await daylite.closeTask("T1");
    await daylite.deleteTask("T1");
    expect(calls.map((c) => `${c.method} ${c.path} ${JSON.stringify(c.body)}`)).toEqual([
      'PATCH /v1/tasks/T1 {"deadline":null}',
      "POST /v1/tasks/T1/close undefined",
      "DELETE /v1/tasks/T1 undefined",
    ]);
  });

  it("reports a deleted task and passes other errors' messages on", async () => {
    const error = (code: string, message: string) => ({ error: { code, message } });
    const gone = fakeFetch(() => ({ status: 404, body: error("not_found", "Task not found.") }));
    await expect(createDayliteGateway("k", gone.fetchImpl).closeTask("T1")).rejects.toBeInstanceOf(
      DayliteGoneError,
    );
    const denied = fakeFetch(() => ({ status: 401, body: error("unauthorized", "Bad key.") }));
    const failure = createDayliteGateway("k", denied.fetchImpl).listProjects();
    await expect(failure).rejects.toBeInstanceOf(DayliteError);
    await expect(failure).rejects.toMatchObject({ status: 401, message: "Bad key." });
  });

  describe("on an encrypted account", () => {
    const cipher = recordCipher({ userId: "u1", keyId: "K1", key: toBase64Url(randomBytes(32)) });
    const sealed = (kind: "project" | "section" | "task", id: string, value: object) => ({
      id,
      encrypted: true,
      encryption: cipher.seal(kind, id, value),
    });

    it("sends only ciphertext for new tasks and sections", async () => {
      const { calls, fetchImpl } = fakeFetch((call) =>
        call.method === "GET"
          ? {
              body: {
                results: [{ ...sealed("section", "S9", { name: "자료구조" }), name: "" }],
                next_cursor: null,
              },
            }
          : { status: 201, body: { id: (call.body as { id: string }).id } },
      );
      const daylite = createDayliteGateway("k", fetchImpl, cipher);
      expect(await daylite.findOrCreateSection("P1", "자료구조")).toBe("S9");
      const sectionId = await daylite.findOrCreateSection("P1", "선형대수");
      const deadline = { date: "2026-10-10", time: "23:59" };
      const taskId = await daylite.addTask("P1", sectionId, {
        title: "과제 1",
        description: "d",
        deadline,
      });

      const [section, task] = calls.filter((c) => c.method === "POST").map((c) => c.body) as {
        id: string;
        encryption: Envelope;
      }[];
      expect(section).toEqual({ id: sectionId, project_id: "P1", encryption: expect.any(Object) });
      expect(cipher.open("section", sectionId, section!.encryption)).toEqual({ name: "선형대수" });
      expect(task).toEqual({
        id: taskId,
        deadline,
        project_id: "P1",
        section_id: sectionId,
        encryption: expect.any(Object),
      });
      expect(taskId).toMatch(/^[0-9A-F-]{36}$/);
      expect(cipher.open("task", taskId, task!.encryption)).toEqual({
        title: "과제 1",
        notes: "d",
      });
      expect(JSON.stringify(calls.map((c) => c.body))).not.toContain("과제 1");
    });

    it("keeps the user's title when the description follows the LMS", async () => {
      const { calls, fetchImpl } = fakeFetch((call) =>
        call.method === "GET"
          ? {
              body: {
                ...sealed("task", "T1", { title: "내가 바꾼 제목", notes: "old" }),
                title: "",
                description: "",
                revision: 7,
              },
            }
          : { body: {} },
      );
      const deadline = { date: "2026-10-11", time: "18:00" };
      await createDayliteGateway("k", fetchImpl, cipher).updateTask("T1", {
        description: "new",
        deadline,
      });
      const patch = calls[1]!;
      expect(patch).toMatchObject({ method: "PATCH", path: "/v1/tasks/T1", ifMatch: "7" });
      const body = patch.body as { deadline: unknown; encryption: Envelope };
      expect(Object.keys(body).sort()).toEqual(["deadline", "encryption"]);
      expect(cipher.open("task", "T1", body.encryption)).toEqual({
        title: "내가 바꾼 제목",
        notes: "new",
      });
    });

    it("reports a locked key instead of reading empty names", async () => {
      const { fetchImpl } = fakeFetch(() => ({
        body: {
          results: [{ ...sealed("project", "P1", { name: "학교" }), name: "" }],
          next_cursor: null,
        },
      }));
      await expect(createDayliteGateway("k", fetchImpl).listProjects()).rejects.toBeInstanceOf(
        DayliteLockedError,
      );
      expect(await createDayliteGateway("k", fetchImpl, cipher).listProjects()).toEqual([
        { id: "P1", name: "학교" },
      ]);
    });
  });
});
