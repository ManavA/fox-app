import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import type { ResourceMonitorProcessTableEntry } from "@t3tools/contracts/resourceTelemetry";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  type PtyAdapter,
  type PtyExitEvent,
  PtyHostBusyError,
  type PtyProcess,
} from "@t3tools/shared/PtyAdapter";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vite-plus/test";

import * as ProcessRunner from "../processRunner.ts";
import { makeWithOptions } from "./Manager.ts";
import { terminalScreen } from "./terminalScreen.ts";

const node = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const services = Layer.mergeAll(
  node,
  ProcessRunner.layer.pipe(Layer.provide(node)),
  TestClock.layer(),
  Layer.succeed(HostProcess.Platform, "linux"),
);

const command = (text: string) => `\x1b]133;C;cmdline_url=${encodeURIComponent(text)}\x07`;
const prompt = (directory: string, exitCode = 0) =>
  `\x1b]133;D;${exitCode}\x07\x1b]133;A;redraw=0\x07\x1b]7;file://${encodeURI(directory)}\x07$ `;

class Shell {
  readonly pid = 4242;
  readonly writes: string[] = [];
  private readonly data = new Set<(data: string) => void>();
  private readonly exits = new Set<(event: PtyExitEvent) => void>();
  readonly process: PtyProcess = {
    pid: this.pid,
    write: (data) => void this.writes.push(data.toString()),
    resize: () => {},
    kill: () => this.exit({ exitCode: 0, signal: 1 }),
    onData: (listener) => {
      this.data.add(listener);
      return () => this.data.delete(listener);
    },
    onExit: (listener) => {
      this.exits.add(listener);
      return () => this.exits.delete(listener);
    },
  };
  exit(event: PtyExitEvent) {
    for (const listener of this.exits) listener(event);
  }
  receive(data: string) {
    for (const listener of this.data) listener(data);
  }
}

/** One thread folder and one data folder, shared by each start of the server. */
const makeHost = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "terminal-restart-" }),
  );
  const cwd = path.join(root, "project");
  const web = path.join(cwd, "apps web");
  yield* fs.makeDirectory(web, { recursive: true });
  const logsDir = path.join(root, "logs");
  const input = { threadId: "thread", terminalId: "term-1", cwd };
  let processTable: ReadonlyArray<Pick<ResourceMonitorProcessTableEntry, "pid" | "ppid" | "name">> =
    [];

  const start = Effect.fn("startTerminalHost")(function* (
    options: { readonly marks?: boolean } = {},
  ) {
    const scope = yield* Scope.make();
    const shells: Array<Shell & { readonly cwd: string }> = [];
    const manager = yield* makeWithOptions({
      logsDir,
      shellResolver: () => "/bin/bash",
      processKillGraceMs: 1,
      processTable: Effect.sync(() => processTable as never),
      foregroundProcessGroup: (pid) => Effect.succeed(pid),
      shellIntegration: {
        directory: path.join(root, "shell-integration"),
        enabled: Effect.succeed(options.marks ?? true),
      },
      ptyAdapter: {
        spawn: ({ cwd }) =>
          Effect.sync(() => {
            const shell = Object.assign(new Shell(), { cwd });
            shells.push(shell);
            return shell.process;
          }),
      },
    }).pipe(
      Effect.provideService(SpawnExecutableResolution, (name) => name),
      Scope.provide(scope),
    );
    const snapshot = yield* manager.open(input);
    const shell = shells[0]!;
    const outputs = yield* Queue.unbounded<string>();
    yield* manager.subscribe((event) =>
      event.type === "output" ? Queue.offer(outputs, event.data) : Effect.void,
    );
    return {
      manager,
      snapshot,
      shell: {
        cwd: shell.cwd,
        pid: shell.pid,
        writes: shell.writes,
        /** Returns before the server has read the output. */
        send: (data: string) => shell.receive(data),
        /** Returns once the server has read the output. */
        emit: (data: string) =>
          Effect.sync(() => shell.receive(data)).pipe(Effect.andThen(Queue.take(outputs))),
      },
      offer: Effect.map(manager.listMetadata, ([terminal]) => terminal?.interruptedCommand),
      stop: Scope.close(scope, Exit.void),
    };
  });
  return {
    cwd,
    web,
    logsDir,
    input,
    start,
    setProcessTable: (table: typeof processTable) => {
      processTable = table;
    },
  };
});

