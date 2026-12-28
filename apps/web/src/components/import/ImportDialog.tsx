import { WorkWindow } from "../ui/WorkWindow";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { ChevronRightIcon, FileArchiveIcon, MonitorIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { closeImport } from "../../importDialogStore";
import {
  type EnvironmentPresentation,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { useEnvironmentsWithScope } from "../../state/session";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from "../ui/dialog";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { ComputerImport } from "./ComputerImport";
import { WebChatImport } from "./WebChatImport";

function SourceButton({
  icon,
  title,
  description,
  onClick,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-3 rounded-xl border px-3.5 py-3 text-start outline-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <span className="shrink-0 text-muted-foreground [&_svg]:size-5">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{title}</span>
        <span className="block text-xs text-muted-foreground">{description}</span>
      </span>
      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground rtl:rotate-180" />
    </button>
  );
}

const canImportHere = (environment: EnvironmentPresentation) =>
  environment.connection.phase === "connected" &&
  environment.serverConfig?.environment.capabilities.chatImport === true;

export function ImportDialog({ requested }: { readonly requested: EnvironmentId | null }) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const writable = useEnvironmentsWithScope(environments, AuthOrchestrationOperateScope);
  const targets = environments.filter(
    (environment) => canImportHere(environment) && writable.has(environment.environmentId),
  );
  const [picked, setPicked] = useState(requested);
  const [view, setView] = useState<"start" | "computer" | "web">("start");
  const [busy, setBusy] = useState(false);
  // Someone who opened this for one computer must not import on another without choosing it.
  const target =
    picked !== null
      ? targets.find(({ environmentId }) => environmentId === picked)
      : (targets.find(({ environmentId }) => environmentId === primaryEnvironmentId) ?? targets[0]);
  const isThisComputer = target?.environmentId === primaryEnvironmentId;
  const back = () => setView("start");

  return (
    <Dialog
      modal={false}
      disablePointerDismissal
      open
      onOpenChange={(open) => {
        // An import stops only with its own button, not with a click beside the dialog.
        if (!open && !busy) closeImport();
      }}
    >
      <WorkWindow windowId="import" initialWidth={600} initialHeight={550} showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>
            {view === "start"
              ? gt`Import projects and chats`
              : view === "computer"
                ? gt`Import from Codex and Claude Code`
                : gt`Import from ChatGPT or Claude`}
          </DialogTitle>
          <DialogDescription>
            {view === "web"
              ? gt`Your file is read on this computer. Only the chats you pick are added to Fox.`
              : gt`Fox copies your chats. The originals stay as they are.`}
          </DialogDescription>
        </DialogHeader>
        {target === undefined ? (
          <>
            <DialogPanel>
              <p className="text-sm text-muted-foreground">
                {picked === null
                  ? gt`Connect to a computer that runs the newest Fox to import chats.`
                  : gt`This computer is not connected, runs an older Fox, or does not let you add projects.`}
              </p>
            </DialogPanel>
            <DialogFooter>
              <Button variant="outline" onClick={closeImport}>
                <T context="button, closes the dialog">Close</T>
              </Button>
            </DialogFooter>
          </>
        ) : view === "computer" ? (
          <ComputerImport
            key={target.environmentId}
            environmentId={target.environmentId}
            onBack={back}
            onBusyChange={setBusy}
          />
        ) : view === "web" ? (
          <WebChatImport
            key={target.environmentId}
            environmentId={target.environmentId}
            onBack={back}
            onBusyChange={setBusy}
          />
        ) : (
          <DialogPanel>
            {targets.length > 1 ? (
              <div className="flex items-center gap-3">
                <Label>
                  <T>Import to</T>
                </Label>
                <Select
                  value={target.environmentId}
                  onValueChange={(value) => {
                    if (value) setPicked(value);
                  }}
                  items={targets.map(({ environmentId, label }) => ({
                    value: environmentId,
                    label,
                  }))}
                >
                  <SelectTrigger size="sm" aria-label={gt`Computer to import to`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    {targets.map(({ environmentId, label }) => (
                      <SelectItem key={environmentId} value={environmentId}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            ) : null}
            <SourceButton
              icon={<MonitorIcon />}
              title={gt`Codex and Claude Code`}
              description={
                isThisComputer
                  ? gt`Projects and chats saved on this computer, also from their desktop apps`
                  : gt`Projects and chats saved on ${{ computer: target.label }}, also from their desktop apps`
              }
              onClick={() => setView("computer")}
            />
            <SourceButton
              icon={<FileArchiveIcon />}
              title={gt`ChatGPT or Claude website`}
              description={gt`Chats from the file you download from ChatGPT or Claude`}
              onClick={() => setView("web")}
            />
          </DialogPanel>
        )}
      </WorkWindow>
    </Dialog>
  );
}
