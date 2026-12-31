import type { ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import {
  PageChangesError,
  type PageChangeArea,
  type PageChangesRun,
  type PageChangesSnapshot,
  type PagePictureRef,
  type PageStartCommand,
  type PageViewChange,
} from "@t3tools/contracts/pageChanges";
import { resolveProjectScripts } from "@t3tools/shared/projectScripts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as PreviewBrowser from "../preview/PreviewBrowser.ts";
import * as ServerBrowser from "../preview/ServerBrowser.ts";
import { makeHomeGit } from "../home/homeGit.ts";
import { forkParked, forkParkedFiber } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { joinAreas } from "./areas.ts";
import { checkoutCommit, PageServerError, startProject } from "./baseServer.ts";
import { makePageChangesStore } from "./PageChangesStore.ts";
import {
  localPage,
  PAGE_WIDTHS,
  pageAt,
  pagePath,
  planViews,
  type PlannedView,
  routesOfFiles,
  touchesInterface,
} from "./pages.ts";
import { PageCamera, type PagePicture, type PageShot } from "./pictures.ts";

const BEFORE_TIMEOUT = "45 seconds";
const TREE_TIMEOUT = "30 seconds";
const COMPARE_TIMEOUT = "4 minutes";
const MAX_REMEMBERED_RUNS = 20;
const MAX_FILES = 2_000;
const MAX_AREAS_WITH_ELEMENT = 6;

interface Files {
  readonly head: string;
  readonly changed: ReadonlyMap<string, string>;
}

interface Baseline {
  readonly runId: RunId;
  readonly threadId: ThreadId;
  readonly clock: number;
  readonly files: Files | null;
  /** The commit or tree with these files. Null when only the last commit is known. */
  readonly saved: string | null;
  readonly pictures: Map<string, PageShot>;
  readonly named: Set<string>;
  pages: ReadonlyArray<string>;
  scheme: "light" | "dark";
  taking: Fiber.Fiber<void> | null;
}

interface Workspace {
  readonly projectId: ProjectId;
  readonly cwd: string;
  readonly start: { readonly name: string; readonly command: string; readonly url: string } | null;
}

const viewKey = (view: PlannedView) => {
  const url = new URL(view.url);
  return JSON.stringify([pagePath(url), view.width, view.scheme]);
};

const isPageServerError = Schema.is(PageServerError);

export class PageChanges extends Context.Service<
  PageChanges,
  {
    /** The current answer, then again after every change. */
    readonly watch: (threadId: ThreadId) => Stream.Stream<PageChangesSnapshot, PageChangesError>;
    /** Compares the pages of the newest run now, on behalf of a person. */
    readonly compare: (input: {
      readonly threadId: ThreadId;
      readonly allowCommand?: string;
    }) => Effect.Effect<PageChangesRun, PageChangesError>;
    /** An agent names pages: photographed as they were if nothing changed yet, compared otherwise. */
    readonly compareForAgent: (input: {
      readonly threadId: ThreadId;
      readonly pages: ReadonlyArray<string>;
    }) => Effect.Effect<
      { readonly status: "before_taken"; readonly pages: ReadonlyArray<string> } | PageChangesRun,
      PageChangesError
    >;
    readonly picturePath: (attachmentId: string) => string;
  }
>()("t3/pageChanges/PageChanges") {}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const previews = yield* PreviewManager.PreviewManager;
  const browser = yield* ServerBrowser.ServerBrowser;
  const installedBrowser = yield* PreviewBrowser.PreviewBrowser;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const homeGit = yield* makeHomeGit;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { worktreesDir } = yield* ServerConfig.ServerConfig;
  const store = yield* makePageChangesStore;
  const changes = yield* PubSub.sliding<ThreadId>(256);
  const serviceScope = yield* Effect.scope;
  const cameras = yield* Semaphore.make(2);
  const baselines = new Map<ThreadId, Baseline>();
  const beginning = new Map<
    ThreadId,
    { readonly runId: RunId; readonly fiber: Fiber.Fiber<void> }
  >();
  const comparing = new Map<ThreadId, number>();
  const comparingOne = new Map<ThreadId, Semaphore.Semaphore>();
  const services = yield* Effect.context<
    | Effect.Services<ReturnType<typeof checkoutCommit>>
    | Effect.Services<ReturnType<typeof startProject>>
  >();

  const readFiles = Effect.fn("PageChanges.readFiles")(function* (cwd: string) {
    const run = (args: ReadonlyArray<string>) =>
      git.execute({
        operation: "pageChanges.status",
        cwd,
        args,
        env: { GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" },
        timeoutMs: 5_000,
        maxOutputBytes: 1024 * 1024,
      });
    const root = (yield* run(["rev-parse", "--show-toplevel"])).stdout.trim();
    const head = (yield* run(["rev-parse", "HEAD"])).stdout.trim();
    const entries = (yield* run([
      "status",
      "--porcelain",
      "--no-renames",
      "--untracked-files=all",
      "-z",
    ])).stdout
      .split("\0")
      .filter((entry) => entry.length > 3)
      .slice(0, MAX_FILES);
    const changed = yield* Effect.forEach(
      entries,
      (entry) => {
        const file = entry.slice(3);
        return fs.stat(path.join(root, file)).pipe(
          Effect.map((stat) => `${Option.getOrUndefined(stat.mtime)?.getTime() ?? 0}:${stat.size}`),
          Effect.orElseSucceed(() => "gone"),
          Effect.map((state) => [file, state] as const),
        );
      },
      { concurrency: 16 },
    );
    return { head, changed: new Map(changed) } satisfies Files;
  });
  const filesOf = (cwd: string) => readFiles(cwd).pipe(Effect.orElseSucceed(() => null));

  /** Null when Git could not tell. */
  const changedSince = Effect.fn("PageChanges.changedSince")(function* (
    cwd: string,
    start: Files | null,
  ) {
    if (start === null) return null;
    const now = yield* filesOf(cwd);
    if (now === null) return null;
    const names = new Set<string>();
    for (const file of new Set([...start.changed.keys(), ...now.changed.keys()])) {
      if (start.changed.get(file) !== now.changed.get(file)) names.add(file);
    }
    if (start.head !== now.head) {
      const committed = yield* git
        .execute({
          operation: "pageChanges.diff",
          cwd,
          args: ["diff", "--name-only", "--no-renames", "-z", start.head, now.head],
          env: { GIT_OPTIONAL_LOCKS: "0" },
          timeoutMs: 5_000,
          maxOutputBytes: 1024 * 1024,
        })
        .pipe(Effect.option);
      if (committed._tag === "None") return null;
      for (const file of committed.value.stdout.split("\0")) if (file !== "") names.add(file);
    }
    return [...names].filter(touchesInterface);
  });

  const workspaceOf = Effect.fn("PageChanges.workspaceOf")(
    function* (threadId: ThreadId) {
      const thread = yield* threads.getThreadShell(threadId);
      if (thread === null) return null;
      const project = Option.getOrUndefined(yield* projects.get(thread.projectId));
      if (project === undefined) return null;
      const scripts = resolveProjectScripts(yield* settings.getSettings, {
        id: project.projectId,
        scripts: project.scripts,
      });
      const start = scripts.find(
        (script) => script.previewUrl !== undefined && localPage(script.previewUrl) !== null,
      );
      return {
        projectId: project.projectId,
        cwd: thread.worktreePath ?? project.workspaceRoot,
        start: start?.previewUrl
          ? { name: start.name, command: start.command, url: start.previewUrl }
          : null,
      } satisfies Workspace;
    },
    Effect.orElseSucceed(() => null),
  );

  const openTabs = Effect.fn("PageChanges.openTabs")(function* (threadId: ThreadId) {
    const { sessions } = yield* previews.list({ threadId });
    return sessions.flatMap((session) => {
      if (session.profileId === INCOGNITO_BROWSER_PROFILE_ID) return [];
      if (session.navStatus._tag !== "Success" && session.navStatus._tag !== "Loading") return [];
      const url = localPage(session.navStatus.url);
      return url === null ? [] : [{ tabId: session.tabId, url, colorScheme: session.colorScheme }];
    });
  });

  const openCameras = Effect.fn("PageChanges.openCameras")(function* (input: {
    readonly threadId: ThreadId;
    readonly origins: ReadonlyArray<string>;
    readonly clock: number;
  }) {
    const tab = (yield* openTabs(input.threadId))[0];
    const session =
      tab === undefined ? null : yield* browser.pageSession(input.threadId, tab.tabId);
    return yield* Effect.forEach(
      PAGE_WIDTHS,
      ({ width, scale }) =>
        browser
          .pictureContext({
            deviceScaleFactor: scale,
            viewport: { width, height: 800 },
            serviceWorkers: "block",
            acceptDownloads: false,
            ...(session === null
              ? {}
              : {
                  storageState: {
                    cookies: [...session.cookies],
                    origins: input.origins.map((origin) => ({
                      origin,
                      localStorage: [...session.localStorage],
                    })),
                  },
                }),
          })
          .pipe(
            Effect.flatMap((context) =>
              Effect.tryPromise({
                try: () => PageCamera.open(context, { scale, clock: input.clock }),
                catch: (cause) =>
                  new PageServerError({ reason: "The browser could not open a page", cause }),
              }),
            ),
            Effect.map((camera) => ({ width, camera })),
          ),
      { concurrency: "unbounded" },
    );
  });
  type Cameras = Effect.Success<ReturnType<typeof openCameras>>;

  const usesScheme = (opened: Cameras, url: string) =>
    Effect.promise(() => opened[0]!.camera.usesScheme(url));

  const eachView = <A>(
    opened: Cameras,
    views: ReadonlyArray<PlannedView>,
    use: (camera: PageCamera, view: PlannedView) => Effect.Effect<A>,
  ) =>
    Effect.forEach(
      opened,
      ({ width, camera }) =>
        Effect.forEach(
          views.filter((view) => view.width === width),
          (view) => use(camera, view),
        ),
      { concurrency: "unbounded" },
    ).pipe(Effect.map((groups) => groups.flat()));

  const takeBefore = Effect.fn("PageChanges.takeBefore")(function* (
    baseline: Baseline,
    cwd: string,
    pages: ReadonlyArray<string>,
  ) {
    const opened = yield* openCameras({
      threadId: baseline.threadId,
      origins: [...new Set(pages.map((page) => new URL(page).origin))],
      clock: baseline.clock,
    });
    const both = yield* usesScheme(opened, pages[0]!);
    const views = planViews(pages, { first: baseline.scheme, both }).filter(
      (view) => !baseline.pictures.has(viewKey(view)),
    );
    yield* eachView(opened, views, (camera, view) =>
      Effect.gen(function* () {
        const shot = yield* Effect.promise(() => camera.take(view));
        // A picture taken after the first edit is no picture from before.
        const edited = yield* changedSince(cwd, baseline.files);
        if (edited === null || edited.length === 0) baseline.pictures.set(viewKey(view), shot);
      }),
    );
  });

  const inCamera = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    cameras.withPermits(1)(Effect.scoped(effect));

  const begin = Effect.fn("PageChanges.begin")(function* (threadId: ThreadId, runId: RunId) {
    if (baselines.get(threadId)?.runId === runId) return;
    const workspace = yield* workspaceOf(threadId);
    if (workspace === null) return;
    const tabs = yield* openTabs(threadId);
    const clock = yield* Clock.currentTimeMillis;
    const files = yield* filesOf(workspace.cwd);
    const baseline: Baseline = {
      runId,
      threadId,
      clock,
      files,
      saved:
        files === null || files.changed.size === 0
          ? (files?.head ?? null)
          : workspace.start === null
            ? null
            : yield* homeGit.treeOf(workspace.cwd).pipe(
                Effect.timeout(TREE_TIMEOUT),
                Effect.tapError((error) => Effect.logDebug("A run's first files not saved", error)),
                Effect.orElseSucceed(() => null),
              ),
      pictures: new Map(),
      named: new Set(),
      pages: tabs.map(({ url }) => url.href),
      scheme: tabs[0]?.colorScheme === "dark" ? "dark" : "light",
      taking: null,
    };
    baselines.delete(threadId);
    baselines.set(threadId, baseline);
    for (const oldest of baselines.keys()) {
      if (baselines.size <= MAX_REMEMBERED_RUNS) break;
      if (oldest !== threadId) baselines.delete(oldest);
    }
    if (tabs.length === 0 || Option.isNone(yield* installedBrowser.installed)) return;
    baseline.taking = yield* inCamera(takeBefore(baseline, workspace.cwd, baseline.pages)).pipe(
      Effect.timeout(BEFORE_TIMEOUT),
      Effect.ignore({ log: true }),
      Effect.forkIn(serviceScope),
    );
  });

  /** Beside the other chats, so that a slow folder does not delay their first look. */
  const beginSoon = Effect.fnUntraced(function* (threadId: ThreadId, runId: RunId) {
    const current = beginning.get(threadId);
    if (current?.runId === runId) return;
    if (current !== undefined) yield* Fiber.interrupt(current.fiber);
    const fiber = yield* begin(threadId, runId).pipe(
      Effect.ignore({ log: true }),
      Effect.ensuring(
        Effect.sync(() => {
          if (beginning.get(threadId)?.runId === runId) beginning.delete(threadId);
        }),
      ),
      Effect.forkIn(serviceScope),
    );
    if (fiber.pollUnsafe() === undefined) beginning.set(threadId, { runId, fiber });
  });
  const begun = (threadId: ThreadId) =>
    Effect.suspend(() => {
      const current = beginning.get(threadId);
      return current === undefined ? Effect.void : Fiber.await(current.fiber);
    });

  // A crash can leave whole package folders here, so nothing but a new checkout waits for it.
  const cleaning = yield* forkParkedFiber(
    fs
      .remove(path.join(worktreesDir, ".page-changes"), { recursive: true, force: true })
      .pipe(Effect.ignore({ log: true })),
  );

  const settle = (baseline: Baseline) =>
    baseline.taking === null ? Effect.void : Fiber.await(baseline.taking).pipe(Effect.asVoid);

  const comparePages = Effect.fn("PageChanges.comparePages")(function* (
    baseline: Baseline,
    workspace: Workspace,
    changedFiles: ReadonlyArray<string>,
  ) {
    const startedAt = yield* Clock.currentTimeMillis;
    const tabs = yield* openTabs(baseline.threadId);
    const { start } = workspace;
    const allowed = start !== null && (yield* store.isAllowed(workspace.projectId, start.command));
    const liveOrigin =
      URL.parse(baseline.pages[0] ?? "")?.origin ??
      tabs[0]?.url.origin ??
      [...baseline.named].flatMap((page) => localPage(page)?.origin ?? [])[0];
    const base =
      allowed && baseline.files !== null
        ? { commit: baseline.saved ?? baseline.files.head, start }
        : null;
    if (liveOrigin === undefined && base === null) {
      return yield* new PageChangesError({ reason: "No page of this project is open" });
    }
    const origin =
      liveOrigin ??
      (yield* startProject({
        cwd: workspace.cwd,
        command: base!.start.command,
        previewUrl: base!.start.url,
      })).origin;
    const wanted = [
      ...baseline.pages,
      ...tabs.map(({ url }) => url.href),
      ...baseline.named,
      ...routesOfFiles(changedFiles),
      ...(liveOrigin === undefined && base !== null ? [pagePath(new URL(base.start.url))] : []),
    ].flatMap((page) => (localPage(page) ?? pageAt(origin, page))?.href ?? []);
    const pages = [...new Set(wanted)];

    const plan = (both: boolean) => planViews(pages, { first: baseline.scheme, both });
    const lacksBefore = pages.some(
      (url) =>
        !baseline.pictures.has(
          viewKey({ url, width: PAGE_WIDTHS[0].width, scheme: baseline.scheme }),
        ),
    );
    const folder = path.join(worktreesDir, ".page-changes");
    let baseReason: string | null = null;
    const baseServer =
      !lacksBefore || base === null
        ? null
        : yield* Fiber.await(cleaning).pipe(
            Effect.andThen(
              checkoutCommit({ cwd: workspace.cwd, commit: base.commit, parent: folder }),
            ),
            Effect.flatMap((cwd) =>
              startProject({ cwd, command: base.start.command, previewUrl: base.start.url }),
            ),
            Effect.catchIf(isPageServerError, (error) => {
              baseReason = error.reason;
              return Effect.succeed(null);
            }),
          );
    const opened = yield* openCameras({
      threadId: baseline.threadId,
      origins: [
        ...new Set([
          ...pages.map((page) => new URL(page).origin),
          ...(baseServer ? [baseServer.origin] : []),
        ]),
      ],
      clock: baseline.clock,
    });
    const views = plan(pages[0] !== undefined && (yield* usesScheme(opened, pages[0])));
    if (baseServer !== null) {
      yield* eachView(
        opened,
        views.filter((view) => !baseline.pictures.has(viewKey(view))),
        (camera, view) => {
          const url = new URL(view.url);
          return Effect.promise(() =>
            camera.take({ ...view, url: `${baseServer.origin}${pagePath(url)}` }),
          ).pipe(Effect.map((shot) => baseline.pictures.set(viewKey(view), shot)));
        },
      );
    }

    const saved: string[] = [];
    const save = Effect.fn("PageChanges.save")(
      function* (picture: PagePicture | null) {
        if (picture === null) return null;
        const attachmentId = yield* store.savePicture(baseline.threadId, picture.png);
        if (attachmentId === null) return null;
        saved.push(attachmentId);
        return {
          attachmentId,
          width: picture.width,
          height: picture.height,
          sizeBytes: picture.png.length,
        } satisfies PagePictureRef;
      },
      Effect.orElseSucceed(() => null),
    );

    const compareView = Effect.fn("PageChanges.compareView")(function* (
      camera: PageCamera,
      view: PlannedView,
    ) {
      const before = baseline.pictures.get(viewKey(view));
      const after = yield* Effect.promise(() => camera.take(view));
      const url = new URL(view.url);
      const common = {
        id: viewKey(view),
        path: pagePath(url),
        url: view.url,
        title:
          after.state === "taken" ? after.title : before?.state === "taken" ? before.title : "",
        width: view.width,
        scheme: view.scheme,
      };
      const answer = Effect.fn("PageChanges.answer")(function* (
        state: PageViewChange["state"],
        details: { readonly areas?: ReadonlyArray<PageChangeArea>; readonly reason?: string } = {},
      ) {
        const kept = state !== "same";
        return {
          ...common,
          state,
          before: kept && before?.state === "taken" ? yield* save(before) : null,
          after: kept && after.state === "taken" ? yield* save(after) : null,
          areas: details.areas ?? [],
          moving: after.state === "taken" ? after.moving : [],
          reason: details.reason ?? null,
        } satisfies PageViewChange;
      });
      if (after.state === "failed") return yield* answer("notCompared", { reason: after.reason });
      if (before === undefined) {
        return yield* answer("notCompared", { reason: baseReason ?? "No picture from before" });
      }
      if (before.state === "failed") return yield* answer("notCompared", { reason: before.reason });
      if (before.state === "absent")
        return yield* answer(after.state === "absent" ? "same" : "added");
      if (after.state === "absent") return yield* answer("removed");
      if (!before.steady || !after.steady) return yield* answer("unsteady");
      const regions = yield* Effect.tryPromise({
        try: () => camera.compare(before, after),
        catch: (cause) => new PageServerError({ reason: "The pictures could not be read", cause }),
      }).pipe(
        Effect.tapError((error) => Effect.logWarning("page pictures not compared", error)),
        Effect.orElseSucceed(() => null),
      );
      if (regions === null)
        return yield* answer("notCompared", { reason: "The pictures could not be read" });
      if (regions.length === 0) return yield* answer("same");
      const areas = yield* Effect.forEach(regions, (region, index) =>
        region.after === null || index >= MAX_AREAS_WITH_ELEMENT
          ? Effect.succeed({ ...region, element: null })
          : Effect.promise(() => camera.elementAt(region.after!)).pipe(
              Effect.map((element) => ({ ...region, element })),
            ),
      );
      return yield* answer("changed", {
        areas: joinAreas(areas).toSorted(
          (a, b) => (a.after ?? a.before)!.y - (b.after ?? b.before)!.y,
        ),
      });
    });

    return yield* Effect.gen(function* () {
      const compared = yield* eachView(opened, views, compareView);
      const order = new Map(views.map((view, index) => [viewKey(view), index]));
      const sorted = compared.toSorted((a, b) => order.get(a.id)! - order.get(b.id)!);
      const run: PageChangesRun = {
        runId: baseline.runId,
        threadId: baseline.threadId,
        baseCommit: baseServer === null ? null : base!.commit,
        ...(baseServer !== null && baseline.saved === null ? { fromLastCommit: true } : {}),
        views: sorted,
        changedPages: new Set(
          sorted.flatMap((view) =>
            ["changed", "added", "removed"].includes(view.state) ? [view.path] : [],
          ),
        ).size,
        reason: baseReason,
        comparedAt: DateTime.formatIso(yield* DateTime.now),
        durationMs: (yield* Clock.currentTimeMillis) - startedAt,
        sizeBytes: sorted.reduce(
          (sum, view) => sum + (view.before?.sizeBytes ?? 0) + (view.after?.sizeBytes ?? 0),
          0,
        ),
      };
      yield* store.save(run);
      return run;
    }).pipe(Effect.onError(() => store.discard(saved).pipe(Effect.ignore)));
  });

  const tell = (threadId: ThreadId) => PubSub.publish(changes, threadId).pipe(Effect.asVoid);
  const oneAtATime = (threadId: ThreadId) => {
    const existing = comparingOne.get(threadId);
    if (existing !== undefined) return existing;
    const created = Semaphore.makeUnsafe(1);
    comparingOne.set(threadId, created);
    return created;
  };

  const compareRun = Effect.fn("PageChanges.compareRun")(function* (
    baseline: Baseline,
    workspace: Workspace,
    changedFiles: ReadonlyArray<string>,
  ) {
    return yield* oneAtATime(baseline.threadId).withPermits(1)(
      Effect.acquireUseRelease(
        Effect.sync(() =>
          comparing.set(baseline.threadId, (comparing.get(baseline.threadId) ?? 0) + 1),
        ).pipe(Effect.andThen(tell(baseline.threadId))),
        () =>
          settle(baseline).pipe(
            Effect.andThen(inCamera(comparePages(baseline, workspace, changedFiles))),
            Effect.provideContext(services),
            Effect.timeoutOrElse({
              duration: COMPARE_TIMEOUT,
              orElse: () =>
                Effect.fail(new PageChangesError({ reason: "The pages took too long" })),
            }),
            Effect.mapError(
              (error) =>
                new PageChangesError({
                  reason:
                    isPageServerError(error) || error._tag === "PageChangesError"
                      ? error.reason
                      : error.message,
                  cause: error,
                }),
            ),
          ),
        () =>
          Effect.sync(() => {
            const left = (comparing.get(baseline.threadId) ?? 1) - 1;
            if (left > 0) comparing.set(baseline.threadId, left);
            else comparing.delete(baseline.threadId);
          }).pipe(Effect.andThen(tell(baseline.threadId))),
      ),
    );
  });

  const saveFailure = Effect.fn("PageChanges.saveFailure")(function* (
    baseline: Baseline,
    reason: string,
  ) {
    yield* store.save({
      runId: baseline.runId,
      threadId: baseline.threadId,
      baseCommit: null,
      views: [],
      changedPages: 0,
      reason,
      comparedAt: DateTime.formatIso(yield* DateTime.now),
      durationMs: 0,
      sizeBytes: 0,
    });
    yield* tell(baseline.threadId);
  });

  const finish = Effect.fn("PageChanges.finish")(function* (threadId: ThreadId, runId: RunId) {
    yield* begun(threadId);
    const baseline = baselines.get(threadId);
    if (baseline?.runId !== runId) return;
    const workspace = yield* workspaceOf(threadId);
    if (workspace === null) return;
    const files = yield* changedSince(workspace.cwd, baseline.files);
    if (files !== null && files.length === 0) return;
    const pagesKnown = baseline.pages.length > 0 || (yield* openTabs(threadId)).length > 0;
    const allowed =
      workspace.start !== null &&
      (yield* store.isAllowed(workspace.projectId, workspace.start.command));
    if (!pagesKnown && baseline.named.size === 0 && !allowed) return;
    if (Option.isNone(yield* installedBrowser.installed)) return;
    yield* compareRun(baseline, workspace, files ?? []).pipe(
      Effect.catch((error) => saveFailure(baseline, error.reason)),
    );
  });

  const baselineFor = Effect.fn("PageChanges.baselineFor")(function* (threadId: ThreadId) {
    yield* begun(threadId);
    const baseline = baselines.get(threadId);
    if (baseline !== undefined) return baseline;
    const thread = yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
    const workspace = yield* workspaceOf(threadId);
    if (thread?.latestRunId == null || workspace === null) {
      return yield* new PageChangesError({ reason: "This chat has changed nothing yet" });
    }
    const files = yield* filesOf(workspace.cwd);
    // Fox restarted since the run began, so only the commit is left of the state before.
    const restored: Baseline = {
      runId: thread.latestRunId,
      threadId,
      clock: yield* Clock.currentTimeMillis,
      files: files === null ? null : { head: files.head, changed: new Map() },
      saved: null,
      pictures: new Map(),
      named: new Set(),
      pages: [],
      scheme: "light",
      taking: null,
    };
    baselines.set(threadId, restored);
    return restored;
  });

  const readyBrowser = installedBrowser.executable.pipe(
    Effect.mapError((cause) => new PageChangesError({ reason: cause.message, cause })),
  );

  const compare: PageChanges["Service"]["compare"] = Effect.fn("PageChanges.compare")(function* ({
    threadId,
    allowCommand,
  }) {
    const workspace = yield* workspaceOf(threadId);
    if (workspace === null)
      return yield* new PageChangesError({ reason: "This chat has no folder" });
    if (allowCommand !== undefined) {
      if (workspace.start?.command !== allowCommand) {
        return yield* new PageChangesError({ reason: "The start command has changed" });
      }
      yield* store
        .allow(workspace.projectId, allowCommand)
        .pipe(
          Effect.mapError(
            (cause) => new PageChangesError({ reason: "The permission could not be saved", cause }),
          ),
        );
    }
    yield* readyBrowser;
    const baseline = yield* baselineFor(threadId);
    const files = yield* changedSince(workspace.cwd, baseline.files);
    return yield* compareRun(baseline, workspace, files ?? []);
  });

  const compareForAgent: PageChanges["Service"]["compareForAgent"] = Effect.fn(
    "PageChanges.compareForAgent",
  )(function* ({ threadId, pages }) {
    yield* readyBrowser;
    const workspace = yield* workspaceOf(threadId);
    if (workspace === null)
      return yield* new PageChangesError({ reason: "This chat has no folder" });
    const baseline = yield* baselineFor(threadId);
    for (const page of pages) baseline.named.add(page);
    const files = yield* changedSince(workspace.cwd, baseline.files);
    if (files !== null && files.length === 0) {
      yield* settle(baseline);
      const origin =
        URL.parse(baseline.pages[0] ?? "")?.origin ??
        (yield* openTabs(threadId))[0]?.url.origin ??
        pages.flatMap((page) => localPage(page)?.origin ?? [])[0];
      const known = [...baseline.pages, ...baseline.named].flatMap(
        (page) =>
          (localPage(page) ?? (origin === undefined ? null : pageAt(origin, page)))?.href ?? [],
      );
      if (known.length > 0) {
        yield* inCamera(takeBefore(baseline, workspace.cwd, [...new Set(known)])).pipe(
          Effect.timeout(BEFORE_TIMEOUT),
          Effect.mapError(
            (cause) => new PageChangesError({ reason: "The pages could not be opened", cause }),
          ),
        );
        baseline.pages = [...new Set(known)];
        const taken = new Set(
          [...baseline.pictures].flatMap(([key, shot]) =>
            shot.state === "failed" ? [] : [(JSON.parse(key) as [string])[0]],
          ),
        );
        return { status: "before_taken" as const, pages: [...taken] };
      }
    }
    return yield* compareRun(baseline, workspace, files ?? []);
  });

  const snapshot = Effect.fn("PageChanges.snapshot")(
    function* (threadId: ThreadId) {
      const workspace = yield* workspaceOf(threadId);
      const start: PageStartCommand | null =
        workspace?.start == null
          ? null
          : {
              name: workspace.start.name,
              command: workspace.start.command,
              allowed: yield* store.isAllowed(workspace.projectId, workspace.start.command),
            };
      return {
        runs: yield* store.list(threadId),
        comparing: comparing.has(threadId),
        start,
      } satisfies PageChangesSnapshot;
    },
    Effect.mapError(
      (cause) => new PageChangesError({ reason: "The page pictures could not be read", cause }),
    ),
  );

  const watch: PageChanges["Service"]["watch"] = (threadId) =>
    Stream.unwrap(
      Effect.map(PubSub.subscribe(changes), (subscription) =>
        Stream.concat(
          Stream.fromEffect(snapshot(threadId)),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((changed) => changed === threadId),
            Stream.mapEffect(() => snapshot(threadId)),
          ),
        ),
      ),
    );

  yield* forkParked(
    threads.streamReactorEvents("withTurnItems").pipe(
      Stream.runForEach((event) => {
        if (event.type === "thread.deleted") {
          const current = beginning.get(event.threadId);
          return (current === undefined ? Effect.void : Fiber.interrupt(current.fiber)).pipe(
            Effect.andThen(
              Effect.sync(() => {
                baselines.delete(event.threadId);
                comparingOne.delete(event.threadId);
              }),
            ),
            Effect.andThen(store.removeThread(event.threadId)),
            Effect.ignore({ log: true }),
          );
        }
        if (event.type !== "run.updated" && event.type !== "run.created") return Effect.void;
        const { id, threadId, status } = event.payload;
        if (status === "preparing" || status === "starting" || status === "running") {
          return beginSoon(threadId, id);
        }
        if (status === "completed" || status === "interrupted" || status === "failed") {
          return finish(threadId, id).pipe(
            Effect.ignore({ log: true }),
            Effect.forkIn(serviceScope),
            Effect.asVoid,
          );
        }
        return Effect.void;
      }),
    ),
  );

  return PageChanges.of({ watch, compare, compareForAgent, picturePath: store.picturePath });
});

export const layer = Layer.effect(PageChanges, make);
