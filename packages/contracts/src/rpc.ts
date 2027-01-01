import { RunningWorkEntry } from "./desktopBootstrap.ts";
import { ModelSelection } from "./modelSelection.ts";
import {
  PageChangesCompareInput,
  PageChangesError,
  PageChangesRun,
  PageChangesSnapshot,
} from "./pageChanges.ts";
import {
  FoxChooseInput,
  FoxChooseResult,
  FoxFindInput,
  FoxFindResult,
  FoxAgent,
  FoxError,
  FoxMapInput,
  FoxMapResult,
  FoxRadarInput,
  FoxRadarResult,
  FoxReadInput,
  FoxReadResult,
  FoxReadyInput,
  FoxReadyResult,
  FoxWhyInput,
  FoxWhyResult,
} from "./fox.ts";
import { ChatUsageError, ChatUsageInput, ChatUsageResult } from "./chatUsage.ts";
import { MemoryChangeInput, MemoryChangeResult, MemoryError, MemoryListResult } from "./memory.ts";
import {
  SampleProject,
  SampleProjectCreateInput,
  SampleProjectError,
  SampleProjectRemoveResult,
  SampleProjectStatus,
} from "./sampleProject.ts";
import {
  OrchestrationV2SearchThreadError,
  OrchestrationV2SearchThreadInput,
  OrchestrationV2SearchThreadResult,
  OrchestrationV2SearchThreadsInput,
  OrchestrationV2SearchThreadsResult,
} from "./orchestrationV2.ts";
import { OrchestrationDispatchCommandError } from "./orchestrationDispatch.ts";
import {
  AgentMcpServers,
  AgentToolsList,
  AgentToolsListError,
  AgentToolsListInput,
} from "./agentTools.ts";
import {
  McpAppCallToolInput,
  McpAppCallToolResult,
  McpAppReadResourceInput,
  McpAppReadResourceResult,
  McpAppRequestError,
  McpAppToolInfo,
  McpAppToolInfoInput,
  McpAppUpdateModelContextInput,
} from "./mcpApps.ts";
import {
  PeerLink,
  PeerLinkClientPairingInput,
  PeerLinkLinkPairingInput,
  PeerLinkClientPairingResult,
  PeerLinkCreateInput,
  PeerLinkError,
  PeerLinkName,
  PeerLinkRemoveInput,
  PeerLinkRemoveResult,
  PeerLinkRequestAnswerInput,
  PeerLinkRequestError,
  ThreadHandoffError,
  PeerLinkSummary,
  PeerLinkThreadHistoryInput,
  PeerLinkSubscribeThreadInput,
  PeerLinkThreadItemInput,
  PeerLinkAnswerError,
  PeerLinkAnsweringResult,
  PeerLinkThreadAnswerInput,
  PeerLinkThreadInput,
  PeerLinkThreadReadError,
} from "./peerLink.ts";
import {
  BrowserLinkInput,
  BrowserLinkOffer,
  BrowserLinkProgress,
  NearbyComputer,
  PairedComputerAccessInput,
  PairedComputerAnswersInput,
  PairedComputerInput,
  PairedComputerRemoveResult,
  PairedComputerWorkInput,
  MemorySyncConnectInput,
  MemorySyncError,
  MemorySyncSetInput,
  MemorySyncSnapshot,
  PairingConfirmInput,
  PairingError,
  PairingJoinInput,
  PairingRelayInput,
  PairingSnapshot,
} from "./pairing.ts";
import {
  ChatGptReconnectProfileInput,
  ChatGptReconnectProfile,
  ChatGptImportProfileInput,
  ChatGptHandoffInput,
  ChatGptHandoffState,
} from "./providerSetup.ts";
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "./baseSchemas.ts";
import { SecretSourceCheckResult } from "./settingsSecretValue.ts";
import { SecretReference } from "./secretReference.ts";
import {
  ProviderAuthCancelInput,
  ProviderAuthCompleteInput,
  ProviderAuthState,
  ProviderAuthStartInput,
  ProviderAuthRemoveMethodInput,
  ProviderAuthRespondInput,
  ProviderInstallCancelInput,
  ProviderInstallState,
  ProviderSetupError,
  ProviderSetupInput,
} from "./providerSetup.ts";

import {
  AcpRegistryAcceptUrlAuthInput,
  AcpRegistryAcceptUrlAuthResult,
  AcpRegistryDeleteSessionInput,
  AcpRegistryDeleteSessionResult,
  AcpRegistryDisableProviderInput,
  AcpRegistryDisableProviderResult,
  AcpRegistryImportSessionInput,
  AcpRegistryImportSessionResult,
  AcpRegistryListSessionsInput,
  AcpRegistryListSessionsResult,
  AcpRegistryListProvidersInput,
  AcpRegistryListProvidersResult,
  AcpRegistryLogoutInput,
  AcpRegistryLogoutResult,
  AcpRegistryManagedBinaryUninstallInput,
  AcpRegistryManagedBinaryUninstallResult,
  AcpRegistryOperationError,
  AcpRegistryPrepareInput,
  AcpRegistryPrepareResult,
  AcpRegistrySearchInput,
  AcpRegistrySearchResult,
  AcpRegistrySetProviderInput,
  AcpRegistrySetProviderResult,
} from "./acpRegistry.ts";
import { ExternalLauncherError, LaunchEditorInput } from "./editor.ts";
import {
  AuthAccessStreamError,
  AuthAccessStreamEvent,
  EnvironmentAuthorizationError,
} from "./auth.ts";
import { ClientActivityReportInput, RebootWorkItem, RebootWorkResolved } from "./background.ts";
import {
  DisconnectedFolder,
  FilesystemGetMetadataInput,
  FilesystemGetMetadataResult,
  FilesystemBrowseInput,
  FilesystemBrowseResult,
  FilesystemBrowseError,
} from "./filesystem.ts";
import {
  WorkspaceFoldersError,
  TaskFolder,
  TaskFolderError,
  WorkspaceAddTaskFolderRepositoryInput,
  WorkspaceApproveLayoutCommandsInput,
  WorkspaceLayoutCommandsInput,
  WorkspaceLayoutCommandsResult,
  WorkspaceListFoldersInput,
  WorkspaceListFoldersResult,
  WorkspaceScanFoldersInput,
  WorkspaceScanFoldersResult,
  WorkspaceTaskFolderInput,
  WorkspaceTaskFolderResult,
} from "./workspaceFolders.ts";
import {
  AgentSessionImportInput,
  AgentSessionImportProgress,
  AgentSessionImportProjectChangedError,
  AgentSessionImportProjectNotFoundError,
  AgentSessionImportResult,
  AgentSessionPeriodImportInput,
  AgentSessionScanInput,
  AgentSessionScanResult,
  AgentSessionScanError,
  WebChatFindInput,
  WebChatFindResult,
  WebChatImportInput,
  WebChatImportResult,
  ImportDiskFullError,
} from "./agentSessions.ts";
import {
  AssetAccessError,
  AssetCreateUrlInput,
  AssetCreateUrlResult,
  AttachmentCreateUploadUrlInput,
  AttachmentCreateUploadUrlResult,
  AttachmentDeleteInput,
  AttachmentUploadSigningKeyError,
} from "./assets.ts";
import {
  PersistChatAttachmentsError,
  PersistChatAttachmentsInput,
  PersistChatAttachmentsResult,
} from "./chatAttachment.ts";
import {
  OrchestrationGetFullThreadDiffError,
  OrchestrationGetTurnDiffError,
} from "./checkpointDiff.ts";
import {
  WorktreeSetupCancelInput,
  WorktreeSetupCancelResult,
  WorktreeSetupCopyFilesError,
  WorktreeSetupCopyFilesInput,
  WorktreeSetupCopyFilesResult,
  WorktreeSetupStreamEvent,
  WorktreeSetupSubscribeInput,
} from "./worktreeSetup.ts";
import {
  GitActionProgressEvent,
  VcsSwitchRefInput,
  VcsSwitchRefResult,
  GitCommandError,
  GitAddToProjectInput,
  GitAddToProjectResult,
  GitUndoAddToProjectInput,
  GitCleanUpInput,
  GitCleanUpResult,
  GitUndoCleanUpInput,
  GitDiscardInput,
  GitDiscardResult,
  GitUndoDiscardInput,
  GitIndexCommitInput,
  GitIndexEditInput,
  GitIndexInput,
  GitIndexState,
  VcsCreateRefInput,
  VcsCreateRefResult,
  VcsCreateWorktreeInput,
  VcsCreateWorktreeResult,
  VcsInitInput,
  VcsListRefsInput,
  VcsListRefsResult,
  GitManagerServiceError,
  GitPreparePullRequestThreadInput,
  GitPreparePullRequestThreadResult,
  VcsPullInput,
  GitPullRequestRefInput,
  VcsPullResult,
  VcsRemoveWorktreeInput,
  VcsCheckWorktreeRemovalInput,
  VcsWorktreeLoss,
  GitResolvePullRequestResult,
  GitRunStackedActionInput,
  VcsStatusInput,
  VcsBranchStatus,
  VcsStatusSubscriptionInput,
  VcsRefreshStatusResponse,
  VcsStatusStreamEvent,
} from "./git.ts";
import {
  ReviewBranchCommitsInput,
  ReviewBranchCommitsResult,
  ReviewDiffFileContentsInput,
  ReviewDiffFileContentsResult,
  ReviewDiffPreviewError,
  ReviewDiffPreviewInput,
  ReviewDiffPreviewResult,
} from "./review.ts";
import {
  ReviewMarkPartsInput,
  ReviewOrderError,
  ReviewOrderInput,
  ReviewOrderResult,
  ReviewPartError,
  ReviewRedoPartInput,
  ReviewUndoPartInput,
  ReviewUndoPartResult,
} from "./reviewOrder.ts";
import { KeybindingsConfigError } from "./keybindings.ts";
import { OrchestrationSearchThreadsError } from "./threadSearch.ts";
import {
  ProviderMcpSignInCompleteInput,
  ProviderMcpSignInCompleteResult,
  ProviderMcpSignInError,
  ProviderMcpSignInStartInput,
  ProviderMcpSignInStartResult,
  McpGatewayServerInput,
  McpGatewaySignOutInput,
  McpGatewayServers,
  McpGatewayServersInput,
  McpServerIcons,
  McpGatewaySignInCompleteInput,
  McpGatewaySignInStartResult,
  ProviderUploadFeedbackError,
  ProviderUploadFeedbackInput,
  ProviderUploadFeedbackResult,
} from "./provider.ts";
import { ProviderInstanceId, ProviderInstanceMutation } from "./providerInstance.ts";
import {
  IssueCandidates,
  IssueCandidatesInput,
  IssueCommentInput,
  IssueCommentsPage,
  IssueCommentsPageInput,
  IssueCreateInput,
  IssueCreateResult,
  IssueDetail,
  IssueLinkedThreadsResult,
  IssueDetailInput,
  IssueListInput,
  IssueListResult,
  IssueOperationError,
  IssueReactionInput,
  IssueScopeRef,
  IssueSetStateInput,
  IssueSummariesInput,
  IssueSummary,
  IssueTemplateList,
  IssueTrackerBindProjectInput,
  IssueTrackerConnectInput,
  IssueTrackerConnection,
  IssueTrackerConnectionError,
  IssueTrackerConnectionList,
  IssueUnavailableError,
  IssueUpdateInput,
  ThreadIssueKey,
} from "./issue.ts";
import {
  GuestShareCreateError,
  GuestShareCreateInput,
  GuestShareCreateResult,
  GuestShareListResult,
} from "./guestShare.ts";
import { PullRequestReviewGuideResult } from "./pullRequestReviewGuide.ts";
import {
  PullRequestActionInput,
  PullRequestActivity,
  PullRequestArtifacts,
  PullRequestArtifactsInput,
  PullRequestChangeBreakdown,
  PullRequestCommentInput,
  PullRequestCommentUpdateInput,
  PullRequestDetail,
  PullRequestPreview,
  PullRequestChecks,
  PullRequestDiffFileContentsInput,
  PullRequestDiffFileContentsResult,
  PullRequestFilesViewedResult,
  PullRequestCheckLogInput,
  PullRequestCheckLogResult,
  PullRequestInvalidateInput,
  PullRequestRefreshSignal,
  PullRequestReportStateInput,
  PullRequestSubscribeRefreshesInput,
  PullRequestListInput,
  PullRequestListResult,
  PullRequestListStatsInput,
  PullRequestListStatsResult,
  PullRequestFilterOptions,
  PullRequestFilterOptionsInput,
  PullRequestOperationError,
  PullRequestReactionInput,
  PullRequestRef,
  PullRequestRoutingResult,
  PullRequestRoutingIdentityInput,
  PullRequestRoutingIdentityResult,
  PullRequestStack,
  PullRequestLinkedThreadsResult,
  PullRequestSummary,
  PullRequestReviewerCandidateList,
  PullRequestReviewerCandidatesInput,
  PullRequestReviewerRequestInput,
  PullRequestLabelCandidateList,
  PullRequestLabelChangeInput,
  PullRequestSetFilesViewedInput,
  PullRequestSubmitReviewInput,
  PullRequestThreadCommentsInput,
  PullRequestThreadCommentsResult,
  PullRequestThreadReplyInput,
  PullRequestThreadResolutionInput,
  PullRequestUnavailableError,
  PullRequestUpdateInput,
} from "./pullRequest.ts";
import {
  RelayClientInstallFailedError,
  RelayClientInstallProgressEventSchema,
  RelayClientStatusSchema,
} from "./relayClient.ts";
import {
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationGetWorkflowScriptError,
  OrchestrationV2GetNativeChildWorkError,
  OrchestrationV2StopWorkflowError,
  OrchestrationV2ForceStopThreadError,
  OrchestrationV2DispatchCommandError,
  OrchestrationV2GetShellSnapshotError,
  OrchestrationV2CommandOutputError,
  OrchestrationV2GetThreadProjectionError,
  OrchestrationV2RpcSchemas,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadHandoff,
  OrchestrationV2ThreadLaunchError,
} from "./orchestrationV2.ts";
import {
  CheckCallersError,
  CheckCallersInput,
  CheckCallersResult,
  CodeGraphError,
  CodeGraphInput,
  CodeGraphResult,
  ProjectCreateNewError,
  ProjectCreateNewInput,
  ProjectCreateNewResult,
  ProjectCreateFromThreadInput,
  ProjectCreateFromThreadResult,
  ProjectEnsureScratchResult,
  ProjectListEntriesError,
  ProjectListEntriesInput,
  ProjectListEntriesResult,
  ProjectListIgnoredFilesInput,
  ProjectListIgnoredFilesResult,
  ProjectReadFileError,
  ProjectReadFileInput,
  ProjectReadFileResult,
  ProjectSearchContentsError,
  ProjectSearchContentsInput,
  ProjectSearchContentsResult,
  ProjectSearchEntriesError,
  ProjectSearchEntriesInput,
  ProjectSearchEntriesResult,
  ProjectWriteFileError,
  ProjectWriteFileInput,
  ProjectWriteFileResult,
} from "./project.ts";
import {
  TerminalAttachInput,
  TerminalObserveInput,
  TerminalInspectTabInput,
  TerminalTabInfo,
  TerminalAttachStreamEvent,
  TerminalClearInput,
  TerminalInterruptedCommandInput,
  TerminalRenameInput,
  TerminalCloseInput,
  TerminalContinueThreadInput,
  TerminalReturnThreadInput,
  TerminalAdoptNativeInput,
  ThreadTerminalUnavailableError,
  TerminalError,
  TerminalMetadataStreamEvent,
  TerminalOpenInput,
  TerminalResizeInput,
  TerminalSessionSnapshot,
  TerminalWriteInput,
} from "./terminal.ts";
import {
  DiscoveredLocalServerList,
  ConfiguredLocalServerUrls,
  HtmlPreviewTheme,
  PreviewCloseInput,
  PreviewError,
  PreviewEvent,
  PreviewListInput,
  PreviewListResult,
  PreviewClearProfileError,
  PreviewClearProfileInput,
  PreviewReportProfilesInput,
  PreviewStopLocalServerError,
  PreviewStopLocalServerInput,
  PreviewOpenInput,
  PreviewReportStatusInput,
  PreviewResizeInput,
  PreviewAdjustInput,
  PreviewSessionSnapshot,
} from "./preview.ts";
import {
  PhoneAlertAddress,
  PhoneAlertError,
  PhoneAlertOptions,
  PhoneAlertPhoneInput,
  PhoneAlertSendResult,
  PhoneAlertStatus,
  PhoneAlertTurnOnInput,
  PhoneAlertTurnOnResult,
  TailscaleSignIn,
} from "./phoneAlerts.ts";
import {
  SavedSkill,
  SavedSkillDraft,
  SavedSkillDraftInput,
  SavedSkillError,
  SavedSkillRemoveInput,
  SavedSkillSaveInput,
  SavedSkillSaveResult,
  SkillImprovementAction,
  SkillImprovementMode,
  SkillImprovementView,
} from "./savedSkills.ts";
import {
  SavedPrompt,
  SavedPromptError,
  SavedPromptRemoveInput,
  SavedPromptSaveInput,
  SavedPromptSaveResult,
  SavedPromptsListInput,
} from "./savedPrompts.ts";
import {
  TaskRun,
  TaughtTaskError,
  TaughtTasksAnswerInput,
  TaughtTasksRecordInput,
  TaughtTasksRunInput,
  TaughtTasksSaveInput,
  TaughtTasksState,
} from "./taughtTasks.ts";
import { DecisionAction, DecisionSettingsError, DecisionStatus } from "./decisionEngine.ts";
import {
  ComputerControlError,
  ComputerControlStatus,
  ComputerControlTestResult,
  ComputerPermissionInput,
  SuperAgentError,
  SuperAgentStatus,
} from "./computerControl.ts";
import {
  DeviceActionInput,
  DeviceCloseInput,
  DeviceConfigureInput,
  DeviceDetail,
  DeviceDetailInput,
  DeviceError,
  DeviceListInput,
  SshDeviceHostConfig,
  DeviceEasAccount,
  DeviceEasAccountError,
  DeviceEasAccountInput,
  DeviceSimlockIdentity,
  DeviceSimlockIdentityError,
  DeviceSimlockIdentityInput,
  DeviceHostSummary,
  DeviceOpenInput,
  DeviceServiceState,
  DeviceSession,
  DeviceShutdownInput,
} from "./device.ts";
import {
  ServerConfigStreamEvent,
  DesktopUpdateCommitInput,
  OtlpEndpointCheckInput,
  ServerPrepareTriageError,
  ServerPrepareTriageInput,
  ServerPrepareTriageResult,
  OtlpEndpointCheckResult,
  ServerConfig,
  ServerProviderUpdateError,
  ServerProviderUpdateInput,
  ServerLifecycleStreamEvent,
  ServerRemoveKeybindingInput,
  ServerRemoveKeybindingResult,
  ServerProviderUpdatedPayload,
  ProviderRuntimeModeLimitsInput,
  ProviderRuntimeModeLimitsResult,
  ServerSelfUpdateError,
  ServerNpmRelease,
  ServerNpmReleaseError,
  ServerNpmReleaseInput,
  ServerSelfUpdateInput,
  ServerSelfUpdateProgressEvent,
  ServerSelfUpdateResult,
  ServerTraceDiagnosticsResult,
  ServerProcessDiagnosticsResult,
  ServerProcessResourceHistoryInput,
  ServerProcessResourceHistoryResult,
  ServerSignalProcessInput,
  ServerSignalProcessResult,
  ServerSetTelemetryTierInput,
  ServerReportClientErrorInput,
  ServerTelemetryStatus,
  TelemetryLockedError,
  ServerUpsertKeybindingInput,
  ServerUpsertKeybindingResult,
} from "./server.ts";
import {
  HostResourcesSnapshot,
  ResourceTelemetryHistory,
  ResourceTelemetryHistoryInput,
  ResourceTelemetryRetryResult,
  ResourceTelemetrySnapshot,
} from "./resourceTelemetry.ts";
import {
  UsageLimitSourceError,
  ProviderConsumeResetCreditInput,
  ProviderConsumeResetCreditResult,
} from "./providerUsageLimits.ts";
import { UsagePricing, UsageReadError, UsageSummary, UsageSummaryInput } from "./usage.ts";
import { WrappedHistory, WrappedReadError } from "./wrapped.ts";
import {
  MAX_SWARM_WORKERS,
  SwarmRunOn,
  StorageCleanupReport,
  DatabaseReclaimError,
  SafetyCopiesError,
  DatabaseStorageStatus,
  ServerSettings,
  ServerSettingsError,
  ServerSettingsUpdateResult,
  ClientServerSettingsPatch,
  ListTextGeneratorModelsInput,
  ListTextGeneratorModelsResult,
  TextGeneratorError,
} from "./settings.ts";
import { CheckDshInput, CheckDshResult, SaveDshInput, SaveDshResult } from "./dsh.ts";
import {
  CheckModelVendorInput,
  CheckModelVendorResult,
  ModelVendorError,
  SaveModelVendorInput,
  SaveModelVendorResult,
} from "./modelVendor.ts";
import {
  WorkflowAnswerInput,
  WorkflowRequestError,
  WorkflowDefinitionChangeResult,
  WorkflowDefinitionDeleteInput,
  WorkflowDefinitionFiles,
  WorkflowDefinitionGetInput,
  WorkflowDefinitionSaveInput,
  WorkflowRunCancelInput,
  WorkflowRunDetail,
  WorkflowRunGetInput,
  WorkflowRunResumeInput,
  WorkflowRunsAbout,
  WorkflowRunsAboutInput,
  WorkflowCounts,
  WorkflowRunsUpdate,
  WorkflowRunsSubscribeInput,
} from "./workflow.ts";
import {
  ScheduledTaskDeleteInput,
  ScheduledTaskDeleteResult,
  ScheduledTaskError,
  ScheduledTaskListInput,
  ScheduledTaskListResult,
  ScheduledTaskRunNowInput,
  ScheduledTaskRotateWebhookTokenInput,
  ScheduledTaskCheckResult,
  ScheduledTaskHistoryInput,
  ScheduledTaskHistoryResult,
  ScheduledTaskTryCheckInput,
  ScheduledTaskListWebhookDeliveriesInput,
  ScheduledTaskListWebhookDeliveriesResult,
  ScheduledTaskGetWebhookDeliveryInput,
  ScheduledTaskGetWebhookDeliveryResult,
  ScheduledTaskRunNowResult,
  ScheduledTaskSetEnabledInput,
  ScheduledTaskUpsertInput,
  ScheduledTaskMutationResult,
} from "./scheduledTask.ts";
import {
  HomeWidgetApplyEditsInput,
  HomeWidgetApplyEditsResult,
  HomeWidgetDeleteInput,
  HomeWidgetDeleteResult,
  HomeWidgetError,
  HomeWidgetListInput,
  HomeWidgetListResult,
} from "./homeWidget.ts";
import {
  SecretRequestAnswerInput,
  SecretRequestError,
  SecretStorePastedInput,
  SecretStorePastedResult,
} from "./secretRequest.ts";
import { AgentFeedbackAnswerInput, AgentFeedbackRequestError } from "./agentFeedback.ts";
import {
  ProjectCloneActionInput,
  ProjectCloneActionResult,
  ProjectCloneListEvent,
  ProjectCloneStartInput,
  ProjectCloneStartResult,
  ProjectCloneSubscribeInput,
} from "./projectClone.ts";
import {
  SourceControlCloneRepositoryInput,
  SourceControlCloneRepositoryResult,
  SourceControlDiscoveryResult,
  SourceControlPublishHostInput,
  SourceControlPublishHostResult,
  SourceControlPublishRepositoryInput,
  SourceControlPublishRepositoryResult,
  SourceControlRepositoryError,
  SourceControlRepositoryInfo,
  SourceControlRepositoryLookupInput,
  SourceControlAppAccess,
  SourceControlAppAccessInput,
  SourceControlStarredInput,
  SourceControlSignInError,
  SourceControlSignInInput,
  SourceControlSignInPrompt,
  SourceControlSignInResult,
} from "./sourceControl.ts";
import { VcsError } from "./vcs.ts";
import { Project, ProjectMutation, ProjectMutationError } from "./project.ts";