it.layer(services, { excludeTestServices: true })("terminals after a restart", (it) => {
  it.effect("opens in the last folder and offers the command that was running, once", () =>
    Effect.gen(function* () {
      const host = yield* makeHost;
      const before = yield* host.start();
      yield* before.shell.emit(prompt(host.web));
      yield* before.shell.emit(command("pnpm dev"));
      // ssh and other programs can report folders of their own.
      yield* before.shell.emit(`\x1b]7;file:///srv/other\x07ready`);
      yield* before.stop;

      const after = yield* host.start();
      expect(after.shell.cwd).toBe(host.web);
      expect(yield* after.offer).toBe("pnpm dev");
      expect(after.shell.writes).toEqual([]);

      const run = after.manager.interruptedCommand({ ...host.input, action: "run" });
      yield* Effect.all([run, run], { concurrency: "unbounded" });
      expect(after.shell.writes).toEqual(["pnpm dev\r"]);
      expect(yield* after.offer).toBeUndefined();

      // bash leaves a repeated command out of its history and so out of its report.
      yield* after.shell.emit("\x1b]133;C\x07");
      yield* after.stop;
      const again = yield* host.start();
      expect(yield* again.offer).toBe("pnpm dev");
      yield* again.stop;
    }),
  );

  it.effect.each([
    { typed: "pnpm test", end: true },
    { typed: " TOKEN=x pnpm dev", end: false },
    { typed: "echo a\necho b", end: false },
    { typed: "x".repeat(512), end: false },
    { typed: "claude", end: false },
  ])("offers nothing after $typed", ({ typed, end }) =>
    Effect.gen(function* () {
      const host = yield* makeHost;
      const before = yield* host.start();
      yield* before.shell.emit(prompt(host.web));
      yield* before.shell.emit(command(typed));
      if (end) yield* before.shell.emit(prompt(host.web, 1));
      yield* before.stop;
      const after = yield* host.start();
      expect(yield* after.offer).toBeUndefined();
      expect(after.shell.cwd).toBe(host.web);
      // Starting an agent again would begin another conversation, so the terminal only says so.
      expect(after.snapshot.history.includes("was running here")).toBe(typed === "claude");
      yield* after.stop;
    }),
  );

  it.effect("offers nothing after a full-screen program or once command marks are off", () =>
    Effect.gen(function* () {
      const host = yield* makeHost;
      const editor = yield* host.start();
      yield* editor.shell.emit(prompt(host.web));
      yield* editor.shell.emit(command("vim notes"));
      yield* editor.shell.emit("\x1b[?1049h");
      yield* editor.stop;
      const server = yield* host.start();
      expect(yield* server.offer).toBeUndefined();
      yield* server.shell.emit(prompt(host.web));
      yield* server.shell.emit(command("pnpm dev"));
      yield* server.stop;
      const plain = yield* host.start({ marks: false });
      expect(yield* plain.offer).toBeUndefined();
      yield* plain.stop;
    }),
  );

  it.effect("drops the offer when the person types, and keeps it until then", () =>
    Effect.gen(function* () {
      const host = yield* makeHost;
      const first = yield* host.start();
      yield* first.shell.emit(prompt(host.web));
      yield* first.shell.emit(command("pnpm dev"));
      yield* first.stop;
      const second = yield* host.start();
      yield* second.shell.emit(prompt(host.web));
      yield* second.stop;
      const third = yield* host.start();
      expect(yield* third.offer).toBe("pnpm dev");
      yield* third.manager.write({ ...host.input, data: "\x1b[?1;2c", reply: true });
      expect(yield* third.offer).toBe("pnpm dev");
      yield* third.manager.write({ ...host.input, data: "l" });
      expect(yield* third.offer).toBeUndefined();
      yield* third.manager.interruptedCommand({ ...host.input, action: "run" });
      expect(third.shell.writes).toEqual(["\x1b[?1;2c", "l"]);
      yield* third.stop;
    }),
  );

  it.effect("shows the older lines after the width changed, and one prompt", () =>
    Effect.gen(function* () {
      const clear = "\x1b[0m\x1b[27m\x1b[24m\x1b[J";
      const name = "person@computer invoice-demo %";
      const drawn = `\x1b]133;P;k=i;redraw=0\x07${name} \x1b]133;B\x07`;
      const waiting = `\x1b]133;A;redraw=0\x07\r${clear}${drawn}\x1b[K\x1b[?2004h`;
      const host = yield* makeHost;
      const first = yield* host.start();
      for (const line of ["one", "two", "three"]) {
        yield* first.shell.emit(waiting);
        yield* first.shell.emit(`echo ${line}\r\n${command(`echo ${line}`)}${line}\r\n`);
      }
      yield* first.shell.emit(waiting);
      // At the narrow width the prompt had two rows, so each new drawing starts one row up.
      for (let step = 0; step < 8; step += 1) {
        yield* first.shell.emit(`\r\r\x1b[A${clear}${drawn}`);
      }
      const lines = ["one", "two", "three"].flatMap((line) => [`${name} echo ${line}`, line]);
      const attached = yield* first.manager.open(host.input);
      expect(yield* terminalScreen({ ...attached, cols: 80 }, undefined)).toBe(
        [...lines, name].join("\n"),
      );
      yield* TestClock.adjust("10 seconds");
      yield* first.stop;
      for (let restart = 0; restart < 3; restart += 1) {
        const next = yield* host.start();
        yield* next.shell.emit(waiting);
        const shown = yield* next.manager.open(host.input);
        expect(yield* terminalScreen({ ...shown, cols: 80 }, undefined)).toBe(
          [...lines, name].join("\n"),
        );
        yield* TestClock.adjust("10 seconds");
        yield* next.stop;
      }
    }),
  );

  it.effect("keeps the last output when the server stops right after it", () =>
    Effect.gen(function* () {
      const host = yield* makeHost;
      const first = yield* host.start();
      yield* first.shell.emit("read and not yet saved\r\n");
      first.shell.send("printed at the very ");
      first.shell.send("end\r\n");
      yield* first.stop;
      const next = yield* host.start();
      expect(next.snapshot.history).toContain("read and not yet saved\r\nprinted at the very end");
      yield* next.stop;
    }),
  );

  it.effect("does not take the start of the shell for a program", () =>
    Effect.gen(function* () {
      const host = yield* makeHost;
      const { manager, shell, stop } = yield* host.start();
      host.setProcessTable([{ pid: shell.pid, ppid: 1, name: "spawn-helper" }]);
      yield* manager.listMetadata;
      yield* TestClock.adjust("10 seconds");
      const [starting] = yield* manager.listMetadata;
      expect(starting?.label).toBe("Terminal 1");
      expect(starting?.hasRunningSubprocess).toBe(false);
      host.setProcessTable([{ pid: shell.pid, ppid: 1, name: "vim" }]);
      yield* shell.emit("text");
      yield* TestClock.adjust("10 seconds");
      expect((yield* manager.listMetadata)[0]?.label).toBe("vim");
      yield* stop;
    }),
  );

  it.effect("starts in the project when the last folder is gone, and says so", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const host = yield* makeHost;
      const before = yield* host.start();
      yield* before.shell.emit(prompt(host.web));
      yield* before.stop;
      yield* fs.remove(host.web, { recursive: true });
      const after = yield* host.start();
      expect(after.shell.cwd).toBe(host.cwd);
      expect(after.snapshot.history).toContain(host.web);
      yield* after.stop;
    }),
  );

  it.effect("keeps the record private and deletes it with the terminal", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const host = yield* makeHost;
      const before = yield* host.start();
      yield* before.shell.emit(prompt(host.web));
      yield* before.shell.emit(command("pnpm dev"));
      yield* before.stop;
      const [record] = (yield* fs.readDirectory(host.logsDir)).filter((name) =>
        name.endsWith(".last"),
      );
      expect((yield* fs.stat(path.join(host.logsDir, record!))).mode & 0o777).toBe(0o600);
      const after = yield* host.start();
      yield* after.manager.close({ ...host.input, deleteHistory: true });
      yield* after.stop;
      expect(yield* fs.readDirectory(host.logsDir)).toEqual([]);
    }),
  );

  it.effect("calls a shell idle only after five quiet minutes at an empty prompt", () =>
    Effect.gen(function* () {
      const host = yield* makeHost;
      const { manager, shell, stop } = yield* host.start();
      const root = { pid: shell.pid, ppid: 1, name: "bash" };
      const idle = Effect.map(manager.idleShells, (shells) => shells.length === 1);
      host.setProcessTable([root]);
      expect(yield* idle).toBe(false);
      yield* shell.emit(prompt(host.cwd));
      yield* TestClock.adjust("4 minutes");
      expect(yield* idle).toBe(false);
      yield* TestClock.adjust("1 minute");
      expect(yield* idle).toBe(true);

      // A stopped or background job is a child, even when it is a copy of the shell.
      host.setProcessTable([root, { pid: 4243, ppid: shell.pid, name: "bash" }]);
      expect(yield* idle).toBe(false);
      host.setProcessTable([]);
      expect(yield* idle).toBe(false);
      host.setProcessTable([root]);

      yield* manager.write({ ...host.input, data: "rm -r" });
      yield* TestClock.adjust("1 hour");
      expect(yield* idle).toBe(false);
      yield* manager.write({ ...host.input, data: "\x03" });
      yield* shell.emit(prompt(host.cwd, 130));
      yield* TestClock.adjust("5 minutes");
      expect(yield* idle).toBe(true);
      yield* shell.emit(command("pnpm dev"));
      yield* TestClock.adjust("1 hour");
      expect(yield* idle).toBe(false);
      yield* stop;
    }),
  );
});

