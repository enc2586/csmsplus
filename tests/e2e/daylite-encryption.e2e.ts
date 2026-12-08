import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { bytesToUtf8, randomBytes, utf8ToBytes } from "@noble/ciphers/utils.js";
import { argon2id } from "@noble/hashes/argon2.js";
import type { BrowserContext, Page, Worker } from "@playwright/test";
import { expect, test } from "./extension.ts";

const PASSPHRASE = "correct horse battery staple";
const USER = "user-1";
const KEY_ID = "0B5E6C1A-7C0D-4B6F-9A3E-2F1D8C4B7A90";

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const unb64 = (text: string) => new Uint8Array(Buffer.from(text, "base64url"));
type Envelope = { nonce: string; ciphertext: string; key_id: string };

// An encrypted Daylite account built the way the docs describe, independently of the extension.
function encryptedAccount() {
  const dataKey = randomBytes(32);
  const salt = randomBytes(16);
  // The smallest costs the docs accept, so the test stays fast.
  const kdf = { alg: "argon2id", m: 19456, t: 2, p: 1 };
  const kek = argon2id(utf8ToBytes(PASSPHRASE), salt, { ...kdf, dkLen: 32 });
  const nonce = randomBytes(24);
  const wrapped = xchacha20poly1305(
    kek,
    nonce,
    utf8ToBytes(`daylite:e2ee:v1:key\n${USER}\n${KEY_ID}`),
  ).encrypt(dataKey);
  const open = (kind: string, id: string, envelope: Envelope) =>
    JSON.parse(
      bytesToUtf8(
        xchacha20poly1305(
          dataKey,
          unb64(envelope.nonce),
          utf8ToBytes(`daylite:e2ee:v1:record\n${USER}\n${kind}\n${id.toUpperCase()}\n${KEY_ID}`),
        ).decrypt(unb64(envelope.ciphertext)),
      ),
    );
  const encryption = {
    user_id: USER,
    state: "on",
    epoch: 1,
    key_id: KEY_ID,
    key: {
      v: 1,
      kdf: { ...kdf, salt: b64(salt) },
      wrap: { nonce: b64(nonce), ciphertext: b64(wrapped) },
    },
  };
  const recordAad = (kind: string, id: string) =>
    utf8ToBytes(`daylite:e2ee:v1:record\n${USER}\n${kind}\n${id.toUpperCase()}\n${KEY_ID}`);
  const seal = (kind: string, id: string, value: object) => {
    const nonce = randomBytes(24);
    const ciphertext = xchacha20poly1305(dataKey, nonce, recordAad(kind, id)).encrypt(
      utf8ToBytes(JSON.stringify(value)),
    );
    return { version: 1, key_id: KEY_ID, nonce: b64(nonce), ciphertext: b64(ciphertext) };
  };
  const project = {
    id: "P1",
    name: "",
    encrypted: true,
    encryption: seal("project", "P1", { name: "학교" }),
  };
  return { encryption, open, project };
}

type Created = { id: string; encryption: Envelope; title?: string; description?: string };

async function fakeDaylite(context: BrowserContext, encryption: unknown, project: unknown) {
  const tasks: Created[] = [];
  const sections: Created[] = [];
  await context.route("https://api.daylite.me/**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === "/v1/encryption") return route.fulfill({ json: encryption });
    if (request.method() === "GET" && pathname === "/v1/projects") {
      return route.fulfill({ json: { results: [project], next_cursor: null } });
    }
    if (request.method() === "GET" && pathname === "/v1/sections") {
      return route.fulfill({ json: { results: [], next_cursor: null } });
    }
    if (request.method() === "POST" && pathname === "/v1/sections") {
      sections.push(request.postDataJSON());
      return route.fulfill({ status: 201, json: request.postDataJSON() });
    }
    if (request.method() === "POST" && pathname === "/v1/tasks") {
      tasks.push(request.postDataJSON());
      return route.fulfill({ status: 201, json: request.postDataJSON() });
    }
    return route.fulfill({ status: 404, json: { error: { code: "not_found", message: "?" } } });
  });
  return { tasks, sections };
}

