import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as PubSub from "effect/PubSub";

import * as ComputerHelper from "./ComputerHelper.ts";

/** Speaks the helper's protocol: `hang` answers only once it is cancelled, `die` crashes. */
const SCRIPT = `
const say = (value) => console.log(JSON.stringify(value));
let hanging;
say({ event: "ready", protocol: 1, platform: "linux" });
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "echo") say({ id, ok: params });
  if (method === "fail") say({ id, error: { code: "permission_missing", message: "No.", missing: ["accessibility"] } });
  if (method === "hang") hanging = id;
  if (method === "cancel") globalThis.cancelled = hanging;
  if (method === "cancelled") say({ id, ok: { cancelled: globalThis.cancelled } });
  if (method === "shortcut") {
    say({ event: "stop" });
    say({ id, ok: {} });
  }
  if (method === "die") process.exit(1);
});`;

const make = ComputerHelper.makeWith({
  path: Effect.succeed(process.execPath),
  args: ["-e", SCRIPT],
});

it.live("matches answers to calls and survives a crash", () =>
  Effect.gen(function* () {
    const helper = yield* make;
    expect(
      yield* Effect.all([helper.call("echo", { n: 1 }), helper.call("echo", { n: 2 })], {
        concurrency: "unbounded",
      }),
    ).toEqual([{ n: 1 }, { n: 2 }]);
    expect(yield* Effect.flip(helper.call("fail"))).toMatchObject({
      code: "permission_missing",
      missing: ["accessibility"],
    });
    expect(yield* Effect.flip(helper.call("die"))).toMatchObject({ code: "helper_failed" });
    expect(yield* helper.call("echo", { n: 3 })).toEqual({ n: 3 });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("stops the helper's work when the agent's call is interrupted", () =>
  Effect.gen(function* () {
    const helper = yield* make;
    yield* helper.call("echo");
    const hanging = yield* Effect.forkChild(helper.call("hang"), { startImmediately: true });
    yield* helper.call("echo");
    yield* Fiber.interrupt(hanging);
    expect(yield* helper.call("cancelled")).toEqual({ cancelled: 2 });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("reports the stop shortcut", () =>
  Effect.gen(function* () {
    const helper = yield* make;
    const presses = yield* PubSub.subscribe(helper.stopPresses);
    yield* helper.call("shortcut");
    yield* PubSub.take(presses);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
