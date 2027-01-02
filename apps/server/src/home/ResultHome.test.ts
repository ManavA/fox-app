import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  ProjectId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as CopyStart from "./copyStart.ts";
import { makeHomeStore } from "./homeStore.ts";
import * as ResultHome from "./ResultHome.ts";

const codex = {
  driver: ProviderDriverKind.make("codex"),
  instanceId: ProviderInstanceId.make("codex"),
  model: "codex-test",
};
const projectId = ProjectId.make("project:home");
const NUMBERS = `${Array.from({ length: 30 }, (_, at) => `line ${at + 1}`).join("\n")}\n`;

const makeMachine = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const cwd = yield* checkpointWorkspace("home");
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "fox-home-" });
  const databaseLayer = SqlitePersistence.layerFromPath(path.join(directory, "state.sqlite")).pipe(
    Layer.provide(NodeServices.layer),
  );
  const turns: Array<McpToolkitSupport.ScriptedStartedTurn> = [];
  const serverLayer = () =>
    ResultHome.layer.pipe(
      Layer.provideMerge(
        McpToolkitSupport.makeMcpTestBaseLayer({
          prefix: "fox-home-",
          name: "home",
          projectFolder: cwd,
          databaseLayer,
          adapterRegistry: ProviderAdapterRegistry.layerFromAdapters([
            McpToolkitSupport.makeScriptedProviderAdapter({
              ...codex,
              cwd,
              capabilities: CodexProviderCapabilities,
              turns,
            }),
          ]),
          recoverOnStartup: true,
        }),
      ),
      Layer.fresh,
    );

  /** Looks again after each event of the server. */
  const until = Effect.fnUntraced(function* <A, E, R>(
    look: Effect.Effect<A, E, R>,
    ready: (value: A) => boolean,
  ) {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sink = yield* EventSink.EventSinkV2;
    const events = orchestrator.streamDomainEventsFrom(yield* sink.latestSequence());
    if (ready(yield* look)) return;
    yield* events.pipe(
      Stream.mapEffect(() => look),
      Stream.filter(ready),
      Stream.runHead,
      Effect.timeout("60 seconds"),
    );
  });
  const started = (threadId: ThreadId, times = 1) =>
    until(
      Effect.sync(() => turns.filter(({ turn }) => turn.threadId === threadId).length),
      (count) => count >= times,
    );
  /** Ends the chat's turn, whose tools reported these edits. */
  const end = Effect.fnUntraced(function* (
    threadId: ThreadId,
    edits: ReadonlyArray<string> = [],
    command = false,
  ) {
    const { turn, events } = turns.findLast((entry) => entry.turn.threadId === threadId)!;
    const now = yield* DateTime.now;
    const driver = turn.providerThread.driver;
    const providerTurn = {
      id: `provider-turn:${turn.attemptId}`,
      providerThreadId: turn.providerThread.id,
      nodeId: turn.rootNodeId,
      runAttemptId: turn.attemptId,
      nativeTurnRef: null,
      ordinal: turn.providerTurnOrdinal,
      status: "completed",
      startedAt: now,
      completedAt: now,
    } as Extract<
      ProviderAdapter.ProviderAdapterEvent,
      { type: "provider_turn.updated" }
    >["providerTurn"];
    const item = (name: string, ordinal: number) => ({
      id: TurnItemId.make(`item:${name}:${turn.attemptId}`),
      threadId,
      runId: turn.runId,
      nodeId: turn.rootNodeId,
      providerThreadId: turn.providerThread.id,
      providerTurnId: providerTurn.id,
      nativeItemRef: null,
      parentItemId: null,
      ordinal,
      status: "completed" as const,
      title: null,
      startedAt: now,
      completedAt: now,
      updatedAt: now,
    });
    const all: ReadonlyArray<ProviderAdapter.ProviderAdapterEvent> = [
      ...edits.map((file, at) => ({
        type: "turn_item.updated" as const,
        driver,
        turnItem: {
          ...item(`edit-${at}`, at + 1),
          type: "file_change" as const,
          fileName: file,
          changes: [{ path: file, operation: "update" }],
        },
      })),
      ...(command
        ? [
            {
              type: "turn_item.updated" as const,
              driver,
              turnItem: {
                ...item("command", 90),
                type: "command_execution" as const,
                input: "make",
                cwd,
                exitCode: 0,
              },
            },
          ]
        : []),
      { type: "provider_turn.updated", driver, providerTurn },
      {
        type: "turn.terminal",
        driver,
        providerThreadId: turn.providerThread.id,
        providerTurnId: providerTurn.id,
        runOrdinal: turn.runOrdinal,
        status: "completed",
        failure: null,
        threadDisposition: "reusable",
      },
    ];
    yield* Effect.forEach(all, (event) => Queue.offer(events, event), { discard: true });
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* until(
      orchestrator.getThreadShell(threadId),
      (shell) => shell !== null && shell.activeRunId === null,
    );
  });
  return { cwd, turns, serverLayer, started, end, until };
});
type Machine = Effect.Success<typeof makeMachine>;

