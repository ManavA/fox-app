import { AttachmentCreateUploadUrlInput } from "./assets.ts";
import * as Schema from "effect/Schema";
import { GitPreparePullRequestThreadInput, GitRunStackedActionInput } from "./git.ts";
import {
  AuthAccessWriteScope,
  AuthEnvironmentMaintainScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  AuthTerminalOperateScope,
  type AuthEnvironmentScope,
  mcpClientScopes,
} from "./auth.ts";
import { PeerLinkLinkPairingInput } from "./peerLink.ts";
import { ORCHESTRATION_V2_WS_METHODS } from "./orchestrationV2.ts";
import { WS_METHODS } from "./rpc.ts";

/** Incremental client enforcement; the server still authorizes every request. */
export const CLIENT_GUARDED_RPC_SCOPES = {
  [WS_METHODS.attachmentsCreateUploadUrl]: AuthOrchestrationOperateScope,
  [WS_METHODS.reviewMarkParts]: AuthOrchestrationOperateScope,
  [WS_METHODS.reviewUndoPart]: AuthFilesystemWriteScope,
  [WS_METHODS.reviewRedoPart]: AuthFilesystemWriteScope,
  [WS_METHODS.decisionAction]: AuthSettingsWriteScope,
  [WS_METHODS.skillLearningSetMode]: AuthSettingsWriteScope,
  [WS_METHODS.skillLearningAct]: AuthSettingsWriteScope,
  [WS_METHODS.goalStart]: AuthTerminalOperateScope,
  [WS_METHODS.goalAction]: AuthTerminalOperateScope,
  [WS_METHODS.planAction]: AuthTerminalOperateScope,
  [WS_METHODS.planAccess]: AuthTerminalOperateScope,
  [WS_METHODS.homeAdd]: AuthSourceControlWriteScope,
  [WS_METHODS.homeUndo]: AuthSourceControlWriteScope,
  [WS_METHODS.homeFit]: AuthOrchestrationOperateScope,
  [WS_METHODS.homeRemoveCopy]: AuthSourceControlWriteScope,
  [WS_METHODS.raceStart]: AuthOrchestrationOperateScope,
  [WS_METHODS.raceAction]: AuthSourceControlWriteScope,
  [WS_METHODS.runStepsBranch]: AuthOrchestrationOperateScope,
  // The command runs on this computer, as one typed in a terminal does.
  [WS_METHODS.runStepsSearchStart]: AuthTerminalOperateScope,
  [WS_METHODS.runStepsSearchStop]: AuthTerminalOperateScope,
  [WS_METHODS.swarmStart]: AuthOrchestrationOperateScope,
  [WS_METHODS.swarmSend]: AuthOrchestrationOperateScope,
  [WS_METHODS.swarmTellClash]: AuthOrchestrationOperateScope,
  [WS_METHODS.swarmStop]: AuthOrchestrationOperateScope,
  [WS_METHODS.swarmSetRunOn]: AuthOrchestrationOperateScope,
  [WS_METHODS.providerAuthRemoveMethod]: AuthProvidersManageScope,
  // An MCP sign-in stores a credential for the agent, as an account sign-in does.
  [WS_METHODS.providerMcpSignInStart]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignInStart]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignInComplete]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignOut]: AuthProvidersManageScope,
  [WS_METHODS.providerMcpSignInComplete]: AuthProvidersManageScope,
  // Comparing may run the project's start command, as a terminal would.
  [WS_METHODS.pageChangesCompare]: AuthTerminalOperateScope,
  [WS_METHODS.previewClose]: AuthPreviewOperateScope,
  // Stopping a server signals its processes, as closing a terminal does.
  [WS_METHODS.previewStopLocalServer]: AuthTerminalOperateScope,
  [WS_METHODS.serverRunStorageCleanup]: AuthSettingsWriteScope,
  // Restarts the server, as an update does.
  [WS_METHODS.serverReclaimDatabaseSpace]: AuthEnvironmentMaintainScope,
  [WS_METHODS.serverRemoveOldSafetyCopies]: AuthEnvironmentMaintainScope,
  [WS_METHODS.serverResolveRebootWork]: AuthEnvironmentMaintainScope,
  [WS_METHODS.serverCheckOtlpEndpoint]: AuthSettingsWriteScope,
  [WS_METHODS.serverSetTelemetryTier]: AuthSettingsWriteScope,
  [WS_METHODS.serverCheckSecretSource]: AuthSettingsWriteScope,
  // The agent's commands can read the stored key, as they can read what a sent message names.
  [WS_METHODS.secretsStorePasted]: AuthOrchestrationOperateScope,
  // Listing models spends the stored API key, so only those who can choose a model may.
  [WS_METHODS.serverListTextGeneratorModels]: AuthSettingsWriteScope,
  [WS_METHODS.serverCheckModelVendor]: AuthProvidersManageScope,
  [WS_METHODS.serverSaveModelVendor]: AuthProvidersManageScope,
  [WS_METHODS.serverCheckDsh]: AuthProvidersManageScope,
  [WS_METHODS.serverSaveDsh]: AuthProvidersManageScope,
  [WS_METHODS.serverRefreshProviders]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsCheckLog]: AuthOrchestrationOperateScope,
  [WS_METHODS.pullRequestsRunAction]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsUpdate]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsComment]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsUpdateComment]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSubmitReview]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsReplyToThread]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetThreadResolution]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetReaction]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetFilesViewed]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsRequestReviewers]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetLabels]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesCreate]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesComment]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesUpdate]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesSetState]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesReact]: AuthSourceControlWriteScope,
  // A tracker credential and a project's binding are settings, saved under the same grant.
  [WS_METHODS.issueTrackersConnect]: AuthSettingsWriteScope,
  [WS_METHODS.issueTrackersBindProject]: AuthSettingsWriteScope,
  // Writing a guide runs a model on this environment's providers, which reading one does not.
  [WS_METHODS.pullRequestsGenerateReviewGuide]: AuthOrchestrationOperateScope,
  [WS_METHODS.foxdbIndexProject]: AuthTerminalOperateScope,
  // Adds a command T3 runs for every agent.
  [WS_METHODS.foxdbUpdate]: AuthProvidersManageScope,
  [WS_METHODS.projectsCreateFromThread]: AuthOrchestrationOperateScope,
  [WS_METHODS.sampleCreate]: AuthOrchestrationOperateScope,
  [WS_METHODS.sampleRemove]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadsMoveWorkspace]: AuthOrchestrationOperateScope,
  [WS_METHODS.sourceControlCloneRepository]: AuthSourceControlWriteScope,
  [WS_METHODS.sourceControlPublishRepository]: AuthSourceControlWriteScope,
  [WS_METHODS.sourceControlStar]: AuthSourceControlWriteScope,
  // Signing in replaces the server's GitHub credential, as saving a token in Settings does.
  [WS_METHODS.sourceControlSignInStart]: AuthSettingsWriteScope,
  [WS_METHODS.sourceControlSignInWait]: AuthSettingsWriteScope,
  [WS_METHODS.sourceControlSignInCancel]: AuthSettingsWriteScope,
  [WS_METHODS.projectCloneStart]: AuthSourceControlWriteScope,
  [WS_METHODS.projectCloneCancel]: AuthSourceControlWriteScope,
  [WS_METHODS.projectCloneRetry]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsPull]: AuthSourceControlWriteScope,
  [WS_METHODS.gitAddToProject]: AuthSourceControlWriteScope,
  [WS_METHODS.gitUndoAddToProject]: AuthSourceControlWriteScope,
  [WS_METHODS.gitCleanUp]: AuthSourceControlWriteScope,
  [WS_METHODS.gitUndoCleanUp]: AuthSourceControlWriteScope,
  [WS_METHODS.gitDiscard]: AuthSourceControlWriteScope,
  [WS_METHODS.gitUndoDiscard]: AuthSourceControlWriteScope,
  [WS_METHODS.gitCommitIndex]: AuthSourceControlWriteScope,
  [WS_METHODS.gitEditIndex]: AuthSourceControlWriteScope,
  [WS_METHODS.gitRunStackedAction]: AuthSourceControlWriteScope,
  [WS_METHODS.gitPreparePullRequestThread]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsCreateWorktree]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsRemoveWorktree]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsCheckWorktreeRemoval]: AuthSourceControlWriteScope,
  [WS_METHODS.workspaceAddTaskFolderRepository]: AuthSourceControlWriteScope,
  // The server runs an approved layout command: approving one is running code there, as a terminal does.
  [WS_METHODS.workspaceApproveLayoutCommands]: AuthTerminalOperateScope,
  [WS_METHODS.vcsCreateRef]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsSwitchRef]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsInit]: AuthSourceControlWriteScope,

  // Starts an agent session on this environment that can read its logs and database.
  [WS_METHODS.serverPrepareTriage]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksUpsert]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksSetEnabled]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.homeWidgetsDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.homeWidgetsApplyEdits]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksRunNow]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksRotateWebhookToken]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.stopWorkflow]: AuthOrchestrationOperateScope,
  // An answer, a resume and a cancel each decide what a run's agents do next.
  [WS_METHODS.workflowsAnswer]: AuthOrchestrationOperateScope,
  [WS_METHODS.workflowsResume]: AuthOrchestrationOperateScope,
  [WS_METHODS.workflowsCancel]: AuthOrchestrationOperateScope,
  // The server runs this file: saving it is running code there, as a terminal does.
  [WS_METHODS.workflowsSaveDefinition]: AuthTerminalOperateScope,
  [WS_METHODS.workflowsDeleteDefinition]: AuthTerminalOperateScope,
  // Starts the thread's agent in a terminal, and ends it.
  [WS_METHODS.terminalContinueThread]: AuthTerminalOperateScope,
  [WS_METHODS.terminalReturnThread]: AuthTerminalOperateScope,
  [WS_METHODS.terminalAdoptNative]: AuthOrchestrationOperateScope,
  // Force stop kills agent processes, as Stop on a terminal does.
  [ORCHESTRATION_V2_WS_METHODS.forceStopThread]: AuthOrchestrationOperateScope,
  // A guest link hands thread access to someone outside, like a pairing link.
  [WS_METHODS.guestShareCreate]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksLink]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksUnlink]: AuthAccessWriteScope,
  // A link lets every agent here reach the other environment: Settings' bar.
  [WS_METHODS.peerLinksAnswerRequest]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksPairClient]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksPairLink]: AuthAccessWriteScope,
  // Pairing lets another computer in, and its code does so by itself.
  [WS_METHODS.pairingSubscribe]: AuthAccessWriteScope,
  [WS_METHODS.pairingNearby]: AuthAccessWriteScope,
  [WS_METHODS.pairingShowCode]: AuthAccessWriteScope,
  [WS_METHODS.pairingJoin]: AuthAccessWriteScope,
  [WS_METHODS.pairingConfirm]: AuthAccessWriteScope,
  [WS_METHODS.pairingCancel]: AuthAccessWriteScope,
  [WS_METHODS.pairingSetAccess]: AuthAccessWriteScope,
  [WS_METHODS.pairingSetSendsWork]: AuthAccessWriteScope,
  [WS_METHODS.pairingSetAnswersWork]: AuthAccessWriteScope,
  [WS_METHODS.pairingRemove]: AuthAccessWriteScope,
  [WS_METHODS.pairingSetRelay]: AuthAccessWriteScope,
  [WS_METHODS.pairingOfferBrowserLink]: AuthAccessWriteScope,
  [WS_METHODS.pairingBrowserLinkProgress]: AuthAccessWriteScope,
  [WS_METHODS.memoryChange]: AuthAccessWriteScope,
  [WS_METHODS.pairingMemorySubscribe]: AuthAccessWriteScope,
  [WS_METHODS.pairingMemorySet]: AuthAccessWriteScope,
  [WS_METHODS.pairingMemoryConnect]: AuthAccessWriteScope,
  [WS_METHODS.pairingMemorySyncNow]: AuthAccessWriteScope,
  // Moving a thread ends its work here and starts it on the linked environment.
  [WS_METHODS.threadHandoffStart]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadHandoffCancel]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadHandoffAdopt]: AuthOrchestrationOperateScope,
  // Send stores and sends a report from a thread's turn: the bar of running that thread.
  [WS_METHODS.agentFeedbackAnswerRequest]: AuthOrchestrationOperateScope,
} as const;
export type ClientGuardedRpcTag = keyof typeof CLIENT_GUARDED_RPC_SCOPES;

