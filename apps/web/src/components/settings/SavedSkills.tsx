import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SavedSkill } from "@t3tools/contracts/savedSkills";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { useProjects } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { savedSkillsEnvironment } from "../../state/savedSkills";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { openTaughtTask } from "../../state/taughtTasks";
import { useTeachTask } from "../taughtTasks/useTeachTask";
import { SkillForm } from "../skills/SkillForm";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

/** The skills a person saved from chats: read, change and remove them. */
export function SavedSkills({
  environmentId,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly readOnly: boolean;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const skills = useEnvironmentQuery(savedSkillsEnvironment.list({ environmentId, input: {} }));
  const remove = useAtomCommand(savedSkillsEnvironment.remove);
  const projects = useProjects();
  const canChange = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope) && !readOnly;
  const { teach, tasks, busy } = useTeachTask(environmentId);
  const [editing, setEditing] = useState<SavedSkill | null>(null);
  // An older server saves no skills.
  if (skills.data === null) return null;
  const placeOf = ({ projectId }: SavedSkill) =>
    projectId === null
      ? gt`All projects`
      : (projects.find(
          (project) => project.environmentId === environmentId && project.id === projectId,
        )?.title ?? gt`A removed project`);
  return (
    <SettingsRow
      {...searchableSetting("saved-skills")}
      control={
        teach === null ? undefined : (
          <Button size="sm" variant="outline" disabled={!canChange || busy} onClick={teach}>
            <T>Teach a task</T>
          </Button>
        )
      }
      description={gt`Ways of working you saved from a chat with Save as skill. Claude, Codex, dsh and OpenCode 1 find them in new chats.`}
    >
      {skills.data.length === 0 ? null : (
        <ul className="my-3 flex flex-col gap-2">
          {skills.data.map((skill) => {
            const task = tasks.find(
              ({ name, projectId }) => name === skill.name && projectId === skill.projectId,
            );
            return (
              <li
                key={`${skill.projectId}:${skill.name}`}
                className="flex list-none flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border/60 px-3 py-2"
              >
                <div className="min-w-0 flex-1 basis-56">
                  <p className="truncate text-sm font-medium">{skill.name}</p>
                  <p className="line-clamp-2 text-xs text-muted-foreground">{skill.description}</p>
                  <p className="text-xs text-muted-foreground">{placeOf(skill)}</p>
                </div>
                {task === undefined ? null : (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={!canChange}
                    aria-label={gt`Run ${{ name: skill.name }}`}
                    onClick={() => openTaughtTask({ environmentId, open: "run", task })}
                  >
                    <T>Run</T>
                  </Button>
                )}
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!canChange}
                  aria-label={gt`Edit ${{ name: skill.name }}`}
                  onClick={() =>
                    task === undefined
                      ? setEditing(skill)
                      : openTaughtTask({ environmentId, open: "edit", task })
                  }
                >
                  <T>Edit</T>
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={!canChange}
                  aria-label={gt`Remove ${{ name: skill.name }}`}
                  onClick={async () => {
                    const confirmed = await requestConfirmDialog(
                      `${gt`Remove the skill ${{ name: skill.name }}?`}\n${gt`It goes to the trash of the computer that runs Fox.`}`,
                    );
                    if (!confirmed) return;
                    const { projectId, name } = skill;
                    await remove({ environmentId, input: { projectId, name } });
                    skills.refresh();
                  }}
                >
                  <T>Remove</T>
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {editing === null ? null : (
        <Dialog open disablePointerDismissal onOpenChange={(open) => !open && setEditing(null)}>
          <DialogPopup className="sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle>
                <T>Edit skill</T>
              </DialogTitle>
            </DialogHeader>
            <SkillForm
              environmentId={environmentId}
              draft={editing}
              editing={editing}
              project={null}
              onClose={() => setEditing(null)}
            />
          </DialogPopup>
        </Dialog>
      )}
    </SettingsRow>
  );
}
