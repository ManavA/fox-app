#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";

import * as ServerBrowser from "../../apps/server/src/preview/ServerBrowser.ts";
import { asThread, browserLayer, runCase, type CaseRun, type Style } from "./agent.ts";
import { localCases, publicCases } from "./cases.ts";
import { makePagesServer } from "./pages.ts";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const pagesServer = Effect.acquireRelease(
  Effect.callback<ReturnType<typeof makePagesServer>>((resume) => {
    const server = makePagesServer();
    server.listen(0, "127.0.0.1", () => resume(Effect.succeed(server)));
  }),
  (server) =>
    Effect.sync(() => {
      server.closeAllConnections();
      server.close();
    }),
);

const middle = (values: ReadonlyArray<number>) =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

const command = Command.make(
  "browser-steps",
  {
    out: Flag.String("out"),
    browser: Flag.String("browser"),
    style: Flag.Literals("style", ["single", "steps", "both"]).pipe(Flag.withDefault("both")),
    fixture: Flag.Literals("case", [
      ...[...localCases, ...publicCases].map(({ id }) => id),
      "all",
    ]).pipe(Flag.withDefault("all")),
    public: Flag.Boolean("public").pipe(Flag.withDefault(false)),
    samples: Flag.Int("samples").pipe(Flag.withDefault(3)),
  },
  Effect.fn("browserSteps.run")(function* (flags) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const server = yield* pagesServer;
    const origin = `http://127.0.0.1:${(server.address() as { readonly port: number }).port}`;
    const styles: ReadonlyArray<Style> =
      flags.style === "both" ? ["single", "steps"] : [flags.style];
    const chosen = [...localCases, ...(flags.public ? publicCases : [])].filter(
      ({ id }) => flags.fixture === "all" || id === flags.fixture,
    );
    const runs: Array<CaseRun> = [];
    yield* Effect.gen(function* () {
      // The browser joins as a host a moment after it starts.
      yield* ServerBrowser.ServerBrowser;
      yield* Effect.sleep("500 millis");
      for (let sample = 0; sample < flags.samples; sample++) {
        for (const entry of chosen) {
          for (const style of styles) {
            const start = entry.start.startsWith("/") ? origin + entry.start : entry.start;
            runs.push(
              yield* runCase(entry, start, style).pipe(asThread(`${entry.id}-${style}-${sample}`)),
            );
          }
        }
      }
    }).pipe(
      Effect.provide(browserLayer(flags.browser)),
      Effect.provideService(References.MinimumLogLevel, "Error"),
    );

    const rows = chosen.flatMap((entry) =>
      styles.map((style) => {
        const own = runs.filter((run) => run.id === entry.id && run.style === style);
        const passed = own.filter((run) => run.passed).length;
        const cells = [
          entry.id,
          style,
          `${passed}/${own.length}`,
          `${middle(own.map((run) => run.ms))} ms`,
          middle(own.map((run) => run.calls)),
          middle(own.map((run) => run.read)),
          own.find((run) => run.note)?.note ?? "",
        ];
        return `| ${cells.join(" | ")} |`;
      }),
    );
    const summary = [
      "| Case | Style | Passed | Time | Calls | Characters read | Note |",
      "| --- | --- | --- | --- | --- | --- | --- |",
      ...rows,
    ].join("\n");
    yield* fs.makeDirectory(flags.out, { recursive: true });
    yield* fs.writeFileString(path.join(flags.out, "results.json"), yield* encodeJson(runs));
    yield* fs.writeFileString(path.join(flags.out, "summary.md"), `${summary}\n`);
    yield* Console.log(summary);
  }, Effect.scoped),
);

Command.run(command, { version: "1" }).pipe(
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
);
