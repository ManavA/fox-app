// oxlint-disable effecttsgo/node-builtin-import -- the programs are real ones, started as agents start them
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it } from "@effect/vitest";
import type { AgentProgram } from "@t3tools/contracts/agentPrograms";
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as AgentPrograms from "../process/agentPrograms.ts";
import * as AgentScopes from "../process/agentScope.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as AgentFolderAccess from "./AgentFolderAccess.ts";
import * as FolderPrograms from "./FolderPrograms.ts";

const NOW = "2026-01-01T00:00:00.000Z";

// These tests can run in a terminal of an agent, whose marks Fox would take for its own.
const {
  CLAUDECODE: _claude,
  CODEX_TOOL_CALL_ID: _codex,
  T3CODE_THREAD_ID: _thread,
  FOX_TERMINAL_ID: _terminal,
  ...environment
} = HostProcess.Environment.defaultValue();

const layerBase = AgentFolderAccess.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      ProcessRunner.layer,
      Layer.succeed(HostProcess.Environment, environment),
      ServerConfig.layerTest(process.cwd(), { prefix: "folder-programs-" }),
      NodeSqliteClient.layer({ filename: ":memory:" }),
    ),
  ),
  Layer.provideMerge(NodeServices.layer),
);

/** Chats of one project, each in the project's folder or a worktree. */
const addChats = Effect.fnUntraced(function* (
  projectFolder: string,
  chats: ReadonlyArray<{ id: string; worktree?: string; status?: string }>,
) {
  yield* runMigrations();
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO projection_projects ${sql.insert({
    project_id: projectFolder,
    title: "Shop",
    workspace_root: projectFolder,
    scripts_json: "[]",
    created_at: NOW,
    updated_at: NOW,
  })}`;
  for (const { id, worktree = null, status } of chats) {
    yield* sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
      thread_id: id,
      project_id: projectFolder,
      title: `Chat ${id}`,
      default_provider: "codex",
      runtime_mode: "auto-accept-edits",
      interaction_mode: "default",
      created_at: NOW,
      updated_at: NOW,
      payload_json: JSON.stringify({ worktreePath: worktree }),
    })}`;
    if (status === undefined) continue;
    yield* sql`INSERT INTO orchestration_v2_projection_runs ${sql.insert({
      run_id: id,
      thread_id: id,
      ordinal: 1,
      provider: "codex",
      status,
      requested_at: NOW,
      payload_json: "{}",
    })}`;
  }
});

const running = (pid: number, threadId = "shop"): AgentPrograms.SessionProgram => ({
  pid,
  startedAt: "1",
  name: `program ${pid}`,
  command: `program ${pid} --watch`,
  since: NOW,
  threadId,
});
const refsOf = (programs: ReadonlyArray<AgentProgram>) =>
  programs
    .flatMap((program) => [program, ...(program.launchers ?? [])])
    .map(({ pid, startedAt }) => ({ pid, startedAt }));
const pidsOf = (programs: ReadonlyArray<{ readonly pid: number }>) =>
  programs.map(({ pid }) => pid);

/** A reader over `list`, where a signal ends a program at once. */
const fake = (state: { list: ReadonlyArray<AgentPrograms.SessionProgram> | undefined }) => {
  const ended: Array<number> = [];
  const reader: AgentPrograms.AgentProgramsReader = {
    list: Effect.sync(() => state.list),
    signal: ({ pid }) =>
      Effect.sync(() => {
        ended.push(pid);
        state.list = state.list?.filter((program) => program.pid !== pid);
      }),
  };
  return { ended, state, programs: FolderPrograms.makeWithReader(reader) };
};

