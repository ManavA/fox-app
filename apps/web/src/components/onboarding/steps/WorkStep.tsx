import { importFailures } from "./importFailures";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg, part, plural, T, useGT, useMessages } from "gt-react";
import type { ReactNode } from "react";

import type { useProjectScans } from "../../../onboarding/useProjectScans";
import { ImportCandidateList, useImportSourcesLabel } from "../../import/ImportCandidateList";
import { ImportOutcomeText, UnreadHomesNote, useImportErrorText } from "../../import/importParts";
import { Button } from "../../ui/button";
import { ScrollArea } from "../../ui/scroll-area";
import { Spinner } from "../../ui/spinner";
import { SetupCard } from "./SetupCard";
import type { SetupAction } from "./SetupFrame";
import type { ProjectImportResult, useProjectImport } from "./useProjectImport";

const SCAN_LIMIT_MESSAGE = msg(
  "Scan limit reached. Some projects or conversations may be missing.",
);

function Row({ children, action }: { readonly children: ReactNode; readonly action: ReactNode }) {
  return (
    <div className="flex min-h-10 flex-wrap items-center justify-between gap-x-4 gap-y-2 py-1 text-sm">
      <span className="min-w-0 flex-1 basis-60 text-pretty text-muted-foreground">{children}</span>
      {action}
    </div>
  );
}

function ProjectList({
  projectImport,
  isImporting,
}: {
  readonly projectImport: ReturnType<typeof useProjectImport>;
  readonly isImporting: boolean;
}) {
  const gt = useGT();
  const { candidates, selected, selectedKeys, setSelectedKeys } = projectImport;
  const isAll = selected.length === candidates.length;
  return (
    // The negative margin lines the checkboxes up with the text above them.
    <fieldset className="-mx-1.5 min-w-0" disabled={isImporting || !projectImport.canWrite}>
      <legend className="sr-only">{gt`Projects to import`}</legend>
      <div className="flex items-center justify-between gap-3 px-2 text-xs text-muted-foreground">
        <span role="status">
          {gt`${plural(
            { selected: selected.length },
            {
              one: part`${{ selected: selected.length }} of ${{ total: candidates.length }} selected`,
              other: part`${{ selected: selected.length }} of ${{ total: candidates.length }} selected`,
            },
          )}`}
        </span>
        <Button
          variant="ghost"
          size="xs"
          onClick={() =>
            setSelectedKeys(new Set(isAll ? [] : candidates.map(({ key }) => key)), {
              optedOut: isAll,
            })
          }
        >
          {isAll ? gt`Select none` : gt`Select all`}
        </Button>
      </div>
      <ScrollArea scrollFade chainVerticalScroll className="mt-1 h-auto max-h-72">
        <div className="space-y-0.5 pr-3">
          <ImportCandidateList
            candidates={candidates}
            selectedKeys={selectedKeys}
            onSelectionChange={setSelectedKeys}
          />
        </div>
      </ScrollArea>
    </fieldset>
  );
}

function ImportResults({
  results,
  leftOut,
  onChoose,
}: {
  readonly results: ReadonlyArray<ProjectImportResult>;
  /** Projects that were found and are not in Fox. */
  readonly leftOut: number;
  readonly onChoose: () => void;
}) {
  const gt = useGT();
  const errorText = useImportErrorText();
  const failed = results.filter((result) => result.failed);
  const sum = (count: (result: ProjectImportResult) => number) =>
    results.reduce((total, result) => total + count(result), 0);
  return (
    <div className="space-y-3 py-1">
      <ImportOutcomeText
        importedCount={sum(({ importedCount }) => importedCount)}
        skippedCount={sum(({ skippedCount }) => skippedCount)}
        stopped={false}
      />
      <ul className="max-h-48 space-y-1 overflow-y-auto text-sm">
        {results
          .filter((result) => !result.failed)
          .map(({ title, importedCount }, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- a finished list, and two projects can share a title
            <li key={index} className="flex justify-between gap-4">
              <span dir="auto" className="truncate">
                {title}
              </span>
              <span className="shrink-0 text-muted-foreground tabular-nums">
                {gt`${plural(
                  { count: importedCount },
                  {
                    one: part`${{ count: importedCount }} chat`,
                    other: part`${{ count: importedCount }} chats`,
                  },
                )}`}
              </span>
            </li>
          ))}
      </ul>
      {failed.length === 0 ? null : (
        <div role="alert" className="space-y-1 text-sm text-destructive wrap-anywhere">
          {importFailures(failed, errorText).map(({ projects, chatsOnly, reason }) => (
            <p key={projects}>
              {chatsOnly
                ? gt`Could not import chats from ${{ projects }}.`
                : gt`Could not import ${{ projects }}.`}
              {reason === null ? null : ` ${reason}`}
            </p>
          ))}
        </div>
      )}
      {leftOut === 0 && failed.length === 0 ? null : (
        <Row
          action={
            <Button size="sm" variant="outline" onClick={onChoose}>
              <T>Choose projects</T>
            </Button>
          }
        >
          {leftOut === 0
            ? null
            : gt`${plural(
                { count: leftOut },
                {
                  one: part`${{ count: leftOut }} other project was found and not imported.`,
                  other: part`${{ count: leftOut }} other projects were found and not imported.`,
                },
              )}`}
        </Row>
      )}
    </div>
  );
}

