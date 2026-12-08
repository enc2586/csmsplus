import { expect, it, vi } from "vite-plus/test";
import { installFakeChrome } from "../test-utils/fake-chrome.ts";
import { forgetDayliteKey, unlockDaylite } from "./daylite.ts";

vi.mock("../shared/daylite/crypto.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../shared/daylite/crypto.ts")>()),
  unwrapDataKey: async () => ({ userId: "u1", keyId: "key", key: "data" }),
}));

it("keeps the key forgotten after an earlier passphrase unlock finishes", async () => {
  const { store, local } = installFakeChrome();
  Object.assign(chrome.storage, { session: local });
  Object.assign(chrome, { permissions: { contains: async () => true } });

  let sendResponse!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => {
    sendResponse = resolve;
  });
  const fetch = vi.fn(() => response);
  vi.stubGlobal("fetch", fetch);
  try {
    const unlock = unlockDaylite({
      action: "dayliteUnlock",
      token: "test",
      passphrase: "test",
      storage: "local",
      password: "",
    });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    const forget = forgetDayliteKey();
    await local.get(null);
    sendResponse(Response.json({}));
    expect(await unlock).toEqual({ ok: true });
    await forget;
    expect(store).not.toHaveProperty("dayliteKey");
    expect(store).not.toHaveProperty("dayliteKeyMode");
  } finally {
    vi.unstubAllGlobals();
  }
});
