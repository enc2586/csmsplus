import { LockOpen, X } from "lucide-react";
import { type FormEvent, StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "../styles/tailwind.css";
import { keyStatus, markUnlockPromptShown, type KeyStorage } from "../shared/daylite/key-store.ts";
import type { DayliteUnlockRequest, DayliteUnlockResponse } from "../shared/messages.ts";
import { loadOptions } from "../shared/options.ts";
import { Button } from "../ui/shadcn/button.tsx";
import { Input } from "../ui/shadcn/input.tsx";
import { followSystemTheme } from "../ui/system-theme.ts";
import { tellPage } from "./protocol.ts";

followSystemTheme();

function App() {
  const [mode, setMode] = useState<KeyStorage | null>(null);
  const [secret, setSecret] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const root = useRef<HTMLFormElement>(null);

  useEffect(() => {
    void keyStatus().then(({ mode }) => {
      if (!mode) return tellPage({ close: true });
      setMode(mode);
      void markUnlockPromptShown();
    });
  }, []);
  // The frame has no size of its own; it takes the height of what it shows.
  useEffect(() => {
    if (!root.current) return;
    const observer = new ResizeObserver(([entry]) =>
      tellPage({ height: Math.ceil(entry!.borderBoxSize[0]!.blockSize) }),
    );
    observer.observe(root.current);
    return () => observer.disconnect();
  }, [mode]);

  if (!mode) return null;
  const withPassword = mode === "password";

  const unlock = async (event: FormEvent) => {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      // Read again: once the key is unlocked or stored another way in settings, this prompt
      // is out of date and must not overwrite that choice.
      const current = await keyStatus();
      if (current.unlocked || current.mode !== mode) return tellPage({ close: true });
      // A session key is unlocked again with the passphrase and kept in the session as before.
      const request: DayliteUnlockRequest = withPassword
        ? { action: "dayliteUnlockPassword", password: secret }
        : {
            action: "dayliteUnlock",
            token: (await loadOptions()).daylite.token,
            passphrase: secret,
            storage: "session",
            password: "",
          };
      const result = await chrome.runtime.sendMessage<DayliteUnlockRequest, DayliteUnlockResponse>(
        request,
      );
      if ("error" in result) return setError(result.error);
      tellPage({ close: true });
    } finally {
      setPending(false);
    }
  };

  return (
    <form
      ref={root}
      onSubmit={(event) => void unlock(event)}
      className="flex flex-col gap-3 rounded-xl border bg-card p-4"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex flex-col gap-1">
          <p className="font-semibold">
            <span className="text-brand">CSMS+</span> Daylite 동기화가 잠겨 있습니다
          </p>
          <p className="text-muted-foreground">
            {withPassword
              ? "잠금 비밀번호를 입력하면 과제 동기화를 이어갑니다."
              : "Daylite 암호화 패스프레이즈를 입력하면 과제 동기화를 이어갑니다."}
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="닫기"
          className="-mt-1 -mr-2 shrink-0"
          onClick={() => tellPage({ close: true })}
        >
          <X />
        </Button>
      </div>
      <Input
        id="unlock-secret"
        type="password"
        autoComplete="off"
        placeholder={withPassword ? "잠금 비밀번호" : "암호화 패스프레이즈"}
        value={secret}
        onChange={(event) => setSecret(event.target.value)}
      />
      {error && (
        <p id="unlock-error" role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={() => tellPage({ close: true })}>
          나중에
        </Button>
        <Button type="submit" disabled={pending || !secret}>
          <LockOpen />
          {pending ? "푸는 중..." : "잠금 해제"}
        </Button>
      </div>
    </form>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
