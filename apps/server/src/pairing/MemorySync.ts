import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type MemorySyncComputer,
  MemorySyncError,
  MemorySyncOffer,
  type MemorySyncProblem,
  type MemorySyncSnapshot,
} from "@t3tools/contracts/pairing";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { forkParked } from "../serverActivation.ts";
import type { PairAnswer } from "./PairClient.ts";
import type { PairDoorAnswer } from "./PairDoor.ts";
import * as FoxPerson from "./FoxPerson.ts";
import * as PairKeys from "./PairKeys.ts";

const VERSION = 1;
const MAX_ROUNDS = 20;
const EVERY = Duration.toMillis(Duration.minutes(15));
const AFTER_WORK = Duration.toMillis(Duration.seconds(30));
const LONGEST_WAIT = Duration.toMillis(Duration.hours(1));

const Request = Schema.Struct({ version: Schema.Int, packet: Schema.String });
const Answer = Schema.Struct({ again: Schema.Boolean, packet: Schema.String });
const Refusal = Schema.Struct({ error: Schema.String });
const decodeRequest = Schema.decodeUnknownOption(Request);
const decodeAnswer = Schema.decodeUnknownOption(Answer);
const decodeRefusal = Schema.decodeUnknownOption(Refusal);
const isOffer = Schema.is(MemorySyncOffer);

/** What the other computer says when it takes no notes, and what that means here. */
const REFUSALS: Readonly<Record<string, MemorySyncProblem>> = {
  off: "off_there",
  fox_db: "fox_db_there",
  versions: "versions",
  failed: "failed",
};

const refuse = (error: string): PairDoorAnswer => ({ status: 403, body: { error } });

interface Turn {
  syncing: boolean;
  problem: MemorySyncProblem | null;
  failures: number;
  /** When the next sync is due, if that computer is on. */
  due: number;
}

type Send = (row: PairKeys.PairRow, body: unknown) => Effect.Effect<PairAnswer | null>;

/**
 * Carries the packets of `fox mem sync` between paired computers. fox-db decides what is in them,
 * merges them, and shares only projects that are on at both ends.
 */
export class MemorySync extends Context.Service<
  MemorySync,
  {
    readonly subscribe: Stream.Stream<MemorySyncSnapshot>;
    readonly refresh: Effect.Effect<void>;
    readonly set: (
      projectId: ProjectId | null,
      on: boolean,
    ) => Effect.Effect<void, MemorySyncError>;
    /** Turns a project on and joins it with the one that another computer offers under `key`. */
    readonly connect: (key: string, projectId: ProjectId) => Effect.Effect<void, MemorySyncError>;
    readonly syncNow: (environmentId: EnvironmentId) => Effect.Effect<void>;
    /** An agent run ended here, and may have saved notes. */
    readonly worked: Effect.Effect<void>;
    /** That computer is on. Syncs when it is time to. */
    readonly met: (environmentId: EnvironmentId) => Effect.Effect<void>;
    readonly answer: (environmentId: EnvironmentId, body: unknown) => Effect.Effect<PairDoorAnswer>;
    readonly serve: (send: Send) => Effect.Effect<void>;
  }
>()("t3/pairing/MemorySync") {}

