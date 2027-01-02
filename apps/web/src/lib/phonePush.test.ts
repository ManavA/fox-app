import { expect, it } from "vite-plus/test";

import { closeAlertsOf, resolvePhonePushState } from "./phonePush";

const android = {
  isElectron: false,
  isSecureContext: true,
  userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/140.0 Mobile Safari/537.36",
  maxTouchPoints: 5,
  isStandalone: false,
  hasPush: true,
  permission: "default" as const,
};
// Safari offers no push until the page is on the Home Screen.
const iPhone = {
  ...android,
  userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Safari/604.1",
  hasPush: false,
  permission: undefined,
};
const iPad = { ...iPhone, userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari" };

it("opening a chat clears its own alerts and no others", async () => {
  const closed: string[] = [];
  const alert = (url: string) => ({ data: { url }, close: () => void closed.push(url) });
  await closeAlertsOf("/computer/chat-1", {
    getNotifications: () =>
      Promise.resolve([alert("/computer/chat-1"), alert("/computer/chat-2"), alert("/workflows")]),
  });
  expect(closed).toEqual(["/computer/chat-1"]);
});

it.each([
  ["Android over HTTPS", android, "ready"],
  ["any phone without HTTPS", { ...iPhone, isSecureContext: false }, "insecure"],
  ["an iPhone page in Safari", iPhone, "install-first"],
  ["an iPad page in Safari", iPad, "install-first"],
  ["an iPhone Home Screen app", { ...iPhone, isStandalone: true, hasPush: true }, "ready"],
  ["an old iPhone Home Screen app", { ...iPhone, isStandalone: true }, "unsupported"],
  ["a Mac without push", { ...iPad, maxTouchPoints: 0 }, "unsupported"],
  ["notifications turned off", { ...android, permission: "denied" as const }, "blocked"],
  ["the desktop app", { ...android, isElectron: true }, "desktop-app"],
])("tells what %s needs", (_name, browser, state) => {
  expect(resolvePhonePushState(browser)).toBe(state);
});
