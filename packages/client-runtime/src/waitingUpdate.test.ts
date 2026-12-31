import { expect, it } from "vite-plus/test";

import { runningWorkText, waitingUpdateText } from "./waitingUpdate.ts";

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

it("translates the names that Fox gives, and keeps those it does not know", () => {
  const seen: Array<string> = [];
  const m = ((text: string) => {
    seen.push(text);
    return "translated";
  }) as unknown as Parameters<typeof runningWorkText>[2];
  const install = { kind: "agent", title: "English", holder: "agent-install" } as const;
  expect(runningWorkText([{ ...install, subject: "Codex" }], "en", m)).toBe("translated");
  expect(seen).toHaveLength(1);
  expect(runningWorkText([{ ...install, subject: "Codex" }], "en")).toBe("Installation of Codex");
  expect(runningWorkText([{ ...install, holder: "later-kind" }], "en", m)).toBe("English");
});
