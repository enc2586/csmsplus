import type { DaylitePromptRequest, DaylitePromptResponse } from "../../shared/messages.ts";
import { UNLOCK_FRAME_MESSAGE, type UnlockFrameMessage } from "../../daylite-unlock/protocol.ts";

// Like a password manager's inline prompt: when Daylite sync waits for a key, LMS pages offer
// to unlock it. The form lives in an extension frame, out of reach of the page's scripts.
async function showPrompt() {
  const request: DaylitePromptRequest = { action: "daylitePrompt" };
  const mode = await chrome.runtime.sendMessage<DaylitePromptRequest, DaylitePromptResponse>(
    request,
  );
  if (!mode) return;

  const frame = document.createElement("iframe");
  frame.src = chrome.runtime.getURL("src/daylite-unlock/index.html");
  frame.title = "CSMS+ Daylite 잠금 해제";
  frame.id = "csmsplus-daylite-unlock";
  Object.assign(frame.style, {
    position: "fixed",
    top: "16px",
    right: "16px",
    width: "360px",
    height: "0",
    border: "0",
    borderRadius: "12px",
    boxShadow: "0 8px 30px rgb(0 0 0 / 0.2)",
    zIndex: "2147483647",
  });
  addEventListener("message", (event) => {
    // Only the frame itself may resize or close it; the page can post messages too.
    if (event.source !== frame.contentWindow) return;
    const data = event.data as UnlockFrameMessage;
    if (data?.type !== UNLOCK_FRAME_MESSAGE) return;
    if (data.close) frame.remove();
    else frame.style.height = `${data.height}px`;
  });
  document.documentElement.append(frame);
}

void showPrompt();
