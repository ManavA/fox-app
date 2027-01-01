import { useAtomRefresh } from "@effect/atom-react";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { useEnvironmentQuery } from "../../state/query";
import { savedSkillsEnvironment } from "../../state/savedSkills";
import { useEnvironmentScope } from "../../state/session";
import {
  closeTaughtTask,
  taskProblem,
  taughtTasksEnvironment,
  useTaughtTaskView,
} from "../../state/taughtTasks";
import { useAtomCommand } from "../../state/use-atom-command";
import { closeAppModal, isAppModalPage } from "../sidebar/mainAppLocation";
import { type TaughtTaskCommands, TaughtTaskDialog } from "./TaughtTaskDialog";

/** Follows one computer: what it records, and the runs that need a person. */
export default function TaughtTaskWindow({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const router = useRouter();
  const view = useTaughtTaskView((store) => store.view);
  const { data } = useEnvironmentQuery(taughtTasksEnvironment.state({ environmentId, input: {} }));
  const refreshSkills = useAtomRefresh(savedSkillsEnvironment.list({ environmentId, input: {} }));
  const canUse = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const record = useAtomCommand(taughtTasksEnvironment.record, { reportFailure: false });
  const save = useAtomCommand(taughtTasksEnvironment.save, { reportFailure: false });
  const run = useAtomCommand(taughtTasksEnvironment.run, { reportFailure: false });
  const answer = useAtomCommand(taughtTasksEnvironment.answer, { reportFailure: false });
  if (data === null) return null;

  const told = <A, E>(result: AtomCommandResult<A, E>) =>
    result._tag === "Success"
      ? { value: result.value }
      : {
          problem:
            taskProblem(result) ?? gt`This did not work. Check the connection and try again.`,
        };
  const commands: TaughtTaskCommands = {
    record: async (action) => told(await record({ environmentId, input: { action } })),
    save: async (input) => {
      const result = await save({ environmentId, input });
      refreshSkills();
      return told(result);
    },
    run: async (input) => {
      const result = await run({ environmentId, input });
      if (result._tag === "Success" && isAppModalPage(router.state.location.pathname))
        void closeAppModal(router);
      return told(result);
    },
    answer: async (input) => told(await answer({ environmentId, input })),
  };
  return (
    <TaughtTaskDialog
      key={view?.id ?? 0}
      state={data}
      view={view}
      canUse={canUse}
      commands={commands}
      onClose={closeTaughtTask}
    />
  );
}