const openProject = (machine: Machine) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const git = yield* GitVcsDriver.GitVcsDriver;
    yield* fs.writeFileString(`${machine.cwd}/list.txt`, NUMBERS);
    yield* git.execute({ operation: "test", cwd: machine.cwd, args: ["add", "."] });
    yield* git.execute({ operation: "test", cwd: machine.cwd, args: ["commit", "-m", "List"] });
    yield* (yield* ProjectService.ProjectService).create({
      commandId: CommandId.make("create-project"),
      projectId,
      title: "Home",
      workspaceRoot: machine.cwd,
    });
  });

const launch = Effect.fnUntraced(function* (machine: Machine, name: string, ownCopy: boolean) {
  const threadId = ThreadId.make(`thread:${name}`);
  yield* (yield* ThreadLaunch.ThreadLaunchService).launch({
    commandId: CommandId.make(`launch:${name}`),
    threadId,
    projectId,
    title: name,
    modelSelection: { instanceId: codex.instanceId, model: codex.model },
    runtimeMode: "full-access",
    interactionMode: "default",
    workspaceStrategy: ownCopy
      ? { type: "worktree", baseRef: "main", includeChanges: true }
      : { type: "root" },
    initialMessage: {
      messageId: MessageId.make(`message:${name}`),
      text: name,
      attachments: [],
    },
    createdBy: "user",
    creationSource: "web",
  });
  yield* machine.started(threadId);
  const shell = yield* (yield* Orchestrator.OrchestratorV2).getThreadShell(threadId);
  return { threadId, copy: shell!.worktreePath! };
});

