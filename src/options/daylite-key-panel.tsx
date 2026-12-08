import { KeyRound, LockOpen } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import {
  DAYLITE_KEY_ITEMS,
  keyStatus,
  type KeyStatus,
  type KeyStorage,
} from "../shared/daylite/key-store.ts";
import type {
  DayliteForgetRequest,
  DayliteUnlockRequest,
  DayliteUnlockResponse,
} from "../shared/messages.ts";
import { Button } from "../ui/shadcn/button.tsx";
import { Input } from "../ui/shadcn/input.tsx";
import { Label } from "../ui/shadcn/label.tsx";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/shadcn/select.tsx";

const STORAGE_LABEL: Record<KeyStorage, string> = {
  session: "브라우저를 닫을 때까지",
  password: "이 기기에 저장 (비밀번호로 보호)",
  local: "이 기기에 저장 (보호 없음)",
};

const STORAGE_HELP: Record<KeyStorage, string> = {
  session: "키를 메모리에만 둡니다. 브라우저를 다시 열면 패스프레이즈를 다시 입력해야 합니다.",
  password:
    "키를 잠금 비밀번호로 암호화해 이 기기에 저장합니다. 브라우저를 다시 열면 잠금 비밀번호만 입력합니다. 짧은 비밀번호는 이 기기의 파일을 가져간 사람이 대입해 볼 수 있습니다.",
  local:
    "키를 암호화하지 않고 이 기기에 저장합니다. 다시 입력할 필요가 없지만, 이 브라우저 프로필에 접근할 수 있는 사람은 Daylite의 암호화된 내용을 읽을 수 있습니다.",
};

function useKeyStatus(): KeyStatus | null {
  const [status, setStatus] = useState<KeyStatus | null>(null);
  useEffect(() => {
    const load = () => void keyStatus().then(setStatus);
    const onChanged = (changes: Record<string, unknown>) =>
      [...DAYLITE_KEY_ITEMS, "dayliteStatus"].some((key) => key in changes) && load();
    load();
    chrome.storage.onChanged.addListener(onChanged);
    return () => chrome.storage.onChanged.removeListener(onChanged);
  }, []);
  return status;
}

function send(request: DayliteUnlockRequest) {
  return chrome.runtime.sendMessage<DayliteUnlockRequest, DayliteUnlockResponse>(request);
}

// Needed only for accounts with Daylite's end-to-end encryption on. Acts right away instead
// of through the save bar, because the passphrase must never be kept in the options.
export function DayliteKeyPanel({ token, disabled }: { token: string; disabled: boolean }) {
  const status = useKeyStatus();
  const [passphrase, setPassphrase] = useState("");
  const [storage, setStorage] = useState<KeyStorage>("session");
  const [password, setPassword] = useState("");
  const [devicePassword, setDevicePassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!status) return null;

  const run = async (request: DayliteUnlockRequest) => {
    setPending(true);
    setError(null);
    try {
      const result = await send(request);
      if ("error" in result) return setError(result.error);
      setPassphrase("");
      setPassword("");
      setDevicePassword("");
    } finally {
      setPending(false);
    }
  };
  const unlock = (event: FormEvent) => {
    event.preventDefault();
    void run({ action: "dayliteUnlock", token, passphrase, storage, password });
  };
  const unlockWithPassword = (event: FormEvent) => {
    event.preventDefault();
    void run({ action: "dayliteUnlockPassword", password: devicePassword });
  };

  return (
    <div className="flex flex-col gap-3 py-4 pl-6 last:pb-0">
      <div className="flex items-center justify-between gap-6">
        <div className="flex flex-col gap-1">
          <Label>종단간 암호화</Label>
          <p className="text-sm text-muted-foreground">
            Daylite에서 암호화를 켠 계정만 필요합니다. 패스프레이즈는 저장하지 않고, 풀어낸 키만
            고른 방식으로 보관합니다.
          </p>
        </div>
        {status.unlocked && status.mode && (
          <div className="flex shrink-0 items-center gap-2">
            <span id="daylite-key-status" className="text-sm text-muted-foreground">
              잠금 해제됨 · {STORAGE_LABEL[status.mode]}
            </span>
            <Button
              id="daylite-forget"
              variant="outline"
              size="sm"
              onClick={() =>
                void chrome.runtime.sendMessage<DayliteForgetRequest>({ action: "dayliteForget" })
              }
            >
              키 지우기
            </Button>
          </div>
        )}
      </div>

      {!status.unlocked && status.mode === "password" && (
        <form className="flex items-center justify-end gap-2" onSubmit={unlockWithPassword}>
          <Input
            id="daylite-device-password"
            type="password"
            autoComplete="off"
            placeholder="잠금 비밀번호"
            className="w-60"
            value={devicePassword}
            onChange={(event) => setDevicePassword(event.target.value)}
          />
          <Button type="submit" disabled={pending || !devicePassword}>
            <LockOpen />
            잠금 해제
          </Button>
        </form>
      )}

      {!status.unlocked && (
        <form className="flex flex-col items-end gap-2" onSubmit={unlock}>
          <Input
            id="daylite-passphrase"
            type="password"
            autoComplete="off"
            placeholder="암호화 패스프레이즈"
            className="w-60"
            disabled={disabled}
            value={passphrase}
            onChange={(event) => setPassphrase(event.target.value)}
          />
          <Select value={storage} onValueChange={(value) => setStorage(value as KeyStorage)}>
            <SelectTrigger id="daylite-key-storage" className="w-60" disabled={disabled}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(STORAGE_LABEL) as KeyStorage[]).map((value) => (
                <SelectItem key={value} value={value}>
                  {STORAGE_LABEL[value]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {storage === "password" && (
            <Input
              id="daylite-key-password"
              type="password"
              autoComplete="new-password"
              placeholder="잠금 비밀번호 (이 기기용)"
              className="w-60"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          )}
          <p className="max-w-md text-right text-xs text-muted-foreground">
            {STORAGE_HELP[storage]}
          </p>
          <Button
            id="daylite-unlock"
            type="submit"
            disabled={disabled || pending || !passphrase || (storage === "password" && !password)}
          >
            <KeyRound />
            {pending ? "키를 푸는 중..." : "패스프레이즈로 잠금 해제"}
          </Button>
        </form>
      )}

      {error && (
        <p id="daylite-key-error" role="alert" className="text-right text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
