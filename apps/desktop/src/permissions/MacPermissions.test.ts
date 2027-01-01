import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as MacPermissions from "./MacPermissions.ts";

// Grants what it was told to start with, and ends once it was told to go on with another one.
const HELPER = `#!/usr/bin/env node
if (process.argv[2] === "--permissions") {
  console.log(JSON.stringify({ accessibility: false, screen: true, disk: false, subject: null }));
} else {
  let first = true;
  require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
    const { start, type, id } = JSON.parse(line);
    if (first) {
      require("node:fs").writeFileSync(process.argv[1] + ".setup", line);
      if (start !== null) console.log(JSON.stringify({ event: "read", id: start, granted: true }));
    }
    if (type === "start") {
      console.log(JSON.stringify({ event: "read", id, granted: true }));
      console.log(JSON.stringify({ event: "end", done: false }));
      process.exit(0);
    }
    first = false;
  });
}
`;

it.live("keeps one card, reports grants and clears restart progress on dismissal", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const folder = yield* fileSystem.makeTempDirectoryScoped();
    const helper = path.join(folder, "helper");
    yield* fileSystem.writeFileString(helper, HELPER, { mode: 0o755 });
    const told = yield* Queue.unbounded<ReadonlyArray<string>>();
    const ended = yield* Queue.unbounded<boolean>();
    const permissions = yield* MacPermissions.makeWith({
      bundle: "/Applications/Fox.app",
      helper: Effect.succeed(helper),
      about: Effect.succeed({ appId: "com.example.fox", appName: "Fox" }),
      stateDir: folder,
      systemVersion: () => "27.2",
      icon: () => "",
      media: () => "granted",
      mayControl: () => false,
      askMicrophone: Effect.void,
      askList: () => Effect.void,
      notify: Effect.succeed(true),
      announce: ({ permissions: list }) =>
        void Queue.offerUnsafe(
          told,
          list.flatMap(({ id, granted }) => (granted ? [id] : [])),
        ),
      returnTo: () => (done) => void Queue.offerUnsafe(ended, done),
      restart: () => undefined,
      confirmAnew: Effect.succeed(false),
    });
    expect((yield* permissions.read)?.permissions[0]).toEqual({
      id: "accessibility",
      granted: false,
      optional: false,
    });
    expect(yield* permissions.openCard("accessibility")).toBe(true);
    expect(yield* Queue.take(told)).toEqual(["accessibility", "microphone", "screen-recording"]);
    expect(yield* permissions.openCard("full-disk-access")).toBe(true);
    expect(yield* Queue.take(told)).toContain("full-disk-access");
    expect(yield* Queue.take(ended)).toBe(false);
    expect(yield* fileSystem.exists(path.join(folder, "permission-card-open"))).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("goes on with the card that was open when Fox quit a moment ago", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const folder = yield* fileSystem.makeTempDirectoryScoped();
    const helper = path.join(folder, "helper");
    yield* fileSystem.writeFileString(helper, HELPER, { mode: 0o755 });
    const mark = path.join(folder, "permission-card-open");
    const told = yield* Queue.unbounded<ReadonlyArray<string>>();
    const permissions = yield* MacPermissions.makeWith({
      bundle: "/Applications/Fox.app",
      helper: Effect.succeed(helper),
      about: Effect.succeed({ appId: "com.example.fox", appName: "Fox" }),
      stateDir: folder,
      systemVersion: () => "27.2",
      icon: () => "",
      media: () => "granted",
      mayControl: () => false,
      askMicrophone: Effect.void,
      askList: () => Effect.void,
      notify: Effect.succeed(true),
      announce: ({ permissions: list }) =>
        void Queue.offerUnsafe(
          told,
          list.flatMap(({ id, granted }) => (granted ? [id] : [])),
        ),
      returnTo: () => () => undefined,
      restart: () => undefined,
      confirmAnew: Effect.succeed(false),
    });
    yield* permissions.resumeCard;
    yield* fileSystem.writeFileString(mark, String((yield* Clock.currentTimeMillis) - 3_600_000));
    yield* permissions.resumeCard;
    expect(yield* Queue.size(told)).toBe(0);
    expect(yield* fileSystem.exists(mark)).toBe(false);

    yield* fileSystem.writeFileString(mark, `${yield* Clock.currentTimeMillis} full-disk-access`);
    yield* permissions.resumeCard;
    expect(yield* fileSystem.exists(mark)).toBe(true);
    expect(yield* permissions.openCard("full-disk-access")).toBe(true);
    expect(yield* Queue.take(told)).toContain("full-disk-access");
    const setup = JSON.parse(yield* fileSystem.readFileString(helper + ".setup"));
    expect(setup).toMatchObject({ start: null, focus: "full-disk-access" });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("asks macOS itself when a page of the new lists opens", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    for (const [systemVersion, asks] of [
      ["27.3.1", ["accessibility", "full-disk-access"]],
      ["27.2", []],
    ] as const) {
      const folder = yield* fileSystem.makeTempDirectoryScoped();
      const helper = path.join(folder, "helper");
      const says = ["accessibility", "notifications", "screen-recording", "full-disk-access"].map(
        (id) => JSON.stringify({ event: "focus", id }),
      );
      yield* fileSystem.writeFileString(
        helper,
        `#!/usr/bin/env node
if (process.argv[2] === "--permissions") {
  console.log(JSON.stringify({ accessibility: false, screen: true, disk: false, subject: null }));
} else {
  process.stdin.once("data", () => {
    for (const line of ${JSON.stringify([...says, JSON.stringify({ event: "end", done: true })])}) console.log(line);
    process.exit(0);
  });
}
`,
        { mode: 0o755 },
      );
      const asked: string[] = [];
      const ended = yield* Queue.unbounded<boolean>();
      const permissions = yield* MacPermissions.makeWith({
        bundle: "/Applications/Fox.app",
        helper: Effect.succeed(helper),
        about: Effect.succeed({ appId: "com.example.fox", appName: "Fox" }),
        stateDir: folder,
        systemVersion: () => systemVersion,
        icon: () => "",
        media: () => "granted",
        mayControl: () => false,
        askMicrophone: Effect.void,
        askList: (id) => Effect.sync(() => void asked.push(id)),
        notify: Effect.succeed(true),
        announce: () => undefined,
        returnTo: () => (done) => void Queue.offerUnsafe(ended, done),
        restart: () => undefined,
        confirmAnew: Effect.succeed(false),
      });
      expect(yield* permissions.openCard("accessibility")).toBe(true);
      expect(yield* Queue.take(ended)).toBe(true);
      expect(asked).toEqual(asks);
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("opens System Settings anew only after a yes", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    for (const yes of [true, false]) {
      const folder = yield* fileSystem.makeTempDirectoryScoped();
      const helper = path.join(folder, "helper");
      const heard = path.join(folder, "heard");
      yield* fileSystem.writeFileString(
        helper,
        `#!/usr/bin/env node
if (process.argv[2] === "--permissions") {
  console.log(JSON.stringify({ accessibility: false, screen: true, disk: false, subject: null }));
} else {
  let lines = 0;
  require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
    lines += 1;
    if (lines === 1) return console.log(JSON.stringify({ event: "anew", id: "accessibility" }));
    require("node:fs").writeFileSync(${JSON.stringify(heard)}, line);
    console.log(JSON.stringify({ event: "end", done: true }));
    process.exit(0);
  });
}
`,
        { mode: 0o755 },
      );
      const ended = yield* Queue.unbounded<boolean>();
      const asked = yield* Queue.unbounded<void>();
      const permissions = yield* MacPermissions.makeWith({
        bundle: "/Applications/Fox.app",
        helper: Effect.succeed(helper),
        about: Effect.succeed({ appId: "com.example.fox", appName: "Fox" }),
        stateDir: folder,
        systemVersion: () => "27.3.1",
        icon: () => "",
        media: () => "granted",
        mayControl: () => false,
        askMicrophone: Effect.void,
        askList: () => Effect.void,
        notify: Effect.succeed(true),
        announce: () => undefined,
        returnTo: () => (done) => void Queue.offerUnsafe(ended, done),
        restart: () => undefined,
        confirmAnew: Effect.as(Queue.offer(asked, undefined), yes),
      });
      expect(yield* permissions.openCard("accessibility")).toBe(true);
      yield* Queue.take(asked);
      if (!yes) yield* permissions.openCard("accessibility");
      expect(yield* Queue.take(ended)).toBe(true);
      expect(JSON.parse(yield* fileSystem.readFileString(heard))).toEqual({
        type: "start",
        id: "accessibility",
        ...(yes ? { anew: true } : {}),
      });
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
