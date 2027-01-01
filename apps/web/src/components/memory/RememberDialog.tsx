import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { MEMORY_NOTE_MAX_CHARS } from "@t3tools/contracts/memory";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useProject } from "../../state/entities";
import { memoryChange, memoryProblem } from "../../state/memory";
import { useAtomCommand } from "../../state/use-atom-command";
import { tellTour } from "../tour/tourStore";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { finishRemembering, useRememberRequest } from "./rememberStore";

export function RememberDialog() {
  const gt = useGT();
  const m = useMessages();
  const request = useRememberRequest((state) => state.request)!;
  const project = useProject(request.project);
  const change = useAtomCommand(memoryChange, { reportFailure: false });
  const [text, setText] = useState(request.text);
  const [scope, setScope] = useState<"project" | "all">("project");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const save = async () => {
    const note = text.trim();
    setSaving(true);
    setProblem(null);
    const { environmentId, projectId } = request.project;
    const result = await change({
      environmentId,
      input: { _tag: "save", text: note, projectId, scope },
    });
    setSaving(false);
    if (result._tag !== "Success") {
      setProblem(m(memoryProblem(squashAtomCommandFailure(result))));
      return;
    }
    finishRemembering();
    tellTour("note-saved");
    request.onSaved?.(note);
    toastManager.add({
      type: "success",
      title:
        scope === "all"
          ? gt`Saved to memory for all projects`
          : project
            ? gt`Saved to memory of ${{ project: project.title }}`
            : gt`Saved to memory`,
    });
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : finishRemembering())}>
      <DialogPopup className="max-w-md">
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <T>Remember this</T>
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-3">
              <Textarea
                autoFocus
                aria-label={gt`Note`}
                rows={4}
                maxLength={MEMORY_NOTE_MAX_CHARS}
                value={text}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing)
                    return;
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }}
              />
              <ToggleGroup
                aria-label={gt`Where it counts`}
                value={[scope]}
                onValueChange={([value]) => {
                  if (value === "project" || value === "all") setScope(value);
                }}
              >
                <Toggle value="project" title={project?.title}>
                  <T>This project</T>
                </Toggle>
                <Toggle value="all">
                  <T>All projects</T>
                </Toggle>
              </ToggleGroup>
              {problem ? (
                <p role="alert" className="text-sm text-destructive-foreground">
                  {problem}
                </p>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </DialogClose>
            <Button type="submit" disabled={saving || text.trim() === ""}>
              <T>Save</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
