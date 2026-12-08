export const DAYLITE_API = "https://api.daylite.me/v1";

export type DayliteDeadline = { date: string; time: string | null };
export type DayliteTaskFields = {
  title: string;
  description: string;
  deadline: DayliteDeadline | null;
};
export type DayliteProject = { id: string; name: string };

// The sync rules only need these calls, which keeps them testable without the network.
export type DayliteGateway = {
  listProjects(): Promise<DayliteProject[]>;
  findOrCreateSection(projectId: string, name: string): Promise<string>;
  // A null project puts the task in the Inbox, which is not a project in Daylite.
  addTask(
    projectId: string | null,
    sectionId: string | null,
    fields: DayliteTaskFields,
  ): Promise<string>;
  updateTask(taskId: string, fields: Partial<DayliteTaskFields>): Promise<void>;
  closeTask(taskId: string): Promise<void>;
  deleteTask(taskId: string): Promise<void>;
};

export class DayliteError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
// A task the user deleted in Daylite answers 404; the sync stops touching it.
export class DayliteGoneError extends DayliteError {}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
type Page<T> = { results: T[]; next_cursor: string | null };

const defaultFetch: Fetch = (url, init) => fetch(url, init);

function api(token: string, fetchImpl: Fetch) {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetchImpl(`${DAYLITE_API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.ok) return response.status === 204 ? (undefined as T) : response.json();
    const error = (await response.json().catch(() => null)) as {
      error?: { message?: string };
    } | null;
    const message = error?.error?.message ?? `Daylite 요청 실패 (${response.status})`;
    throw new (response.status === 404 ? DayliteGoneError : DayliteError)(response.status, message);
  }

  async function all<T>(path: string): Promise<T[]> {
    const items: T[] = [];
    let cursor: string | null = null;
    do {
      const separator = path.includes("?") ? "&" : "?";
      const query = `${separator}limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const page: Page<T> = await call("GET", path + query);
      items.push(...page.results);
      cursor = page.next_cursor;
    } while (cursor);
    return items;
  }
  return { call, all };
}

export function createDayliteGateway(
  token: string,
  fetchImpl: Fetch = defaultFetch,
): DayliteGateway {
  const { call, all } = api(token, fetchImpl);
  return {
    async listProjects() {
      const projects = await all<DayliteProject>("/projects");
      return projects.map(({ id, name }) => ({ id, name }));
    },
    async findOrCreateSection(projectId, name) {
      const sections = await all<{ id: string; name: string }>(
        `/sections?project_id=${encodeURIComponent(projectId)}`,
      );
      const found = sections.find((section) => section.name === name);
      if (found) return found.id;
      return (await call<{ id: string }>("POST", "/sections", { project_id: projectId, name })).id;
    },
    async addTask(projectId, sectionId, fields) {
      const body = { ...fields, project_id: projectId, section_id: sectionId };
      return (await call<{ id: string }>("POST", "/tasks", body)).id;
    },
    async updateTask(taskId, fields) {
      await call("PATCH", `/tasks/${taskId}`, fields);
    },
    async closeTask(taskId) {
      await call("POST", `/tasks/${taskId}/close`);
    },
    async deleteTask(taskId) {
      await call("DELETE", `/tasks/${taskId}`);
    },
  };
}