const decodeAttachmentUpload = Schema.decodeUnknownSync(AttachmentCreateUploadUrlInput);
const decodePrepareThread = Schema.decodeUnknownSync(GitPreparePullRequestThreadInput);
const decodeStackedAction = Schema.decodeUnknownSync(GitRunStackedActionInput);
const decodeLinkPairing = Schema.decodeUnknownSync(PeerLinkLinkPairingInput);

export function clientRpcRequiredScopes(
  method: string,
  input: unknown,
): readonly AuthEnvironmentScope[] {
  if (method === WS_METHODS.attachmentsCreateUploadUrl && input !== undefined) {
    const payload = decodeAttachmentUpload(input);
    return [
      payload.type === "file" && payload.terminalThreadId !== undefined
        ? AuthTerminalOperateScope
        : AuthOrchestrationOperateScope,
    ];
  }
  if (method === WS_METHODS.gitPreparePullRequestThread && input !== undefined) {
    const payload = decodePrepareThread(input);
    if (payload.mode === "worktree" && payload.threadId !== undefined)
      return [AuthSourceControlWriteScope, AuthOrchestrationOperateScope];
  }
  if (method === WS_METHODS.gitRunStackedAction && input !== undefined) {
    const payload = decodeStackedAction(input);
    if (
      payload.threadId !== undefined &&
      (payload.action === "create_pr" || payload.action === "commit_push_pr")
    )
      return [AuthSourceControlWriteScope, AuthOrchestrationReadScope];
  }
  // Handing out access takes holding it: the caller gets back a credential it can spend itself.
  if (method === WS_METHODS.peerLinksPairLink && input !== undefined) {
    const held = mcpClientScopes(decodeLinkPairing(input).access);
    return [AuthAccessWriteScope, ...held];
  }
  if (method === WS_METHODS.guestShareCreate) {
    return [AuthAccessWriteScope, AuthOrchestrationReadScope];
  }
  // Checking a secret source resolves a caller-named reference and applies it to providers.
  if (method === WS_METHODS.serverCheckSecretSource) {
    return [AuthSettingsWriteScope, AuthProvidersManageScope];
  }
  return Object.hasOwn(CLIENT_GUARDED_RPC_SCOPES, method)
    ? [CLIENT_GUARDED_RPC_SCOPES[method as ClientGuardedRpcTag]]
    : [];
}
