import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isWebUrl } from "@t3tools/shared/url";
import { T, useGT } from "gt-react";
import { EyeIcon } from "lucide-react";
import { useState } from "react";

import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { useProjects } from "../../state/entities";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { useTurnOnWorkflows } from "./useTurnOnWorkflows";

export function WatchPageButton({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const { on, lockedBy, turningOn, turnOn } = useTurnOnWorkflows(environmentId);
  const { defaultProjectRef, handleNewThread } = useHandleNewThread();
  const here = useProjects().find(
    (project) => project.environmentId === environmentId && project.archivedAt == null,
  );
  const project =
    defaultProjectRef?.environmentId === environmentId
      ? defaultProjectRef
      : here === undefined
        ? null
        : scopeProjectRef(here.environmentId, here.id);
  if (project === null || lockedBy !== undefined) return null;
  return (
    <WatchPageDialog
      on={on}
      turningOn={turningOn}
      turnOn={turnOn}
      onOpenDraft={(prompt) => void handleNewThread(project, { prompt })}
    />
  );
}

export function WatchPageDialog({
  on,
  turningOn,
  turnOn,
  onOpenDraft,
}: {
  on: boolean;
  turningOn: boolean;
  turnOn: (next: () => void) => void;
  onOpenDraft: (prompt: string) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [condition, setCondition] = useState("");
  const address = url.trim();
  const rule = condition.trim();
  const canContinue = isWebUrl(address) && rule !== "" && !turningOn;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (turningOn) return;
        setOpen(next);
        if (!next) {
          setUrl("");
          setCondition("");
        }
      }}
    >
      <DialogTrigger render={<Button size="sm" variant="outline" aria-label={gt`Watch a page`} />}>
        <EyeIcon />
        <span className="hidden sm:inline">
          <T>Watch a page</T>
        </span>
      </DialogTrigger>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Watch a page</T>
          </DialogTitle>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!canContinue) return;
            const openDraft = () => {
              setOpen(false);
              setUrl("");
              setCondition("");
              onOpenDraft(
                gt`Set up a workflow to watch ${{ address }}. Notify me when the following condition is met. ${{ rule }}`,
              );
            };
            if (on) openDraft();
            else turnOn(openDraft);
          }}
        >
          <div className="flex flex-col gap-4 px-6 pb-6">
            <label className="flex flex-col gap-2 text-sm font-medium">
              <T>Page URL</T>
              <Input
                type="url"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                disabled={turningOn}
                required
              />
            </label>
            <label className="flex flex-col gap-2 text-sm font-medium">
              <T>Condition</T>
              <Input
                value={condition}
                onChange={(event) => setCondition(event.target.value)}
                disabled={turningOn}
                required
              />
            </label>
          </div>
          <DialogFooter>
            <Button type="submit" disabled={!canContinue}>
              {on ? <T>Open draft</T> : <T>Turn on Workflows and open draft</T>}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