/** A terminal host with one shell that no restart of the server ends. */
class LastingShell extends Shell {
  /** ASCII only, so that offsets are string indexes. */
  output = "";
  keep: string | undefined;
  adoptedFrom: number | null | undefined;
  savedTo = 0;
  kills = 0;
  /** Another program holds the host. */
  isBusy = false;
  /** What the host has beside the shell itself: `keep` texts, the newest first. */
  others: ReadonlyArray<string> = [];
  discarded: string[] = [];
  private listener: ((data: string, end: number) => void) | undefined;

  override receive(data: string) {
    this.output += data;
    this.listener?.(data, this.output.length);
  }

  private readonly lastingProcess: PtyProcess = {
    ...this.process,
    lasting: {
      id: "host-1",
      saved: (offset) => void (this.savedTo = offset),
      detach: () => void (this.listener = undefined),
    },
    kill: () => {
      this.kills += 1;
      this.exit({ exitCode: 0, signal: 1 });
    },
    onData: (listener) => {
      this.listener = listener;
      return () => void (this.listener = undefined);
    },
  };

  readonly adapter: PtyAdapter["Service"] = {
    spawn: ({ keep }) =>
      this.isBusy
        ? Effect.fail(new PtyHostBusyError({}))
        : Effect.sync(() => {
            this.keep = keep;
            return this.lastingProcess;
          }),
    survivors: Effect.suspend(() =>
      this.isBusy ? Effect.fail(new PtyHostBusyError({})) : this.found,
    ),
  };

