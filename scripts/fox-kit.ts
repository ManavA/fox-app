#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as Command from "effect/cli/Command";
import * as auth from "@t3tools/contracts/auth";
import * as env from "@t3tools/contracts/environment";
import * as o from "@t3tools/contracts/orchestrationV2";
import { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import * as terminal from "@t3tools/contracts/terminal";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
export const output = decodeURIComponent(
  new URL("../apps/mac/FoxKit/Sources/FoxKit/Wire.swift", import.meta.url).pathname,
);

interface Shape {
  type?: string;
  properties?: Record<string, Shape>;
  required?: readonly string[];
  anyOf?: readonly Shape[];
  enum?: readonly string[];
  items?: Shape;
}

function document(schema: Schema.Top): Shape {
  return Schema.toJsonSchemaDocument(schema).schema as Shape;
}

// Only materialize fields the native projection reads. Keep discriminants open strings.
function record(name: string, shape: Shape, fields: string, nested: Record<string, string> = {}) {
  const variants = shape.anyOf ?? [shape];
  const lines = fields.split(" ").map((key) => {
    const property = variants.find((x) => x.properties?.[key])?.properties?.[key];
    if (!property) throw new Error(`Missing contract field ${name}.${key}`);
    const optional =
      variants.length > 1 ||
      !shape.required?.includes(key) ||
      property.anyOf?.some((x) => x.type === "null");
    const base = property.anyOf?.find((x) => x.type !== "null") ?? property;
    const type =
      nested[key] ??
      (
        { string: "String", integer: "Int", boolean: "Bool", number: "Double" } as Record<
          string,
          string
        >
      )[base.type ?? ""];
    if (!type) throw new Error(`Map nested type ${name}.${key}`);
    return `  let ${key}: ${type}${optional && type !== "WireNull" ? "?" : ""}`;
  });
  return `struct Wire${name}: Codable, Sendable {\n${lines.join("\n")}\n}`;
}

const encodeShapes = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

export const generate = Effect.gen(function* () {
  const thread = o.OrchestrationV2ThreadStreamItem.ast;
  if (thread._tag !== "Union") throw new Error("Expected thread stream union");
  const chat = { anyOf: thread.types.map((t) => document(Schema.make(t))) };
  const question = document(o.OrchestrationV2UserInputQuestion);
  const command = document(o.OrchestrationV2Command);
  const names = [
    "thread.create",
    "thread.metadata.update",
    "thread.archive",
    "thread.unarchive",
    "message.dispatch",
    "thread.stop",
    "runtime-request.respond",
    "thread.delete",
    "thread.model-selection.set",
    "thread.visit",
    "thread.mark-unread",
    "queued-run.edit",
    "queued-message.promote-to-steer",
    "checkpoint.rollback",
  ];
  const commandShape = (name: string) => {
    const found = command.anyOf?.find((x) => x.properties?.type?.enum?.[0] === name);
    if (!found) throw new Error(`Missing command ${name}`);
    return found;
  };
  const pending = document(o.OrchestrationV2PendingRuntimeRequestSummary);
  const runtimeRequest = document(o.OrchestrationV2RuntimeRequest);
  const providerTurn = document(o.OrchestrationV2ProviderTurn);
  const shapes = {
    Descriptor: document(env.ExecutionEnvironmentDescriptor),
    Token: document(auth.AuthAccessTokenResult),
    Ticket: document(auth.AuthWebSocketTicketResult),
    ShellInput: document(o.OrchestrationV2SubscribeShellInput),
    ChatInput: document(o.OrchestrationV2SubscribeThreadInput),
    Project: document(OrchestrationProjectShell),
    Thread: document(o.OrchestrationV2ThreadShell),
    Snapshot: document(o.OrchestrationV2ShellSnapshot),
    Shell: document(o.OrchestrationV2ShellStreamItemBase),
    Chat: chat,
    Event: document(o.OrchestrationV2DomainEvent),
    Projection: document(o.OrchestrationV2ThreadProjection),
    Message: document(o.OrchestrationV2ConversationMessage),
    Item: document(o.OrchestrationV2TurnItem),
    Terminal: document(terminal.TerminalAttachStreamEvent),
    Attach: document(terminal.TerminalAttachInput),
    Write: document(terminal.TerminalWriteInput),
    Resize: document(terminal.TerminalResizeInput),
    History: document(terminal.TerminalSessionSnapshot),
    commands: names.map(commandShape),
  };
  const itemProperty = (key: string) => {
    const found = shapes.Item.anyOf?.find((variant) => variant.properties?.[key])?.properties?.[
      key
    ];
    if (!found) throw new Error(`Missing turn item field ${key}`);
    return found;
  };
  const source = yield* encodeShapes(shapes);
  const fingerprint = yield* Effect.promise(() => fingerprintOf(source));
  const rpc = {
    version: env.ORCHESTRATION_PROTOCOL_VERSION,
    workspacePreparationFailure: o.ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
    protocolKey: env.ORCHESTRATION_PROTOCOL_QUERY_PARAM,
    grant: auth.AuthTokenExchangeGrantType,
    bootstrap: auth.AuthEnvironmentBootstrapTokenType,
    access: auth.AuthAccessTokenType,
    shell: o.ORCHESTRATION_V2_WS_METHODS.subscribeShell,
    chat: o.ORCHESTRATION_V2_WS_METHODS.subscribeThread,
    commandOutput: o.ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput,
    turnItem: o.ORCHESTRATION_V2_WS_METHODS.getTurnItem,
    dispatch: o.ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
    config: WS_METHODS.serverGetConfig,
    browse: WS_METHODS.filesystemBrowse,
    mutate: WS_METHODS.projectsMutate,
    terminals: WS_METHODS.subscribeTerminalMetadata,
    open: WS_METHODS.terminalOpen,
    close: WS_METHODS.terminalClose,
    attach: WS_METHODS.terminalAttach,
    write: WS_METHODS.terminalWrite,
    resize: WS_METHODS.terminalResize,
    writeLimit: terminal.TERMINAL_WRITE_MAX_LENGTH,
    ...Object.fromEntries(
      names.map((name) => [name.replace(/[.-](.)/g, (_, c: string) => c.toUpperCase()), name]),
    ),
  };
  return (
    [
      `// Generated by node scripts/fox-kit.ts\n// Contracts SHA-256 ${fingerprint}`,
      `enum Wire {\n${Object.entries(rpc)
        .map(([k, v]) => `  static let ${k} = ${JSON.stringify(v)}`)
        .join("\n")}\n}`,
      record(
        "ShellCapabilities",
        document(env.ExecutionEnvironmentCapabilities),
        "shellOlderSettled shellThreadFamilies commandOutputStreaming activityLines requiredWorktreeBootstrap plans",
      ),
      record(
        "Descriptor",
        {
          ...shapes.Descriptor,
          required: shapes.Descriptor.required?.filter((key) => key !== "capabilities") ?? [],
        },
        "environmentId label serverVersion orchestrationProtocolVersion capabilities",
        { capabilities: "WireShellCapabilities" },
      ),
      record("Token", shapes.Token, "access_token token_type expires_in"),
      record("Ticket", shapes.Ticket, "ticket"),
      record(
        "ShellInput",
        shapes.ShellInput,
        "omitOlderSettled afterSequence eventLogId requestCompletionMarker",
      ),
      record(
        "ChatInput",
        shapes.ChatInput,
        "threadId afterSequence eventLogId requestCompletionMarker",
      ),
      record(
        "Create",
        commandShape("thread.create"),
        "type commandId threadId projectId title createdBy creationSource modelSelection runtimeMode interactionMode branch worktreePath",
        { modelSelection: "FoxModel", branch: "WireNull", worktreePath: "WireNull" },
      ),
      record(
        "Send",
        commandShape("message.dispatch"),
        "type commandId threadId createdBy creationSource messageId text attachments dispatchMode freshContext manualContinuationOfRunId context",
        {
          attachments: "[Attachment]",
          dispatchMode: "[String: String]",
          context: "TerminalMessageContext",
        },
      ),
      record(
        "Answer",
        commandShape("runtime-request.respond"),
        "type commandId threadId requestId answers decision feedback",
        { decision: "ApprovalDecision", answers: "[String: QuestionAnswer]" },
      ),
      record("Rename", commandShape("thread.metadata.update"), "type commandId threadId title"),
      record(
        "Action",
        { anyOf: ["thread.stop", "thread.archive", "thread.unarchive"].map(commandShape) },
        "type commandId threadId",
      ),
      record(
        "Project",
        {
          ...shapes.Project,
          required:
            shapes.Project.required?.filter(
              (key) => !["createdAt", "updatedAt", "scripts"].includes(key),
            ) ?? [],
        },
        "id title hasCustomTitle workspaceRoot createdAt updatedAt pinnedAt repositoryIdentity archivedAt projectIcon faviconPath defaultModelSelection defaultThreadEnvMode scripts trackedFolders",
        {
          repositoryIdentity: "WireRepositoryIdentity",
          projectIcon: "JSONValue",
          defaultModelSelection: "FoxModel",
          scripts: "[JSONValue]",
          trackedFolders: "[JSONValue]",
        },
      ),
      record(
        "Lineage",
        document(o.OrchestrationV2AppThreadLineage),
        "parentThreadId relationshipToParent sideChat",
      ),
      record(
        "Pending",
        { ...pending, required: pending.required?.filter((key) => key !== "kind") ?? [] },
        "id summary createdAt kind",
        { kind: "String" },
      ),
      [
        "struct WireBackgroundTask: Codable, Sendable {",
        "  struct Place: Codable, Sendable { let label: String }",
        "  let kind: String",
        "  let description: String?",
        "  let needsUserAction: Bool?",
        "  let needsUserActionAt: String?",
        "  let asksThere: Place?",
        "}",
      ].join("\n"),
      record(
        "Thread",
        {
          ...shapes.Thread,
          required:
            shapes.Thread.required?.filter(
              (k) =>
                ![
                  "modelSelection",
                  "createdAt",
                  "settledAt",
                  "interactionMode",
                  "hasActionableProposedPlan",
                ].includes(k),
            ) ?? [],
        },
        "id projectId title status updatedAt lineage pendingRuntimeRequest worktreePath branch linkedPullRequest pullRequests branchPullRequest issues modelSelection activeRunId lastVisitedAt snoozedUntil settledOverride latestRunId latestRunCompletedAt latestUserAuthoredMessageAt latestUserMessageAt latestRunQuiet lastResultAt group snoozedAt archivedAt pendingBackgroundTasks pinnedAt pinOrderKey activeOrderKey settledAt unsettledAt createdAt lastErrorClass usageLimitResetAt limitRecovery handoff pendingGuestMessageCount pendingGuestMessageAt interactionMode hasActionableProposedPlan latestRunPermissionDenied latestRunStopRequested lastError",
        {
          interactionMode: "String",
          lastErrorClass: "String",
          limitRecovery: "LimitRecovery",
          handoff: "ChatHandoff",
          modelSelection: "FoxModel",
          lineage: "WireLineage",
          pendingRuntimeRequest: "WirePending",
          group: "NamedChatGroup",
          settledOverride: "String",
          pendingBackgroundTasks: "[WireBackgroundTask]",
          status: "String",
          linkedPullRequest: "SidebarPullRequest",
          pullRequests: "[SidebarPullRequest]",
          branchPullRequest: "SidebarPullRequest",
          issues: "[SidebarIssue]",
        },
      ),
      record(
        "Snapshot",
        shapes.Snapshot,
        "snapshotSequence eventLogId projects threads olderSettled",
        {
          olderSettled: "OlderSettledShelf",
          projects: "[WireProject]",
          threads: "[WireThread]",
        },
      ),
      record(
        "Shell",
        shapes.Shell,
        "kind snapshot throughSequence sequence eventLogId project projectId thread threadId location resolvedRepositoryIdentityRoots",
        {
          resolvedRepositoryIdentityRoots: "[String]",
          snapshot: "WireSnapshot",
          project: "WireProject",
          thread: "WireThread",
        },
      ),
      record("Chat", chat, "kind snapshotSequence projection sequence event eventLogId", {
        projection: "WireProjection",
        event: "WireEvent",
      }),
      record(
        "Run",
        {
          ...document(o.OrchestrationV2Run),
          required: ["id", "status", "userMessageId"],
        },
        "id status userMessageId activeAttemptId startedAt completedAt ordinal queuePosition queueHeld queueHeldReason joinedFrom providerInstanceId modelSelection freshContext waitsForUpdate outputSchema",
        {
          status: "String",
          joinedFrom: "WireMark",
          modelSelection: "JSONValue",
          outputSchema: "WireMark",
        },
      ),
      record(
        "ResponseCapability",
        runtimeRequest.properties!.responseCapability!,
        "type supportsFeedback",
        {
          type: "String",
        },
      ).replace(": Codable, Sendable", ": Codable, Equatable, Sendable"),
      record("RuntimeRequest", runtimeRequest, "id responseCapability", {
        responseCapability: "WireResponseCapability",
      }),
      record(
        "TurnUsage",
        providerTurn.properties!.turnTokenUsage!,
        "usageStatus inputTokens outputTokens",
        {
          usageStatus: "String",
        },
      ),
      record("ProviderTurn", providerTurn, "id runAttemptId turnTokenUsage", {
        turnTokenUsage: "WireTurnUsage",
      }),
      record(
        "Projection",
        { ...shapes.Projection, required: ["messages", "turnItems"] },
        "messages turnItems runs runtimeRequests providerTurns",
        {
          runs: "[WireRun]",
          runtimeRequests: "[WireRuntimeRequest]",
          providerTurns: "[WireProviderTurn]",
          messages: "[WireMessage]",
          turnItems: "[WireItem]",
        },
      ),
      record(
        "Message",
        {
          ...shapes.Message,
          required:
            shapes.Message.required?.filter((k) => !["attachments", "createdBy"].includes(k)) ?? [],
        },
        "id role text streaming createdAt runId attachments scheduledTaskId createdBy delegatedCompletion notification senderThreadId linkedSender idleCompaction context",
        {
          attachments: "[Attachment]",
          createdBy: "String",
          delegatedCompletion: "WireMark",
          notification: "WireMark",
          linkedSender: "WireMark",
          idleCompaction: "WireMark",
          context: "WireMessageContext",
        },
      ),
      record(
        "Option",
        { ...question.properties?.options?.items, required: ["label"] },
        "label value description",
      ),
      record(
        "Question",
        { ...question, required: question.required?.filter((key) => key !== "header") ?? [] },
        "id question options allowCustomAnswer multiSelect required minSelections initialAnswer header",
        {
          options: "[WireOption]",
        },
      ),
      record("DeferredWork", itemProperty("deferredWork"), "itemCount"),
      record("ProviderRetry", document(o.OrchestrationV2ProviderRetry), "attempt maxAttempts"),
      record("ToolSource", itemProperty("toolSource"), "name kind icon", {
        icon: "WireToolIcon",
      }),
      record(
        "FileChange",
        { ...itemProperty("changes").anyOf![0]!.items, required: [] },
        "operation path oldPath",
        {
          operation: "String",
        },
      ),
      record(
        "Item",
        shapes.Item,
        "id type title startedAt updatedAt requestId questions diffStr fileName status input output text streaming prompt options decision runId checkpointId scopeId toolName scheduledTaskId inputIntent targetThreadId childThreadId driver phase command exitCode completedAt requestKind oldStr newStr additions deletions outputOmitted textOmitted markdown steps reason deferredWork failure retry message summary detail pattern patterns result progress raceWorker toolSource toolSurface toolIcon label acceptedLabel continuedAfterLimit beforeTokenCount afterTokenCount toProviderInstanceId messageId attachments operation changes",
        {
          questions: "[WireQuestion]",
          status: "String",
          inputIntent: "String",
          driver: "String",
          phase: "String",
          input: "JSONValue",
          output: "JSONValue",
          options: "[ApprovalChoice]",
          decision: "ApprovalDecision",
          command: "WireCommandText",
          deferredWork: "WireDeferredWork",
          failure: "JSONValue",
          retry: "WireProviderRetry",
          toolSource: "WireToolSource",
          toolIcon: "WireToolIcon",
          operation: "String",
          changes: "[WireFileChange]",
          steps: "[PlanStep]",
          patterns: "[String]",
          attachments: "[Attachment]",
        },
      ),
      record(
        "History",
        shapes.History,
        "history label sequence sessionGeneration incremental exitCode exitSignal status cols rows pid supportsSubmit",
      ),
      record(
        "Terminal",
        shapes.Terminal,
        "type snapshot sequence data exitCode exitSignal cols rows",
        {
          snapshot: "WireHistory",
        },
      ),
      "func shellExit(_ code: Int?, _ signal: Int?) -> Int {\n  if let signal, signal > 0 { return 128 + signal }\n  return code ?? 0\n}",
      record(
        "Attach",
        shapes.Attach,
        "threadId terminalId cwd cols rows resume afterSequence sessionGeneration pansSharedGrid",
      ),
      record("Write", shapes.Write, "threadId terminalId data reply"),
      record("Resize", shapes.Resize, "threadId terminalId cols rows takeOver"),
    ].join("\n\n") + "\n"
  );
});
async function fingerprintOf(source: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
  return Array.from(new Uint8Array(bytes), (v) => v.toString(16).padStart(2, "0")).join("");
}

if (import.meta.main) {
  const command = Command.make("fox-kit", {}, () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(output, yield* generate);
    }),
  );
  Command.run(command, { version: "1.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
