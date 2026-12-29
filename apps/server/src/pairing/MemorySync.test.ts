import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { clientRpcRequiredScopes } from "@t3tools/contracts/clientRpcPermissions";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import type { MemorySyncSnapshot } from "@t3tools/contracts/pairing";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type { ProcessRunInput, ProcessRunner } from "../processRunner.ts";
import * as PairClient from "./PairClient.ts";
import * as PairDoor from "./PairDoor.ts";
import {
  layerMemory,
  makeComputer,
  pairComputers,
  type TestComputer,
} from "./PairedComputers.testkit.ts";

const Packet = Schema.fromJsonString(
  Schema.Struct({
    offers: Schema.Array(
      Schema.Struct({ keys: Schema.Array(Schema.String), label: Schema.String }),
    ),
    notes: Schema.Array(Schema.Struct({ key: Schema.String, text: Schema.String })),
    more: Schema.Boolean,
  }),
);
const readPacket = Schema.decodeUnknownSync(Packet);
const writeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const keyOf = (digit: string) => `k${digit.repeat(32)}`;

/**
 * Stands in for the `fox` and `git` programs of one computer. `folders` maps each checkout to the
 * key of its history. It sends one note per packet.
 */
const fakeFox = (
  folders: Readonly<Record<string, string>>,
  help = "fox mem sync apply --peer ID [--name NAME]",
) => {
  const calls: Array<ProcessRunInput> = [];
  const on = new Map<string, Set<string>>();
  const notes = new Set<string>();
  const sent = new Set<string>();
  const peers = new Map<string, (typeof Packet.Type)["offers"]>();
  const fox = { calls, notes, refusal: "", endless: false };
  const keys = () => new Set([...on.values()].flatMap((all) => [...all]));
  const shares = (peer: string, key: string) =>
    keys().has(key) && peers.get(peer)?.some((offer) => offer.keys.includes(key)) === true;
  const pending = (peer: string) =>
    [...notes].filter((note) => shares(peer, note.split("|")[0]!) && !sent.has(`${peer} ${note}`));

  const answer = ({ args, cwd = "", stdin = "" }: ProcessRunInput): string => {
    const [, , verb, name] = args;
    const peer = args[args.indexOf("--peer") + 1] ?? "";
    switch (verb) {
      case "on":
        on.set(cwd, new Set([folders[cwd]!]));
        return "";
      case "off":
        on.delete(cwd);
        return "";
      case "map":
        on.get(cwd)!.add(name!);
        return "";
      case "status":
        return writeJson({
          protocol: 1,
          projects: [...on.keys()].map((folder) => ({ folder, held_back: 0 })),
          all: { on: false },
          peers: [...peers].map(([id, offers]) => ({
            peer: id,
            last: 1_700_000_000,
            waiting: offers
              .filter((offer) => !offer.keys.some((key) => keys().has(key)))
              .map((offer) => ({ key: offer.keys[0], label: offer.label })),
          })),
        });
      case "changes": {
        const [note] = pending(peer);
        if (note !== undefined) sent.add(`${peer} ${note}`);
        return writeJson({
          offers: [...on].map(([folder, all]) => ({ keys: [...all], label: folder })),
          notes: note === undefined ? [] : [{ key: note.split("|")[0], text: note.split("|")[1] }],
          more: pending(peer).length > 0,
        });
      }
      default: {
        const packet = readPacket(stdin);
        const news = !peers.has(peer);
        peers.set(peer, packet.offers);
        for (const { key, text } of packet.notes) {
          if (!keys().has(key)) continue;
          notes.add(`${key}|${text}`);
          sent.add(`${peer} ${key}|${text}`);
        }
        const again = fox.endless || packet.more || pending(peer).length > 0 || news;
        return writeJson({ again, complete: true });
      }
    }
  };
  const run: ProcessRunner["Service"]["run"] = (input) =>
    Effect.sync(() => {
      const out = (stdout: string, code = 0, stderr = "") => ({
        stdout,
        stderr,
        code: ChildProcessSpawner.ExitCode(code),
        timedOut: false,
        stdoutTruncated: false,
        stderrTruncated: false,
        stdoutInvalidUtf8: false,
        stderrInvalidUtf8: false,
      });
      if (input.command === "git") return out(`${input.cwd}\n`);
      calls.push(input);
      if (input.args[0] === "--help") return out(help);
      return fox.refusal === "" ? out(answer(input)) : out("", 1, fox.refusal);
    });
  return Object.assign(fox, { run });
};
type FakeFox = ReturnType<typeof fakeFox>;

