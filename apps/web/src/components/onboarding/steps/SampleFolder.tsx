import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { useEnvironmentQuery } from "../../../state/query";
import { sampleStatus } from "../../../state/sample";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { SetupCard } from "./SetupCard";

/** Where the sample is made: Fox's own choice until the person names another folder. */
export function SampleFolder({
  environmentId,
  parentPath,
  problem,
  disabled,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly parentPath: string | null;
  readonly problem: string | null;
  readonly disabled: boolean;
  readonly onChange: (parentPath: string | null) => void;
}) {
  const gt = useGT();
  const status = useEnvironmentQuery(sampleStatus({ environmentId, input: {} }));
  const [isChanging, setIsChanging] = useState(false);
  const known = status.data?.sample?.workspaceRoot;
  const parent = status.data?.parentPath ?? "";
  return (
    <SetupCard>
      <div className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-2 text-sm">
        <span className="text-muted-foreground">
          <T>Folder</T>
        </span>
        {isChanging ? (
          <Input
            autoFocus
            aria-label={gt`Folder for the sample project`}
            className="min-w-0 flex-1"
            spellCheck={false}
            autoComplete="off"
            disabled={disabled}
            value={parentPath ?? parent}
            onChange={({ target }) => onChange(target.value.trim() === "" ? null : target.value)}
          />
        ) : (
          <>
            <span className="min-w-0 flex-1 break-all" dir="ltr">
              {known ?? (parent && `${parent}/fox-sample`)}
            </span>
            {known === undefined ? (
              <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={() => setIsChanging(true)}
              >
                <T context="button, chooses another folder">Change</T>
              </Button>
            ) : null}
          </>
        )}
      </div>
      {problem === null ? null : (
        <p role="alert" className="py-1 text-sm text-destructive-foreground">
          {problem}
        </p>
      )}
    </SetupCard>
  );
}
