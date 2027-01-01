import { useAtomRefresh } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  SAVED_SKILL_NAME_PATTERN,
  type SavedSkill,
  type SavedSkillDraft,
  type SavedSkillSaveResult,
} from "@t3tools/contracts/savedSkills";
import { diffLines } from "diff";
import { T, useGT } from "gt-react";
import { type ReactNode, useId, useState } from "react";

import { cn } from "../../lib/utils";
import { savedSkillsEnvironment } from "../../state/savedSkills";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { DialogFooter, DialogPanel } from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";

interface SkillFormProps {
  readonly environmentId: EnvironmentId;
  readonly draft: SavedSkillDraft;
  /** The saved skill being edited, whose name and place stay. Null for a new one. */
  readonly editing: SavedSkill | null;
  /** The project a new skill may be kept to. */
  readonly project: { readonly id: ProjectId; readonly title: string } | null;
  readonly onClose: () => void;
}

/** What to change in a skill before it is saved, and what a save would replace. */
export function SkillForm({ environmentId, draft, editing, project, onClose }: SkillFormProps) {
  const gt = useGT();
  const [skill, setSkill] = useState(draft);
  const [projectId, setProjectId] = useState<ProjectId | null>(
    editing === null ? (project?.id ?? null) : editing.projectId,
  );
  const [existing, setExisting] = useState<SavedSkill | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = useAtomCommand(savedSkillsEnvironment.save, { reportFailure: false });
  const refreshList = useAtomRefresh(savedSkillsEnvironment.list({ environmentId, input: {} }));

  const name = skill.name.trim();
  const nameWorks = SAVED_SKILL_NAME_PATTERN.test(name) && name.length <= 64;
  const description = skill.description.trim();
  const instructions = skill.instructions.trim();
  const complete = nameWorks && description !== "" && instructions !== "";

  const nameTaken = (by: Extract<SavedSkillSaveResult, { _tag: "NameTaken" }>["by"]) => {
    switch (by) {
      case "all-projects":
        return gt`A skill for all projects already has this name. Choose another name, or save it for all projects to see the difference.`;
      case "project":
        return gt`A project already has a skill with this name. Choose another name.`;
      case "agent":
        return gt`One of your agents already has its own skill with this name. Fox leaves it alone. Choose another name.`;
    }
  };

  const submit = async () => {
    setBusy(true);
    setProblem(null);
    const result = await save({
      environmentId,
      input: {
        projectId,
        skill: { name, description, instructions },
        replaces: existing ?? editing,
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      setProblem(gt`The skill was not saved. Check the connection and try again.`);
      return;
    }
    switch (result.value._tag) {
      case "Exists":
        setExisting(result.value.current);
        return;
      case "NameTaken":
        setProblem(nameTaken(result.value.by));
        return;
      case "Saved":
        refreshList();
        toastManager.add({
          type: "success",
          title: gt`Skill saved`,
          description: gt`Agents find it in new chats. Edit or remove it in Settings → Agents & accounts.`,
        });
        onClose();
    }
  };

  if (existing !== null) {
    return (
      <>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            <p className="text-sm">
              {gt`A skill named ${{ name }} is already saved here. This is what would change:`}
            </p>
            <SkillChange before={existing} after={{ name, description, instructions }} />
            {problem === null ? null : <Problem>{problem}</Problem>}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => setExisting(null)}>
            <T>Back</T>
          </Button>
          <Button disabled={busy} onClick={() => void submit()}>
            <T>Replace it</T>
          </Button>
        </DialogFooter>
      </>
    );
  }
  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if (complete && !busy) void submit();
      }}
    >
      <DialogPanel>
        <div className="flex flex-col gap-4">
          <Field
            label={gt`Name`}
            hint={
              nameWorks
                ? null
                : gt`Use lowercase letters a to z, numbers and hyphens, such as release-notes.`
            }
          >
            {(id) => (
              <Input
                id={id}
                value={skill.name}
                disabled={editing !== null}
                aria-invalid={!nameWorks}
                onChange={(event) => setSkill({ ...skill, name: event.target.value })}
              />
            )}
          </Field>
          <Field label={gt`When agents use it`} hint={gt`Agents read only this to decide.`}>
            {(id) => (
              <Textarea
                id={id}
                rows={2}
                value={skill.description}
                maxLength={1_024}
                onChange={(event) => setSkill({ ...skill, description: event.target.value })}
              />
            )}
          </Field>
          <Field
            label={gt`Instructions`}
            hint={gt`Check it for names, addresses and passwords. Agents of every provider can read it.`}
          >
            {(id) => (
              <Textarea
                id={id}
                value={skill.instructions}
                maxLength={50_000}
                onChange={(event) => setSkill({ ...skill, instructions: event.target.value })}
              />
            )}
          </Field>
          {editing !== null || project === null ? null : (
            <RadioGroup
              aria-label={gt`Where agents find it`}
              value={projectId === null ? "all" : "project"}
              onValueChange={(value) => setProjectId(value === "all" ? null : project.id)}
            >
              <Label>
                <Radio value="project" />
                {gt`Only in ${{ project: project.title }}`}
              </Label>
              <Label>
                <Radio value="all" />
                <T>In all projects</T>
              </Label>
            </RadioGroup>
          )}
          {problem === null ? null : <Problem>{problem}</Problem>}
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
          <T>Cancel</T>
        </Button>
        <Button type="submit" disabled={!complete || busy}>
          {busy ? gt`Saving…` : gt`Save skill`}
        </Button>
      </DialogFooter>
    </form>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  readonly label: string;
  readonly hint: string | null;
  readonly children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children(id)}
      {hint === null ? null : <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

const Problem = ({ children }: { readonly children: string }) => (
  <p role="alert" className="text-sm text-destructive-foreground">
    {children}
  </p>
);

const asText = ({ description, instructions }: SavedSkillDraft) =>
  `${description}\n\n${instructions}\n`;

const changedLines = (before: SavedSkillDraft, after: SavedSkillDraft) =>
  diffLines(asText(before), asText(after))
    .flatMap(({ value, added, removed }) =>
      value
        .replace(/\n$/u, "")
        .split("\n")
        .map((text) => ({ text, sign: added ? "+" : removed ? "-" : " " })),
    )
    .map((line, position) => ({ ...line, position }));

function SkillChange({
  before,
  after,
}: {
  readonly before: SavedSkillDraft;
  readonly after: SavedSkillDraft;
}) {
  const gt = useGT();
  return (
    <div
      role="group"
      aria-label={gt`Changes to the saved skill`}
      className="max-h-96 overflow-auto rounded-lg border border-border/60 py-1 font-mono text-xs"
    >
      {changedLines(before, after).map(({ position, sign, text }) => (
        <div
          key={position}
          className={cn(
            "px-3 whitespace-pre-wrap wrap-anywhere",
            sign === "+" && "bg-success/10 text-success-foreground",
            sign === "-" && "bg-destructive/10 text-destructive-foreground",
          )}
        >
          {`${sign} ${text}`}
        </div>
      ))}
    </div>
  );
}