const verbs = (fox: FakeFox) =>
  fox.calls.map(({ args }) => (args[0] === "--help" ? "help" : args[2]));

const setUp = Effect.fn(function* (
  options: { readonly help?: string; readonly keyB?: string } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const computer = Effect.fnUntraced(function* (id: string, key: string, help?: string) {
    const store = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(`${store}/fox.db`, "");
    const folder = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    const fox = fakeFox({ [folder]: key }, help);
    const project = ProjectId.make(`project-${id}`);
    const made = yield* makeComputer(
      id,
      { contact: Duration.hours(1) },
      layerMemory([{ id: project, title: `notes ${id}`, workspaceRoot: folder }], fox.run, store),
    );
    return { ...made, fox, folder, project };
  });
  const a = yield* computer("a", keyOf("a"));
  const b = yield* computer("b", options.keyB ?? keyOf("a"), options.help);
  yield* pairComputers(a, b, { asked: "memory" });
  return { a, b };
});

const seen = (
  { memory }: Pick<TestComputer, "memory">,
  matches: (snapshot: MemorySyncSnapshot) => boolean,
) =>
  memory.subscribe.pipe(
    Stream.filter(matches),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
    Effect.timeout("10 seconds"),
  );
const problemOf = (snapshot: MemorySyncSnapshot) => snapshot.computers[0]?.problem;

