import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EXAMPLE_AGENT_INSTANCE_ID } from "@t3tools/contracts/sampleProject";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerConfig from "../config.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../project/ProjectFaviconResolver.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as SampleProject from "./SampleProject.ts";
import { SAMPLE_FILES, TOTALS_FILE } from "./sampleFiles.ts";

const layerEnrichment = ProjectEnrichmentService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
        resolve: () => Effect.succeed(null),
      }),
      Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
        invalidate: () => Effect.void,
        resolvePath: () => Effect.succeed(null),
      }),
    ),
  ),
);

const layer = (home: string, hasGit: boolean) =>
  SampleProject.layer.pipe(
    Layer.provide(
      hasGit
        ? Layer.empty
        : Layer.effect(
            GitVcsDriver.GitVcsDriver,
            GitVcsDriver.GitVcsDriver.pipe(
              Effect.map((real) => ({ ...real, execute: () => Effect.fail("no Git") as never })),
            ),
          ),
    ),
    Layer.provideMerge(RuntimeLayer.layerProjectService),
    Layer.provideMerge(layerEnrichment),
    Layer.provideMerge(WorkspacePaths.layer),
    Layer.provideMerge(GitVcsDriver.layer.pipe(Layer.provideMerge(VcsProcess.layer))),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(ServerSettings.layerTest()),
    Layer.provideMerge(ServerConfig.layerTest(home, home)),
    Layer.provideMerge(Layer.succeed(HostProcess.HomeDirectory, home)),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const withHome = <A, E>(
  body: (
    home: string,
  ) => Effect.Effect<
    A,
    E,
    | SampleProject.SampleProject
    | ProjectService.ProjectService
    | ServerSettings.ServerSettingsService
    | GitVcsDriver.GitVcsDriver
    | FileSystem.FileSystem
  >,
  hasGit = true,
) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    const home = yield* files.makeTempDirectoryScoped({ prefix: "fox-sample-" });
    return yield* body(home).pipe(Effect.provide(layer(home, hasGit)));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect("makes a project with one commit and one open change, once", () =>
  withHome((home) =>
    Effect.gen(function* () {
      const sample = yield* SampleProject.SampleProject;
      const git = yield* GitVcsDriver.GitVcsDriver;
      assert.isNull((yield* sample.status).sample);
      const made = yield* sample.create({});
      assert.equal(made.workspaceRoot, `${home}/projects/fox-sample`);
      const read = (args: ReadonlyArray<string>) =>
        git
          .execute({ operation: "test", cwd: made.workspaceRoot, args })
          .pipe(Effect.map(({ stdout }) => stdout.trim()));
      assert.equal(yield* read(["status", "--porcelain"]), "M style.css");
      assert.equal(yield* read(["rev-list", "--count", "HEAD"]), "1");
      assert.deepEqual(yield* sample.create({}), made);
      assert.deepEqual((yield* sample.status).sample, made);
    }),
  ),
);

it.effect("leaves a folder of the person alone and takes the next name", () =>
  withHome((home) =>
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem;
      yield* files.makeDirectory(`${home}/work/fox-sample`, { recursive: true });
      const sample = yield* SampleProject.SampleProject;
      const made = yield* sample.create({ parentPath: `${home}/work` });
      assert.equal(made.workspaceRoot, `${home}/work/fox-sample-2`);
      yield* sample.remove;
      assert.deepEqual(yield* files.readDirectory(`${home}/work`), ["fox-sample"]);
      assert.deepEqual(yield* files.readDirectory(`${home}/work/fox-sample`), []);
    }),
  ),
);

it.effect("removes the project, its agent and only the files that Fox made", () =>
  withHome((home) =>
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem;
      const sample = yield* SampleProject.SampleProject;
      const projects = yield* ProjectService.ProjectService;
      const settings = yield* ServerSettings.ServerSettingsService;
      const exampleWords = { fix: "fix it", note: "when?", other: "only this" };
      const { projectId, workspaceRoot } = yield* sample.create({
        withExample: true,
        exampleWords,
      });
      yield* sample.status;
      const before = yield* settings.getSettings;
      assert.include(
        JSON.stringify(before.providerInstances[EXAMPLE_AGENT_INSTANCE_ID]?.config),
        JSON.stringify(JSON.stringify(exampleWords)).slice(1, -1),
      );
      assert.isFalse(before.providerInstances[EXAMPLE_AGENT_INSTANCE_ID]?.enabled);
      assert.isTrue(
        before.projectSettingsOverrides[projectId]?.providerInstances?.[EXAMPLE_AGENT_INSTANCE_ID]
          ?.enabled,
      );
      yield* files.writeFileString(`${workspaceRoot}/src/mine.txt`, "mine");
      assert.equal((yield* sample.remove).keptFolder, workspaceRoot);
      assert.sameMembers(yield* files.readDirectory(workspaceRoot), [".git", "src"]);
      assert.deepEqual(yield* files.readDirectory(`${workspaceRoot}/src`), ["mine.txt"]);
      assert.isTrue(Option.isNone(yield* projects.getById(projectId)));
      const after = yield* settings.getSettings;
      assert.notProperty(after.providerInstances, EXAMPLE_AGENT_INSTANCE_ID);

      yield* sample.create({});
      assert.equal((yield* sample.remove).keptFolder, null);
      assert.isTrue(yield* files.exists(`${home}/projects/fox-sample/src/mine.txt`));
    }),
  ),
);

it.effect("writes the planted error again only when asked", () =>
  withHome(() =>
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem;
      const sample = yield* SampleProject.SampleProject;
      const { workspaceRoot } = yield* sample.create({});
      const totals = `${workspaceRoot}/${TOTALS_FILE}`;
      assert.isFalse((yield* sample.create({})).isFixed);
      yield* files.writeFileString(totals, "fixed");
      assert.isTrue((yield* sample.create({})).isFixed);
      assert.equal(yield* files.readFileString(totals), "fixed");
      assert.isFalse((yield* sample.create({ putErrorBack: true })).isFixed);
      assert.equal(yield* files.readFileString(totals), SAMPLE_FILES[TOTALS_FILE]);
    }),
  ),
);

it.effect("says why nothing was made without write permission", () =>
  withHome((home) =>
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem;
      yield* files.makeDirectory(`${home}/locked`);
      yield* files.chmod(`${home}/locked`, 0o500);
      const sample = yield* SampleProject.SampleProject;
      const denied = yield* Effect.flip(sample.create({ parentPath: `${home}/locked` }));
      const missing = yield* Effect.flip(sample.create({ parentPath: `${home}/nowhere` }));
      assert.deepEqual([denied.reason, missing.reason], ["no-permission", "no-parent"]);
      assert.isNull((yield* sample.status).sample);
    }),
  ),
);

it.effect("makes the sample without Git", () =>
  withHome(
    () =>
      Effect.gen(function* () {
        const files = yield* FileSystem.FileSystem;
        const sample = yield* SampleProject.SampleProject;
        const { hasGit, workspaceRoot } = yield* sample.create({});
        assert.isFalse(hasGit);
        assert.isTrue(yield* files.exists(`${workspaceRoot}/${TOTALS_FILE}`));
        assert.equal((yield* sample.remove).keptFolder, null);
      }),
    false,
  ),
);