/** Projects and chats from the history of the agents on this computer. */
export function WorkStep({
  environmentId,
  scan,
  isLooking,
  isChoosing,
  onChoose,
  projectImport,
  isImporting,
  importAction,
}: {
  readonly environmentId: EnvironmentId;
  readonly scan: ReturnType<typeof useProjectScans>[number] | undefined;
  /** Asked for, and the history is not read yet. */
  readonly isLooking: boolean;
  readonly isChoosing: boolean;
  readonly onChoose: () => void;
  readonly projectImport: ReturnType<typeof useProjectImport>;
  readonly isImporting: boolean;
  /** Null where the page itself has the button. */
  readonly importAction: SetupAction | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const { label: agents, count: agentCount } = useImportSourcesLabel(environmentId);
  const { candidates, isNew, results, visibleImportError } = projectImport;

  const status = () => {
    if (isLooking || isImporting) {
      return (
        <p role="status" className="flex min-h-10 items-center gap-2 text-sm text-muted-foreground">
          <Spinner className="size-4" />
          {isImporting
            ? gt`Importing projects and chats…`
            : gt`Looking for projects in your ${{ agents }} history…`}
        </p>
      );
    }
    if (results !== null && !isChoosing) {
      const picked = new Set(results.map(({ title }) => title));
      return (
        <ImportResults
          results={results}
          leftOut={candidates.filter((item) => isNew(item) && !picked.has(item.title)).length}
          onChoose={onChoose}
        />
      );
    }
    if (scan === undefined) {
      if (agentCount === 0) {
        return (
          <p className="text-sm leading-10 text-muted-foreground">
            <T>Turn on Codex or Claude Code in Settings → Agents & accounts to import from it.</T>
          </p>
        );
      }
      return (
        <Row
          action={
            <Button size="sm" variant="outline" onClick={onChoose}>
              <T>Choose projects</T>
            </Button>
          }
        >
          {gt`Fox copies your ${{ agents }} projects, with their chats of the last 30 days. The originals stay as they are.`}
        </Row>
      );
    }
    if (scan.error !== null) {
      return (
        <div role="alert">
          <Row
            action={
              <Button size="sm" variant="outline" onClick={scan.refresh}>
                <T>Retry</T>
              </Button>
            }
          >
            {gt`Could not check projects. ${{ error: scan.error }}`}
          </Row>
        </div>
      );
    }
    if (candidates.length === 0) {
      return (
        <p role="status" className="text-sm leading-10 text-muted-foreground">
          {gt`No projects found in your ${{ agents }} history.`}
        </p>
      );
    }
    return <ProjectList projectImport={projectImport} isImporting={isImporting} />;
  };

  return (
    <SetupCard {...(importAction === null ? {} : { title: gt`From other apps` })}>
      <div id={`projects:${environmentId}`}>
        {status()}
        {scan?.data?.truncated ? (
          <p className="text-xs text-muted-foreground" role="status">
            {m(SCAN_LIMIT_MESSAGE)}
          </p>
        ) : null}
        <UnreadHomesNote homes={scan?.data?.unreadHomes} />
        {scan !== undefined && visibleImportError ? (
          <p className="pt-1 text-sm text-destructive">{m(visibleImportError)}</p>
        ) : null}
      </div>
      {importAction === null ? null : (
        <Button
          className="my-1.5"
          size="sm"
          variant="outline"
          disabled={importAction.disabled}
          onClick={importAction.onClick}
        >
          {importAction.label}
        </Button>
      )}
    </SetupCard>
  );
}
