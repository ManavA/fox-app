import type { FoxReadyResult } from "@t3tools/contracts/fox";
import type { ProofResult, TurnProof } from "@t3tools/client-runtime/state/turn-proof";
import { part, plural, T, useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "../ui/button";

export function useProofLabels() {
  const gt = useGT();
  const results = {
    none: gt`No checks ran`,
    incomplete: gt`Result not known`,
    beforeChange: gt`Tests ran before the last change`,
    passed: gt`Checks passed`,
    failed: gt`Checks failed`,
  } satisfies Record<ProofResult, string>;
  const checks = {
    tests: { passed: gt`Tests passed`, failed: gt`Tests failed` },
    types: { passed: gt`Type check passed`, failed: gt`Type check failed` },
    lint: { passed: gt`Lint passed`, failed: gt`Lint failed` },
    build: { passed: gt`Build passed`, failed: gt`Build failed` },
    checks: results,
  };
  return {
    check: (result: "passed" | "failed") => (result === "passed" ? gt`Passed` : gt`Failed`),
    result: (proof: TurnProof) => {
      if (proof.result !== "passed" && proof.result !== "failed") return results[proof.result];
      const verified = proof.checks.filter(
        ({ result }) => result === "passed" || result === "failed",
      );
      const first = verified[0];
      return verified.length === 1 && first?.kind != null
        ? checks[first.kind][proof.result]
        : results[proof.result];
    },
  };
}

export function ProofRow({
  proof,
  changedSince = false,
  callers,
  preview,
  onRunChecks,
  running = false,
}: {
  readonly proof: TurnProof;
  /** The files changed after this result. */
  readonly changedSince?: boolean;
  readonly callers?: FoxReadyResult["callers"] | undefined;
  readonly preview?: ReactNode;
  readonly onRunChecks?: (() => void) | undefined;
  readonly running?: boolean;
}) {
  const gt = useGT();
  const labels = useProofLabels();
  const { files, additions, deletions } = proof.totals;
  const [open, setOpen] = useState(false);
  const old = changedSince && proof.result === "passed";
  const tone =
    (proof.result === "passed" && !old) || proof.result === "incomplete"
      ? "text-muted-foreground"
      : "text-warning-foreground";
  return (
    <details
      className="group/proof my-2 rounded-md border px-2 text-xs"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="flex cursor-pointer list-none items-center gap-1.5 py-2 [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon aria-hidden className="size-3 shrink-0 group-open/proof:rotate-90" />
        <strong className="shrink-0">
          <T>Checks and files</T>
        </strong>
        <span className={`truncate ${tone}`}>
          {old ? gt`${{ result: labels.result(proof) }}, changed since` : labels.result(proof)}
        </span>
        <span className="ms-auto shrink-0 text-muted-foreground">
          {additions !== null && deletions !== null
            ? gt`${plural({ count: files }, { one: part`${{ count: files }} file`, other: part`${{ count: files }} files` })} · +${{ additions }} −${{ deletions }}`
            : gt`${plural({ count: files }, { one: part`${{ count: files }} file`, other: part`${{ count: files }} files` })}`}
        </span>
      </summary>
      {open ? (
        <div className="space-y-2 border-t py-2">
          {proof.checks.length > 0 ? (
            <ul className="space-y-1">
              {proof.checks.map((check) => (
                <li key={check.id} className="wrap-anywhere">
                  {check.result === "passed" || check.result === "failed" ? (
                    <>
                      <span>
                        {check.exitCode === null
                          ? labels.check(check.result)
                          : gt`Exit code ${{ code: check.exitCode }}`}
                      </span>{" "}
                      <code dir="auto">{check.command}</code>
                    </>
                  ) : (
                    <code dir="auto">{gt`${{ command: check.command }}: exit ${{ code: check.exitCode ?? "" }}`}</code>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
          <ul className="space-y-1">
            {proof.files.map((file) => (
              <li key={file.path} className="flex gap-2">
                <span dir="auto" className="min-w-0 flex-1 wrap-anywhere">
                  {file.path}
                </span>
                {file.additions !== null && file.deletions !== null ? (
                  <span className="shrink-0 font-mono" dir="ltr">
                    +{file.additions} −{file.deletions}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
          {proof.files.length < files ? (
            <p>
              <T>Some changed files are omitted.</T>
            </p>
          ) : null}
          {(callers?.untouched ?? 0) > 0 ? (
            <div>
              <p>{gt`${plural({ count: callers?.untouched ?? 0 }, { one: part`${{ count: callers?.untouched ?? 0 }} caller still uses changed code in this folder.`, other: part`${{ count: callers?.untouched ?? 0 }} callers still use changed code in this folder.` })}`}</p>
              <ul>
                {callers?.rows.map((row) => (
                  <li key={`${row.path}:${row.line}`} dir="auto" className="wrap-anywhere">
                    {row.path}:{row.line}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {preview}

          {onRunChecks === undefined ? null : (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={running}
              onClick={onRunChecks}
            >
              {running ? <T>Running checks</T> : <T>Run checks</T>}
            </Button>
          )}
        </div>
      ) : null}
    </details>
  );
}