async function setUp(context: BrowserContext, worker: Worker, extensionId: string) {
  const account = encryptedAccount();
  const daylite = await fakeDaylite(context, account.encryption, account.project);
  // Chrome's permission prompt cannot be clicked from a test.
  await worker.evaluate(() => {
    chrome.permissions.contains = async () => true;
  });
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/src/options/index.html`);
  await page.evaluate(() => chrome.runtime.sendMessage({ action: "syncNow" }));
  await worker.evaluate(() =>
    chrome.storage.local.set({
      options: { daylite: { enable: true, token: "dl_key", projectId: "P1", projectName: "학교" } },
    }),
  );
  await page.reload();
  return { ...account, ...daylite, page };
}

// What a browser restart does to the extension's memory.
const restartBrowser = (worker: Worker) => worker.evaluate(() => chrome.storage.session.clear());

// The frame starts with no height and grows once its form renders; a click before that misses.
async function promptShown(lms: Page) {
  const frame = lms.locator("#csmsplus-daylite-unlock");
  await expect
    .poll(() => frame.evaluate((element) => element.getBoundingClientRect().height))
    .toBeGreaterThan(100);
  return lms.frameLocator("#csmsplus-daylite-unlock");
}

async function unlock(page: Page, storage: string, password?: string) {
  await page.locator("#daylite-passphrase").fill(PASSPHRASE);
  await page.locator("#daylite-key-storage").click();
  await page.getByRole("option", { name: storage }).click();
  if (password) await page.locator("#daylite-key-password").fill(password);
  await page.locator("#daylite-unlock").click();
}

test("an encrypted account syncs only ciphertext once unlocked for the session", async ({
  context,
  extensionId,
  worker,
  storage,
}) => {
  const { page, tasks, sections, open } = await setUp(context, worker, extensionId);

  // Before a key is unlocked nothing is sent, and the popup says why.
  expect(
    await page.evaluate(() => chrome.runtime.sendMessage({ action: "syncDaylite" })),
  ).toMatchObject({ state: "error", locked: true });
  expect(tasks).toEqual([]);
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/src/popup/index.html`);
  await expect(popup.getByText("Daylite 동기화가 잠겨 있습니다.")).toBeVisible();

  // The project list waits for the key, and is asked again once it is unlocked.
  const picker = page.locator("#daylite-project");
  await picker.click();
  await expect(page.locator("[data-slot=command]")).toContainText("암호화 키가 잠겨 있습니다");
  await page.keyboard.press("Escape");

  await page.locator("#daylite-passphrase").fill("wrong passphrase");
  await page.locator("#daylite-unlock").click();
  await expect(page.locator("#daylite-key-error")).toHaveText(
    "암호화 패스프레이즈가 올바르지 않습니다.",
  );

  await unlock(page, "브라우저를 닫을 때까지");
  await expect(page.locator("#daylite-key-status")).toHaveText(
    "잠금 해제됨 · 브라우저를 닫을 때까지",
  );
  await picker.click();
  await expect(page.locator("[data-slot=command]").getByRole("option")).toHaveText([
    "Inbox",
    "학교",
  ]);
  await page.keyboard.press("Escape");
  // Unlocking syncs what was held back.
  await expect.poll(() => tasks.length).toBe(4);
  await expect(popup.getByText("Daylite 동기화가 잠겨 있습니다.")).toBeHidden();

  const [first] = tasks;
  expect(first).not.toHaveProperty("title");
  expect(first).not.toHaveProperty("description");
  expect(open("task", first!.id, first!.encryption)).toMatchObject({ title: "과제 1" });
  expect(open("section", sections[0]!.id, sections[0]!.encryption)).toEqual({ name: "자료구조" });
  // The key stays in memory only.
  expect(Object.keys(await storage.get())).not.toContain("dayliteKey");

  await restartBrowser(worker);
  await expect(page.locator("#daylite-passphrase")).toBeVisible();
  await expect(popup.getByText("Daylite 동기화가 잠겨 있습니다.")).toBeVisible();
});

test("a key kept on the device asks for the device password after a restart", async ({
  context,
  extensionId,
  worker,
  storage,
}) => {
  const { page, tasks } = await setUp(context, worker, extensionId);

  await unlock(page, "이 기기에 저장 (비밀번호로 보호)", "1234");
  await expect(page.locator("#daylite-key-status")).toHaveText(
    "잠금 해제됨 · 이 기기에 저장 (비밀번호로 보호)",
  );
  await expect.poll(() => tasks.length).toBe(4);
  const stored = await storage.get();
  expect(stored).toHaveProperty("dayliteLockedKey");
  expect(stored).not.toHaveProperty("dayliteKey");

  await restartBrowser(worker);
  const devicePassword = page.locator("#daylite-device-password");
  await devicePassword.fill("0000");
  await devicePassword.press("Enter");
  await expect(page.locator("#daylite-key-error")).toHaveText("잠금 비밀번호가 올바르지 않습니다.");
  await devicePassword.fill("1234");
  await devicePassword.press("Enter");
  await expect(page.locator("#daylite-key-status")).toBeVisible();

  // Forgetting the key removes every copy.
  await page.locator("#daylite-forget").click();
  await expect(page.locator("#daylite-passphrase")).toBeVisible();
  expect(Object.keys(await storage.get()).filter((key) => key.startsWith("dayliteKey"))).toEqual(
    [],
  );
  expect(await storage.get()).not.toHaveProperty("dayliteLockedKey");
});

