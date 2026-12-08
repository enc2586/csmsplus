import { deadlineText } from "./lms-fixtures.ts";
import { expect, test } from "./extension.ts";

type DayliteCall = { method: string; path: string; body: unknown; auth: string | undefined };

test("Daylite gets open assignments in the chosen project and loses excluded ones", async ({
  context,
  extensionId,
  storage,
  worker,
}) => {
  // A fake Daylite: one section list for the project, ids handed out in order.
  const calls: DayliteCall[] = [];
  let next = 1;
  await context.route("https://api.daylite.me/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    // A plaintext account; asked on every run, so it is left out of the recorded calls.
    if (url.pathname === "/v1/encryption") {
      return route.fulfill({ json: { user_id: "u1", state: "off", key_id: null, key: null } });
    }
    calls.push({
      method: request.method(),
      path: url.pathname,
      body: request.postDataJSON() ?? undefined,
      auth: request.headers().authorization,
    });
    if (request.method() === "GET" && url.pathname === "/v1/sections") {
      return route.fulfill({ json: { results: [], next_cursor: null } });
    }
    if (request.method() === "DELETE") return route.fulfill({ status: 204 });
    return route.fulfill({ status: 201, json: { id: `ID${next++}` } });
  });
  // Chrome's permission prompt cannot be clicked from a test.
  await worker.evaluate(() => {
    chrome.permissions.contains = async () => true;
  });

  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/src/options/index.html`);
  await page.evaluate(() => chrome.runtime.sendMessage({ action: "syncNow" }));
  await storage.set({
    options: { daylite: { enable: true, token: "dl_key", projectId: "P1", projectName: "학교" } },
  });

  expect(
    await page.evaluate(() => chrome.runtime.sendMessage({ action: "syncDaylite" })),
  ).toMatchObject({ state: "ok", added: 4 });
  const tasks = calls.filter((c) => c.method === "POST" && c.path === "/v1/tasks");
  // 2 is overdue and 3 is submitted, so neither is added.
  expect(tasks.map((c) => (c.body as { title: string }).title)).toEqual([
    "과제 1",
    "과제 4",
    "과제 5",
    "과제 6",
  ]);
  const [date, time] = deadlineText(10).split(" ");
  expect(tasks[0]).toMatchObject({
    auth: "Bearer dl_key",
    body: { project_id: "P1", section_id: "ID1", deadline: { date, time } },
  });
  expect(calls.find((c) => c.path === "/v1/sections" && c.method === "POST")?.body).toEqual({
    project_id: "P1",
    name: "자료구조",
  });
  expect((await storage.get()).dayliteStatus).toMatchObject({ state: "ok", added: 4 });

  // Excluding an assignment deletes its task without waiting for the next sync.
  const taskOf1 = ((await storage.get())["dayliteTask_u1:1"] as { taskId: string }).taskId;
  await storage.set({ excludedAssignment_1: true });
  await expect
    .poll(() => calls.filter((c) => c.method === "DELETE").map((c) => c.path))
    .toEqual([`/v1/tasks/${taskOf1}`]);
  await expect.poll(async () => (await storage.get())["dayliteTask_u1:1"]).toBeUndefined();

  // Syncing again neither recreates the excluded task nor touches the others.
  const before = calls.length;
  expect(
    await page.evaluate(() => chrome.runtime.sendMessage({ action: "syncDaylite" })),
  ).toMatchObject({ state: "ok", added: 0, removed: 0 });
  expect(calls.slice(before)).toEqual([]);
});

test("turning Daylite on with a chosen project syncs right away", async ({
  context,
  extensionId,
  storage,
}) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/src/options/index.html`);
  // The background run is covered above, so both ends are stubbed to check the page between.
  await page.evaluate(() => {
    const sent: unknown[] = [];
    Object.assign(window, { sent });
    chrome.permissions.request = async () => true;
    chrome.runtime.sendMessage = (async (request: { action: string }) => {
      sent.push(request);
      if (request.action === "dayliteProjects") {
        return {
          projects: [
            { id: "P1", name: "학교" },
            { id: "P2", name: "개인" },
          ],
        };
      }
      return { state: "ok", at: Date.now(), added: 2, updated: 0, closed: 0 };
    }) as typeof chrome.runtime.sendMessage;
  });

  const picker = page.locator("#daylite-project");
  await expect(picker).toBeDisabled();
  await expect(picker).toHaveText("Inbox");
  await page.locator("#daylite-enable").click();
  await page.locator("#daylite-token").fill("dl_key");
  await picker.click();
  const list = page.locator("[data-slot=command]");
  await expect(list.getByRole("option")).toHaveText(["Inbox", "학교", "개인"]);
  await list.getByRole("option", { name: "학교" }).click();
  await expect(picker).toHaveText("학교");

  await page.locator("#save-btn").click();
  const toast = page.locator("[data-sonner-toast]");
  await expect(toast).toContainText("Daylite와 동기화했습니다.");
  await expect(toast).toContainText("과제 2개 추가");
  await expect
    .poll(async () => (await storage.get()).options)
    .toMatchObject({
      daylite: { enable: true, token: "dl_key", projectId: "P1", projectName: "학교" },
    });
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { sent: unknown[] }).sent))
    .toEqual([{ action: "dayliteProjects", token: "dl_key" }, { action: "syncDaylite" }]);
});
