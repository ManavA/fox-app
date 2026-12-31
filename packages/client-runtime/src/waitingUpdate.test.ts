import { expect, it } from "vite-plus/test";

import { waitingUpdateText } from "./waitingUpdate.ts";

const now = Date.parse("2026-12-31T12:00:00.000Z");
const text = (...blockers: Parameters<typeof waitingUpdateText>[0]["blockers"]) =>
  waitingUpdateText({ blockers }, "en", undefined, now);

it("says what an update waits for and for how long that has worked", () => {
  const login = { kind: "chat", title: "Fix login", since: "2026-12-31T11:20:00.000Z" } as const;
  expect(text(login)).toBe("Waits for: Fix login, working for 40 min");
  expect(text({ ...login, since: "2026-12-31T09:55:00.000Z" })).toBe(
    "Waits for: Fix login, working for 2 h 5 min",
  );
  expect(text(login, { kind: "agent", title: "Codex" })).toBe(
    "Waits for: Fix login, working for 40 min, and 1 more",
  );
  expect(text({ kind: "unknown", title: "Browser recording" })).toBe(
    "Update ready. Waits for Browser recording.",
  );
});
