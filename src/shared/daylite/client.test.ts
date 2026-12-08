import { describe, expect, it } from "vite-plus/test";
import { createDayliteGateway, DayliteError, DayliteGoneError } from "./client.ts";

type Call = {
  method: string;
  path: string;
  body: unknown;
  auth: string | null;
};

function fakeFetch(respond: (call: Call) => { status?: number; body?: unknown }) {
  const calls: Call[] = [];
  const fetchImpl = async (url: string, init?: RequestInit) => {
    const call = {
      method: init?.method ?? "GET",
      path: new URL(url).pathname + new URL(url).search,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      auth: new Headers(init?.headers).get("authorization"),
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
});
