import * as NodeModule from "node:module";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { afterEach, expect, it, vi } from "vite-plus/test";

const { UnixTerminal }: { UnixTerminal: { prototype: { kill(signal?: string): void } } } =
  NodeModule.createRequire(import.meta.url)("node-pty/lib/unixTerminal.js");

afterEach(() => vi.restoreAllMocks());

// node-pty's own code, as patched. A real signal to pid -1 reaches every process of the user.
it.skipIf(HostProcess.Platform.defaultValue() === "win32").each([
  { pid: -1, signals: [] },
  { pid: 0, signals: [] },
  { pid: undefined, signals: [] },
  { pid: 4242, signals: [[4242, "SIGHUP"]] },
])("signals only a terminal with its own process (pid $pid)", ({ pid, signals }) => {
  const kill = vi.spyOn(process, "kill").mockReturnValue(true);
  const terminal = Object.create(UnixTerminal.prototype, { pid: { value: pid } });
  terminal.kill();
  expect(kill.mock.calls).toEqual(signals);
});