const onMachine = <E, R>(test: (machine: Machine) => Effect.Effect<void, E, R>) =>
  Effect.flatMap(makeMachine, test).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.live("brings results of three chats home and takes one back", () =>
  onMachine((machine) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* ResultHome.ResultHome;
      yield* openProject(machine);
      const list = `${machine.cwd}/list.txt`;
      yield* fs.writeFileString(`${machine.cwd}/mine.txt`, "not committed\n");

      const one = yield* launch(machine, "one", true);
      const two = yield* launch(machine, "two", true);
      const three = yield* launch(machine, "three", true);
      expect(yield* fs.readFileString(`${one.copy}/mine.txt`)).toBe("not committed\n");
      expect((yield* home.status(one.threadId)).state).toBe("working");
      expect(
        yield* Effect.flip(home.add({ threadId: one.threadId, kind: "changes" })),
      ).toMatchObject({ code: "busy" });
      const edit = (copy: string, from: string, to: string) =>
        fs.writeFileString(`${copy}/list.txt`, NUMBERS.replace(from, to));
      yield* edit(one.copy, "line 1\n", "line one\n");
      yield* edit(two.copy, "line 15\n", "line fifteen\n");
      yield* edit(three.copy, "line 1\n", "first line\n");
      for (const { threadId } of [one, two, three]) yield* machine.end(threadId, ["list.txt"]);

      expect(yield* home.status(one.threadId)).toMatchObject({ state: "ready", files: 1 });
      const { settledPlaces } = yield* makeHomeStore;
      expect(yield* settledPlaces).toEqual([]);
      const first = yield* home.add({ threadId: one.threadId, kind: "changes" });
      expect(first).toMatchObject({ state: "added", added: { kind: "changes", files: 1 } });
      expect(yield* home.add({ threadId: two.threadId, kind: "changes" })).toMatchObject({
        state: "added",
      });
      expect(yield* fs.readFileString(list)).toBe(
        NUMBERS.replace("line 1\n", "line one\n").replace("line 15\n", "line fifteen\n"),
      );

      expect(yield* home.status(three.threadId)).toMatchObject({
        state: "clash",
        clashes: [{ path: "list.txt", reason: "lines" }],
      });
      const before = yield* fs.readFileString(list);
      expect(
        yield* Effect.flip(home.add({ threadId: three.threadId, kind: "changes" })),
      ).toMatchObject({ code: "clash" });
      expect(yield* fs.readFileString(list)).toBe(before);
      expect((yield* home.fit(three.threadId)).state).toBe("fitting");
      yield* machine.started(three.threadId, 2);
      expect(new Set(yield* settledPlaces)).toEqual(new Set([one.copy, two.copy]));
      expect(yield* fs.readFileString(`${three.copy}/list.txt`)).toContain("<<<<<<<");
      const { turn } = machine.turns.findLast(({ turn }) => turn.threadId === three.threadId)!;
      expect(JSON.stringify(turn.message)).toContain("list.txt");
      yield* fs.writeFileString(
        `${three.copy}/list.txt`,
        before.replace("line one\n", "first line one\n"),
      );
      yield* machine.end(three.threadId, ["list.txt"]);
      expect((yield* home.status(three.threadId)).state).toBe("ready");
      yield* home.add({ threadId: three.threadId, kind: "changes" });
      expect(yield* fs.readFileString(list)).toContain("first line one\n");

      const twoAdded = (yield* home.status(two.threadId)).added!;
      expect((yield* home.undo({ threadId: two.threadId, id: twoAdded.id })).state).toBe("ready");
      expect(new Set(yield* settledPlaces)).toEqual(new Set([one.copy, two.copy, three.copy]));
      const after = yield* fs.readFileString(list);
      expect(after).toContain("line 15\n");
      expect(after).toContain("first line one\n");
      expect(yield* fs.readFileString(`${machine.cwd}/mine.txt`)).toBe("not committed\n");

      expect(yield* Effect.flip(home.removeCopy({ threadId: two.threadId }))).toMatchObject({
        code: "has-work",
      });
      yield* fs.writeFileString(`${one.copy}/.gitignore`, ".gitignore\nnode_modules\n.secret*\n");
      yield* fs.makeDirectory(`${one.copy}/node_modules`);
      yield* fs.writeFileString(`${one.copy}/node_modules/a.js`, "a\n");
      yield* fs.writeFileString(`${one.copy}/.secret`, "only here\n");
      expect(yield* home.status(one.threadId)).toMatchObject({
        state: "added",
        ignored: { files: [".gitignore", ".secret"], count: 2 },
      });
      const seen = (yield* home.status(one.threadId)).ignored!.revision;
      expect(yield* Effect.flip(home.removeCopy({ threadId: one.threadId }))).toMatchObject({
        code: "has-work",
        message: expect.stringContaining(".secret"),
      });
      yield* fs.writeFileString(`${one.copy}/.secret.bak`, "came later\n");
      expect(yield* Effect.flip(home.removeCopy({ threadId: one.threadId, seen }))).toMatchObject({
        code: "has-work",
      });
      expect(yield* fs.exists(`${one.copy}/.secret`)).toBe(true);
      yield* fs.remove(`${one.copy}/.secret.bak`);
      const git = yield* GitVcsDriver.GitVcsDriver;
      const hide = (flag: string) =>
        git.execute({
          operation: "test",
          cwd: one.copy,
          args: ["update-index", flag, "list.txt"],
        });
      yield* hide("--assume-unchanged");
      expect(yield* Effect.flip(home.removeCopy({ threadId: one.threadId, seen }))).toMatchObject({
        code: "has-work",
      });
      yield* hide("--no-assume-unchanged");
      expect(yield* home.removeCopy({ threadId: one.threadId, seen })).toMatchObject({
        state: "added",
        copyExists: false,
      });
      expect(yield* fs.exists(one.copy)).toBe(false);
      expect(
        yield* Effect.flip(home.undo({ threadId: one.threadId, id: first.added!.id })),
      ).toMatchObject({ code: "clash" });

      // The chat goes on: its copy comes back with the project's present files.
      yield* git.execute({
        operation: "test",
        cwd: machine.cwd,
        args: ["worktree", "add", "--detach", one.copy],
      });
      yield* Effect.gen(function* () {
        const start = yield* CopyStart.CopyStart;
        yield* start.again({ threadId: one.threadId, copy: one.copy, folder: machine.cwd });
      }).pipe(Effect.provide(CopyStart.layer));
      expect(yield* fs.readFileString(`${one.copy}/mine.txt`)).toBe("not committed\n");
      expect(yield* fs.readFileString(`${one.copy}/list.txt`)).toBe(after);
      expect((yield* home.status(one.threadId)).files).toBe(0);
    }).pipe(Effect.provide(machine.serverLayer())),
  ),
);