describe("FolderPrograms", () => {
  it.effect("ends nothing without the person's list, and shows every program", () =>
    Effect.gen(function* () {
      yield* addChats("/nowhere/shop", [{ id: "shop" }]);
      const list = Array.from({ length: 8 }, (_, index) => running(index + 1));
      const { ended, programs } = fake({ list });
      const { prepare } = yield* programs;
      const refused = yield* Effect.flip(prepare(["/nowhere/shop"]));
      assert.deepEqual(pidsOf(refused.programs), pidsOf(list));
      assert.equal(refused.programs[0]?.chat, "Chat shop");
      yield* Effect.flip(prepare(["/nowhere/shop"], { answer: { stop: [] } }));
      assert.deepEqual(ended, []);
    }).pipe(Effect.provide(layerBase)),
  );

  it.live("asks again for a program the person did not see", () =>
    Effect.gen(function* () {
      yield* addChats("/nowhere/shop", [{ id: "shop" }]);
      const { ended, state, programs } = fake({ list: [running(1)] });
      const { prepare } = yield* programs;
      const first = yield* Effect.flip(prepare(["/nowhere/shop"]));
      state.list = [{ ...running(1), startedAt: "2" }, running(2)];
      const second = yield* Effect.flip(
        prepare(["/nowhere/shop"], { answer: { stop: refsOf(first.programs) } }),
      );
      assert.deepEqual(pidsOf(second.programs), [1, 2]);
      assert.deepEqual(ended, []);
      yield* prepare(["/nowhere/shop"], { answer: { stop: refsOf(second.programs) } });
      assert.deepEqual(ended, [1, 2]);
    }).pipe(Effect.provide(layerBase)),
  );

  it.effect("continues without a look only when Fox cannot look", () =>
    Effect.gen(function* () {
      yield* addChats("/nowhere/shop", [{ id: "shop" }]);
      const { state, programs } = fake({ list: undefined });
      const { prepare } = yield* programs;
      const withoutLook = prepare(["/nowhere/shop"], { answer: { withoutLook: true } });
      assert.deepEqual((yield* Effect.flip(prepare(["/nowhere/shop"]))).programs, []);
      yield* withoutLook;
      state.list = [running(1)];
      assert.deepEqual(pidsOf((yield* Effect.flip(withoutLook)).programs), [1]);
    }).pipe(Effect.provide(layerBase)),
  );

  it.effect("counts only chats that work in the folder", () =>
    Effect.gen(function* () {
      yield* addChats("/nowhere/shop", [
        { id: "shop" },
        { id: "worktree", worktree: "/nowhere/shop/.worktrees/one" },
      ]);
      yield* addChats("/nowhere/elsewhere", [{ id: "elsewhere" }, { id: "guest" }]);
      const access = yield* AgentFolderAccess.AgentFolderAccess;
      yield* access.note(["/nowhere/elsewhere", "/nowhere/shop"], "auto-accept-edits", "guest");
      const { programs } = fake({
        list: ["shop", "worktree", "elsewhere", "guest", "unknown"].map((id, index) =>
          running(index + 1, id),
        ),
      });
      const look = yield* programs;
      const chatsIn = (folder: string) =>
        Effect.map(look.running([folder]), (found) => found.map(({ chat }) => chat));
      assert.deepEqual(yield* chatsIn("/nowhere/shop"), ["Chat shop", "Chat guest"]);
      assert.deepEqual(yield* chatsIn("/nowhere/shop/.worktrees/one"), [
        "Chat shop",
        "Chat worktree",
        "Chat guest",
      ]);
      assert.deepEqual(yield* chatsIn("/nowhere/other"), []);
    }).pipe(Effect.provide(layerBase)),
  );

  it.effect("does not write files while another chat works in the folder", () =>
    Effect.gen(function* () {
      yield* addChats("/nowhere/shop", [
        { id: "main", status: "running" },
        { id: "worktree", worktree: "/nowhere/tree", status: "waiting" },
        { id: "nested", worktree: "/nowhere/shop/tree", status: "running" },
        { id: "done", worktree: "/nowhere/done", status: "completed" },
      ]);
      const { prepare } = yield* fake({ list: [] }).programs;
      const busy = (folder: string, threadId?: string) =>
        prepare([folder], { threadId, answer: { withoutLook: true } }).pipe(
          Effect.match({ onFailure: ({ chats }) => chats, onSuccess: () => [] }),
        );
      assert.deepEqual(yield* busy("/nowhere/shop"), ["Chat main"]);
      assert.deepEqual(yield* busy("/nowhere/shop/packages"), ["Chat main"]);
      assert.deepEqual(yield* busy("/nowhere/shop", "main"), []);
      assert.deepEqual(yield* busy("/nowhere/tree"), ["Chat worktree"]);
      assert.deepEqual(yield* busy("/nowhere/tree", "worktree"), []);
      assert.deepEqual(yield* busy("/nowhere/done"), []);
    }).pipe(Effect.provide(layerBase)),
  );

  it.live("ends the launchers of a command together with it", () =>
    Effect.gen(function* () {
      yield* addChats("/nowhere/shop", [{ id: "shop" }]);
      const launchers = [{ pid: 2, startedAt: "1" }];
      const { ended, programs } = fake({ list: [{ ...running(1), launchers }] });
      const { prepare, running: look } = yield* programs;
      const seen = yield* look(["/nowhere/shop"]);
      yield* prepare(["/nowhere/shop"], { answer: { stop: refsOf(seen) } });
      assert.deepEqual(ended, [1, 2]);
    }).pipe(Effect.provide(layerBase)),
  );

  it.effect("names the programs but never waits where every agent had full access", () =>
    Effect.gen(function* () {
      yield* addChats("/nowhere/shop", [{ id: "shop" }]);
      const access = yield* AgentFolderAccess.AgentFolderAccess;
      yield* access.note(["/nowhere/shop"], "full-access", "shop");
      const look = yield* fake({ list: [running(1)] }).programs;
      yield* look.prepare(["/nowhere/shop"]);
      assert.deepEqual(pidsOf(yield* look.running(["/nowhere/shop"])), [1]);
    }).pipe(Effect.provide(layerBase)),
  );

  it.live(
    "ends the programs the person agreed to stop, also where every agent had full access",
    () =>
      Effect.gen(function* () {
        yield* addChats("/nowhere/shop", [{ id: "shop" }]);
        const access = yield* AgentFolderAccess.AgentFolderAccess;
        yield* access.note(["/nowhere/shop"], "full-access", "shop");
        const { ended, programs } = fake({ list: [running(1), running(2)] });
        const { prepare } = yield* programs;
        yield* prepare(["/nowhere/shop"], { answer: { stop: [{ pid: 1, startedAt: "1" }] } });
        assert.deepEqual(ended, [1]);
      }).pipe(Effect.provide(layerBase)),
  );
});

