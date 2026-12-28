import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { SwarmCommitBundle } from "@t3tools/contracts/swarm";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { ASSET_ROUTE_PREFIX, issueBundleAssetUrl } from "../../assets/AssetAccess.ts";
import { createPendingAttachmentId } from "../../attachmentStore.ts";
import * as ServerConfig from "../../config.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as PeerLinks from "../PeerLinks.ts";
import * as HandoffGit from "./HandoffGit.ts";

const unavailable = (message: string) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message });
const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

export const stage = Effect.fn("PeerBranchTransfer.stage")(
  function* (cwd: string, base: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig.ServerConfig;
    const git = yield* GitVcsDriver.GitVcsDriver;
    const bundles = yield* HandoffGit.HandoffGit;
    const { commitSha: commit } = yield* git
      .resolveCommit({ cwd, revision: "HEAD" })
      .pipe(Effect.mapError(() => invalid("The worker checkout has no commit to return.")));
    if (commit === base) return { commit, relativeUrl: null };
    const outDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-swarm-result-" });
    const { bundlePath } = yield* bundles
      .packCommit({ cwd, commit, outDir, base })
      .pipe(Effect.mapError((error) => invalid(error.message)));
    const attachmentId = createPendingAttachmentId("bundle");
    const asset = path.join(config.attachmentsDir, `${attachmentId}.bundle`);
    yield* fs.makeDirectory(config.attachmentsDir, { recursive: true });
    yield* fs.copyFile(bundlePath, asset);
    const relativeUrl = yield* issueBundleAssetUrl(attachmentId).pipe(
      Effect.tapError(() => fs.remove(asset, { force: true }).pipe(Effect.ignore)),
      Effect.mapError(() => unavailable("Could not sign the worker's Git bundle for download.")),
    );
    return { commit, relativeUrl } satisfies SwarmCommitBundle;
  },
  Effect.scoped,
  (effect) =>
    effect.pipe(
      Effect.catchTags({
        PlatformError: () => Effect.fail(unavailable("Could not store the worker's Git bundle.")),
      }),
    ),
);

export const receive = Effect.fn("PeerBranchTransfer.receive")(
  function* (input: {
    readonly environmentId: EnvironmentId;
    readonly cwd: string;
    readonly branch: string;
    readonly bundle: SwarmCommitBundle;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const links = yield* PeerLinks.PeerLinks;
    const http = yield* HttpClient.HttpClient;
    const git = yield* HandoffGit.HandoffGit;
    if (input.bundle.relativeUrl === null) {
      return yield* git
        .importCommit({ cwd: input.cwd, branch: input.branch, commit: input.bundle.commit })
        .pipe(Effect.mapError((error) => invalid(error.message)));
    }
    const peer = yield* links
      .resolve(input.environmentId)
      .pipe(Effect.mapError(() => unavailable("The worker's machine is not reachable.")));
    const relative = input.bundle.relativeUrl;
    if (!relative.startsWith(ASSET_ROUTE_PREFIX + "/"))
      return yield* invalid("The paired machine did not return a Git bundle URL.");
    const url = new URL(relative, peer.url);
    if (
      url.origin !== new URL(peer.url).origin ||
      !url.pathname.startsWith(ASSET_ROUTE_PREFIX + "/")
    ) {
      return yield* invalid("The paired machine did not return a Git bundle URL.");
    }
    const response = yield* http.get(url.href).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      Effect.mapError(() => unavailable("Could not download the worker's Git bundle.")),
    );
    if (response.status !== 200)
      return yield* unavailable("The worker's Git bundle could not be downloaded.");
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-swarm-result-" });
    const bundlePath = path.join(directory, "worker.bundle");
    let bytes = 0;
    yield* response.stream.pipe(
      Stream.mapEffect((chunk) => {
        bytes += chunk.byteLength;
        return bytes > HandoffGit.MAX_HANDOFF_BUNDLE_BYTES
          ? Effect.fail(invalid("The worker's Git bundle is larger than 50 MiB."))
          : Effect.succeed(chunk);
      }),
      Stream.run(fs.sink(bundlePath)),
      Effect.catchTags({
        HttpClientError: () => Effect.fail(unavailable("The Git bundle download stopped.")),
      }),
    );
    yield* git
      .importCommit({
        cwd: input.cwd,
        branch: input.branch,
        commit: input.bundle.commit,
        bundlePath,
      })
      .pipe(Effect.mapError((error) => invalid(error.message)));
  },
  Effect.scoped,
  (effect) =>
    effect.pipe(
      Effect.catchTags({
        PlatformError: () => Effect.fail(unavailable("Could not save the worker's Git bundle.")),
      }),
    ),
);
