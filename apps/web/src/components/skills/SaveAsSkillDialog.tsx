import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { SavedSkillError, type SavedSkillDraft } from "@t3tools/contracts/savedSkills";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useProject, useThreadShell } from "../../state/entities";
import { savedSkillsEnvironment } from "../../state/savedSkills";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { DialogWindow } from "../DialogWindow";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { saveAsSkillDialog } from "./saveAsSkillDialogState";
import { SkillForm } from "./SkillForm";

const isSavedSkillError = Schema.is(SavedSkillError);

export function SaveAsSkillDialogHost() {
  const request = useAtomValue(saveAsSkillDialog.atom);
  if (request === null) return null;
  const close = () => saveAsSkillDialog.close(request);
  return (
    <DialogWindow key={request.id} onWindowClosed={close}>
      <SaveAsSkillDialog threadRef={request.threadRef} onClose={close} />
    </DialogWindow>
  );
}

function SaveAsSkillDialog({
  threadRef,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  const thread = useThreadShell(threadRef);
  const project = useProject(thread && scopeProjectRef(environmentId, thread.projectId));
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const agent =
    providers.find(({ instanceId }) => instanceId === thread?.modelSelection.instanceId)
      ?.displayName ?? gt`The agent`;
  const write = useAtomCommand(savedSkillsEnvironment.draft, { reportFailure: false });
  const [draft, setDraft] = useState<SavedSkillDraft | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const problemOf = (error: unknown) => {
    const known = isSavedSkillError(error) ? error : undefined;
    switch (known?.reason) {
      case "nothing-to-save":
        return gt`This chat has no finished steps that would help again, so there is nothing to save.`;
      case "chat-unreadable":
        return gt`Fox could not read this chat. Open it and try again.`;
      default:
        return `${gt`${{ agent }} could not write the skill.`} ${known?.detail ?? ""}`.trim();
    }
  };
  const start = async () => {
    setProblem(null);
    const result = await write({ environmentId, input: { threadId } });
    if (result._tag === "Success") setDraft(result.value);
    else setProblem(problemOf(squashAtomCommandFailure(result)));
  };
  const started = useRef(false);
  const startOnce = useEffectEvent(() => {
    if (started.current) return;
    started.current = true;
    void start();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opening the dialog asks the agent once; a second mount must not pay for a second answer
  useEffect(() => startOnce(), []);

  return (
    <Dialog open disablePointerDismissal onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            <T>Save as skill</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              A skill tells agents how to do this kind of work again. Nothing is saved until you
              press Save skill.
            </T>
          </DialogDescription>
        </DialogHeader>
        {draft === null ? (
          <>
            <DialogPanel>
              {problem === null ? (
                <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Spinner className="size-4" />
                  {gt`${{ agent }} reads this chat and writes a draft. This can take a few minutes.`}
                </p>
              ) : (
                <p role="alert" className="text-sm text-destructive-foreground">
                  {problem}
                </p>
              )}
            </DialogPanel>
            <DialogFooter>
              <Button variant="outline" onClick={onClose}>
                <T>Close</T>
              </Button>
              {problem === null ? null : (
                <Button onClick={() => void start()}>
                  <T>Try again</T>
                </Button>
              )}
            </DialogFooter>
          </>
        ) : (
          <SkillForm
            environmentId={environmentId}
            draft={draft}
            editing={null}
            project={project}
            onClose={onClose}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}
