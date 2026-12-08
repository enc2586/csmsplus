import type { DayliteEncryption, Envelope, RecordCipher, RecordKind } from "./crypto.ts";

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
// The account is encrypted and this browser holds no key for it.
export class DayliteLockedError extends DayliteError {
  constructor() {
    super(0, "Daylite 암호화 키가 잠겨 있습니다. 설정에서 잠금을 해제하세요.");
  }
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
type Page<T> = { results: T[]; next_cursor: string | null };
// Protected text is empty on encrypted records; the envelope holds it.
type Sealed = { id: string; encrypted?: boolean; encryption?: Envelope | null };
type Named = Sealed & { name: string };
type Task = Sealed & { title: string; description: string; revision: number };

const defaultFetch: Fetch = (url, init) => fetch(url, init);

function api(token: string, fetchImpl: Fetch) {
  async function call<T>(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<T> {
    const response = await fetchImpl(`${DAYLITE_API}${path}`, {
      method,
      headers: {
        ...headers,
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

export function fetchEncryption(
  token: string,
  fetchImpl: Fetch = defaultFetch,
): Promise<DayliteEncryption> {
  return api(token, fetchImpl).call("GET", "/encryption");
}

// Without a cipher the account is treated as plaintext; meeting an encrypted record then
// means the key is missing. With one, protected text is sealed on this device and only
// ciphertext reaches Daylite.
export function createDayliteGateway(
  token: string,
  fetchImpl: Fetch = defaultFetch,
  cipher: RecordCipher | null = null,
): DayliteGateway {
  const { call, all } = api(token, fetchImpl);
  const read = <T>(kind: RecordKind, record: Sealed, plain: T): T => {
    if (!record.encrypted || !record.encryption) return plain;
    if (!cipher) throw new DayliteLockedError();
    return cipher.open<T>(kind, record.id, record.encryption);
  };
  const nameOf = (kind: RecordKind, record: Named) =>
    read(kind, record, { name: record.name }).name;
  // Encrypted creates carry an id made here, because the ciphertext is bound to it.
  const create = (kind: RecordKind, protectedFields: object) => {
    const id = crypto.randomUUID().toUpperCase();
    return { id, encryption: cipher!.seal(kind, id, protectedFields) };
  };

  return {
    async listProjects() {
      const projects = await all<Named>("/projects");
      return projects.map((project) => ({ id: project.id, name: nameOf("project", project) }));
    },
    async findOrCreateSection(projectId, name) {
      const sections = await all<Named>(`/sections?project_id=${encodeURIComponent(projectId)}`);
      const found = sections.find((section) => nameOf("section", section) === name);
      if (found) return found.id;
      const body = cipher ? create("section", { name }) : { name };
      return (await call<{ id: string }>("POST", "/sections", { ...body, project_id: projectId }))
        .id;
    },
    async addTask(projectId, sectionId, { title, description, deadline }) {
      const text = cipher ? create("task", { title, notes: description }) : { title, description };
      const body = { ...text, deadline, project_id: projectId, section_id: sectionId };
      return (await call<{ id: string }>("POST", "/tasks", body)).id;
    },
    async updateTask(taskId, fields) {
      const { title, description, ...metadata } = fields;
      if (!cipher || (title === undefined && description === undefined)) {
        await call("PATCH", `/tasks/${taskId}`, fields);
        return;
      }
      // The envelope is replaced whole, so the title the user may have edited is read first,
      // and If-Match keeps an edit made in between from being overwritten.
      const task = await call<Task>("GET", `/tasks/${taskId}`);
      const current = read("task", task, { title: task.title, notes: task.description });
      const encryption = cipher.seal("task", task.id, {
        title: title ?? current.title,
        notes: description ?? current.notes,
      });
      await call(
        "PATCH",
        `/tasks/${taskId}`,
        { ...metadata, encryption },
        { "If-Match": String(task.revision) },
      );
    },
    async closeTask(taskId) {
      await call("POST", `/tasks/${taskId}/close`);
    },
    async deleteTask(taskId) {
      await call("DELETE", `/tasks/${taskId}`);
    },
  };
}
