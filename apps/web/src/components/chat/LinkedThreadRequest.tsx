import { useAtomValue } from "@effect/atom-react";
import { linkAnswerRefusalText } from "@t3tools/client-runtime/state/peerLinks";
import {
  buildPendingUserInputAnswers,
  type PendingUserInputDraftAnswer,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
} from "@t3tools/client-runtime/state/pending-user-input";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  APPROVAL_SANDBOX_RETRY,
  derivePendingThreadRequests,
  fullAccessOverrideExplanation,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  COMMAND_CHECK_MESSAGES,
  commandApprovalFacts,
} from "@t3tools/client-runtime/work-log/command-syntax";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import {
  type PeerLinkAnswering,
  PeerLinkAnswerError,
  type PeerLinkAnswerRefusal,
  type PeerLinkThreadAnswerInput,
} from "@t3tools/contracts/peerLink";
import { requestContentHash } from "@t3tools/shared/requestContent";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages } from "gt-react";
import { CircleHelpIcon, ShieldIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import type { LinkedThreadSurface } from "../../linkedThreadSurface";
import { derivePendingUserInputProgress } from "../../pendingUserInput";
import type { PendingApproval, PendingUserInput } from "../../session-logic";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { ApprovalText } from "./ApprovalText";
import { BackgroundThreadContext } from "./backgroundThread";
import { ComposerPendingUserInputPanel } from "./ComposerPendingUserInputPanel";
import { PushHooksApprovalDetails } from "./PushHooksApprovalDetails";

type Answer = PeerLinkThreadAnswerInput["answer"];
type Projection = Pick<OrchestrationV2ThreadProjection, "thread" | "runtimeRequests" | "turnItems">;

const isAnswerError = Schema.is(PeerLinkAnswerError);

/** What a worker on a paired computer waits for, answered here by the person who started it. */
export function LinkedThreadRequest({
  surface: { viaEnvironmentId, environmentId, threadId, label },
  projection,
}: {
  readonly surface: LinkedThreadSurface;
  readonly projection: Projection;
}) {
  const { approvals, userInputs } = derivePendingThreadRequests(projection);
  const mayAnswer = useAtomValue(peerLinkEnvironment.answerThread.permissionAtom(viaEnvironmentId));
  const { data, error, refresh } = useEnvironmentQuery(
    approvals.length + userInputs.length === 0
      ? null
      : peerLinkEnvironment.threadAnswering({
          environmentId: viaEnvironmentId,
          input: { environmentId, threadId },
        }),
  );
  const send = useAtomCommand(peerLinkEnvironment.answerThread, {
    reportFailure: false,
    reportDefect: false,
  });
  return (
    <LinkedThreadRequestView
      computer={label}
      projection={projection}
      answering={data?.answering ?? null}
      mayAnswer={mayAnswer}
      loadProblem={data === null ? error : null}
      onCheckAgain={refresh}
      send={async (answer) => {
        const result = await send({
          environmentId: viaEnvironmentId,
          input: { environmentId, threadId, ...answer },
        });
        if (result._tag === "Success") return "taken";
        if (isAtomCommandInterrupted(result)) return "interrupted";
        const failure = squashAtomCommandFailure(result);
        return isAnswerError(failure) ? failure.reason : "unreachable";
      }}
    />
  );
}

type Sent = Pick<PeerLinkThreadAnswerInput, "requestId" | "contentHash" | "answer">;

interface AnsweringProps {
  readonly computer: string;
  /** Null until the other computer said. */
  readonly answering: PeerLinkAnswering | null;
  readonly mayAnswer: boolean;
  readonly loadProblem: string | null;
  readonly onCheckAgain: () => void;
  readonly send: (
    answer: Sent,
  ) => Promise<PeerLinkAnswerRefusal | "taken" | "interrupted" | "unreachable">;
}

export function LinkedThreadRequestView({
  projection,
  ...props
}: AnsweringProps & { readonly projection: Projection }) {
  const { approvals, userInputs } = derivePendingThreadRequests(projection);
  const asked = approvals[0] ?? userInputs[0];
  const request = projection.runtimeRequests.find(({ id }) => id === asked?.requestId);
  const contentHash =
    request === undefined
      ? null
      : requestContentHash(projection.thread, request, projection.turnItems);
  if (asked === undefined || contentHash === null) return null;
  return (
    <AskedThere
      // Whatever was typed or pressed belongs to what was read, never to what replaced it.
      key={contentHash}
      asked={asked}
      contentHash={contentHash}
      folder={projection.thread.worktreePath}
      {...props}
    />
  );
}

function AskedThere({
  asked,
  contentHash,
  folder,
  computer,
  loadProblem,
  send,
  ...props
}: AnsweringProps & {
  readonly asked: PendingApproval | PendingUserInput;
  readonly contentHash: string;
  readonly folder: string | null;
}) {
  const m = useMessages();
  const gt = useGT();
  const [state, setState] = useState<"open" | "sending" | "sent">("open");
  const [problem, setProblem] = useState<string | null>(null);
  const onAnswer = async (answer: Answer) => {
    setState("sending");
    setProblem(null);
    const outcome = await send({ requestId: asked.requestId, contentHash, answer });
    setState(outcome === "taken" ? "sent" : "open");
    if (outcome === "taken" || outcome === "interrupted") return;
    setProblem(
      outcome === "unreachable"
        ? gt`${{ label: computer }} did not answer. Try again.`
        : linkAnswerRefusalText(outcome, computer, m),
    );
  };
  return (
    <LinkedThreadRequestCard
      {...props}
      computer={computer}
      folder={folder}
      asked={asked}
      state={state}
      problem={problem ?? loadProblem}
      onAnswer={(answer) => void onAnswer(answer)}
    />
  );
}

/**
 * All around the request is the app's own. What the worker wrote stays in its labelled fields as
 * plain text, so it can neither draw a button nor name another computer.
 */
export function LinkedThreadRequestCard({
  computer,
  folder,
  asked,
  answering,
  mayAnswer,
  state,
  problem,
  onAnswer,
  onCheckAgain,
}: {
  readonly computer: string;
  readonly folder: string | null;
  readonly asked: PendingApproval | PendingUserInput;
  /** Null until the other computer said. */
  readonly answering: PeerLinkAnswering | null;
  /** Whether this device may do more than read. */
  readonly mayAnswer: boolean;
  readonly state: "open" | "sending" | "sent";
  readonly problem: string | null;
  readonly onAnswer: (answer: Answer) => void;
  readonly onCheckAgain: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const question = "questions" in asked;
  const refused =
    asked.responseCapability === "not_resumable"
      ? "not_answerable"
      : answering === "allowed"
        ? null
        : answering;
  const disabled = !mayAnswer || answering !== "allowed" || state !== "open";
  const title = question
    ? gt`A worker on ${{ computer }} asks you`
    : gt`A worker on ${{ computer }} needs your approval`;
  const Icon = question ? CircleHelpIcon : ShieldIcon;
  return (
    <div className="chat-composer-lane shrink-0 pb-1">
      <div
        role="group"
        aria-label={title}
        data-linked-request={question ? "question" : "approval"}
        className="chat-content-lane flex max-h-[75dvh] min-w-0 flex-col gap-2.5 overflow-y-auto rounded-xl border border-border/60 bg-card p-3 text-xs"
      >
        <div className="flex min-w-0 items-start gap-2">
          <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
          <span className="min-w-0 text-sm font-medium text-foreground wrap-anywhere">{title}</span>
        </div>
        {question ? null : <ApprovalFields approval={asked} computer={computer} folder={folder} />}
        {question && refused === null ? (
          <QuestionFields prompt={asked} disabled={disabled} onAnswer={onAnswer} />
        ) : null}
        {refused === null ? null : (
          <div className="flex flex-wrap items-center gap-2">
            <p role="status" className="min-w-0 flex-1 text-muted-foreground">
              {linkAnswerRefusalText(refused, computer, m)}
            </p>
            {refused === "off" || refused === "older" ? (
              <Button size="xs" variant="outline" onClick={onCheckAgain}>
                <T>Check again</T>
              </Button>
            ) : null}
          </div>
        )}
        {problem === null ? null : (
          <p role="alert" className="text-destructive-foreground">
            {problem}
          </p>
        )}
        {!mayAnswer && refused === null ? (
          <p role="status" className="text-muted-foreground">
            <T>This device may only read here.</T>
          </p>
        ) : null}
        {state === "sent" ? (
          <p role="status" className="text-end text-muted-foreground">
            <T>Answer sent</T>
          </p>
        ) : question || refused !== null ? null : (
          <div className="flex flex-wrap justify-end gap-2">
            {(["decline", "accept"] as const).map((decision) => (
              <Button
                key={decision}
                size="sm"
                variant={decision === "accept" ? "default" : "outline"}
                disabled={disabled}
                onClick={() => onAnswer({ type: "decision", decision })}
              >
                {decision === "accept" ? gt`Allow once` : gt`Deny`}
              </Button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function Field({ name, children }: { readonly name: string; readonly children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-2xs text-muted-foreground">{name}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

function ApprovalFields({
  approval,
  computer,
  folder,
}: {
  readonly approval: PendingApproval;
  readonly computer: string;
  readonly folder: string | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const { command, detail, pushHooks, reason, appName, fullAccessOverride } = approval;
  const at = command?.cwd ?? folder;
  const context = {
    approval: true,
    cwd: at ?? undefined,
    projectRoot: folder ?? undefined,
  } as const;
  const warnings = [
    ...commandApprovalFacts(command?.text ?? "", context).map((fact) =>
      m(COMMAND_CHECK_MESSAGES[fact]),
    ),
    ...(approval.mayRetryWithoutSandbox ? [m(APPROVAL_SANDBOX_RETRY)] : []),
    ...(fullAccessOverride ? [fullAccessOverrideExplanation(fullAccessOverride, m)] : []),
  ];
  return (
    <>
      <dl className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-background px-2.5 py-2">
        {pushHooks ? (
          <Field name={gt`Runs these hooks`}>
            <PushHooksApprovalDetails pushHooks={pushHooks} />
          </Field>
        ) : (
          <Field name={command ? gt`Command` : gt`Request`}>
            <ApprovalText
              text={command?.text ?? detail ?? ""}
              command={command !== undefined}
              context={command ? context : undefined}
              showAll
              plain
            />
          </Field>
        )}
        {appName ? (
          <Field name={gt`App`}>
            <ApprovalText text={appName} showAll plain />
          </Field>
        ) : null}
        {at ? (
          <Field name={gt`Folder`}>
            <ApprovalText text={at} showAll plain />
          </Field>
        ) : null}
        <Field name={gt`Computer`}>
          <span className="text-foreground wrap-anywhere">{computer}</span>
        </Field>
        {reason ? (
          <Field name={gt`Reason the worker gives`}>
            <ApprovalText text={reason} showAll plain />
          </Field>
        ) : null}
      </dl>
      {warnings.length === 0 ? null : (
        <ul className="list-none text-warning-foreground">
          {warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
    </>
  );
}

function QuestionFields({
  prompt,
  disabled,
  onAnswer,
}: {
  readonly prompt: PendingUserInput;
  readonly disabled: boolean;
  readonly onAnswer: (answer: Answer) => void;
}) {
  const gt = useGT();
  const [answers, setAnswers] = useState<Record<string, PendingUserInputDraftAnswer>>({});
  const [index, setIndex] = useState(0);
  const progress = derivePendingUserInputProgress(prompt.questions, answers, index);
  const { activeQuestion, isLastQuestion, canAdvance } = progress;
  const complete = buildPendingUserInputAnswers(prompt.questions, answers);
  const advance = () => {
    if (disabled) return;
    if (!isLastQuestion) {
      if (canAdvance) setIndex(index + 1);
    } else if (complete !== null) onAnswer({ type: "answers", answers: complete });
  };
  if (activeQuestion === null) return null;
  const change = (next: (draft: PendingUserInputDraftAnswer | undefined) => typeof draft) =>
    setAnswers((existing) => {
      const draft = next(existing[activeQuestion.id]);
      return draft === undefined ? existing : { ...existing, [activeQuestion.id]: draft };
    });
  return (
    <form
      className="flex min-w-0 flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        advance();
      }}
    >
      <div className="min-w-0 rounded-lg border border-border bg-background py-1">
        {/* Digits typed in the chat beside it are not answers. */}
        <BackgroundThreadContext value>
          <ComposerPendingUserInputPanel
            pendingUserInputs={[{ ...prompt, dismissible: false }]}
            cwd={undefined}
            threadRef={undefined}
            plain
            disabled={disabled}
            respondingRequestIds={[]}
            answers={answers}
            questionIndex={index}
            onToggleOption={(_question, option) => {
              change((draft) =>
                togglePendingUserInputOptionSelection(activeQuestion, draft, option),
              );
              return true;
            }}
            onAdvance={advance}
            onDismiss={() => {}}
          />
        </BackgroundThreadContext>
      </div>
      {activeQuestion.allowCustomAnswer === false ? null : (
        <Textarea
          rows={2}
          disabled={disabled}
          aria-label={gt`Your own answer`}
          placeholder={gt`Your own answer`}
          value={progress.customAnswer}
          onChange={(event) => {
            const text = event.target.value;
            change((draft) => setPendingUserInputCustomAnswer(activeQuestion, draft, text));
          }}
        />
      )}
      <div className="flex justify-end gap-2">
        {index > 0 ? (
          <Button
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => setIndex(index - 1)}
          >
            <T>Back</T>
          </Button>
        ) : null}
        <Button
          type="submit"
          size="sm"
          disabled={disabled || (isLastQuestion ? complete === null : !canAdvance)}
        >
          {isLastQuestion ? <T>Send answer</T> : <T>Next</T>}
        </Button>
      </div>
    </form>
  );
}