  private readonly found: NonNullable<PtyAdapter["Service"]["survivors"]> = Effect.sync(() =>
    this.keep === undefined
      ? []
      : [this.keep, ...this.others].map((keep, index) => ({
          id: `host-${index + 1}`,
          keep,
          discard: Effect.sync(() => void this.discarded.push(`host-${index + 1}`)),
          cols: 90,
          rows: 30,
          adopt: (from) =>
            Effect.sync(() => {
              this.adoptedFrom = from;
              return {
                process: this.lastingProcess,
                missed: this.output.slice(from ?? 0),
                end: this.output.length,
                lost: false,
              };
            }),
        })),
  );
}

it.layer(services, { excludeTestServices: true })("terminals in the terminal host", (it) => {
  const makeLastingHost = Effect.gen(function* () {
    const { logsDir, input } = yield* makeHost;
    const shell = new LastingShell();
    const start = Effect.fn("startWithTerminalHost")(function* (ends = false) {
      const scope = yield* Scope.make();
      const manager = yield* makeWithOptions({
        logsDir,
        shellResolver: () => "/bin/bash",
        processKillGraceMs: 1,
        processTable: Effect.succeed([]),
        ptyAdapter: shell.adapter,
        endsLastingTerminals: Effect.succeed(ends),
        shellIntegration: {
          directory: `${logsDir}-integration`,
          enabled: Effect.succeed(true),
        },
      }).pipe(
        Effect.provideService(SpawnExecutableResolution, (name) => name),
        Scope.provide(scope),
      );
      const outputs = yield* Queue.unbounded<string>();
      yield* manager.subscribe((event) =>
        event.type === "output" ? Queue.offer(outputs, event.data) : Effect.void,
      );
      return {
        manager,
        emit: (data: string) =>
          Effect.sync(() => shell.receive(data)).pipe(Effect.andThen(Queue.take(outputs))),
        history: Effect.map(manager.open(input), ({ history }) => history),
        stop: Scope.close(scope, Exit.void),
      };
    });
    return { logsDir, input, shell, start };
  });

  it.effect("go on after a restart, with the output from in between", () =>
    Effect.gen(function* () {
      const { input, shell, start } = yield* makeLastingHost;
      const before = yield* start();
      yield* before.manager.open(input);
      yield* before.emit("one\r\n\x1b[3");
      expect(yield* before.manager.idleShells).toHaveLength(1);
      yield* before.stop;
      expect(shell.kills).toBe(0);
      // Not after the sequence that is still open.
      expect(shell.savedTo).toBe("one\r\n".length);
      shell.receive("1mtwo\r\n");

      const after = yield* start();
      expect(yield* after.manager.listMetadata).toMatchObject([
        { terminalId: input.terminalId, status: "running", pid: shell.pid },
      ]);
      expect(yield* after.history).toBe("one\r\n\x1b[31mtwo\r\n");
      yield* after.emit("three\r\n");
      expect(yield* after.history).toBe("one\r\n\x1b[31mtwo\r\nthree\r\n");
      yield* after.manager.write({ ...input, data: "ls\r" });
      expect(shell.writes).toEqual(["ls\r"]);
      yield* after.manager.close(input);
      yield* after.stop;
      expect(shell.kills).toBeGreaterThan(0);
    }),
  );

  it.effect("do not repeat output that came just before the server stopped", () =>
    Effect.gen(function* () {
      const { input, shell, start } = yield* makeLastingHost;
      const before = yield* start();
      yield* before.manager.open(input);
      yield* before.emit("one\r\n");
      // A slow reader holds what comes after the output it got.
      yield* before.manager.subscribe(({ type }) =>
        type === "output" ? Effect.never : Effect.void,
      );
      yield* before.emit("two\r\n");
      shell.receive("three\r\n");
      yield* before.stop;
      const after = yield* start();
      expect(yield* after.history).toBe("one\r\ntwo\r\nthree\r\n");
      yield* after.manager.close(input);
      yield* after.stop;
    }),
  );

  it.effect("lose and repeat nothing after a crash in the middle of a save", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { logsDir, input, shell, start } = yield* makeLastingHost;
      const first = yield* start();
      yield* first.manager.open(input);
      yield* first.emit("one\r\n");
      yield* first.stop;
      const [name] = (yield* fs.readDirectory(logsDir)).filter((name) => name.endsWith(".log"));
      const file = path.join(logsDir, name!);
      const saved = yield* fs.readFileString(file);

      const second = yield* start();
      // A color query that the second server passed on or answered.
      yield* second.emit("two\x1b]11;?\x07\r\n");
      yield* second.stop;
      yield* fs.writeFileString(file, `${saved}tw`);

      const third = yield* start();
      expect(shell.adoptedFrom).toBe("one\r\n".length);
      expect(yield* third.history).toBe("one\r\ntwo\r\n");
      expect(shell.writes).toEqual([]);
      yield* third.stop;
    }),
  );

  it.effect("keep their title and the command that runs", () =>
    Effect.gen(function* () {
      const { input, shell, start } = yield* makeLastingHost;
      const before = yield* start();
      yield* before.manager.open(input);
      yield* before.emit(`${command("make world")}\x1b]2;building\x07working\r\n`);
      yield* before.stop;
      yield* TestClock.adjust("20 seconds");

      const after = yield* start();
      expect(yield* after.manager.listMetadata).toMatchObject([{ programTitle: "building" }]);
      yield* TestClock.adjust("5 seconds");
      yield* after.emit(prompt(input.cwd, 2));
      expect(yield* after.manager.listMetadata).toMatchObject([
        { finishedCommand: { text: "make world", exitCode: 2, durationMs: 25_000 } },
      ]);
      yield* after.stop;
      expect(shell.kills).toBe(0);
    }),
  );

  it.effect("take no other terminal's place", () =>
    Effect.gen(function* () {
      const { input, shell, start } = yield* makeLastingHost;
      const before = yield* start();
      yield* before.manager.open(input);
      yield* before.emit("one\r\n");
      yield* before.stop;
      shell.others = [shell.keep!, "not what a server wrote"];

      const after = yield* start();
      expect(yield* after.history).toBe("one\r\n");
      expect(yield* after.manager.listMetadata).toHaveLength(1);
      expect(shell.discarded.toSorted()).toEqual(["host-2", "host-3"]);
      yield* after.stop;
    }),
  );

  it.effect("say when another program holds the host, and come back on a new try", () =>
    Effect.gen(function* () {
      const { input, shell, start } = yield* makeLastingHost;
      const before = yield* start();
      yield* before.manager.open(input);
      yield* before.emit("one\r\n");
      yield* before.stop;
      shell.isBusy = true;

      const after = yield* start();
      const started: string[] = [];
      yield* after.manager.subscribe((event) =>
        Effect.sync(() => {
          if (event.type === "started") started.push(event.snapshot.history);
        }),
      );
      for (const _ of [1, 2]) {
        const refused = yield* after.manager.open(input);
        expect(refused).toMatchObject({ status: "error", history: "one\r\n" });
        expect(refused.error).toContain("Another program");
      }
      shell.isBusy = false;
      shell.receive("two\r\n");
      expect(yield* after.manager.open(input)).toMatchObject({
        status: "running",
        pid: shell.pid,
        history: "one\r\ntwo\r\n",
      });
      expect(started).toEqual(["one\r\ntwo\r\n"]);
      expect(yield* after.manager.listMetadata).toHaveLength(1);
      expect(shell.discarded).toEqual([]);
      yield* after.emit("three\r\n");
      yield* after.stop;
    }),
  );

  it.effect("cannot print a mark of their own", () =>
    Effect.gen(function* () {
      const { input, shell, start } = yield* makeLastingHost;
      const before = yield* start();
      yield* before.manager.open(input);
      // The second one comes together only once history leaves out the query in it.
      yield* before.emit("one\x1b]6973;host-1;0;\x07two\x1b]6\x1b[6n973;host-1;0;\x07three\r\n");
      yield* before.stop;
      const end = shell.output.length;

      const after = yield* start();
      expect(shell.adoptedFrom).toBe(end);
      const history = yield* after.history;
      for (const text of ["one", "two", "three"]) {
        expect(history.split(text)).toHaveLength(2);
      }
      yield* after.stop;
    }),
  );

  it.effect("end with a server that does not come back", () =>
    Effect.gen(function* () {
      const { input, shell, start } = yield* makeLastingHost;
      const server = yield* start(true);
      yield* server.manager.open(input);
      yield* server.stop;
      expect(shell.kills).toBeGreaterThan(0);
    }),
  );
});