import { OrchestratorMcpFailure } from "./orchestratorMcp.ts";
import {
  RunStepBranchInput,
  RunStepBranchResult,
  RunStepDiff,
  RunStepDiffInput,
  RunStepFile,
  RunStepFileInput,
  RunStepList,
  RunStepSearch,
  RunStepSearchInput,
  RunStepsError,
  RunStepsTarget,
} from "./runSteps.ts";
import {
  RaceAction,
  RaceActionResult,
  RaceStart,
  Swarm,
  SwarmListResult,
  SwarmSendResult,
  SwarmTask,
} from "./swarm.ts";
import { Plan, PlanAccess, PlanAction, PlanError, PlanList, PlanSubscribe } from "./commander.ts";
import { Goal, GoalAction, GoalError, GoalList, GoalProposal, GoalStart } from "./goal.ts";
import {
  HomeAddInput,
  HomeChatChanges,
  HomeChatChangesInput,
  HomeFailure,
  HomeFolder,
  HomeFolderInput,
  HomeStatus,
  HomeRemoveCopyInput,
  HomeThreadInput,
  HomeUndoInput,
} from "./home.ts";

export const WS_METHODS = {
  foxFind: "fox.find",
  foxChoose: "fox.choose",
  foxRead: "fox.read",
  foxReady: "fox.ready",
  memoryList: "memory.list",
  memoryChange: "memory.change",
  sampleStatus: "sample.status",
  sampleCreate: "sample.create",
  sampleRemove: "sample.remove",
  foxRadar: "fox.radar",
  foxMap: "fox.map",
  foxWhy: "fox.why",
  foxAgents: "fox.agents",
  projectsListEntries: "projects.listEntries",
  projectsCodeGraph: "projects.codeGraph",
  projectsCheckCallers: "projects.checkCallers",
  projectsListIgnoredFiles: "projects.listIgnoredFiles",
  projectsReadFile: "projects.readFile",
  projectsSearchContents: "projects.searchContents",
  projectsSearchEntries: "projects.searchEntries",
  projectsWriteFile: "projects.writeFile",
  projectsMutate: "projects.mutate",
  goalPropose: "goal.propose",
  goalStart: "goal.start",
  goalAction: "goal.action",
  goalSubscribe: "goal.subscribe",
  planAction: "plan.action",
  planSubscribe: "plan.subscribe",
  planAccess: "plan.access",
  runStepsSubscribe: "runSteps.subscribe",
  runStepsDiff: "runSteps.diff",
  runStepsFile: "runSteps.file",
  runStepsBranch: "runSteps.branch",
  runStepsSearchStart: "runSteps.searchStart",
  runStepsSearchStop: "runSteps.searchStop",
  runStepsSearchSubscribe: "runSteps.searchSubscribe",
  homeStatus: "home.status",
  homeAdd: "home.add",
  homeUndo: "home.undo",
  homeFit: "home.fit",
  homeRemoveCopy: "home.removeCopy",
  homeFolder: "home.folder",
  homeChatChanges: "home.chatChanges",
  swarmSubscribe: "swarm.subscribe",
  swarmStart: "swarm.start",
  raceStart: "race.start",
  raceAction: "race.action",
  swarmSend: "swarm.send",
  swarmTellClash: "swarm.tellClash",
  swarmStop: "swarm.stop",
  swarmSetRunOn: "swarm.setRunOn",
  projectsEnsureScratch: "projects.ensureScratch",
  foxdbStatus: "foxdb.status",
  foxdbUpdate: "foxdb.update",
  foxdbIndexProject: "foxdb.indexProject",
  foxdbDiagnostics: "foxdb.diagnostics",
  projectsCreateNew: "projects.createNew",
  projectsCreateFromThread: "projects.createFromThread",
  threadsMoveWorkspace: "threads.moveWorkspace",

  shellOpenInEditor: "shell.openInEditor",

  filesystemBrowse: "filesystem.browse",
  workspaceListFolders: "workspace.listFolders",
  workspaceScanFolders: "workspace.scanFolders",
  workspaceTaskFolder: "workspace.taskFolder",
  workspaceAddTaskFolderRepository: "workspace.addTaskFolderRepository",
  workspaceLayoutCommands: "workspace.layoutCommands",
  workspaceApproveLayoutCommands: "workspace.approveLayoutCommands",
  filesystemGetMetadata: "filesystem.getMetadata",
  agentSessionsScan: "agentSessions.scan",
  agentSessionsImport: "agentSessions.import",
  agentSessionsImportPeriod: "agentSessions.importPeriod",
  webChatsFind: "webChats.find",
  webChatsImport: "webChats.import",
  assetsCreateUrl: "assets.createUrl",
  assetsPersistChatAttachments: "assets.persistChatAttachments",
  attachmentsCreateUploadUrl: "attachments.createUploadUrl",
  attachmentsDelete: "attachments.delete",

  mcpAppsCallTool: "mcpApps.callTool",
  mcpAppsToolInfo: "mcpApps.toolInfo",
  mcpAppsReadResource: "mcpApps.readResource",
  mcpAppsUpdateModelContext: "mcpApps.updateModelContext",

  providerUploadFeedback: "provider.uploadFeedback",
  providerMcpSignInStart: "provider.mcpSignIn.start",
  mcpGatewayServers: "mcpGateway.servers",
  mcpServerIcons: "mcpGateway.serverIcons",
  mcpGatewaySignInStart: "mcpGateway.signIn.start",
  mcpGatewaySignInComplete: "mcpGateway.signIn.complete",
  mcpGatewaySignOut: "mcpGateway.signOut",
  providerMcpSignInComplete: "provider.mcpSignIn.complete",
  providerAuthStart: "provider.auth.start",
  providerConsumeResetCredit: "provider.consumeResetCredit",
  providerAuthComplete: "provider.auth.complete",
  chatGptReconnectProfile: "provider.chatgpt.reconnect-profile",
  chatGptImportProfile: "provider.chatgpt.import-profile",
  chatGptHandoffSubscribe: "provider.chatgpt.handoff.subscribe",
  providerAuthRespond: "provider.auth.respond",
  providerAuthCancel: "provider.auth.cancel",
  providerAuthRemoveMethod: "provider.auth.removeMethod",
  providerAuthLogout: "provider.auth.logout",
  providerAuthSubscribe: "provider.auth.subscribe",
  providerInstallStart: "provider.install.start",
  providerInstallCancel: "provider.install.cancel",
  providerInstallSubscribe: "provider.install.subscribe",
  providerInstallRemove: "provider.install.remove",

  vcsPull: "vcs.pull",
  vcsRefreshStatus: "vcs.refreshStatus",
  vcsListRefs: "vcs.listRefs",
  vcsCreateWorktree: "vcs.createWorktree",
  vcsRemoveWorktree: "vcs.removeWorktree",
  vcsCheckWorktreeRemoval: "vcs.checkWorktreeRemoval",
  vcsCreateRef: "vcs.createRef",
  vcsSwitchRef: "vcs.switchRef",
  vcsInit: "vcs.init",

  gitIndexState: "git.indexState",
  gitEditIndex: "git.editIndex",
  gitCommitIndex: "git.commitIndex",
  gitAddToProject: "git.addToProject",
  gitUndoAddToProject: "git.undoAddToProject",
  gitCleanUp: "git.cleanUp",
  gitUndoCleanUp: "git.undoCleanUp",
  gitDiscard: "git.discard",
  gitUndoDiscard: "git.undoDiscard",
  gitRunStackedAction: "git.runStackedAction",
  gitResolvePullRequest: "git.resolvePullRequest",
  gitPreparePullRequestThread: "git.preparePullRequestThread",

  reviewGetBranchCommits: "review.getBranchCommits",
  reviewGetDiffPreview: "review.getDiffPreview",
  reviewGetDiffFileContents: "review.getDiffFileContents",
  reviewGetOrder: "review.getOrder",
  reviewMarkParts: "review.markParts",
  reviewUndoPart: "review.undoPart",
  reviewRedoPart: "review.redoPart",

  terminalOpen: "terminal.open",
  terminalInspectTab: "terminal.inspectTab",
  terminalAttach: "terminal.attach",
  terminalObserve: "terminal.observe",
  terminalWrite: "terminal.write",
  terminalResize: "terminal.resize",
  terminalClear: "terminal.clear",
  terminalRename: "terminal.rename",
  terminalInterruptedCommand: "terminal.interruptedCommand",
  terminalClose: "terminal.close",
  terminalContinueThread: "terminal.continueThread",
  terminalReturnThread: "terminal.returnThread",
  terminalAdoptNative: "terminal.adoptNative",

  previewOpen: "preview.open",
  previewResize: "preview.resize",
  previewAdjust: "preview.adjust",
  previewClose: "preview.close",
  previewList: "preview.list",
  pageChangesSubscribe: "pageChanges.subscribe",
  pageChangesCompare: "pageChanges.compare",
  previewClearProfile: "preview.clearProfile",
  previewReportProfiles: "preview.reportProfiles",
  previewReportStatus: "preview.reportStatus",
  previewStopLocalServer: "preview.stopLocalServer",

  phoneAlertsStatus: "phoneAlerts.status",
  phoneAlertsAddress: "phoneAlerts.address",
  phoneAlertsTailscaleSignIn: "phoneAlerts.tailscaleSignIn",
  phoneAlertsTurnOn: "phoneAlerts.turnOn",
  phoneAlertsRemove: "phoneAlerts.remove",
  phoneAlertsSetOptions: "phoneAlerts.setOptions",
  phoneAlertsTest: "phoneAlerts.test",
  savedSkillsList: "savedSkills.list",
  savedSkillsDraft: "savedSkills.draft",
  savedSkillsSave: "savedSkills.save",
  savedSkillsRemove: "savedSkills.remove",
  savedPromptsList: "savedPrompts.list",
  savedPromptsSave: "savedPrompts.save",
  savedPromptsRemove: "savedPrompts.remove",
  taughtTasksSubscribe: "taughtTasks.subscribe",
  taughtTasksRecord: "taughtTasks.record",
  taughtTasksSave: "taughtTasks.save",
  taughtTasksRun: "taughtTasks.run",
  taughtTasksAnswer: "taughtTasks.answer",
  skillLearningView: "skillLearning.view",
  skillLearningSetMode: "skillLearning.setMode",
  skillLearningAct: "skillLearning.act",
  skillLearningSuggestion: "skillLearning.suggestion",
  decisionStatus: "decisionEngine.status",
  decisionAction: "decisionEngine.action",
  computerControlStatus: "computerControl.status",
  computerControlRequestPermission: "computerControl.requestPermission",
  computerControlStop: "computerControl.stop",
  computerControlTurnOn: "computerControl.turnOn",
  computerControlTest: "computerControl.test",
  superAgentTurnOn: "superAgent.turnOn",
  superAgentTurnOff: "superAgent.turnOff",

  deviceConfigure: "device.configure",
  deviceList: "device.list",
  deviceTestHost: "device.testHost",
  deviceEasAccount: "device.easAccount",
  deviceSimlockIdentity: "device.simlockIdentity",
  deviceOpen: "device.open",
  deviceClose: "device.close",
  deviceShutdown: "device.shutdown",
  deviceDetail: "device.detail",
  deviceAction: "device.action",

  serverProbe: "server.probe",
  serverGetConfig: "server.getConfig",
  serverGetNpmRelease: "server.getNpmRelease",
  serverRefreshProviders: "server.refreshProviders",
  toolsList: "tools.list",
  toolsAgentMcpServers: "tools.agentMcpServers",
  serverGetProviderRuntimeModeLimits: "server.getProviderRuntimeModeLimits",
  serverUpdateProvider: "server.updateProvider",
  serverUpdateServer: "server.updateServer",
  serverUpdateServerWithProgress: "server.updateServerWithProgress",
  serverCommitDesktopUpdate: "server.commitDesktopUpdate",
  serverUpsertKeybinding: "server.upsertKeybinding",
  serverRemoveKeybinding: "server.removeKeybinding",
  serverRunStorageCleanup: "server.runStorageCleanup",
  serverGetStorageCleanupReport: "server.getStorageCleanupReport",
  serverGetDatabaseStorage: "server.getDatabaseStorage",
  serverReclaimDatabaseSpace: "server.reclaimDatabaseSpace",
  serverRemoveOldSafetyCopies: "server.removeOldSafetyCopies",
  peerLinksList: "peerLinks.list",
  peerLinksNames: "peerLinks.names",
  peerLinksAttention: "peerLinks.attention",
  threadHandoffOptions: "threadHandoff.options",
  threadHandoffStart: "threadHandoff.start",
  threadHandoffCancel: "threadHandoff.cancel",
  threadHandoffAdopt: "threadHandoff.adopt",
  peerLinksLink: "peerLinks.link",
  peerLinksUnlink: "peerLinks.unlink",
  peerLinksAnswerRequest: "peerLinks.answerRequest",
  peerLinksSubscribeThread: "peerLinks.subscribeThread",
  peerLinksThreadHistoryPage: "peerLinks.threadHistoryPage",
  peerLinksThreadItem: "peerLinks.threadItem",
  peerLinksThreadAnswering: "peerLinks.threadAnswering",
  peerLinksAnswerThread: "peerLinks.answerThread",
  peerLinksPairClient: "peerLinks.pairClient",
  peerLinksPairLink: "peerLinks.pairLink",
  pairingSubscribe: "pairing.subscribe",
  pairingNearby: "pairing.nearby",
  pairingShowCode: "pairing.showCode",
  pairingJoin: "pairing.join",
  pairingConfirm: "pairing.confirm",
  pairingCancel: "pairing.cancel",
  pairingSetAccess: "pairing.setAccess",
  pairingSetSendsWork: "pairing.setSendsWork",
  pairingSetAnswersWork: "pairing.setAnswersWork",
  pairingRemove: "pairing.remove",
  pairingSetRelay: "pairing.setRelay",
  pairingOfferBrowserLink: "pairing.offerBrowserLink",
  pairingBrowserLinkProgress: "pairing.browserLinkProgress",
  pairingMemorySubscribe: "pairing.memory.subscribe",
  pairingMemorySet: "pairing.memory.set",
  pairingMemoryConnect: "pairing.memory.connect",
  pairingMemorySyncNow: "pairing.memory.syncNow",
  serverGetSettings: "server.getSettings",
  serverUpdateSettings: "server.updateSettings",
  serverDiscoverSourceControl: "server.discoverSourceControl",
  serverCheckSecretSource: "server.checkSecretSource",
  serverSearchAcpRegistry: "server.searchAcpRegistry",
  serverPrepareAcpRegistryAgent: "server.prepareAcpRegistryAgent",
  serverUninstallAcpRegistryManagedBinary: "server.uninstallAcpRegistryManagedBinary",
  serverAcceptAcpRegistryUrlAuth: "server.acceptAcpRegistryUrlAuth",
  serverListAcpRegistrySessions: "server.listAcpRegistrySessions",
  serverImportAcpRegistrySession: "server.importAcpRegistrySession",
  serverDeleteAcpRegistrySession: "server.deleteAcpRegistrySession",
  serverListAcpRegistryProviders: "server.listAcpRegistryProviders",
  serverSetAcpRegistryProvider: "server.setAcpRegistryProvider",
  serverDisableAcpRegistryProvider: "server.disableAcpRegistryProvider",
  serverLogoutAcpRegistry: "server.logoutAcpRegistry",
  serverGetTraceDiagnostics: "server.getTraceDiagnostics",
  serverGetProcessDiagnostics: "server.getProcessDiagnostics",
  serverGetHostResources: "server.getHostResources",
  serverGetProcessResourceHistory: "server.getProcessResourceHistory",
  serverGetResourceTelemetryHistory: "server.getResourceTelemetryHistory",
  serverRetryResourceTelemetry: "server.retryResourceTelemetry",
  serverCheckOtlpEndpoint: "server.checkOtlpEndpoint",
  serverSetTelemetryTier: "server.setTelemetryTier",
  serverReportClientError: "server.reportClientError",
  serverListTextGeneratorModels: "server.listTextGeneratorModels",
  serverCheckModelVendor: "server.checkModelVendor",
  serverSaveModelVendor: "server.saveModelVendor",
  serverCheckDsh: "server.checkDsh",
  serverSaveDsh: "server.saveDsh",
  serverListRunningWork: "server.listRunningWork",
  serverListRebootWork: "server.listRebootWork",
  serverResolveRebootWork: "server.resolveRebootWork",
  serverPrepareTriage: "server.prepareTriage",
  serverSignalProcess: "server.signalProcess",
  serverReportClientActivity: "server.reportClientActivity",
  serverGetUsageSummary: "server.getUsageSummary",
  serverGetChatUsage: "server.getChatUsage",
  serverRefreshUsageRates: "server.refreshUsageRates",
  serverGetWrappedHistory: "server.getWrappedHistory",

  workflowsSubscribe: "workflows.subscribe",
  workflowsCounts: "workflows.counts",
  workflowsGet: "workflows.get",
  workflowsAbout: "workflows.about",
  workflowsAnswer: "workflows.answer",
  workflowsResume: "workflows.resume",
  workflowsCancel: "workflows.cancel",
  workflowsGetDefinition: "workflows.getDefinition",
  workflowsSaveDefinition: "workflows.saveDefinition",
  workflowsDeleteDefinition: "workflows.deleteDefinition",

  scheduledTasksSubscribe: "scheduledTasks.subscribe",
  homeWidgetsSubscribe: "homeWidgets.subscribe",
  homeWidgetsDelete: "homeWidgets.delete",
  homeWidgetsApplyEdits: "homeWidgets.applyEdits",
  scheduledTasksUpsert: "scheduledTasks.upsert",
  scheduledTasksSetEnabled: "scheduledTasks.setEnabled",
  scheduledTasksDelete: "scheduledTasks.delete",
  scheduledTasksRunNow: "scheduledTasks.runNow",
  scheduledTasksRotateWebhookToken: "scheduledTasks.rotateWebhookToken",
  secretsAnswerRequest: "secrets.answerRequest",
  secretsStorePasted: "secrets.storePasted",
  agentFeedbackAnswerRequest: "agentFeedback.answerRequest",
  guestShareCreate: "guestShare.create",
  guestShareList: "guestShare.list",
  scheduledTasksHistory: "scheduledTasks.history",
  scheduledTasksTryCheck: "scheduledTasks.tryCheck",
  scheduledTasksListWebhookDeliveries: "scheduledTasks.listWebhookDeliveries",
  scheduledTasksGetWebhookDelivery: "scheduledTasks.getWebhookDelivery",

  cloudGetRelayClientStatus: "cloud.getRelayClientStatus",
  cloudInstallRelayClient: "cloud.installRelayClient",

  pullRequestsList: "pullRequests.list",
  pullRequestsListStats: "pullRequests.listStats",
  pullRequestsFilterOptions: "pullRequests.filterOptions",
  pullRequestsSummary: "pullRequests.summary",
  pullRequestsRouting: "pullRequests.routing",
  pullRequestsRoutingIdentity: "pullRequests.routingIdentity",
  pullRequestsStack: "pullRequests.stack",
  pullRequestsLinkedThreads: "pullRequests.linkedThreads",
  pullRequestsDetail: "pullRequests.detail",
  pullRequestsPreview: "pullRequests.preview",
  pullRequestsChecks: "pullRequests.checks",
  pullRequestsActivity: "pullRequests.activity",
  pullRequestsArtifacts: "pullRequests.artifacts",
  pullRequestsReviewGuide: "pullRequests.reviewGuide",
  pullRequestsGenerateReviewGuide: "pullRequests.generateReviewGuide",
  pullRequestsThreadComments: "pullRequests.threadComments",
  pullRequestsDiffFileContents: "pullRequests.diffFileContents",
  pullRequestsFilesViewed: "pullRequests.filesViewed",
  pullRequestsCheckLog: "pullRequests.checkLog",
  pullRequestsChangeBreakdown: "pullRequests.changeBreakdown",
  pullRequestsSetFilesViewed: "pullRequests.setFilesViewed",
  pullRequestsRunAction: "pullRequests.runAction",
  pullRequestsUpdate: "pullRequests.update",
  pullRequestsComment: "pullRequests.comment",
  pullRequestsUpdateComment: "pullRequests.updateComment",
  pullRequestsSubmitReview: "pullRequests.submitReview",
  pullRequestsReplyToThread: "pullRequests.replyToThread",
  pullRequestsSetThreadResolution: "pullRequests.setThreadResolution",
  pullRequestsSetReaction: "pullRequests.setReaction",
  pullRequestsInvalidate: "pullRequests.invalidate",
  pullRequestsReportState: "pullRequests.reportState",
  pullRequestsSubscribeRefreshes: "pullRequests.subscribeRefreshes",
  pullRequestsSubscribeLinkedThreadRefreshes: "pullRequests.subscribeLinkedThreadRefreshes",
  pullRequestsReviewerCandidates: "pullRequests.reviewerCandidates",
  pullRequestsRequestReviewers: "pullRequests.requestReviewers",
  pullRequestsLabelCandidates: "pullRequests.labelCandidates",
  pullRequestsSetLabels: "pullRequests.setLabels",

  // Issue tracking methods
  issuesList: "issues.list",
  issuesDetail: "issues.detail",
  issuesSummaries: "issues.summaries",
  issuesComments: "issues.comments",
  issuesTemplates: "issues.templates",
  issuesCandidates: "issues.candidates",
  issuesCreate: "issues.create",
  issuesComment: "issues.comment",
  issuesUpdate: "issues.update",
  issuesSetState: "issues.setState",
  issuesReact: "issues.react",
  issuesLinkedThreads: "issues.linkedThreads",
  issueTrackersList: "issueTrackers.list",
  issueTrackersConnect: "issueTrackers.connect",
  issueTrackersBindProject: "issueTrackers.bindProject",

  sourceControlLookupRepository: "sourceControl.lookupRepository",
  sourceControlCloneRepository: "sourceControl.cloneRepository",
  sourceControlPublishRepository: "sourceControl.publishRepository",
  sourceControlPublishHost: "sourceControl.publishHost",
  sourceControlSignInStart: "sourceControl.signInStart",
  sourceControlSignInWait: "sourceControl.signInWait",
  sourceControlSignInCancel: "sourceControl.signInCancel",
  sourceControlAppAccess: "sourceControl.appAccess",
  sourceControlStarred: "sourceControl.starred",
  sourceControlStar: "sourceControl.star",
  projectCloneStart: "projectClone.start",
  projectCloneCancel: "projectClone.cancel",
  projectCloneRetry: "projectClone.retry",
  subscribeProjectClones: "subscribeProjectClones",

  subscribeVcsStatus: "subscribeVcsStatus",
  subscribeVcsBranch: "subscribeVcsBranch",
  vcsRefreshBranch: "vcs.refreshBranch",
  subscribeWorktreeSetup: "subscribeWorktreeSetup",
  worktreeSetupCancel: "worktreeSetup.cancel",
  worktreeSetupCopyFiles: "worktreeSetup.copyFiles",
  subscribeTerminalMetadata: "subscribeTerminalMetadata",
  subscribePreviewEvents: "subscribePreviewEvents",
  subscribeHtmlPreviewTheme: "subscribeHtmlPreviewTheme",
  subscribeDiscoveredLocalServers: "subscribeDiscoveredLocalServers",
  subscribeDeviceState: "subscribeDeviceState",
  subscribeServerConfig: "subscribeServerConfig",
  subscribeServerLifecycle: "subscribeServerLifecycle",
  subscribeAuthAccess: "subscribeAuthAccess",
  subscribeResourceTelemetry: "subscribeResourceTelemetry",
} as const;

