import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { CodeViewItem } from "@pierre/diffs";
import { useGT, useMessages } from "gt-react";
import { ArrowLeftIcon, ChevronLeftIcon, ChevronRightIcon, FileTextIcon } from "lucide-react";
import { useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { getRenderablePatch, resolveFileDiffPath, useDiffThemeName } from "~/lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";
import { orchestrationEnvironment } from "../../../state/orchestration";
import { useEnvironmentQuery } from "../../../state/query";
import { StyledDiffCodeView } from "../../diffs/StyledDiffCodeView";
import ReadOnlySourcePreview from "../../files/ReadOnlySourcePreview";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "../../ui/toggle-group";
import { type OpenSteps, showStep, useOpenSteps } from "./stepsStore";

export default function StepChangesPanel({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const open = useOpenSteps(threadRef);
  return open === null ? null : <StepChanges key={open.target.runId} open={open} />;
}

function StepChanges({ open }: { readonly open: OpenSteps }) {
  const gt = useGT();
  const m = useMessages();
  const [since, setSince] = useState<"step" | "run">("step");
  const [file, setFile] = useState<string | null>(null);
  const appearance = useRenderedAppearance();
  const theme = useDiffThemeName(appearance);
  const wordWrap = useClientSettings((settings) => settings.wordWrap);
  const { data: list } = useEnvironmentQuery(
    orchestrationEnvironment.runSteps.subscribe({
      environmentId: open.environmentId,
      input: open.target,
    }),
  );
  const step = list?.steps.find((entry) => entry.itemId === open.itemId) ?? list?.steps.at(-1);
  const target =
    step === undefined
      ? null
      : { environmentId: open.environmentId, input: { ...open.target, itemId: step.itemId } };
  const diff = useEnvironmentQuery(
    target === null
      ? null
      : orchestrationEnvironment.runSteps.diff({ ...target, input: { ...target.input, since } }),
  );
  const patch = getRenderablePatch(diff.data?.diff, `steps:${open.target.runId}`, {}, m);
  const items =
    patch?.kind === "files"
      ? patch.files.map((fileDiff): CodeViewItem<undefined> => ({
          type: "diff",
          id: resolveFileDiffPath(fileDiff),
          fileDiff,
        }))
      : [];

  if (list === null || step === undefined || target === null) return <Waiting />;
  const at = list.steps.indexOf(step);
  const before = list.steps[at - 1];
  const after = list.steps[at + 1];
  return (
    <div data-step-changes className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-10 flex-wrap items-center gap-2 px-3 py-1">
        {file === null ? (
          <>
            <div className="flex items-center">
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Previous`}
                disabled={before === undefined}
                onClick={() => before && showStep(before.itemId)}
              >
                <ChevronLeftIcon className="rtl:rotate-180" />
              </Button>
              <span className="text-sm font-medium tabular-nums">
                {gt`Step ${{ number: step.number }}`}
              </span>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Next`}
                disabled={after === undefined}
                onClick={() => after && showStep(after.itemId)}
              >
                <ChevronRightIcon className="rtl:rotate-180" />
              </Button>
            </div>
            <ToggleGroup
              variant="ghost"
              size="compact"
              aria-label={gt`Changes`}
              value={[since]}
              onValueChange={([value]) => {
                if (value === "step" || value === "run") setSince(value);
              }}
            >
              <ToggleGroupItem value="step">{gt`Since the step before`}</ToggleGroupItem>
              <ToggleGroupItem value="run">{gt`Since the turn began`}</ToggleGroupItem>
            </ToggleGroup>
          </>
        ) : (
          <>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Back to changes`}
              onClick={() => setFile(null)}
            >
              <ArrowLeftIcon />
            </Button>
            <span className="min-w-0 flex-1 truncate font-mono text-xs">{file}</span>
            <span className="text-xs text-muted-foreground tabular-nums">
              {gt`Step ${{ number: step.number }}`}
            </span>
          </>
        )}
      </div>
      {file !== null ? (
        <StepFile target={target} path={file} />
      ) : diff.data === null ? (
        diff.error === null ? (
          <Waiting />
        ) : (
          <Message text={diff.error} />
        )
      ) : (
        <>
          {diff.data.shownStep !== step.number && step.files !== "same" ? (
            <p className="px-3 pb-2 text-xs text-muted-foreground">
              {diff.data.shownStep === 0
                ? gt`Files from the start of the turn. This step has none of its own.`
                : gt`Files of step ${{ number: diff.data.shownStep }}. This step has none of its own.`}
            </p>
          ) : null}
          {diff.data.truncated ? (
            <p className="px-3 pb-2 text-xs text-muted-foreground">
              {gt`Too many changes to show all of them.`}
            </p>
          ) : null}
          {items.length > 0 ? (
            <StyledDiffCodeView
              className="min-h-0 flex-1 overflow-auto"
              items={items}
              options={{
                diffStyle: "unified",
                overflow: wordWrap ? "wrap" : "scroll",
                theme,
                themeType: appearance,
                preferredHighlighter: PREFERRED_HIGHLIGHTER,
              }}
              renderHeaderMetadata={(item) => (
                <Button
                  size="icon-micro"
                  variant="ghost"
                  aria-label={gt`Whole file at this step`}
                  title={gt`Whole file at this step`}
                  onClick={() => setFile(item.id)}
                >
                  <FileTextIcon />
                </Button>
              )}
            />
          ) : patch?.kind === "raw" ? (
            <pre className="min-h-0 flex-1 overflow-auto px-3 text-xs">{patch.text}</pre>
          ) : (
            <Message text={gt`No files changed`} />
          )}
        </>
      )}
    </div>
  );
}

function StepFile({
  target,
  path,
}: {
  readonly target: {
    readonly environmentId: OpenSteps["environmentId"];
    readonly input: OpenSteps["target"] & { readonly itemId: NonNullable<OpenSteps["itemId"]> };
  };
  readonly path: string;
}) {
  const gt = useGT();
  const { data, error } = useEnvironmentQuery(
    orchestrationEnvironment.runSteps.file({ ...target, input: { ...target.input, path } }),
  );
  if (data === null) return error === null ? <Waiting /> : <Message text={error} />;
  if (data.state === "missing")
    return <Message text={gt`This file does not exist at this step.`} />;
  if (data.state === "too_large") return <Message text={gt`This file is too large to show.`} />;
  if (data.state === "binary") return <Message text={gt`This file is not text.`} />;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ReadOnlySourcePreview
        name={path}
        text={data.contents}
        cacheKey={`${target.input.itemId}:${path}`}
      />
    </div>
  );
}

const Waiting = () => (
  <div role="status" className="flex flex-1 items-center justify-center p-6">
    <Spinner className="size-4" />
  </div>
);

const Message = ({ text }: { readonly text: string }) => (
  <p role="status" className="p-3 text-sm text-muted-foreground">
    {text}
  </p>
);
