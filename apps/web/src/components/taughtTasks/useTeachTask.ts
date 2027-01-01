import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import {
  openTaughtTask,
  taskProblem,
  taughtTasksEnvironment,
  useTeachesTasks,
} from "../../state/taughtTasks";
import { useAtomCommand } from "../../state/use-atom-command";
import { closeAppModal, isAppModalPage } from "../sidebar/mainAppLocation";
import { toastManager } from "../ui/toast";

/** `teach` is null where this device cannot record, such as in a browser. */
export function useTeachTask(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const router = useRouter();
  const teaches = useTeachesTasks(environmentId);
  const { data } = useEnvironmentQuery(
    environmentId !== null && teaches
      ? taughtTasksEnvironment.state({ environmentId, input: {} })
      : null,
  );
  const record = useAtomCommand(taughtTasksEnvironment.record, { reportFailure: false });
  const [starting, setStarting] = useState(false);
  const teach = async () => {
    if (environmentId === null) return;
    openTaughtTask({ environmentId, open: "teach", task: null });
    if (data?.recording !== null || data.draft !== null) return;
    setStarting(true);
    const result = await record({ environmentId, input: { action: "start" } });
    setStarting(false);
    if (result._tag === "Failure")
      toastManager.add({
        type: "error",
        title: gt`Fox could not start recording`,
        description: taskProblem(result) ?? "",
      });
    else if (isAppModalPage(router.state.location.pathname)) void closeAppModal(router);
  };
  return {
    teach: data?.canRecord === true ? teach : null,
    tasks: data?.tasks ?? [],
    busy: starting,
  };
}
