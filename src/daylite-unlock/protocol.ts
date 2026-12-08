// What the unlock frame tells the LMS page that holds it.
export const UNLOCK_FRAME_MESSAGE = "csmsplus:daylite-unlock";
type Body = { height: number; close?: undefined } | { close: true };
export type UnlockFrameMessage = { type: typeof UNLOCK_FRAME_MESSAGE } & Body;

export function tellPage(body: Body) {
  // The page's origin is not known in advance; nothing secret is in the message.
  window.parent.postMessage({ type: UNLOCK_FRAME_MESSAGE, ...body }, "*");
}
