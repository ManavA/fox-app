import { expect, it } from "@effect/vitest";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { UpdateHolder } from "@t3tools/shared/updateHolders";

type LongName =
  `${string}${"install" | "Install" | "import" | "Import" | "clone" | "Clone" | "UpdateProvider" | "PrepareAcp" | "Publish" | "StackedAction" | "vcsPull" | "CreateRef" | "SwitchRef" | "PreparePullRequest"}${string}`;
type LongRequest = Extract<keyof typeof WS_METHODS, LongName>;

/** A new request of this sort does not compile until it says whether an update waits for it. */
const holderOf = {
  agentSessionsImport: "chat-import",
  agentSessionsImportPeriod: "chat-import",
  webChatsImport: "chat-import",
  serverImportAcpRegistrySession: "chat-import",
  providerInstallStart: "agent-install",
  serverPrepareAcpRegistryAgent: "agent-install",
  serverUpdateProvider: "agent-update",
  sourceControlCloneRepository: "repository-clone",
  projectCloneStart: "repository-clone",
  projectCloneRetry: "repository-clone",
  gitRunStackedAction: "git-action",
  gitPreparePullRequestThread: "git-action",
  vcsPull: "git-action",
  vcsCreateRef: "git-action",
  vcsSwitchRef: "git-action",
  sourceControlPublishRepository: "git-action",
  sourceControlPublishHost: { none: "only looks" },
  projectCloneCancel: { none: "ends work" },
  providerInstallCancel: { none: "ends work" },
  providerInstallSubscribe: { none: "only looks" },
  subscribeProjectClones: { none: "only looks" },
  providerInstallRemove: { none: "removes files, and can run again" },
  serverUninstallAcpRegistryManagedBinary: { none: "removes files, and can run again" },
  chatGptImportProfile: { none: "checks and stores one sign-in" },
  cloudInstallRelayClient: { none: "puts the file in place only when complete" },
} satisfies Record<LongRequest, UpdateHolder | { readonly none: string }>;

it("every request that installs, imports, clones or changes a checkout says whether an update waits for it", () => {
  const long = Object.keys(WS_METHODS).filter((name) =>
    /install|import|clone|UpdateProvider|PrepareAcp|publish|StackedAction|vcsPull|CreateRef|SwitchRef|PreparePullRequest/iu.test(
      name,
    ),
  );
  expect(Object.keys(holderOf).toSorted()).toEqual(long.toSorted());
});