const WsServerUpsertKeybindingRpc = Rpc.make(WS_METHODS.serverUpsertKeybinding, {
  payload: ServerUpsertKeybindingInput,
  success: ServerUpsertKeybindingResult,
  error: Schema.Union([KeybindingsConfigError, EnvironmentAuthorizationError]),
});

const WsServerRemoveKeybindingRpc = Rpc.make(WS_METHODS.serverRemoveKeybinding, {
  payload: ServerRemoveKeybindingInput,
  success: ServerRemoveKeybindingResult,
  error: Schema.Union([KeybindingsConfigError, EnvironmentAuthorizationError]),
});

const WsServerProbeRpc = Rpc.make(WS_METHODS.serverProbe, {
  payload: Schema.Struct({}),
  success: Schema.Struct({
    serverTime: Schema.optionalKey(IsoDateTime),
  }),
  error: EnvironmentAuthorizationError,
});

const WsServerGetConfigRpc = Rpc.make(WS_METHODS.serverGetConfig, {
  payload: Schema.Struct({}),
  success: ServerConfig,
  error: Schema.Union([KeybindingsConfigError, ServerSettingsError, EnvironmentAuthorizationError]),
});

export const WsServerRefreshProvidersRpc = Rpc.make(WS_METHODS.serverRefreshProviders, {
  payload: Schema.Struct({
    instanceId: Schema.optional(ProviderInstanceId),
    cwd: Schema.optional(TrimmedNonEmptyString),
    fresh: Schema.optional(Schema.Boolean),
    /** Bypass model caches; explicit rediscovery may open sessions, background refreshes must not. */
    refreshModels: Schema.optional(Schema.Boolean),
    /**
     * A model picker opened: refetch a model manifest older than a few minutes and probe providers
     * only when it changed. The other fields are ignored and the config stream carries the result.
     */
    modelCatalogOnly: Schema.optional(Schema.Boolean),
    /**
     * Usage limits view refreshed: refresh usage limit sources and provider usage limits in
     * parallel without full provider health checks, PATH/maintenance lookups, or model discovery.
     * The config stream carries the result. Set `fresh` only for a user's refresh, so providers
     * that read limits at most once per interval, such as Antigravity, read again now.
     */
    limitsOnly: Schema.optional(Schema.Boolean),
    /** Read secret references again; unlocking a vault can prompt on the host, so only explicit user refreshes ask. */
    reloadSecrets: Schema.optional(Schema.Boolean),
    /**
     * Reply without snapshots, or with only the requested instance's cwd snapshot. Snapshots then
     * reach the client only through these replies, so another client's scan shows on its next
     * refresh, at most one TTL later.
     */
    workspaceSnapshotsOnDemand: Schema.optional(Schema.Boolean),
    /** As on `subscribeServerConfig`: add /usage-limits to the replied snapshot. */
    usageLimitsCommand: Schema.optional(Schema.Boolean),
    /** As on `subscribeServerConfig`: a failed cwd scan replies with the machine catalog as a pending snapshot. */
    providerCatalogsOnDemand: Schema.optional(Schema.Boolean),
    /**
     * Reply with no providers; the config stream carries the result. For callers that only wait
     * for the refresh. Ignored with `instanceId` and `cwd`, whose reply is the snapshot.
     */
    omitProviders: Schema.optional(Schema.Boolean),
    /**
     * With `providerCatalogsOnDemand`, a cwd reply also carries the machine slash command names
     * and skills with their `catalogDigest`. Sent by a client whose held lists are not current.
     */
    machineCatalog: Schema.optional(Schema.Boolean),
  }),
  success: ServerProviderUpdatedPayload,
  error: Schema.Union([EnvironmentAuthorizationError, ProviderSetupError]),
});

const WsServerGetProviderRuntimeModeLimitsRpc = Rpc.make(
  WS_METHODS.serverGetProviderRuntimeModeLimits,
  {
    payload: ProviderRuntimeModeLimitsInput,
    success: ProviderRuntimeModeLimitsResult,
    error: EnvironmentAuthorizationError,
  },
);

const WsServerUpdateProviderRpc = Rpc.make(WS_METHODS.serverUpdateProvider, {
  payload: ServerProviderUpdateInput,
  success: ServerProviderUpdatedPayload,
  error: Schema.Union([ServerProviderUpdateError, EnvironmentAuthorizationError]),
});

const ProviderSetupRpcError = Schema.Union([ProviderSetupError, EnvironmentAuthorizationError]);

const WsProviderConsumeResetCreditRpc = Rpc.make(WS_METHODS.providerConsumeResetCredit, {
  payload: ProviderConsumeResetCreditInput,
  success: ProviderConsumeResetCreditResult,
  error: Schema.Union([ProviderSetupError, UsageLimitSourceError, EnvironmentAuthorizationError]),
});