const make = Effect.gen(function* () {
  const fox = yield* FoxPerson.FoxPerson;
  const keys = yield* PairKeys.PairKeys;
  const projects = yield* ProjectService.ProjectService;
  const scope = yield* Effect.scope;
  const turns = new Map<EnvironmentId, Turn>();
  const snapshot = yield* SubscriptionRef.make<MemorySyncSnapshot>({
    problem: null,
    projects: [],
    allProjects: false,
    computers: [],
  });
  let send: Send = () => Effect.succeed(null);

  const rows = keys.list.pipe(Effect.orElseSucceed((): ReadonlyArray<PairKeys.PairRow> => []));
  const turnOf = (environmentId: EnvironmentId) => {
    const known = turns.get(environmentId);
    if (known !== undefined) return known;
    const turn: Turn = { syncing: false, problem: null, failures: 0, due: 0 };
    turns.set(environmentId, turn);
    return turn;
  };

  const localProjects = projects.snapshot.pipe(
    Effect.map((all) => all.projects),
    Effect.tapError((cause) => Effect.logWarning("Projects could not be listed", { cause })),
    Effect.orElseSucceed(() => []),
  );

  const refresh = Effect.gen(function* () {
    const read = yield* Effect.result(fox.status);
    const status = read._tag === "Success" ? read.success : undefined;
    const shared = new Map(status?.projects.map(({ folder, held_back }) => [folder, held_back]));
    const listed = yield* Effect.forEach(
      yield* localProjects,
      ({ id, title, workspaceRoot }) =>
        Effect.map(
          shared.size === 0 ? Effect.succeed(null) : fox.folderOf(workspaceRoot),
          (at) => ({
            projectId: id,
            title,
            on: at !== null && shared.has(at),
            heldBack: (at === null ? undefined : shared.get(at)) ?? 0,
          }),
        ),
      { concurrency: 4 },
    );
    const peers = new Map(status?.peers.map((peer) => [peer.peer, peer]));
    const computers = (yield* rows).map(({ environmentId }): MemorySyncComputer => {
      const { syncing, problem } = turnOf(environmentId);
      const peer = peers.get(environmentId);
      return {
        environmentId,
        syncing,
        problem,
        lastSyncAt: peer === undefined ? null : Option.getOrNull(DateTime.make(peer.last * 1000)),
        offers: (peer?.waiting ?? []).filter(isOffer),
      };
    });
    yield* SubscriptionRef.set(snapshot, {
      problem: read._tag === "Failure" ? read.failure.reason : null,
      projects: listed,
      allProjects: status?.all.on ?? false,
      computers,
    });
  }).pipe(Effect.withSpan("MemorySync.refresh"));

  const show = (environmentId: EnvironmentId) =>
    SubscriptionRef.update(snapshot, (current) => ({
      ...current,
      computers: current.computers.map((computer) => {
        if (computer.environmentId !== environmentId) return computer;
        const { syncing, problem } = turnOf(environmentId);
        return { ...computer, syncing, problem };
      }),
    }));

  const sharesNothing = Effect.map(
    fox.status,
    (status) => status.projects.length === 0 && !status.all.on,
  );

  /** Null once both have what the other one shares. */
  const exchange = Effect.fn("MemorySync.exchange")(function* (environmentId: EnvironmentId) {
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const row = (yield* rows).find((known) => known.environmentId === environmentId);
      if (row === undefined) return null;
      const packet = yield* fox.changes(environmentId);
      const answer = yield* send(row, { version: VERSION, packet });
      if (answer === null) return "unreachable";
      if (answer.status !== 200) {
        const refusal = Option.getOrUndefined(decodeRefusal(answer.body));
        return REFUSALS[refusal?.error ?? ""] ?? "old_fox_there";
      }
      const theirs = decodeAnswer(answer.body);
      if (Option.isNone(theirs)) return "failed";
      const applied = yield* fox.apply(environmentId, row.pairedAs, theirs.value.packet);
      if (!applied.complete) return "failed";
      if (!applied.again && !theirs.value.again) return null;
    }
    return null;
  });

  const sync = Effect.fn("MemorySync.sync")(function* (environmentId: EnvironmentId) {
    const turn = turnOf(environmentId);
    if (turn.syncing) return;
    turn.syncing = true;
    yield* Effect.gen(function* () {
      const result = yield* Effect.gen(function* () {
        if (yield* sharesNothing) return null;
        yield* show(environmentId);
        return yield* exchange(environmentId);
      }).pipe(
        Effect.catch(({ reason }) =>
          Effect.succeed<MemorySyncProblem | null>(reason === "versions" ? "versions" : "failed"),
        ),
      );
      const now = yield* Clock.currentTimeMillis;
      turn.problem = result;
      turn.failures = result === null || result === "off_there" ? 0 : turn.failures + 1;
      turn.due =
        now +
        (turn.failures === 0
          ? EVERY
          : Math.min(LONGEST_WAIT, Duration.toMillis(Duration.minutes(2 ** turn.failures))));
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          turn.syncing = false;
        }),
      ),
    );
    yield* refresh;
  });

  const syncAll = Effect.gen(function* () {
    for (const turn of turns.values()) {
      turn.failures = 0;
      turn.due = 0;
    }
    yield* Effect.forEach(yield* rows, ({ environmentId }) => sync(environmentId), {
      concurrency: 4,
      discard: true,
    });
  });

  const folder = Effect.fnUntraced(function* (projectId: ProjectId) {
    const project = (yield* localProjects).find(({ id }) => id === projectId);
    if (project === undefined) return yield* new MemorySyncError({ reason: "unknown_project" });
    return yield* fox.folderOf(project.workspaceRoot);
  });
  const changed = refresh.pipe(Effect.andThen(syncAll.pipe(Effect.forkIn(scope))), Effect.asVoid);

  return MemorySync.of({
    subscribe: Stream.unwrap(refresh.pipe(Effect.as(SubscriptionRef.changes(snapshot)))),
    refresh,
    set: Effect.fn("MemorySync.set")(function* (projectId, on) {
      yield* fox.set(projectId === null ? null : yield* folder(projectId), on);
      yield* changed;
    }),
    connect: Effect.fn("MemorySync.connect")(function* (key, projectId) {
      const at = yield* folder(projectId);
      yield* fox.set(at, true);
      yield* fox.map(at, key).pipe(Effect.ensuring(changed));
    }),
    syncNow: sync,
    worked: Effect.gen(function* () {
      const soon = (yield* Clock.currentTimeMillis) + AFTER_WORK;
      for (const turn of turns.values()) {
        if (turn.failures === 0) turn.due = Math.min(turn.due, soon);
      }
    }),
    met: Effect.fn("MemorySync.met")(function* (environmentId) {
      const turn = turnOf(environmentId);
      const back = turn.problem === "unreachable";
      if (back || (yield* Clock.currentTimeMillis) >= turn.due) yield* sync(environmentId);
    }),
    answer: Effect.fn("MemorySync.answer")(
      function* (environmentId, body) {
        const request = decodeRequest(body);
        if (Option.isNone(request)) return { status: 400, body: { error: "bad_request" } };
        if (request.value.version !== VERSION) return refuse("old_fox");
        if (yield* sharesNothing) return refuse("off");
        const row = (yield* rows).find((known) => known.environmentId === environmentId);
        if (row === undefined) return refuse("off");
        const { again } = yield* fox.apply(environmentId, row.pairedAs, request.value.packet);
        const packet = yield* fox.changes(environmentId);
        const turn = turnOf(environmentId);
        turn.problem = null;
        turn.failures = 0;
        if (!again) yield* refresh.pipe(Effect.forkIn(scope));
        return { status: 200, body: { again, packet } };
      },
      Effect.catch(({ reason }) =>
        Effect.succeed(refuse(reason === "versions" || reason === "failed" ? reason : "fox_db")),
      ),
    ),
    serve: Effect.fn("MemorySync.serve")((next) =>
      Effect.sync(() => {
        send = next;
      }),
    ),
  });
});

export const layer = Layer.effect(MemorySync, make);

export const layerFollowsWork = Layer.effectDiscard(
  Effect.gen(function* () {
    const memory = yield* MemorySync;
    const engine = yield* Orchestrator.OrchestratorV2;
    yield* forkParked(
      Stream.runForEach(engine.streamDomainEvents, (event) =>
        event.type === "run.updated" && event.payload.completedAt !== null
          ? memory.worked
          : Effect.void,
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Memory sync no longer follows agent runs", { cause }),
        ),
      ),
    );
  }),
);