it.live("brings home the earlier steps with a chat that went on from one of them", () =>
  onMachine((machine) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const git = yield* GitVcsDriver.GitVcsDriver;
      const home = yield* ResultHome.ResultHome;
      yield* openProject(machine);
      const run = (cwd: string, ...args: ReadonlyArray<string>) =>
        git.execute({ operation: "test", cwd, args });
      const first = yield* launch(machine, "first", true);
      yield* fs.writeFileString(`${first.copy}/early.txt`, "step 1\n");
      yield* run(first.copy, "add", ".");
      const files = (yield* run(first.copy, "stash", "create")).stdout.trim();
      yield* fs.writeFileString(`${first.copy}/late.txt`, "step 2\n");
      yield* machine.end(first.threadId, ["early.txt", "late.txt"]);

      const again = yield* launch(machine, "again", true);
      yield* run(again.copy, "checkout", files, "--", ".");
      yield* home.continueFrom({
        source: first.threadId,
        threadId: again.threadId,
        copy: again.copy,
        files,
      });
      yield* fs.writeFileString(`${again.copy}/new.txt`, "other way\n");
      yield* machine.end(again.threadId, ["new.txt"]);

      expect(yield* home.add({ threadId: again.threadId, kind: "changes" })).toMatchObject({
        state: "added",
        added: { files: 2 },
      });
      expect(yield* fs.readFileString(`${machine.cwd}/early.txt`)).toBe("step 1\n");
      expect(yield* fs.readFileString(`${machine.cwd}/new.txt`)).toBe("other way\n");
      expect(yield* fs.exists(`${machine.cwd}/late.txt`)).toBe(false);
    }).pipe(Effect.provide(machine.serverLayer())),
  ),
);

it.live("shows each chat in a shared folder its own changes", () =>
  onMachine((machine) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* ResultHome.ResultHome;
      yield* openProject(machine);
      const put = (file: string, text: string) =>
        fs.writeFileString(`${machine.cwd}/${file}`, text);
      yield* put("mine.txt", "mine\n");
      const paths = Effect.fnUntraced(function* (name: string) {
        const look = home.chatChanges({ threadId: ThreadId.make(`thread:${name}`), patch: true });
        // The last snapshot of a turn comes shortly after its end.
        yield* machine.until(look, ({ known }) => known);
        return (yield* look).files.map(({ path }) => path);
      });

      const { threadId: a } = yield* launch(machine, "a", false);
      expect(yield* home.folder(projectId)).toEqual({
        repository: true,
        changedFiles: 1,
        workingChats: 1,
      });
      const { threadId: b } = yield* launch(machine, "b", false);
      yield* put("a.txt", "a\n");
      yield* put("b.txt", "b\n");
      yield* put("both.txt", "both\n");
      yield* machine.end(a, ["a.txt", "both.txt"]);
      yield* machine.end(b, ["b.txt", "both.txt"]);
      expect(yield* paths("a")).toEqual(["a.txt", "both.txt"]);
      expect(yield* paths("b")).toEqual(["b.txt", "both.txt"]);
      const { files } = yield* home.chatChanges({ threadId: a });
      expect(files.map(({ sharedWith }) => sharedWith.map(({ title }) => title))).toEqual([
        [],
        ["b"],
      ]);

      const { threadId: reader } = yield* launch(machine, "reader", false);
      yield* machine.end(reader);
      expect(yield* paths("reader")).toEqual([]);
      const { threadId: maker } = yield* launch(machine, "maker", false);
      yield* put("made.txt", "made\n");
      yield* machine.end(maker, [], true);
      expect(yield* paths("maker")).toEqual(["made.txt"]);
      expect((yield* home.status(maker)).state).toBe("none");
    }).pipe(Effect.provide(machine.serverLayer())),
  ),
);