it.live("shares nothing until the person turns a project on at both ends, then all of it", () =>
  Effect.gen(function* () {
    const { a, b } = yield* setUp();
    a.fox.notes.add(`${keyOf("a")}|one`).add(`${keyOf("a")}|two`);
    b.fox.notes.add(`${keyOf("a")}|three`);
    yield* a.memory.syncNow(b.id);
    expect(verbs(a.fox)).not.toContain("changes");
    expect((yield* seen(a, () => true)).projects).toMatchObject([{ on: false }]);

    yield* a.memory.set(a.project, true);
    expect(problemOf(yield* seen(a, (now) => problemOf(now) !== null))).toBe("off_there");
    expect(b.fox.notes.size).toBe(1);
    expect(verbs(b.fox)).not.toContain("apply");

    yield* b.memory.set(b.project, true);
    const done = yield* seen(b, () => a.fox.notes.size === 3 && b.fox.notes.size === 3);
    expect(done.projects).toMatchObject([{ title: "notes b", on: true }]);
    expect(done.computers).toMatchObject([{ environmentId: "a", problem: null }]);
    expect(done.computers[0]?.lastSyncAt).not.toBeNull();
    const [{ pairedAs } = { pairedAs: "" }] = yield* b.keys.list;
    const applied = b.fox.calls.filter(({ args }) => args[2] === "apply");
    expect(pairedAs).not.toBe("");
    expect(new Set(applied.map(({ args }) => args.slice(3).join(" ")))).toEqual(
      new Set([`--peer a --name ${pairedAs}`]),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("offers a project with another history for the person to connect", () =>
  Effect.gen(function* () {
    const { a, b } = yield* setUp({ keyB: keyOf("b") });
    a.fox.notes.add(`${keyOf("a")}|one`);
    yield* b.memory.set(b.project, true);
    yield* a.memory.set(a.project, true);
    const { computers } = yield* seen(b, (now) => (now.computers[0]?.offers.length ?? 0) > 0);
    expect(computers[0]?.offers).toEqual([{ key: keyOf("a"), label: a.folder }]);
    expect(b.fox.notes.size).toBe(0);

    yield* b.memory.connect(keyOf("a"), b.project);
    yield* seen(b, () => b.fox.notes.has(`${keyOf("a")}|one`));
    expect(yield* Effect.flip(b.memory.set(ProjectId.make("gone"), true))).toMatchObject({
      reason: "unknown_project",
    });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("stops after twenty rounds and leaves the rest for later", () =>
  Effect.gen(function* () {
    const { a, b } = yield* setUp();
    yield* b.memory.set(b.project, true);
    yield* a.memory.set(a.project, true);
    yield* seen(a, () => verbs(a.fox).includes("apply"));
    yield* seen(a, ({ computers }) => computers[0]?.syncing === false);
    a.fox.endless = true;
    a.fox.calls.length = 0;
    yield* a.memory.syncNow(b.id);
    expect(verbs(a.fox).filter((verb) => verb === "apply")).toHaveLength(20);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("says which computer has an old fox-db, or one that refuses", () =>
  Effect.gen(function* () {
    const { a, b } = yield* setUp({ help: "fox mem note" });
    expect((yield* seen(b, () => true)).problem).toBe("old");
    expect((yield* Effect.flip(b.memory.set(b.project, true))).reason).toBe("old");
    // An older program could upgrade or refuse the store, so it only shows its help.
    expect(new Set(verbs(b.fox))).toEqual(new Set(["help"]));
    yield* a.memory.set(a.project, true);
    expect(problemOf(yield* seen(a, (now) => problemOf(now) !== null))).toBe("fox_db_there");

    a.fox.refusal = "fox: memory management requires a person at the CLI";
    expect((yield* Effect.flip(a.memory.set(a.project, true))).reason).toBe("agent");
    expect((yield* seen(a, () => true)).problem).toBe("agent");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("says that the other computer is off, and syncs when it is back", () =>
  Effect.gen(function* () {
    const { a, b } = yield* setUp();
    yield* b.memory.set(b.project, true);
    yield* b.door.close;
    yield* a.memory.set(a.project, true);
    yield* seen(a, (now) => problemOf(now) === "unreachable");
    a.fox.notes.add(`${keyOf("a")}|later`);
    yield* b.pairs.showCode;
    yield* b.pairs.cancel;
    yield* b.pairs.refresh;
    yield* seen(b, () => b.fox.notes.has(`${keyOf("a")}|later`));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("runs fox-db for the person, and lets only a client that manages access ask for it", () =>
  Effect.gen(function* () {
    const { a } = yield* setUp();
    yield* a.memory.set(a.project, true);
    const call = a.fox.calls.find(({ args }) => args[2] === "on");
    expect(call?.cwd).toBe(a.folder);
    expect(call?.env).toMatchObject({ CLAUDECODE: "", CODEX_THREAD_ID: "", FOXDB_AGENT: "" });
    for (const method of [
      WS_METHODS.pairingMemorySubscribe,
      WS_METHODS.pairingMemorySet,
      WS_METHODS.pairingMemoryConnect,
      WS_METHODS.pairingMemorySyncNow,
    ]) {
      expect(clientRpcRequiredScopes(method, {})).toContain(AuthAccessWriteScope);
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("takes a large packet from a paired computer only", () =>
  Effect.gen(function* () {
    const { a, b } = yield* setUp();
    yield* a.memory.set(a.project, true);
    yield* b.memory.set(b.project, true);
    const long = "x".repeat(200_000);
    a.fox.notes.add(`${keyOf("a")}|${long}`);
    yield* a.memory.syncNow(b.id);
    yield* seen(b, () => b.fox.notes.has(`${keyOf("a")}|${long}`));

    const stranger = yield* makeComputer("stranger");
    const port = yield* a.door.port;
    const refused = yield* PairClient.request({
      identity: yield* stranger.keys.identity,
      via: () => PairClient.tcp("127.0.0.1", port!),
      path: `${PairDoor.PAIR_PATH}${PairDoor.MEMORY_ROUTE}`,
      body: { version: 1, packet: long },
    }).pipe(Effect.result);
    expect(refused._tag === "Failure" || refused.success.status === 413).toBe(true);
  }).pipe(Effect.provide(NodeServices.layer)),
);