const WsProviderAuthStartRpc = Rpc.make(WS_METHODS.providerAuthStart, {
  payload: ProviderAuthStartInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthRespondRpc = Rpc.make(WS_METHODS.providerAuthRespond, {
  payload: ProviderAuthRespondInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthCompleteRpc = Rpc.make(WS_METHODS.providerAuthComplete, {
  payload: ProviderAuthCompleteInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsChatGptReconnectProfileRpc = Rpc.make(WS_METHODS.chatGptReconnectProfile, {
  payload: ChatGptReconnectProfileInput,
  success: Schema.NullOr(ChatGptReconnectProfile),
  error: ProviderSetupRpcError,
});
const WsChatGptImportProfileRpc = Rpc.make(WS_METHODS.chatGptImportProfile, {
  payload: ChatGptImportProfileInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});
const WsChatGptHandoffSubscribeRpc = Rpc.make(WS_METHODS.chatGptHandoffSubscribe, {
  payload: ChatGptHandoffInput,
  success: ChatGptHandoffState,
  error: ProviderSetupRpcError,
  stream: true,
});

const WsProviderAuthCancelRpc = Rpc.make(WS_METHODS.providerAuthCancel, {
  payload: ProviderAuthCancelInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthRemoveMethodRpc = Rpc.make(WS_METHODS.providerAuthRemoveMethod, {
  payload: ProviderAuthRemoveMethodInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthLogoutRpc = Rpc.make(WS_METHODS.providerAuthLogout, {
  payload: ProviderSetupInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthSubscribeRpc = Rpc.make(WS_METHODS.providerAuthSubscribe, {
  payload: ProviderSetupInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
  stream: true,
});

const WsProviderInstallStartRpc = Rpc.make(WS_METHODS.providerInstallStart, {
  payload: ProviderSetupInput,
  success: ProviderInstallState,
  error: ProviderSetupRpcError,
});

const WsProviderInstallCancelRpc = Rpc.make(WS_METHODS.providerInstallCancel, {
  payload: ProviderInstallCancelInput,
  success: ProviderInstallState,
  error: ProviderSetupRpcError,
});

const WsProviderInstallSubscribeRpc = Rpc.make(WS_METHODS.providerInstallSubscribe, {
  payload: ProviderSetupInput,
  success: ProviderInstallState,
  error: ProviderSetupRpcError,
  stream: true,
});

const WsProviderInstallRemoveRpc = Rpc.make(WS_METHODS.providerInstallRemove, {
  payload: ProviderSetupInput,
  success: ProviderInstallState,
  error: ProviderSetupRpcError,
});

const WsServerGetNpmReleaseRpc = Rpc.make(WS_METHODS.serverGetNpmRelease, {
  payload: ServerNpmReleaseInput,
  success: Schema.NullOr(ServerNpmRelease),
  error: Schema.Union([ServerNpmReleaseError, EnvironmentAuthorizationError]),
});

const WsServerUpdateServerRpc = Rpc.make(WS_METHODS.serverUpdateServer, {
  payload: ServerSelfUpdateInput,
  success: ServerSelfUpdateResult,
  error: Schema.Union([ServerSelfUpdateError, EnvironmentAuthorizationError]),
});

const WsServerUpdateServerWithProgressRpc = Rpc.make(WS_METHODS.serverUpdateServerWithProgress, {
  payload: ServerSelfUpdateInput,
  success: ServerSelfUpdateProgressEvent,
  error: Schema.Union([ServerSelfUpdateError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsServerCommitDesktopUpdateRpc = Rpc.make(WS_METHODS.serverCommitDesktopUpdate, {
  payload: DesktopUpdateCommitInput,
  success: ServerSelfUpdateResult,
  error: Schema.Union([ServerSelfUpdateError, EnvironmentAuthorizationError]),
});

const WsToolsListRpc = Rpc.make(WS_METHODS.toolsList, {
  payload: AgentToolsListInput,
  success: AgentToolsList,
  error: Schema.Union([AgentToolsListError, ServerSettingsError, EnvironmentAuthorizationError]),
});

/** Servers the environment's agents load from their own configs, ready to add to T3's list. */
const WsToolsAgentMcpServersRpc = Rpc.make(WS_METHODS.toolsAgentMcpServers, {
  payload: Schema.Struct({}),
  success: AgentMcpServers,
  error: EnvironmentAuthorizationError,
});

const WsServerRunStorageCleanupRpc = Rpc.make(WS_METHODS.serverRunStorageCleanup, {
  payload: Schema.Struct({}),
  success: StorageCleanupReport,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});
const WsServerGetStorageCleanupReportRpc = Rpc.make(WS_METHODS.serverGetStorageCleanupReport, {
  payload: Schema.Struct({}),
  success: Schema.NullOr(StorageCleanupReport),
  stream: true,
  error: EnvironmentAuthorizationError,
});

const WsServerGetDatabaseStorageRpc = Rpc.make(WS_METHODS.serverGetDatabaseStorage, {
  payload: Schema.Struct({}),
  success: Schema.NullOr(DatabaseStorageStatus),
  stream: true,
  error: EnvironmentAuthorizationError,
});

const ThreadHandoffProjectChoice = Schema.Struct({
  id: Project.fields.id,
  title: Project.fields.title,
  workspaceRoot: Project.fields.workspaceRoot,
});
export type ThreadHandoffProjectChoice = typeof ThreadHandoffProjectChoice.Type;

const ThreadHandoffOption = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  projectId: Schema.NullOr(ProjectId),
  reason: Schema.NullOr(Schema.String),
  projectSelectionRequired: Schema.optionalKey(Schema.Boolean),
  projectChoices: Schema.optionalKey(Schema.Array(ThreadHandoffProjectChoice)),
});
export type ThreadHandoffOption = typeof ThreadHandoffOption.Type;

const WsThreadHandoffOptionsRpc = Rpc.make(WS_METHODS.threadHandoffOptions, {
  payload: Schema.Struct({ threadId: ThreadId }),
  success: Schema.Struct({
    options: Schema.Array(ThreadHandoffOption),
    scratch: Schema.optionalKey(Schema.Boolean),
  }),
  error: Schema.Union([ThreadHandoffError, EnvironmentAuthorizationError]),
});

const WsThreadHandoffStartRpc = Rpc.make(WS_METHODS.threadHandoffStart, {
  payload: Schema.Struct({
    threadId: ThreadId,
    environmentId: EnvironmentId,
    projectId: Schema.optional(ProjectId),
    /** The agent's request this accepts, when the move answers one. */
    turnItemId: Schema.optional(TurnItemId),
  }),
  success: OrchestrationV2ThreadHandoff,
  error: Schema.Union([ThreadHandoffError, EnvironmentAuthorizationError]),
});

const WsThreadHandoffCancelRpc = Rpc.make(WS_METHODS.threadHandoffCancel, {
  /**
   * With `turnItemId` it declines that request; without, it cancels a move waiting on its turn
   * or clears a failed one. `handoffId` limits it to that move, so a stale dismiss can't end a
   * newer one.
   */
  payload: Schema.Struct({
    threadId: ThreadId,
    turnItemId: Schema.optional(TurnItemId),
    handoffId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Struct({}),
  error: Schema.Union([ThreadHandoffError, EnvironmentAuthorizationError]),
});

/** Makes a thread that was moved here over a limited link an ordinary thread of this environment. */
const WsThreadHandoffAdoptRpc = Rpc.make(WS_METHODS.threadHandoffAdopt, {
  payload: Schema.Struct({ threadId: ThreadId }),
  success: Schema.Struct({}),
  error: Schema.Union([ThreadHandoffError, EnvironmentAuthorizationError]),
});

const WsServerReclaimDatabaseSpaceRpc = Rpc.make(WS_METHODS.serverReclaimDatabaseSpace, {
  payload: Schema.Struct({}),
  error: Schema.Union([DatabaseReclaimError, EnvironmentAuthorizationError]),
});

const WsServerRemoveOldSafetyCopiesRpc = Rpc.make(WS_METHODS.serverRemoveOldSafetyCopies, {
  payload: Schema.Struct({}),
  error: Schema.Union([SafetyCopiesError, EnvironmentAuthorizationError]),
});

const WsPeerLinksListRpc = Rpc.make(WS_METHODS.peerLinksList, {
  payload: Schema.Struct({}),
  success: Schema.Struct({ links: Schema.Array(PeerLinkSummary) }),
  error: Schema.Union([PeerLinkError, EnvironmentAuthorizationError]),
});

/** The unexpired links' names, readable with thread read access. */
const WsPeerLinksAttentionRpc = Rpc.make(WS_METHODS.peerLinksAttention, {
  payload: Schema.Struct({}),
  success: Schema.Struct({
    sources: Schema.Array(
      Schema.Struct({
        environmentId: Schema.String,
        label: Schema.String,
        status: Schema.Literals(["ready", "limited", "unavailable", "partial"]),
        threads: Schema.Array(
          Schema.Struct({ threadId: Schema.String, title: Schema.String, failed: Schema.Boolean }),
        ),
      }),
    ),
  }),
  error: EnvironmentAuthorizationError,
});

const WsPeerLinksNamesRpc = Rpc.make(WS_METHODS.peerLinksNames, {
  payload: Schema.Struct({}),
  success: Schema.Struct({ links: Schema.Array(PeerLinkName) }),
  error: Schema.Union([PeerLinkError, EnvironmentAuthorizationError]),
});

const WsPeerLinksLinkRpc = Rpc.make(WS_METHODS.peerLinksLink, {
  payload: PeerLinkCreateInput,
  success: PeerLink,
  error: Schema.Union([PeerLinkError, EnvironmentAuthorizationError]),
});

const WsPeerLinksUnlinkRpc = Rpc.make(WS_METHODS.peerLinksUnlink, {
  payload: PeerLinkRemoveInput,
  success: PeerLinkRemoveResult,
  error: Schema.Union([PeerLinkError, EnvironmentAuthorizationError]),
});

/** A linked environment's thread, as its own thread subscription streams it. */
const WsPeerLinksSubscribeThreadRpc = Rpc.make(WS_METHODS.peerLinksSubscribeThread, {
  payload: PeerLinkSubscribeThreadInput,
  success: OrchestrationV2RpcSchemas.subscribeThread.output,
  error: Schema.Union([PeerLinkThreadReadError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsPeerLinksThreadHistoryPageRpc = Rpc.make(WS_METHODS.peerLinksThreadHistoryPage, {
  payload: PeerLinkThreadHistoryInput,
  success: OrchestrationV2ThreadHistoryPage,
  error: Schema.Union([PeerLinkThreadReadError, EnvironmentAuthorizationError]),
});

const WsPeerLinksThreadItemRpc = Rpc.make(WS_METHODS.peerLinksThreadItem, {
  payload: PeerLinkThreadItemInput,
  success: OrchestrationV2RpcSchemas.getTurnItem.output,
  error: Schema.Union([PeerLinkThreadReadError, EnvironmentAuthorizationError]),
});

/** Whether the person here may answer for that thread, asked only while it waits. */
const WsPeerLinksThreadAnsweringRpc = Rpc.make(WS_METHODS.peerLinksThreadAnswering, {
  payload: PeerLinkThreadInput,
  success: PeerLinkAnsweringResult,
  error: Schema.Union([PeerLinkThreadReadError, EnvironmentAuthorizationError]),
});

const WsPeerLinksAnswerThreadRpc = Rpc.make(WS_METHODS.peerLinksAnswerThread, {
  payload: PeerLinkThreadAnswerInput,
  error: Schema.Union([
    PeerLinkAnswerError,
    PeerLinkThreadReadError,
    EnvironmentAuthorizationError,
  ]),
});

const WsPeerLinksPairClientRpc = Rpc.make(WS_METHODS.peerLinksPairClient, {
  payload: PeerLinkClientPairingInput,
  success: PeerLinkClientPairingResult,
  error: Schema.Union([PeerLinkError, EnvironmentAuthorizationError]),
});

const WsPeerLinksPairLinkRpc = Rpc.make(WS_METHODS.peerLinksPairLink, {
  payload: PeerLinkLinkPairingInput,
  success: PeerLinkClientPairingResult,
  error: Schema.Union([PeerLinkError, EnvironmentAuthorizationError]),
});

const pairingErrors = Schema.Union([PairingError, EnvironmentAuthorizationError]);

/** Paired computers and the pairing under way, whose code only a client that manages access sees. */
const WsPairingSubscribeRpc = Rpc.make(WS_METHODS.pairingSubscribe, {
  payload: Schema.Struct({}),
  success: PairingSnapshot,
  error: pairingErrors,
  stream: true,
});
/** Looks for computers that show a code, for as long as the client listens. */
const WsPairingNearbyRpc = Rpc.make(WS_METHODS.pairingNearby, {
  payload: Schema.Struct({}),
  success: Schema.Array(NearbyComputer),
  error: pairingErrors,
  stream: true,
});
const WsPairingShowCodeRpc = Rpc.make(WS_METHODS.pairingShowCode, {
  payload: Schema.Struct({}),
  error: pairingErrors,
});
const WsPairingJoinRpc = Rpc.make(WS_METHODS.pairingJoin, {
  payload: PairingJoinInput,
  error: pairingErrors,
});
const WsPairingConfirmRpc = Rpc.make(WS_METHODS.pairingConfirm, {
  payload: PairingConfirmInput,
  error: pairingErrors,
});
const WsPairingCancelRpc = Rpc.make(WS_METHODS.pairingCancel, {
  payload: Schema.Struct({}),
  error: pairingErrors,
});
const WsPairingSetAccessRpc = Rpc.make(WS_METHODS.pairingSetAccess, {
  payload: PairedComputerAccessInput,
  error: pairingErrors,
});
const WsPairingSetSendsWorkRpc = Rpc.make(WS_METHODS.pairingSetSendsWork, {
  payload: PairedComputerWorkInput,
  error: pairingErrors,
});
const WsPairingSetAnswersWorkRpc = Rpc.make(WS_METHODS.pairingSetAnswersWork, {
  payload: PairedComputerAnswersInput,
  error: pairingErrors,
});
const WsPairingRemoveRpc = Rpc.make(WS_METHODS.pairingRemove, {
  payload: PairedComputerInput,
  success: PairedComputerRemoveResult,
  error: pairingErrors,
});

const WsPairingSetRelayRpc = Rpc.make(WS_METHODS.pairingSetRelay, {
  payload: PairingRelayInput,
  error: pairingErrors,
});

const WsPairingOfferBrowserLinkRpc = Rpc.make(WS_METHODS.pairingOfferBrowserLink, {
  payload: BrowserLinkInput,
  success: BrowserLinkOffer,
  error: pairingErrors,
});

const WsPairingBrowserLinkProgressRpc = Rpc.make(WS_METHODS.pairingBrowserLinkProgress, {
  payload: BrowserLinkInput,
  success: BrowserLinkProgress,
  error: pairingErrors,
  stream: true,
});

const memorySyncErrors = Schema.Union([MemorySyncError, EnvironmentAuthorizationError]);
/** Which projects share their notes with paired computers, and how the last sync went. */
const WsPairingMemorySubscribeRpc = Rpc.make(WS_METHODS.pairingMemorySubscribe, {
  payload: Schema.Struct({}),
  success: MemorySyncSnapshot,
  error: memorySyncErrors,
  stream: true,
});
const WsPairingMemorySetRpc = Rpc.make(WS_METHODS.pairingMemorySet, {
  payload: MemorySyncSetInput,
  error: memorySyncErrors,
});
const WsPairingMemoryConnectRpc = Rpc.make(WS_METHODS.pairingMemoryConnect, {
  payload: MemorySyncConnectInput,
  error: memorySyncErrors,
});
const WsPairingMemorySyncNowRpc = Rpc.make(WS_METHODS.pairingMemorySyncNow, {
  payload: PairedComputerInput,
  error: memorySyncErrors,
});

const WsPeerLinksAnswerRequestRpc = Rpc.make(WS_METHODS.peerLinksAnswerRequest, {
  payload: PeerLinkRequestAnswerInput,
  error: Schema.Union([PeerLinkRequestError, EnvironmentAuthorizationError]),
});

// No in-tree caller; installed Swift TestFlight builds still request it.
const WsServerGetSettingsRpc = Rpc.make(WS_METHODS.serverGetSettings, {
  payload: Schema.Struct({}),
  success: ServerSettings,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});

const WsServerUpdateSettingsRpc = Rpc.make(WS_METHODS.serverUpdateSettings, {
  payload: Schema.Struct({
    patch: ClientServerSettingsPatch,
    providerInstanceMutation: Schema.optionalKey(ProviderInstanceMutation),
    /** Opt-in: encode the reply as default-stripped sparse settings when `settingsDefaultsDigest` matches. */
    sparseResult: Schema.optionalKey(Schema.Boolean),
    /** Compiled digest of client default `ServerSettings`; mismatches fall back to full settings. */
    settingsDefaultsDigest: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  success: ServerSettingsUpdateResult,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});

const WsServerDiscoverSourceControlRpc = Rpc.make(WS_METHODS.serverDiscoverSourceControl, {
  payload: Schema.Struct({}),
  success: SourceControlDiscoveryResult,
  error: EnvironmentAuthorizationError,
});

const WsServerCheckSecretSourceRpc = Rpc.make(WS_METHODS.serverCheckSecretSource, {
  payload: Schema.Struct({ source: SecretReference }),
  success: SecretSourceCheckResult,
  error: EnvironmentAuthorizationError,
});

const WsServerSearchAcpRegistryRpc = Rpc.make(WS_METHODS.serverSearchAcpRegistry, {
  payload: AcpRegistrySearchInput,
  success: AcpRegistrySearchResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerPrepareAcpRegistryAgentRpc = Rpc.make(WS_METHODS.serverPrepareAcpRegistryAgent, {
  payload: AcpRegistryPrepareInput,
  success: AcpRegistryPrepareResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerUninstallAcpRegistryManagedBinaryRpc = Rpc.make(
  WS_METHODS.serverUninstallAcpRegistryManagedBinary,
  {
    payload: AcpRegistryManagedBinaryUninstallInput,
    success: AcpRegistryManagedBinaryUninstallResult,
    error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
  },
);

const WsServerAcceptAcpRegistryUrlAuthRpc = Rpc.make(WS_METHODS.serverAcceptAcpRegistryUrlAuth, {
  payload: AcpRegistryAcceptUrlAuthInput,
  success: AcpRegistryAcceptUrlAuthResult,
  error: EnvironmentAuthorizationError,
});

const WsServerListAcpRegistrySessionsRpc = Rpc.make(WS_METHODS.serverListAcpRegistrySessions, {
  payload: AcpRegistryListSessionsInput,
  success: AcpRegistryListSessionsResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerImportAcpRegistrySessionRpc = Rpc.make(WS_METHODS.serverImportAcpRegistrySession, {
  payload: AcpRegistryImportSessionInput,
  success: AcpRegistryImportSessionResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerDeleteAcpRegistrySessionRpc = Rpc.make(WS_METHODS.serverDeleteAcpRegistrySession, {
  payload: AcpRegistryDeleteSessionInput,
  success: AcpRegistryDeleteSessionResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerListAcpRegistryProvidersRpc = Rpc.make(WS_METHODS.serverListAcpRegistryProviders, {
  payload: AcpRegistryListProvidersInput,
  success: AcpRegistryListProvidersResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerSetAcpRegistryProviderRpc = Rpc.make(WS_METHODS.serverSetAcpRegistryProvider, {
  payload: AcpRegistrySetProviderInput,
  success: AcpRegistrySetProviderResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerDisableAcpRegistryProviderRpc = Rpc.make(
  WS_METHODS.serverDisableAcpRegistryProvider,
  {
    payload: AcpRegistryDisableProviderInput,
    success: AcpRegistryDisableProviderResult,
    error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
  },
);

const WsServerLogoutAcpRegistryRpc = Rpc.make(WS_METHODS.serverLogoutAcpRegistry, {
  payload: AcpRegistryLogoutInput,
  success: AcpRegistryLogoutResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerGetTraceDiagnosticsRpc = Rpc.make(WS_METHODS.serverGetTraceDiagnostics, {
  payload: Schema.Struct({}),
  success: ServerTraceDiagnosticsResult,
  error: EnvironmentAuthorizationError,
});

const WsServerGetProcessDiagnosticsRpc = Rpc.make(WS_METHODS.serverGetProcessDiagnostics, {
  payload: Schema.Struct({}),
  success: ServerProcessDiagnosticsResult,
  error: EnvironmentAuthorizationError,
});

const WsServerGetHostResourcesRpc = Rpc.make(WS_METHODS.serverGetHostResources, {
  payload: Schema.Struct({}),
  success: HostResourcesSnapshot,
  error: EnvironmentAuthorizationError,
});

const WsServerGetProcessResourceHistoryRpc = Rpc.make(WS_METHODS.serverGetProcessResourceHistory, {
  payload: ServerProcessResourceHistoryInput,
  success: ServerProcessResourceHistoryResult,
  error: EnvironmentAuthorizationError,
});

const WsServerGetResourceTelemetryHistoryRpc = Rpc.make(
  WS_METHODS.serverGetResourceTelemetryHistory,
  {
    payload: ResourceTelemetryHistoryInput,
    success: ResourceTelemetryHistory,
    error: EnvironmentAuthorizationError,
  },
);

const WsServerRetryResourceTelemetryRpc = Rpc.make(WS_METHODS.serverRetryResourceTelemetry, {
  payload: Schema.Struct({}),
  success: ResourceTelemetryRetryResult,
  error: EnvironmentAuthorizationError,
});

const WsServerCheckOtlpEndpointRpc = Rpc.make(WS_METHODS.serverCheckOtlpEndpoint, {
  payload: OtlpEndpointCheckInput,
  success: OtlpEndpointCheckResult,
  error: EnvironmentAuthorizationError,
});

const WsServerSetTelemetryTierRpc = Rpc.make(WS_METHODS.serverSetTelemetryTier, {
  payload: ServerSetTelemetryTierInput,
  success: ServerTelemetryStatus,
  error: Schema.Union([TelemetryLockedError, ServerSettingsError, EnvironmentAuthorizationError]),
});

/** Answers whether the report was queued; false below Full or when throttled. */
const WsServerReportClientErrorRpc = Rpc.make(WS_METHODS.serverReportClientError, {
  payload: ServerReportClientErrorInput,
  success: Schema.Boolean,
  error: EnvironmentAuthorizationError,
});

const WsServerListTextGeneratorModelsRpc = Rpc.make(WS_METHODS.serverListTextGeneratorModels, {
  payload: ListTextGeneratorModelsInput,
  success: ListTextGeneratorModelsResult,
  error: Schema.Union([TextGeneratorError, EnvironmentAuthorizationError]),
});

const WsServerCheckModelVendorRpc = Rpc.make(WS_METHODS.serverCheckModelVendor, {
  payload: CheckModelVendorInput,
  success: CheckModelVendorResult,
  error: Schema.Union([ModelVendorError, EnvironmentAuthorizationError]),
});

const WsServerSaveModelVendorRpc = Rpc.make(WS_METHODS.serverSaveModelVendor, {
  payload: SaveModelVendorInput,
  success: SaveModelVendorResult,
  error: Schema.Union([ModelVendorError, EnvironmentAuthorizationError]),
});

const WsServerCheckDshRpc = Rpc.make(WS_METHODS.serverCheckDsh, {
  payload: CheckDshInput,
  success: CheckDshResult,
  error: Schema.Union([ModelVendorError, EnvironmentAuthorizationError]),
});

const WsServerSaveDshRpc = Rpc.make(WS_METHODS.serverSaveDsh, {
  payload: SaveDshInput,
  success: SaveDshResult,
  error: Schema.Union([ModelVendorError, EnvironmentAuthorizationError]),
});

const WsServerListRunningWorkRpc = Rpc.make(WS_METHODS.serverListRunningWork, {
  payload: Schema.Struct({ includeSubagents: Schema.optionalKey(Schema.Boolean) }),
  success: Schema.Array(RunningWorkEntry),
  error: EnvironmentAuthorizationError,
});
const WsServerListRebootWorkRpc = Rpc.make(WS_METHODS.serverListRebootWork, {
  payload: Schema.Struct({}),
  success: Schema.Array(RebootWorkItem),
  error: EnvironmentAuthorizationError,
});
const WsServerResolveRebootWorkRpc = Rpc.make(WS_METHODS.serverResolveRebootWork, {
  payload: RebootWorkResolved,
  success: Schema.Boolean,
  error: EnvironmentAuthorizationError,
});

const WsServerPrepareTriageRpc = Rpc.make(WS_METHODS.serverPrepareTriage, {
  payload: ServerPrepareTriageInput,
  success: ServerPrepareTriageResult,
  error: Schema.Union([ServerPrepareTriageError, EnvironmentAuthorizationError]),
});

const WsServerGetChatUsageRpc = Rpc.make(WS_METHODS.serverGetChatUsage, {
  payload: ChatUsageInput,
  success: ChatUsageResult,
  error: Schema.Union([ChatUsageError, EnvironmentAuthorizationError]),
});

const WsServerGetUsageSummaryRpc = Rpc.make(WS_METHODS.serverGetUsageSummary, {
  payload: UsageSummaryInput,
  success: UsageSummary,
  error: Schema.Union([EnvironmentAuthorizationError, UsageReadError]),
});

const WsServerRefreshUsageRatesRpc = Rpc.make(WS_METHODS.serverRefreshUsageRates, {
  payload: Schema.Struct({}),
  success: UsagePricing,
  error: EnvironmentAuthorizationError,
});

const WsServerGetWrappedHistoryRpc = Rpc.make(WS_METHODS.serverGetWrappedHistory, {
  payload: Schema.Struct({}),
  success: WrappedHistory,
  error: Schema.Union([EnvironmentAuthorizationError, WrappedReadError]),
});

const WsServerSignalProcessRpc = Rpc.make(WS_METHODS.serverSignalProcess, {
  payload: ServerSignalProcessInput,
  success: ServerSignalProcessResult,
  error: EnvironmentAuthorizationError,
});

const WsCloudGetRelayClientStatusRpc = Rpc.make(WS_METHODS.cloudGetRelayClientStatus, {
  payload: Schema.Struct({}),
  success: RelayClientStatusSchema,
  error: EnvironmentAuthorizationError,
});

const WsCloudInstallRelayClientRpc = Rpc.make(WS_METHODS.cloudInstallRelayClient, {
  payload: Schema.Struct({}),
  success: RelayClientInstallProgressEventSchema,
  error: Schema.Union([RelayClientInstallFailedError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsServerReportClientActivityRpc = Rpc.make(WS_METHODS.serverReportClientActivity, {
  payload: ClientActivityReportInput,
  error: EnvironmentAuthorizationError,
});

const PullRequestRpcError = Schema.Union([
  PullRequestUnavailableError,
  PullRequestOperationError,
  EnvironmentAuthorizationError,
]);

const WsPullRequestsListRpc = Rpc.make(WS_METHODS.pullRequestsList, {
  payload: PullRequestListInput,
  success: PullRequestListResult,
  error: PullRequestRpcError,
});

// GitHub line counts cost 40-60% of the listing read; fetch separately so rows arrive first.
const WsPullRequestsListStatsRpc = Rpc.make(WS_METHODS.pullRequestsListStats, {
  payload: PullRequestListStatsInput,
  success: PullRequestListStatsResult,
  error: PullRequestRpcError,
});

const WsPullRequestsFilterOptionsRpc = Rpc.make(WS_METHODS.pullRequestsFilterOptions, {
  payload: PullRequestFilterOptionsInput,
  success: PullRequestFilterOptions,
  error: PullRequestRpcError,
});

const WsPullRequestsRoutingRpc = Rpc.make(WS_METHODS.pullRequestsRouting, {
  payload: PullRequestRef,
  success: PullRequestRoutingResult,
  error: PullRequestRpcError,
});

const WsPullRequestsRoutingIdentityRpc = Rpc.make(WS_METHODS.pullRequestsRoutingIdentity, {
  payload: PullRequestRoutingIdentityInput,
  success: PullRequestRoutingIdentityResult,
  error: PullRequestRpcError,
});

const WsPullRequestsSummaryRpc = Rpc.make(WS_METHODS.pullRequestsSummary, {
  payload: PullRequestRef,
  success: PullRequestSummary,
  error: PullRequestRpcError,
});

const WsPullRequestsStackRpc = Rpc.make(WS_METHODS.pullRequestsStack, {
  payload: PullRequestRef,
  success: Schema.NullOr(PullRequestStack),
  error: PullRequestRpcError,
});

const WsPullRequestsLinkedThreadsRpc = Rpc.make(WS_METHODS.pullRequestsLinkedThreads, {
  payload: PullRequestRef,
  success: PullRequestLinkedThreadsResult,
  error: PullRequestRpcError,
});

const WsPullRequestsDetailRpc = Rpc.make(WS_METHODS.pullRequestsDetail, {
  payload: PullRequestRef,
  success: PullRequestDetail,
  error: PullRequestRpcError,
});

const WsPullRequestsPreviewRpc = Rpc.make(WS_METHODS.pullRequestsPreview, {
  payload: PullRequestRef,
  success: PullRequestPreview,
  error: PullRequestRpcError,
});

const WsPullRequestsChecksRpc = Rpc.make(WS_METHODS.pullRequestsChecks, {
  payload: PullRequestRef,
  success: Schema.NullOr(PullRequestChecks),
  error: PullRequestRpcError,
});

const WsPullRequestsActivityRpc = Rpc.make(WS_METHODS.pullRequestsActivity, {
  payload: PullRequestRef,
  success: PullRequestActivity,
  error: PullRequestRpcError,
});

const WsPullRequestsArtifactsRpc = Rpc.make(WS_METHODS.pullRequestsArtifacts, {
  payload: PullRequestArtifactsInput,
  success: PullRequestArtifacts,
  error: PullRequestRpcError,
});

const WsPullRequestsReviewGuideRpc = Rpc.make(WS_METHODS.pullRequestsReviewGuide, {
  payload: PullRequestRef,
  success: PullRequestReviewGuideResult,
  error: PullRequestRpcError,
});

const WsPullRequestsGenerateReviewGuideRpc = Rpc.make(WS_METHODS.pullRequestsGenerateReviewGuide, {
  payload: PullRequestRef,
  success: PullRequestReviewGuideResult,
  error: PullRequestRpcError,
});

const WsPullRequestsThreadCommentsRpc = Rpc.make(WS_METHODS.pullRequestsThreadComments, {
  payload: PullRequestThreadCommentsInput,
  success: PullRequestThreadCommentsResult,
  error: PullRequestRpcError,
});

const WsPullRequestsDiffFileContentsRpc = Rpc.make(WS_METHODS.pullRequestsDiffFileContents, {
  payload: PullRequestDiffFileContentsInput,
  success: PullRequestDiffFileContentsResult,
  error: PullRequestRpcError,
});

const WsPullRequestsCheckLogRpc = Rpc.make(WS_METHODS.pullRequestsCheckLog, {
  payload: PullRequestCheckLogInput,
  success: PullRequestCheckLogResult,
  error: PullRequestRpcError,
});

const WsPullRequestsFilesViewedRpc = Rpc.make(WS_METHODS.pullRequestsFilesViewed, {
  payload: PullRequestRef,
  success: PullRequestFilesViewedResult,
  error: PullRequestRpcError,
});

const WsPullRequestsChangeBreakdownRpc = Rpc.make(WS_METHODS.pullRequestsChangeBreakdown, {
  payload: PullRequestRef,
  success: PullRequestChangeBreakdown,
  error: PullRequestRpcError,
});

const WsPullRequestsSetFilesViewedRpc = Rpc.make(WS_METHODS.pullRequestsSetFilesViewed, {
  payload: PullRequestSetFilesViewedInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsRunActionRpc = Rpc.make(WS_METHODS.pullRequestsRunAction, {
  payload: PullRequestActionInput,
  // Undefined unless asked for with replyWithSummary, or when the host's reply lacked it.
  success: Schema.UndefinedOr(PullRequestSummary),
  error: PullRequestRpcError,
});

const WsPullRequestsUpdateRpc = Rpc.make(WS_METHODS.pullRequestsUpdate, {
  payload: PullRequestUpdateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsCommentRpc = Rpc.make(WS_METHODS.pullRequestsComment, {
  payload: PullRequestCommentInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsUpdateCommentRpc = Rpc.make(WS_METHODS.pullRequestsUpdateComment, {
  payload: PullRequestCommentUpdateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsSubmitReviewRpc = Rpc.make(WS_METHODS.pullRequestsSubmitReview, {
  payload: PullRequestSubmitReviewInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsReplyToThreadRpc = Rpc.make(WS_METHODS.pullRequestsReplyToThread, {
  payload: PullRequestThreadReplyInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsSetThreadResolutionRpc = Rpc.make(WS_METHODS.pullRequestsSetThreadResolution, {
  payload: PullRequestThreadResolutionInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsSetReactionRpc = Rpc.make(WS_METHODS.pullRequestsSetReaction, {
  payload: PullRequestReactionInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsInvalidateRpc = Rpc.make(WS_METHODS.pullRequestsInvalidate, {
  payload: PullRequestInvalidateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsReportStateRpc = Rpc.make(WS_METHODS.pullRequestsReportState, {
  payload: PullRequestReportStateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsSubscribeRefreshesRpc = Rpc.make(WS_METHODS.pullRequestsSubscribeRefreshes, {
  payload: PullRequestSubscribeRefreshesInput,
  success: PullRequestRefreshSignal,
  error: EnvironmentAuthorizationError,
  stream: true,
});

// Separate from the refreshes above so linked-thread changes don't refetch forge-backed reads.
const WsPullRequestsSubscribeLinkedThreadRefreshesRpc = Rpc.make(
  WS_METHODS.pullRequestsSubscribeLinkedThreadRefreshes,
  {
    payload: Schema.Struct({}),
    success: NonNegativeInt,
    error: EnvironmentAuthorizationError,
    stream: true,
  },
);

// Fetch reviewer candidates only when the menu opens to avoid unused host requests.
const WsPullRequestsReviewerCandidatesRpc = Rpc.make(WS_METHODS.pullRequestsReviewerCandidates, {
  payload: PullRequestReviewerCandidatesInput,
  success: PullRequestReviewerCandidateList,
  error: PullRequestRpcError,
});

const WsPullRequestsRequestReviewersRpc = Rpc.make(WS_METHODS.pullRequestsRequestReviewers, {
  payload: PullRequestReviewerRequestInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsLabelCandidatesRpc = Rpc.make(WS_METHODS.pullRequestsLabelCandidates, {
  payload: PullRequestRef,
  success: PullRequestLabelCandidateList,
  error: PullRequestRpcError,
});

const WsPullRequestsSetLabelsRpc = Rpc.make(WS_METHODS.pullRequestsSetLabels, {
  payload: PullRequestLabelChangeInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const IssueRpcError = Schema.Union([
  IssueUnavailableError,
  IssueOperationError,
  EnvironmentAuthorizationError,
]);

const WsIssuesListRpc = Rpc.make(WS_METHODS.issuesList, {
  payload: IssueListInput,
  success: IssueListResult,
  error: IssueRpcError,
});

const WsIssuesSummariesRpc = Rpc.make(WS_METHODS.issuesSummaries, {
  payload: IssueSummariesInput,
  success: Schema.Array(IssueSummary),
  error: IssueRpcError,
});

const WsIssuesDetailRpc = Rpc.make(WS_METHODS.issuesDetail, {
  payload: IssueDetailInput,
  success: IssueDetail,
  error: IssueRpcError,
});

/** Older comments, one page at a time, past the cursor the detail handed over. */
const WsIssuesLinkedThreadsRpc = Rpc.make(WS_METHODS.issuesLinkedThreads, {
  payload: ThreadIssueKey,
  success: IssueLinkedThreadsResult,
  error: IssueRpcError,
});

const WsIssuesCommentsRpc = Rpc.make(WS_METHODS.issuesComments, {
  payload: IssueCommentsPageInput,
  success: IssueCommentsPage,
  error: IssueRpcError,
});

const WsIssuesTemplatesRpc = Rpc.make(WS_METHODS.issuesTemplates, {
  payload: IssueScopeRef,
  success: IssueTemplateList,
  error: IssueRpcError,
});

/** Read when a label or assignee picker opens, not with every issue. */
const WsIssuesCandidatesRpc = Rpc.make(WS_METHODS.issuesCandidates, {
  payload: IssueCandidatesInput,
  success: IssueCandidates,
  error: IssueRpcError,
});

const WsIssuesCreateRpc = Rpc.make(WS_METHODS.issuesCreate, {
  payload: IssueCreateInput,
  success: IssueCreateResult,
  error: IssueRpcError,
});

const WsIssuesCommentRpc = Rpc.make(WS_METHODS.issuesComment, {
  payload: IssueCommentInput,
  success: Schema.Void,
  error: IssueRpcError,
});

const WsIssuesUpdateRpc = Rpc.make(WS_METHODS.issuesUpdate, {
  payload: IssueUpdateInput,
  success: Schema.Void,
  error: IssueRpcError,
});

const WsIssuesSetStateRpc = Rpc.make(WS_METHODS.issuesSetState, {
  payload: IssueSetStateInput,
  success: Schema.Void,
  error: IssueRpcError,
});

const WsIssuesReactRpc = Rpc.make(WS_METHODS.issuesReact, {
  payload: IssueReactionInput,
  success: Schema.Void,
  error: IssueRpcError,
});

const IssueTrackerRpcError = Schema.Union([
  IssueTrackerConnectionError,
  EnvironmentAuthorizationError,
]);

/** Every standalone tracker this server ships, each with its connection probed afresh. */
const WsIssueTrackersListRpc = Rpc.make(WS_METHODS.issueTrackersList, {
  payload: Schema.Struct({}),
  success: IssueTrackerConnectionList,
  error: IssueTrackerRpcError,
});

/**
 * Verifies the credential against the tracker before storing it; the result is the new status.
 * A null token disconnects, which also unbinds every project that pointed at the tracker.
 */
const WsIssueTrackersConnectRpc = Rpc.make(WS_METHODS.issueTrackersConnect, {
  payload: IssueTrackerConnectInput,
  success: IssueTrackerConnection,
  error: IssueTrackerRpcError,
});

const WsIssueTrackersBindProjectRpc = Rpc.make(WS_METHODS.issueTrackersBindProject, {
  payload: IssueTrackerBindProjectInput,
  success: Schema.Void,
  error: IssueTrackerRpcError,
});

const WsSourceControlLookupRepositoryRpc = Rpc.make(WS_METHODS.sourceControlLookupRepository, {
  payload: SourceControlRepositoryLookupInput,
  success: SourceControlRepositoryInfo,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

const WsSourceControlCloneRepositoryRpc = Rpc.make(WS_METHODS.sourceControlCloneRepository, {
  payload: SourceControlCloneRepositoryInput,
  success: SourceControlCloneRepositoryResult,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

// Starts a device-flow sign-in the server finishes on its own, so a client can leave meanwhile.
const WsSourceControlSignInStartRpc = Rpc.make(WS_METHODS.sourceControlSignInStart, {
  payload: SourceControlSignInInput,
  success: SourceControlSignInPrompt,
  error: Schema.Union([SourceControlSignInError, EnvironmentAuthorizationError]),
});

// Resolves when the sign-in `signInStart` began ends, however long the user takes.
const WsSourceControlSignInWaitRpc = Rpc.make(WS_METHODS.sourceControlSignInWait, {
  payload: SourceControlSignInInput,
  success: SourceControlSignInResult,
  error: Schema.Union([SourceControlSignInError, EnvironmentAuthorizationError]),
});

// Ends the sign-in `signInStart` began, so approving the code afterwards signs nothing in.
const WsSourceControlSignInCancelRpc = Rpc.make(WS_METHODS.sourceControlSignInCancel, {
  payload: SourceControlSignInInput,
  success: Schema.Void,
  error: Schema.Union([SourceControlSignInError, EnvironmentAuthorizationError]),
});

const WsSourceControlAppAccessRpc = Rpc.make(WS_METHODS.sourceControlAppAccess, {
  payload: SourceControlAppAccessInput,
  success: SourceControlAppAccess,
  error: EnvironmentAuthorizationError,
});

// False when the server's forge account has not starred the repository or the forge cannot say.
const WsSourceControlStarredRpc = Rpc.make(WS_METHODS.sourceControlStarred, {
  payload: SourceControlStarredInput,
  success: Schema.Boolean,
  error: EnvironmentAuthorizationError,
});

// Stars the repository as the server's forge account. False when the forge refused or cannot star.
const WsSourceControlStarRpc = Rpc.make(WS_METHODS.sourceControlStar, {
  payload: SourceControlStarredInput,
  success: Schema.Boolean,
  error: EnvironmentAuthorizationError,
});

// Returns when the project exists and cloning starts; progress uses the subscription.
const WsProjectCloneStartRpc = Rpc.make(WS_METHODS.projectCloneStart, {
  payload: ProjectCloneStartInput,
  success: ProjectCloneStartResult,
  error: Schema.Union([
    SourceControlRepositoryError,
    OrchestrationDispatchCommandError,
    EnvironmentAuthorizationError,
  ]),
});

const WsProjectCloneCancelRpc = Rpc.make(WS_METHODS.projectCloneCancel, {
  payload: ProjectCloneActionInput,
  success: ProjectCloneActionResult,
  error: EnvironmentAuthorizationError,
});

const WsProjectCloneRetryRpc = Rpc.make(WS_METHODS.projectCloneRetry, {
  payload: ProjectCloneActionInput,
  success: ProjectCloneActionResult,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

const WsSubscribeProjectClonesRpc = Rpc.make(WS_METHODS.subscribeProjectClones, {
  payload: ProjectCloneSubscribeInput,
  success: ProjectCloneListEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsSourceControlPublishRepositoryRpc = Rpc.make(WS_METHODS.sourceControlPublishRepository, {
  payload: SourceControlPublishRepositoryInput,
  success: SourceControlPublishRepositoryResult,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

const WsSourceControlPublishHostRpc = Rpc.make(WS_METHODS.sourceControlPublishHost, {
  payload: SourceControlPublishHostInput,
  success: SourceControlPublishHostResult,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

const WsProjectsSearchEntriesRpc = Rpc.make(WS_METHODS.projectsSearchEntries, {
  payload: ProjectSearchEntriesInput,
  success: ProjectSearchEntriesResult,
  error: Schema.Union([ProjectSearchEntriesError, EnvironmentAuthorizationError]),
});

const WsProjectsSearchContentsRpc = Rpc.make(WS_METHODS.projectsSearchContents, {
  payload: ProjectSearchContentsInput,
  success: ProjectSearchContentsResult,
  error: Schema.Union([ProjectSearchContentsError, EnvironmentAuthorizationError]),
});

const WsProjectsListEntriesRpc = Rpc.make(WS_METHODS.projectsListEntries, {
  payload: ProjectListEntriesInput,
  success: ProjectListEntriesResult,
  error: Schema.Union([ProjectListEntriesError, EnvironmentAuthorizationError]),
});

const WsProjectsCheckCallersRpc = Rpc.make(WS_METHODS.projectsCheckCallers, {
  payload: CheckCallersInput,
  success: CheckCallersResult,
  error: Schema.Union([CheckCallersError, EnvironmentAuthorizationError]),
});

const WsProjectsCodeGraphRpc = Rpc.make(WS_METHODS.projectsCodeGraph, {
  payload: CodeGraphInput,
  success: CodeGraphResult,
  error: Schema.Union([CodeGraphError, EnvironmentAuthorizationError]),
});

const WsProjectsListIgnoredFilesRpc = Rpc.make(WS_METHODS.projectsListIgnoredFiles, {
  payload: ProjectListIgnoredFilesInput,
  success: ProjectListIgnoredFilesResult,
  error: Schema.Union([ProjectListEntriesError, EnvironmentAuthorizationError]),
});

const WsProjectsReadFileRpc = Rpc.make(WS_METHODS.projectsReadFile, {
  payload: ProjectReadFileInput,
  success: ProjectReadFileResult,
  error: Schema.Union([ProjectReadFileError, EnvironmentAuthorizationError]),
});

const WsProjectsWriteFileRpc = Rpc.make(WS_METHODS.projectsWriteFile, {
  payload: ProjectWriteFileInput,
  success: ProjectWriteFileResult,
  error: Schema.Union([ProjectWriteFileError, EnvironmentAuthorizationError]),
});

const WsProjectsMutateRpc = Rpc.make(WS_METHODS.projectsMutate, {
  payload: ProjectMutation,
  success: Project,
  error: Schema.Union([ProjectMutationError, EnvironmentAuthorizationError]),
});

const WsProjectsEnsureScratchRpc = Rpc.make(WS_METHODS.projectsEnsureScratch, {
  payload: Schema.Struct({}),
  success: ProjectEnsureScratchResult,
  error: Schema.Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError]),
});

export const FoxdbVersion = Schema.Struct({
  state: Schema.Literals(["ok", "too-old", "missing", "unreadable"]),
  path: Schema.NullOr(Schema.String),
  version: Schema.NullOr(Schema.String),
});
export type FoxdbVersion = typeof FoxdbVersion.Type;

/** Which foxdb a server with a bundled copy runs. */
export const FoxdbSelection = Schema.Struct({
  /** Update can repair this copy without replacing other installations. */
  repairable: Schema.optionalKey(Schema.Boolean),
  /** `none`: the bundled copy could not be set up. */
  source: Schema.Literals(["bundled", "installed", "none"]),
  store: Schema.Literals(["shared", "separate"]),
  version: Schema.NullOr(Schema.String),
  /** Version of the older installed foxdb that the bundled copy can replace. */
  outdated: Schema.NullOr(Schema.String),
  /** The installed foxdb has this version number too, but is another build that the person may replace. */
  otherBuild: Schema.optionalKey(Schema.Boolean),
  /** foxdb's folder is out of reach, so foxdb is off until it is back. */
  missingFolder: Schema.optionalKey(DisconnectedFolder),
});
export type FoxdbSelection = typeof FoxdbSelection.Type;

const FoxdbIndexState = Schema.Literals(["indexed", "unindexed", "unavailable"]);
const FoxdbIndexHint = Schema.Literals(["busy", "migration-needed"]);
const FoxdbMcpState = Schema.Literals([
  "automatic",
  "configured",
  "disabled",
  "duplicate",
  "unavailable",
  "unconfigured",
]);

export const FoxdbDiagnostics = Schema.Struct({
  version: FoxdbVersion,
  daemon: Schema.Literals(["running", "stopped", "missing", "unavailable"]),
  projectIndex: FoxdbIndexState,
  projectIndexHint: Schema.optionalKey(FoxdbIndexHint),
  worktreeIndex: Schema.NullOr(FoxdbIndexState),
  worktreeIndexHint: Schema.optionalKey(FoxdbIndexHint),
  claudeMcp: FoxdbMcpState,
  codexMcp: FoxdbMcpState,
  foxDev: Schema.Literals(["enabled", "installed", "disabled"]),
  codexFoxDev: Schema.Literals(["installed", "disabled", "missing"]),
});
export type FoxdbDiagnostics = typeof FoxdbDiagnostics.Type;

export class FoxdbDiagnosticsError extends Schema.TaggedError<FoxdbDiagnosticsError>()(
  "FoxdbDiagnosticsError",
  { message: Schema.String },
) {}

const WsFoxdbDiagnosticsRpc = Rpc.make(WS_METHODS.foxdbDiagnostics, {
  payload: Schema.Struct({ projectId: ProjectId, threadId: Schema.optionalKey(ThreadId) }),
  success: FoxdbDiagnostics,
  error: Schema.Union([FoxdbDiagnosticsError, EnvironmentAuthorizationError]),
});

const WsFoxdbStatusRpc = Rpc.make(WS_METHODS.foxdbStatus, {
  payload: Schema.Struct({}),
  success: Schema.Struct({
    fox: Schema.Boolean,
    foxd: Schema.Boolean,
    storePath: Schema.optionalKey(Schema.String),
    version: Schema.optionalKey(FoxdbVersion),
    /** Absent on a server without a bundled foxdb. */
    selection: Schema.optionalKey(FoxdbSelection),
  }),
  error: EnvironmentAuthorizationError,
});

export class FoxdbUpdateError extends Schema.TaggedError<FoxdbUpdateError>()("FoxdbUpdateError", {
  message: Schema.String,
}) {}

const WsFoxdbUpdateRpc = Rpc.make(WS_METHODS.foxdbUpdate, {
  payload: Schema.Struct({}),
  success: Schema.Struct({ backup: Schema.optionalKey(Schema.String) }),
  error: Schema.Union([FoxdbUpdateError, EnvironmentAuthorizationError]),
});

export class FoxdbIndexProjectError extends Schema.TaggedError<FoxdbIndexProjectError>()(
  "FoxdbIndexProjectError",
  { message: Schema.String, cause: Schema.Defect() },
) {}

const WsFoxdbIndexProjectRpc = Rpc.make(WS_METHODS.foxdbIndexProject, {
  payload: Schema.Struct({ projectId: ProjectId }),
  success: Schema.Void,
  error: Schema.Union([FoxdbIndexProjectError, EnvironmentAuthorizationError]),
});

const WsProjectsCreateNewRpc = Rpc.make(WS_METHODS.projectsCreateNew, {
  payload: ProjectCreateNewInput,
  success: ProjectCreateNewResult,
  error: Schema.Union([
    ProjectCreateNewError,
    OrchestrationDispatchCommandError,
    EnvironmentAuthorizationError,
  ]),
});

const WsProjectsCreateFromThreadRpc = Rpc.make(WS_METHODS.projectsCreateFromThread, {
  payload: ProjectCreateFromThreadInput,
  success: ProjectCreateFromThreadResult,
  error: Schema.Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError]),
});

export const ThreadWorkspaceDestination = Schema.Union([
  Schema.Struct({ type: Schema.Literal("project"), projectId: ProjectId }),
  Schema.Struct({ type: Schema.Literal("scratch") }),
  Schema.Struct({ type: Schema.Literal("directory"), path: TrimmedNonEmptyString }),
  Schema.Struct({ type: Schema.Literal("project-directory"), path: TrimmedNonEmptyString }),
]);
export type ThreadWorkspaceDestination = typeof ThreadWorkspaceDestination.Type;

const WsThreadsMoveWorkspaceRpc = Rpc.make(WS_METHODS.threadsMoveWorkspace, {
  payload: Schema.Struct({
    threadId: ThreadId,
    target: ThreadWorkspaceDestination,
  }),
  success: Schema.Struct({ projectId: ProjectId, cwd: TrimmedNonEmptyString }),
  error: Schema.Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError]),
});

const WsShellOpenInEditorRpc = Rpc.make(WS_METHODS.shellOpenInEditor, {
  payload: LaunchEditorInput,
  error: Schema.Union([ExternalLauncherError, EnvironmentAuthorizationError]),
});

const WsFilesystemGetMetadataRpc = Rpc.make(WS_METHODS.filesystemGetMetadata, {
  payload: FilesystemGetMetadataInput,
  success: FilesystemGetMetadataResult,
  error: EnvironmentAuthorizationError,
});

const WsFilesystemBrowseRpc = Rpc.make(WS_METHODS.filesystemBrowse, {
  payload: FilesystemBrowseInput,
  success: FilesystemBrowseResult,
  error: Schema.Union([FilesystemBrowseError, EnvironmentAuthorizationError]),
});

const WsWorkspaceListFoldersRpc = Rpc.make(WS_METHODS.workspaceListFolders, {
  payload: WorkspaceListFoldersInput,
  success: WorkspaceListFoldersResult,
  error: Schema.Union([WorkspaceFoldersError, EnvironmentAuthorizationError]),
});

const WsWorkspaceScanFoldersRpc = Rpc.make(WS_METHODS.workspaceScanFolders, {
  payload: WorkspaceScanFoldersInput,
  success: WorkspaceScanFoldersResult,
  error: Schema.Union([WorkspaceFoldersError, EnvironmentAuthorizationError]),
});

const WsWorkspaceTaskFolderRpc = Rpc.make(WS_METHODS.workspaceTaskFolder, {
  payload: WorkspaceTaskFolderInput,
  success: WorkspaceTaskFolderResult,
  error: Schema.Union([TaskFolderError, EnvironmentAuthorizationError]),
});

const WsWorkspaceAddTaskFolderRepositoryRpc = Rpc.make(
  WS_METHODS.workspaceAddTaskFolderRepository,
  {
    payload: WorkspaceAddTaskFolderRepositoryInput,
    success: TaskFolder,
    error: Schema.Union([TaskFolderError, EnvironmentAuthorizationError]),
  },
);

const WsWorkspaceLayoutCommandsRpc = Rpc.make(WS_METHODS.workspaceLayoutCommands, {
  payload: WorkspaceLayoutCommandsInput,
  success: WorkspaceLayoutCommandsResult,
  error: Schema.Union([TaskFolderError, EnvironmentAuthorizationError]),
});

const WsWorkspaceApproveLayoutCommandsRpc = Rpc.make(WS_METHODS.workspaceApproveLayoutCommands, {
  payload: WorkspaceApproveLayoutCommandsInput,
  success: WorkspaceLayoutCommandsResult,
  error: Schema.Union([TaskFolderError, EnvironmentAuthorizationError]),
});

const WsAgentSessionsScanRpc = Rpc.make(WS_METHODS.agentSessionsScan, {
  payload: AgentSessionScanInput,
  success: AgentSessionScanResult,
  error: Schema.Union([AgentSessionScanError, EnvironmentAuthorizationError]),
});

const WsAgentSessionsImportPeriodRpc = Rpc.make(WS_METHODS.agentSessionsImportPeriod, {
  payload: AgentSessionPeriodImportInput,
  success: AgentSessionImportProgress,
  error: Schema.Union([
    AgentSessionImportProjectChangedError,
    AgentSessionImportProjectNotFoundError,
    AgentSessionScanError,
    ImportDiskFullError,
    EnvironmentAuthorizationError,
  ]),
  stream: true,
});

const WsWebChatsFindRpc = Rpc.make(WS_METHODS.webChatsFind, {
  payload: WebChatFindInput,
  success: WebChatFindResult,
  error: Schema.Union([AgentSessionScanError, EnvironmentAuthorizationError]),
});

const WsWebChatsImportRpc = Rpc.make(WS_METHODS.webChatsImport, {
  payload: WebChatImportInput,
  success: WebChatImportResult,
  error: Schema.Union([
    AgentSessionImportProjectNotFoundError,
    AgentSessionScanError,
    ImportDiskFullError,
    EnvironmentAuthorizationError,
  ]),
});

const WsAgentSessionsImportRpc = Rpc.make(WS_METHODS.agentSessionsImport, {
  payload: AgentSessionImportInput,
  success: AgentSessionImportResult,
  error: Schema.Union([
    AgentSessionImportProjectChangedError,
    AgentSessionImportProjectNotFoundError,
    AgentSessionScanError,
    EnvironmentAuthorizationError,
  ]),
});

const WsAssetsCreateUrlRpc = Rpc.make(WS_METHODS.assetsCreateUrl, {
  payload: AssetCreateUrlInput,
  success: AssetCreateUrlResult,
  error: Schema.Union([AssetAccessError, EnvironmentAuthorizationError]),
});

const WsAssetsPersistChatAttachmentsRpc = Rpc.make(WS_METHODS.assetsPersistChatAttachments, {
  payload: PersistChatAttachmentsInput,
  success: PersistChatAttachmentsResult,
  error: Schema.Union([PersistChatAttachmentsError, EnvironmentAuthorizationError]),
});

const WsAttachmentsCreateUploadUrlRpc = Rpc.make(WS_METHODS.attachmentsCreateUploadUrl, {
  payload: AttachmentCreateUploadUrlInput,
  success: AttachmentCreateUploadUrlResult,
  error: Schema.Union([AttachmentUploadSigningKeyError, EnvironmentAuthorizationError]),
});

const WsAttachmentsDeleteRpc = Rpc.make(WS_METHODS.attachmentsDelete, {
  payload: AttachmentDeleteInput,
  error: EnvironmentAuthorizationError,
});

const WsMcpAppsCallToolRpc = Rpc.make(WS_METHODS.mcpAppsCallTool, {
  payload: McpAppCallToolInput,
  success: McpAppCallToolResult,
  error: Schema.Union([McpAppRequestError, EnvironmentAuthorizationError]),
});

const WsMcpAppsToolInfoRpc = Rpc.make(WS_METHODS.mcpAppsToolInfo, {
  payload: McpAppToolInfoInput,
  success: McpAppToolInfo,
  error: Schema.Union([McpAppRequestError, EnvironmentAuthorizationError]),
});

const WsMcpAppsUpdateModelContextRpc = Rpc.make(WS_METHODS.mcpAppsUpdateModelContext, {
  payload: McpAppUpdateModelContextInput,
  error: Schema.Union([McpAppRequestError, EnvironmentAuthorizationError]),
});

const WsMcpAppsReadResourceRpc = Rpc.make(WS_METHODS.mcpAppsReadResource, {
  payload: McpAppReadResourceInput,
  success: McpAppReadResourceResult,
  error: Schema.Union([McpAppRequestError, EnvironmentAuthorizationError]),
});

const WsProviderUploadFeedbackRpc = Rpc.make(WS_METHODS.providerUploadFeedback, {
  payload: ProviderUploadFeedbackInput,
  success: ProviderUploadFeedbackResult,
  error: Schema.Union([ProviderUploadFeedbackError, EnvironmentAuthorizationError]),
});

const WsProviderMcpSignInStartRpc = Rpc.make(WS_METHODS.providerMcpSignInStart, {
  payload: ProviderMcpSignInStartInput,
  success: ProviderMcpSignInStartResult,
  error: Schema.Union([ProviderMcpSignInError, EnvironmentAuthorizationError]),
});

const WsProviderMcpSignInCompleteRpc = Rpc.make(WS_METHODS.providerMcpSignInComplete, {
  payload: ProviderMcpSignInCompleteInput,
  success: ProviderMcpSignInCompleteResult,
  error: Schema.Union([ProviderMcpSignInError, EnvironmentAuthorizationError]),
});

const WsMcpGatewayServersRpc = Rpc.make(WS_METHODS.mcpGatewayServers, {
  payload: McpGatewayServersInput,
  success: McpGatewayServers,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});

const WsMcpServerIconsRpc = Rpc.make(WS_METHODS.mcpServerIcons, {
  payload: Schema.Struct({}),
  success: McpServerIcons,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});

const WsMcpGatewaySignInStartRpc = Rpc.make(WS_METHODS.mcpGatewaySignInStart, {
  payload: McpGatewayServerInput,
  success: McpGatewaySignInStartResult,
  error: Schema.Union([ProviderMcpSignInError, EnvironmentAuthorizationError]),
});

const WsMcpGatewaySignInCompleteRpc = Rpc.make(WS_METHODS.mcpGatewaySignInComplete, {
  payload: McpGatewaySignInCompleteInput,
  success: ProviderMcpSignInCompleteResult,
  error: Schema.Union([ProviderMcpSignInError, EnvironmentAuthorizationError]),
});

const WsMcpGatewaySignOutRpc = Rpc.make(WS_METHODS.mcpGatewaySignOut, {
  payload: McpGatewaySignOutInput,
  success: Schema.Void,
  error: Schema.Union([ProviderMcpSignInError, EnvironmentAuthorizationError]),
});

const WsSubscribeVcsBranchRpc = Rpc.make(WS_METHODS.subscribeVcsBranch, {
  payload: VcsStatusInput,
  success: VcsBranchStatus,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsVcsRefreshBranchRpc = Rpc.make(WS_METHODS.vcsRefreshBranch, {
  payload: VcsStatusInput,
  success: Schema.Void,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsSubscribeVcsStatusRpc = Rpc.make(WS_METHODS.subscribeVcsStatus, {
  payload: VcsStatusSubscriptionInput,
  success: VcsStatusStreamEvent,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsVcsPullRpc = Rpc.make(WS_METHODS.vcsPull, {
  payload: VcsPullInput,
  success: VcsPullResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsRefreshStatusRpc = Rpc.make(WS_METHODS.vcsRefreshStatus, {
  payload: Schema.Struct({
    ...VcsStatusInput.fields,
    localOnly: Schema.optional(Schema.Boolean),
    /** Omit the full status body when updates already arrive over `subscribeVcsStatus`. */
    omitResult: Schema.optional(Schema.Boolean),
  }),
  success: VcsRefreshStatusResponse,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsSubscribeWorktreeSetupRpc = Rpc.make(WS_METHODS.subscribeWorktreeSetup, {
  payload: WorktreeSetupSubscribeInput,
  success: WorktreeSetupStreamEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsWorktreeSetupCancelRpc = Rpc.make(WS_METHODS.worktreeSetupCancel, {
  payload: WorktreeSetupCancelInput,
  success: WorktreeSetupCancelResult,
  error: EnvironmentAuthorizationError,
});

const WsGitIndexStateRpc = Rpc.make(WS_METHODS.gitIndexState, {
  payload: GitIndexInput,
  success: GitIndexState,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsGitEditIndexRpc = Rpc.make(WS_METHODS.gitEditIndex, {
  payload: GitIndexEditInput,
  success: Schema.Void,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsGitCommitIndexRpc = Rpc.make(WS_METHODS.gitCommitIndex, {
  payload: GitIndexCommitInput,
  success: Schema.Void,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsGitAddToProjectRpc = Rpc.make(WS_METHODS.gitAddToProject, {
  payload: GitAddToProjectInput,
  success: GitAddToProjectResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsGitUndoAddToProjectRpc = Rpc.make(WS_METHODS.gitUndoAddToProject, {
  payload: GitUndoAddToProjectInput,
  success: Schema.Void,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsGitCleanUpRpc = Rpc.make(WS_METHODS.gitCleanUp, {
  payload: GitCleanUpInput,
  success: GitCleanUpResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsGitUndoCleanUpRpc = Rpc.make(WS_METHODS.gitUndoCleanUp, {
  payload: GitUndoCleanUpInput,
  success: Schema.Void,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsGitDiscardRpc = Rpc.make(WS_METHODS.gitDiscard, {
  payload: GitDiscardInput,
  success: GitDiscardResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsGitUndoDiscardRpc = Rpc.make(WS_METHODS.gitUndoDiscard, {
  payload: GitUndoDiscardInput,
  success: Schema.Void,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsWorktreeSetupCopyFilesRpc = Rpc.make(WS_METHODS.worktreeSetupCopyFiles, {
  payload: WorktreeSetupCopyFilesInput,
  success: WorktreeSetupCopyFilesResult,
  error: Schema.Union([WorktreeSetupCopyFilesError, EnvironmentAuthorizationError]),
});

const WsGitRunStackedActionRpc = Rpc.make(WS_METHODS.gitRunStackedAction, {
  payload: GitRunStackedActionInput,
  success: GitActionProgressEvent,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsGitResolvePullRequestRpc = Rpc.make(WS_METHODS.gitResolvePullRequest, {
  payload: GitPullRequestRefInput,
  success: GitResolvePullRequestResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsGitPreparePullRequestThreadRpc = Rpc.make(WS_METHODS.gitPreparePullRequestThread, {
  payload: GitPreparePullRequestThreadInput,
  success: GitPreparePullRequestThreadResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsVcsListRefsRpc = Rpc.make(WS_METHODS.vcsListRefs, {
  payload: VcsListRefsInput,
  success: VcsListRefsResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsCreateWorktreeRpc = Rpc.make(WS_METHODS.vcsCreateWorktree, {
  // Worktrees use the managed folder; required null path preserves compatibility with older servers.
  payload: Schema.Struct({ ...VcsCreateWorktreeInput.fields, path: Schema.Null }),
  success: VcsCreateWorktreeResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsRemoveWorktreeRpc = Rpc.make(WS_METHODS.vcsRemoveWorktree, {
  payload: VcsRemoveWorktreeInput,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsCheckWorktreeRemovalRpc = Rpc.make(WS_METHODS.vcsCheckWorktreeRemoval, {
  payload: VcsCheckWorktreeRemovalInput,
  success: VcsWorktreeLoss,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsCreateRefRpc = Rpc.make(WS_METHODS.vcsCreateRef, {
  payload: VcsCreateRefInput,
  success: VcsCreateRefResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsSwitchRefRpc = Rpc.make(WS_METHODS.vcsSwitchRef, {
  payload: VcsSwitchRefInput,
  success: VcsSwitchRefResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsInitRpc = Rpc.make(WS_METHODS.vcsInit, {
  payload: VcsInitInput,
  error: Schema.Union([VcsError, EnvironmentAuthorizationError]),
});

const WsReviewGetBranchCommitsRpc = Rpc.make(WS_METHODS.reviewGetBranchCommits, {
  payload: ReviewBranchCommitsInput,
  success: ReviewBranchCommitsResult,
  error: Schema.Union([ReviewDiffPreviewError, EnvironmentAuthorizationError]),
});

const WsReviewGetDiffPreviewRpc = Rpc.make(WS_METHODS.reviewGetDiffPreview, {
  payload: ReviewDiffPreviewInput,
  success: ReviewDiffPreviewResult,
  error: Schema.Union([ReviewDiffPreviewError, EnvironmentAuthorizationError]),
});

const WsReviewGetDiffFileContentsRpc = Rpc.make(WS_METHODS.reviewGetDiffFileContents, {
  payload: ReviewDiffFileContentsInput,
  success: ReviewDiffFileContentsResult,
  error: Schema.Union([ReviewDiffPreviewError, EnvironmentAuthorizationError]),
});

const WsReviewGetOrderRpc = Rpc.make(WS_METHODS.reviewGetOrder, {
  payload: ReviewOrderInput,
  success: ReviewOrderResult,
  error: Schema.Union([ReviewOrderError, EnvironmentAuthorizationError]),
});

const WsReviewMarkPartsRpc = Rpc.make(WS_METHODS.reviewMarkParts, {
  payload: ReviewMarkPartsInput,
  error: Schema.Union([ReviewPartError, EnvironmentAuthorizationError]),
});

const WsReviewUndoPartRpc = Rpc.make(WS_METHODS.reviewUndoPart, {
  payload: ReviewUndoPartInput,
  success: ReviewUndoPartResult,
  error: Schema.Union([ReviewOrderError, EnvironmentAuthorizationError]),
});

const WsReviewRedoPartRpc = Rpc.make(WS_METHODS.reviewRedoPart, {
  payload: ReviewRedoPartInput,
  error: Schema.Union([ReviewPartError, EnvironmentAuthorizationError]),
});

const WsTerminalOpenRpc = Rpc.make(WS_METHODS.terminalOpen, {
  payload: TerminalOpenInput,
  success: TerminalSessionSnapshot,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalAttachRpc = Rpc.make(WS_METHODS.terminalAttach, {
  payload: TerminalAttachInput,
  success: TerminalAttachStreamEvent,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsTerminalInspectTabRpc = Rpc.make(WS_METHODS.terminalInspectTab, {
  payload: TerminalInspectTabInput,
  success: TerminalTabInfo,
  error: EnvironmentAuthorizationError,
});

const WsTerminalObserveRpc = Rpc.make(WS_METHODS.terminalObserve, {
  payload: TerminalObserveInput,
  success: TerminalAttachStreamEvent,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsTerminalWriteRpc = Rpc.make(WS_METHODS.terminalWrite, {
  payload: TerminalWriteInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalResizeRpc = Rpc.make(WS_METHODS.terminalResize, {
  payload: TerminalResizeInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalClearRpc = Rpc.make(WS_METHODS.terminalClear, {
  payload: TerminalClearInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalRenameRpc = Rpc.make(WS_METHODS.terminalRename, {
  payload: TerminalRenameInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalInterruptedCommandRpc = Rpc.make(WS_METHODS.terminalInterruptedCommand, {
  payload: TerminalInterruptedCommandInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalCloseRpc = Rpc.make(WS_METHODS.terminalClose, {
  payload: TerminalCloseInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalContinueThreadRpc = Rpc.make(WS_METHODS.terminalContinueThread, {
  payload: TerminalContinueThreadInput,
  success: TerminalSessionSnapshot,
  error: Schema.Union([ThreadTerminalUnavailableError, EnvironmentAuthorizationError]),
});

const WsTerminalReturnThreadRpc = Rpc.make(WS_METHODS.terminalReturnThread, {
  payload: TerminalReturnThreadInput,
  error: Schema.Union([ThreadTerminalUnavailableError, EnvironmentAuthorizationError]),
});

const WsTerminalAdoptNativeRpc = Rpc.make(WS_METHODS.terminalAdoptNative, {
  payload: TerminalAdoptNativeInput,
  success: Schema.Struct({ threadId: ThreadId }),
  error: Schema.Union([ThreadTerminalUnavailableError, EnvironmentAuthorizationError]),
});
const WsPreviewOpenRpc = Rpc.make(WS_METHODS.previewOpen, {
  payload: PreviewOpenInput,
  success: PreviewSessionSnapshot,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewResizeRpc = Rpc.make(WS_METHODS.previewResize, {
  payload: PreviewResizeInput,
  success: PreviewSessionSnapshot,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewAdjustRpc = Rpc.make(WS_METHODS.previewAdjust, {
  payload: PreviewAdjustInput,
  success: PreviewSessionSnapshot,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewCloseRpc = Rpc.make(WS_METHODS.previewClose, {
  payload: PreviewCloseInput,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPageChangesSubscribeRpc = Rpc.make(WS_METHODS.pageChangesSubscribe, {
  payload: Schema.Struct({ threadId: ThreadId }),
  success: PageChangesSnapshot,
  error: Schema.Union([PageChangesError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsPageChangesCompareRpc = Rpc.make(WS_METHODS.pageChangesCompare, {
  payload: PageChangesCompareInput,
  success: PageChangesRun,
  error: Schema.Union([PageChangesError, EnvironmentAuthorizationError]),
});

const WsPreviewListRpc = Rpc.make(WS_METHODS.previewList, {
  payload: PreviewListInput,
  success: PreviewListResult,
  error: EnvironmentAuthorizationError,
});

const WsPreviewClearProfileRpc = Rpc.make(WS_METHODS.previewClearProfile, {
  payload: PreviewClearProfileInput,
  error: Schema.Union([PreviewClearProfileError, EnvironmentAuthorizationError]),
});

const WsPreviewReportProfilesRpc = Rpc.make(WS_METHODS.previewReportProfiles, {
  payload: PreviewReportProfilesInput,
  error: EnvironmentAuthorizationError,
});

const WsPreviewReportStatusRpc = Rpc.make(WS_METHODS.previewReportStatus, {
  payload: PreviewReportStatusInput,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsSubscribePreviewEventsRpc = Rpc.make(WS_METHODS.subscribePreviewEvents, {
  payload: Schema.Struct({}),
  success: PreviewEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsSubscribeHtmlPreviewThemeRpc = Rpc.make(WS_METHODS.subscribeHtmlPreviewTheme, {
  payload: Schema.Struct({ threadId: ThreadId, theme: HtmlPreviewTheme }),
  success: Schema.Literal(true),
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsPreviewStopLocalServerRpc = Rpc.make(WS_METHODS.previewStopLocalServer, {
  payload: PreviewStopLocalServerInput,
  error: Schema.Union([PreviewStopLocalServerError, EnvironmentAuthorizationError]),
});

const WsSubscribeDiscoveredLocalServersRpc = Rpc.make(WS_METHODS.subscribeDiscoveredLocalServers, {
  payload: Schema.Struct({
    configuredUrls: Schema.optional(ConfiguredLocalServerUrls),
  }),
  success: DiscoveredLocalServerList,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsDeviceTestHostRpc = Rpc.make(WS_METHODS.deviceTestHost, {
  payload: SshDeviceHostConfig,
  success: DeviceHostSummary,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceEasAccountRpc = Rpc.make(WS_METHODS.deviceEasAccount, {
  payload: DeviceEasAccountInput,
  success: DeviceEasAccount,
  error: Schema.Union([DeviceEasAccountError, EnvironmentAuthorizationError]),
});

const WsDeviceSimlockIdentityRpc = Rpc.make(WS_METHODS.deviceSimlockIdentity, {
  payload: DeviceSimlockIdentityInput,
  success: DeviceSimlockIdentity,
  error: Schema.Union([DeviceSimlockIdentityError, EnvironmentAuthorizationError]),
});

const WsDeviceListRpc = Rpc.make(WS_METHODS.deviceList, {
  payload: DeviceListInput,
  success: DeviceServiceState,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDecisionStatusRpc = Rpc.make(WS_METHODS.decisionStatus, {
  payload: Schema.Struct({}),
  success: DecisionStatus,
  error: Schema.Union([DecisionSettingsError, EnvironmentAuthorizationError]),
});
const WsDecisionActionRpc = Rpc.make(WS_METHODS.decisionAction, {
  payload: DecisionAction,
  success: DecisionStatus,
  error: Schema.Union([DecisionSettingsError, EnvironmentAuthorizationError]),
});

const WsComputerControlStatusRpc = Rpc.make(WS_METHODS.computerControlStatus, {
  payload: Schema.Struct({}),
  success: ComputerControlStatus,
  error: Schema.Union([ComputerControlError, EnvironmentAuthorizationError]),
});

const WsComputerControlRequestPermissionRpc = Rpc.make(
  WS_METHODS.computerControlRequestPermission,
  {
    payload: ComputerPermissionInput,
    success: ComputerControlStatus,
    error: Schema.Union([ComputerControlError, EnvironmentAuthorizationError]),
  },
);

const WsComputerControlStopRpc = Rpc.make(WS_METHODS.computerControlStop, {
  payload: Schema.Struct({}),
  success: ComputerControlStatus,
  error: Schema.Union([ComputerControlError, EnvironmentAuthorizationError]),
});

const WsComputerControlTurnOnRpc = Rpc.make(WS_METHODS.computerControlTurnOn, {
  payload: Schema.Struct({}),
  success: ComputerControlStatus,
  error: Schema.Union([ComputerControlError, EnvironmentAuthorizationError]),
});

const WsComputerControlTestRpc = Rpc.make(WS_METHODS.computerControlTest, {
  payload: Schema.Struct({}),
  success: ComputerControlTestResult,
  error: Schema.Union([ComputerControlError, EnvironmentAuthorizationError]),
});

const WsPhoneAlertsStatusRpc = Rpc.make(WS_METHODS.phoneAlertsStatus, {
  payload: Schema.Struct({}),
  success: PhoneAlertStatus,
  error: Schema.Union([PhoneAlertError, EnvironmentAuthorizationError]),
});

const WsPhoneAlertsAddressRpc = Rpc.make(WS_METHODS.phoneAlertsAddress, {
  payload: Schema.Struct({}),
  success: PhoneAlertAddress,
  error: EnvironmentAuthorizationError,
});

/** Runs until signed in or given up. Ending the subscription cancels it. */
const WsPhoneAlertsTailscaleSignInRpc = Rpc.make(WS_METHODS.phoneAlertsTailscaleSignIn, {
  payload: Schema.Struct({}),
  success: TailscaleSignIn,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsPhoneAlertsTurnOnRpc = Rpc.make(WS_METHODS.phoneAlertsTurnOn, {
  payload: PhoneAlertTurnOnInput,
  success: PhoneAlertTurnOnResult,
  error: Schema.Union([PhoneAlertError, EnvironmentAuthorizationError]),
});

const WsPhoneAlertsRemoveRpc = Rpc.make(WS_METHODS.phoneAlertsRemove, {
  payload: PhoneAlertPhoneInput,
  success: PhoneAlertStatus,
  error: Schema.Union([PhoneAlertError, EnvironmentAuthorizationError]),
});

const WsPhoneAlertsSetOptionsRpc = Rpc.make(WS_METHODS.phoneAlertsSetOptions, {
  payload: PhoneAlertOptions,
  success: PhoneAlertStatus,
  error: Schema.Union([PhoneAlertError, EnvironmentAuthorizationError]),
});

const WsPhoneAlertsTestRpc = Rpc.make(WS_METHODS.phoneAlertsTest, {
  payload: PhoneAlertPhoneInput,
  success: PhoneAlertSendResult,
  error: Schema.Union([PhoneAlertError, EnvironmentAuthorizationError]),
});

const WsSavedSkillsListRpc = Rpc.make(WS_METHODS.savedSkillsList, {
  payload: Schema.Struct({}),
  success: Schema.Array(SavedSkill),
  error: Schema.Union([SavedSkillError, EnvironmentAuthorizationError]),
});

/** Has the chat's own agent write a skill from the chat. Saves nothing. */
const WsSavedSkillsDraftRpc = Rpc.make(WS_METHODS.savedSkillsDraft, {
  payload: SavedSkillDraftInput,
  success: SavedSkillDraft,
  error: Schema.Union([SavedSkillError, EnvironmentAuthorizationError]),
});

const WsSavedSkillsSaveRpc = Rpc.make(WS_METHODS.savedSkillsSave, {
  payload: SavedSkillSaveInput,
  success: SavedSkillSaveResult,
  error: Schema.Union([SavedSkillError, EnvironmentAuthorizationError]),
});

const WsSavedSkillsRemoveRpc = Rpc.make(WS_METHODS.savedSkillsRemove, {
  payload: SavedSkillRemoveInput,
  error: Schema.Union([SavedSkillError, EnvironmentAuthorizationError]),
});

const WsSavedPromptsListRpc = Rpc.make(WS_METHODS.savedPromptsList, {
  payload: SavedPromptsListInput,
  success: Schema.Array(SavedPrompt),
  error: Schema.Union([SavedPromptError, EnvironmentAuthorizationError]),
});

const WsSavedPromptsSaveRpc = Rpc.make(WS_METHODS.savedPromptsSave, {
  payload: SavedPromptSaveInput,
  success: SavedPromptSaveResult,
  error: Schema.Union([SavedPromptError, EnvironmentAuthorizationError]),
});

const WsSavedPromptsRemoveRpc = Rpc.make(WS_METHODS.savedPromptsRemove, {
  payload: SavedPromptRemoveInput,
  error: Schema.Union([SavedPromptError, EnvironmentAuthorizationError]),
});

const WsTaughtTasksSubscribeRpc = Rpc.make(WS_METHODS.taughtTasksSubscribe, {
  payload: Schema.Struct({}),
  success: TaughtTasksState,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsTaughtTasksRecordRpc = Rpc.make(WS_METHODS.taughtTasksRecord, {
  payload: TaughtTasksRecordInput,
  error: Schema.Union([TaughtTaskError, ComputerControlError, EnvironmentAuthorizationError]),
});

const WsTaughtTasksSaveRpc = Rpc.make(WS_METHODS.taughtTasksSave, {
  payload: TaughtTasksSaveInput,
  success: SavedSkillSaveResult,
  error: Schema.Union([SavedSkillError, EnvironmentAuthorizationError]),
});

const WsTaughtTasksRunRpc = Rpc.make(WS_METHODS.taughtTasksRun, {
  payload: TaughtTasksRunInput,
  success: TaskRun,
  error: Schema.Union([TaughtTaskError, ComputerControlError, EnvironmentAuthorizationError]),
});

const WsTaughtTasksAnswerRpc = Rpc.make(WS_METHODS.taughtTasksAnswer, {
  payload: TaughtTasksAnswerInput,
  error: Schema.Union([TaughtTaskError, EnvironmentAuthorizationError]),
});

const WsSkillLearningViewRpc = Rpc.make(WS_METHODS.skillLearningView, {
  payload: Schema.Struct({}),
  success: SkillImprovementView,
  error: Schema.Union([SavedSkillError, EnvironmentAuthorizationError]),
});

const WsSkillLearningSetModeRpc = Rpc.make(WS_METHODS.skillLearningSetMode, {
  payload: Schema.Struct({ mode: SkillImprovementMode }),
  error: Schema.Union([SavedSkillError, EnvironmentAuthorizationError]),
});

const WsSkillLearningActRpc = Rpc.make(WS_METHODS.skillLearningAct, {
  payload: SkillImprovementAction,
  error: Schema.Union([SavedSkillError, EnvironmentAuthorizationError]),
});

const WsSkillLearningSuggestionRpc = Rpc.make(WS_METHODS.skillLearningSuggestion, {
  payload: Schema.Struct({ projectId: ProjectId }),
  success: Schema.NullOr(ModelSelection),
  error: EnvironmentAuthorizationError,
});

/** Asks the person in the desktop app; refused for every client but that app itself. */
const WsSuperAgentTurnOnRpc = Rpc.make(WS_METHODS.superAgentTurnOn, {
  payload: Schema.Struct({}),
  success: SuperAgentStatus,
  error: Schema.Union([SuperAgentError, EnvironmentAuthorizationError]),
});

const WsSuperAgentTurnOffRpc = Rpc.make(WS_METHODS.superAgentTurnOff, {
  payload: Schema.Struct({}),
  success: SuperAgentStatus,
  error: EnvironmentAuthorizationError,
});

const WsDeviceConfigureRpc = Rpc.make(WS_METHODS.deviceConfigure, {
  payload: DeviceConfigureInput,
  success: DeviceServiceState,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceOpenRpc = Rpc.make(WS_METHODS.deviceOpen, {
  payload: DeviceOpenInput,
  success: DeviceSession,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceCloseRpc = Rpc.make(WS_METHODS.deviceClose, {
  payload: DeviceCloseInput,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceShutdownRpc = Rpc.make(WS_METHODS.deviceShutdown, {
  payload: DeviceShutdownInput,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceDetailRpc = Rpc.make(WS_METHODS.deviceDetail, {
  payload: DeviceDetailInput,
  success: DeviceDetail,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceActionRpc = Rpc.make(WS_METHODS.deviceAction, {
  payload: DeviceActionInput,
  success: DeviceDetail,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsSubscribeDeviceStateRpc = Rpc.make(WS_METHODS.subscribeDeviceState, {
  payload: Schema.Struct({}),
  success: DeviceServiceState,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsOrchestrationV2DispatchCommandRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, {
  payload: OrchestrationV2RpcSchemas.dispatchCommand.input,
  success: OrchestrationV2RpcSchemas.dispatchCommand.output,
  error: Schema.Union([OrchestrationV2DispatchCommandError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetTurnDiffRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.getTurnDiff, {
  payload: OrchestrationV2RpcSchemas.getTurnDiff.input,
  success: OrchestrationV2RpcSchemas.getTurnDiff.output,
  error: Schema.Union([OrchestrationGetTurnDiffError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetFullThreadDiffRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff,
  {
    payload: OrchestrationV2RpcSchemas.getFullThreadDiff.input,
    success: OrchestrationV2RpcSchemas.getFullThreadDiff.output,
    error: Schema.Union([OrchestrationGetFullThreadDiffError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2SearchThreadRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.searchThread, {
  payload: OrchestrationV2SearchThreadInput,
  success: OrchestrationV2SearchThreadResult,
  error: Schema.Union([OrchestrationV2SearchThreadError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2SearchThreadStreamRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.searchThreadStream,
  {
    payload: OrchestrationV2SearchThreadInput,
    success: OrchestrationV2SearchThreadResult,
    error: Schema.Union([OrchestrationV2SearchThreadError, EnvironmentAuthorizationError]),
    stream: true,
  },
);

const WsOrchestrationV2SearchThreadsRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.searchThreads, {
  payload: OrchestrationV2SearchThreadsInput,
  success: OrchestrationV2SearchThreadsResult,
  error: Schema.Union([OrchestrationSearchThreadsError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetArchivedShellSnapshotRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot,
  {
    payload: OrchestrationV2RpcSchemas.getArchivedShellSnapshot.input,
    success: OrchestrationV2RpcSchemas.getArchivedShellSnapshot.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetThreadFamilyRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.getThreadFamily, {
  payload: OrchestrationV2RpcSchemas.getThreadFamily.input,
  success: OrchestrationV2RpcSchemas.getThreadFamily.output,
  error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetThreadTitlesRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.getThreadTitles, {
  payload: OrchestrationV2RpcSchemas.getThreadTitles.input,
  success: OrchestrationV2RpcSchemas.getThreadTitles.output,
  error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetThreadLinkMetadataRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getThreadLinkMetadata,
  {
    payload: OrchestrationV2RpcSchemas.getThreadLinkMetadata.input,
    success: OrchestrationV2RpcSchemas.getThreadLinkMetadata.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetWorktreeThreadIdsRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getWorktreeThreadIds,
  {
    payload: OrchestrationV2RpcSchemas.getWorktreeThreadIds.input,
    success: OrchestrationV2RpcSchemas.getWorktreeThreadIds.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetOlderSettledThreadsRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getOlderSettledThreads,
  {
    payload: OrchestrationV2RpcSchemas.getOlderSettledThreads.input,
    success: OrchestrationV2RpcSchemas.getOlderSettledThreads.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetThreadProjectionRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getThreadProjection,
  {
    payload: OrchestrationV2RpcSchemas.getThreadProjection.input,
    success: OrchestrationV2RpcSchemas.getThreadProjection.output,
    error: Schema.Union([OrchestrationV2GetThreadProjectionError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2StopWorkflowRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.stopWorkflow, {
  payload: OrchestrationV2RpcSchemas.stopWorkflow.input,
  success: OrchestrationV2RpcSchemas.stopWorkflow.output,
  error: Schema.Union([OrchestrationV2StopWorkflowError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2ForceStopThreadRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.forceStopThread, {
  payload: OrchestrationV2RpcSchemas.forceStopThread.input,
  success: OrchestrationV2RpcSchemas.forceStopThread.output,
  error: Schema.Union([OrchestrationV2ForceStopThreadError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetWorkflowScriptRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getWorkflowScript,
  {
    payload: OrchestrationV2RpcSchemas.getWorkflowScript.input,
    success: OrchestrationV2RpcSchemas.getWorkflowScript.output,
    error: Schema.Union([OrchestrationGetWorkflowScriptError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetNativeChildWorkRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getNativeChildWork,
  {
    payload: OrchestrationV2RpcSchemas.getNativeChildWork.input,
    success: OrchestrationV2RpcSchemas.getNativeChildWork.output,
    error: Schema.Union([OrchestrationV2GetNativeChildWorkError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetTurnItemRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.getTurnItem, {
  payload: OrchestrationV2RpcSchemas.getTurnItem.input,
  success: OrchestrationV2RpcSchemas.getTurnItem.output,
  error: Schema.Union([OrchestrationV2GetThreadProjectionError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2LaunchThreadRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.launchThread, {
  payload: OrchestrationV2RpcSchemas.launchThread.input,
  success: OrchestrationV2RpcSchemas.launchThread.output,
  error: Schema.Union([OrchestrationV2ThreadLaunchError, EnvironmentAuthorizationError]),
});

export const WsOrchestrationV2SubscribeShellRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.subscribeShell,
  {
    payload: OrchestrationV2RpcSchemas.subscribeShell.input,
    success: OrchestrationV2RpcSchemas.subscribeShell.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
    stream: true,
  },
);

const WsOrchestrationV2SubscribeThreadRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.subscribeThread, {
  payload: OrchestrationV2RpcSchemas.subscribeThread.input,
  success: OrchestrationV2RpcSchemas.subscribeThread.output,
  error: Schema.Union([OrchestrationV2GetThreadProjectionError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsOrchestrationV2SubscribeCommandOutputRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput,
  {
    payload: OrchestrationV2RpcSchemas.subscribeCommandOutput.input,
    success: OrchestrationV2RpcSchemas.subscribeCommandOutput.output,
    error: Schema.Union([OrchestrationV2CommandOutputError, EnvironmentAuthorizationError]),
    stream: true,
  },
);

const WsOrchestrationV2SubscribeActivityLinesRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.subscribeActivityLines,
  {
    payload: OrchestrationV2RpcSchemas.subscribeActivityLines.input,
    success: OrchestrationV2RpcSchemas.subscribeActivityLines.output,
    error: EnvironmentAuthorizationError,
    stream: true,
  },
);

const RunStepsRpcError = Schema.Union([RunStepsError, EnvironmentAuthorizationError]);
const WsRunStepsSubscribeRpc = Rpc.make(WS_METHODS.runStepsSubscribe, {
  payload: RunStepsTarget,
  success: RunStepList,
  error: RunStepsRpcError,
  stream: true,
});
const WsRunStepsDiffRpc = Rpc.make(WS_METHODS.runStepsDiff, {
  payload: RunStepDiffInput,
  success: RunStepDiff,
  error: RunStepsRpcError,
});
const WsRunStepsFileRpc = Rpc.make(WS_METHODS.runStepsFile, {
  payload: RunStepFileInput,
  success: RunStepFile,
  error: RunStepsRpcError,
});
const WsRunStepsBranchRpc = Rpc.make(WS_METHODS.runStepsBranch, {
  payload: RunStepBranchInput,
  success: RunStepBranchResult,
  error: RunStepsRpcError,
});
const WsRunStepsSearchStartRpc = Rpc.make(WS_METHODS.runStepsSearchStart, {
  payload: RunStepSearchInput,
  success: RunStepSearch,
  error: RunStepsRpcError,
});
const WsRunStepsSearchStopRpc = Rpc.make(WS_METHODS.runStepsSearchStop, {
  payload: RunStepsTarget,
  success: Schema.Void,
  error: RunStepsRpcError,
});
const WsRunStepsSearchSubscribeRpc = Rpc.make(WS_METHODS.runStepsSearchSubscribe, {
  payload: RunStepsTarget,
  success: Schema.NullOr(RunStepSearch),
  error: RunStepsRpcError,
  stream: true,
});

const HomeRpcError = Schema.Union([HomeFailure, EnvironmentAuthorizationError]);
const WsHomeStatusRpc = Rpc.make(WS_METHODS.homeStatus, {
  payload: HomeThreadInput,
  success: HomeStatus,
  error: HomeRpcError,
});
const WsHomeAddRpc = Rpc.make(WS_METHODS.homeAdd, {
  payload: HomeAddInput,
  success: HomeStatus,
  error: HomeRpcError,
});
const WsHomeUndoRpc = Rpc.make(WS_METHODS.homeUndo, {
  payload: HomeUndoInput,
  success: HomeStatus,
  error: HomeRpcError,
});
const WsHomeFitRpc = Rpc.make(WS_METHODS.homeFit, {
  payload: HomeThreadInput,
  success: HomeStatus,
  error: HomeRpcError,
});
const WsHomeRemoveCopyRpc = Rpc.make(WS_METHODS.homeRemoveCopy, {
  payload: HomeRemoveCopyInput,
  success: HomeStatus,
  error: HomeRpcError,
});
const WsHomeFolderRpc = Rpc.make(WS_METHODS.homeFolder, {
  payload: HomeFolderInput,
  success: HomeFolder,
  error: HomeRpcError,
});
const WsHomeChatChangesRpc = Rpc.make(WS_METHODS.homeChatChanges, {
  payload: HomeChatChangesInput,
  success: HomeChatChanges,
  error: HomeRpcError,
});

const SwarmRpcError = Schema.Union([OrchestratorMcpFailure, EnvironmentAuthorizationError]);
const SwarmTarget = {
  swarmId: Schema.optionalKey(TrimmedNonEmptyString),
  workerId: Schema.optionalKey(TrimmedNonEmptyString),
};
const PlanRpcError = Schema.Union([PlanError, EnvironmentAuthorizationError]);
const WsPlanActionRpc = Rpc.make(WS_METHODS.planAction, {
  payload: PlanAction,
  success: Schema.NullOr(Plan),
  error: PlanRpcError,
});
const WsPlanAccessRpc = Rpc.make(WS_METHODS.planAccess, {
  payload: PlanAccess,
  error: PlanRpcError,
});
const WsPlanSubscribeRpc = Rpc.make(WS_METHODS.planSubscribe, {
  payload: PlanSubscribe,
  success: PlanList,
  error: PlanRpcError,
  stream: true,
});
const GoalRpcError = Schema.Union([GoalError, EnvironmentAuthorizationError]);
const WsGoalProposeRpc = Rpc.make(WS_METHODS.goalPropose, {
  payload: Schema.Struct({ projectId: ProjectId, threadId: Schema.optionalKey(ThreadId) }),
  success: GoalProposal,
  error: GoalRpcError,
});
const WsGoalStartRpc = Rpc.make(WS_METHODS.goalStart, {
  payload: GoalStart,
  success: Goal,
  error: GoalRpcError,
});
const WsGoalActionRpc = Rpc.make(WS_METHODS.goalAction, {
  payload: GoalAction,
  success: Goal,
  error: GoalRpcError,
});
const WsGoalSubscribeRpc = Rpc.make(WS_METHODS.goalSubscribe, {
  payload: Schema.Struct({ threadId: Schema.optionalKey(ThreadId) }),
  success: GoalList,
  error: GoalRpcError,
  stream: true,
});

const WsSwarmSubscribeRpc = Rpc.make(WS_METHODS.swarmSubscribe, {
  payload: Schema.Struct({
    threadId: Schema.optionalKey(ThreadId),
    racesOnly: Schema.optionalKey(Schema.Boolean),
    raceStatusesOnly: Schema.optionalKey(Schema.Boolean),
    clashesOnly: Schema.optionalKey(Schema.Boolean),
    includeActivity: Schema.optionalKey(Schema.Boolean),
  }),
  success: SwarmListResult,
  error: SwarmRpcError,
  stream: true,
});
const WsSwarmStartRpc = Rpc.make(WS_METHODS.swarmStart, {
  payload: Schema.Struct({
    leadThreadId: ThreadId,
    title: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
    tasks: Schema.Array(SwarmTask).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(MAX_SWARM_WORKERS),
    ),
  }),
  success: Swarm,
  error: SwarmRpcError,
});
const WsRaceStartRpc = Rpc.make(WS_METHODS.raceStart, {
  payload: RaceStart,
  success: Swarm,
  error: SwarmRpcError,
});
const WsRaceActionRpc = Rpc.make(WS_METHODS.raceAction, {
  payload: RaceAction,
  success: RaceActionResult,
  error: SwarmRpcError,
});
const WsSwarmSendRpc = Rpc.make(WS_METHODS.swarmSend, {
  payload: Schema.Struct({
    ...SwarmTarget,
    message: TrimmedNonEmptyString.check(Schema.isMaxLength(120_000)),
  }),
  success: SwarmSendResult,
  error: SwarmRpcError,
});
const WsSwarmTellClashRpc = Rpc.make(WS_METHODS.swarmTellClash, {
  payload: Schema.Struct({ id: TrimmedNonEmptyString }),
  success: Schema.Void,
  error: SwarmRpcError,
});
const WsSwarmStopRpc = Rpc.make(WS_METHODS.swarmStop, {
  payload: Schema.Struct(SwarmTarget),
  success: Swarm,
  error: SwarmRpcError,
});
const WsSwarmSetRunOnRpc = Rpc.make(WS_METHODS.swarmSetRunOn, {
  payload: Schema.Struct({ swarmId: TrimmedNonEmptyString, runOn: SwarmRunOn }),
  error: SwarmRpcError,
});
const WsOrchestrationV2SubscribePromptSuggestionRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion,
  {
    payload: OrchestrationV2RpcSchemas.subscribePromptSuggestion.input,
    success: OrchestrationV2RpcSchemas.subscribePromptSuggestion.output,
    error: EnvironmentAuthorizationError,
    stream: true,
  },
);

const WsSubscribeTerminalMetadataRpc = Rpc.make(WS_METHODS.subscribeTerminalMetadata, {
  payload: Schema.Struct({}),
  success: TerminalMetadataStreamEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

export const WsSubscribeServerConfigRpc = Rpc.make(WS_METHODS.subscribeServerConfig, {
  payload: Schema.Struct({
    /** Skip keybinding rules and updates for clients without a keybinding UI. */
    omitKeybindings: Schema.optional(Schema.Boolean),
    /** Send only keybinding rules that differ from defaults when `keybindingsDefaultsDigest` matches. */
    keybindingsOverridesOnly: Schema.optional(Schema.Boolean),
    /** Compiled digest of client default keybindings; mismatches fall back to full keybindings. */
    keybindingsDefaultsDigest: Schema.optional(TrimmedNonEmptyString),
    /** Strip default `ServerSettings` fields (`compactSnapshot` / `settingsPatched`) when `settingsDefaultsDigest` matches. */
    sparseSettings: Schema.optional(Schema.Boolean),
    /** Compiled digest of client default `ServerSettings`; mismatches fall back to full settings. */
    settingsDefaultsDigest: Schema.optional(TrimmedNonEmptyString),
    /** Opt-in protects older clients that reject unknown theme event types. */
    environmentThemes: Schema.optional(Schema.Boolean),
    usageLimitSources: Schema.optional(Schema.Boolean),
    hostPressure: Schema.optional(Schema.Boolean),
    /** Advertise client handling before the server offers /usage-limits, or older clients send it as a prompt. */
    usageLimitsCommand: Schema.optional(Schema.Boolean),
    /** Omit per-cwd provider snapshots; the client fetches its cwd through `server.refreshProviders`. */
    workspaceSnapshotsOnDemand: Schema.optional(Schema.Boolean),
    /** With on-demand snapshots, also omit machine slash commands and skills a cwd snapshot replaces. */
    providerCatalogsOnDemand: Schema.optional(Schema.Boolean),
    /**
     * With on-demand catalogs, send a `catalogDigest` in place of the machine slash command names
     * and skills. The client keeps the lists it holds and loads new ones with a cwd snapshot.
     */
    providerCatalogDigests: Schema.optional(Schema.Boolean),
    /** Send provider changes as `providerStatusDeltas`; older clients reject the event type. */
    providerStatusDeltas: Schema.optional(Schema.Boolean),
    /**
     * Send model option descriptors that repeat once, in `modelCapabilityProfiles`, with the models
     * pointing at them by `optionProfileId`. A snapshot that uses it arrives as `compactSnapshot`.
     */
    modelCapabilityProfiles: Schema.optional(Schema.Boolean),
    /** Send late open/endpoint discovery as `discoveryUpdated`; older clients reject the event type. */
    discoveryDeltas: Schema.optional(Schema.Boolean),
    /** Send checkedAt-only provider and usage-limit polls as `checkStampsUpdated`; older clients reject the event type. */
    checkStampDeltas: Schema.optional(Schema.Boolean),
    /**
     * Digest from `serverConfigSnapshotDigest` of the `ServerConfig` this client already holds.
     * When it matches, the server replies with `snapshotUnchanged` instead of resending the
     * snapshot; older servers ignore it and send the full snapshot.
     */
    knownConfigDigest: Schema.optional(TrimmedNonEmptyString),
  }),
  success: ServerConfigStreamEvent,
  error: Schema.Union([KeybindingsConfigError, ServerSettingsError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsSubscribeServerLifecycleRpc = Rpc.make(WS_METHODS.subscribeServerLifecycle, {
  payload: Schema.Struct({}),
  success: ServerLifecycleStreamEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsWorkflowsSubscribeRpc = Rpc.make(WS_METHODS.workflowsSubscribe, {
  payload: WorkflowRunsSubscribeInput,
  success: WorkflowRunsUpdate,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsWorkflowsCountsRpc = Rpc.make(WS_METHODS.workflowsCounts, {
  payload: WorkflowRunsSubscribeInput,
  success: WorkflowCounts,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsWorkflowsGetRpc = Rpc.make(WS_METHODS.workflowsGet, {
  payload: WorkflowRunGetInput,
  success: WorkflowRunDetail,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsAboutRpc = Rpc.make(WS_METHODS.workflowsAbout, {
  payload: WorkflowRunsAboutInput,
  success: WorkflowRunsAbout,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsAnswerRpc = Rpc.make(WS_METHODS.workflowsAnswer, {
  payload: WorkflowAnswerInput,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsResumeRpc = Rpc.make(WS_METHODS.workflowsResume, {
  payload: WorkflowRunResumeInput,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsCancelRpc = Rpc.make(WS_METHODS.workflowsCancel, {
  payload: WorkflowRunCancelInput,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsGetDefinitionRpc = Rpc.make(WS_METHODS.workflowsGetDefinition, {
  payload: WorkflowDefinitionGetInput,
  success: WorkflowDefinitionFiles,
  error: EnvironmentAuthorizationError,
});

const WsWorkflowsSaveDefinitionRpc = Rpc.make(WS_METHODS.workflowsSaveDefinition, {
  payload: WorkflowDefinitionSaveInput,
  success: WorkflowDefinitionChangeResult,
  error: EnvironmentAuthorizationError,
});

const WsWorkflowsDeleteDefinitionRpc = Rpc.make(WS_METHODS.workflowsDeleteDefinition, {
  payload: WorkflowDefinitionDeleteInput,
  success: WorkflowDefinitionChangeResult,
  error: EnvironmentAuthorizationError,
});

const WsScheduledTasksSubscribeRpc = Rpc.make(WS_METHODS.scheduledTasksSubscribe, {
  payload: ScheduledTaskListInput,
  success: ScheduledTaskListResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsScheduledTasksUpsertRpc = Rpc.make(WS_METHODS.scheduledTasksUpsert, {
  payload: ScheduledTaskUpsertInput,
  success: ScheduledTaskMutationResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksSetEnabledRpc = Rpc.make(WS_METHODS.scheduledTasksSetEnabled, {
  payload: ScheduledTaskSetEnabledInput,
  success: ScheduledTaskMutationResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksDeleteRpc = Rpc.make(WS_METHODS.scheduledTasksDelete, {
  payload: ScheduledTaskDeleteInput,
  success: ScheduledTaskDeleteResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksRunNowRpc = Rpc.make(WS_METHODS.scheduledTasksRunNow, {
  payload: ScheduledTaskRunNowInput,
  success: ScheduledTaskRunNowResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksRotateWebhookTokenRpc = Rpc.make(
  WS_METHODS.scheduledTasksRotateWebhookToken,
  {
    payload: ScheduledTaskRotateWebhookTokenInput,
    success: ScheduledTaskMutationResult,
    error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
  },
);

const WsHomeWidgetsSubscribeRpc = Rpc.make(WS_METHODS.homeWidgetsSubscribe, {
  payload: HomeWidgetListInput,
  success: HomeWidgetListResult,
  error: Schema.Union([HomeWidgetError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsHomeWidgetsDeleteRpc = Rpc.make(WS_METHODS.homeWidgetsDelete, {
  payload: HomeWidgetDeleteInput,
  success: HomeWidgetDeleteResult,
  error: Schema.Union([HomeWidgetError, EnvironmentAuthorizationError]),
});

const WsHomeWidgetsApplyEditsRpc = Rpc.make(WS_METHODS.homeWidgetsApplyEdits, {
  payload: HomeWidgetApplyEditsInput,
  success: HomeWidgetApplyEditsResult,
  error: Schema.Union([HomeWidgetError, EnvironmentAuthorizationError]),
});

const WsGuestShareCreateRpc = Rpc.make(WS_METHODS.guestShareCreate, {
  payload: GuestShareCreateInput,
  success: GuestShareCreateResult,
  error: Schema.Union([GuestShareCreateError, EnvironmentAuthorizationError]),
});

const WsGuestShareListRpc = Rpc.make(WS_METHODS.guestShareList, {
  payload: Schema.Struct({}),
  success: GuestShareListResult,
  error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
});

const WsSecretsAnswerRequestRpc = Rpc.make(WS_METHODS.secretsAnswerRequest, {
  payload: SecretRequestAnswerInput,
  error: Schema.Union([SecretRequestError, EnvironmentAuthorizationError]),
});

const WsSecretsStorePastedRpc = Rpc.make(WS_METHODS.secretsStorePasted, {
  payload: SecretStorePastedInput,
  success: SecretStorePastedResult,
  error: Schema.Union([SecretRequestError, EnvironmentAuthorizationError]),
});

const WsAgentFeedbackAnswerRequestRpc = Rpc.make(WS_METHODS.agentFeedbackAnswerRequest, {
  payload: AgentFeedbackAnswerInput,
  error: Schema.Union([AgentFeedbackRequestError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksTryCheckRpc = Rpc.make(WS_METHODS.scheduledTasksTryCheck, {
  payload: ScheduledTaskTryCheckInput,
  success: ScheduledTaskCheckResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksHistoryRpc = Rpc.make(WS_METHODS.scheduledTasksHistory, {
  payload: ScheduledTaskHistoryInput,
  success: ScheduledTaskHistoryResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksListWebhookDeliveriesRpc = Rpc.make(
  WS_METHODS.scheduledTasksListWebhookDeliveries,
  {
    payload: ScheduledTaskListWebhookDeliveriesInput,
    success: ScheduledTaskListWebhookDeliveriesResult,
    error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
  },
);

const WsScheduledTasksGetWebhookDeliveryRpc = Rpc.make(
  WS_METHODS.scheduledTasksGetWebhookDelivery,
  {
    payload: ScheduledTaskGetWebhookDeliveryInput,
    success: ScheduledTaskGetWebhookDeliveryResult,
    error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
  },
);

const WsSubscribeAuthAccessRpc = Rpc.make(WS_METHODS.subscribeAuthAccess, {
  payload: Schema.Struct({}),
  success: AuthAccessStreamEvent,
  error: Schema.Union([AuthAccessStreamError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsSubscribeResourceTelemetryRpc = Rpc.make(WS_METHODS.subscribeResourceTelemetry, {
  payload: Schema.Struct({}),
  success: ResourceTelemetrySnapshot,
  error: EnvironmentAuthorizationError,
  stream: true,
});

export class RpcScopeAuthorization extends RpcMiddleware.Service<RpcScopeAuthorization>()(
  "t3/contracts/RpcScopeAuthorization",
  { error: EnvironmentAuthorizationError },
) {}

const WsFoxFindRpc = Rpc.make(WS_METHODS.foxFind, {
  payload: FoxFindInput,
  success: FoxFindResult,
  error: Schema.Union([FoxError, EnvironmentAuthorizationError]),
});

const WsFoxChooseRpc = Rpc.make(WS_METHODS.foxChoose, {
  payload: FoxChooseInput,
  success: FoxChooseResult,
  error: EnvironmentAuthorizationError,
});

const WsFoxReadRpc = Rpc.make(WS_METHODS.foxRead, {
  payload: FoxReadInput,
  success: FoxReadResult,
  error: Schema.Union([FoxError, EnvironmentAuthorizationError]),
});

const WsMemoryListRpc = Rpc.make(WS_METHODS.memoryList, {
  payload: Schema.Struct({}),
  success: MemoryListResult,
  error: Schema.Union([MemoryError, EnvironmentAuthorizationError]),
});

const WsMemoryChangeRpc = Rpc.make(WS_METHODS.memoryChange, {
  payload: MemoryChangeInput,
  success: MemoryChangeResult,
  error: Schema.Union([MemoryError, EnvironmentAuthorizationError]),
});

const WsSampleStatusRpc = Rpc.make(WS_METHODS.sampleStatus, {
  payload: Schema.Struct({}),
  success: SampleProjectStatus,
  error: Schema.Union([SampleProjectError, EnvironmentAuthorizationError]),
});

const WsSampleCreateRpc = Rpc.make(WS_METHODS.sampleCreate, {
  payload: SampleProjectCreateInput,
  success: SampleProject,
  error: Schema.Union([SampleProjectError, EnvironmentAuthorizationError]),
});

const WsSampleRemoveRpc = Rpc.make(WS_METHODS.sampleRemove, {
  payload: Schema.Struct({}),
  success: SampleProjectRemoveResult,
  error: Schema.Union([SampleProjectError, EnvironmentAuthorizationError]),
});

const WsFoxReadyRpc = Rpc.make(WS_METHODS.foxReady, {
  payload: FoxReadyInput,
  success: FoxReadyResult,
  error: Schema.Union([FoxError, EnvironmentAuthorizationError]),
});

const WsFoxRadarRpc = Rpc.make(WS_METHODS.foxRadar, {
  payload: FoxRadarInput,
  success: FoxRadarResult,
  error: Schema.Union([FoxError, EnvironmentAuthorizationError]),
});

const WsFoxMapRpc = Rpc.make(WS_METHODS.foxMap, {
  payload: FoxMapInput,
  success: FoxMapResult,
  error: Schema.Union([FoxError, EnvironmentAuthorizationError]),
});

const WsFoxWhyRpc = Rpc.make(WS_METHODS.foxWhy, {
  payload: FoxWhyInput,
  success: FoxWhyResult,
  error: Schema.Union([FoxError, EnvironmentAuthorizationError]),
});

const WsFoxAgentsRpc = Rpc.make(WS_METHODS.foxAgents, {
  payload: Schema.Struct({}),
  success: Schema.Array(FoxAgent),
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});

export const WsRpcGroup = RpcGroup.make(
  WsFoxFindRpc,
  WsFoxChooseRpc,
  WsFoxReadRpc,
  WsFoxReadyRpc,
  WsMemoryListRpc,
  WsMemoryChangeRpc,
  WsSampleStatusRpc,
  WsSampleCreateRpc,
  WsSampleRemoveRpc,
  WsFoxRadarRpc,
  WsFoxMapRpc,
  WsFoxWhyRpc,
  WsFoxAgentsRpc,
  WsIssuesListRpc,
  WsIssuesSummariesRpc,
  WsIssuesDetailRpc,
  WsIssuesCommentsRpc,
  WsIssuesTemplatesRpc,
  WsIssuesCandidatesRpc,
  WsIssuesLinkedThreadsRpc,
  WsIssuesCreateRpc,
  WsIssuesCommentRpc,
  WsIssuesUpdateRpc,
  WsIssuesSetStateRpc,
  WsIssuesReactRpc,
  WsIssueTrackersListRpc,
  WsIssueTrackersConnectRpc,
  WsIssueTrackersBindProjectRpc,
  WsGuestShareCreateRpc,
  WsGuestShareListRpc,
  WsServerProbeRpc,
  WsServerGetConfigRpc,
  WsServerRefreshProvidersRpc,
  WsToolsListRpc,
  WsToolsAgentMcpServersRpc,
  WsServerUpdateProviderRpc,
  WsProviderConsumeResetCreditRpc,
  WsProviderAuthStartRpc,
  WsProviderAuthCompleteRpc,
  WsChatGptReconnectProfileRpc,
  WsChatGptImportProfileRpc,
  WsChatGptHandoffSubscribeRpc,
  WsProviderAuthRespondRpc,
  WsProviderAuthCancelRpc,
  WsProviderAuthRemoveMethodRpc,
  WsProviderAuthLogoutRpc,
  WsProviderAuthSubscribeRpc,
  WsProviderInstallStartRpc,
  WsProviderInstallCancelRpc,
  WsProviderInstallSubscribeRpc,
  WsProviderInstallRemoveRpc,
  WsServerUpdateServerRpc,
  WsServerGetNpmReleaseRpc,
  WsServerUpdateServerWithProgressRpc,
  WsServerCommitDesktopUpdateRpc,
  WsServerUpsertKeybindingRpc,
  WsServerRemoveKeybindingRpc,
  WsServerRunStorageCleanupRpc,
  WsServerGetStorageCleanupReportRpc,
  WsServerGetDatabaseStorageRpc,
  WsServerGetSettingsRpc,
  WsServerReclaimDatabaseSpaceRpc,
  WsServerRemoveOldSafetyCopiesRpc,
  WsServerUpdateSettingsRpc,
  WsPeerLinksListRpc,
  WsPeerLinksNamesRpc,
  WsPeerLinksAttentionRpc,
  WsThreadHandoffOptionsRpc,
  WsThreadHandoffStartRpc,
  WsThreadHandoffCancelRpc,
  WsThreadHandoffAdoptRpc,
  WsPeerLinksLinkRpc,
  WsPeerLinksUnlinkRpc,
  WsPeerLinksAnswerRequestRpc,
  WsPeerLinksSubscribeThreadRpc,
  WsPeerLinksThreadHistoryPageRpc,
  WsPeerLinksThreadItemRpc,
  WsPeerLinksThreadAnsweringRpc,
  WsPeerLinksAnswerThreadRpc,
  WsPeerLinksPairClientRpc,
  WsPeerLinksPairLinkRpc,
  WsPairingSubscribeRpc,
  WsPairingNearbyRpc,
  WsPairingShowCodeRpc,
  WsPairingJoinRpc,
  WsPairingConfirmRpc,
  WsPairingCancelRpc,
  WsPairingSetAccessRpc,
  WsPairingSetSendsWorkRpc,
  WsPairingSetAnswersWorkRpc,
  WsPairingRemoveRpc,
  WsPairingSetRelayRpc,
  WsPairingOfferBrowserLinkRpc,
  WsPairingBrowserLinkProgressRpc,
  WsPairingMemorySubscribeRpc,
  WsPairingMemorySetRpc,
  WsPairingMemoryConnectRpc,
  WsPairingMemorySyncNowRpc,
  WsServerDiscoverSourceControlRpc,
  WsServerCheckSecretSourceRpc,
  WsServerSearchAcpRegistryRpc,
  WsServerPrepareAcpRegistryAgentRpc,
  WsServerUninstallAcpRegistryManagedBinaryRpc,
  WsServerAcceptAcpRegistryUrlAuthRpc,
  WsServerListAcpRegistrySessionsRpc,
  WsServerImportAcpRegistrySessionRpc,
  WsServerDeleteAcpRegistrySessionRpc,
  WsServerListAcpRegistryProvidersRpc,
  WsServerGetProviderRuntimeModeLimitsRpc,
  WsServerSetAcpRegistryProviderRpc,
  WsServerDisableAcpRegistryProviderRpc,
  WsServerLogoutAcpRegistryRpc,
  WsServerGetTraceDiagnosticsRpc,
  WsServerGetProcessDiagnosticsRpc,
  WsServerGetHostResourcesRpc,
  WsServerGetProcessResourceHistoryRpc,
  WsServerGetResourceTelemetryHistoryRpc,
  WsServerRetryResourceTelemetryRpc,
  WsServerCheckOtlpEndpointRpc,
  WsServerSetTelemetryTierRpc,
  WsServerReportClientErrorRpc,
  WsServerListTextGeneratorModelsRpc,
  WsServerCheckModelVendorRpc,
  WsServerSaveModelVendorRpc,
  WsServerCheckDshRpc,
  WsServerSaveDshRpc,
  WsServerListRunningWorkRpc,
  WsServerListRebootWorkRpc,
  WsServerResolveRebootWorkRpc,
  WsServerPrepareTriageRpc,
  WsServerGetUsageSummaryRpc,
  WsServerGetChatUsageRpc,
  WsServerRefreshUsageRatesRpc,
  WsServerGetWrappedHistoryRpc,
  WsServerSignalProcessRpc,
  WsWorkflowsSubscribeRpc,
  WsWorkflowsCountsRpc,
  WsWorkflowsGetRpc,
  WsWorkflowsAboutRpc,
  WsWorkflowsAnswerRpc,
  WsWorkflowsResumeRpc,
  WsWorkflowsCancelRpc,
  WsWorkflowsGetDefinitionRpc,
  WsWorkflowsSaveDefinitionRpc,
  WsWorkflowsDeleteDefinitionRpc,
  WsScheduledTasksSubscribeRpc,
  WsHomeWidgetsSubscribeRpc,
  WsHomeWidgetsDeleteRpc,
  WsHomeWidgetsApplyEditsRpc,
  WsScheduledTasksUpsertRpc,
  WsScheduledTasksSetEnabledRpc,
  WsScheduledTasksDeleteRpc,
  WsScheduledTasksRunNowRpc,
  WsScheduledTasksRotateWebhookTokenRpc,
  WsSecretsAnswerRequestRpc,
  WsSecretsStorePastedRpc,
  WsAgentFeedbackAnswerRequestRpc,
  WsScheduledTasksHistoryRpc,
  WsScheduledTasksTryCheckRpc,
  WsScheduledTasksListWebhookDeliveriesRpc,
  WsScheduledTasksGetWebhookDeliveryRpc,
  WsServerReportClientActivityRpc,
  WsCloudGetRelayClientStatusRpc,
  WsCloudInstallRelayClientRpc,
  WsPullRequestsListRpc,
  WsPullRequestsListStatsRpc,
  WsPullRequestsFilterOptionsRpc,
  WsPullRequestsSummaryRpc,
  WsPullRequestsRoutingRpc,
  WsPullRequestsRoutingIdentityRpc,
  WsPullRequestsStackRpc,
  WsPullRequestsLinkedThreadsRpc,
  WsPullRequestsDetailRpc,
  WsPullRequestsPreviewRpc,
  WsPullRequestsChecksRpc,
  WsPullRequestsActivityRpc,
  WsPullRequestsArtifactsRpc,
  WsPullRequestsReviewGuideRpc,
  WsPullRequestsGenerateReviewGuideRpc,
  WsPullRequestsThreadCommentsRpc,
  WsPullRequestsDiffFileContentsRpc,
  WsPullRequestsFilesViewedRpc,
  WsPullRequestsCheckLogRpc,
  WsPullRequestsChangeBreakdownRpc,
  WsPullRequestsSetFilesViewedRpc,
  WsPullRequestsRunActionRpc,
  WsPullRequestsUpdateRpc,
  WsPullRequestsCommentRpc,
  WsPullRequestsUpdateCommentRpc,
  WsPullRequestsSubmitReviewRpc,
  WsPullRequestsReplyToThreadRpc,
  WsPullRequestsSetThreadResolutionRpc,
  WsPullRequestsSetReactionRpc,
  WsPullRequestsInvalidateRpc,
  WsPullRequestsReportStateRpc,
  WsPullRequestsSubscribeRefreshesRpc,
  WsPullRequestsSubscribeLinkedThreadRefreshesRpc,
  WsPullRequestsReviewerCandidatesRpc,
  WsPullRequestsRequestReviewersRpc,
  WsPullRequestsLabelCandidatesRpc,
  WsPullRequestsSetLabelsRpc,
  WsSourceControlLookupRepositoryRpc,
  WsSourceControlCloneRepositoryRpc,
  WsSourceControlPublishRepositoryRpc,
  WsSourceControlPublishHostRpc,
  WsSourceControlSignInStartRpc,
  WsSourceControlSignInWaitRpc,
  WsSourceControlSignInCancelRpc,
  WsSourceControlAppAccessRpc,
  WsSourceControlStarredRpc,
  WsSourceControlStarRpc,
  WsProjectCloneStartRpc,
  WsProjectCloneCancelRpc,
  WsProjectCloneRetryRpc,
  WsSubscribeProjectClonesRpc,
  WsProjectsListEntriesRpc,
  WsProjectsCodeGraphRpc,
  WsProjectsCheckCallersRpc,
  WsProjectsListIgnoredFilesRpc,
  WsProjectsReadFileRpc,
  WsProjectsSearchContentsRpc,
  WsProjectsSearchEntriesRpc,
  WsProjectsEnsureScratchRpc,
  WsProjectsCreateNewRpc,
  WsFoxdbStatusRpc,
  WsFoxdbUpdateRpc,
  WsFoxdbDiagnosticsRpc,
  WsFoxdbIndexProjectRpc,
  WsProjectsCreateFromThreadRpc,
  WsThreadsMoveWorkspaceRpc,
  WsProjectsWriteFileRpc,
  WsProjectsMutateRpc,
  WsShellOpenInEditorRpc,
  WsFilesystemBrowseRpc,
  WsWorkspaceListFoldersRpc,
  WsWorkspaceScanFoldersRpc,
  WsWorkspaceTaskFolderRpc,
  WsWorkspaceAddTaskFolderRepositoryRpc,
  WsWorkspaceLayoutCommandsRpc,
  WsWorkspaceApproveLayoutCommandsRpc,
  WsFilesystemGetMetadataRpc,
  WsAgentSessionsScanRpc,
  WsAgentSessionsImportRpc,
  WsAgentSessionsImportPeriodRpc,
  WsWebChatsFindRpc,
  WsWebChatsImportRpc,
  WsAssetsCreateUrlRpc,
  WsAssetsPersistChatAttachmentsRpc,
  WsAttachmentsCreateUploadUrlRpc,
  WsAttachmentsDeleteRpc,
  WsMcpAppsCallToolRpc,
  WsMcpAppsToolInfoRpc,
  WsMcpAppsReadResourceRpc,
  WsMcpAppsUpdateModelContextRpc,
  WsProviderUploadFeedbackRpc,
  WsProviderMcpSignInStartRpc,
  WsProviderMcpSignInCompleteRpc,
  WsMcpGatewayServersRpc,
  WsMcpServerIconsRpc,
  WsMcpGatewaySignInStartRpc,
  WsMcpGatewaySignInCompleteRpc,
  WsMcpGatewaySignOutRpc,
  WsSubscribeVcsStatusRpc,
  WsSubscribeVcsBranchRpc,
  WsVcsRefreshBranchRpc,
  WsSubscribeWorktreeSetupRpc,
  WsWorktreeSetupCancelRpc,
  WsWorktreeSetupCopyFilesRpc,
  WsVcsPullRpc,
  WsVcsRefreshStatusRpc,
  WsGitIndexStateRpc,
  WsGitEditIndexRpc,
  WsGitAddToProjectRpc,
  WsGitUndoAddToProjectRpc,
  WsGitCleanUpRpc,
  WsGitUndoCleanUpRpc,
  WsGitDiscardRpc,
  WsGitUndoDiscardRpc,
  WsGitCommitIndexRpc,
  WsGitRunStackedActionRpc,
  WsGitResolvePullRequestRpc,
  WsGitPreparePullRequestThreadRpc,
  WsVcsListRefsRpc,
  WsVcsCreateWorktreeRpc,
  WsVcsRemoveWorktreeRpc,
  WsVcsCheckWorktreeRemovalRpc,
  WsVcsCreateRefRpc,
  WsVcsSwitchRefRpc,
  WsVcsInitRpc,
  WsReviewGetBranchCommitsRpc,
  WsReviewGetDiffPreviewRpc,
  WsReviewGetDiffFileContentsRpc,
  WsReviewGetOrderRpc,
  WsReviewMarkPartsRpc,
  WsReviewUndoPartRpc,
  WsReviewRedoPartRpc,
  WsTerminalOpenRpc,
  WsTerminalAttachRpc,
  WsTerminalObserveRpc,
  WsTerminalInspectTabRpc,
  WsTerminalWriteRpc,
  WsTerminalResizeRpc,
  WsTerminalClearRpc,
  WsTerminalRenameRpc,
  WsTerminalInterruptedCommandRpc,
  WsTerminalCloseRpc,
  WsTerminalContinueThreadRpc,
  WsTerminalReturnThreadRpc,
  WsTerminalAdoptNativeRpc,
  WsSubscribeTerminalMetadataRpc,
  WsPreviewOpenRpc,
  WsPreviewResizeRpc,
  WsPreviewAdjustRpc,
  WsPreviewCloseRpc,
  WsPreviewListRpc,
  WsPageChangesSubscribeRpc,
  WsPageChangesCompareRpc,
  WsPreviewClearProfileRpc,
  WsPreviewReportProfilesRpc,
  WsPreviewReportStatusRpc,
  WsSubscribePreviewEventsRpc,
  WsSubscribeHtmlPreviewThemeRpc,
  WsPreviewStopLocalServerRpc,
  WsSubscribeDiscoveredLocalServersRpc,
  WsPhoneAlertsStatusRpc,
  WsPhoneAlertsAddressRpc,
  WsPhoneAlertsTailscaleSignInRpc,
  WsPhoneAlertsTurnOnRpc,
  WsPhoneAlertsRemoveRpc,
  WsPhoneAlertsSetOptionsRpc,
  WsPhoneAlertsTestRpc,
  WsSavedSkillsListRpc,
  WsSavedSkillsDraftRpc,
  WsSavedSkillsSaveRpc,
  WsSavedSkillsRemoveRpc,
  WsSavedPromptsListRpc,
  WsSavedPromptsSaveRpc,
  WsSavedPromptsRemoveRpc,
  WsTaughtTasksSubscribeRpc,
  WsTaughtTasksRecordRpc,
  WsTaughtTasksSaveRpc,
  WsTaughtTasksRunRpc,
  WsTaughtTasksAnswerRpc,
  WsSkillLearningViewRpc,
  WsSkillLearningSetModeRpc,
  WsSkillLearningActRpc,
  WsSkillLearningSuggestionRpc,
  WsDecisionStatusRpc,
  WsDecisionActionRpc,
  WsComputerControlStatusRpc,
  WsComputerControlRequestPermissionRpc,
  WsComputerControlStopRpc,
  WsComputerControlTurnOnRpc,
  WsComputerControlTestRpc,
  WsSuperAgentTurnOnRpc,
  WsSuperAgentTurnOffRpc,
  WsDeviceConfigureRpc,
  WsDeviceListRpc,
  WsDeviceTestHostRpc,
  WsDeviceEasAccountRpc,
  WsDeviceSimlockIdentityRpc,
  WsDeviceOpenRpc,
  WsDeviceCloseRpc,
  WsDeviceShutdownRpc,
  WsDeviceDetailRpc,
  WsDeviceActionRpc,
  WsSubscribeDeviceStateRpc,
  WsSubscribeServerConfigRpc,
  WsSubscribeServerLifecycleRpc,
  WsSubscribeAuthAccessRpc,
  WsSubscribeResourceTelemetryRpc,
  WsOrchestrationV2DispatchCommandRpc,
  WsOrchestrationV2GetWorkflowScriptRpc,
  WsOrchestrationV2GetNativeChildWorkRpc,
  WsOrchestrationV2StopWorkflowRpc,
  WsOrchestrationV2ForceStopThreadRpc,
  WsOrchestrationV2GetTurnItemRpc,
  WsOrchestrationV2GetTurnDiffRpc,
  WsOrchestrationV2GetFullThreadDiffRpc,
  WsOrchestrationV2SearchThreadsRpc,
  WsOrchestrationV2SearchThreadRpc,
  WsOrchestrationV2SearchThreadStreamRpc,
  WsOrchestrationV2GetArchivedShellSnapshotRpc,
  WsOrchestrationV2GetThreadFamilyRpc,
  WsOrchestrationV2GetThreadTitlesRpc,
  WsOrchestrationV2GetThreadLinkMetadataRpc,
  WsOrchestrationV2GetWorktreeThreadIdsRpc,
  WsOrchestrationV2GetOlderSettledThreadsRpc,
  WsOrchestrationV2GetThreadProjectionRpc,
  WsOrchestrationV2LaunchThreadRpc,
  WsOrchestrationV2SubscribeShellRpc,
  WsOrchestrationV2SubscribeThreadRpc,
  WsOrchestrationV2SubscribeCommandOutputRpc,
  WsOrchestrationV2SubscribeActivityLinesRpc,
  WsGoalProposeRpc,
  WsGoalStartRpc,
  WsGoalActionRpc,
  WsGoalSubscribeRpc,
  WsPlanActionRpc,
  WsPlanSubscribeRpc,
  WsPlanAccessRpc,
  WsHomeStatusRpc,
  WsHomeAddRpc,
  WsHomeUndoRpc,
  WsHomeFitRpc,
  WsHomeRemoveCopyRpc,
  WsHomeFolderRpc,
  WsHomeChatChangesRpc,
  WsSwarmSubscribeRpc,
  WsSwarmStartRpc,
  WsRaceStartRpc,
  WsRaceActionRpc,
  WsSwarmSendRpc,
  WsSwarmTellClashRpc,
  WsRunStepsSubscribeRpc,
  WsRunStepsDiffRpc,
  WsRunStepsFileRpc,
  WsRunStepsBranchRpc,
  WsRunStepsSearchStartRpc,
  WsRunStepsSearchStopRpc,
  WsRunStepsSearchSubscribeRpc,
  WsSwarmStopRpc,
  WsSwarmSetRunOnRpc,
  WsOrchestrationV2SubscribePromptSuggestionRpc,
).middleware(RpcScopeAuthorization);