it.live("names the files of other chats when a turn of this one has no snapshot", () =>
  onMachine((machine) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const git = yield* GitVcsDriver.GitVcsDriver;
      const home = yield* ResultHome.ResultHome;
      yield* openProject(machine);
      const put = (file: string, text: string) =>
        fs.writeFileString(`${machine.cwd}/${file}`, text);
      const run = (...args: ReadonlyArray<string>) =>
        git
          .execute({ operation: "test", cwd: machine.cwd, args })
          .pipe(Effect.map(({ stdout }) => stdout.split("\n").filter(Boolean)));
      const settled = (threadId: ThreadId) =>
        machine.until(home.chatChanges({ threadId }), ({ known }) => known);

      const { threadId: other } = yield* launch(machine, "other", false);
      yield* put("theirs.txt", "theirs\n");
      yield* put("passed-on.txt", "theirs\n");
      yield* machine.end(other, ["theirs.txt", "passed-on.txt"]);
      yield* settled(other);
      const before = yield* run("for-each-ref", "--format=%(refname)");

      const { threadId: gap } = yield* launch(machine, "gap", false);
      yield* put("gap.txt", "gap\n");
      yield* put("passed-on.txt", "changed again\n");
      yield* machine.end(gap, [], true);
      yield* settled(gap);
      const after = yield* run("for-each-ref", "--format=%(refname)");
      for (const ref of after.filter((name) => !before.includes(name)))
        yield* run("update-ref", "-d", ref);

      yield* Effect.gen(function* () {
        const fresh = yield* ResultHome.ResultHome;
        expect(yield* fresh.chatChanges({ threadId: gap })).toMatchObject({
          files: [],
          known: false,
          others: ["theirs.txt"],
        });
      }).pipe(Effect.provide(Layer.fresh(ResultHome.layer)));
    }).pipe(Effect.provide(machine.serverLayer())),
  ),
);

it.live("does not offer a result again that was taken back and then discarded", () =>
  onMachine((machine) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* ResultHome.ResultHome;
      yield* openProject(machine);
      const { threadId, copy } = yield* launch(machine, "discarded", true);
      yield* fs.writeFileString(`${copy}/new.txt`, "new\n");
      yield* machine.end(threadId, ["new.txt"]);
      const { added } = yield* home.add({ threadId, kind: "changes" });
      expect(yield* home.undo({ threadId, id: added!.id })).toMatchObject({ state: "ready" });
      yield* fs.remove(`${copy}/new.txt`);
      expect(yield* home.status(threadId)).toMatchObject({ state: "empty", files: 0 });
      yield* home.add({ threadId, kind: "changes" }).pipe(Effect.ignore);
      expect(yield* fs.exists(`${machine.cwd}/new.txt`)).toBe(false);
    }).pipe(Effect.provide(machine.serverLayer())),
  ),
);