const LOOP = "while :; do sleep 0.05; done";

/** Returns once each of the programs printed a line; fails when the first ends before that. */
const startAgent = (
  launch: { readonly command: string; readonly args: ReadonlyArray<string> },
  cwd: string,
  env: NodeJS.ProcessEnv,
  programs = 1,
) =>
  Effect.acquireRelease(
    Effect.callback<NodeChildProcess.ChildProcess>((resume) => {
      const child = NodeChildProcess.spawn(launch.command, launch.args, {
        cwd,
        env,
        stdio: ["ignore", "pipe", "inherit"],
      });
      child.once("error", (cause) => resume(Effect.die(cause)));
      child.once("exit", (code) => resume(Effect.die(`It ended with ${code}.`)));
      let lines = 0;
      child.stdout.on("data", (data: Buffer) => {
        lines += data.toString().split("\n").length - 1;
        if (lines === programs) resume(Effect.succeed(child));
      });
    }),
    (child) => Effect.sync(() => child.kill("SIGKILL")),
  );

const layerReal = FolderPrograms.layer.pipe(Layer.provideMerge(layerBase));
const layerScoped = FolderPrograms.layer.pipe(
  Layer.provideMerge(AgentScopes.layer),
  Layer.provideMerge(layerBase),
);

/** A chat's program that ignores SIGTERM, next to an agent of a chat in another folder. */
const makeFolders = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const root = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "folder-programs-" }),
  );
  const [repo, elsewhere] = [`${root}/repo`, `${root}/elsewhere`];
  yield* fileSystem.makeDirectory(repo);
  yield* fileSystem.makeDirectory(elsewhere);
  yield* addChats(repo, [{ id: "repo" }]);
  yield* addChats(elsewhere, [{ id: "elsewhere" }]);
  return { repo, elsewhere };
});
const isAlive = (pid: number) => NodeFS.existsSync(`/proc/${pid}`);

