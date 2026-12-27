import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as PubSub from "effect/PubSub";
import * as Tracer from "effect/Tracer";

import * as ComputerHelper from "./ComputerHelper.ts";

/** Speaks the helper's protocol: `hang` answers only once it is cancelled, `die` crashes. */
const SCRIPT = `
const say = (value) => console.log(JSON.stringify(value));
say({ event: "ready", protocol: 1, platform: "linux" });
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "echo") say({ id, ok: params });
  if (method === "timed") say({ id, ok: {}, timing: { tree: { times: 1, ms: 12 } } });
  if (method === "fail") say({ id, error: { code: "permission_missing", message: "No.", missing: ["accessibility"] } });
  if (method === "cancel") globalThis.cancelled = params?.id ?? "all";
  if (method === "cancelled") say({ id, ok: { cancelled: globalThis.cancelled } });
  if (method === "shortcut") {
    say({ event: "stop" });
    say({ id, ok: {} });
  }
  if (method === "wait") {
    say({ event: "paused" });
    say({ event: "resumed" });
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

it.live("records where a call spent its time in the trace, not in the answer", () => {
  const spans: Array<Tracer.NativeSpan> = [];
  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);
      return span;
    },
  });
  return Effect.gen(function* () {
    const helper = yield* make;
    expect(yield* helper.call("timed")).toEqual({});
    const call = spans.find((span) => span.name === "ComputerHelper.call");
    expect(call?.attributes.get("computer.method")).toBe("timed");
    expect(call?.attributes.get("computer.timing")).toBe('{"tree":{"times":1,"ms":12}}');
  }).pipe(Effect.scoped, Effect.withTracer(tracer), Effect.provide(NodeServices.layer));
});

it.live("cancels only the interrupted call", () =>
  Effect.gen(function* () {
    const helper = yield* make;
    yield* helper.call("echo");
    const hanging = yield* Effect.forkChild(helper.call("hang"), { startImmediately: true });
    yield* helper.call("echo");
    yield* Fiber.interrupt(hanging);
    expect(yield* helper.call("cancelled")).toEqual({ cancelled: 2 });
    yield* helper.cancel;
    expect(yield* helper.call("cancelled")).toEqual({ cancelled: "all" });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("rejects a call that was waiting for the helper to start when the user stopped", () =>
  Effect.gen(function* () {
    const starting = yield* Deferred.make<void>();
    const helper = yield* ComputerHelper.makeWith({
      path: Effect.as(Deferred.succeed(starting, undefined), process.execPath),
      args: ["-e", SCRIPT],
    });
    const waiting = yield* Effect.forkChild(Effect.flip(helper.call("echo")), {
      startImmediately: true,
    });
    yield* Deferred.await(starting);
    yield* helper.cancel;
    expect(yield* Fiber.join(waiting)).toMatchObject({ code: "stopped" });
    expect(yield* helper.call("echo", { n: 1 })).toEqual({ n: 1 });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("reports when a call waits for the user", () =>
  Effect.gen(function* () {
    const helper = yield* make;
    const pauses = yield* PubSub.subscribe(helper.pauses);
    yield* helper.call("wait");
    expect(yield* PubSub.take(pauses)).toBe(true);
    expect(yield* PubSub.take(pauses)).toBe(false);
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