it.live("puts the folder back when the server stopped in the middle of adding", () =>
  onMachine((machine) =>
    Effect.gen(function* () {
      const chat = yield* Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const home = yield* ResultHome.ResultHome;
        yield* openProject(machine);
        const chat = yield* launch(machine, "stopped", true);
        yield* fs.writeFileString(`${chat.copy}/new.txt`, "new\n");
        yield* fs.writeFileString(`${chat.copy}/list.txt`, "short\n");
        yield* machine.end(chat.threadId, ["new.txt", "list.txt"]);
        yield* home.add({ threadId: chat.threadId, kind: "changes" });
        // As a stop leaves it: noted as begun, one of the files written.
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE home_operations SET state = 'adding'`;
        yield* fs.writeFileString(`${machine.cwd}/list.txt`, NUMBERS);
        return chat;
      }).pipe(Effect.provide(machine.serverLayer()));
      yield* Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const home = yield* ResultHome.ResultHome;
        const state = yield* home.status(chat.threadId);
        expect(state.added).toBeNull();
        expect(yield* fs.exists(`${machine.cwd}/new.txt`)).toBe(false);
        expect(yield* fs.readFileString(`${machine.cwd}/list.txt`)).toBe(NUMBERS);
      }).pipe(Effect.provide(machine.serverLayer()));
    }),
  ),
);

it.live("counts only the branch as the result of a copy that came back without its files", () =>
  onMachine((machine) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const git = yield* GitVcsDriver.GitVcsDriver;
      const home = yield* ResultHome.ResultHome;
      yield* openProject(machine);
      const run = (cwd: string, ...args: ReadonlyArray<string>) =>
        git.execute({ operation: "test", cwd, args });
      const comeBack = Effect.fnUntraced(function* (chat: { threadId: ThreadId; copy: string }) {
        const branch = (yield* run(chat.copy, "branch", "--show-current")).stdout.trim();
        yield* run(machine.cwd, "worktree", "remove", "--force", chat.copy);
        yield* run(machine.cwd, "worktree", "add", chat.copy, branch);
        yield* Effect.gen(function* () {
          const start = yield* CopyStart.CopyStart;
          yield* start.again({ ...chat, folder: machine.cwd });
        }).pipe(Effect.provide(CopyStart.layer));
      });
      yield* fs.writeFileString(`${machine.cwd}/mine.txt`, "not committed\n");
      const lost = yield* launch(machine, "lost", true);
      const kept = yield* launch(machine, "kept", true);
      yield* fs.writeFileString(`${lost.copy}/committed.txt`, "committed\n");
      yield* run(lost.copy, "add", "committed.txt");
      yield* run(lost.copy, "commit", "-m", "Own commit");
      yield* fs.writeFileString(`${kept.copy}/new.txt`, "new\n");
      yield* machine.end(lost.threadId, ["committed.txt"]);
      yield* machine.end(kept.threadId, ["new.txt"]);

      yield* comeBack(lost);
      expect(yield* home.status(lost.threadId)).toMatchObject({ state: "ready", files: 1 });
      yield* home.add({ threadId: lost.threadId, kind: "changes" });
      expect(yield* fs.readFileString(`${machine.cwd}/committed.txt`)).toBe("committed\n");
      expect(yield* fs.readFileString(`${machine.cwd}/mine.txt`)).toBe("not committed\n");

      const { added } = yield* home.add({ threadId: kept.threadId, kind: "changes" });
      yield* run(machine.cwd, "worktree", "remove", "--force", kept.copy);
      expect(yield* home.undo({ threadId: kept.threadId, id: added!.id })).toMatchObject({
        state: "ready",
        files: 1,
        added: null,
        copyExists: false,
      });
      expect(yield* fs.exists(`${machine.cwd}/new.txt`)).toBe(false);
      const putBack = yield* home.add({ threadId: kept.threadId, kind: "changes" });
      expect(putBack).toMatchObject({ state: "added", copyExists: false });
      expect(yield* fs.readFileString(`${machine.cwd}/new.txt`)).toBe("new\n");
      yield* run(machine.cwd, "worktree", "add", "--detach", kept.copy);
      yield* run(kept.copy, "switch", "-c", "came-back");

      yield* comeBack(kept);
      expect(yield* home.status(kept.threadId)).toMatchObject({ state: "added", files: 0 });
      const undone = yield* home.undo({
        threadId: kept.threadId,
        id: putBack.added!.id,
      });
      expect(undone).toMatchObject({ state: "ready", files: 1 });
      expect(yield* fs.exists(`${machine.cwd}/new.txt`)).toBe(false);
      expect(yield* home.add({ threadId: kept.threadId, kind: "changes" })).toMatchObject({
        state: "added",
      });
      expect(yield* fs.readFileString(`${machine.cwd}/new.txt`)).toBe("new\n");
    }).pipe(Effect.provide(machine.serverLayer())),
  ),
);

it.live("keeps the list of files with marks when the server stopped while fitting", () =>
  onMachine((machine) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* ResultHome.ResultHome;
      const store = yield* makeHomeStore;
      yield* openProject(machine);
      const chat = yield* launch(machine, "fitting", true);
      yield* fs.writeFileString(`${chat.copy}/list.txt`, NUMBERS.replace("line 1\n", "mine\n"));
      yield* fs.writeFileString(`${machine.cwd}/list.txt`, NUMBERS.replace("line 1\n", "ours\n"));
      yield* machine.end(chat.threadId, ["list.txt"]);
      yield* home.status(chat.threadId);
      const before = yield* store.copy(chat.threadId);
      yield* home.fit(chat.threadId);
      yield* machine.started(chat.threadId, 2);
      yield* machine.end(chat.threadId);
      // As a stop leaves it: the files written, nothing else noted.
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE home_operations SET state = 'adding'`;
      yield* store.saveCopy(before!);
      // The copy lives in the first server's folder, so that one stays open.
      yield* Effect.gen(function* () {
        const next = yield* ResultHome.ResultHome;
        expect(yield* next.status(chat.threadId)).toMatchObject({
          state: "clash",
          clashes: [{ path: "list.txt", reason: "lines" }],
        });
      }).pipe(Effect.provide(machine.serverLayer()));
    }).pipe(Effect.provide(machine.serverLayer())),
  ),
);