test("a key kept on the device without a password survives a restart", async ({
  context,
  extensionId,
  worker,
  storage,
}) => {
  const { page } = await setUp(context, worker, extensionId);

  await unlock(page, "이 기기에 저장 (보호 없음)");
  await expect(page.locator("#daylite-key-status")).toHaveText(
    "잠금 해제됨 · 이 기기에 저장 (보호 없음)",
  );
  expect(await storage.get()).toHaveProperty("dayliteKey");

  await restartBrowser(worker);
  await page.reload();
  await expect(page.locator("#daylite-key-status")).toBeVisible();
  expect(
    await page.evaluate(() => chrome.runtime.sendMessage({ action: "syncDaylite" })),
  ).toMatchObject({ state: "ok" });
});

test("LMS pages offer to unlock a locked key, out of the page's reach", async ({
  context,
  extensionId,
  worker,
}) => {
  const { page } = await setUp(context, worker, extensionId);
  await unlock(page, "이 기기에 저장 (비밀번호로 보호)", "1234");
  await expect(page.locator("#daylite-key-status")).toBeVisible();

  // Unlocked: nothing is shown on the LMS.
  const lms = await context.newPage();
  await lms.goto("https://lms.gist.ac.kr/");
  await expect(lms.locator("#csmsplus-daylite-unlock")).toHaveCount(0);

  await restartBrowser(worker);
  await lms.reload();
  const frameElement = lms.locator("#csmsplus-daylite-unlock");
  await expect(frameElement).toBeVisible();
  // The form is an extension page, so the LMS page cannot read what is typed.
  expect(await frameElement.getAttribute("src")).toBe(
    `chrome-extension://${extensionId}/src/daylite-unlock/index.html`,
  );
  expect(
    await lms.evaluate(() => {
      try {
        return Boolean(
          (document.getElementById("csmsplus-daylite-unlock") as HTMLIFrameElement).contentDocument,
        );
      } catch {
        return false;
      }
    }),
  ).toBe(false);

  const prompt = await promptShown(lms);
  await expect(prompt.getByText("잠금 비밀번호를 입력하면")).toBeVisible();
  await prompt.locator("#unlock-secret").fill("0000");
  await prompt.getByRole("button", { name: "잠금 해제" }).click();
  await expect(prompt.locator("#unlock-error")).toHaveText("잠금 비밀번호가 올바르지 않습니다.");
  await prompt.locator("#unlock-secret").fill("1234");
  await prompt.getByRole("button", { name: "잠금 해제" }).click();
  await expect(frameElement).toHaveCount(0);
  await expect(page.locator("#daylite-key-status")).toBeVisible();

  // "Later" holds until the browser closes.
  await restartBrowser(worker);
  await lms.reload();
  await (await promptShown(lms)).getByRole("button", { name: "나중에" }).click();
  await expect(frameElement).toHaveCount(0);
  await lms.reload();
  await lms.waitForLoadState("networkidle");
  await expect(frameElement).toHaveCount(0);
});

test("a session key is unlocked again with the passphrase from the LMS", async ({
  context,
  extensionId,
  worker,
}) => {
  const { page } = await setUp(context, worker, extensionId);
  await unlock(page, "브라우저를 닫을 때까지");
  await expect(page.locator("#daylite-key-status")).toBeVisible();
  await restartBrowser(worker);

  const lms = await context.newPage();
  await lms.goto("https://lms.gist.ac.kr/");
  const prompt = await promptShown(lms);
  await expect(prompt.getByText("암호화 패스프레이즈를 입력하면")).toBeVisible();
  await prompt.locator("#unlock-secret").fill(PASSPHRASE);
  await prompt.getByRole("button", { name: "잠금 해제" }).click();
  await expect(lms.locator("#csmsplus-daylite-unlock")).toHaveCount(0);
  await expect(page.locator("#daylite-key-status")).toHaveText(
    "잠금 해제됨 · 브라우저를 닫을 때까지",
  );
});