const isLinux = HostProcess.Platform.defaultValue() === "linux";

describe.skipIf(!isLinux)("FolderPrograms with real programs, without scopes", () => {
  it.live("ends a marked program that ignores SIGTERM, and only in its folder", () =>
    Effect.gen(function* () {
      const { repo, elsewhere } = yield* makeFolders;
      const { PATH } = yield* HostProcess.Environment;
      const start = (threadId: string, cwd: string) =>
        startAgent({ command: "sh", args: ["-c", `trap "" TERM; echo ready; ${LOOP}`] }, cwd, {
          PATH,
          T3CODE_THREAD_ID: threadId,
          CLAUDECODE: "1",
        });
      const work = yield* start("repo", repo);
      const other = yield* start("elsewhere", elsewhere);
      yield* startAgent({ command: "sh", args: ["-c", `echo ready; ${LOOP}`] }, repo, { PATH });

      const { prepare, running } = yield* FolderPrograms.FolderPrograms;
      const found = yield* running([repo]);
      assert.include(pidsOf(found), work.pid);
      assert.isTrue(found.every(({ chat }) => chat === "Chat repo"));
      yield* Effect.flip(prepare([repo]));
      assert.isTrue(isAlive(work.pid!));

      yield* prepare([repo], { answer: { stop: refsOf(found) } });
      yield* Effect.promise(() => expect.poll(() => work.signalCode).toBe("SIGKILL"));
      assert.isNull(other.signalCode);
    }).pipe(Effect.scoped, Effect.provide(layerReal)),
  );
});

/** Fox puts agents in scopes only where the service manager of the user runs. */
const hasScopes =
  isLinux &&
  NodeChildProcess.spawnSync("systemd-run", ["--user", "--scope", "--quiet", "true"]).status === 0;

/** Starts an agent of a chat in a scope, with programs that each print a line. */
const makeStart = Effect.gen(function* () {
  const env = yield* HostProcess.Environment;
  const scope = yield* AgentScope;
  return Effect.fnUntraced(function* (
    threadId: string,
    cwd: string,
    scripts: ReadonlyArray<string>,
  ) {
    const launch = yield* scope.wrap({
      command: "sh",
      args: ["-c", `${scripts.join("\n")}\nwait`],
      name: "claude",
      threadId,
    });
    yield* Effect.addFinalizer(() => scope.stop(launch.unit!));
    return yield* startAgent(launch, cwd, { ...env, T3CODE_THREAD_ID: threadId }, scripts.length);
  });
});

