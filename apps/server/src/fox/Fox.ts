import {
  type FoxAddToAgentsResult,
  FoxError,
  type FoxMapInput,
  FoxMapResult,
  type FoxRadarInput,
  FoxRadarResult,
  type FoxRadarRow,
  type FoxReadyInput,
  FoxReadyResult,
  type FoxWhyInput,
  FoxWhyResult,
} from "@t3tools/contracts/fox";
import type { ServerSettings, ServerSettingsError } from "@t3tools/contracts/settings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Foxdb from "../project/Foxdb.ts";
import * as FoxWorkspace from "../project/FoxWorkspace.ts";
import * as ServerSettingsService from "../serverSettings.ts";

export class Fox extends Context.Service<
  Fox,
  {
    readonly ready: (input: FoxReadyInput) => Effect.Effect<FoxReadyResult, FoxError>;
    readonly radar: (input: FoxRadarInput) => Effect.Effect<FoxRadarResult, FoxError>;
    readonly map: (input: FoxMapInput) => Effect.Effect<FoxMapResult, FoxError>;
    readonly why: (input: FoxWhyInput) => Effect.Effect<FoxWhyResult, FoxError>;
    /** Give every agent foxdb through T3's own MCP servers. */
    readonly addToAgents: Effect.Effect<FoxAddToAgentsResult, FoxError | ServerSettingsError>;
  }
>()("t3/fox/Fox") {}

const MCP_SERVER_NAME = "foxdb";

const foxServer = (settings: ServerSettings) =>
  Object.entries(settings.mcpServers).find(
    ([, { transport }]) =>
      transport.type === "stdio" &&
      /(?:^|[\\/])fox(?:\.exe|\.cmd)?$/i.test(transport.command) &&
      transport.args.includes("mcp"),
  );

const make = Effect.gen(function* () {
  const { resolve, share, checkout, localize } = yield* FoxWorkspace.FoxWorkspace;
  const serverSettings = yield* ServerSettingsService.ServerSettingsService;
  const findExecutable = yield* Foxdb.makeExecutableFinder;

  const link = <T extends { readonly path: string }>(at: FoxWorkspace.FoxCheckout, row: T) =>
    localize(at, { path: row.path }).pipe(
      Effect.map((placed) => ({ ...row, file: placed?.path ?? null })),
    );
  const linkAll = <T extends { readonly path: string }>(
    at: FoxWorkspace.FoxCheckout,
    rows: ReadonlyArray<T>,
  ) => Effect.forEach(rows, (row) => link(at, row), { concurrency: 8 });
  // The other side's path and line belong to another checkout, so only this side opens here.
  const linkRadar = (
    at: FoxWorkspace.FoxCheckout,
    rows: ReadonlyArray<FoxRadarRow>,
    isCurrent: (checkout: string) => boolean,
  ) =>
    Effect.forEach(
      rows,
      (row) =>
        Effect.all({
          left: isCurrent(row.left.checkout) ? link(at, row.left) : Effect.succeed(row.left),
          right: isCurrent(row.right.checkout) ? link(at, row.right) : Effect.succeed(row.right),
        }).pipe(Effect.map((sides) => ({ ...row, ...sides }))),
      { concurrency: 8 },
    );

  const ready: Fox["Service"]["ready"] = Effect.fn("Fox.ready")(function* (input) {
    const cwd = yield* resolve(input);
    const result = yield* share(cwd, ["ready", "--json"], FoxReadyResult, input.fresh);
    const at = yield* checkout(cwd);
    const { branch, head } = result;
    const isCurrent = (name: string) =>
      branch === null
        ? name.startsWith("detached-") && head?.startsWith(name.slice("detached-".length)) === true
        : name === branch;
    return {
      ...result,
      callers: { ...result.callers, rows: yield* linkAll(at, result.callers.rows) },
      radar: { ...result.radar, rows: yield* linkRadar(at, result.radar.rows, isCurrent) },
      notes: { ...result.notes, rows: yield* linkAll(at, result.notes.rows) },
    };
  });

  const radar: Fox["Service"]["radar"] = Effect.fn("Fox.radar")(function* (input) {
    const cwd = yield* resolve(input);
    const result = yield* share(cwd, ["radar", "--json"], FoxRadarResult, input.fresh);
    const current = result.checkouts.find((row) => row.current)?.name;
    const rows = yield* linkRadar(yield* checkout(cwd), result.rows, (name) => name === current);
    return { ...result, rows };
  });

  const map: Fox["Service"]["map"] = Effect.fn("Fox.map")(function* (input) {
    const cwd = yield* resolve(input);
    const focus = input.focus === undefined ? [] : ["--focus", input.focus];
    const result = yield* share(cwd, ["map", ...focus, "--json"], FoxMapResult, input.fresh);
    return { ...result, symbols: yield* linkAll(yield* checkout(cwd), result.symbols) };
  });

  const why: Fox["Service"]["why"] = Effect.fn("Fox.why")(function* (input) {
    const cwd = yield* resolve(input);
    const cursor = input.cursor === undefined ? [] : ["--cursor", String(input.cursor)];
    const result = yield* share(
      cwd,
      ["why", input.target, ...cursor, "--json"],
      FoxWhyResult,
      input.fresh,
    );
    return { ...result, target: yield* link(yield* checkout(cwd), result.target) };
  });

  const addToAgents = Effect.fn("Fox.addToAgents")(function* () {
    const existing = foxServer(yield* serverSettings.getSettings);
    if (existing) return { added: false, name: existing[0], enabled: existing[1].enabled };
    const executable = yield* findExecutable("fox");
    if (executable === undefined) return yield* new FoxError({ reason: "missing" });
    let added = false;
    const settings = yield* serverSettings.updateSettings(
      {
        mcpServers: {
          [MCP_SERVER_NAME]: {
            enabled: true,
            transport: { type: "stdio", command: executable, args: ["mcp"], env: [] },
          },
        },
      },
      // Another server may hold the name, and another client may have added fox meanwhile.
      (current) =>
        (added = !foxServer(current) && !Object.hasOwn(current.mcpServers, MCP_SERVER_NAME)),
    );
    const server = foxServer(settings);
    if (!server) return yield* new FoxError({ reason: "failed" });
    return { added, name: server[0], enabled: server[1].enabled };
  });

  return Fox.of({ ready, radar, map, why, addToAgents: addToAgents() });
});

export const layer = Layer.effect(Fox, make);
