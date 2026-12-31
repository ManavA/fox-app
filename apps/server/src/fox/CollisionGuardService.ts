import {
  CommandId,
  MessageId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { CollisionClash } from "@t3tools/contracts/collisionGuard";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { makeHomeStore } from "../home/homeStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { FoxGraphPage } from "../project/FoxCodeGraphOutput.ts";
import * as FoxWorkspace from "../project/FoxWorkspace.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { clashThreadIds, type RaceMember } from "../swarm/raceClashes.ts";
import * as SwarmStore from "../swarm/SwarmStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import { makeCollisionGit } from "./collisionGit.ts";
import { clashIdentity, codeTokens, findClashes, type ChangedCode } from "./collisionGuard.ts";

interface Tree {
  readonly root: string;
  readonly threadIds: ReadonlyArray<ThreadId>;
  /** The files its own copy began with. */
  readonly start?: string | undefined;
}

interface Recipient {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly worktreePath: string;
}

interface RepositoryClash {
  readonly clash: CollisionClash;
  readonly leftRoot: string;
  readonly rightRoot: string;
}

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const encode = (value: unknown) => JSON.stringify(value);
const clip = (value: string, length: number) =>
  value.length <= length ? value : value.slice(0, length) + "\n…";

export class CollisionGuardService extends Context.Service<
  CollisionGuardService,
  {
    readonly snapshot: Effect.Effect<{
      readonly clashes: ReadonlyArray<CollisionClash>;
      readonly pendingThreadIds: ReadonlyArray<ThreadId>;
    }>;
    readonly refresh: Effect.Effect<boolean>;
    readonly changes: Effect.Effect<Stream.Stream<void>, never, Scope.Scope>;
    readonly tell: (id: string) => Effect.Effect<void, OrchestratorMcpFailure>;
  }
>()("t3/fox/CollisionGuardService") {}

const make = Effect.gen(function* () {
  const store = yield* SwarmStore.SwarmStore;
  const environment = yield* ServerEnvironment;
  const hereId = yield* environment.getEnvironmentId;
  const digester = yield* Digest.Digest;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const settings = yield* ServerSettings.ServerSettingsService;
  const fox = yield* FoxWorkspace.FoxWorkspace;
  const git = yield* makeCollisionGit;
  const copies = yield* makeHomeStore;
  const changes = yield* PubSub.sliding<void>(1);
  const wakes = yield* Queue.sliding<void>(1);
  const sending = yield* Semaphore.make(1);
  const scanning = yield* Semaphore.make(1);
  let clashes: ReadonlyArray<CollisionClash> = [];
  let pendingThreadIds: ReadonlyArray<ThreadId> = [];
  let recipients = new Map<ThreadId, Recipient>();
  let byRepository = new Map<string, ReadonlyArray<RepositoryClash>>();
  const delivered = new Set<string>();

  const tell = Effect.fn("CollisionGuard.tell")(function* (id: string) {
    yield* sending.withPermits(1)(
      Effect.gen(function* () {
        const clash = clashes.find((entry) => entry.id === id);
        if (clash === undefined) return yield* invalid("This clash has gone.");
        const failures = yield* Effect.forEach(
          [
            [clash.left, clash.right],
            [clash.right, clash.left],
          ] as const,
          ([side, other]) =>
            Effect.gen(function* () {
              const recipient = side.threadIds
                .map((threadId) => recipients.get(threadId))
                .find((entry) => entry !== undefined);
              if (recipient === undefined) return true;
              if ((yield* git.identify(recipient.worktreePath)) === undefined) return true;
              const key = `collision:${id}:${recipient.threadId}`;
              if (delivered.has(key)) return false;
              const result = yield* threads
                .sendToThread({
                  projectId: recipient.projectId,
                  threadId: recipient.threadId,
                  commandId: CommandId.make(key),
                  messageId: MessageId.make(key),
                  mode: "queue",
                  requiredWorktreePath: recipient.worktreePath,
                  attachments: [],
                  createdBy: "system",
                  creationSource: "server",
                  text:
                    `Clash with ${other.title}: ${clash.symbol} in ${clash.path}. Their change in ${other.path}:\n` +
                    `Before:\n${clip(other.before, 400)}\nAfter:\n${clip(other.after, 400)}`,
                })
                .pipe(Effect.option);
              if (result._tag === "Some") delivered.add(key);
              return result._tag === "None";
            }),
        );
        if (failures.some(Boolean)) return yield* invalid("A chat could not receive the clash.");
      }),
    );
  });

  const indexedCallers = Effect.fn("CollisionGuard.indexedCallers")(function* (
    main: string,
    entries: ReadonlyArray<ChangedCode>,
  ) {
    const targets = [
      ...new Map(
        entries
          .filter((item) => item.breaksCallers && item.symbol !== undefined)
          .map((item) => [encode([item.path, item.symbol]), item]),
      ).values(),
    ];
    return (yield* Effect.forEach(
      targets.slice(0, 12),
      (target) => {
        const symbol = target.symbol!;
        return fox
          .share(
            main,
            ["code", symbol, "--rel", "callers", "--json", "--budget", "4000"],
            FoxGraphPage,
            undefined,
          )
          .pipe(
            Effect.map((page) => {
              const match = page.matches[0];
              return page.stale ||
                page.ambiguous ||
                match?.path !== target.path ||
                match.name !== symbol
                ? []
                : page.edges
                    .filter((edge) => edge.certainty === "certain")
                    .map((edge) => ({ edge, target: { path: target.path, symbol } }));
            }),
            Effect.timeoutOrElse({ duration: "750 millis", orElse: () => Effect.succeed([]) }),
            Effect.orElseSucceed(() => []),
          );
      },
      { concurrency: 2 },
    )).flat();
  });

  const addIndexedCallers = (
    indexed: Effect.Success<ReturnType<typeof indexedCallers>>,
    entries: ReadonlyArray<ChangedCode>,
  ) =>
    entries.map((entry) => {
      const lines = entry.baseLines ?? entry.range;
      if (lines === undefined) return entry;
      const tokens = codeTokens(entry.after);
      const calls = indexed
        .filter(
          ({ edge, target }) =>
            edge.path === entry.path &&
            edge.line >= lines.start &&
            edge.line <= lines.end &&
            tokens.some(
              (token, index) =>
                token === target.symbol &&
                tokens[index + 1] === "(" &&
                !["function", "fn"].includes(tokens[index - 1] ?? ""),
            ),
        )
        .map(({ target }) => target);
      return calls.length === 0 ? entry : { ...entry, calls: [...(entry.calls ?? []), ...calls] };
    });

  const scanRepository = Effect.fn("CollisionGuard.scanRepository")(function* (
    trees: ReadonlyArray<Tree>,
    titles: Record<ThreadId, string>,
    races: ReadonlyMap<ThreadId, RaceMember>,
  ) {
    const first = trees[0];
    if (first === undefined || trees.length < 2) return { clashes: [], partial: false };
    const worktrees = yield* git.run(first.root, ["worktree", "list", "--porcelain", "-z"]);
    const main = worktrees
      ?.split("\0")
      .find((field) => field.startsWith("worktree "))
      ?.slice(9);
    if (main === undefined) return { clashes: [], partial: true };
    const head = (yield* git.run(main, ["rev-parse", "HEAD"]))?.trim();
    if (head === undefined) return { clashes: [], partial: true };
    const snapshots = yield* Effect.forEach(
      trees,
      (tree) =>
        Effect.gen(function* () {
          const base = (yield* git.run(tree.root, ["merge-base", head, "HEAD"]))?.trim();
          if (base === undefined) return undefined;
          return { ...tree, ...(yield* git.changes(tree.root, base, head, tree.start)) };
        }),
      { concurrency: 3 },
    );
    const indexed = yield* indexedCallers(
      main,
      snapshots.flatMap((snapshot) => snapshot?.changes ?? []),
    ).pipe(Effect.timeoutOrElse({ duration: "2 seconds", orElse: () => Effect.succeed([]) }));
    const comparable = snapshots.flatMap((tree) =>
      tree === undefined || tree.changes.length === 0
        ? []
        : [{ ...tree, changes: addIndexedCallers(indexed, tree.changes) }],
    );
    const results: RepositoryClash[] = [];
    for (const [index, left] of comparable.entries()) {
      for (const right of comparable.slice(index + 1)) {
        const ids = clashThreadIds(races, left.threadIds, right.threadIds);
        if (ids.left.length === 0 || ids.right.length === 0) continue;
        const side = (threadIds: ReadonlyArray<ThreadId>, edit: ChangedCode) => ({
          threadIds,
          title: titles[threadIds[0]!] ?? "Agent",
          path: edit.path,
          before: clip(edit.preview?.before ?? edit.before, 2_000),
          after: clip(edit.preview?.after ?? edit.after, 2_000),
        });
        for (const clash of findClashes(left.changes, right.changes)) {
          results.push({
            leftRoot: left.root,
            rightRoot: right.root,
            clash: {
              id: yield* digester.digestHex(
                Digest.sha256,
                new TextEncoder().encode(clashIdentity(clash, left.root, right.root)),
              ),
              kind: clash.kind,
              symbol: clash.target.symbol ?? `line ${Math.max(1, clash.target.range?.start ?? 1)}`,
              path: clash.target.path,
              left: side(ids.left, clash.left),
              right: side(ids.right, clash.right),
            },
          });
        }
      }
    }
    return {
      clashes: results,
      partial: snapshots.some((entry) => entry === undefined || entry.partial),
    };
  });

  const scan = Effect.fn("CollisionGuard.scan")(function* () {
    const races = yield* store.raceMemberships(hereId);
    const bindings = yield* projections.getThreadWorktreePaths({ includeArchived: true });
    if (bindings.length < 2) {
      byRepository.clear();
      git.retain(new Set());
      recipients.clear();
      if (clashes.length > 0 || pendingThreadIds.length > 0) {
        clashes = [];
        pendingThreadIds = [];
        yield* PubSub.publish(changes, undefined);
      }
      return true;
    }
    const found = yield* Effect.forEach(
      new Set(bindings.map(({ worktreePath }) => worktreePath)),
      (path) => git.identify(path).pipe(Effect.map((tree) => [path, tree] as const)),
      { concurrency: 4 },
    );
    const byPath = new Map(found);
    const repositories = new Map<string, Map<string, ThreadId[]>>();
    for (const { threadId, worktreePath } of bindings) {
      const tree = byPath.get(worktreePath);
      if (tree === undefined) continue;
      const repository = repositories.get(tree.common) ?? new Map<string, ThreadId[]>();
      repositories.set(tree.common, repository);
      const ids = repository.get(tree.root) ?? [];
      repository.set(tree.root, ids);
      ids.push(threadId);
    }
    git.retain(new Set([...repositories.values()].flatMap((trees) => [...trees.keys()])));
    const starts = new Map(
      (yield* copies.bases).flatMap(({ worktreePath, base }) => {
        const tree = byPath.get(worktreePath);
        return tree === undefined ? [] : [[tree.root, base] as const];
      }),
    );
    const settled = new Set(
      (yield* copies.settledPlaces).flatMap((path) => byPath.get(path)?.root ?? []),
    );
    const titles = yield* projections.getThreadTitles(bindings.map(({ threadId }) => threadId));
    const next = yield* Effect.forEach(
      repositories,
      ([common, trees]) =>
        scanRepository(
          [...trees]
            .filter(([root]) => !settled.has(root))
            .toSorted(([a], [b]) => a.localeCompare(b))
            .map(([root, ids]) => ({ root, threadIds: ids.toSorted(), start: starts.get(root) })),
          titles,
          races,
        ).pipe(
          Effect.timeoutOrElse({
            duration: "8 seconds",
            orElse: () =>
              Effect.succeed({
                partial: true,
                clashes: (byRepository.get(common) ?? []).flatMap((entry) => {
                  if (settled.has(entry.leftRoot) || settled.has(entry.rightRoot)) return [];
                  const leftIds = trees.get(entry.leftRoot);
                  const rightIds = trees.get(entry.rightRoot);
                  if (!leftIds || !rightIds) return [];
                  const { left, right } = clashThreadIds(
                    races,
                    entry.clash.left.threadIds.filter((id) => leftIds.includes(id)),
                    entry.clash.right.threadIds.filter((id) => rightIds.includes(id)),
                  );
                  if (left.length === 0 || right.length === 0) return [];
                  return [
                    {
                      ...entry,
                      clash: {
                        ...entry.clash,
                        left: { ...entry.clash.left, threadIds: left },
                        right: { ...entry.clash.right, threadIds: right },
                      },
                    },
                  ];
                }),
              }),
          }),
          Effect.map((result) => ({
            common,
            ...result,
            pending: result.partial ? [...trees.values()].flat() : [],
          })),
        ),
      { concurrency: 2 },
    );
    byRepository = new Map(next.map((entry) => [entry.common, entry.clashes]));
    const pending = next.flatMap((entry) => entry.pending).sort();
    const detected = [...byRepository.values()].flatMap((entries) =>
      entries.map(({ clash }) => clash),
    );
    if (encode(detected) !== encode(clashes) || encode(pending) !== encode(pendingThreadIds)) {
      const ids = new Set(
        detected.flatMap(({ left, right }) => [...left.threadIds, ...right.threadIds]),
      );
      const rows = yield* Effect.forEach(ids, projections.findThread, { concurrency: 4 });
      recipients = new Map(
        rows.flatMap((row) =>
          row === null || row.archivedAt !== null || row.worktreePath === null
            ? []
            : [
                [
                  row.id,
                  { threadId: row.id, projectId: row.projectId, worktreePath: row.worktreePath },
                ],
              ],
        ),
      );
      clashes = detected;
      pendingThreadIds = pending;
      yield* PubSub.publish(changes, undefined);
    }
    return pending.length === 0;
  });

  const wake = Queue.offer(wakes, undefined);
  let retryNoticeRefresh = false;
  const refresh = scanning
    .withPermits(1)(scan())
    .pipe(
      Effect.timeout("20 seconds"),
      Effect.orElseSucceed(() => false),
      Effect.tap((fresh) =>
        Effect.sync(() => {
          if (!fresh) retryNoticeRefresh = true;
        }),
      ),
    );
  yield* forkParked(Effect.forever(wake.pipe(Effect.andThen(Effect.sleep("12 seconds")))));
  yield* forkParked(
    Stream.runForEach(
      threads.streamReactorEvents("withTurnItems").pipe(
        Stream.filter(
          (event) =>
            event.type === "run.updated" &&
            event.payload.status !== "running" &&
            event.payload.status !== "queued",
        ),
        Stream.debounce("750 millis"),
      ),
      () => wake,
    ),
  );
  yield* forkParked(
    Effect.forever(
      Queue.take(wakes).pipe(
        Effect.andThen(refresh),
        Effect.tap((fresh) => {
          if (!fresh || !retryNoticeRefresh) return Effect.void;
          retryNoticeRefresh = false;
          return PubSub.publish(changes, undefined);
        }),
        Effect.andThen(
          Effect.gen(function* () {
            const current = yield* settings.getSettings.pipe(Effect.option);
            if (current._tag === "Some" && current.value.swarmTellClashes) {
              yield* Effect.forEach(clashes, ({ id }) => tell(id).pipe(Effect.ignore), {
                discard: true,
              });
            }
          }),
        ),
      ),
    ),
  );

  return CollisionGuardService.of({
    snapshot: Effect.sync(() => ({ clashes, pendingThreadIds })),
    refresh,
    changes: Effect.map(PubSub.subscribe(changes), Stream.fromSubscription),
    tell,
  });
});

export const layer = Layer.effect(CollisionGuardService, make).pipe(
  Layer.provide(SwarmStore.layer),
);