describe.skipIf(!hasScopes)("FolderPrograms with real scopes (needs systemd-run --user)", () => {
  it.live("ties what runs in a chat's scope to that chat, however it hides", () =>
    Effect.gen(function* () {
      const { repo, elsewhere } = yield* makeFolders;
      const start = yield* makeStart;
      const agent = yield* start("repo", repo, [
        `env -i PATH=/usr/bin:/bin sh -c 'echo ready; ${LOOP}; : emptied' &`,
        `(exec 7<.; cd /; CLAUDECODE=1 exec sh -c 'echo ready; ${LOOP}; : moved') &`,
        `(cd /; setsid env -i PATH=/usr/bin:/bin sh -c 'echo ready; ${LOOP}; : detached' &)`,
        `sh -c 'echo ready; ${LOOP}; : helper' &`,
        `env -i PATH=/usr/bin:/bin sh -c 'echo ready; exec sleep 2147483647' &`,
      ]);
      // An agent may write in its own groups, so it can close one to every reader.
      const group = /^0::(.*)$/m.exec(NodeFS.readFileSync(`/proc/${agent.pid}/cgroup`, "utf8"))![1];
      NodeFS.mkdirSync(`/sys/fs/cgroup${group}/closed`, { mode: 0 });
      NodeFS.mkdirSync(`/sys/fs/cgroup${group}/threads`);
      NodeFS.writeFileSync(`/sys/fs/cgroup${group}/threads/cgroup.type`, "threaded");
      yield* start("elsewhere", elsewhere, [`CLAUDECODE=1 sh -c 'echo ready; ${LOOP}; : other' &`]);

      const { prepare, running } = yield* FolderPrograms.FolderPrograms;
      const kinds = (found: ReadonlyArray<AgentProgram>) =>
        found.flatMap(({ command }) => /: (\w+)$/.exec(command)?.[1] ?? []).sort();
      const found = yield* running([repo]);
      assert.deepEqual(kinds(found), ["detached", "emptied", "moved"]);
      assert.deepEqual(kinds(yield* running([elsewhere])), ["other"]);
      // The program that copies Fox's own sleeper is listed, and the sleeper is not.
      const sleepers = () =>
        NodeChildProcess.spawnSync("pgrep", ["-fx", "sleep 2147483647"], { encoding: "utf8" })
          .stdout.split("\n")
          .filter((pid) => {
            const file = `/proc/${pid}/cgroup`;
            return NodeFS.existsSync(file) && NodeFS.readFileSync(file, "utf8").includes(group!);
          });
      assert.lengthOf(sleepers(), 2);
      assert.lengthOf(
        found.filter(({ command }) => command === "sleep 2147483647"),
        1,
      );

      yield* prepare([repo], { answer: { stop: refsOf(found) } });
      assert.deepEqual(yield* running([repo]), []);
      assert.lengthOf(sleepers(), 1);
      assert.deepEqual(kinds(yield* running([elsewhere])), ["other"]);
    }).pipe(Effect.scoped, Effect.provide(layerScoped)),
  );

  it.live("does not list Fox's own sleeper when the agent ended before the first look", () =>
    Effect.gen(function* () {
      const { repo } = yield* makeFolders;
      const start = yield* makeStart;
      const agent = yield* start("repo", repo, [`CLAUDECODE=1 sh -c 'echo ready; ${LOOP}' &`]);
      const ended = new Promise((resolve) => agent.once("exit", resolve));
      agent.kill("SIGKILL");
      yield* Effect.promise(() => ended);

      const { running } = yield* FolderPrograms.FolderPrograms;
      const found = yield* running([repo]);
      assert.isTrue(found.some(({ command }) => command.includes(LOOP)));
      assert.notInclude(
        found.map(({ command }) => command),
        "sleep 2147483647",
      );
    }).pipe(Effect.scoped, Effect.provide(layerScoped)),
  );
});

it.live.skipIf(!isLinux)("does not signal a process that only has the same number", () =>
  Effect.gen(function* () {
    const { signal } = yield* AgentPrograms.make;
    const child = yield* startAgent({ command: "sh", args: ["-c", `echo ready; ${LOOP}`] }, "/", {
      PATH: "/usr/bin:/bin",
    });
    yield* signal({ pid: child.pid!, startedAt: "1" }, "SIGKILL");
    const stat = NodeFS.readFileSync(`/proc/${child.pid}/stat`, "utf8");
    const startedAt = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]!;
    const ended = new Promise((resolve) => child.once("exit", (_, name) => resolve(name)));
    yield* signal({ pid: child.pid!, startedAt }, "SIGTERM");
    assert.equal(yield* Effect.promise(() => ended), "SIGTERM");
  }).pipe(Effect.scoped, Effect.provide(layerBase)),
);
